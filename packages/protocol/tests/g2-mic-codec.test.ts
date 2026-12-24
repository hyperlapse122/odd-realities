import { describe, expect, it } from 'vitest';
import { G2MicCodec } from '../src/g2/g2-mic-codec.js';
import { requireValue } from './helpers.js';

describe('G2MicCodecTest', () => {
  it('official204And205BytePacketsSliceFirst200AsLc3Stream', () => {
    const data204 = Uint8Array.from({ length: 204 }, (_, index) => index & 0xff);
    const packet204 = requireValue(G2MicCodec.parse(data204), '204-byte packet');
    expect(packet204.stream.length).toBe(200);
    expect(packet204.stream).toEqual(data204.slice(0, 200));
    expect(packet204.trailing.length).toBe(4);
    expect(packet204.trailing).toEqual(Uint8Array.of(200, 201, 202, 203));
    expect(G2MicCodec.isOfficialLength(204)).toBe(true);

    const data205 = Uint8Array.from({ length: 205 }, (_, index) => index & 0xff);
    const packet205 = requireValue(G2MicCodec.parse(data205), '205-byte packet');
    expect(packet205.stream.length).toBe(200);
    expect(packet205.trailing.length).toBe(5);
    expect(G2MicCodec.isOfficialLength(205)).toBe(true);
  });

  it('shortPacketsAreIgnoredAndFrameMathMatchesLc3', () => {
    expect(G2MicCodec.parse(new Uint8Array(199))).toBeNull();
    expect(G2MicCodec.parse(new Uint8Array(200))).not.toBeNull();
    expect(G2MicCodec.isOfficialLength(200)).toBe(false);
    expect(G2MicCodec.FRAMES_PER_PACKET * G2MicCodec.LC3_FRAME_BYTES).toBe(200);
    expect(G2MicCodec.PCM_BYTES_PER_FRAME).toBe(320);
    expect(G2MicCodec.PCM_BYTES_PER_PACKET).toBe(5 * 320);
  });
});

describe('G2MicCodecPortableExtensions', () => {
  it('exact200BytePacketHasEmptyTrailingAndKeepsRawReference', () => {
    const data = Uint8Array.from({ length: 200 }, (_, index) => index & 0xff);
    const packet = requireValue(G2MicCodec.parse(data), '200-byte packet');
    expect(packet.stream).toEqual(data);
    expect(packet.trailing).toEqual(new Uint8Array(0));
    expect(packet.raw).toBe(data);
    expect(G2MicCodec.parse(new Uint8Array(0))).toBeNull();
    expect(G2MicCodec.isOfficialLength(203)).toBe(false);
    expect(G2MicCodec.isOfficialLength(206)).toBe(false);
  });
});
