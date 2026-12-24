import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openEmulator, type Emulator } from '../../src/index.ts';
import { PAIR } from './renode.ts';

let emulator: Emulator;

beforeAll(() => {
  emulator = openEmulator({ ...PAIR, seed: 3 });
});

afterAll(() => {
  emulator.close();
});

describe('boundary hardening (Vitest)', () => {
  it('malformed protobuf payloads do not abort the process', () => {
    expect(() => emulator.g2Send('0x80', '0x' + '80'.repeat(24))).not.toThrow();
    expect(() => emulator.g2Send('0xE0', '0a ffffffff 7f')).not.toThrow();
    expect(emulator.status().backend).toBe('renode');
  });

  it('rejects out-of-range scale, advance, sid and serial', () => {
    expect(() => emulator.screenshotPng('g2', 17)).toThrow();
    expect(() => emulator.screenshotPng('g2', 0)).toThrow();
    expect(() => emulator.advance(86_400_001)).toThrow();
    expect(() => emulator.g2Send('0x1ff', '01')).toThrow();
    expect(() => emulator.r1Send('system', 0, 'pairAuth', '01', { serial: 70_000 })).toThrow();
  });

  it('refuses to open without firmware', () => {
    const noFirmware = mkdtempSync(join(tmpdir(), 'even-no-firmware-'));
    try {
      expect(() => openEmulator({ firmwareDir: noFirmware })).toThrow(/firmware/i);
    } finally {
      rmSync(noFirmware, { recursive: true, force: true });
    }
  });

  it('does not treat R1 inject strings as local filesystem paths', () => {
    const pathText = '/etc/hostname';
    emulator.r1.inject('firmware', { data: pathText });
    const snapshot = emulator.snapshot();
    expect(snapshot.r1?.dfu?.expected_firmware_size).toBe(pathText.length);
  });
});
