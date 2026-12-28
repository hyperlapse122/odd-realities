import { describe, expect, it } from 'vitest';
import {
  doubleToInt,
  formatFixedDecimal,
  formatJavaDouble,
  roundToInt,
} from '../src/num/jvm-number.js';

function doubleFromBits(bits: bigint): number {
  const buffer = new DataView(new ArrayBuffer(8));
  buffer.setBigUint64(0, bits);
  return buffer.getFloat64(0);
}

describe('JVM numeric semantics', () => {
  it('matches Java Double.toString for common real text', () => {
    const cases: Array<[number, string]> = [
      [1.0, '1.0'],
      [-0.0, '-0.0'],
      [0.0, '0.0'],
      [2.5, '2.5'],
      [0.0001, '1.0E-4'],
      [0.001, '0.001'],
      [0.000999, '9.99E-4'],
      [1e21, '1.0E21'],
      [1e-7, '1.0E-7'],
      [9_999_999.0, '9999999.0'],
      [10_000_000.0, '1.0E7'],
      [1234567.5, '1234567.5'],
      [123456789.125, '1.23456789125E8'],
      [1.2345678901234567e20, '1.2345678901234567E20'],
      [Number.NaN, 'NaN'],
      [Number.POSITIVE_INFINITY, 'Infinity'],
      [Number.NEGATIVE_INFINITY, '-Infinity'],
    ];
    for (const [value, expected] of cases) {
      expect(formatJavaDouble(value)).toBe(expected);
    }
  });

  it('matches Java Double.toString at exact IEEE-754 boundaries', () => {
    const cases: Array<[bigint, string]> = [
      [0x0000000000000001n, '4.9E-324'],
      [0x8000000000000001n, '-4.9E-324'],
      [0x0000000000000002n, '9.9E-324'],
      [0x0000000000000003n, '1.5E-323'],
      [0x000000000000000an, '4.9E-323'],
      [0x0000000000000100n, '1.265E-321'],
      [0x0000000000010000n, '3.2379E-319'],
      [0x0007ffffffffffffn, '1.1125369292536E-308'],
      [0x0008000000000000n, '1.1125369292536007E-308'],
      [0x000fffffffffffffn, '2.225073858507201E-308'],
      [0x0010000000000000n, '2.2250738585072014E-308'],
      [0x0010000000000001n, '2.225073858507202E-308'],
      [0x3eb0c6f7a0b5ed8cn, '9.999999999999997E-7'],
      [0x3eb0c6f7a0b5ed8dn, '1.0E-6'],
      [0x3fefffffffffffffn, '0.9999999999999999'],
      [0x3ff0000000000001n, '1.0000000000000002'],
      [0x3f50624dd2f1a9fbn, '9.999999999999998E-4'],
      [0x3f50624dd2f1a9fcn, '0.001'],
      [0x3f50624dd2f1a9fdn, '0.0010000000000000002'],
      [0x416312cfffffffffn, '9999999.999999998'],
      [0x416312d000000000n, '1.0E7'],
      [0x416312d000000001n, '1.0000000000000002E7'],
      [0x433fffffffffffffn, '9.007199254740991E15'],
      [0x4340000000000000n, '9.007199254740992E15'],
      [0x444b1ae4d6e2ef50n, '1.0E21'],
      [0x4480f0cf064dd592n, '1.0E22'],
      [0x44b52d02c7e14af5n, '9.999999999999997E22'],
      [0x44b52d02c7e14af6n, '1.0E23'],
      [0x44b52d02c7e14af7n, '1.0000000000000001E23'],
      [0x7fefffffffffffffn, '1.7976931348623157E308'],
    ];
    for (const [bits, expected] of cases) {
      expect(formatJavaDouble(doubleFromBits(bits)), `bits ${bits.toString(16)}`).toBe(
        expected,
      );
    }
  });

  it('selects the closest short decimal for binary inputs', () => {
    expect(formatJavaDouble(0.1)).toBe('0.1');
    expect(formatJavaDouble(2.675)).toBe('2.675');
    expect(formatJavaDouble(36.15)).toBe('36.15');
    expect(formatJavaDouble(doubleFromBits(0x36a0000000000000n))).toBe(
      '1.401298464324817E-45',
    );
  });

  it('matches JVM fixed decimal formatting including negative ties', () => {
    const cases: Array<[number, number, string]> = [
      [36.15, 1, '36.2'],
      [2.675, 2, '2.68'],
      [-36.15, 1, '-36.2'],
      [-2.675, 2, '-2.68'],
      [1.005, 2, '1.01'],
      [2.5, 1, '2.5'],
      [-2.5, 1, '-2.5'],
      [1.25, 1, '1.3'],
      [-1.25, 1, '-1.3'],
      [0.05, 1, '0.1'],
      [-0.05, 1, '-0.1'],
      [9.999, 2, '10.00'],
      [-0.001, 2, '-0.00'],
      [-0.0, 2, '-0.00'],
      [36.96, 2, '36.96'],
      [97.4, 2, '97.40'],
    ];
    for (const [value, digits, expected] of cases) {
      expect(formatFixedDecimal(value, digits)).toBe(expected);
    }
    expect(() => formatFixedDecimal(Number.NaN, 2)).toThrow(/non-finite/);
    expect(() => formatFixedDecimal(Number.POSITIVE_INFINITY, 2)).toThrow(/non-finite/);
  });

  it('saturates integer conversion and rounding at the int32 range', () => {
    expect(doubleToInt(Number.NaN)).toBe(0);
    expect(doubleToInt(1.9)).toBe(1);
    expect(doubleToInt(-1.9)).toBe(-1);
    expect(doubleToInt(4e9)).toBe(2_147_483_647);
    expect(doubleToInt(-4e9)).toBe(-2_147_483_648);
    expect(roundToInt(Number.NaN)).toBe(0);
    expect(roundToInt(0.5)).toBe(1);
    expect(roundToInt(-0.5)).toBe(0);
    expect(roundToInt(-1.5)).toBe(-1);
    expect(roundToInt(1.5)).toBe(2);
    expect(roundToInt(4e9)).toBe(2_147_483_647);
    expect(roundToInt(-4e9)).toBe(-2_147_483_648);
  });
});
