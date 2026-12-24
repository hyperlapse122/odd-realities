export interface DateProvider {
  now(): Date;
}

export interface TimeZoneProvider {
  offsetMinutesAt(epochMs: number): number;
}

export interface SystemTime {
  unixSec: number;
  timezoneHours: number;
}

export function systemTime(date: DateProvider, timeZone: TimeZoneProvider): SystemTime {
  const nowMs = date.now().getTime();
  if (!Number.isFinite(nowMs)) {
    throw new RangeError('DateProvider returned an invalid date');
  }
  const offsetMinutes = timeZone.offsetMinutesAt(nowMs);
  if (!Number.isFinite(offsetMinutes)) {
    throw new RangeError('TimeZoneProvider returned an invalid offset');
  }
  return {
    unixSec: Math.trunc(nowMs / 1000),
    timezoneHours: Math.trunc(offsetMinutes / 60),
  };
}
