import {
  R1HealthProtocol,
  RingV2,
  formatDay,
  formatMonthDayTime,
  type R1HealthFrameUi,
  type RingPacket,
} from '@hyperlapse122/odd-realities-protocol';

function u16(data: Uint8Array, offset: number): number {
  if (offset + 2 > data.length) return 0;
  return data[offset]! | (data[offset + 1]! << 8);
}

function s16(data: Uint8Array, offset: number): number {
  if (offset + 2 > data.length) return 0;
  const value = data[offset]! | (data[offset + 1]! << 8);
  return (value << 16) >> 16;
}

function u32(data: Uint8Array, offset: number): number {
  if (offset + 4 > data.length) return 0;
  return (
    (data[offset]! |
      (data[offset + 1]! << 8) |
      (data[offset + 2]! << 16) |
      (data[offset + 3]! << 24)) >>>
    0
  );
}

function s32(data: Uint8Array, offset: number): number {
  return u32(data, offset) | 0;
}

export function formatFrameTime(epochMs: number, offsetMinutes: number): string {
  const day = formatDay(epochMs, offsetMinutes);
  const monthDayTime = formatMonthDayTime(epochMs, offsetMinutes);
  const hourMinute = monthDayTime.slice(6);
  const seconds = Math.floor(
    ((((epochMs + offsetMinutes * 60_000) % 60_000) + 60_000) % 60_000) / 1000,
  );
  return `${day} ${hourMinute}:${String(seconds).padStart(2, '0')}`;
}

interface ParsedActivityDaily {
  readonly itemCount: number;
  readonly timezone: number;
  readonly baseSec: number;
  readonly steps: number;
  readonly actKcal: number;
  readonly allKcal: number;
}

function parseActivityDaily(payload: Uint8Array): ParsedActivityDaily | null {
  if (payload.length < 7) return null;
  const itemCount = payload[0]!;
  const timezone = s16(payload, 1);
  const baseSec = s32(payload, 3);
  if (payload.length < 7 + itemCount * 7) return null;
  let steps = 0;
  let actKcal = 0;
  let allKcal = 0;
  for (let index = 0; index < itemCount; index += 1) {
    const offset = 7 + index * 7;
    steps += s16(payload, offset + 1);
    actKcal += s16(payload, offset + 3);
    allKcal += s16(payload, offset + 5);
  }
  return {
    itemCount,
    timezone,
    baseSec,
    steps: steps | 0,
    actKcal: actKcal | 0,
    allKcal: allKcal | 0,
  };
}

interface ParsedCommonDaily {
  readonly itemCount: number;
  readonly timezone: number;
  readonly baseSec: number;
  readonly latest1: number | null;
  readonly latest2: number | null;
  readonly minValue: number | null;
  readonly avgValue: number | null;
  readonly maxValue: number | null;
}

function parseCommonDaily(
  payload: Uint8Array,
  wide: boolean,
  withLatestData: boolean,
): ParsedCommonDaily | null {
  if (payload.length < 7) return null;
  const itemCount = payload[0]!;
  const timezone = s16(payload, 1);
  const baseSec = s32(payload, 3);
  let position = 7;
  let latest1: number | null = null;
  let latest2: number | null = null;
  if (withLatestData) {
    const need = wide ? 13 : 12;
    if (payload.length < need) return null;
    latest1 = s32(payload, 7);
    latest2 = wide ? u16(payload, 11) : payload[11]!;
    position = wide ? 13 : 12;
  }
  const itemSize = wide ? 7 : 4;
  const end = position + itemCount * itemSize;
  if (end > payload.length) return null;
  const remainder = payload.length - end;
  if (remainder >= 1 && remainder <= 3) return null;
  let minValue: number | null = null;
  let avgValue: number | null = null;
  let maxValue: number | null = null;
  for (let index = 0; index < itemCount; index += 1) {
    const offset = position + index * itemSize;
    const avg = wide ? s16(payload, offset + 1) : payload[offset + 1]!;
    const max = wide ? s16(payload, offset + 3) : payload[offset + 2]!;
    const min = wide ? s16(payload, offset + 5) : payload[offset + 3]!;
    avgValue = avgValue === null ? avg : Math.trunc((avgValue + avg) / 2);
    maxValue = maxValue === null ? max : Math.max(maxValue, max);
    minValue = minValue === null ? min : Math.min(minValue, min);
  }
  return {
    itemCount,
    timezone,
    baseSec,
    latest1,
    latest2,
    minValue,
    avgValue,
    maxValue,
  };
}

interface ParsedSleep {
  readonly values: Record<string, number>;
  readonly summarySuffix: string;
}

function parsePeriodPoints(
  payload: Uint8Array,
  start: number,
  wide: boolean,
): { end: number; count: number; latest: { timestamp: number; value: number } | null } | null {
  if (start + 2 > payload.length) return null;
  const count = u16(payload, start);
  const entrySize = wide ? 6 : 5;
  const end = start + 2 + count * entrySize;
  if (end > payload.length) return null;
  let latest: { timestamp: number; value: number } | null = null;
  for (let index = 0; index < count; index += 1) {
    const offset = start + 2 + index * entrySize;
    const timestamp = u32(payload, offset);
    const value = wide ? s16(payload, offset + 4) : payload[offset + 4]!;
    latest = { timestamp, value };
  }
  return { end, count, latest };
}

function parseSleepPayload(payload: Uint8Array): ParsedSleep | null {
  if (payload.length < 32) return null;
  const values: Record<string, number> = {
    sleepType: payload[0]!,
    efficiency: payload[1]!,
    score: payload[2]!,
    endReason: payload[3]!,
    sleepBodyTempRaw: u16(payload, 8),
    sleepTimezone: s16(payload, 10),
    startTs: u32(payload, 12),
    endTs: u32(payload, 16),
    totalTime: u16(payload, 20),
    wakeTime: u16(payload, 22),
    remTime: u16(payload, 24),
    lightTime: u16(payload, 26),
    deepTime: u16(payload, 28),
    stageCount: u16(payload, 30),
  };
  const stageCount = values['stageCount']!;
  let base = 32;
  if (payload.length >= 32 + stageCount * 3) {
    base = 32 + stageCount * 3;
    let awake = 0;
    let rem = 0;
    let light = 0;
    let deep = 0;
    for (let index = 0; index < stageCount; index += 1) {
      const offset = 32 + index * 3;
      const stageType = payload[offset]!;
      const halfMinutes = u16(payload, offset + 1);
      if (stageType === 0) awake += halfMinutes;
      else if (stageType === 1) rem += halfMinutes;
      else if (stageType === 2) light += halfMinutes;
      else if (stageType === 3) deep += halfMinutes;
    }
    values['stageAwakeHalfMin'] = awake;
    values['stageRemHalfMin'] = rem;
    values['stageLightHalfMin'] = light;
    values['stageDeepHalfMin'] = deep;
  }
  if (payload.length >= base + 4) values['sleepField97'] = u32(payload, base);
  if (payload.length > base + 4) {
    const hr = parsePeriodPoints(payload, base + 4, false);
    if (hr !== null) {
      values['sleepHrCount'] = hr.count;
      if (hr.latest !== null) {
        values['sleepHrLatestTs'] = hr.latest.timestamp;
        values['sleepHrLatestValue'] = hr.latest.value;
      }
      const hrv = parsePeriodPoints(payload, hr.end, true);
      if (hrv !== null) {
        values['sleepHrvCount'] = hrv.count;
        if (hrv.latest !== null) {
          values['sleepHrvLatestTs'] = hrv.latest.timestamp;
          values['sleepHrvLatestValue'] = hrv.latest.value;
        }
        const spo2 = parsePeriodPoints(payload, hrv.end, false);
        if (spo2 !== null) {
          values['sleepSpo2Count'] = spo2.count;
          if (spo2.latest !== null) {
            values['sleepSpo2LatestTs'] = spo2.latest.timestamp;
            values['sleepSpo2LatestValue'] = spo2.latest.value;
          }
        }
      }
    }
  }
  return {
    values,
    summarySuffix: ` score=${values['score']} total=${values['totalTime']} stages=${values['stageCount']}`,
  };
}

interface ParsedPoint {
  readonly values: Record<string, number>;
}

function parsePoint(payload: Uint8Array, cmdOrdinal: number): ParsedPoint | null {
  if (payload.length < 8) return null;
  const timezone = s16(payload, 0);
  const timestampSec = s32(payload, 2);
  const stateCode = payload[6]!;
  const value = payload.length >= 10 ? s16(payload, 7) : payload[7]!;
  const values: Record<string, number> = {
    pointTimezone: timezone,
    pointTimestampSec: timestampSec,
    pointState: stateCode,
    pointValue: value,
  };
  if (cmdOrdinal === RingV2.CMD_HEART_RATE) values['bpm'] = value;
  else if (cmdOrdinal === RingV2.CMD_SPO2) values['spo2'] = value;
  else if (cmdOrdinal === RingV2.CMD_HRV) values['hrv'] = value;
  else if (cmdOrdinal === RingV2.CMD_TEMPERATURE) values['temperature'] = value;
  return { values };
}

function parseAllDayActivity(payload: Uint8Array): Record<string, number> | null {
  if (payload.length < 12) return null;
  return {
    allDayTimezone: s16(payload, 0),
    allDayTimestampSec: s32(payload, 2),
    allDaySteps: s32(payload, 6),
    allDayCalories: s16(payload, 10),
  };
}

export interface ParseFrameOptions {
  readonly epochMs: number;
  readonly offsetMinutes: number;
}

/**
 * Feature-level R1 v2 health/sport frame parser. It keeps protocol-provided
 * metric names/values and adds the documented daily/sleep/point layouts while
 * preserving raw hex and Kotlin-normalized signed 32-bit values.
 */
export function buildHealthFrame(packet: RingPacket, options: ParseFrameOptions): {
  readonly frame: R1HealthFrameUi;
  readonly metric: string;
  readonly summary: string;
  readonly values: Record<string, number>;
  readonly isAck: boolean;
} {
  const base = R1HealthProtocol.parse(packet, { allowHeuristics: false });
  const values: Record<string, number> = { ...base.values };
  const isAck = packet.v2 && (packet.status & 0x01) !== 0;
  let suffix = '';
  if (packet.v2 && !isAck) {
    const payload = packet.payload;
    if (packet.cmdOrdinal === RingV2.CMD_ACTIVITY && packet.subOrdinal === RingV2.SUB_DAILY) {
      const parsed = parseActivityDaily(payload);
      if (parsed !== null) {
        values['itemCount'] = parsed.itemCount;
        values['timezone'] = parsed.timezone;
        values['baseSec'] = parsed.baseSec;
        values['steps'] = parsed.steps;
        values['actKcal'] = parsed.actKcal;
        values['allKcal'] = parsed.allKcal;
        suffix = ` items=${parsed.itemCount} steps=${parsed.steps}`;
      }
    } else if (packet.cmdOrdinal === RingV2.CMD_SLEEP && packet.subOrdinal === RingV2.SUB_DAILY) {
      const parsed = parseSleepPayload(payload);
      if (parsed !== null) {
        Object.assign(values, parsed.values);
        suffix = parsed.summarySuffix;
      }
    } else if (
      packet.subOrdinal === RingV2.SUB_DAILY
      && (
        packet.cmdOrdinal === RingV2.CMD_HEART_RATE
        || packet.cmdOrdinal === RingV2.CMD_SPO2
        || packet.cmdOrdinal === RingV2.CMD_HRV
        || packet.cmdOrdinal === RingV2.CMD_TEMPERATURE
      )
    ) {
      const wide = packet.cmdOrdinal === RingV2.CMD_HRV;
      const parsed = parseCommonDaily(payload, wide, true) ?? parseCommonDaily(payload, wide, false);
      if (parsed !== null) {
        values['itemCount'] = parsed.itemCount;
        values['timezone'] = parsed.timezone;
        values['baseSec'] = parsed.baseSec;
        if (parsed.latest1 !== null) values['latestValue'] = parsed.latest1;
        if (parsed.latest2 !== null) values['latestExtra'] = parsed.latest2;
        if (parsed.minValue !== null) values['dailyMin'] = parsed.minValue;
        if (parsed.maxValue !== null) values['dailyMax'] = parsed.maxValue;
        suffix = ` items=${parsed.itemCount}`;
      }
    } else if (packet.subOrdinal === RingV2.SUB_ALL_DAY_ACTIVITY && packet.cmdOrdinal === RingV2.CMD_ACTIVITY) {
      const parsed = parseAllDayActivity(payload);
      if (parsed !== null) {
        Object.assign(values, parsed);
        suffix = ` steps=${parsed['allDaySteps']} kcal=${parsed['allDayCalories']}`;
      }
    } else if (
      packet.subOrdinal === RingV2.SUB_POINT
      && (
        packet.cmdOrdinal === RingV2.CMD_HEART_RATE
        || packet.cmdOrdinal === RingV2.CMD_SPO2
        || packet.cmdOrdinal === RingV2.CMD_HRV
        || packet.cmdOrdinal === RingV2.CMD_TEMPERATURE
      )
    ) {
      const parsed = parsePoint(payload, packet.cmdOrdinal);
      if (parsed !== null) {
        Object.assign(values, parsed.values);
        suffix = ` point=${parsed.values['pointValue']}`;
      }
    }
  }
  const summary = isAck ? `ACK ${base.summary}` : `${base.summary}${suffix}`;
  const metric = base.metric;
  const frame: R1HealthFrameUi = {
    time: formatFrameTime(options.epochMs, options.offsetMinutes),
    metric,
    summary,
    hex: bytesToHexUpper(packet.payload),
    values: isAck ? {} : values,
    epochMs: options.epochMs,
    moduleWire: packet.module,
    cmdWire: packet.cmd,
    subWire: packet.sub,
    status: packet.status,
  };
  return {
    frame,
    metric,
    summary,
    values: isAck ? {} : values,
    isAck,
  };
}

function bytesToHexUpper(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0').toUpperCase();
  return out;
}
