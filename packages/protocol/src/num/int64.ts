export type Int64 = number | bigint;

export const INT64_MIN = -9_223_372_036_854_775_808n;
export const INT64_MAX = 9_223_372_036_854_775_807n;
const MIN_SAFE_INT64 = -9_007_199_254_740_991n;
const MAX_SAFE_INT64 = 9_007_199_254_740_991n;
const INTEGER_PATTERN = /^[+-]?\d+$/;

export function parseInt64(text: string): Int64 | null {
  if (!INTEGER_PATTERN.test(text)) return null;
  const normalized = text.startsWith('+') ? text.slice(1) : text;
  const value = BigInt(normalized);
  if (value < INT64_MIN || value > INT64_MAX) return null;
  return value >= MIN_SAFE_INT64 && value <= MAX_SAFE_INT64
    ? Number(value)
    : value;
}

export function int64ToBigInt(value: Int64): bigint | null {
  if (typeof value === 'bigint') {
    return value >= INT64_MIN && value <= INT64_MAX ? value : null;
  }
  if (!Number.isSafeInteger(value)) return null;
  return BigInt(value);
}

export function int64ToSafeNumber(value: Int64): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? value : null;
  }
  if (value < MIN_SAFE_INT64 || value > MAX_SAFE_INT64) return null;
  return Number(value);
}

export function formatInt64(value: Int64): string {
  if (typeof value === 'bigint') {
    if (value < INT64_MIN || value > INT64_MAX) {
      throw new RangeError(`int64 value out of range: ${value}`);
    }
    return value.toString();
  }
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`int64 number must be a safe integer: ${value}`);
  }
  return value.toString();
}
