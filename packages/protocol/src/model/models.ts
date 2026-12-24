import type { Int64 } from '../num/int64.js';

export type DeviceFamily = 'G2' | 'R1' | 'UNKNOWN';

export const DeviceFamily = {
  G2: 'G2',
  R1: 'R1',
  UNKNOWN: 'UNKNOWN',
} as const satisfies Record<DeviceFamily, DeviceFamily>;

export const DEVICE_FAMILY_LABELS: Readonly<Record<DeviceFamily, string>> = {
  G2: 'Even G2',
  R1: 'Even R1',
  UNKNOWN: 'Other',
};

export type Side = 'LEFT' | 'RIGHT';

export const Side = {
  LEFT: 'LEFT',
  RIGHT: 'RIGHT',
} as const satisfies Record<Side, Side>;

export const SIDE_LABELS: Readonly<Record<Side, string>> = {
  LEFT: 'Left',
  RIGHT: 'Right',
};

export interface R1HealthFrameUi {
  time: string;
  metric: string;
  summary: string;
  hex: string;
  values: Readonly<Record<string, number>>;
  epochMs: Int64;
  moduleWire: number;
  cmdWire: number;
  subWire: number;
  status: number;
}

export interface R1SleepNightUi {
  date: string;
  totalMin: number;
  deepMin: number;
  remMin: number;
  lightMin: number;
  wakeMin: number;
  score: number;
  hrAvg: number;
  hrvAvg: number;
  tempAvg: number;
}

export interface R1SportSessionUi {
  startedAt: string;
  type: string;
  durationSec: number;
  distanceM: number;
  calories: number;
  avgHr: number;
  state: string;
}

export interface R1SeriesPointUi {
  at: string;
  value: number;
  unit: string;
}

export interface MockNote {
  id: Int64;
  title: string;
  body: string;
}

export interface MockQuickItem {
  id: Int64;
  text: string;
  done: boolean;
}

export interface MockWeather {
  city: string;
  tempC: number;
  condition: string;
  icon: number;
}

export interface MockCalendarEvent {
  title: string;
  time: string;
  location: string;
}
