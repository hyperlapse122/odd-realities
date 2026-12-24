import { describe, expect, it } from 'vitest';
import { decodeUtf8, encodeUtf8 } from '../src/byte/utf8.js';

describe('Utf8PortableCoverage', () => {
  it('encodes and decodes multi-byte code points', () => {
    const text = 'Aé\uC548\uB155😀';
    const bytes = encodeUtf8(text);
    expect(Array.from(bytes)).toEqual([
      0x41, 0xc3, 0xa9, 0xec, 0x95, 0x88, 0xeb, 0x85, 0x95, 0xf0, 0x9f, 0x98, 0x80,
    ]);
    expect(decodeUtf8(bytes)).toBe(text);
  });

  it('matches Java malformed and lone-surrogate behavior', () => {
    expect(Array.from(encodeUtf8('a\ud83db'))).toEqual([0x61, 0x3f, 0x62]);
    expect(Array.from(encodeUtf8('\ude00'))).toEqual([0x3f]);
    expect(decodeUtf8(Uint8Array.from([0xc0, 0xaf]))).toBe('\uFFFD\uFFFD');
    expect(decodeUtf8(Uint8Array.from([0xe2, 0x82]))).toBe('\uFFFD');
    expect(decodeUtf8(Uint8Array.from([0xf0, 0x90, 0x80]))).toBe('\uFFFD');
    expect(decodeUtf8(Uint8Array.from([0xed, 0xa0, 0x80]))).toBe('\uFFFD');
    expect(decodeUtf8(Uint8Array.from([0xf0, 0x90, 0x80, 0x41]))).toBe('\uFFFDA');
    expect(decodeUtf8(Uint8Array.from([0xe2, 0x28, 0xa1]))).toBe('\uFFFD(\uFFFD');
  });
});
