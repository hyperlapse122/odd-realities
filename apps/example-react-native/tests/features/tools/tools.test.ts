import { describe, expect, it } from 'vitest';
import {
  DevCfgCmd,
  DevCfgProto,
  DeviceKind,
  EvenHubProto,
  G2Sid,
  MockBackend,
  RingProtocol,
} from '@hyperlapse122/odd-realities-protocol';

import type { ToolsSessionControl } from '../../../src/features/tools/core';
import type { SessionClock } from '@hyperlapse122/odd-realities-react-native/session';
import { DEFAULT_DEVICES } from '../../session/fake-transport';
import {
  bytesEqual,
  createHarness,
  encodedG2Payloads,
  FIXED_EPOCH_MS,
  FIXED_OFFSET_MINUTES,
  MemoryStorage,
  settle,
} from './harness';
import { waitFor } from '../../support/wait';

interface FakeControl extends ToolsSessionControl {
  readonly calls: string[];
  connectError?: Error;
  retryError?: Error;
  unbondResult?: { removed?: boolean; supported?: boolean; reason?: string | null };
}

function createControl(): FakeControl {
  const calls: string[] = [];
  const control: FakeControl = {
    calls,
    async disconnect(role) {
      calls.push(`disconnect:${role}`);
    },
    startScan() {
      calls.push('startScan');
    },
    stopScan() {
      calls.push('stopScan');
    },
    async connect(role, device) {
      calls.push(`connect:${role}:${device.id}`);
      if (control.connectError !== undefined) throw control.connectError;
    },
    async unbond(address) {
      calls.push(`unbond:${address}`);
      return control.unbondResult ?? { supported: true, removed: true, reason: null };
    },
    async retryG2Auth() {
      calls.push('retryG2Auth');
      if (control.retryError !== undefined) throw control.retryError;
    },
  };
  return control;
}

function setNotReady(harness: ReturnType<typeof createHarness>): void {
  harness.host.apply((current) => ({
    ...current,
    scan: { status: 'idle', devices: [], error: null },
    g2: {
      ...current.g2,
      right: { ...current.g2.right, ready: false },
      left: { ...current.g2.left, ready: false },
      auth: { status: 'idle', result: null, error: null },
    },
    r1: {
      ...current.r1,
      link: { ...current.r1.link, ready: false },
      pair: { status: 'idle', result: null, error: null },
    },
  }));
}

describe('tools local models: translate, notes, quicklist, weather, calendar', () => {
  it('translates locally, persists, and rejects a blank target', async () => {
    const storage = new MemoryStorage();
    const harness = createHarness({ storage });
    try {
      const input = 'How is the weather today?';
      await harness.feature.actions.mockTranslate(input, ' JA ');
      expect(harness.state().lastTranslation).toEqual({
        input,
        output: MockBackend.translate(input, 'ja'),
        target: 'ja',
      });
      await harness.feature.core.flushPersistence();
      expect(storage.value).toContain('"lastTranslation"');
      expect(harness.snapshot().logs.some((entry) => entry.label === 'TRANSLATE_LOCAL')).toBe(true);
      await harness.feature.actions.mockTranslate(input, '   ');
      expect(harness.state().feedback).toMatchObject({
        area: 'tools',
        ok: false,
        message: expect.stringContaining('target language'),
      });
    } finally {
      await harness.dispose();
    }
  });

  it('adds, deletes, and displays persisted notes on the glasses', async () => {
    const storage = new MemoryStorage();
    const harness = createHarness({ storage });
    try {
      const { actions } = harness.feature;
      await actions.mockAddNote('Title', '   ');
      expect(harness.state().notes).toHaveLength(0);
      expect(harness.state().feedback).toMatchObject({ area: 'tools', ok: false });

      await actions.mockAddNote('  Hello  ', ' Body\nLine ');
      expect(harness.state().notes).toEqual([
        { id: 1, title: 'Hello', body: 'Body\nLine' },
      ]);
      expect(harness.snapshot().logs.some((entry) => entry.label === 'NOTE_SAVED')).toBe(true);

      await actions.mockShowNote(1);
      const payloads = encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB);
      expect(payloads).toHaveLength(1);
      expect(
        bytesEqual(
          payloads[0] ?? new Uint8Array(),
          EvenHubProto.createPage('Notes · Hello', 'Body\nLine', 1),
        ),
      ).toBe(true);
      expect(harness.snapshot().logs.some((entry) => entry.label === 'TOOL_TEXT_SHOWN')).toBe(true);

      await actions.mockShowNote(99);
      expect(harness.state().feedback).toMatchObject({
        area: 'tools',
        ok: false,
        message: 'Note not found',
      });

      await actions.mockDeleteNote(1);
      expect(harness.state().notes).toHaveLength(0);
      await harness.feature.core.flushPersistence();
      expect(storage.value).toContain('"notes":[]');
      expect(harness.snapshot().logs.some((entry) => entry.label === 'NOTE_DELETED')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('manages quicklist items, toggles completion, displays text, and persists', async () => {
    const storage = new MemoryStorage();
    const harness = createHarness({ storage });
    try {
      const { actions } = harness.feature;
      await actions.mockAddQuickItem('   ');
      expect(harness.state().quicklist).toHaveLength(0);
      expect(harness.state().feedback).toMatchObject({ area: 'tools', ok: false });

      await actions.mockAddQuickItem(' Task one ');
      await actions.mockAddQuickItem('Task two');
      await actions.mockToggleQuickItem(1);
      expect(harness.state().quicklist).toEqual([
        { id: 1, text: 'Task one', done: true },
        { id: 2, text: 'Task two', done: false },
      ]);
      await actions.mockShowQuicklist();
      const expectedText = MockBackend.quicklistText(harness.state().quicklist);
      const payloads = encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB);
      expect(payloads).toHaveLength(1);
      expect(
        bytesEqual(
          payloads[0] ?? new Uint8Array(),
          EvenHubProto.createPage('Quicklist', expectedText, 1),
        ),
      ).toBe(true);
      await harness.feature.core.flushPersistence();
      expect(storage.value).toContain('Task one');
    } finally {
      await harness.dispose();
    }
  });

  it('edits weather and calendar events with validation, refresh, briefing display, and persistence', async () => {
    const storage = new MemoryStorage();
    const harness = createHarness({ storage });
    try {
      const { actions } = harness.feature;
      await actions.setWeather({ city: '  ', tempC: 20, condition: 'Clear', icon: 1 });
      expect(harness.state().feedback).toMatchObject({ area: 'tools', ok: false });
      await actions.setWeather({ city: 'Busan', tempC: Number.NaN, condition: 'Rain', icon: 1 });
      expect(harness.state().feedback).toMatchObject({ area: 'tools', ok: false });

      await actions.setWeather({ city: '  Busan ', tempC: 23.9, condition: ' Rain ', icon: 2.8 });
      expect(harness.state().weather).toEqual({
        city: 'Busan',
        tempC: 23,
        condition: 'Rain',
        icon: 2,
      });

      await actions.addCalendarEvent({ title: '  ', time: '10:00', location: 'Room' });
      expect(harness.state().feedback).toMatchObject({ area: 'tools', ok: false });
      await actions.addCalendarEvent({ title: ' Review ', time: ' 10:00 ', location: ' Room A ' });
      expect(harness.state().events).toEqual([
        { title: 'Review', time: '10:00', location: 'Room A' },
      ]);
      await actions.removeCalendarEvent(5);
      expect(harness.state().feedback).toMatchObject({ area: 'tools', ok: false });
      await actions.removeCalendarEvent(0);
      expect(harness.state().events).toHaveLength(0);

      await actions.mockRefreshBriefing();
      expect(harness.state().weather).toEqual(MockBackend.weather());
      expect(harness.state().events).toEqual(MockBackend.calendar());
      const expectedBriefing = MockBackend.briefingText(
        harness.state().weather,
        harness.state().events,
      );
      await actions.mockShowBriefing();
      const payloads = encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB);
      expect(payloads).toHaveLength(1);
      expect(
        bytesEqual(
          payloads[0] ?? new Uint8Array(),
          EvenHubProto.createPage("Today's briefing", expectedBriefing, 1),
        ),
      ).toBe(true);
      await harness.feature.core.flushPersistence();
      expect(storage.value).toContain('"weather"');
      expect(harness.snapshot().logs.some((entry) => entry.label === 'WEATHER_EDITED')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('sends validated display text with G2 truncation and reports missing G2 without mock output', async () => {
    const harness = createHarness();
    try {
      const title = '12345678901234567890123456789012345';
      const body = 'x'.repeat(450);
      await harness.feature.actions.sendTextToGlasses(title, body);
      const payloads = encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB);
      expect(payloads).toHaveLength(1);
      expect(
        bytesEqual(
          payloads[0] ?? new Uint8Array(),
          EvenHubProto.createPage(title.slice(0, 28), body.slice(0, 420), 1),
        ),
      ).toBe(true);
      expect(harness.state().feedback).toMatchObject({ area: 'tools', ok: true });
      expect(harness.snapshot().logs.some((entry) => entry.label === 'TOOL_TEXT_SHOWN')).toBe(true);

      harness.host.apply((current) => ({
        ...current,
        g2: {
          ...current.g2,
          right: { ...current.g2.right, ready: false },
          auth: { status: 'failed', result: 1, error: 'rejected' },
        },
      }));
      await harness.feature.actions.sendTextToGlasses('No', 'Glasses');
      expect(harness.state().feedback).toMatchObject({ area: 'tools', ok: false });
      expect(harness.snapshot().logs.some((entry) => entry.label === 'TOOL_NO_G2')).toBe(true);
      expect(encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB)).toHaveLength(1);
    } finally {
      await harness.dispose();
    }
  });
});

describe('pairing, ownership cleanup, and session control', () => {
  it('sends RING_INFO with connected and stored ring ownership state', async () => {
    const harness = createHarness();
    try {
      await harness.feature.actions.g2SendRingInfo();
      const first = harness.responder.seenDevCfg[0];
      expect(first?.commandId).toBe(DevCfgCmd.RING_INFO);
      expect(
        bytesEqual(
          first?.payload ?? new Uint8Array(),
          DevCfgProto.packageWith(
            DevCfgCmd.RING_INFO,
            first?.magic ?? 0,
            DevCfgCmd.FIELD_RING_INFO,
            DevCfgProto.ringInfo(
              true,
              RingProtocol.macBytesReversedOrNull('02:45:76:00:01:01'),
              'EVEN R1_000101',
            ),
          ),
        ),
      ).toBe(true);

      harness.feature.core.update((state) => ({
        ...state,
        ownership: {
          ...state.ownership,
          pairedRingAddress: '02:00:00:00:00:77',
          pairedRingName: 'EVEN R1_0077',
        },
      }));
      harness.host.apply((current) => ({
        ...current,
        r1: {
          ...current.r1,
          link: { ...current.r1.link, device: null, ready: false, connected: false },
        },
      }));
      await harness.feature.actions.g2SendRingInfo();
      const second = harness.responder.seenDevCfg[1];
      expect(second?.commandId).toBe(DevCfgCmd.RING_INFO);
      expect(
        bytesEqual(
          second?.payload ?? new Uint8Array(),
          DevCfgProto.packageWith(
            DevCfgCmd.RING_INFO,
            second?.magic ?? 0,
            DevCfgCmd.FIELD_RING_INFO,
            DevCfgProto.ringInfo(
              false,
              RingProtocol.macBytesReversedOrNull('02:00:00:00:00:77'),
              'EVEN R1_0077',
            ),
          ),
        ),
      ).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('unpairs R1 locally, removes OS bond, sends DevCfg UNPAIR(RING), and clears ownership', async () => {
    const storage = new MemoryStorage();
    const control = createControl();
    const harness = createHarness({ storage, sessionControl: control });
    try {
      harness.feature.core.update((state) => ({
        ...state,
        ownership: {
          ...state.ownership,
          pairedRingAddress: '02:45:76:00:01:01',
          pairedRingName: 'EVEN R1_000101',
          linkedToGlasses: true,
        },
        offlinePairing: {
          ...state.offlinePairing,
          active: true,
          status: 'Scanning for G2/R1...',
          r1Bonded: true,
        },
      }));
      await harness.feature.actions.ringUnpair();
      expect(control.calls).toContain('unbond:02:45:76:00:01:01');
      expect(control.calls).toContain('disconnect:r1');
      const unpair = harness.responder.seenDevCfg[0];
      expect(unpair?.commandId).toBe(DevCfgCmd.UNPAIR);
      expect(
        bytesEqual(
          unpair?.payload ?? new Uint8Array(),
          DevCfgProto.packageWith(
            DevCfgCmd.UNPAIR,
            unpair?.magic ?? 0,
            DevCfgCmd.FIELD_UNPAIR,
            DevCfgProto.unpairInfo(
              DeviceKind.RING,
              RingProtocol.macBytesReversedOrNull('02:45:76:00:01:01'),
            ),
          ),
        ),
      ).toBe(true);
      expect(harness.state().ownership).toMatchObject({
        pairedRingAddress: null,
        pairedRingName: null,
        linkedToGlasses: false,
      });
      expect(harness.state().offlinePairing).toMatchObject({
        active: false,
        r1Bonded: false,
        status: 'Canceled',
      });
      expect(harness.snapshot().logs.some((entry) => entry.label === 'R1_UNPAIR')).toBe(true);
      expect(harness.snapshot().logs.some((entry) => entry.label === 'R1_UNPAIR_BOND')).toBe(true);
      await harness.feature.core.flushPersistence();
      expect(storage.value).toContain('"pairedRingAddress":null');

      const second = createHarness({ sessionControl: createControl() });
      try {
        await second.feature.actions.g2UnpairRing();
        expect(
          second.snapshot().logs.some((entry) => entry.label === 'R1_UNPAIR'),
        ).toBe(true);
      } finally {
        await second.dispose();
      }
    } finally {
      await harness.dispose();
    }
  });

  it('unpairs G2, removes its OS bond, and preserves paired ring ownership', async () => {
    const storage = new MemoryStorage();
    const control = createControl();
    const harness = createHarness({ storage, sessionControl: control });
    try {
      harness.feature.core.update((state) => ({
        ...state,
        ownership: {
          ...state.ownership,
          pairedRingAddress: '02:00:00:00:00:77',
          pairedRingName: 'EVEN R1_0077',
          lastDeviceAddress: '02:00:00:00:00:55',
          lastDeviceName: 'Old G2',
          lastDeviceFamily: 'G2',
          linkedToGlasses: true,
        },
      }));
      await harness.feature.actions.g2UnpairGlasses();
      expect(control.calls).toContain('unbond:02:45:76:00:02:01');
      const unpair = harness.responder.seenDevCfg[0];
      expect(unpair?.commandId).toBe(DevCfgCmd.UNPAIR);
      expect(
        bytesEqual(
          unpair?.payload ?? new Uint8Array(),
          DevCfgProto.packageWith(
            DevCfgCmd.UNPAIR,
            unpair?.magic ?? 0,
            DevCfgCmd.FIELD_UNPAIR,
            DevCfgProto.unpairInfo(DeviceKind.GLASSES),
          ),
        ),
      ).toBe(true);
      expect(harness.state().ownership).toMatchObject({
        pairedRingAddress: '02:00:00:00:00:77',
        pairedRingName: 'EVEN R1_0077',
        linkedToGlasses: true,
        lastDeviceAddress: null,
        lastDeviceName: null,
        lastDeviceFamily: null,
      });
      expect(harness.state().offlinePairing.active).toBe(false);
      expect(harness.snapshot().logs.some((entry) => entry.label === 'G2_UNPAIR_SENT')).toBe(true);
      await harness.feature.core.flushPersistence();
      expect(storage.value).toContain('02:00:00:00:00:77');
    } finally {
      await harness.dispose();
    }
  });

  it('rejects or delegates auth retry and disconnect controls explicitly', async () => {
    const missing = createHarness();
    try {
      await missing.feature.actions.g2RetryAuth();
      expect(missing.snapshot().errorState?.code).toBe('session_control_unavailable');
      await missing.feature.actions.disconnectG2();
      expect(missing.snapshot().errorState?.code).toBe('session_control_unavailable');
      await missing.feature.actions.disconnectR1();
      expect(missing.snapshot().errorState?.code).toBe('session_control_unavailable');
    } finally {
      await missing.dispose();
    }

    const control = createControl();
    control.retryError = new Error('retry failed');
    const harness = createHarness({ sessionControl: control });
    try {
      await harness.feature.actions.g2RetryAuth();
      expect(control.calls).toContain('retryG2Auth');
      expect(harness.state().feedback).toMatchObject({
        area: 'tools',
        ok: false,
        message: expect.stringContaining('retry failed'),
      });
      delete control.retryError;
      await harness.feature.actions.g2RetryAuth();
      expect(harness.state().feedback).toMatchObject({ area: 'tools', ok: true });

      await harness.feature.actions.disconnectG2();
      expect(control.calls).toEqual(expect.arrayContaining(['disconnect:g2_r', 'disconnect:g2_l']));
      await harness.feature.actions.disconnectR1();
      expect(control.calls).toContain('disconnect:r1');
    } finally {
      await harness.dispose();
    }
  });

  it('starts offline pairing, binds R1, and completes with preserved status', async () => {
    const control = createControl();
    const harness = createHarness({ sessionControl: control });
    try {
      await harness.feature.actions.startOfflinePairing();
      expect(control.calls).toContain('startScan');
      expect(harness.state().offlinePairing.active).toBe(true);
      expect(harness.snapshot().logs.some((entry) => entry.label === 'OFFLINE_PAIRING_START')).toBe(true);
      await waitFor(
        () => harness.state().ownership.linkedToGlasses
          && harness.state().offlinePairing.status === 'Complete: G2 + R1 offline pairing/binding',
      );
      expect(control.calls).toContain('stopScan');
      expect(harness.state().offlinePairing.step).toBe('Complete');
      expect(harness.state().offlinePairing.r1Bonded).toBe(true);
      expect(harness.r1Connection.writes.length).toBeGreaterThanOrEqual(2);
      expect(harness.snapshot().logs.some((entry) => entry.label === 'OFFLINE_PAIRING_RESULT')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('requests discovered G2/R1 connections and cancels offline pairing cleanly', async () => {
    const control = createControl();
    const harness = createHarness({ sessionControl: control });
    try {
      setNotReady(harness);
      harness.host.apply((current) => ({
        ...current,
        scan: { status: 'scanning', devices: DEFAULT_DEVICES, error: null },
      }));
      await harness.feature.actions.startOfflinePairing();
      await waitFor(
        () => control.calls.includes('connect:g2_r:g2_r') && control.calls.includes('connect:r1:r1'),
      );
      expect(control.calls).toContain('stopScan');
      await harness.feature.actions.cancelOfflinePairing();
      expect(harness.state().offlinePairing).toMatchObject({
        active: false,
        status: 'Canceled',
        step: 'Idle',
      });
      expect(harness.snapshot().logs.some((entry) => entry.label === 'OFFLINE_PAIRING_CANCELED')).toBe(true);
      await settle(5);
      expect(control.calls.filter((call) => call === 'stopScan').length).toBeGreaterThanOrEqual(2);
    } finally {
      await harness.dispose();
    }
  });

  it('times out offline pairing with a partial status and explicit feedback', async () => {
    const control = createControl();
    const started = Date.now();
    const clock: SessionClock = {
      date: { now: () => new Date(FIXED_EPOCH_MS + (Date.now() - started)) },
      timeZone: { offsetMinutesAt: () => FIXED_OFFSET_MINUTES },
    };
    const harness = createHarness({
      sessionControl: control,
      clock,
      featureOptions: { offlinePairingPollMs: 5, offlinePairingTimeoutMs: 25 },
    });
    try {
      setNotReady(harness);
      await harness.feature.actions.startOfflinePairing();
      await waitFor(
        () => !harness.state().offlinePairing.active
          && harness.state().offlinePairing.status === 'Timed out: no devices found',
      );
      expect(harness.state().feedback).toMatchObject({ area: 'pairing', ok: false });
      expect(harness.snapshot().logs.some((entry) => entry.label === 'OFFLINE_PAIRING_RESULT')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('reports offline pairing unavailable without a session control port', async () => {
    const harness = createHarness({ sessionControl: null });
    try {
      await harness.feature.actions.startOfflinePairing();
      expect(harness.state().offlinePairing.active).toBe(false);
      expect(harness.state().feedback).toMatchObject({
        area: 'pairing',
        ok: false,
        message: expect.stringContaining('requires session scan'),
      });
      expect(harness.snapshot().errorState?.code).toBe('offline_pairing_unavailable');
    } finally {
      await harness.dispose();
    }
  });
});

describe('storage reload and round-trip boundaries', () => {
  it('loads persisted local lists and ring ownership into a fresh feature instance', async () => {
    const storage = new MemoryStorage();
    const first = createHarness({ storage });
    try {
      await first.feature.actions.mockAddNote('Saved note', 'Saved body');
      await first.feature.actions.mockTranslate('hello', 'ko');
      await first.feature.actions.setWeather({
        city: 'Seoul',
        tempC: 20,
        condition: 'Clear',
        icon: 1,
      });
      await first.feature.actions.addCalendarEvent({
        title: 'Standup',
        time: '09:00',
        location: 'Room 1',
      });
      first.feature.core.update((state) => ({
        ...state,
        ownership: {
          ...state.ownership,
          pairedRingAddress: '02:00:00:00:00:11',
          pairedRingName: 'EVEN R1_0011',
          lastDeviceAddress: '02:00:00:00:00:22',
          lastDeviceName: 'Even G2',
          lastDeviceFamily: 'G2',
        },
      }));
      first.feature.core.persist();
      await first.feature.core.flushPersistence();
    } finally {
      await first.dispose();
    }

    const second = createHarness({ storage });
    try {
      await second.feature.load();
      expect(second.state().storageStatus).toBe('loaded');
      expect(second.state().storageError).toBeNull();
      expect(second.state().notes).toEqual([
        { id: 1, title: 'Saved note', body: 'Saved body' },
      ]);
      expect(second.state().lastTranslation).toMatchObject({ input: 'hello', target: 'ko' });
      expect(second.state().weather).toMatchObject({ city: 'Seoul', tempC: 20 });
      expect(second.state().events).toHaveLength(1);
      expect(second.state().ownership).toMatchObject({
        pairedRingAddress: '02:00:00:00:00:11',
        pairedRingName: 'EVEN R1_0011',
        lastDeviceAddress: '02:00:00:00:00:22',
        lastDeviceName: 'Even G2',
        lastDeviceFamily: 'G2',
      });
    } finally {
      await second.dispose();
    }
  });
});
