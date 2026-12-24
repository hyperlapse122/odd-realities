import { describe, expect, it } from 'vitest';
import { systemTime } from '../src/date/system-time.js';
import { RingProtocol } from '../src/ring/ring-protocol.js';

describe('systemTime adapter', () => {
  const instantMs = Date.UTC(2024, 11, 18, 8, 0, 0);

  it('uses injected Seoul and negative timezone providers', () => {
    const clock = { now: () => new Date(instantMs) };
    expect(systemTime(clock, { offsetMinutesAt: () => 540 })).toEqual({
      unixSec: Math.trunc(instantMs / 1000),
      timezoneHours: 9,
    });
    expect(systemTime(clock, { offsetMinutesAt: () => -300 })).toEqual({
      unixSec: Math.trunc(instantMs / 1000),
      timezoneHours: -5,
    });
    expect(systemTime(clock, { offsetMinutesAt: () => 330 })).toEqual({
      unixSec: Math.trunc(instantMs / 1000),
      timezoneHours: 5,
    });
  });

  it('passes the instant to the timezone provider and feeds timeSync', () => {
    const seen: number[] = [];
    const time = systemTime(
      { now: () => new Date(1765000123456) },
      {
        offsetMinutesAt: (epochMs) => {
          seen.push(epochMs);
          return 540;
        },
      },
    );
    expect(seen).toEqual([1765000123456]);
    expect(time).toEqual({ unixSec: 1765000123, timezoneHours: 9 });
    const packet = RingProtocol.decode(
      RingProtocol.timeSync(7, time.unixSec, time.timezoneHours),
    );
    expect(packet?.payload[0]).toBe(9);
    expect(packet?.payload[1]).toBe(0);
  });

  it('rejects invalid provider output', () => {
    expect(() =>
      systemTime({ now: () => new Date(Number.NaN) }, { offsetMinutesAt: () => 0 }),
    ).toThrow(/DateProvider/);
    expect(() =>
      systemTime({ now: () => new Date(instantMs) }, { offsetMinutesAt: () => Number.NaN }),
    ).toThrow(/TimeZoneProvider/);
  });
});
