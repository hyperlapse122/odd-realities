import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Emulator, openEmulator, type WireResult } from '../../src/index.ts';
import { R1_ONLY } from './renode.ts';

let emulator: Emulator;

beforeAll(() => {
  emulator = openEmulator(R1_ONLY);
});

afterAll(() => emulator?.close());

interface Reply {
  command: string;
  ack: boolean;
  ok: boolean;
  serial: number;
  payload_hex: string;
}

/** The firmware's acknowledgement of `command` among the frames it sent back. */
const ack = (result: WireResult, command: string) =>
  result.outgoing.map((frame) => frame.decoded as Reply | undefined).find((reply) => reply?.command === command && reply.ack);

/** Text of the firmware's own log lines. */
const firmwareLog = (since: number) => emulator.r1.events(since, 100_000)
  .filter((event) => event.kind === 'r1logs')
  .map((event) => String(event.data.message));

/** Payloads of every report of health measurement `cmd` the firmware sent since `since`. */
const reports = (since: number, cmd: number) => emulator.r1.events(since, 100_000)
  .filter((event) => event.kind === 'wire_out')
  .map((event) => Buffer.from(String(event.data.hex), 'hex'))
  .filter((frame) => frame[6] === 2 && frame[11] === cmd && frame[12] === 1)
  .map((frame) => frame.subarray(17));

const lastSeq = () => emulator.r1.events(0, 100_000).at(-1)?.seq ?? 0;

describe('Even R1 on original firmware (Vitest)', () => {
  it('pairs, serves settings and reports device status', () => {
    expect(ack(emulator.r1.pairAuth(), 'pairAuth')).toMatchObject({ ok: true, payload_hex: '00' });

    expect(ack(emulator.r1.deviceStatus(0x1234), 'deviceStatus')).toMatchObject({ ok: true, serial: 0x1234 });
    expect(ack(emulator.r1.healthSettingsStatus(), 'healthSettingsStatus')).toMatchObject({ ok: true });
    expect(ack(emulator.r1.systemSettingsStatus(), 'systemSettingsStatus')).toMatchObject({ ok: true });
    emulator.advance(250);
    expect(emulator.r1.events().length).toBeGreaterThan(0);
  });

  it('injects a sleep start, vitals and steps', () => {
    emulator.r1.pairAuth();
    emulator.r1.timeSync(1797504000, 540);
    emulator.r1.wear(true);

    // Sleep goes first: the firmware holds a sleep start back while it streams injected vitals.
    const asleep = lastSeq();
    emulator.r1.sleepStart();
    emulator.advance(5000);
    expect(firmwareLog(asleep)).toContainEqual(expect.stringContaining('sleep candidate wear=1'));
    emulator.r1.sleepEnd();
    emulator.advance(5000);

    emulator.r1.send('health', 1, 'heartRateTestOpen', '', { status: 2 });
    emulator.r1.send('health', 2, 'spo2TestOpen', '', { status: 2 });
    const since = lastSeq();
    emulator.r1.setHeartRate(78);
    emulator.r1.setSpO2(97);
    emulator.r1.setSteps(5120);
    emulator.advance(5000);
    expect(reports(since, 1).some((payload) => payload.includes(78))).toBe(true);
    expect(reports(since, 2).some((payload) => payload.includes(97))).toBe(true);
    expect(firmwareLog(since)).toContainEqual(expect.stringContaining('steps:5120'));
    expect(firmwareLog(0)).toContainEqual(expect.stringContaining('wear_status:1'));
  });

  it('runs the bundled R1 scenario and exposes raw wire escape hatches', () => {
    const result = emulator.scenarioRunFile('r1_health_roundtrip.json');
    expect((result.snapshot as Record<string, unknown>).r1).toBeTruthy();
    // After the scenario's 30 virtual minutes the ring answers nothing until the phone authorizes again.
    emulator.r1.pairAuth();
    const raw = emulator.r1.send('system', 0, 'deviceStatus', '', { status: 0, serial: 0x4321 });
    expect(raw.outgoing[0].hex.startsWith('00')).toBe(true);
    expect(ack(raw, 'deviceStatus')).toMatchObject({ serial: 0x4321 });
  });
});
