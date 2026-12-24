import { describe, expect, it } from 'vitest';
import {
  RingProtocol,
  RingV2,
  type RingPacket,
} from '@hyperlapse122/odd-realities-protocol';

import {
  buildHealthFrame,
  formatFrameTime,
} from '../../../src/features/health/frame-parser';

const OPTIONS = { epochMs: Date.UTC(2026, 11, 18, 3, 4, 5), offsetMinutes: 540 } as const;

function packetFor(
  module: number,
  cmd: number,
  sub: number,
  payload: Uint8Array,
  ack = false,
): RingPacket {
  const bytes = RingProtocol.buildCommand(1, module, cmd, sub, payload, false, ack);
  const packet = RingProtocol.decode(bytes);
  if (packet === null) throw new Error('test packet did not decode');
  return packet;
}

function view(payload: Uint8Array): DataView {
  return new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
}

describe('formatFrameTime', () => {
  it('formats civil date/time at a fixed timezone offset including negative offsets', () => {
    expect(formatFrameTime(OPTIONS.epochMs, 540)).toBe('2026-12-18 12:04:05');
    expect(formatFrameTime(OPTIONS.epochMs, 0)).toBe('2026-12-18 03:04:05');
    expect(formatFrameTime(Date.UTC(2026, 0, 1, 0, 0, 0), -300)).toBe('2025-12-31 19:00:00');
    expect(formatFrameTime(Date.UTC(2026, 5, 1, 12, 30, 0) + 500, 60)).toBe('2026-06-01 13:30:00');
  });
});

describe('buildHealthFrame daily/point payloads', () => {
  it('parses activity daily totals and preserves signed Kotlin-normalised values', () => {
    const payload = new Uint8Array(7 + 2 * 7);
    payload[0] = 2;
    const data = view(payload);
    data.setInt16(1, 540, true);
    data.setInt32(3, 1_700_000_000, true);
    // item 1: slot 0, steps 100, active 40, total 80
    payload[7] = 0;
    data.setInt16(8, 100, true);
    data.setInt16(10, 40, true);
    data.setInt16(12, 80, true);
    // item 2: slot 1, steps 50, active 20, total 30
    payload[14] = 1;
    data.setInt16(15, 50, true);
    data.setInt16(17, 20, true);
    data.setInt16(19, 30, true);
    const result = buildHealthFrame(
      packetFor(RingV2.MOD_HEALTH, RingV2.CMD_ACTIVITY, RingV2.SUB_DAILY, payload),
      OPTIONS,
    );
    expect(result.isAck).toBe(false);
    expect(result.values).toMatchObject({
      itemCount: 2,
      timezone: 540,
      baseSec: 1_700_000_000,
      steps: 150,
      actKcal: 60,
      allKcal: 110,
    });
    expect(result.summary).toContain('items=2 steps=150');
    expect(result.frame.time).toBe('2026-12-18 12:04:05');
    expect(result.frame.moduleWire).toBe(2);
    expect(result.frame.cmdWire).toBe(5);
    expect(result.frame.subWire).toBe(1);
  });

  it('parses narrow heart-rate daily common layout with latest/min/max/avg', () => {
    const payload = new Uint8Array(12 + 2 * 4);
    payload[0] = 2;
    const data = view(payload);
    data.setInt16(1, 540, true);
    data.setInt32(3, 1_700_000_000, true);
    data.setInt32(7, 1_700_000_120, true);
    payload[11] = 72;
    payload.set([0, 60, 80, 50], 12);
    payload.set([1, 70, 90, 40], 16);
    const result = buildHealthFrame(
      packetFor(RingV2.MOD_HEALTH, RingV2.CMD_HEART_RATE, RingV2.SUB_DAILY, payload),
      OPTIONS,
    );
    expect(result.values).toMatchObject({
      itemCount: 2,
      latestValue: 1_700_000_120,
      latestExtra: 72,
      dailyMin: 40,
      dailyMax: 90,
    });
    expect(result.summary).toContain('items=2');
  });

  it('parses wide HRV daily common layout with two-byte latest and signed items', () => {
    const payload = new Uint8Array(13 + 1 * 7);
    payload[0] = 1;
    const data = view(payload);
    data.setInt16(1, -300, true);
    data.setInt32(3, 1_700_000_000, true);
    data.setInt32(7, 1_700_000_200, true);
    data.setUint16(11, 48, true);
    payload[13] = 0;
    data.setInt16(14, 40, true);
    data.setInt16(16, 55, true);
    data.setInt16(18, -30, true);
    const result = buildHealthFrame(
      packetFor(RingV2.MOD_HEALTH, RingV2.CMD_HRV, RingV2.SUB_DAILY, payload),
      OPTIONS,
    );
    expect(result.values).toMatchObject({
      itemCount: 1,
      timezone: -300,
      latestValue: 1_700_000_200,
      latestExtra: 48,
      dailyMin: -30,
      dailyMax: 55,
    });
    expect(result.values['dailyMin']).toBe(-30);
    expect(result.values).not.toHaveProperty('hrv');
    expect(result.summary).not.toContain('hrv=');
  });

  it('parses all-day activity and truncates average toward zero like Kotlin', () => {
    const allDay = new Uint8Array(12);
    const allView = view(allDay);
    allView.setInt16(0, 540, true);
    allView.setInt32(2, 1_700_000_000, true);
    allView.setInt32(6, 12345, true);
    allView.setInt16(10, 300, true);
    const result = buildHealthFrame(
      packetFor(
        RingV2.MOD_HEALTH,
        RingV2.CMD_ACTIVITY,
        RingV2.SUB_ALL_DAY_ACTIVITY,
        allDay,
      ),
      OPTIONS,
    );
    expect(result.values).toMatchObject({
      allDayTimezone: 540,
      allDayTimestampSec: 1_700_000_000,
      allDaySteps: 12345,
      allDayCalories: 300,
    });
    expect(result.summary).toContain('steps=12345 kcal=300');

    const daily = new Uint8Array(12 + 2 * 4);
    daily[0] = 2;
    const dailyData = view(daily);
    dailyData.setInt16(1, 0, true);
    dailyData.setInt32(3, 1_700_000_000, true);
    dailyData.setInt32(7, 1, true);
    daily.set([0, 1, 10, 0], 12);
    daily.set([1, 2, 20, 0], 16);
    const avgResult = buildHealthFrame(
      packetFor(RingV2.MOD_HEALTH, RingV2.CMD_HEART_RATE, RingV2.SUB_DAILY, daily),
      OPTIONS,
    );
    expect(avgResult.values['dailyMin']).toBe(0);
    expect(avgResult.values['dailyMax']).toBe(20);
    expect(avgResult.values['itemCount']).toBe(2);
  });

  it('parses signed point values for HR/SpO2/HRV/temperature', () => {
    const temp = new Uint8Array(10);
    const tempView = view(temp);
    tempView.setInt16(0, -300, true);
    tempView.setInt32(2, 1_700_000_000, true);
    temp[6] = 1;
    tempView.setInt16(7, -100, true);
    const tempResult = buildHealthFrame(
      packetFor(RingV2.MOD_HEALTH, RingV2.CMD_TEMPERATURE, RingV2.SUB_POINT, temp),
      OPTIONS,
    );
    expect(tempResult.values).toMatchObject({
      pointTimezone: -300,
      pointTimestampSec: 1_700_000_000,
      pointState: 1,
      pointValue: -100,
      temperature: -100,
    });
    expect(tempResult.summary).toContain('point=-100');
    expect(tempResult.frame.hex).toBe('D4FE00F15365019CFF00');

    const hrv = new Uint8Array(10);
    const hrvView = view(hrv);
    hrvView.setInt16(0, 540, true);
    hrvView.setInt32(2, 1_700_000_000, true);
    hrv[6] = 1;
    hrvView.setInt16(7, 45, true);
    const hrvResult = buildHealthFrame(
      packetFor(RingV2.MOD_HEALTH, RingV2.CMD_HRV, RingV2.SUB_POINT, hrv),
      OPTIONS,
    );
    expect(hrvResult.values).toMatchObject({ pointValue: 45, hrv: 45 });

    const spo2 = Uint8Array.from([0x1c, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 98]);
    const spo2Result = buildHealthFrame(
      packetFor(RingV2.MOD_HEALTH, RingV2.CMD_SPO2, RingV2.SUB_POINT, spo2),
      OPTIONS,
    );
    expect(spo2Result.values).toMatchObject({ pointValue: 98, spo2: 98 });
  });

  it('parses sleep stages and nested HR/HRV/SpO2 period series', () => {
    const stageBytes = 3;
    const fieldBytes = 4;
    const hrPeriod = 2 + 5;
    const hrvPeriod = 2 + 6;
    const spo2Period = 2 + 5;
    const payload = new Uint8Array(32 + stageBytes + fieldBytes + hrPeriod + hrvPeriod + spo2Period);
    const data = view(payload);
    payload[0] = 0;
    payload[1] = 91;
    payload[2] = 80;
    payload[3] = 1;
    data.setUint16(8, 3696, true);
    data.setInt16(10, 540, true);
    data.setUint32(12, 1_700_000_000, true);
    data.setUint32(16, 1_700_025_000, true);
    data.setUint16(20, 450, true);
    data.setUint16(22, 10, true);
    data.setUint16(24, 120, true);
    data.setUint16(26, 200, true);
    data.setUint16(28, 120, true);
    data.setUint16(30, 1, true);
    payload[32] = 3;
    data.setUint16(33, 120, true); // deep 60 minutes (half-minutes)
    data.setUint32(35, 42, true);
    let offset = 39;
    data.setUint16(offset, 1, true);
    data.setUint32(offset + 2, 101, true);
    payload[offset + 6] = 70;
    offset += hrPeriod;
    data.setUint16(offset, 1, true);
    data.setUint32(offset + 2, 102, true);
    data.setInt16(offset + 6, 42, true);
    offset += hrvPeriod;
    data.setUint16(offset, 1, true);
    data.setUint32(offset + 2, 103, true);
    payload[offset + 6] = 97;
    const result = buildHealthFrame(
      packetFor(RingV2.MOD_HEALTH, RingV2.CMD_SLEEP, RingV2.SUB_DAILY, payload),
      OPTIONS,
    );
    expect(result.values).toMatchObject({
      score: 80,
      efficiency: 91,
      sleepBodyTempRaw: 3696,
      sleepTimezone: 540,
      startTs: 1_700_000_000,
      endTs: 1_700_025_000,
      totalTime: 450,
      wakeTime: 10,
      remTime: 120,
      lightTime: 200,
      deepTime: 120,
      stageCount: 1,
      stageDeepHalfMin: 120,
      sleepField97: 42,
      sleepHrCount: 1,
      sleepHrLatestTs: 101,
      sleepHrLatestValue: 70,
      sleepHrvCount: 1,
      sleepHrvLatestTs: 102,
      sleepHrvLatestValue: 42,
      sleepSpo2Count: 1,
      sleepSpo2LatestTs: 103,
      sleepSpo2LatestValue: 97,
    });
    expect(result.summary).toContain('score=80 total=450 stages=1');
  });
});

describe('buildHealthFrame corrupt/invalid payloads and ACKs', () => {
  it('preserves unsigned sleep timestamps while keeping signed point timestamps', () => {
    const sleep = new Uint8Array(32);
    view(sleep).setUint32(12, 0x80000001, true);
    view(sleep).setUint32(16, 0xffffffff, true);
    const decoded = buildHealthFrame(packetFor(RingV2.MOD_HEALTH, RingV2.CMD_SLEEP, RingV2.SUB_DAILY, sleep), OPTIONS);
    expect(decoded.values['startTs']).toBe(0x80000001);
    expect(decoded.values['endTs']).toBe(0xffffffff);
    const point = new Uint8Array(8);
    view(point).setInt32(2, -1, true);
    const hr = buildHealthFrame(packetFor(RingV2.MOD_HEALTH, RingV2.CMD_HEART_RATE, RingV2.SUB_POINT, point), OPTIONS);
    expect(hr.values['pointTimestampSec']).toBe(-1);
  });

  it('ignores truncated or inconsistent layouts without throwing or inventing values', () => {
    const cases: Array<{ readonly module: number; readonly cmd: number; readonly sub: number; readonly payload: Uint8Array; readonly absent: string }> = [
      {
        module: RingV2.MOD_HEALTH,
        cmd: RingV2.CMD_ACTIVITY,
        sub: RingV2.SUB_DAILY,
        payload: Uint8Array.of(5, 1, 2),
        absent: 'steps',
      },
      {
        module: RingV2.MOD_HEALTH,
        cmd: RingV2.CMD_ACTIVITY,
        sub: RingV2.SUB_DAILY,
        payload: Uint8Array.of(5, 0, 0, 0, 0, 0, 0, 1, 2),
        absent: 'itemCount',
      },
      {
        module: RingV2.MOD_HEALTH,
        cmd: RingV2.CMD_HEART_RATE,
        sub: RingV2.SUB_DAILY,
        payload: Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
        absent: 'itemCount',
      },
      {
        module: RingV2.MOD_HEALTH,
        cmd: RingV2.CMD_SLEEP,
        sub: RingV2.SUB_DAILY,
        payload: new Uint8Array(10),
        absent: 'score',
      },
      {
        module: RingV2.MOD_HEALTH,
        cmd: RingV2.CMD_ACTIVITY,
        sub: RingV2.SUB_ALL_DAY_ACTIVITY,
        payload: new Uint8Array(8),
        absent: 'allDaySteps',
      },
      {
        module: RingV2.MOD_HEALTH,
        cmd: RingV2.CMD_HEART_RATE,
        sub: RingV2.SUB_POINT,
        payload: new Uint8Array(7),
        absent: 'pointValue',
      },
    ];
    for (const testCase of cases) {
      const result = buildHealthFrame(
        packetFor(testCase.module, testCase.cmd, testCase.sub, testCase.payload),
        OPTIONS,
      );
      expect(result.values[testCase.absent]).toBeUndefined();
      expect(Number.isFinite(result.frame.epochMs)).toBe(true);
    }
  });

  it('handles adversarial all-0xff payloads with finite values and preserves raw hex', () => {
    const adversarial = new Uint8Array(32).fill(0xff);
    const sleep = buildHealthFrame(
      packetFor(RingV2.MOD_HEALTH, RingV2.CMD_SLEEP, RingV2.SUB_DAILY, adversarial),
      OPTIONS,
    );
    expect(sleep.frame.hex).toBe('FF'.repeat(32));
    for (const value of Object.values(sleep.values)) expect(Number.isFinite(value)).toBe(true);
    expect(sleep.values['stageCount']).toBe(65535);

    const daily = new Uint8Array(64).fill(0xff);
    const hr = buildHealthFrame(
      packetFor(RingV2.MOD_HEALTH, RingV2.CMD_HEART_RATE, RingV2.SUB_DAILY, daily),
      OPTIONS,
    );
    expect(hr.frame.hex).toHaveLength(128);
    for (const value of Object.values(hr.values)) expect(Number.isFinite(value)).toBe(true);
  });

  it('keeps ACK frames stored with empty values and ACK summary prefix', () => {
    const ack = buildHealthFrame(
      packetFor(
        RingV2.MOD_HEALTH,
        RingV2.CMD_HEART_RATE,
        RingV2.SUB_POINT,
        Uint8Array.of(1, 2, 3),
        true,
      ),
      OPTIONS,
    );
    expect(ack.isAck).toBe(true);
    expect(ack.summary.startsWith('ACK ')).toBe(true);
    expect(ack.values).toEqual({});
    expect(ack.frame.values).toEqual({});
    expect(ack.frame.hex).toBe('010203');
  });

  it('preserves unknown module/cmd frames as raw health frames', () => {
    const raw = RingProtocol.encodeV2Raw(1, 9, 9, 9, Uint8Array.of(0xaa, 0xbb), 0);
    const packet = RingProtocol.decode(raw);
    if (packet === null) throw new Error('raw unknown frame did not decode');
    const result = buildHealthFrame(packet, OPTIONS);
    expect(result.frame.hex).toBe('AABB');
    expect(result.frame.moduleWire).toBe(9);
    expect(result.frame.cmdWire).toBe(9);
    expect(result.frame.subWire).toBe(9);
    expect(result.summary.length).toBeGreaterThan(0);
  });
});
