import { describe, expect, it } from 'vitest';
import { encodeUtf8 } from '../src/byte/utf8.js';
import { decodeHex } from '../src/hex.js';
import { Crc16, compute } from '../src/g2/crc16.js';
import { requireValue } from './helpers.js';

describe('Crc16Test', () => {
  it('ccittFalseCheckValue', () => {
    expect(Crc16.compute(encodeUtf8('123456789'))).toBe(0x29b1);
  });

  it('g2KeepaliveVectorFromCapture', () => {
    const payload = requireValue(decodeHex('080c104f7200'), 'payload');
    expect(Crc16.compute(payload)).toBe(0xcc79);
  });

  it('emptyIsInitValue', () => {
    expect(Crc16.compute(new Uint8Array(0))).toBe(0xffff);
  });
});

describe('Crc16PortableExtensions', () => {
  it('computes a slice with offset and length', () => {
    const data = Uint8Array.from([0xff, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0xee]);
    expect(compute(data, 1, 9)).toBe(0x29b1);
  });

  it('computes multiple byte array parts in order', () => {
    const first = encodeUtf8('1234');
    const second = encodeUtf8('56789');
    expect(compute(first, second)).toBe(0x29b1);
    expect(Crc16.compute(first, new Uint8Array(0), second)).toBe(0x29b1);
  });

  it('returns the init value for an empty multi-part input', () => {
    expect(compute()).toBe(0xffff);
  });
});
