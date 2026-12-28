import { describe, expect, it } from 'vitest';
import { encodeUtf8 } from '../src/byte/utf8.js';
import { GoMoreLocal } from '../src/gomore/gomore-local.js';
import {
  formatHealthFrame,
  GoMoreRawStore,
  parseHealthFrame,
} from '../src/gomore/gomore-raw-store.js';
import { R1HealthProtocol } from '../src/ring/r1-health-protocol.js';
import { RingProtocol } from '../src/ring/ring-protocol.js';
import { R1HealthFrameUi } from '../src/model/models.js';
import type { Int64 } from '../src/num/int64.js';
import { requireAt, requireValue } from './helpers.js';

interface FrameInput {
  time: string;
  metric: string;
  summary: string;
  hex: string;
  values?: Readonly<Record<string, number>>;
  epochMs?: Int64;
  moduleWire?: number;
  cmdWire?: number;
  subWire?: number;
  status?: number;
}

function frame(input: FrameInput): R1HealthFrameUi {
  return {
    time: input.time,
    metric: input.metric,
    summary: input.summary,
    hex: input.hex,
    values: input.values ?? {},
    epochMs: input.epochMs ?? 0,
    moduleWire: input.moduleWire ?? 0,
    cmdWire: input.cmdWire ?? 0,
    subWire: input.subWire ?? 0,
    status: input.status ?? 0,
  };
}

/** Heart rate, temperature, an ACK that must not count as a measurement, and a sport run. */
const READY_JSON_FRAMES: R1HealthFrameUi[] = [
  frame({
    time: '12:00:00.000',
    metric: 'heartRate',
    summary: 'heartRate bpm=91',
    hex: '5b',
    values: { bpm: 91 },
    epochMs: 1764999900000,
    moduleWire: 2,
    cmdWire: 1,
    subWire: 2,
  }),
  frame({
    time: '12:01:00.000',
    metric: 'temperature',
    summary: 'temperature 3682',
    hex: '620e',
    values: { temperature: 3682 },
    epochMs: 1764999960000,
    moduleWire: 2,
    cmdWire: 3,
    subWire: 1,
  }),
  frame({
    time: '12:01:00.500',
    metric: 'heartRate',
    summary: 'ACK',
    hex: 'ff',
    values: { bpm: 200 },
    epochMs: 1764999961000,
    moduleWire: 2,
    cmdWire: 1,
    subWire: 2,
    status: 1,
  }),
  frame({
    time: '12:01:30.000',
    metric: 'sportRunData',
    summary: 'sport',
    hex: '00',
    values: { duration: 480, distance: 2100, calories: 140 },
    epochMs: 1764999990000,
    moduleWire: 3,
    cmdWire: 8,
  }),
];

const READY_JSON = `{
  "source": "Built-in local data (no GoMore API)",
  "generatedAtMs": 1765000123456,
  "rawFrameCount": 4,
  "rawApplied": 3,
  "latest": {
    "heartRateBpm": 91,
    "hrvMs": 48,
    "spo2Percent": 97,
    "skinTempC": 36.82,
    "steps": 7480
  },
  "sleepNights": [
    {"date": "2025-11-30", "score": 76, "totalMin": 484, "deepMin": 100, "remMin": 97, "lightMin": 275, "wakeMin": 12, "hrAvg": 64, "hrvAvg": 44, "tempAvgC": 36.3},
    {"date": "2025-12-01", "score": 83, "totalMin": 438, "deepMin": 69, "remMin": 104, "lightMin": 254, "wakeMin": 11, "hrAvg": 63, "hrvAvg": 46, "tempAvgC": 36.4},
    {"date": "2025-12-02", "score": 78, "totalMin": 452, "deepMin": 100, "remMin": 83, "lightMin": 261, "wakeMin": 8, "hrAvg": 58, "hrvAvg": 45, "tempAvgC": 36.4},
    {"date": "2025-12-03", "score": 77, "totalMin": 423, "deepMin": 69, "remMin": 90, "lightMin": 240, "wakeMin": 24, "hrAvg": 57, "hrvAvg": 42, "tempAvgC": 36.4},
    {"date": "2025-12-04", "score": 80, "totalMin": 431, "deepMin": 70, "remMin": 97, "lightMin": 255, "wakeMin": 9, "hrAvg": 60, "hrvAvg": 58, "tempAvgC": 36.4},
    {"date": "2025-12-05", "score": 79, "totalMin": 437, "deepMin": 73, "remMin": 104, "lightMin": 250, "wakeMin": 10, "hrAvg": 59, "hrvAvg": 42, "tempAvgC": 36.3},
    {"date": "2025-12-06", "score": 82, "totalMin": 419, "deepMin": 94, "remMin": 87, "lightMin": 225, "wakeMin": 13, "hrAvg": 62, "hrvAvg": 58, "tempAvgC": 36.3}
  ],
  "sportSessions": [
    {"startedAt": "12-06 03:46", "type": "Running", "durationSec": 1820, "distanceM": 5200, "calories": 310, "avgHr": 142, "state": "Local data"},
    {"startedAt": "12-05 03:46", "type": "Walking", "durationSec": 2400, "distanceM": 3100, "calories": 160, "avgHr": 104, "state": "Local data"},
    {"startedAt": "12-06 05:46", "type": "Sport (RAW)", "durationSec": 480, "distanceM": 2100, "calories": 140, "avgHr": 91, "state": "RAW"}
  ],
  "heartRateSeries": [{"at": "12-06 00:16", "value": 71}, {"at": "12-06 00:46", "value": 51}, {"at": "12-06 01:16", "value": 58}, {"at": "12-06 01:46", "value": 59}, {"at": "12-06 02:16", "value": 66}, {"at": "12-06 02:46", "value": 76}, {"at": "12-06 03:16", "value": 74}, {"at": "12-06 03:46", "value": 72}, {"at": "12-06 04:16", "value": 61}, {"at": "12-06 04:46", "value": 50}, {"at": "12-06 05:16", "value": 51}, {"at": "12-06 05:45", "value": 91}, {"at": "12-06 05:46", "value": 64}],
  "hrvSeries": [{"at": "12-06 00:16", "value": 54}, {"at": "12-06 00:46", "value": 40}, {"at": "12-06 01:16", "value": 44}, {"at": "12-06 01:46", "value": 46}, {"at": "12-06 02:16", "value": 50}, {"at": "12-06 02:46", "value": 56}, {"at": "12-06 03:16", "value": 56}, {"at": "12-06 03:46", "value": 54}, {"at": "12-06 04:16", "value": 46}, {"at": "12-06 04:46", "value": 40}, {"at": "12-06 05:16", "value": 40}, {"at": "12-06 05:46", "value": 48}],
  "spo2Series": [{"at": "12-06 00:16", "value": 98.00}, {"at": "12-06 00:46", "value": 96.60}, {"at": "12-06 01:16", "value": 97.00}, {"at": "12-06 01:46", "value": 97.20}, {"at": "12-06 02:16", "value": 97.60}, {"at": "12-06 02:46", "value": 98.20}, {"at": "12-06 03:16", "value": 98.20}, {"at": "12-06 03:46", "value": 98.00}, {"at": "12-06 04:16", "value": 97.20}, {"at": "12-06 04:46", "value": 96.60}, {"at": "12-06 05:16", "value": 96.60}, {"at": "12-06 05:46", "value": 97.40}],
  "skinTempSeries": [{"at": "12-06 00:16", "value": 36.60}, {"at": "12-06 00:46", "value": 35.90}, {"at": "12-06 01:16", "value": 36.10}, {"at": "12-06 01:46", "value": 36.20}, {"at": "12-06 02:16", "value": 36.40}, {"at": "12-06 02:46", "value": 36.70}, {"at": "12-06 03:16", "value": 36.70}, {"at": "12-06 03:46", "value": 36.60}, {"at": "12-06 04:16", "value": 36.20}, {"at": "12-06 04:46", "value": 35.90}, {"at": "12-06 05:16", "value": 35.90}, {"at": "12-06 05:46", "value": 36.82}, {"at": "12-06 05:46", "value": 36.30}]
}
`;

describe('GoMoreLocalTest', () => {
  it('localKeyIsDeterministic64HexWithoutApi', () => {
    const k1 = GoMoreLocal.generateLocalKey('uuid-a');
    const k2 = GoMoreLocal.generateLocalKey('uuid-a');
    const k3 = GoMoreLocal.generateLocalKey('uuid-b');
    expect(k1).toBe(k2);
    expect(k1 === k3).toBe(false);
    expect(k1.length).toBe(64);
    expect(encodeUtf8(k1).length).toBe(64);
    expect(RingProtocol.isValidGoMorePKey(k1)).toBe(true);
    expect(/^[0-9a-f]+$/.test(k1)).toBe(true);
    expect(RingProtocol.isValidGoMorePKey(GoMoreLocal.localKeyForDevice(null, null))).toBe(true);
    const uuidKey = GoMoreLocal.localKeyForDevice('uuid-x', 'serial-y');
    expect(uuidKey).toBe(GoMoreLocal.generateLocalKey('uuid-x'));
    expect(GoMoreLocal.localKeyForDevice(null, 'serial-y')).toBe(
      GoMoreLocal.generateLocalKey('serial-y'),
    );
    expect(GoMoreLocal.localKeyForDevice('', ' ')).toBe(
      GoMoreLocal.generateLocalKey('offline-r1'),
    );
  });

  it('offlineHealthDataIsImmediatelyAvailable', () => {
    const health = GoMoreLocal.buildOfflineHealth(1_800_000_000, 'offline-r1');
    expect(health.sleepNights.length).toBe(7);
    expect(health.sportSessions.length).toBe(2);
    expect(health.hrSeries.length >= 12 && health.hrSeries.length <= 24).toBe(true);
    expect(health.hrSeries.length).toBe(health.hrvSeries.length);
    expect(health.hrSeries.length).toBe(health.spo2Series.length);
    expect(health.hrSeries.length).toBe(health.skinTempSeries.length);
    expect(health.latestHr >= 30 && health.latestHr <= 220).toBe(true);
    expect(health.latestSpo2 >= 94 && health.latestSpo2 <= 100).toBe(true);
    expect(health.latestHrv >= 20 && health.latestHrv <= 120).toBe(true);
    expect(health.latestTempRaw >= 3500 && health.latestTempRaw <= 3800).toBe(true);
    expect(health.latestSteps > 0).toBe(true);
    expect(
      health.sleepNights.every((night) => night.score >= 70 && night.score <= 96 && night.totalMin > 300),
    ).toBe(true);
    expect(health.summary).toContain('Synthetic demo');
    expect(health.summary).toContain('no GoMore API');
    const health2 = GoMoreLocal.buildOfflineHealth(1_800_000_000, 'offline-r1');
    expect(health2).toEqual(health);
  });

  it('rawFramesMergeIntoLocalHealthAndAckIsSkipped', () => {
    const t0 = 1_800_000_000_000;
    const frames = [
      frame({
        time: '11:00:00.000',
        metric: 'heartRate',
        summary: 'old',
        hex: '00',
        values: { bpm: 61 },
        epochMs: t0 - 60_000,
        moduleWire: 2,
        cmdWire: 1,
        subWire: 2,
      }),
      frame({
        time: '12:00:00.000',
        metric: 'heartRate',
        summary: 'heartRate bpm=88',
        hex: '0001020388',
        values: { bpm: 88 },
        epochMs: t0,
        moduleWire: 2,
        cmdWire: 1,
        subWire: 2,
      }),
      frame({
        time: '12:00:00.500',
        metric: 'spo2',
        summary: 'spo2 99',
        hex: '63',
        values: { spo2: 99 },
        epochMs: t0 + 1,
        moduleWire: 2,
        cmdWire: 2,
        subWire: 2,
      }),
      frame({
        time: '12:00:01.000',
        metric: 'hrv',
        summary: 'hrv 52',
        hex: '3400',
        values: { hrv: 52 },
        epochMs: t0 + 2,
        moduleWire: 2,
        cmdWire: 4,
        subWire: 2,
      }),
      frame({
        time: '12:00:01.500',
        metric: 'temperature',
        summary: 'temperature 3720',
        hex: 'e80e',
        values: { temperature: 3720 },
        epochMs: t0 + 3,
        moduleWire: 2,
        cmdWire: 3,
        subWire: 1,
      }),
      frame({
        time: '12:00:02.000',
        metric: 'heartRate',
        summary: 'ACK',
        hex: 'ff',
        values: { bpm: 200 },
        epochMs: t0 + 4,
        moduleWire: 2,
        cmdWire: 1,
        subWire: 2,
        status: 1,
      }),
      frame({
        time: '12:00:02.500',
        metric: 'sportRunData',
        summary: 'sport',
        hex: '00',
        values: { duration: 600, distance: 1200, calories: 50 },
        epochMs: t0 + 5,
        moduleWire: 3,
        cmdWire: 8,
        subWire: 0,
      }),
    ];
    const health = GoMoreLocal.buildOfflineHealth(1_800_000_000, 'offline-r1', frames);
    expect(health.rawFrameCount).toBe(7);
    expect(health.rawApplied).toBe(6);
    expect(health.latestHr).toBe(88);
    expect(health.hrSeries.at(-1)!.value).toBeCloseTo(88.0, 3);
    expect(health.latestSpo2).toBe(99);
    expect(health.latestHrv).toBe(52);
    expect(health.latestTempRaw).toBe(3720);
    expect(health.skinTempSeries.at(-1)!.value).toBeCloseTo(37.2, 3);
    expect(
      health.hrSeries.every(
        (point, index) => index === 0 || health.hrSeries[index - 1]!.at <= point.at,
      ),
    ).toBe(true);
    expect(
      health.sportSessions.some(
        (session) => session.type === 'Sport (RAW)' && session.distanceM === 1200,
      ),
    ).toBe(true);
    expect(health.summary).toContain('RAW 6 of 7 applied');
  });

  it('keeps missing sport and vital values unknown for observed frames', () => {
    const sport = frame({
      time: '12:00', metric: 'sportRunData', summary: 'sport', hex: '',
      values: { duration: 600, distance: 1200 }, epochMs: 1_800_000_000_000,
      moduleWire: 3, cmdWire: 8, subWire: 0,
    });
    const health = GoMoreLocal.buildObservedHealth(1_800_000_000, [sport]);
    expect(health.sleepNights).toEqual([]);
    expect(health.hrSeries).toEqual([]);
    expect(health.latestHr).toBeNull();
    expect(health.latestSteps).toBeNull();
    expect(health.sportSessions).toHaveLength(1);
    expect(health.sportSessions[0]).toMatchObject({ calories: null, avgHr: null });
    const output = JSON.parse(GoMoreLocal.readyJson(health, 1_800_000_000_000));
    expect(output.source).toBe('R1 observed frames');
    expect(output.latest.heartRateBpm).toBeNull();
    expect(output.sportSessions[0]).toMatchObject({ calories: null, avgHr: null });
    const hr = frame({
      time: '11:59', metric: 'heartRate', summary: 'hr', hex: '',
      values: { bpm: 88 }, epochMs: 1_799_999_999_000,
      moduleWire: 2, cmdWire: 1, subWire: 2,
    });
    const observed = GoMoreLocal.buildObservedHealth(1_800_000_000, [hr, sport]);
    expect(observed.latestHr).toBe(88);
    expect(observed.sportSessions[0]!.avgHr).toBeNull();
    const olderMeasurement = { ...hr, epochMs: 1_800_000_010_000, values: { bpm: 55, pointTimestampSec: 1_799_999_900 } };
    const newerMeasurement = { ...hr, epochMs: 1_800_000_000_000, values: { bpm: 70, pointTimestampSec: 1_799_999_950 } };
    const history = GoMoreLocal.buildObservedHealth(1_800_000_010, [olderMeasurement, newerMeasurement]);
    expect(history.latestHr).toBe(70);
    expect(history.hrSeries.map(point => point.value)).toEqual([55, 70]);
    expect(history.hrSeries[0]!.at).toBe('01-15 07:58');
    const zeroCalories = { ...sport, values: { duration: 600, distance: 1200, calories: 0 } };
    expect(GoMoreLocal.buildObservedHealth(1_800_000_000, [zeroCalories]).sportSessions[0]!.calories).toBe(0);
  });

  it('parserTemperatureScaleMergesConsistently', () => {
    const packet = requireValue(
      RingProtocol.decode(
        RingProtocol.encodeV2Raw(21, 2, 3, 1, Uint8Array.from([0x70, 0x0e])),
      ),
      'temperature packet',
    );
    const parsed = R1HealthProtocol.parse(packet);
    expect(parsed.values['temperature']).toBe(3696);
    const temperatureFrame = frame({
      time: '12:00:00.000',
      metric: parsed.metric,
      summary: parsed.summary,
      hex: '700e',
      values: parsed.values,
      epochMs: 1_800_000_000_000,
      moduleWire: 2,
      cmdWire: 3,
      subWire: 1,
    });
    const health = GoMoreLocal.buildOfflineHealth(1_800_000_000, 'offline-r1', [
      temperatureFrame,
    ]);
    expect(health.latestTempRaw).toBe(3696);
    expect(health.skinTempSeries.at(-1)!.value).toBeCloseTo(36.96, 3);
  });

  it('rawStorePersistsAcrossInstancesSanitizesAndDeletesExport', () => {
    const store = new GoMoreRawStore();
    expect(store.load()).toEqual([]);
    const f1 = frame({
      time: '12:34:56.789',
      metric: 'heartRate\nX',
      summary: 'heartRate/sub bpm=77\ttab\nline',
      hex: 'AA BB CC',
      values: { bpm: 77 },
      epochMs: 123456,
      moduleWire: 2,
      cmdWire: 1,
      subWire: 2,
      status: 3,
    });
    expect(store.append(f1)).toBe(true);
    expect(store.count()).toBe(1);
    const store2 = new GoMoreRawStore(store.rawTsv);
    const loaded = store2.load();
    expect(loaded.length).toBe(1);
    expect(loaded[0]!.metric).toBe('heartRate X');
    expect(loaded[0]!.epochMs).toBe(123456);
    expect(loaded[0]!.moduleWire).toBe(2);
    expect(loaded[0]!.status).toBe(3);
    expect(loaded[0]!.hex).toBe('AA BB CC');
    expect(loaded[0]!.values['bpm']).toBe(77);
    expect(loaded[0]!.summary.includes('\t')).toBe(false);
    expect(loaded[0]!.summary.includes('\n')).toBe(false);
    const exported = store2.exportText();
    expect(exported).not.toBeNull();
    const text = requireValue(exported, 'exported TSV');
    expect(text).toContain('# GoMore local RAW export');
    expect(text).toContain('AA BB CC');
    expect(store2.rawTsv.length > 0).toBe(true);
    store2.clear();
    expect(store2.count()).toBe(0);
    expect(store2.load()).toEqual([]);
    expect(store2.exportTsv).toBeNull();
    expect(store2.exportText()).toBeNull();
    const store3 = new GoMoreRawStore('');
    expect(store3.exportText()).toBeNull();
  });

  it('readyJsonContainsUsableMetricsWithoutRawHex', () => {
    const health = GoMoreLocal.buildOfflineHealth(1_800_000_000, 'offline-r1');
    const json = GoMoreLocal.readyJson(health, 123456789);
    expect(json).toContain('"source": "Built-in local data (no GoMore API)"');
    expect(json).toContain('"generatedAtMs": 123456789');
    expect(json).toContain(`"heartRateBpm": ${health.latestHr}`);
    expect(json).toContain(`"hrvMs": ${health.latestHrv}`);
    expect(json).toContain(`"spo2Percent": ${health.latestSpo2}`);
    expect(json).toContain('"sleepNights": [');
    expect(json).toContain('"sportSessions": [');
    expect(json).toContain('"heartRateSeries": [');
    expect(json).toContain('"skinTempSeries": [');
    expect(json.includes('hex')).toBe(false);
    expect(json).toContain(`"steps": ${health.latestSteps}`);
  });

  it('seriesOrderUsesEpochAcrossYearBoundary', () => {
    const now = 1735689600 + 600;
    const oldEpochMs = 1735689000 * 1000;
    const frames = [
      frame({
        time: '23:50:00.000',
        metric: 'heartRate',
        summary: 'old year',
        hex: '37',
        values: { bpm: 55 },
        epochMs: oldEpochMs,
        moduleWire: 2,
        cmdWire: 1,
        subWire: 2,
      }),
      frame({
        time: '00:05:00.000',
        metric: 'heartRate',
        summary: 'new year',
        hex: '4d',
        values: { bpm: 77 },
        epochMs: (now - 300) * 1000,
        moduleWire: 2,
        cmdWire: 1,
        subWire: 2,
      }),
    ];
    const health = GoMoreLocal.buildOfflineHealth(now, 'offline-r1', frames);
    expect(health.latestHr).toBe(77);
    const oldIndex = health.hrSeries.findIndex((point) => point.value === 55.0);
    const newIndex = health.hrSeries.findIndex((point) => point.value === 77.0);
    expect(oldIndex >= 0 && newIndex > oldIndex).toBe(true);
    expect(
      health.hrSeries.every(
        (point, index) =>
          index === 0 ||
          !point.at.includes('12-31') ||
          !health.hrSeries[index - 1]!.at.includes('01-01'),
      ),
    ).toBe(true);
  });

  it('readyJsonEscapesControlCharacters', () => {
    const health = GoMoreLocal.buildOfflineHealth(1_800_000_000, 'offline-r1');
    const first = requireAt(health.sleepNights, 0, 'sleep night');
    const dirty = {
      ...health,
      sleepNights: [{ ...first, date: 'd\t\b\u0001' }],
    };
    const json = GoMoreLocal.readyJson(dirty, 1765000123456);
    expect(json).toContain('d\\t\\b\\u0001');
    expect(json.includes('\t')).toBe(false);
    expect(json.includes('\u0001')).toBe(false);
  });

  it('uses explicit local offsets for offline local dates and sport times', () => {
    const nowSec = Date.UTC(2024, 11, 18, 20, 0, 0) / 1000;
    const utc = GoMoreLocal.buildOfflineHealth(nowSec, 'offline-r1');
    const seoul = GoMoreLocal.buildOfflineHealth(nowSec, 'offline-r1', [], 540);
    expect(utc.sleepNights.at(-1)!.date).toBe('2024-12-18');
    expect(seoul.sleepNights.at(-1)!.date).toBe('2024-12-19');
    expect(utc.sportSessions[0]!.startedAt).toBe('12-18 18:00');
    expect(seoul.sportSessions[0]!.startedAt).toBe('12-19 03:00');
    const earlySec = Date.UTC(2024, 11, 18, 2, 0, 0) / 1000;
    const newYork = GoMoreLocal.buildOfflineHealth(earlySec, 'offline-r1', [], -300);
    expect(newYork.sleepNights.at(-1)!.date).toBe('2024-12-17');
    expect(newYork.sportSessions[0]!.startedAt).toBe('12-17 19:00');
  });

  it('matches JVM integer conversions and decimal formatting', () => {
    const health = GoMoreLocal.buildOfflineHealth(1_800_000_000, 'offline-r1');
    const first = requireAt(health.sleepNights, 0, 'sleep night');
    const point = requireAt(health.skinTempSeries, 0, 'skin temp point');
    const custom = {
      ...health,
      sleepNights: [
        { ...first, tempAvg: 36.15 },
        { ...first, tempAvg: -36.15 },
        { ...first, tempAvg: 2.675 },
        { ...first, tempAvg: -2.675 },
      ],
      skinTempSeries: [
        { ...point, value: 36.15 },
        { ...point, value: -36.15 },
        { ...point, value: 2.675 },
        { ...point, value: -2.675 },
      ],
      hrSeries: [
        { ...point, unit: 'bpm', value: Number.NaN },
        { ...point, unit: 'bpm', value: Number.POSITIVE_INFINITY },
        { ...point, unit: 'bpm', value: Number.NEGATIVE_INFINITY },
        { ...point, unit: 'bpm', value: 12.9 },
      ],
    };
    const json = GoMoreLocal.readyJson(custom, 123);
    expect(json).toContain('"tempAvgC": 36.2');
    expect(json).toContain('"tempAvgC": -36.2');
    expect(json).toContain('"tempAvgC": 2.7');
    expect(json).toContain('"tempAvgC": -2.7');
    expect(json).toContain('"value": 36.15');
    expect(json).toContain('"value": -36.15');
    expect(json).toContain('"value": 2.68');
    expect(json).toContain('"value": -2.68');
    expect(json).toContain('"value": 0');
    expect(json).toContain('"value": 2147483647');
    expect(json).toContain('"value": -2147483648');
    expect(json).toContain('"value": 12');
    expect(json.includes('NaN')).toBe(false);
    expect(json.includes('Infinity')).toBe(false);
  });

  it('refuses non-finite decimal values in readyJson', () => {
    const health = GoMoreLocal.buildOfflineHealth(1_800_000_000, 'offline-r1');
    const point = requireAt(health.skinTempSeries, 0, 'skin temp point');
    expect(() =>
      GoMoreLocal.readyJson(
        { ...health, skinTempSeries: [{ ...point, value: Number.NaN }] },
        123,
      ),
    ).toThrow(/non-finite/);
    const first = requireAt(health.sleepNights, 0, 'sleep night');
    expect(() =>
      GoMoreLocal.readyJson(
        { ...health, sleepNights: [{ ...first, tempAvg: Number.POSITIVE_INFINITY }] },
        123,
      ),
    ).toThrow(/non-finite/);
    expect(() => GoMoreLocal.readyJson(health, Number.NaN)).toThrow(/finite/);
  });

  it('applies legacy bigint timestamp raw frames without dropping values', () => {
    const nowSec = 1_800_000_000;
    const frames = [
      frame({
        time: '12:00:00.000',
        metric: 'heartRate',
        summary: 'future legacy',
        hex: '4d',
        values: { bpm: 77 },
        epochMs: 9_223_372_036_854_775_807n,
        moduleWire: 2,
        cmdWire: 1,
        subWire: 2,
      }),
      frame({
        time: '12:00:01.000',
        metric: 'temperature',
        summary: 'above safe',
        hex: '700e',
        values: { temperature: 3696 },
        epochMs: 9_007_199_254_740_993n,
        moduleWire: 2,
        cmdWire: 3,
        subWire: 1,
      }),
    ];
    const health = GoMoreLocal.buildOfflineHealth(nowSec, 'offline-r1', frames);
    expect(health.rawFrameCount).toBe(2);
    expect(health.rawApplied).toBe(2);
    expect(health.latestHr).toBe(77);
    expect(health.latestTempRaw).toBe(3696);
    expect(health.hrSeries.some((entry) => entry.value === 77)).toBe(true);
    expect(health.skinTempSeries.at(-1)!.value).toBeCloseTo(36.96, 3);
  });

  it('persists full int64 timestamps through raw TSV roundtrip', () => {
    const values = [
      9_223_372_036_854_775_807n,
      -9_223_372_036_854_775_808n,
      9_007_199_254_740_993n,
      9_007_199_254_740_992n,
    ];
    const store = new GoMoreRawStore();
    for (const epochMs of values) {
      expect(
        store.append(
          frame({
            time: '12:00:00.000',
            metric: 'heartRate',
            summary: `epoch ${String(epochMs)}`,
            hex: '5b',
            values: { bpm: 91 },
            epochMs,
            moduleWire: 2,
            cmdWire: 1,
            subWire: 2,
          }),
        ),
      ).toBe(true);
    }
    const loaded = new GoMoreRawStore(store.rawTsv).load();
    expect(loaded.map((entry) => entry.epochMs)).toEqual(values);
    expect(store.rawTsv).toContain('9223372036854775807');
    expect(store.rawTsv).toContain('-9223372036854775808');
    expect(new GoMoreRawStore(store.rawTsv).exportText()).toContain('9007199254740993');
    expect(
      store.append(
        frame({
          time: '12:00:00.000',
          metric: 'heartRate',
          summary: 'too large',
          hex: '5b',
          values: { bpm: 91 },
          epochMs: 9_223_372_036_854_775_808n,
          moduleWire: 2,
          cmdWire: 1,
          subWire: 2,
        }),
      ),
    ).toBe(false);
    expect(store.count()).toBe(values.length);
    expect(parseHealthFrame('9223372036854775808\t2\t1\t2\t0\theartRate\t12:00\tsum\tbpm=91\t5b')).toBeNull();
    expect(parseHealthFrame('-9223372036854775809\t2\t1\t2\t0\theartRate\t12:00\tsum\tbpm=91\t5b')).toBeNull();
    expect(parseHealthFrame('not-a-number\t2\t1\t2\t0\theartRate\t12:00\tsum\tbpm=91\t5b')).toBeNull();
    expect(
      parseHealthFrame('9007199254740993\t2\t1\t2\t0\theartRate\t12:00\tsum\tbpm=91\t5b')?.epochMs,
    ).toBe(9_007_199_254_740_993n);
    expect(() =>
      formatHealthFrame(
        frame({
          time: '12:00:00.000',
          metric: 'heartRate',
          summary: 'unsafe number',
          hex: '5b',
          values: { bpm: 91 },
          epochMs: 9_007_199_254_740_992,
          moduleWire: 2,
          cmdWire: 1,
          subWire: 2,
        }),
      ),
    ).toThrow(/safe integer/);
  });

  it('derives the local key from a trimmed UUID before the serial', () => {
    expect(GoMoreLocal.localKeyForDevice('  ring-uuid-7F3A  ', 'serial-ignored')).toBe(
      'eacf418eaaba64ec3f1f1c434ad11b54e2f45c081275f7fcbfc9a96fbf560704',
    );
  });

  it('writes the complete ready JSON for a fixed time and seed', () => {
    const health = GoMoreLocal.buildOfflineHealth(1765000000, 'ring-7f3a', READY_JSON_FRAMES, 0);
    expect(GoMoreLocal.readyJson(health, 1765000123456)).toBe(READY_JSON);
  });

  it('changes the ready JSON when an acknowledged frame carries a measurement', () => {
    const measured = READY_JSON_FRAMES.map((item) => ({ ...item, status: 0 }));
    const health = GoMoreLocal.buildOfflineHealth(1765000000, 'ring-7f3a', measured, 0);
    const json = GoMoreLocal.readyJson(health, 1765000123456);
    expect(json).toContain('"rawApplied": 4');
    expect(json).toContain('"heartRateBpm": 200');
  });
});
