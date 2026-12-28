import {
  decodeUtf8,
  encodeHex,
  encodeUtf8,
  formatInt64,
  formatMonthDayTime,
  INT64_MAX,
  INT64_MIN,
  int64ToBigInt,
  MockBackend,
  parseInt64,
  type Int64,
} from '@hyperlapse122/odd-realities-protocol';

import type { SessionClock } from '@hyperlapse122/odd-realities-react-native/session';
import type {
  ConversateTurn,
  LocalAppsData,
  LocalNote,
  LocalQuickItem,
  NoteListEntry,
} from './types';

export const NOTE_LINES_PER_PAGE = 8;
export const TELEPROMPT_LINES_PER_PAGE = 4;
export const MAX_PERSISTED_NOTES = 200;
export const MAX_PERSISTED_QUICKLIST = 200;
export const MAX_NOTE_TITLE_CHARS = 120;
export const MAX_NOTE_BODY_CHARS = 10_000;
export const MAX_QUICKLIST_TEXT_CHARS = 200;
/** Budget for all persisted titles, bodies, and quicklist texts together, in UTF-16 code units. */
export const MAX_PERSISTED_TEXT_LENGTH = 512 * 1024;

export interface G2AppsPersistedDataV1 {
  readonly version: 1;
  readonly notes: readonly { readonly id: string; readonly title: string; readonly body: string }[];
  readonly quicklist: readonly { readonly id: string; readonly text: string; readonly done: boolean }[];
}

export interface G2AppsDataStore {
  load(): unknown;
  save(data: G2AppsPersistedDataV1): void;
}

export class MemoryG2AppsDataStore implements G2AppsDataStore {
  private payload: unknown = null;

  load(): unknown {
    return this.payload;
  }

  save(data: G2AppsPersistedDataV1): void {
    this.payload = JSON.parse(JSON.stringify(data)) as unknown;
  }

  dump(): unknown {
    return this.payload;
  }
}

/** Local data is at a persisted bound; the mutation was refused and nothing changed. */
export class LocalCapacityError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'LocalCapacityError';
  }
}

function persistedTextLength(
  notes: readonly { readonly title: string; readonly body: string }[],
  quicklist: readonly { readonly text: string }[],
): number {
  let total = 0;
  for (const note of notes) total += note.title.length + note.body.length;
  for (const item of quicklist) total += item.text.length;
  return total;
}

/** The bounds the loader enforces, so any state a mutation commits can be loaded again. */
function requirePersistable(notes: readonly LocalNote[], quicklist: readonly LocalQuickItem[]): void {
  if (notes.length > MAX_PERSISTED_NOTES) {
    throw new LocalCapacityError(`Local notes is full (${MAX_PERSISTED_NOTES} items)`);
  }
  if (quicklist.length > MAX_PERSISTED_QUICKLIST) {
    throw new LocalCapacityError(`Local quicklist is full (${MAX_PERSISTED_QUICKLIST} items)`);
  }
  if (persistedTextLength(notes, quicklist) > MAX_PERSISTED_TEXT_LENGTH) {
    throw new LocalCapacityError(`Local notes and quicklist text would exceed ${MAX_PERSISTED_TEXT_LENGTH} characters`);
  }
}

export type PersistedDataResult =
  | { readonly ok: true; readonly data: G2AppsPersistedDataV1 }
  | { readonly ok: false; readonly reason: string };

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Normalizes user text and strips control characters; newlines and tabs remain safe for pagination. */
export function sanitizePersistableText(text: string, maxChars: number): string {
  const normalized = text.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '');
  const codePoints = Array.from(normalized);
  if (codePoints.length <= maxChars) return normalized;
  return codePoints.slice(0, maxChars).join('');
}

export function chunkByCodePoints(text: string, size: number): string[] {
  if (!Number.isInteger(size) || size <= 0) throw new RangeError('chunk size must be positive');
  if (text.length === 0) return [''];
  const chars = Array.from(text);
  const chunks: string[] = [];
  for (let index = 0; index < chars.length; index += size) {
    chunks.push(chars.slice(index, index + size).join(''));
  }
  return chunks;
}

export function noteIdString(id: Int64): string {
  return `n${formatInt64(id)}`;
}

/** The firmware drops a note whose id is not exactly this long. */
export const NOTE_ID_SIZE = 16;

/** The note id as a big-endian 128-bit number. */
export function noteIdBytes(id: Int64): Uint8Array {
  const bytes = new Uint8Array(NOTE_ID_SIZE);
  new DataView(bytes.buffer).setBigInt64(8, BigInt(id));
  return bytes;
}

export function noteIdHex(id: Int64): string {
  return encodeHex(noteIdBytes(id));
}

export function parseNoteIdBytes(bytes: Uint8Array): Int64 | null {
  if (bytes.length !== NOTE_ID_SIZE || bytes.subarray(0, 8).some((byte) => byte !== 0)) return null;
  return parseInt64(new DataView(bytes.buffer, bytes.byteOffset).getBigInt64(8).toString());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const PERSISTED_KEYS = new Set(['version', 'notes', 'quicklist']);
const NOTE_KEYS = new Set(['id', 'title', 'body']);
const QUICKLIST_KEYS = new Set(['id', 'text', 'done']);

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(record).every((key) => allowed.has(key));
}

function parseIdText(value: unknown): Int64 | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? value : null;
  }
  if (typeof value === 'string') {
    return parseInt64(value.trim());
  }
  return null;
}

/**
 * Persistence boundary for local app data. Only notes and quicklist domain rows cross it:
 * no session, device, auth, token, log, or settings fields are accepted or written.
 */
export function parsePersistedG2AppsData(raw: unknown): PersistedDataResult {
  if (raw === null || raw === undefined) return { ok: false, reason: 'empty' };
  if (!isRecord(raw)) return { ok: false, reason: 'root_not_object' };
  if (!hasOnlyKeys(raw, PERSISTED_KEYS)) return { ok: false, reason: 'disallowed_root_field' };
  if (raw.version !== 1) return { ok: false, reason: 'unsupported_version' };
  if (!Array.isArray(raw.notes)) return { ok: false, reason: 'notes_not_array' };
  if (!Array.isArray(raw.quicklist)) return { ok: false, reason: 'quicklist_not_array' };
  if (raw.notes.length > MAX_PERSISTED_NOTES) return { ok: false, reason: 'too_many_notes' };
  if (raw.quicklist.length > MAX_PERSISTED_QUICKLIST) return { ok: false, reason: 'too_many_quicklist' };
  const notes: { id: string; title: string; body: string }[] = [];
  for (const row of raw.notes) {
    if (!isRecord(row) || !hasOnlyKeys(row, NOTE_KEYS)) return { ok: false, reason: 'invalid_note_field' };
    const id = parseIdText(row.id);
    if (id === null) return { ok: false, reason: 'invalid_note_id' };
    if (typeof row.title !== 'string' || typeof row.body !== 'string') {
      return { ok: false, reason: 'invalid_note_text' };
    }
    if (row.title.length > MAX_NOTE_TITLE_CHARS * 2 || row.body.length > MAX_NOTE_BODY_CHARS * 2) {
      return { ok: false, reason: 'note_text_too_long' };
    }
    const title = sanitizePersistableText(row.title, MAX_NOTE_TITLE_CHARS);
    const body = sanitizePersistableText(row.body, MAX_NOTE_BODY_CHARS);
    notes.push({ id: formatInt64(id), title, body });
  }
  const quicklist: { id: string; text: string; done: boolean }[] = [];
  for (const row of raw.quicklist) {
    if (!isRecord(row) || !hasOnlyKeys(row, QUICKLIST_KEYS)) {
      return { ok: false, reason: 'invalid_quicklist_field' };
    }
    const id = parseIdText(row.id);
    if (id === null) return { ok: false, reason: 'invalid_quicklist_id' };
    if (typeof row.text !== 'string' || typeof row.done !== 'boolean') {
      return { ok: false, reason: 'invalid_quicklist_entry' };
    }
    if (row.text.length > MAX_QUICKLIST_TEXT_CHARS * 2) {
      return { ok: false, reason: 'quicklist_text_too_long' };
    }
    const text = sanitizePersistableText(row.text, MAX_QUICKLIST_TEXT_CHARS);
    quicklist.push({ id: formatInt64(id), text, done: row.done });
  }
  if (persistedTextLength(notes, quicklist) > MAX_PERSISTED_TEXT_LENGTH) return { ok: false, reason: 'persisted_text_too_large' };
  return { ok: true, data: { version: 1, notes, quicklist } };
}

export function serializeG2AppsPersistedData(
  notes: readonly LocalNote[],
  quicklist: readonly LocalQuickItem[],
): G2AppsPersistedDataV1 {
  requirePersistable(notes, quicklist);
  return {
    version: 1,
    notes: notes.map((note) => ({
      id: formatInt64(note.id),
      title: sanitizePersistableText(note.title, MAX_NOTE_TITLE_CHARS),
      body: sanitizePersistableText(note.body, MAX_NOTE_BODY_CHARS),
    })),
    quicklist: quicklist.map((item) => ({
      id: formatInt64(item.id),
      text: sanitizePersistableText(item.text, MAX_QUICKLIST_TEXT_CHARS),
      done: item.done,
    })),
  };
}

export interface NotePage {
  readonly key: string;
  readonly noteId: Int64;
  readonly pageId: number;
  readonly startLine: number;
  readonly lineCount: number;
  readonly totalPages: number;
  readonly totalLines: number;
  readonly text: string;
}

export interface TelepromptScript {
  readonly id: string;
  readonly title: string;
  readonly body: string;
}

export interface TelepromptPage {
  readonly key: string;
  readonly fileId: string;
  readonly pageId: number;
  readonly startLine: number;
  readonly lineCount: number;
  readonly totalPages: number;
  readonly totalLines: number;
  readonly text: string;
}

export interface LocalEngineOptions {
  readonly clock: SessionClock;
  readonly locale?: string;
  readonly store?: G2AppsDataStore;
  readonly seed?: string;
  readonly initialNotes?: readonly LocalNote[];
  readonly initialQuicklist?: readonly LocalQuickItem[];
}

export interface LocalEngineSnapshot {
  readonly data: LocalAppsData;
  readonly persistenceError: string | null;
}

function splitNoteLines(body: string): string[] {
  const normalized = body.replace(/\r\n?/g, '\n');
  return normalized.split('\n');
}

function nextId(existing: readonly { readonly id: Int64 }[], step = 1): Int64 {
  let max = 0n;
  for (const item of existing) {
    const value = int64ToBigInt(item.id);
    if (value !== null && value > max) max = value;
  }
  const next = max + BigInt(step);
  if (next > INT64_MAX) {
    for (let candidate = 1n; candidate <= INT64_MAX; candidate += 1n) {
      if (!existing.some((item) => int64ToBigInt(item.id) === candidate)) return candidate;
    }
    return 1;
  }
  if (next < INT64_MIN) return 1;
  return next <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(next) : next;
}

function formatLocaleTime(nowMs: number, offsetMinutes: number, locale: string): string {
  try {
    const shifted = new Date(nowMs + offsetMinutes * 60_000);
    const formatter = new Intl.DateTimeFormat(locale, {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return formatter.format(shifted);
  } catch {
    return formatMonthDayTime(nowMs, offsetMinutes);
  }
}

/**
 * GATT-independent deterministic local app domain. It never touches BLE, SessionHost,
 * or React Native; all time/locale/persistence inputs are injected.
 */
export class G2AppsLocalEngine {
  private notes: LocalNote[];
  private quicklist: LocalQuickItem[];
  private customScript: { title: string; body: string } | null = null;
  private persistenceError: string | null = null;
  private readonly clock: SessionClock;
  private readonly locale: string;
  private readonly store: G2AppsDataStore | null;
  private readonly seed: string;

  constructor(options: LocalEngineOptions) {
    this.clock = options.clock;
    this.locale = options.locale ?? 'en-US';
    this.store = options.store ?? null;
    this.seed = options.seed ?? 'offline-r1';
    this.notes = options.initialNotes
      ? options.initialNotes.map((note) => ({
          id: note.id,
          title: sanitizePersistableText(note.title, MAX_NOTE_TITLE_CHARS),
          body: sanitizePersistableText(note.body, MAX_NOTE_BODY_CHARS),
        }))
      : MockBackend.sampleNotes().map((note) => ({
          id: note.id,
          title: note.title,
          body: note.body,
        }));
    this.quicklist = options.initialQuicklist
      ? options.initialQuicklist.map((item) => ({
          id: item.id,
          text: sanitizePersistableText(item.text, MAX_QUICKLIST_TEXT_CHARS),
          done: item.done,
        }))
      : MockBackend.sampleQuicklist().map((item) => ({
          id: item.id,
          text: item.text,
          done: item.done,
        }));
    requirePersistable(this.notes, this.quicklist);
    if (options.store !== undefined) this.loadPersisted(options.store);
  }

  private loadPersisted(store: G2AppsDataStore): void {
    let raw: unknown;
    try {
      raw = store.load();
    } catch (error) {
      this.persistenceError = `load_failed: ${error instanceof Error ? error.message : String(error)}`;
      return;
    }
    const parsed = parsePersistedG2AppsData(raw);
    if (!parsed.ok) {
      this.persistenceError = parsed.reason === 'empty' ? null : parsed.reason;
      return;
    }
    this.notes = parsed.data.notes.map((row) => ({
      id: parseInt64(row.id) ?? 1,
      title: row.title,
      body: row.body,
    }));
    this.quicklist = parsed.data.quicklist.map((row) => ({
      id: parseInt64(row.id) ?? 1,
      text: row.text,
      done: row.done,
    }));
    this.persistenceError = null;
  }

  private persist(): void {
    if (this.store === null) return;
    try {
      this.store.save(serializeG2AppsPersistedData(this.notes, this.quicklist));
      this.persistenceError = null;
    } catch (error) {
      this.persistenceError = error instanceof Error ? error.message : String(error);
    }
  }

  private nowMs(): number {
    const now = this.clock.date.now().getTime();
    if (!Number.isFinite(now)) throw new RangeError('Session clock returned an invalid date');
    return now;
  }

  offsetMinutes(atMs = this.nowMs()): number {
    const offset = this.clock.timeZone.offsetMinutesAt(atMs);
    if (!Number.isFinite(offset)) throw new RangeError('Session clock returned an invalid timezone offset');
    return offset;
  }

  nowText(): string {
    const now = this.nowMs();
    return formatLocaleTime(now, this.offsetMinutes(), this.locale);
  }

  unixSecondsBigInt(): bigint {
    return BigInt(Math.trunc(this.nowMs() / 1000));
  }

  snapshot(): LocalEngineSnapshot {
    const nowMs = this.nowMs();
    const offsetMinutes = this.offsetMinutes();
    const weather = MockBackend.weather();
    const events = MockBackend.calendar();
    const data: LocalAppsData = {
      locale: this.locale,
      timezoneOffsetMinutes: offsetMinutes,
      nowMs,
      timeText: formatLocaleTime(nowMs, offsetMinutes, this.locale),
      notes: this.notes.map((note) => ({ ...note })),
      quicklist: this.quicklist.map((item) => ({ ...item })),
      weather: { ...weather },
      events: events.map((event) => ({ ...event })),
    };
    return { data, persistenceError: this.persistenceError };
  }

  getPersistenceError(): string | null {
    return this.persistenceError;
  }

  allNotes(): readonly LocalNote[] {
    return this.notes;
  }

  allQuicklist(): readonly LocalQuickItem[] {
    return this.quicklist;
  }

  noteEntries(): NoteListEntry[] {
    return this.notes.map((note) => ({
      noteId: noteIdHex(note.id),
      title: note.title,
      displayTime: '',
      pinned: false,
      summary: note.body.replace(/\n/g, ' ').slice(0, 80),
    }));
  }

  findNote(id: Int64): LocalNote | null {
    const target = int64ToBigInt(id);
    if (target === null) return null;
    return this.notes.find((note) => int64ToBigInt(note.id) === target) ?? null;
  }

  findNoteByWireId(bytes: Uint8Array): LocalNote | null {
    const id = parseNoteIdBytes(bytes);
    return id === null ? null : this.findNote(id);
  }

  addNote(input: {
    readonly title?: string;
    readonly body: string;
    readonly id?: Int64;
  }): LocalNote | null {
    const body = sanitizePersistableText(input.body, MAX_NOTE_BODY_CHARS).trim();
    if (body.length === 0) return null;
    const id = input.id ?? nextId(this.notes);
    const fallbackTitle = `Memo ${formatInt64(id)}`;
    const title = sanitizePersistableText(input.title?.trim() || fallbackTitle, MAX_NOTE_TITLE_CHARS);
    const note: LocalNote = { id, title, body };
    const others = this.notes.filter((existing) => int64ToBigInt(existing.id) !== int64ToBigInt(id));
    const notes = [...others, note];
    requirePersistable(notes, this.quicklist);
    this.notes = notes;
    this.persist();
    return note;
  }

  deleteNote(id: Int64): boolean {
    const before = this.notes.length;
    this.notes = this.notes.filter((note) => int64ToBigInt(note.id) !== int64ToBigInt(id));
    if (this.notes.length === before) return false;
    this.persist();
    return true;
  }

  notePagesFor(note: LocalNote, linesPerPage = NOTE_LINES_PER_PAGE): NotePage[] {
    const lines = splitNoteLines(note.body);
    const effective = lines.length === 0 ? [''] : lines;
    const pages: NotePage[] = [];
    for (let start = 0; start < effective.length; start += linesPerPage) {
      const slice = effective.slice(start, start + linesPerPage);
      const pageId = pages.length;
      pages.push({
        key: `note:${formatInt64(note.id)}:page:${pageId}`,
        noteId: note.id,
        pageId,
        startLine: start,
        lineCount: slice.length,
        totalPages: Math.ceil(effective.length / linesPerPage),
        totalLines: effective.length,
        text: slice.join('\n'),
      });
    }
    return pages;
  }

  notePageFor(id: Int64, pageId: number): NotePage | null {
    const note = this.findNote(id);
    if (note === null) return null;
    const pages = this.notePagesFor(note);
    return pages.find((page) => page.pageId === pageId) ?? null;
  }

  telepromptSetCustom(title: string, body: string): TelepromptScript {
    const safeTitle = sanitizePersistableText(title.trim() || 'Custom script', MAX_NOTE_TITLE_CHARS);
    const safeBody = sanitizePersistableText(
      body.trim() || 'No teleprompt content to display.',
      MAX_NOTE_BODY_CHARS,
    );
    this.customScript = { title: safeTitle, body: safeBody };
    return { id: 'custom', title: safeTitle, body: safeBody };
  }

  telepromptScripts(): TelepromptScript[] {
    const scripts: TelepromptScript[] = [];
    if (this.customScript !== null) {
      scripts.push({ id: 'custom', title: this.customScript.title, body: this.customScript.body });
    }
    for (const note of this.notes) {
      scripts.push({ id: noteIdString(note.id), title: note.title, body: note.body });
    }
    if (scripts.length === 0) {
      scripts.push({
        id: 'demo',
        title: 'Demo teleprompt',
        body: 'Hello. This is the Odd Realities teleprompt demo.\nThis text appears on the glasses screen.\nPlease read it slowly.',
      });
    }
    return scripts;
  }

  telepromptPages(fileId: string): TelepromptPage[] {
    const script = this.telepromptScripts().find((candidate) => candidate.id === fileId)
      ?? this.telepromptScripts()[0];
    if (script === undefined) return [];
    const lines = splitNoteLines(script.body);
    const effective = lines.length === 0 ? [''] : lines;
    const pages: TelepromptPage[] = [];
    for (let start = 0; start < effective.length; start += TELEPROMPT_LINES_PER_PAGE) {
      const slice = effective.slice(start, start + TELEPROMPT_LINES_PER_PAGE);
      const pageId = pages.length;
      pages.push({
        key: `teleprompt:${script.id}:page:${pageId}`,
        fileId: script.id,
        pageId,
        startLine: start,
        lineCount: slice.length,
        totalPages: Math.ceil(effective.length / TELEPROMPT_LINES_PER_PAGE),
        totalLines: effective.length,
        text: slice.join('\n'),
      });
    }
    return pages;
  }

  findTelepromptPage(fileId: string, pageId: number): TelepromptPage | null {
    return this.telepromptPages(fileId).find((page) => page.pageId === pageId) ?? null;
  }

  quicklistAdd(text: string, done = false): LocalQuickItem | null {
    const safe = sanitizePersistableText(text, MAX_QUICKLIST_TEXT_CHARS).trim();
    if (safe.length === 0) return null;
    const item: LocalQuickItem = { id: nextId(this.quicklist), text: safe, done };
    const quicklist = [...this.quicklist, item];
    requirePersistable(this.notes, quicklist);
    this.quicklist = quicklist;
    this.persist();
    return item;
  }

  quicklistToggle(uid: Int64 | number): LocalQuickItem | null {
    const target = int64ToBigInt(uid);
    if (target === null) return null;
    let updated: LocalQuickItem | null = null;
    this.quicklist = this.quicklist.map((item) => {
      if (int64ToBigInt(item.id) !== target) return item;
      updated = { ...item, done: !item.done };
      return updated;
    });
    if (updated !== null) this.persist();
    return updated;
  }

  quicklistSetDone(uid: Int64 | number, done: boolean): LocalQuickItem | null {
    const target = int64ToBigInt(uid);
    if (target === null) return null;
    let updated: LocalQuickItem | null = null;
    this.quicklist = this.quicklist.map((item) => {
      if (int64ToBigInt(item.id) !== target) return item;
      updated = { ...item, done };
      return updated;
    });
    if (updated !== null) this.persist();
    return updated;
  }

  /** Inserts or replaces the item with this id, as the glasses' ITEM write names it. */
  quicklistUpsert(input: LocalQuickItem): LocalQuickItem {
    const target = int64ToBigInt(input.id);
    const item: LocalQuickItem = {
      id: input.id,
      text: sanitizePersistableText(input.text, MAX_QUICKLIST_TEXT_CHARS),
      done: input.done,
    };
    const exists = this.quicklist.some((existing) => int64ToBigInt(existing.id) === target);
    const quicklist = exists
      ? this.quicklist.map((existing) => (int64ToBigInt(existing.id) === target ? item : existing))
      : [...this.quicklist, item];
    requirePersistable(this.notes, quicklist);
    this.quicklist = quicklist;
    this.persist();
    return item;
  }

  replaceQuicklist(items: readonly LocalQuickItem[]): void {
    const quicklist = items.map((item) => ({
      id: item.id,
      text: sanitizePersistableText(item.text, MAX_QUICKLIST_TEXT_CHARS),
      done: item.done,
    }));
    requirePersistable(this.notes, quicklist);
    this.quicklist = quicklist;
    this.persist();
  }

  quicklistTimestamp(): bigint {
    return BigInt(Math.trunc(this.nowMs()));
  }

  translate(source: string, targetLang: string): { readonly src: string; readonly dst: string } {
    return { src: source, dst: MockBackend.translate(source, targetLang) };
  }

  static targetLangFromPair(pair: string): string {
    const parts = pair.split(/[-_>]/);
    const target = parts[1]?.trim();
    return target && target.length > 0 ? target : 'en';
  }

  translateSamples(pair: string): { readonly src: string; readonly dst: string }[] {
    const targetLang = G2AppsLocalEngine.targetLangFromPair(pair);
    return ['Hello', 'How is the weather today', "Tell me today's schedule"].map((src) => ({
      src,
      dst: MockBackend.translate(src, targetLang),
    }));
  }

  transcribeText(): string {
    return MockBackend.transcribeText(
      'Hello. Starting the Even dictation demo. Try recording today\'s meeting notes.',
    );
  }

  transcribeChunks(): string[] {
    return chunkByCodePoints(this.transcribeText(), 14);
  }

  draftVoiceChunks(): string[] {
    const full = MockBackend.transcribeText(
      "Today's meeting starts at 10 AM with the design review.",
    );
    return chunkByCodePoints(full, 12);
  }

  conversateSamples(): { readonly lines: string[]; readonly tags: string[] } {
    return {
      lines: [
        "Let's start today's meeting.",
        'The first agenda item is protocol cleanup.',
        'You can use the glasses and ring without Even.',
        'We will finish testing by next week.',
      ],
      tags: ['GENERAL', 'KEY', 'KEY', 'KEY'],
    };
  }

  conversateSummary(turns: readonly ConversateTurn[]): string {
    return MockBackend.conversateSummary(turns.map((turn) => turn.text));
  }

  conversatePrepChunks(note: LocalNote): string[] {
    return chunkByCodePoints(note.body, 120);
  }

  healthMetrics(): readonly {
    readonly dataType: number;
    readonly goal: number;
    readonly value: number;
    readonly avgValue: number;
    readonly minValue: number;
    readonly maxValue: number;
  }[] {
    return [
      { dataType: 2, goal: 8000, value: 4321, avgValue: 5200, minValue: 1200, maxValue: 9000 },
      { dataType: 3, goal: 500, value: 320, avgValue: 280, minValue: 0, maxValue: 600 },
      { dataType: 5, goal: 0, value: 68, avgValue: 64, minValue: 52, maxValue: 112 },
    ];
  }

  healthSleep(): {
    readonly gradeText: string;
    readonly startAt: bigint;
    readonly endAt: bigint;
    readonly segments: readonly { readonly state: number; readonly durationSec: number }[];
  } {
    const nowSec = this.unixSecondsBigInt();
    return {
      gradeText: 'Good',
      startAt: nowSec - 28800n,
      endAt: nowSec,
      segments: [
        { state: 1, durationSec: 900 },
        { state: 2, durationSec: 27900 },
      ],
    };
  }

  menuItems(): readonly {
    readonly itemType: number;
    readonly iconNum: number;
    readonly itemName: string;
    readonly itemAppId: number;
  }[] {
    return [
      { itemType: 0, iconNum: 1, itemName: 'Even AI', itemAppId: 0x07 },
      { itemType: 0, iconNum: 2, itemName: 'Translate', itemAppId: 0x05 },
      { itemType: 0, iconNum: 3, itemName: 'Teleprompt', itemAppId: 0x06 },
      { itemType: 0, iconNum: 4, itemName: 'Conversate', itemAppId: 0x0b },
      { itemType: 0, iconNum: 5, itemName: 'Quicklist', itemAppId: 0x0c },
      { itemType: 0, iconNum: 6, itemName: 'Notes', itemAppId: 0x12 },
      { itemType: 0, iconNum: 7, itemName: 'Health', itemAppId: 0x0e },
      { itemType: 0, iconNum: 8, itemName: 'Terminal', itemAppId: 0x30 },
      { itemType: 0, iconNum: 9, itemName: 'EvenHub', itemAppId: 0xe0 },
    ];
  }

  aiAnswer(question: string): string {
    return MockBackend.aiAnswer(
      question.trim().length === 0 ? 'What is on my schedule today?' : question,
      '',
      this.nowMs(),
      this.offsetMinutes(),
    );
  }

  sessionSeed(): string {
    return this.seed;
  }
}

/** Extracts decimal digits from a UI input; returns fallback for invalid text. */
export function parseIntegerInput(value: string, fallback: number, min = -2147483648, max = 2147483647): number {
  const trimmed = value.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
