import { describe, expect, it } from 'vitest';
import { MockBackend } from '@hyperlapse122/odd-realities-protocol';
import {
  SessionStore,
  freezeSnapshot,
  backendText,
  capabilitiesText,
  errorStateText,
  g2AuthText,
  g2BindingState,
  g2SettingsText,
  g2TimeSyncText,
  lastLogText,
  linkStateText,
  r1BindingText,
  r1OsBondText,
  r1PairText,
  r1TimeSyncText,
  scanStatusText,
  createInitialSnapshot,
  idleG2TimeSync,
  idleR1TimeSync,
  type CompanionSnapshot,
} from '@hyperlapse122/odd-realities-react-native/session';
import { IOS_CAPABILITIES, ANDROID_CAPABILITIES, EMULATOR_CAPABILITIES } from './fake-transport';

function injectedSnapshot(): CompanionSnapshot {
  const base = createInitialSnapshot();
  return freezeSnapshot({
    ...base,
    backend: 'renode',
    executesFirmware: true,
    capabilities: {
      backend: 'renode',
      executesFirmware: true,
      bondControl: false,
      macAddress: true,
      g2LeftMic: false,
      g2Ota: true,
      r1Dfu: true,
    },
    scan: {
      status: 'idle',
      devices: [
        { id: 'g2_r', role: 'g2_r', name: 'Even G2_R', address: '02:00:00:00:00:01', rssi: -40 },
      ],
      error: null,
    },
    g2: {
      ...base.g2,
      right: {
        ...base.g2.right,
        device: { id: 'g2_r', role: 'g2_r', name: 'Even G2_R', address: '02:00:00:00:00:01', rssi: -40 },
        phase: 'error',
        connected: true,
        ready: false,
        generation: 4,
        mtu: 247,
        error: 'auth rejected',
        ignoredNotifications: 2,
      },
      auth: { status: 'failed', result: 3, error: 'result 3' },
      timeSync: {
        ...idleG2TimeSync(),
        status: 'ok',
        result: 0,
        unixSec: 100,
        timezoneQuarterHours: 9,
      },
      settings: {
        ...base.g2.settings,
        brightness: 42,
        silentMode: true,
        wearDetection: false,
      },
    },
    r1: {
      ...base.r1,
      link: {
        ...base.r1.link,
        phase: 'pairing',
        connected: true,
        generation: 2,
        mtu: 247,
      },
      pair: { status: 'failed', result: 7, error: 'status 0x07' },
      timeSync: {
        ...idleR1TimeSync(),
        status: 'ok',
        result: 3,
        unixSec: 200,
        timezoneHours: 9,
      },
      osBond: { status: 'bonded', supported: true, detail: 'EvenBond bonded' },
    },
    logs: [
      {
        id: 1,
        timeMs: 1000,
        dir: 'TX',
        tag: 'G2',
        label: 'G2_AUTH_TX',
        summary: 'DevCfg AUTH secAuth=true',
        hex: '[redacted]',
        redacted: true,
      },
    ],
    errorState: { code: 'g2_auth_rejected', message: 'G2 auth rejected', source: 'g2_r', at: 1000 },
  });
}

describe('injected controller state snapshots and selectors', () => {
  it('publishes immutable snapshots synchronously to selector consumers', () => {
    const initial = createInitialSnapshot();
    const store = new SessionStore(initial);
    expect(store.getSnapshot()).toBe(initial);
    const seen: CompanionSnapshot[] = [];
    const unsubscribe = store.subscribe(() => seen.push(store.getSnapshot()));
    expect(Object.isFrozen(initial)).toBe(false);

    const injected = injectedSnapshot();
    store.publish(injected);
    expect(seen).toEqual([injected]);
    expect(store.getSnapshot()).toBe(injected);
    expect(Object.isFrozen(injected)).toBe(true);
    expect(Object.isFrozen(injected.g2.right)).toBe(true);
    expect(Object.isFrozen(injected.logs)).toBe(true);

    store.publish(injected);
    expect(seen).toHaveLength(1);
    unsubscribe();
    store.publish(createInitialSnapshot());
    expect(seen).toHaveLength(1);
  });

  it('formats backend, connection, operation, log and error selectors', () => {
    const snapshot = injectedSnapshot();
    expect(backendText(snapshot)).toBe('Backend: renode');
    expect(capabilitiesText(snapshot)).toBe('Bond control: no · MAC addresses: yes');
    expect(scanStatusText(snapshot)).toBe('Scan: idle (1 found)');
    expect(linkStateText(snapshot.g2.right)).toBe('G2 right: error · gen 4 · MTU 247 (auth rejected)');
    expect(g2AuthText(snapshot)).toBe('G2 auth: failed (result 3)');
    expect(g2TimeSyncText(snapshot)).toBe('G2 time sync: synced (unix 100, tz +9 qh)');
    expect(g2SettingsText(snapshot.g2.settings)).toBe('Brightness: 42 · Silent: on · Wear: off');
    expect(r1PairText(snapshot)).toBe('R1 pair: failed (status 0x07)');
    expect(r1TimeSyncText(snapshot)).toBe('R1 time sync: synced (unix 200, tz +9 h)');
    expect(r1OsBondText(snapshot)).toBe('R1 OS bond: bonded (EvenBond bonded)');
    expect(r1BindingText(snapshot)).toContain('unavailable');
    expect(errorStateText(snapshot)).toBe('Error state: g2_auth_rejected (g2_r) - G2 auth rejected');
    expect(lastLogText(snapshot)).toBe('Last log: G2_AUTH_TX · DevCfg AUTH secAuth=true');
    expect(snapshot.g2.right.ignoredNotifications).toBe(2);
  });

  it('keeps G2 binding unavailable on iOS and emulator capabilities', () => {
    expect(g2BindingState(IOS_CAPABILITIES)).toMatchObject({ available: false });
    expect(g2BindingState(IOS_CAPABILITIES).detail).toContain('UUID');
    expect(g2BindingState(ANDROID_CAPABILITIES).available).toBe(false);
    expect(g2BindingState(EMULATOR_CAPABILITIES).available).toBe(false);
    expect(g2BindingState(null).available).toBe(false);
  });

  it('supports pure mock AI answers without a production mock connection', () => {
    const answer = MockBackend.aiAnswer('what time is it now', '', 1797563045000, 330);
    expect(answer).toContain('(Local mock AI)');
    expect(answer).toContain('08:34');
    // The production snapshot has no AI slice and no mock transport state.
    const snapshot = createInitialSnapshot();
    expect('ai' in snapshot).toBe(false);
    expect(snapshot.backend).toBeNull();
  });
});
