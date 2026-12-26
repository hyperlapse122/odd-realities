import type { WhitelistApp } from '@hyperlapse122/odd-realities-protocol';

import {
  clampDuration,
  createInitialToolsSettingsState,
  DEFAULT_NOTIFICATION_PREFS,
  type CalendarEventState,
  type NoteRecord,
  type NotificationPrefs,
  type QuickItemRecord,
  type ToolsSettingsState,
  type TranslationResult,
  type WeatherState,
} from './types';

export const TOOLS_STORAGE_VERSION = 1;

export interface ToolsSettingsStorage {
  read(): Promise<string | null>;
  write(serialized: string): Promise<void>;
  clear(): Promise<void>;
}

export interface PersistedToolsSettings {
  readonly version: typeof TOOLS_STORAGE_VERSION;
  readonly notificationPrefs: NotificationPrefs;
  readonly whitelistApps: readonly WhitelistApp[];
  readonly whitelistDisabled: boolean;
  readonly notes: readonly NoteRecord[];
  readonly quicklist: readonly QuickItemRecord[];
  readonly weather: WeatherState;
  readonly events: readonly CalendarEventState[];
  readonly lastTranslation: TranslationResult | null;
  readonly ownership: {
    readonly pairedRingAddress: string | null;
    readonly pairedRingName: string | null;
    readonly lastDeviceName: string | null;
    readonly lastDeviceAddress: string | null;
    readonly lastDeviceFamily: string | null;
  };
}

export type ParsePersistedResult =
  | { readonly ok: true; readonly data: PersistedToolsSettings }
  | { readonly ok: false; readonly error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function parsePrefs(value: unknown): NotificationPrefs {
  if (!isRecord(value)) return DEFAULT_NOTIFICATION_PREFS;
  const duration = typeof value.durationSec === 'number'
    ? clampDuration(value.durationSec)
    : DEFAULT_NOTIFICATION_PREFS.durationSec;
  return {
    enabled: readBoolean(value.enabled, DEFAULT_NOTIFICATION_PREFS.enabled),
    autoDisplay: readBoolean(value.autoDisplay, DEFAULT_NOTIFICATION_PREFS.autoDisplay),
    durationSec: duration,
    avoidDisturb: readBoolean(value.avoidDisturb, DEFAULT_NOTIFICATION_PREFS.avoidDisturb),
    forwardIncoming: readBoolean(value.forwardIncoming, DEFAULT_NOTIFICATION_PREFS.forwardIncoming),
  };
}

function parseWhitelistApps(value: unknown, fallback: readonly WhitelistApp[]): readonly WhitelistApp[] {
  if (!Array.isArray(value)) return fallback;
  const apps: WhitelistApp[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (id.length === 0) continue;
    apps.push({ id, name: name.length > 0 ? name : id });
    if (apps.length >= 60) break;
  }
  return apps;
}

function parseNotes(value: unknown, fallback: readonly NoteRecord[]): readonly NoteRecord[] {
  if (!Array.isArray(value)) return fallback;
  const notes: NoteRecord[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = item.id;
    const title = item.title;
    const body = item.body;
    if (typeof id !== 'number' || !Number.isFinite(id)) continue;
    if (typeof title !== 'string' || typeof body !== 'string') continue;
    notes.push({ id, title, body });
  }
  return notes;
}

function parseQuicklist(value: unknown, fallback: readonly QuickItemRecord[]): readonly QuickItemRecord[] {
  if (!Array.isArray(value)) return fallback;
  const items: QuickItemRecord[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = item.id;
    const text = item.text;
    const done = item.done;
    if (typeof id !== 'number' || !Number.isFinite(id)) continue;
    if (typeof text !== 'string' || typeof done !== 'boolean') continue;
    items.push({ id, text, done });
  }
  return items;
}

function parseWeather(value: unknown, fallback: WeatherState): WeatherState {
  if (!isRecord(value)) return fallback;
  const city = value.city;
  const tempC = value.tempC;
  const condition = value.condition;
  const icon = value.icon;
  if (typeof city !== 'string' || typeof condition !== 'string') return fallback;
  if (typeof tempC !== 'number' || !Number.isFinite(tempC)) return fallback;
  return {
    city,
    tempC,
    condition,
    icon: typeof icon === 'number' && Number.isFinite(icon) ? icon : fallback.icon,
  };
}

function parseEvents(value: unknown, fallback: readonly CalendarEventState[]): readonly CalendarEventState[] {
  if (!Array.isArray(value)) return fallback;
  const events: CalendarEventState[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const title = item.title;
    const time = item.time;
    const location = item.location;
    if (typeof title !== 'string' || typeof time !== 'string' || typeof location !== 'string') continue;
    events.push({ title, time, location });
  }
  return events;
}

function parseTranslation(value: unknown): TranslationResult | null {
  if (!isRecord(value)) return null;
  const input = value.input;
  const output = value.output;
  const target = value.target;
  if (typeof input !== 'string' || typeof output !== 'string' || typeof target !== 'string') return null;
  return { input, output, target };
}

function parseOwnership(value: unknown): PersistedToolsSettings['ownership'] {
  if (!isRecord(value)) {
    return {
      pairedRingAddress: null,
      pairedRingName: null,
      lastDeviceName: null,
      lastDeviceAddress: null,
      lastDeviceFamily: null,
    };
  }
  return {
    pairedRingAddress: readStringOrNull(value.pairedRingAddress),
    pairedRingName: readStringOrNull(value.pairedRingName),
    lastDeviceName: readStringOrNull(value.lastDeviceName),
    lastDeviceAddress: readStringOrNull(value.lastDeviceAddress),
    lastDeviceFamily: readStringOrNull(value.lastDeviceFamily),
  };
}

export function parsePersistedToolsSettings(raw: string): ParsePersistedResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Stored settings are not valid JSON' };
  }
  if (!isRecord(parsed)) {
    return { ok: false, error: 'Stored settings are not an object' };
  }
  if (parsed.version !== TOOLS_STORAGE_VERSION) {
    return { ok: false, error: `Unsupported stored settings version: ${String(parsed.version)}` };
  }
  const defaults = createInitialToolsSettingsState();
  if (!isRecord(parsed.ownership)) {
    return { ok: false, error: 'Stored settings ownership section is corrupt' };
  }
  return {
    ok: true,
    data: {
      version: TOOLS_STORAGE_VERSION,
      notificationPrefs: parsePrefs(parsed.notificationPrefs),
      whitelistApps: parseWhitelistApps(parsed.whitelistApps, defaults.whitelistApps),
      whitelistDisabled: readBoolean(parsed.whitelistDisabled, false),
      notes: parseNotes(parsed.notes, defaults.notes),
      quicklist: parseQuicklist(parsed.quicklist, defaults.quicklist),
      weather: parseWeather(parsed.weather, defaults.weather),
      events: parseEvents(parsed.events, defaults.events),
      lastTranslation: parseTranslation(parsed.lastTranslation),
      ownership: parseOwnership(parsed.ownership),
    },
  };
}

export function serializeToolsSettings(state: ToolsSettingsState): string {
  const persisted: PersistedToolsSettings = {
    version: TOOLS_STORAGE_VERSION,
    notificationPrefs: state.notificationPrefs,
    whitelistApps: state.whitelistApps,
    whitelistDisabled: state.fileService.whitelistDisabled,
    notes: state.notes,
    quicklist: state.quicklist,
    weather: state.weather,
    events: state.events,
    lastTranslation: state.lastTranslation,
    ownership: {
      pairedRingAddress: state.ownership.pairedRingAddress,
      pairedRingName: state.ownership.pairedRingName,
      lastDeviceName: state.ownership.lastDeviceName,
      lastDeviceAddress: state.ownership.lastDeviceAddress,
      lastDeviceFamily: state.ownership.lastDeviceFamily,
    },
  };
  return JSON.stringify(persisted);
}

export function applyPersistedToolsSettings(
  state: ToolsSettingsState,
  persisted: PersistedToolsSettings,
): ToolsSettingsState {
  return {
    ...state,
    notificationPrefs: persisted.notificationPrefs,
    whitelistApps: persisted.whitelistApps,
    notes: persisted.notes,
    quicklist: persisted.quicklist,
    weather: persisted.weather,
    events: persisted.events,
    lastTranslation: persisted.lastTranslation,
    ownership: {
      ...state.ownership,
      ...persisted.ownership,
    },
    fileService: {
      ...state.fileService,
      whitelistDisabled: persisted.whitelistDisabled,
    },
  };
}
