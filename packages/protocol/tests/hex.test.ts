import { describe, expect, it } from 'vitest';
import { decodeHex, encodeHex } from '../src/hex.js';

describe('Hex', () => {
  it('matches legacy uppercase encoding and spaced output', () => {
    const bytes = Uint8Array.from([0, 1, 15, 16, 127, 128, 255]);
    expect(encodeHex(bytes)).toBe('00010F107F80FF');
    expect(encodeHex(bytes, ' ')).toBe('00 01 0F 10 7F 80 FF');
  });

  it('accepts legacy separators and mixed case', () => {
    expect(decodeHex('08 0c:10,4f-72_00')).toEqual(Uint8Array.from([8, 12, 16, 79, 114, 0]));
  });

  it.each(['0', 'gg', '00 11 2'])('rejects malformed input %s', (input) => {
    expect(decodeHex(input)).toBeNull();
  });
});
