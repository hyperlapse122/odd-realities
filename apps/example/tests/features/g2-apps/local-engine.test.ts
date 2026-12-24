import { describe, expect, it } from 'vitest';
import { MockBackend, QuicklistProto } from '@hyperlapse122/odd-realities-protocol';

import { createFixedClock } from '@hyperlapse122/odd-realities-react-native/session';
import {
  G2AppsLocalEngine,
  MAX_NOTE_BODY_CHARS,
  MAX_PERSISTED_NOTES,
  MemoryG2AppsDataStore,
  NOTE_LINES_PER_PAGE,
  TELEPROMPT_LINES_PER_PAGE,
  chunkByCodePoints,
  noteIdBytes,
  noteIdHex,
  noteIdString,
  parseIntegerInput,
  parseNoteIdBytes,
  parsePersistedG2AppsData,
  sanitizePersistableText,
  serializeG2AppsPersistedData,
} from '../../../src/features/g2-apps/local-engine';

// 2107-01-01T00:00:00Z, well beyond unsigned 32-bit Unix seconds.
const EPOCH_2107_MS = Date.UTC(2107, 0, 1, 0, 0, 0);

describe('G2AppsLocalEngine • notes', () => {
  it('paginates notes deterministically at 8 lines per page with stable keys', () => {
    const engine = new G2AppsLocalEngine({ clock: createFixedClock(1_700_000_000_000, 540) });
    const lines = Array.from({ length: 17 }, (_, index) => `line ${index + 1}`);
    const note = engine.addNote({ id: 42, title: 'Paged', body: lines.join('\n') });
    expect(note).not.toBeNull();
    if (note === null) return;
    const pages = engine.notePagesFor(note);
    expect(NOTE_LINES_PER_PAGE).toBe(8);
    expect(pages).toHaveLength(3);
    expect(pages.map((page) => page.key)).toEqual([
      'note:42:page:0',
      'note:42:page:1',
      'note:42:page:2',
    ]);
    expect(pages.map((page) => [page.startLine, page.lineCount])).toEqual([
      [0, 8],
      [8, 8],
      [16, 1],
    ]);
    expect(pages[0]?.text.split('\n')).toHaveLength(8);
    expect(pages[1]?.text.split('\n')[0]).toBe('line 9');
    expect(pages[2]?.text).toBe('line 17');
    expect(pages.every((page) => page.totalPages === 3 && page.totalLines === 17)).toBe(true);
    expect(engine.notePageFor(42, 1)?.key).toBe('note:42:page:1');
    expect(engine.notePageFor(42, 99)).toBeNull();
  });

  it('handles blank bodies as one empty page without inventing content', () => {
    const engine = new G2AppsLocalEngine({ clock: createFixedClock(1_700_000_000_000, 0) });
    const pages = engine.notePagesFor({ id: 1, title: 'Blank', body: '' });
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ key: 'note:1:page:0', lineCount: 1, text: '' });
  });

  it('preserves 64-bit note ids on the wire and when allocating new notes', () => {
    const big = '9223372036854775806';
    const engine = new G2AppsLocalEngine({
      clock: createFixedClock(1_700_000_000_000, 0),
      initialNotes: [{ id: BigInt(big), title: 'Big', body: 'Hello' }],
    });
    const wire = noteIdBytes(BigInt(big));
    expect(noteIdString(BigInt(big))).toBe(`n${big}`);
    expect(noteIdHex(BigInt(big))).toBe('00000000000000007FFFFFFFFFFFFFFE');
    expect(parseNoteIdBytes(wire)).toBe(BigInt(big));
    expect(parseNoteIdBytes(new TextEncoder().encode(`n${big}`))).toBeNull();
    expect(parseNoteIdBytes(new TextEncoder().encode('NaN'))).toBeNull();
    expect(engine.findNoteByWireId(wire)?.title).toBe('Big');

    const allocated = engine.addNote({ title: 'Max', body: 'Next' });
    expect(allocated?.id).toBe(BigInt('9223372036854775807'));
    const wrapped = engine.addNote({ title: 'Wrap', body: 'Wrapped' });
    expect(typeof wrapped?.id === 'bigint' ? wrapped.id > 0n : wrapped !== null && wrapped.id > 0).toBe(
      true,
    );
  });

  it('uses explicit clock and locale inputs without reading the host clock', () => {
    const seoul = new G2AppsLocalEngine({
      clock: createFixedClock(Date.UTC(2026, 0, 2, 15, 4, 5), 540),
      locale: 'ko-KR',
    });
    const newYork = new G2AppsLocalEngine({
      clock: createFixedClock(Date.UTC(2026, 0, 2, 15, 4, 5), -300),
      locale: 'en-US',
    });
    expect(seoul.nowText()).toContain('00:04');
    expect(newYork.nowText()).toMatch(/10:04/);
    expect(seoul.snapshot().data).toMatchObject({
      locale: 'ko-KR',
      timezoneOffsetMinutes: 540,
      nowMs: Date.UTC(2026, 0, 2, 15, 4, 5),
    });
    expect(seoul.unixSecondsBigInt()).toBe(BigInt(Date.UTC(2026, 0, 2, 15, 4, 5) / 1000));
  });
});

describe('G2AppsLocalEngine • teleprompt and quicklist', () => {
  it('paginates teleprompt scripts at 4 lines per page with stable keys', () => {
    const engine = new G2AppsLocalEngine({ clock: createFixedClock(1_700_000_000_000, 0) });
    const script = engine.telepromptSetCustom(
      'Launch script',
      ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'].join('\n'),
    );
    expect(script.id).toBe('custom');
    const pages = engine.telepromptPages('custom');
    expect(TELEPROMPT_LINES_PER_PAGE).toBe(4);
    expect(pages).toHaveLength(3);
    expect(pages.map((page) => page.key)).toEqual([
      'teleprompt:custom:page:0',
      'teleprompt:custom:page:1',
      'teleprompt:custom:page:2',
    ]);
    expect(pages.map((page) => page.lineCount)).toEqual([4, 4, 1]);
    expect(pages[2]?.text).toBe('nine');
    expect(engine.findTelepromptPage('custom', 2)?.key).toBe('teleprompt:custom:page:2');
    expect(engine.findTelepromptPage('custom', 3)).toBeNull();
  });

  it('keeps quicklist timestamps as 64-bit milliseconds instead of 32-bit ints', () => {
    const engine = new G2AppsLocalEngine({
      clock: createFixedClock(EPOCH_2107_MS, 0),
      initialQuicklist: [],
    });
    const item = engine.quicklistAdd('Buy milk');
    expect(item).not.toBeNull();
    const ts = engine.quicklistTimestamp();
    expect(ts).toBe(BigInt(EPOCH_2107_MS));
    expect(ts > 0xffff_ffffn).toBe(true);
    const uid = Number(item?.id ?? 1);
    const packet = QuicklistProto.fullUpdate(7, [
      {
        uid,
        index: 0,
        isCompleted: false,
        timestamp: ts,
        title: item?.text ?? '',
      },
    ]);
    const parsed = QuicklistProto.parse(packet);
    const parsedItem = parsed.multItems?.items[0];
    expect(parsedItem?.timestamp).toBe(ts);
    expect(parsedItem?.uid).toBe(uid);
    expect(parsedItem?.title).toBe('Buy milk');
  });

  it('adds, toggles and replaces quicklist items deterministically', () => {
    const engine = new G2AppsLocalEngine({
      clock: createFixedClock(1_700_000_000_000, 0),
      initialQuicklist: [],
    });
    const first = engine.quicklistAdd('Task A');
    const second = engine.quicklistAdd('Task B', true);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(engine.allQuicklist().map((item) => item.text)).toEqual(['Task A', 'Task B']);
    expect(engine.quicklistToggle(first?.id ?? 1)?.done).toBe(true);
    expect(engine.quicklistSetDone(second?.id ?? 2, false)?.done).toBe(false);
    engine.replaceQuicklist([{ id: 99, text: 'Only', done: true }]);
    expect(engine.snapshot().data.quicklist).toEqual([{ id: 99, text: 'Only', done: true }]);
  });
});

describe('G2AppsLocalEngine • offline domain behavior', () => {
  it('uses MockBackend samples for translation, transcription, conversation, health and calendar', () => {
    const engine = new G2AppsLocalEngine({ clock: createFixedClock(EPOCH_2107_MS, 540) });
    const translated = engine.translate('Hello', G2AppsLocalEngine.targetLangFromPair('en-ko'));
    expect(translated).toEqual({ src: 'Hello', dst: MockBackend.translate('Hello', 'ko') });
    expect(engine.translateSamples('en-ko').length).toBeGreaterThan(0);
    expect(engine.transcribeChunks().join('')).toBe(engine.transcribeText());
    expect(engine.draftVoiceChunks().join('').length).toBeGreaterThan(0);
    const conversation = engine.conversateSamples();
    expect(conversation.lines.length).toBeGreaterThan(0);
    expect(
      engine.conversateSummary([
        { speaker: 'them', text: 'Hi' },
        { speaker: 'me', text: 'Hello' },
      ]),
    ).toContain('Hi');
    const health = engine.healthMetrics();
    expect(health.length).toBeGreaterThan(0);
    for (const metric of health) {
      expect(metric.value).toBeGreaterThanOrEqual(0);
      expect(metric.dataType).toBeGreaterThan(0);
    }
    const sleep = engine.healthSleep();
    expect(sleep.segments.length).toBeGreaterThan(0);
    expect(engine.snapshot().data.weather.city.length).toBeGreaterThan(0);
    expect(engine.snapshot().data.events.length).toBeGreaterThan(0);
  });

  it('keeps unicode code points intact when chunking for text frames', () => {
    const chunks = chunkByCodePoints('Hi 👋🏽 there', 3);
    expect(chunks).toEqual(['Hi ', '👋🏽 ', 'the', 're']);
    expect(chunks.join('')).toBe('Hi 👋🏽 there');
    expect(chunkByCodePoints('', 3)).toEqual(['']);
  });

  it('parses integer inputs strictly with fallbacks and bounds', () => {
    expect(parseIntegerInput('42', 0)).toBe(42);
    expect(parseIntegerInput(' 0x10 ', 7)).toBe(7);
    expect(parseIntegerInput('abc', 7)).toBe(7);
    expect(parseIntegerInput('99999999999999999999', 7)).toBe(7);
    expect(parseIntegerInput('100', 0, 0, 10)).toBe(10);
    expect(parseIntegerInput('-5', 0, 0, 10)).toBe(0);
  });
});

describe('G2Apps persistence boundary', () => {
  it('round-trips only version, notes and quicklist through a store', () => {
    const store = new MemoryG2AppsDataStore();
    const first = new G2AppsLocalEngine({
      clock: createFixedClock(EPOCH_2107_MS, 0),
      store,
      initialNotes: [],
      initialQuicklist: [],
    });
    const note = first.addNote({ title: 'Keep', body: 'Safe body\nline 2' });
    first.quicklistAdd('Keep task');
    expect(first.getPersistenceError()).toBeNull();
    const dumped = store.dump() as Record<string, unknown>;
    expect(Object.keys(dumped).sort()).toEqual(['notes', 'quicklist', 'version']);
    expect(JSON.stringify(dumped)).not.toMatch(/session|token|password|device|auth/i);

    const reloaded = new G2AppsLocalEngine({
      clock: createFixedClock(EPOCH_2107_MS, 0),
      store,
    });
    expect(reloaded.allNotes().map((row) => row.title)).toEqual(['Keep']);
    expect(reloaded.allNotes()[0]?.id).toBe(note?.id);
    expect(reloaded.allQuicklist().map((row) => row.text)).toEqual(['Keep task']);
    expect(reloaded.getPersistenceError()).toBeNull();
  });

  it('rejects disallowed session/device/token fields instead of loading or overwriting them', () => {
    const store = new MemoryG2AppsDataStore();
    store.save({
      version: 1,
      notes: [{ id: '1', title: 'a', body: 'b' }],
      quicklist: [],
      token: 'secret-session-token',
    } as never);
    const engine = new G2AppsLocalEngine({ clock: createFixedClock(1_700_000_000_000, 0), store });
    expect(engine.getPersistenceError()).toBe('disallowed_root_field');
    engine.addNote({ title: 'New', body: 'Body' });
    expect((store.dump() as { token?: string }).token).toBeUndefined();
    expect(Object.keys(store.dump() as object).sort()).toEqual(['notes', 'quicklist', 'version']);
  });

  it('validates persisted shapes, ids, counts and sizes strictly', () => {
    expect(parsePersistedG2AppsData(null)).toEqual({ ok: false, reason: 'empty' });
    expect(parsePersistedG2AppsData([])).toEqual({ ok: false, reason: 'root_not_object' });
    expect(parsePersistedG2AppsData({ version: 2, notes: [], quicklist: [] })).toEqual({
      ok: false,
      reason: 'unsupported_version',
    });
    expect(parsePersistedG2AppsData({ version: 1, notes: 'x', quicklist: [] })).toEqual({
      ok: false,
      reason: 'notes_not_array',
    });
    expect(
      parsePersistedG2AppsData({
        version: 1,
        notes: Array.from({ length: MAX_PERSISTED_NOTES + 1 }, (_, i) => ({
          id: String(i + 1),
          title: 't',
          body: 'b',
        })),
        quicklist: [],
      }),
    ).toEqual({ ok: false, reason: 'too_many_notes' });
    expect(
      parsePersistedG2AppsData({
        version: 1,
        notes: [{ id: 'not-a-number', title: 't', body: 'b' }],
        quicklist: [],
      }),
    ).toEqual({ ok: false, reason: 'invalid_note_id' });
    expect(
      parsePersistedG2AppsData({
        version: 1,
        notes: [{ id: '1', title: 't', body: 'b', extra: true }],
        quicklist: [],
      }),
    ).toEqual({ ok: false, reason: 'invalid_note_field' });
    expect(
      parsePersistedG2AppsData({
        version: 1,
        notes: [],
        quicklist: [{ id: '1', text: 't', done: 'yes' }],
      }),
    ).toEqual({ ok: false, reason: 'invalid_quicklist_entry' });
    expect(
      parsePersistedG2AppsData({
        version: 1,
        notes: [{ id: '1', title: 't', body: 'x'.repeat(MAX_NOTE_BODY_CHARS * 2 + 1) }],
        quicklist: [],
      }),
    ).toEqual({ ok: false, reason: 'note_text_too_long' });
  });

  it('sanitizes control characters and truncates over-long text on serialize', () => {
    expect(sanitizePersistableText('a\u0000b\u0007c\r\nd\te', 100)).toBe('abc\nd\te');
    expect(sanitizePersistableText('abc😀def', 4)).toBe('abc😀');
    const serialized = serializeG2AppsPersistedData(
      [
        {
          id: 7,
          title: 'T\u0001',
          body: 'x'.repeat(MAX_NOTE_BODY_CHARS + 50),
        },
      ],
      [{ id: 8, text: 'q'.repeat(500), done: false }],
    );
    expect(serialized.notes[0]?.title).toBe('T');
    expect(Array.from(serialized.notes[0]?.body ?? '').length).toBe(MAX_NOTE_BODY_CHARS);
    expect(Array.from(serialized.quicklist[0]?.text ?? '').length).toBe(200);
    const parsed = parsePersistedG2AppsData(serialized);
    expect(parsed.ok).toBe(true);
  });
});
