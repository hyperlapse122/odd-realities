import { describe, expect, it } from 'vitest';
import { computeCrc32, computeEvenCrc32c } from '../src/byte/crc32.js';

const ascii = (value: string) => Uint8Array.from(value, (character) => character.charCodeAt(0));

describe('32-bit checksums', () => {
  it('matches IEEE CRC-32', () => {
    expect(computeCrc32(ascii('123456789'))).toBe(0xcbf43926);
  });

  it('matches the vendor CRC-32C vectors', () => {
    expect(computeEvenCrc32c(new Uint8Array())).toBe(0);
    expect(computeEvenCrc32c(Uint8Array.of(0))).toBe(0);
    expect(computeEvenCrc32c(ascii('123456789'))).toBe(0xc052a8c8);
  });

  it('respects input slices and rejects invalid ranges', () => {
    const input = Uint8Array.of(0, ...ascii('123456789'), 0);
    expect(computeCrc32(input, 1, 9)).toBe(0xcbf43926);
    expect(() => computeCrc32(input, -1)).toThrow(RangeError);
    expect(() => computeEvenCrc32c(input, 0, input.length + 1)).toThrow(RangeError);
  });
});
