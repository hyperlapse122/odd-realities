import { describe, expect, it } from 'vitest';

import {
  createEvenNotifications,
  type EvenNotificationsNativeModule,
} from '../../../modules/even-notifications/src/even-notifications';
import { parseStrictHex, logPayloadAsUtf8, sanitizeUtf8ForDisplay } from '../../../src/features/tools/hex';
import {
  applyPersistedToolsSettings,
  parsePersistedToolsSettings,
  serializeToolsSettings,
  TOOLS_STORAGE_VERSION,
} from '../../../src/features/tools/storage';
import {
  createInitialToolsSettingsState,
  type NoteRecord,
  type QuickItemRecord,
} from '../../../src/features/tools/types';
import { createToolsSettingsPresenter } from '../../../src/features/tools/presenter';
import { createHarness, MemoryStorage, FIXED_EPOCH_MS } from './harness';

describe('strict hex parsing and safe log display', () => {
  it('accepts only even-length hexadecimal input while ignoring safe whitespace', () => {
    const parsed = parseStrictHex('  AA\t21\n01\r80 ');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(Array.from(parsed.bytes)).toEqual([0xaa, 0x21, 0x01, 0x80]);
    for (const bad of ['', '   ', '0', 'abc', 'GG', '0x12', '12 3', '１２']) {
      const result = parseStrictHex(bad);
      expect(result.ok, bad).toBe(false);
    }
    const odd = parseStrictHex('123');
    expect(odd.ok).toBe(false);
    if (!odd.ok) expect(odd.error).toContain('even');
  });

  it('renders UTF-8 log payloads safely and escapes control characters', () => {
    const bytes = Uint8Array.from([0x68, 0x69, 0x0a, 0x74, 0x09, 0x01, 0xff, 0xe2, 0x9c, 0x93]);
    const display = sanitizeUtf8ForDisplay(bytes);
    expect(display).toContain('hi\\nt');
    expect(display).toContain('\\t');
    expect(display).toContain('\\x01');
    expect(display).not.toContain('\n');
    expect(display).not.toContain('\t');
    expect(logPayloadAsUtf8(null)).toBeNull();
    expect(logPayloadAsUtf8('[redacted]')).toBe('[redacted]');
    expect(logPayloadAsUtf8('zz')).toBe('[invalid hex]');
    expect(logPayloadAsUtf8('6869...')).toBe('hi...');
  });
});

describe('portable local tools/settings storage', () => {
  it('round-trips preferences, lists, notes, quicklist, weather, and ownership', () => {
    const notes: NoteRecord[] = [{ id: 2, title: 'Title', body: 'Body' }];
    const quicklist: QuickItemRecord[] = [{ id: 3, text: 'Todo', done: true }];
    const base = createInitialToolsSettingsState();
    const state = {
      ...base,
      notificationPrefs: {
        enabled: false,
        autoDisplay: false,
        durationSec: 15,
        avoidDisturb: true,
        forwardIncoming: true,
      },
      whitelistApps: [{ id: 'com.example.app', name: 'Example' }],
      fileService: { ...base.fileService, whitelistDisabled: true },
      notes,
      quicklist,
      weather: { city: 'Seoul', tempC: 21, condition: 'Clear', icon: 4 },
      events: [{ title: 'Review', time: '10:00', location: 'Room A' }],
      lastTranslation: { input: 'hello', output: '\uc548\ub155', target: 'ko' },
      ownership: {
        ...base.ownership,
        pairedRingAddress: '02:00:00:00:00:01',
        pairedRingName: 'EVEN R1_0001',
        lastDeviceAddress: '02:00:00:00:00:02',
        lastDeviceName: 'Even G2',
        lastDeviceFamily: 'G2',
        linkedToGlasses: true,
      },
    };
    const serialized = serializeToolsSettings(state);
    expect(JSON.parse(serialized).version).toBe(TOOLS_STORAGE_VERSION);
    const parsed = parsePersistedToolsSettings(serialized);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const applied = applyPersistedToolsSettings(base, parsed.data);
    expect(applied.notificationPrefs).toEqual(state.notificationPrefs);
    expect(applied.whitelistApps).toEqual(state.whitelistApps);
    expect(applied.fileService.whitelistDisabled).toBe(true);
    expect(applied.notes).toEqual(notes);
    expect(applied.quicklist).toEqual(quicklist);
    expect(applied.weather).toEqual(state.weather);
    expect(applied.events).toEqual(state.events);
    expect(applied.lastTranslation).toEqual(state.lastTranslation);
    expect(applied.ownership).toMatchObject({
      pairedRingAddress: '02:00:00:00:00:01',
      pairedRingName: 'EVEN R1_0001',
      lastDeviceAddress: '02:00:00:00:00:02',
      lastDeviceName: 'Even G2',
      lastDeviceFamily: 'G2',
      linkedToGlasses: false,
    });
  });

  it('reports corrupt and version-mismatched records deterministically', () => {
    const cases: Array<[string, string, string]> = [
      ['{broken', 'JSON', 'not valid JSON'],
      ['[]', 'object', 'not an object'],
      ['{}', 'version', 'Unsupported stored settings version'],
      [
        JSON.stringify({ version: TOOLS_STORAGE_VERSION }),
        'ownership',
        'ownership section is corrupt',
      ],
    ];
    for (const [raw, _fragment, expected] of cases) {
      const parsed = parsePersistedToolsSettings(raw);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error).toContain(expected);
    }
    const partial = parsePersistedToolsSettings(
      JSON.stringify({
        version: TOOLS_STORAGE_VERSION,
        ownership: {},
        notificationPrefs: { durationSec: 500, enabled: 'yes' },
        whitelistApps: 'bad',
        notes: [{ id: 'x', title: 1, body: 2 }],
        quicklist: [{ id: 1, text: 'ok', done: 'no' }],
        weather: { city: 'Bad', tempC: 'hot', condition: 'x' },
        events: [{ title: 1, time: 2, location: 3 }],
        lastTranslation: { input: 'only' },
      }),
    );
    expect(partial.ok).toBe(true);
    if (!partial.ok) return;
    expect(partial.data.notificationPrefs.durationSec).toBe(30);
    expect(partial.data.notificationPrefs.enabled).toBe(true);
    const defaults = createInitialToolsSettingsState();
    expect(partial.data.whitelistApps).toEqual(defaults.whitelistApps);
    expect(partial.data.notes).toEqual([]);
    expect(partial.data.quicklist).toEqual([]);
    expect(partial.data.weather).toEqual(defaults.weather);
    expect(partial.data.events).toEqual([]);
    expect(partial.data.lastTranslation).toBeNull();
  });

  it('loads missing, corrupt, read-error, loaded, and write-error storage through the feature', async () => {
    const missingStorage = new MemoryStorage(null);
    const missing = createHarness({ storage: missingStorage });
    try {
      await missing.feature.load();
      expect(missing.state().storageStatus).toBe('missing');
      expect(missing.state().storageError).toBeNull();
    } finally {
      await missing.dispose();
    }

    const corruptStorage = new MemoryStorage('{not json');
    const corrupt = createHarness({ storage: corruptStorage });
    try {
      await corrupt.feature.load();
      expect(corrupt.state().storageStatus).toBe('corrupt');
      expect(corrupt.state().storageError).toContain('JSON');
      const presenter = createToolsSettingsPresenter(corrupt.snapshot()).tools;
      expect(presenter.storageText).toContain('corrupt');
      expect(presenter.errors.some((entry) => entry.includes('Storage:'))).toBe(true);
    } finally {
      await corrupt.dispose();
    }

    const errorStorage = new MemoryStorage(null);
    errorStorage.readError = new Error('disk offline');
    const errored = createHarness({ storage: errorStorage });
    try {
      await errored.feature.load();
      expect(errored.state().storageStatus).toBe('error');
      expect(errored.state().storageError).toContain('disk offline');
    } finally {
      await errored.dispose();
    }

    const writeStorage = new MemoryStorage(null);
    writeStorage.writeError = new Error('read-only disk');
    const writer = createHarness({ storage: writeStorage });
    try {
      await writer.feature.actions.mockAddNote('Note', 'Body');
      await writer.feature.core.flushPersistence();
      expect(writeStorage.writes).toBeGreaterThan(0);
      expect(writer.state().storageStatus).toBe('error');
      expect(writer.state().storageError).toContain('read-only disk');
      expect(writer.state().notes).toHaveLength(1);
    } finally {
      await writer.dispose();
    }
  });
});

describe('even-notifications portable wrapper', () => {
  it('reports unsupported public API on iOS and missing module on Android', async () => {
    const ios = createEvenNotifications(null, 'ios');
    expect(ios.isSupported()).toBe(false);
    expect(await ios.getStatus()).toEqual({
      supported: false,
      available: false,
      accessGranted: false,
      permissionGranted: false,
      reason: 'unsupported_platform',
    });
    expect(await ios.openAccessSettings()).toEqual({
      ok: false,
      reason: 'unsupported_platform',
    });
    expect((await ios.requestPermission()).reason).toBe('unsupported_platform');
    expect(await ios.getInterruptionFilter()).toBeNull();
    expect(await ios.drainEvents()).toEqual([]);
    await expect(ios.ackEvents(3)).resolves.toBeUndefined();
    expect(() => ios.subscribe(() => {})()).not.toThrow();
    await expect(ios.setCaptureEnabled(true)).resolves.toBeUndefined();

    const androidMissing = createEvenNotifications(null, 'android');
    expect((await androidMissing.getStatus()).reason).toBe('module_unavailable');
    expect(await androidMissing.openAccessSettings()).toEqual({
      ok: false,
      reason: 'module_unavailable',
    });
  });

  it('normalizes native payloads, ignores malformed events, and keeps teardown safe', async () => {
    let removed = 0;
    const listenerEvents: unknown[] = [];
    const native: EvenNotificationsNativeModule = {
      async getStatus() {
        return {
          supported: true,
          available: true,
          accessGranted: true,
          permissionGranted: false,
          reason: null,
        };
      },
      async openAccessSettings() {
        return { ok: false, reason: 'launch_failed' };
      },
      async requestPermission() {
        return {
          supported: true,
          available: true,
          accessGranted: false,
          permissionGranted: true,
          reason: null,
        };
      },
      async getInterruptionFilter() {
        return 2;
      },
      async drainEvents() {
        return [
          {
            type: 'posted',
            sequence: 2,
            key: 'k2',
            packageName: 'pkg',
            appName: 'App',
            title: 'T',
            subtitle: 'S',
            message: 'M',
            timeMs: 20,
          },
          { type: 'bogus', sequence: 1 },
          {
            type: 'removed',
            sequence: 1,
            key: 'k1',
            packageName: 'pkg',
            appName: 'App',
            title: '',
            subtitle: '',
            message: '',
            timeMs: 10,
          },
        ];
      },
      async setCaptureEnabled() {
        throw new Error('native failure');
      },
      addListener(_eventName, listener) {
        listenerEvents.push(listener);
        return {
          remove() {
            removed += 1;
          },
        };
      },
    };
    const api = createEvenNotifications(native, 'android');
    expect(api.isSupported()).toBe(true);
    expect(await api.getStatus()).toMatchObject({
      supported: true,
      accessGranted: true,
      permissionGranted: false,
    });
    expect(await api.openAccessSettings()).toEqual({ ok: false, reason: 'launch_failed' });
    expect((await api.requestPermission()).permissionGranted).toBe(true);
    expect(await api.getInterruptionFilter()).toBe(2);
    const events = await api.drainEvents();
    expect(events.map((event) => event.sequence)).toEqual([1, 2]);
    let received = 0;
    const unsubscribe = api.subscribe(() => {
      received += 1;
    });
    const listener = listenerEvents[0];
    expect(typeof listener).toBe('function');
    if (typeof listener === 'function') {
      listener({
        type: 'posted',
        sequence: 3,
        key: 'k3',
        packageName: 'pkg',
        appName: 'App',
        title: 'T',
        subtitle: '',
        message: 'M',
        timeMs: 30,
      });
      listener({ type: 'posted', sequence: 'bad' });
    }
    expect(received).toBe(1);
    unsubscribe();
    expect(removed).toBe(1);
    await expect(api.setCaptureEnabled(true)).resolves.toBeUndefined();
  });
});

describe('presenter formatting', () => {
  it('orders errors deterministically and formats console logs with filters', async () => {
    const harness = createHarness();
    try {
      harness.host.apply((current) => ({
        ...current,
        configError: 'bad config',
        errorState: {
          code: 'session_code',
          message: 'session message',
          source: 'g2_r',
          at: FIXED_EPOCH_MS,
        },
        logs: [
          {
            id: 1,
            timeMs: FIXED_EPOCH_MS,
            dir: 'TX',
            tag: 'G2',
            label: 'LABEL_A',
            summary: 'hello world',
            hex: '68656c6c6f',
            redacted: false,
          },
          {
            id: 2,
            timeMs: FIXED_EPOCH_MS + 1,
            dir: 'RX',
            tag: 'R1',
            label: 'LABEL_B',
            summary: 'secret',
            hex: '[redacted]',
            redacted: true,
          },
          {
            id: 3,
            timeMs: FIXED_EPOCH_MS + 2,
            dir: 'SYS',
            tag: 'HUB',
            label: 'LABEL_C',
            summary: 'newline safe',
            hex: '610a62',
            redacted: false,
          },
        ],
      }));
      const presenters = createToolsSettingsPresenter(harness.snapshot());
      expect(presenters.tools.errors[0]).toContain('Config error: bad config');
      expect(presenters.tools.errors[1]).toContain('Session error: session_code');
      expect(presenters.tools.storageText).toContain('memory only');
      expect(presenters.settings.errors[0]).toContain('Config error');
      expect(presenters.console.errors[0]).toContain('Config error');
      expect(presenters.console.totalLogs).toBe(3);
      const allHex = presenters.console.formatLogs({ query: '', format: 'hex', direction: 'ALL' });
      expect(allHex.map((line) => line.label)).toEqual(['LABEL_A', 'LABEL_B', 'LABEL_C']);
      expect(allHex[0]?.payload).toBe('68656c6c6f');
      const utf8 = presenters.console.formatLogs({ query: 'hello', format: 'utf8', direction: 'TX' });
      expect(utf8).toHaveLength(1);
      expect(utf8[0]?.payload).toBe('hello');
      const escaped = presenters.console.formatLogs({ query: 'newline', format: 'utf8', direction: 'SYS' });
      expect(escaped[0]?.payload).toBe('a\\nb');
      const limited = presenters.console.formatLogs({ query: '', format: 'hex', direction: 'ALL' });
      expect(limited).toHaveLength(3);
    } finally {
      await harness.dispose();
    }
  });
});
