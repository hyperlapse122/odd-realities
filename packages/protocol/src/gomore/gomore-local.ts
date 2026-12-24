import { sha256 } from '../byte/sha256.js';
import { encodeUtf8 } from '../byte/utf8.js';
import {
  formatDay,
  formatMonthDayTime,
} from '../date/civil-date.js';
import { encodeHex } from '../hex.js';
import {
  R1HealthFrameUi,
  R1SeriesPointUi,
  R1SleepNightUi,
  R1SportSessionUi,
} from '../model/models.js';
import { int64ToBigInt, int64ToSafeNumber } from '../num/int64.js';
import {
  doubleToInt,
  formatFixedDecimal,
  roundToInt,
} from '../num/jvm-number.js';

const DAY_SECONDS = 86_400;
const SERIES_STEP_SECONDS = 1_800;

export interface LocalHealth {
  sleepNights: R1SleepNightUi[];
  sportSessions: R1SportSessionUi[];
  hrSeries: R1SeriesPointUi[];
  hrvSeries: R1SeriesPointUi[];
  spo2Series: R1SeriesPointUi[];
  skinTempSeries: R1SeriesPointUi[];
  latestHr: number;
  latestSpo2: number;
  latestHrv: number;
  latestTempRaw: number;
  latestSteps: number;
  rawFrameCount: number;
  rawApplied: number;
  summary: string;
}

export interface ObservedSportSession extends Omit<R1SportSessionUi, 'calories' | 'avgHr'> {
  calories: number | null;
  avgHr: number | null;
}

/** Only values received in R1 frames. Null means no corresponding observation. */
export interface ObservedHealth extends Omit<LocalHealth, 'latestHr' | 'latestSpo2' | 'latestHrv' | 'latestTempRaw' | 'latestSteps' | 'sportSessions'> {
  readonly source: 'R1 observed frames' | 'R1 frames from hardware transport' | 'R1 frames from Renode emulator';
  sportSessions: ObservedSportSession[];
  latestHr: number | null;
  latestSpo2: number | null;
  latestHrv: number | null;
  latestTempRaw: number | null;
  latestSteps: number | null;
}

interface TimedPoint {
  epochMs: number;
  point: R1SeriesPointUi;
}

function javaStringHash(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (Math.imul(hash, 31) + value.charCodeAt(index)) | 0;
  }
  return hash;
}

function stableInt(seed: string, salt: number, modRange: number): number {
  const hashCode = javaStringHash(seed);
  const h = (Math.imul(hashCode, 31) + Math.imul(salt, 17)) | 0;
  const value = (h ^ (h >>> 16)) & 0x7fffffff;
  return value % modRange;
}

function isNotBlank(value: string | null | undefined): value is string {
  return value !== null && value !== undefined && value.trim().length > 0;
}

function trimmedSeries(list: TimedPoint[], max = 24): R1SeriesPointUi[] {
  return list
    .slice()
    .sort((left, right) => left.epochMs - right.epochMs)
    .slice(-max)
    .map((item) => item.point);
}

function epochMsOrder(frame: R1HealthFrameUi, fallbackMs: number): bigint {
  if (frame.epochMs > 0) {
    const exact = int64ToBigInt(frame.epochMs);
    if (exact !== null) return exact;
  }
  return BigInt(Math.trunc(fallbackMs));
}

function epochMsForDisplay(frame: R1HealthFrameUi, fallbackMs: number): number {
  if (frame.epochMs > 0) {
    const safe = int64ToSafeNumber(frame.epochMs);
    if (safe !== null) return safe;
  }
  return fallbackMs;
}

function formatInt(value: number): string {
  return doubleToInt(value).toString();
}

function jsonEscape(value: string): string {
  const parts: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    switch (code) {
      case 0x5c:
        parts.push('\\\\');
        break;
      case 0x22:
        parts.push('\\"');
        break;
      case 0x0a:
        parts.push('\\n');
        break;
      case 0x0d:
        parts.push('\\r');
        break;
      case 0x09:
        parts.push('\\t');
        break;
      case 0x08:
        parts.push('\\b');
        break;
      case 0x0c:
        parts.push('\\f');
        break;
      default:
        if (code < 0x20) {
          parts.push(`\\u${code.toString(16).padStart(4, '0')}`);
        } else {
          parts.push(value.charAt(index));
        }
        break;
    }
  }
  return parts.join('');
}

export class GoMoreLocal {
  private constructor() {}

  static readonly LOCAL_KEY_PREFIX = 'gomore-local-v1';
  /** Legacy Kotlin demo output mixes generated data and supplied frames. Use buildObservedHealth for measurements. */
  static readonly DATA_SOURCE = 'Built-in local data (no GoMore API)';

  static generateLocalKey(seed: string): string {
    const trimmed = seed.trim();
    const id = trimmed.length === 0 ? 'local-ring' : trimmed;
    const digest = sha256(encodeUtf8(`${GoMoreLocal.LOCAL_KEY_PREFIX}|${id}`));
    return encodeHex(digest).toLowerCase();
  }

  static localKeyForDevice(
    uuid: string | null | undefined,
    serial: string | null | undefined,
  ): string {
    if (isNotBlank(uuid)) return GoMoreLocal.generateLocalKey(uuid);
    if (isNotBlank(serial)) return GoMoreLocal.generateLocalKey(serial);
    return GoMoreLocal.generateLocalKey('offline-r1');
  }

  static buildOfflineHealth(
    nowSec: number,
    seed = 'offline-r1',
    rawFrames: readonly R1HealthFrameUi[] = [],
    offsetMinutes = 0,
  ): LocalHealth {
    const sourceSeed = seed.trim().length === 0 ? 'offline-r1' : seed;
    const sleepNights: R1SleepNightUi[] = [];
    for (let daysAgo = 6; daysAgo >= 0; daysAgo -= 1) {
      const dayMs = (nowSec - daysAgo * DAY_SECONDS) * 1000;
      const deep = 68 + stableInt(sourceSeed, daysAgo * 7 + 1, 34);
      const rem = 82 + stableInt(sourceSeed, daysAgo * 7 + 2, 36);
      const light = 225 + stableInt(sourceSeed, daysAgo * 7 + 3, 56);
      const wake = 8 + stableInt(sourceSeed, daysAgo * 7 + 4, 17);
      const total = deep + rem + light + wake;
      const score = Math.min(72 + stableInt(sourceSeed, daysAgo * 7 + 5, 20), 96);
      sleepNights.push({
        date: formatDay(dayMs, offsetMinutes),
        totalMin: total,
        deepMin: deep,
        remMin: rem,
        lightMin: light,
        wakeMin: wake,
        score,
        hrAvg: 57 + stableInt(sourceSeed, daysAgo * 7 + 6, 8),
        hrvAvg: 42 + stableInt(sourceSeed, daysAgo * 7 + 7, 17),
        tempAvg: (361 + stableInt(sourceSeed, daysAgo * 7 + 8, 7)) / 10.0,
      });
    }

    const hrBase: TimedPoint[] = [];
    const hrvBase: TimedPoint[] = [];
    const spo2Base: TimedPoint[] = [];
    const tempBase: TimedPoint[] = [];
    for (let index = 0; index < 12; index += 1) {
      const at = nowSec - (11 - index) * SERIES_STEP_SECONDS;
      const wobble = (stableInt(sourceSeed, index * 13 + 1, 9) - 4) / 2.0;
      const epochMs = at * 1000;
      const formatted = formatMonthDayTime(epochMs, offsetMinutes);
      hrBase.push({
        epochMs,
        point: {
          at: formatted,
          value: 62.0 + wobble * 6 + (index % 3),
          unit: 'bpm',
        },
      });
      hrvBase.push({
        epochMs,
        point: {
          at: formatted,
          value: Math.max(48.0 + wobble * 4, 28.0),
          unit: 'ms',
        },
      });
      spo2Base.push({
        epochMs,
        point: {
          at: formatted,
          value: Math.min(Math.max(97.4 + wobble * 0.4, 94.0), 99.8),
          unit: '%',
        },
      });
      tempBase.push({
        epochMs,
        point: {
          at: formatted,
          value: 36.3 + wobble * 0.2,
          unit: '°C',
        },
      });
    }

    const sportSessions: R1SportSessionUi[] = [
      {
        startedAt: formatMonthDayTime((nowSec - 7200) * 1000, offsetMinutes),
        type: 'Running',
        durationSec: 1820,
        distanceM: 5200,
        calories: 310,
        avgHr: 142,
        state: 'Local data',
      },
      {
        startedAt: formatMonthDayTime((nowSec - 26 * 3600) * 1000, offsetMinutes),
        type: 'Walking',
        durationSec: 2400,
        distanceM: 3100,
        calories: 160,
        avgHr: 104,
        state: 'Local data',
      },
    ];

    let lastRawHr: number | null = null;
    let lastRawSpo2: number | null = null;
    let lastRawHrv: number | null = null;
    let lastRawTemp: number | null = null;
    let rawApplied = 0;
    const rawSport: R1SportSessionUi[] = [];

    const fallbackMs = nowSec * 1000;
    const orderedRaw = rawFrames
      .slice(-200)
      .map((value, index) => ({
        value,
        index,
        orderMs: epochMsOrder(value, fallbackMs),
      }))
      .sort((left, right) => {
        if (left.orderMs < right.orderMs) return -1;
        if (left.orderMs > right.orderMs) return 1;
        return left.index - right.index;
      })
      .map((entry) => entry.value);

    for (const frame of orderedRaw) {
      if ((frame.status & 0x01) !== 0) continue;
      const atMs = epochMsForDisplay(frame, fallbackMs);
      const at = formatMonthDayTime(atMs, offsetMinutes);
      let used = false;
      const bpm = frame.values['bpm'];
      if (bpm !== undefined) {
        hrBase.push({
          epochMs: atMs,
          point: { at, value: bpm, unit: 'bpm' },
        });
        lastRawHr = bpm;
        used = true;
      }
      const spo2 = frame.values['spo2'];
      if (spo2 !== undefined) {
        spo2Base.push({
          epochMs: atMs,
          point: { at, value: spo2, unit: '%' },
        });
        lastRawSpo2 = spo2;
        used = true;
      }
      const hrv = frame.values['hrv'];
      if (hrv !== undefined) {
        hrvBase.push({
          epochMs: atMs,
          point: { at, value: hrv, unit: 'ms' },
        });
        lastRawHrv = hrv;
        used = true;
      }
      const temperature = frame.values['temperature'];
      if (temperature !== undefined) {
        tempBase.push({
          epochMs: atMs,
          point: { at, value: temperature / 100.0, unit: '°C' },
        });
        lastRawTemp = temperature;
        used = true;
      }
      if (
        frame.metric === 'sportRunData' &&
        (frame.values['duration'] !== undefined || frame.values['distance'] !== undefined)
      ) {
        rawSport.push({
          startedAt: at,
          type: 'Sport (RAW)',
          durationSec: frame.values['duration'] ?? 0,
          distanceM: frame.values['distance'] ?? 0,
          calories: frame.values['calories'] ?? 0,
          avgHr: lastRawHr ?? 0,
          state: 'RAW',
        });
        used = true;
      }
      if (used) rawApplied += 1;
    }
    sportSessions.push(...rawSport.slice(-5));

    const hr = trimmedSeries(hrBase);
    const hrv = trimmedSeries(hrvBase);
    const spo2 = trimmedSeries(spo2Base);
    const temp = trimmedSeries(tempBase);
    const lastHrValue = hr.at(-1)?.value;
    const lastSpo2Value = spo2.at(-1)?.value;
    const lastHrvValue = hrv.at(-1)?.value;
    const lastTempValue = temp.at(-1)?.value;
    const latestHr =
      lastRawHr ?? (lastHrValue !== undefined ? doubleToInt(lastHrValue) : 62);
    const latestSpo2 =
      lastRawSpo2 ?? (lastSpo2Value !== undefined ? doubleToInt(lastSpo2Value) : 98);
    const latestHrv =
      lastRawHrv ?? (lastHrvValue !== undefined ? doubleToInt(lastHrvValue) : 48);
    const latestTempRaw =
      lastRawTemp ?? roundToInt((lastTempValue ?? 36.3) * 100);
    const latestSteps = 6000 + stableInt(sourceSeed, 99, 3500);

    let summary =
      `Synthetic demo · ${GoMoreLocal.DATA_SOURCE} · Sleep ${sleepNights.length} nights` +
      ` · Sport ${sportSessions.length} sessions` +
      ` · Series ${hr.length}/${hrv.length}/${spo2.length}/${temp.length}pt`;
    if (rawFrames.length > 0) {
      summary += ` · RAW ${rawApplied} of ${rawFrames.length} applied`;
    }

    return {
      sleepNights,
      sportSessions,
      hrSeries: hr,
      hrvSeries: hrv,
      spo2Series: spo2,
      skinTempSeries: temp,
      latestHr,
      latestSpo2,
      latestHrv,
      latestTempRaw,
      latestSteps,
      rawFrameCount: rawFrames.length,
      rawApplied,
      summary,
    };
  }

  /** Builds a view from received frames without synthetic fallback measurements. */
  static buildObservedHealth(nowSec: number, rawFrames: readonly R1HealthFrameUi[], offsetMinutes = 0, source: ObservedHealth['source'] = 'R1 observed frames'): ObservedHealth {
    const series: Record<'hr' | 'hrv' | 'spo2' | 'temperature', TimedPoint[]> = {
      hr: [], hrv: [], spo2: [], temperature: [],
    };
    const latest: Record<'hr' | 'hrv' | 'spo2' | 'temperature' | 'steps', number | null> = {
      hr: null, hrv: null, spo2: null, temperature: null, steps: null,
    };
    const sports: ObservedSportSession[] = [];
    let rawApplied = 0;
    const fallbackMs = nowSec * 1000;
    const observedTime = (frame: R1HealthFrameUi): number => {
      const timestamp = frame.values['pointTimestampSec'];
      if (timestamp !== undefined && Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp <= 8_640_000_000_000) {
        return timestamp * 1000;
      }
      return epochMsForDisplay(frame, fallbackMs);
    };
    const ordered = rawFrames.slice(-200).map((frame, index) => ({ frame, index, epochMs: observedTime(frame) }))
      .sort((a, b) => a.epochMs - b.epochMs || a.index - b.index);
    for (const { frame, epochMs } of ordered) {
      if ((frame.status & 1) !== 0) continue;
      const at = formatMonthDayTime(epochMs, offsetMinutes);
      let used = false;
      for (const [key, field, unit, scale] of [
        ['hr', 'bpm', 'bpm', 1], ['hrv', 'hrv', 'ms', 1],
        ['spo2', 'spo2', '%', 1], ['temperature', 'temperature', '°C', 0.01],
      ] as const) {
        const value = frame.values[field];
        if (value !== undefined && Number.isFinite(value)) {
          series[key].push({ epochMs, point: { at, value: value * scale, unit } });
          latest[key] = value;
          used = true;
        }
      }
      const steps = frame.values['allDaySteps'] ?? frame.values['steps'];
      if (steps !== undefined && Number.isFinite(steps)) {
        latest.steps = steps;
        used = true;
      }
      const duration = frame.values['duration'];
      const distance = frame.values['distance'];
      if (frame.metric === 'sportRunData' && duration !== undefined && distance !== undefined && Number.isFinite(duration) && Number.isFinite(distance)) {
        const calories = frame.values['calories'];
        const avgHr = frame.values['avgHr'];
        sports.push({ startedAt: at, type: 'Sport (RAW)', durationSec: duration, distanceM: distance,
          calories: calories !== undefined && Number.isFinite(calories) ? calories : null,
          avgHr: avgHr !== undefined && Number.isFinite(avgHr) ? avgHr : null, state: 'RAW' });
        used = true;
      }
      if (used) rawApplied += 1;
    }
    return {
      source, sleepNights: [], sportSessions: sports.slice(-5),
      hrSeries: trimmedSeries(series.hr), hrvSeries: trimmedSeries(series.hrv),
      spo2Series: trimmedSeries(series.spo2), skinTempSeries: trimmedSeries(series.temperature),
      latestHr: latest.hr, latestHrv: latest.hrv, latestSpo2: latest.spo2,
      latestTempRaw: latest.temperature, latestSteps: latest.steps,
      rawFrameCount: rawFrames.length, rawApplied,
      summary: `${source} · RAW ${rawApplied} of ${rawFrames.length} applied`,
    };
  }

  static readyJson(health: LocalHealth | ObservedHealth, generatedAtMs: number): string {
    if (!Number.isFinite(generatedAtMs)) {
      throw new RangeError('generatedAtMs must be finite');
    }
    const numberOrNull = (value: number | null): string => value === null ? 'null' : formatInt(value);
    const latestTempRaw = health.latestTempRaw === null ? null : doubleToInt(health.latestTempRaw);
    const parts: string[] = [];
    parts.push('{\n');
    parts.push(`  "source": "${jsonEscape('source' in health ? health.source : GoMoreLocal.DATA_SOURCE)}",\n`);
    parts.push(`  "generatedAtMs": ${generatedAtMs},\n`);
    parts.push(`  "rawFrameCount": ${formatInt(health.rawFrameCount)},\n`);
    parts.push(`  "rawApplied": ${formatInt(health.rawApplied)},\n`);
    parts.push('  "latest": {\n');
    parts.push(`    "heartRateBpm": ${numberOrNull(health.latestHr)},\n`);
    parts.push(`    "hrvMs": ${numberOrNull(health.latestHrv)},\n`);
    parts.push(`    "spo2Percent": ${numberOrNull(health.latestSpo2)},\n`);
    parts.push(
      `    "skinTempC": ${latestTempRaw === null ? 'null' : formatFixedDecimal(latestTempRaw / 100.0, 2)},\n`,
    );
    parts.push(`    "steps": ${numberOrNull(health.latestSteps)}\n`);
    parts.push('  },\n');
    parts.push('  "sleepNights": [\n');
    health.sleepNights.forEach((night, index) => {
      parts.push(
        `    {"date": "${jsonEscape(night.date)}", "score": ${formatInt(night.score)}, "totalMin": ${formatInt(night.totalMin)}, `,
      );
      parts.push(
        `"deepMin": ${formatInt(night.deepMin)}, "remMin": ${formatInt(night.remMin)}, "lightMin": ${formatInt(night.lightMin)}, "wakeMin": ${formatInt(night.wakeMin)}, `,
      );
      parts.push(
        `"hrAvg": ${formatInt(night.hrAvg)}, "hrvAvg": ${formatInt(night.hrvAvg)}, "tempAvgC": ${formatFixedDecimal(night.tempAvg, 1)}}`,
      );
      if (index !== health.sleepNights.length - 1) parts.push(',');
      parts.push('\n');
    });
    parts.push('  ],\n');
    parts.push('  "sportSessions": [\n');
    health.sportSessions.forEach((session, index) => {
      parts.push(
        `    {"startedAt": "${jsonEscape(session.startedAt)}", "type": "${jsonEscape(session.type)}", `,
      );
      parts.push(
        `"durationSec": ${formatInt(session.durationSec)}, "distanceM": ${formatInt(session.distanceM)}, "calories": ${numberOrNull(session.calories)}, `,
      );
      parts.push(
        `"avgHr": ${numberOrNull(session.avgHr)}, "state": "${jsonEscape(session.state)}"}`,
      );
      if (index !== health.sportSessions.length - 1) parts.push(',');
      parts.push('\n');
    });
    parts.push('  ],\n');

    const series = (
      name: string,
      points: readonly R1SeriesPointUi[],
      unit: string,
      last: boolean,
    ): void => {
      parts.push(`  "${name}": [`);
      points.forEach((point, index) => {
        if (index > 0) parts.push(', ');
        const num =
          unit === 'bpm' || unit === 'ms'
            ? formatInt(point.value)
            : formatFixedDecimal(point.value, 2);
        parts.push(`{"at": "${jsonEscape(point.at)}", "value": ${num}}`);
      });
      parts.push(']');
      if (!last) parts.push(',');
      parts.push('\n');
    };
    series('heartRateSeries', health.hrSeries, 'bpm', false);
    series('hrvSeries', health.hrvSeries, 'ms', false);
    series('spo2Series', health.spo2Series, '%', false);
    series('skinTempSeries', health.skinTempSeries, '°C', true);
    parts.push('}\n');
    return parts.join('');
  }
}
