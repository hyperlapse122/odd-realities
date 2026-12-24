import type { DateProvider, TimeZoneProvider } from '@hyperlapse122/odd-realities-protocol';

export interface SessionClock {
  readonly date: DateProvider;
  readonly timeZone: TimeZoneProvider;
}

/**
 * Device-local wall clock and timezone offset providers.
 *
 * RingProtocol.timeSync expects whole hours from systemTime(), while G2 DevCfg
 * time sync uses quarter-hour offsets; both derive from the same provider so
 * tests can pin an unambiguous instant and offset.
 */
export function createDeviceClock(): SessionClock {
  return {
    date: {
      now: () => new Date(),
    },
    timeZone: {
      offsetMinutesAt: (epochMs: number) => -new Date(epochMs).getTimezoneOffset(),
    },
  };
}

export function createFixedClock(epochMs: number, offsetMinutes: number): SessionClock {
  return {
    date: {
      now: () => new Date(epochMs),
    },
    timeZone: {
      offsetMinutesAt: () => offsetMinutes,
    },
  };
}
