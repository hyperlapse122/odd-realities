import { describe, expect, it } from 'vitest';
import {
  formatDay,
  formatHourMinute,
  formatMonthDayTime,
  formatMonthDayWeekday,
} from '../src/date/civil-date.js';

describe('civil-date', () => {
  const instantMs = Date.UTC(2024, 11, 18, 8, 0, 0);

  it('defaults to deterministic UTC formatting', () => {
    expect(formatDay(instantMs)).toBe('2024-12-18');
    expect(formatMonthDayTime(instantMs)).toBe('12-18 08:00');
    expect(formatHourMinute(instantMs)).toBe('08:00');
    expect(formatMonthDayWeekday(instantMs)).toBe('Dec 18, Wed');
  });

  it('formats Seoul KST calendar fields with the explicit offset', () => {
    expect(formatHourMinute(instantMs, 540)).toBe('17:00');
    expect(formatMonthDayTime(instantMs, 540)).toBe('12-18 17:00');
    expect(formatDay(instantMs, 540)).toBe('2024-12-18');
    expect(formatMonthDayWeekday(instantMs, 540)).toBe('Dec 18, Wed');
  });

  it('formats negative offsets across date and weekday boundaries', () => {
    const earlyUtcMs = Date.UTC(2024, 11, 18, 2, 0, 0);
    expect(formatHourMinute(earlyUtcMs, -300)).toBe('21:00');
    expect(formatMonthDayTime(earlyUtcMs, -300)).toBe('12-17 21:00');
    expect(formatDay(earlyUtcMs, -300)).toBe('2024-12-17');
    expect(formatMonthDayWeekday(earlyUtcMs, -300)).toBe('Dec 17, Tue');
    expect(formatMonthDayWeekday(earlyUtcMs, -570)).toBe('Dec 17, Tue');
    expect(formatHourMinute(earlyUtcMs, 330)).toBe('07:30');
  });
});
