const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

function parts(epochMs: number, offsetMinutes: number): ZonedParts {
  const shiftedMs = epochMs + offsetMinutes * 60_000;
  const wholeSeconds = Math.floor(shiftedMs / 1000);
  const dayIndex = Math.floor(wholeSeconds / 86400);
  const secondsInDay = wholeSeconds - dayIndex * 86400;
  const z = dayIndex + 719468;
  const era = Math.floor(z / 146097);
  const dayOfEra = z - era * 146097;
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365,
  );
  let year = yearOfEra + era * 400;
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthPrime = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthPrime + 2) / 5) + 1;
  const month = monthPrime + (monthPrime < 10 ? 3 : -9);
  if (month <= 2) year += 1;
  return {
    year,
    month,
    day,
    hour: Math.floor(secondsInDay / 3600),
    minute: Math.floor((secondsInDay % 3600) / 60),
    weekday: (((dayIndex + 4) % 7) + 7) % 7,
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatDay(epochMs: number, offsetMinutes = 0): string {
  const value = parts(epochMs, offsetMinutes);
  return `${String(value.year).padStart(4, '0')}-${pad2(value.month)}-${pad2(value.day)}`;
}

export function formatMonthDayTime(epochMs: number, offsetMinutes = 0): string {
  const value = parts(epochMs, offsetMinutes);
  return `${pad2(value.month)}-${pad2(value.day)} ${pad2(value.hour)}:${pad2(value.minute)}`;
}

export function formatHourMinute(epochMs: number, offsetMinutes = 0): string {
  const value = parts(epochMs, offsetMinutes);
  return `${pad2(value.hour)}:${pad2(value.minute)}`;
}

export function formatMonthDayWeekday(epochMs: number, offsetMinutes = 0): string {
  const value = parts(epochMs, offsetMinutes);
  return `${MONTH_NAMES[value.month - 1]!} ${value.day}, ${WEEKDAY_NAMES[value.weekday]!}`;
}
