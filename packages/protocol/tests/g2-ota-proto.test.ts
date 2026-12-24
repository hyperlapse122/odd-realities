import { describe, expect, it } from 'vitest';
import { encodeUtf8 } from '../src/byte/utf8.js';
import { Crc16 } from '../src/g2/crc16.js';
import { G2OtaProto } from '../src/g2/g2-ota-proto.js';
import { decodeHex, encodeHex } from '../src/hex.js';
import { requireAt, requireValue } from './helpers.js';

function hex(text: string): Uint8Array {
  return requireValue(decodeHex(text), `hex ${text}`);
}

describe('G2OtaProtoTest', () => {
  it('crcAndGoldenEnvelopesMatchWebflasherVectors', () => {
    expect(Crc16.compute(encodeUtf8('123456789'))).toBe(0x29b1);
    expect(Crc16.compute(Uint8Array.of(0))).toBe(0xe1f0);
    expect(Crc16.compute(Uint8Array.of(0x02, 0x07))).toBe(0x0b8a);

    const begin = G2OtaProto.begin(1);
    expect(begin.length).toBe(1);
    expect(encodeHex(requireAt(begin, 0, 'begin frame')).toLowerCase()).toBe(
      'aa2101030101c00000f0e1',
    );

    const heartbeat = G2OtaProto.heartbeat(2);
    expect(encodeHex(requireAt(heartbeat, 0, 'heartbeat frame')).toLowerCase()).toBe(
      'aa21020801018000080e10266a00da07',
    );

    const marker = G2OtaProto.control(
      G2OtaProto.Op.BLOCK,
      new Uint8Array(0),
      2,
    );
    expect(encodeHex(requireAt(marker, 0, 'marker frame')).toLowerCase()).toBe(
      'aa2102030101c00002b2c1',
    );
  });

  it('splitsRigid232ByteFragmentsAndSharesSeq', () => {
    const frames = G2OtaProto.envelope(
      G2OtaProto.SID_BLOCK,
      Uint8Array.from({ length: 233 }, (_, index) => index & 0xff),
      0xfe,
    );
    expect(frames.length).toBe(2);
    const first = requireAt(frames, 0, 'first fragment');
    const second = requireAt(frames, 1, 'second fragment');
    expect(first[2]).toBe(0xfe);
    expect(first[3]).toBe(232);
    expect(first[4]).toBe(2);
    expect(first[5]).toBe(1);
    expect(first[6]).toBe(0xc1);
    expect(second[2]).toBe(0xfe);
    expect(second[3]).toBe(3);
    expect(second[5]).toBe(2);

    const block = G2OtaProto.block(new Uint8Array(4096), 2);
    expect(block.length).toBe(19);
    expect(block.slice(1).every((frame) => frame[2] === 2)).toBe(true);
  });

  it('parsesAckFixtureAndRejectsShortFrames', () => {
    const ack = requireValue(
      G2OtaProto.parseAck(hex('aa1244040101c00002070000')),
      'ack',
    );
    expect(ack.sequence).toBe(0x44);
    expect(ack.sid).toBe(0xc0);
    expect(ack.opcode).toBe(2);
    expect(ack.status).toBe(7);
    expect(G2OtaProto.parseAck(Uint8Array.of(1, 2, 3))).toBeNull();
    const begin = requireAt(
      G2OtaProto.control(G2OtaProto.Op.BEGIN, new Uint8Array(0), 0),
      0,
      'begin frame',
    );
    expect(begin.slice(8, 9)).toEqual(Uint8Array.of(0));
  });
});

describe('G2OtaProtoPortableExtensions', () => {
  it('labelsStatusCodesAndValidatesFileCheckHeader', () => {
    expect(G2OtaProto.Status.label(0)).toBe('SUCCESS');
    expect(G2OtaProto.Status.label(7)).toBe('CHECK_FAIL');
    expect(G2OtaProto.Status.label(10)).toBe('FAIL');
    expect(G2OtaProto.Status.label(99)).toBe('UNKNOWN(99)');
    expect(Array.from(G2OtaProto.END_OK).sort((left, right) => left - right)).toEqual([
      0, 8, 9,
    ]);
    expect(() => G2OtaProto.fileCheck(new Uint8Array(127), 1)).toThrow(/128/);
  });

  it('rejectsFramesWithoutAckMagic', () => {
    expect(G2OtaProto.parseAck(new Uint8Array(10))).toBeNull();
    const begin = requireAt(G2OtaProto.begin(1), 0, 'begin frame');
    expect(G2OtaProto.parseAck(begin)).toBeNull();
  });
});
