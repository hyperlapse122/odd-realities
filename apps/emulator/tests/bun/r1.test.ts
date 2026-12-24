import { expect, test } from 'bun:test';
import { openEmulator } from '../../src/index.ts';
import { R1_ONLY } from '../vitest/renode.ts';

/** Booting the firmware takes far longer than Bun's 5 s default. */
const FIRMWARE_TIMEOUT_MS = 600_000;

test('R1 pairing and health injections work under Bun test', () => {
  const emulator = openEmulator({ ...R1_ONLY, seed: 3 });
  try {
    const auth = emulator.r1.pairAuth();
    expect(auth.outgoing[0].decoded).toMatchObject({ command: 'pairAuth', ack: true, ok: true });
    emulator.r1.send('health', 1, 'heartRateTestOpen', '', { status: 2 });
    emulator.r1.send('health', 2, 'spo2TestOpen', '', { status: 2 });
    const since = emulator.lastEventSeq();
    emulator.r1.wear(true);
    emulator.r1.setHeartRate(81);
    emulator.r1.setSpO2(98);
    emulator.r1.setSteps(1234);
    emulator.advance(5000);
    const values = (cmd: number) => emulator.r1.events(since, 100_000)
      .filter((event) => event.kind === 'wire_out')
      .map((event) => Buffer.from(String(event.data.hex), 'hex'))
      .filter((frame) => frame[6] === 2 && frame[11] === cmd && frame[12] === 1)
      .flatMap((frame) => [...frame.subarray(17)]);
    expect(values(1)).toContain(81);
    expect(values(2)).toContain(98);
    const log = emulator.r1.events(since, 100_000)
      .filter((event) => event.kind === 'r1logs')
      .map((event) => String(event.data.message));
    expect(log.some((line) => line.includes('steps:1234'))).toBe(true);
  } finally {
    emulator.close();
  }
}, FIRMWARE_TIMEOUT_MS);

test('R1 status request returns a firmware-variant frame', () => {
  const emulator = openEmulator(R1_ONLY);
  try {
    // The ring answers nothing until the phone authorizes.
    emulator.r1.pairAuth();
    const result = emulator.r1.deviceStatus(0x1234);
    expect(result.outgoing[0].hex.substring(0, 2)).toBe('00');
    expect(result.outgoing[0].decoded).toBeTruthy();
  } finally {
    emulator.close();
  }
}, FIRMWARE_TIMEOUT_MS);
