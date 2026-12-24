import { expect, test } from 'bun:test';
import { openEmulator } from '../../src/index.ts';
import { G2_ONLY } from '../vitest/renode.ts';

/** Booting the firmware takes far longer than Bun's 5 s default. */
const FIRMWARE_TIMEOUT_MS = 600_000;

(process.env.ODD_EMULATOR_WIRE_SCHEMA ? test : test.skip)('G2 auth and EvenHub page work under Bun test', () => {
  const emulator = openEmulator({ ...G2_ONLY, seed: 3 });
  try {
    const auth = emulator.g2.auth(1);
    expect(auth.payload_hex).toBe('080410011a0408011004');
    expect(emulator.g2.snapshot().auth).toBe(true);
    const before = emulator.g2.screenshot4bpp();
    const page = emulator.g2.createTextPage('Bun test page', { magic: 2 });
    expect(page.outgoing.length).toBeGreaterThanOrEqual(1);
    emulator.advance(1000);
    expect(emulator.g2.snapshot().display_on).toBe(true);
    expect(emulator.g2.screenshot4bpp().equals(before)).toBe(false);
    const png = emulator.g2.screenshotPng(1);
    expect(png[0]).toBe(0x89);
    expect(png[1]).toBe(0x50);
  } finally {
    emulator.close();
  }
}, FIRMWARE_TIMEOUT_MS);

test('G2 bundled scenario runs under Bun test', () => {
  const emulator = openEmulator(G2_ONLY);
  try {
    const result = emulator.scenarioRunFile('g2_boot_touch.json');
    expect((result.steps as unknown[]).length).toBeGreaterThanOrEqual(4);
  } finally {
    emulator.close();
  }
}, FIRMWARE_TIMEOUT_MS);
