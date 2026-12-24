import { describe, expect, it } from 'vitest';
import { MiniJson, MiniJsonReal } from '../src/debug/mini-json.js';

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected object');
  }
  return value as Record<string, unknown>;
}

describe('MiniJsonTest', () => {
  it('parsesBridgeRequestWithNestedValues', () => {
    const text =
      '{"id":7,"cmd":"connect","address":"AA:BB:CC:DD:EE:FF","enable":true,"nested":{"n":-3,"list":[1,2.5,null,"x"]}}';
    const object = asRecord(MiniJson.parse(text));
    expect(object['id']).toBe(7);
    expect(object['cmd']).toBe('connect');
    expect(object['enable']).toBe(true);
    const nested = asRecord(object['nested']);
    expect(nested['n']).toBe(-3);
    expect(nested['list']).toEqual([1, 2.5, null, 'x']);
  });

  it('stringifyEscapesAndRoundTrips', () => {
    const original = {
      id: 1,
      ok: true,
      result: {
        text: 'line1\n"quoted"\\tab\tcafé',
        list: [1, 2, null, false],
        empty: [],
      },
    };
    const encoded = MiniJson.stringify(original);
    const decoded = asRecord(MiniJson.parse(encoded));
    expect(decoded['id']).toBe(1);
    expect(decoded['ok']).toBe(true);
    const result = asRecord(decoded['result']);
    expect(result['text']).toBe('line1\n"quoted"\\tab\tcafé');
    expect(result['list']).toEqual([1, 2, null, false]);
    expect(MiniJson.stringify({ x: Number.NaN })).toContain('null');
  });

  it('preserves int64 values beyond the safe number range', () => {
    expect(MiniJson.parse('9223372036854775807')).toBe(9_223_372_036_854_775_807n);
    expect(MiniJson.parse('-9223372036854775808')).toBe(-9_223_372_036_854_775_808n);
    expect(MiniJson.parse('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('preserves Kotlin real text through exact parse and stringify roundtrips', () => {
    const cases = [
      ['1.0', '1.0'],
      ['-0.0', '-0.0'],
      ['1e+21', '1.0E21'],
      ['0.0001', '1.0E-4'],
      ['2.5', '2.5'],
      ['2.675', '2.675'],
      ['1234567.5', '1234567.5'],
      ['1e-7', '1.0E-7'],
    ] as const;
    for (const [input, expected] of cases) {
      const parsed = MiniJson.parse(input);
      expect(MiniJson.stringify(parsed)).toBe(expected);
    }
    expect(MiniJson.parse('2.5')).toBe(2.5);
    expect(MiniJson.parse('0.0001')).toBe(0.0001);
    expect(MiniJson.parse('1.0') instanceof MiniJsonReal).toBe(true);
    expect(MiniJson.stringify(new MiniJsonReal(1))).toBe('1.0');
    expect(MiniJson.stringify({ half: 2.5, whole: 1 })).toBe('{"half":2.5,"whole":1}');
    expect(MiniJson.stringify({ x: Infinity, y: -Infinity, z: NaN })).toBe(
      '{"x":null,"y":null,"z":null}',
    );
    expect(MiniJson.stringify(new MiniJsonReal(Number.NaN))).toBe('null');
  });

  it('keeps __proto__ as an ordinary own key without prototype mutation', () => {
    const text = '{"__proto__":{"polluted":true},"safe":1}';
    const parsed = asRecord(MiniJson.parse(text));
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(true);
    expect(asRecord(parsed['__proto__'])['polluted']).toBe(true);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(MiniJson.stringify(parsed)).toBe(text);
    const nested = asRecord(MiniJson.parse('{"__proto__":null}'));
    expect(Object.getPrototypeOf(nested)).toBe(Object.prototype);
    expect(Object.hasOwn(nested, '__proto__')).toBe(true);
    expect(nested['__proto__']).toBeNull();
  });

  it('rejectsMalformedInput', () => {
    expect(() => MiniJson.parse('{bad}')).toThrow(/expected/);
    expect(() => MiniJson.parse('{"a":\u0661}')).toThrow(/unexpected/);
    expect(() => MiniJson.parse('{"a":\u0661.\u0660}')).toThrow(/unexpected/);
    expect(MiniJson.parse('null')).toBeNull();
    expect(MiniJson.parse('{"a":1}')).toEqual({ a: 1 });
  });
});
