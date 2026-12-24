import { describe, expect, it } from 'vitest';

import {
  HARDWARE_TARGET,
  decodeUserTarget,
  encodeUserTarget,
  loadConnectionSelection,
  parseBridgeAddress,
  parsePairingCode,
  type UserTarget,
} from '../../src/connection/target';

const BUILD_EXTRA = {
  evenEmulator: { url: 'ws://127.0.0.1:9000/', token: 'build-token' },
};

const MANUAL: UserTarget = {
  kind: 'emulator',
  url: 'ws://192.168.1.20:47811/',
  token: 'ABCD2345',
  label: '192.168.1.20:47811',
  source: 'manual',
};

const persisted = (target: UserTarget | null) => async () => (target === null ? null : encodeUserTarget(target));

describe('connection selection precedence', () => {
  it('locks to the build override even when the user saved another pick', async () => {
    const selection = await loadConnectionSelection(BUILD_EXTRA, persisted(MANUAL));
    expect(selection.locked).toBe(true);
    expect(selection.target).toMatchObject({ kind: 'emulator', url: 'ws://127.0.0.1:9000/', source: 'build' });
  });

  it('locks to a visible error for a broken build override instead of using the saved pick or hardware', async () => {
    const selection = await loadConnectionSelection({ evenEmulator: { url: 'ws://127.0.0.1:9000/' } }, persisted(MANUAL));
    expect(selection.locked).toBe(true);
    expect(selection.target.kind).toBe('invalid');
  });

  it('opens the saved pick when the build has no override', async () => {
    expect(await loadConnectionSelection(null, persisted(MANUAL))).toEqual({ locked: false, target: MANUAL });
  });

  it('falls back to hardware with no saved pick, an unreadable one, or a failed read', async () => {
    const hardware = { locked: false, target: HARDWARE_TARGET };
    expect(await loadConnectionSelection(null, persisted(null))).toEqual(hardware);
    expect(await loadConnectionSelection({}, async () => '{not json')).toEqual(hardware);
    expect(await loadConnectionSelection(null, async () => {
      throw new Error('disk gone');
    })).toEqual(hardware);
  });
});

describe('persisted target', () => {
  it('round-trips hardware and emulator picks', () => {
    expect(decodeUserTarget(encodeUserTarget(HARDWARE_TARGET))).toEqual(HARDWARE_TARGET);
    expect(decodeUserTarget(encodeUserTarget(MANUAL))).toEqual(MANUAL);
  });

  it('rejects a build-sourced target, another version, and an invalid emulator config', () => {
    const asBuild = JSON.stringify({ v: 1, target: { ...MANUAL, source: 'build' } });
    const otherVersion = JSON.stringify({ v: 2, target: MANUAL });
    const spacedToken = JSON.stringify({ v: 1, target: { ...MANUAL, token: 'ABCD 2345' } });
    const httpUrl = JSON.stringify({ v: 1, target: { ...MANUAL, url: 'http://192.168.1.20/' } });
    for (const text of [asBuild, otherVersion, spacedToken, httpUrl]) expect(decodeUserTarget(text)).toBeNull();
  });
});

describe('pairing code', () => {
  it('normalizes what a person types to the 8-character Crockford code', () => {
    expect(parsePairingCode('abcd-2345')).toBe('ABCD2345');
    expect(parsePairingCode(' oil0 1234 ')).toBe('0110' + '1234');
  });

  it('rejects wrong lengths and characters outside Crockford base32', () => {
    for (const input of ['ABCD234', 'ABCD23456', 'ABCU2345', 'ABCD!345', '']) expect(parsePairingCode(input)).toBeNull();
  });
});

describe('bridge address', () => {
  it('builds the WebSocket URL with the default port when none is given', () => {
    expect(parseBridgeAddress('192.168.1.20')).toBe('ws://192.168.1.20:47811/');
    expect(parseBridgeAddress(' mac-studio.local:9000 ')).toBe('ws://mac-studio.local:9000/');
    expect(parseBridgeAddress('[fe80::1]:9000')).toBe('ws://[fe80::1]:9000/');
    expect(parseBridgeAddress('wss://emu.example:443/')).toBe('wss://emu.example:443/');
  });

  it('rejects other schemes, paths, and out-of-range ports', () => {
    for (const input of ['http://host:1', 'host:0', 'host:70000', 'host/path', '', 'host:12:13']) {
      expect(parseBridgeAddress(input)).toBeNull();
    }
  });
});
