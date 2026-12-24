const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

interface DecimalParts {
  negative: boolean;
  digits: string;
  exponent: number;
}

interface BinaryParts {
  mantissa: bigint;
  exponent: number;
}

interface Rational {
  numerator: bigint;
  denominator: bigint;
}

interface RoundingInterval {
  value: Rational;
  lower: Rational;
  upper: Rational;
  inclusive: boolean;
}

const FRACTION_MASK = (1n << 52n) - 1n;
const HIDDEN_BIT = 1n << 52n;

function binaryParts(bits: bigint): BinaryParts {
  const fraction = bits & FRACTION_MASK;
  const biasedExponent = Number((bits >> 52n) & 0x7ffn);
  return biasedExponent === 0
    ? { mantissa: fraction, exponent: -1074 }
    : { mantissa: fraction | HIDDEN_BIT, exponent: biasedExponent - 1075 };
}

function binaryRational(parts: BinaryParts): Rational {
  return parts.exponent >= 0
    ? { numerator: parts.mantissa << BigInt(parts.exponent), denominator: 1n }
    : { numerator: parts.mantissa, denominator: 1n << BigInt(-parts.exponent) };
}

function midpoint(left: Rational, right: Rational): Rational {
  const denominator =
    left.denominator > right.denominator ? left.denominator : right.denominator;
  return {
    numerator:
      left.numerator * (denominator / left.denominator) +
      right.numerator * (denominator / right.denominator),
    denominator: denominator * 2n,
  };
}

function roundingInterval(bits: bigint): RoundingInterval {
  const parts = binaryParts(bits);
  const value = binaryRational(parts);
  const previous = binaryRational(binaryParts(bits - 1n));
  const next = binaryRational(
    bits === 0x7fefffffffffffffn
      ? { mantissa: parts.mantissa + 1n, exponent: parts.exponent }
      : binaryParts(bits + 1n),
  );
  return {
    value,
    lower: midpoint(previous, value),
    upper: midpoint(value, next),
    inclusive: (parts.mantissa & 1n) === 0n,
  };
}

function powerOfTen(exponent: number): bigint {
  return 10n ** BigInt(exponent);
}

function compare(left: bigint, right: bigint): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareToPowerOfTen(value: Rational, exponent: number): number {
  return exponent >= 0
    ? compare(value.numerator, value.denominator * powerOfTen(exponent))
    : compare(value.numerator * powerOfTen(-exponent), value.denominator);
}

function compareDecimalToRational(
  significand: bigint,
  scale: number,
  value: Rational,
): number {
  return scale >= 0
    ? compare(
        significand * powerOfTen(scale) * value.denominator,
        value.numerator,
      )
    : compare(
        significand * value.denominator,
        value.numerator * powerOfTen(-scale),
      );
}

function acceptedDecimal(
  significand: bigint,
  scale: number,
  interval: RoundingInterval,
): boolean {
  const lower = compareDecimalToRational(significand, scale, interval.lower);
  const upper = compareDecimalToRational(significand, scale, interval.upper);
  return (
    (lower > 0 || (interval.inclusive && lower === 0)) &&
    (upper < 0 || (interval.inclusive && upper === 0))
  );
}

function nearestAcceptedDecimal(
  interval: RoundingInterval,
  scale: number,
): bigint | null {
  const numerator =
    scale >= 0
      ? interval.value.numerator
      : interval.value.numerator * powerOfTen(-scale);
  const denominator =
    scale >= 0
      ? interval.value.denominator * powerOfTen(scale)
      : interval.value.denominator;
  const floor = numerator / denominator;
  const remainder = numerator % denominator;
  const ceil = floor + 1n;
  const floorAccepted = acceptedDecimal(floor, scale, interval);
  const ceilAccepted = acceptedDecimal(ceil, scale, interval);
  if (floorAccepted && !ceilAccepted) return floor;
  if (ceilAccepted && !floorAccepted) return ceil;
  if (!floorAccepted) return null;
  const doubledRemainder = remainder * 2n;
  if (doubledRemainder < denominator) return floor;
  if (doubledRemainder > denominator) return ceil;
  return (floor & 1n) === 0n ? floor : ceil;
}

function exactDecimalParts(absolute: number): Pick<DecimalParts, 'digits' | 'exponent'> {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, absolute);
  const bits = view.getBigUint64(0);
  const interval = roundingInterval(bits);
  let supportExponent = Math.floor(Math.log10(absolute)) + 1;
  while (compareToPowerOfTen(interval.value, supportExponent - 1) < 0) {
    supportExponent -= 1;
  }
  while (compareToPowerOfTen(interval.value, supportExponent) >= 0) {
    supportExponent += 1;
  }
  for (let digitCount = 2; digitCount <= 17; digitCount += 1) {
    const scale = supportExponent - digitCount;
    const significand = nearestAcceptedDecimal(interval, scale);
    if (significand === null) continue;
    let digits = significand.toString();
    const exponent = scale + digits.length - 1;
    while (digits.length > 1 && digits.endsWith('0')) {
      digits = digits.slice(0, -1);
    }
    return { digits, exponent };
  }
  throw new RangeError('no round-trip decimal representation found');
}

function decimalParts(value: number): DecimalParts {
  const negative = value < 0 || Object.is(value, -0);
  const absolute = Math.abs(value);
  if (absolute === 0) return { negative, digits: '0', exponent: 0 };
  return { negative, ...exactDecimalParts(absolute) };
}

export function doubleToInt(value: number): number {
  if (Number.isNaN(value)) return 0;
  if (value >= INT32_MAX) return INT32_MAX;
  if (value <= INT32_MIN) return INT32_MIN;
  const truncated = Math.trunc(value);
  return truncated === 0 ? 0 : truncated;
}

export function roundToInt(value: number): number {
  return doubleToInt(Math.round(value));
}

export function formatJavaDouble(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Number.POSITIVE_INFINITY) return 'Infinity';
  if (value === Number.NEGATIVE_INFINITY) return '-Infinity';
  const { negative, digits, exponent } = decimalParts(value);
  if (digits === '0') return negative ? '-0.0' : '0.0';
  const sign = negative ? '-' : '';
  if (exponent >= -3 && exponent < 7) {
    if (exponent >= 0) {
      const integerDigits = exponent + 1;
      if (digits.length > integerDigits) {
        return `${sign}${digits.slice(0, integerDigits)}.${digits.slice(integerDigits)}`;
      }
      return `${sign}${digits}${'0'.repeat(integerDigits - digits.length)}.0`;
    }
    return `${sign}0.${'0'.repeat(-exponent - 1)}${digits}`;
  }
  const first = digits.charAt(0);
  const rest = digits.length > 1 ? digits.slice(1) : '0';
  return `${sign}${first}.${rest}E${exponent}`;
}

export const formatDouble = formatJavaDouble;

export function formatFixedDecimal(value: number, fractionDigits: number): string {
  if (!Number.isFinite(value)) {
    throw new RangeError(`cannot format non-finite number ${String(value)}`);
  }
  if (!Number.isInteger(fractionDigits) || fractionDigits < 0) {
    throw new RangeError(`fractionDigits must be a non-negative integer: ${fractionDigits}`);
  }
  const { negative, digits, exponent } = decimalParts(value);
  let scaled = 0n;
  if (digits !== '0') {
    const shift = exponent + fractionDigits - (digits.length - 1);
    const numerator = BigInt(digits);
    if (shift >= 0) {
      scaled = numerator * 10n ** BigInt(shift);
    } else {
      const denominator = 10n ** BigInt(-shift);
      const quotient = numerator / denominator;
      const remainder = numerator % denominator;
      scaled = remainder * 2n >= denominator ? quotient + 1n : quotient;
    }
  }
  const text = scaled.toString();
  let formatted: string;
  if (fractionDigits === 0) {
    formatted = text;
  } else if (text.length <= fractionDigits) {
    formatted = `0.${text.padStart(fractionDigits, '0')}`;
  } else {
    const split = text.length - fractionDigits;
    formatted = `${text.slice(0, split)}.${text.slice(split)}`;
  }
  return `${negative ? '-' : ''}${formatted}`;
}
