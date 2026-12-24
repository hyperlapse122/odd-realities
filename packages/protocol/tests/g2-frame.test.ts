import { describe, expect, it } from 'vitest';
import { decodeHex } from '../src/hex.js';
import { G2FrameCodec, G2Message, G2Reassembler } from '../src/g2/frame.js';
import { G2SettingProto, G2Sid } from '../src/g2/g2-proto.js';
import { requireAt, requireValue } from './helpers.js';
import { encodeUtf8, decodeUtf8 } from '../src/byte/utf8.js';

describe('G2FrameTest', () => {
  it.each([23, 24, 29, 30, 247, 517])('preserves Unicode through frames within MTU %i', (mtu) => {
    const text = '\uc54c\ub9bc 👨‍👩‍👧‍👦 🇰🇷 e\u0301 '.repeat(4);
    const payload = encodeUtf8(text);
    const frames = G2FrameCodec.encode(G2Sid.UI_EVENHUB, payload, 19, true, 1, 2, mtu);
    const reassembler = new G2Reassembler();
    let message: G2Message | null = null;
    for (const frame of frames) {
      expect(frame.length).toBeLessThanOrEqual(mtu - 3);
      message = reassembler.feed(frame) ?? message;
    }
    const complete = requireValue(message, 'reassembled Unicode message');
    expect(complete.crcOk).toBe(true);
    expect(decodeUtf8(complete.payload)).toBe(text);
  });

  it('rejects payloads requiring more than 255 frames', () => {
    const frames = G2FrameCodec.encode(G2Sid.UI_EVENHUB, new Uint8Array(2038), 1, true, 1, 2, 23);
    expect(frames).toHaveLength(255);
    const reassembler = new G2Reassembler();
    let message: G2Message | null = null;
    for (const frame of frames) message = reassembler.feed(frame) ?? message;
    expect(requireValue(message, 'maximum length message').crcOk).toBe(true);
    expect(() => G2FrameCodec.encode(G2Sid.UI_EVENHUB, new Uint8Array(2100), 1, true, 1, 2, 23)).toThrow(RangeError);
  });

  it('rejects a multi-frame payload in encodeSingle', () => {
    expect(() => G2FrameCodec.encodeSingle(G2Sid.UI_EVENHUB, new Uint8Array(231), 1)).toThrow();
  });
  it('singlePacketRoundTrip', () => {
    const payload = requireValue(decodeHex('080c104f7200'), 'payload');
    const frames = G2FrameCodec.encode(G2Sid.UI_EVENHUB, payload, 7, true);
    expect(frames.length).toBe(1);
    const frame = requireAt(frames, 0, 'frame');
    expect(frame[0]).toBe(0xaa);
    expect(frame[1]).toBe(0x21);
    expect(frame[2]).toBe(7);
    expect(frame[3]).toBe(payload.length + 2);
    expect(frame[4]).toBe(1);
    expect(frame[5]).toBe(1);
    expect(frame[6]).toBe(G2Sid.UI_EVENHUB);
    expect(frame[7]).toBe(0x20);
    expect(frame[frame.length - 2]).toBe(0x79);
    expect(frame[frame.length - 1]).toBe(0xcc);
    const decoded = G2FrameCodec.decode(frame);
    expect(decoded).not.toBeNull();
    const packet = requireValue(decoded, 'packet');
    expect(packet.payload).toEqual(payload);
    expect(packet.crc).toBe(0xcc79);
    expect(packet.sourceId).toBe(1);
    expect(packet.destinationId).toBe(2);
  });

  it('heartbeatFlagIsSyncBothFalse', () => {
    const payload = requireValue(decodeHex('080e104f6a00'), 'payload');
    const frames = G2FrameCodec.encode(G2Sid.UX_DEVICE_SETTINGS, payload, 9, false);
    expect(frames).toHaveLength(1);
    const frame = requireAt(frames, 0, 'frame');
    expect(frame[7]).toBe(0x00);
    const decoded = requireValue(G2FrameCodec.decode(frame), 'packet');
    expect(decoded.syncBoth).toBe(false);
  });

  it('multiPacketChunkingAndReassembler', () => {
    const payload = Uint8Array.from({ length: 500 }, (_, index) => (index * 31 + 7) & 0xff);
    const frames = G2FrameCodec.encode(G2Sid.UI_EVENHUB, payload, 42, true, 1, 2, 247);
    expect(frames.length).toBeGreaterThan(1);
    const total = requireAt(frames, 0, 'first frame')[4];
    expect(total).toBe(frames.length);
    for (const [index, frame] of frames.entries()) {
      expect(frame.length).toBeLessThanOrEqual(247);
      expect(frame[2]).toBe(42);
      expect(frame[5]).toBe(index + 1);
      const chunkLen = requireAt(frame, 3, 'packetLen');
      const isLast = index === frames.length - 1;
      if (isLast) {
        expect(chunkLen - 2).toBeGreaterThanOrEqual(1);
        expect(chunkLen - 2).toBeLessThanOrEqual(230);
        expect(frame.length).toBe(8 + chunkLen);
      } else {
        expect(chunkLen).toBeLessThanOrEqual(232);
        expect(frame.length).toBe(8 + chunkLen);
      }
    }
    const reassembler = new G2Reassembler();
    let message: G2Message | null = null;
    for (const frame of frames) {
      const output = reassembler.feed(frame);
      if (output !== null) message = output;
    }
    const complete = requireValue(message, 'reassembled message');
    expect(complete.payload).toEqual(payload);
    expect(complete.crcOk).toBe(true);
  });

  it('reassemblerDetectsBadCrc', () => {
    const payload = Uint8Array.from({ length: 400 }, (_, index) => index & 0xff);
    const frames = G2FrameCodec.encode(G2Sid.UI_EVENHUB, payload, 3, true, 1, 2, 247);
    const lastIndex = frames.length - 1;
    const last = requireAt(frames, lastIndex, 'last frame');
    const corrupted = last.slice();
    const tail = requireAt(corrupted, corrupted.length - 1, 'last crc byte');
    corrupted[corrupted.length - 1] = tail ^ 0xff;
    frames[lastIndex] = corrupted;
    const reassembler = new G2Reassembler();
    let message: G2Message | null = null;
    for (const frame of frames) {
      const output = reassembler.feed(frame);
      if (output !== null) message = output;
    }
    const complete = requireValue(message, 'message');
    expect(complete.crcOk).toBe(false);
  });

  it('officialThresholdRuleSplits231BytesIntoTwoPackets', () => {
    const payload = new Uint8Array(231).fill(1);
    const frames = G2FrameCodec.encode(G2Sid.UI_EVENHUB, payload, 1, true, 1, 2, 247);
    expect(frames.length).toBe(2);
    expect(requireAt(frames, 0, 'first frame')[3]).toBe(2);
    expect(requireAt(frames, 1, 'second frame')[3]).toBe(229 + 2);
  });

  it('invalidFramesRejected', () => {
    expect(G2FrameCodec.decode(new Uint8Array(0))).toBeNull();
    expect(
      G2FrameCodec.decode(requireValue(decodeHex('AA21010101010920'), 'truncated frame')),
    ).toBeNull();
    expect(
      G2FrameCodec.decode(requireValue(decodeHex('BB210101010109200000'), 'bad magic frame')),
    ).toBeNull();
  });
});

describe('G2FramePortableCoverage', () => {
  it('roundTripsAllFlagFieldsAndAcceptsTrailingBytes', () => {
    const payload = Uint8Array.from([1, 2, 3, 4, 5]);
    const frames = G2FrameCodec.encode(0xe0, payload, 0xfe, false, 3, 5, 247, true, 0x0a, 3);
    expect(frames).toHaveLength(1);
    const frame = requireAt(frames, 0, 'frame');
    expect(frame[0]).toBe(0xaa);
    expect(frame[1]).toBe(0x53);
    expect(frame[2]).toBe(0xfe);
    expect(frame[3]).toBe(payload.length + 2);
    expect(frame[4]).toBe(1);
    expect(frame[5]).toBe(1);
    expect(frame[6]).toBe(0xe0);
    expect(frame[7]).toBe(0xd5);

    const packet = requireValue(G2FrameCodec.decode(frame), 'packet');
    expect(packet.headId).toBe(0xaa);
    expect(packet.sourceId).toBe(3);
    expect(packet.destinationId).toBe(5);
    expect(packet.syncId).toBe(0xfe);
    expect(packet.packetLen).toBe(payload.length + 2);
    expect(packet.packetTotalNum).toBe(1);
    expect(packet.packetSerialNum).toBe(1);
    expect(packet.serviceId).toBe(0xe0);
    expect(packet.notify).toBe(true);
    expect(packet.resultCode).toBe(0x0a);
    expect(packet.syncBoth).toBe(false);
    expect(packet.version).toBe(3);
    expect(packet.payload).toEqual(payload);

    const trailing = new Uint8Array(frame.length + 3);
    trailing.set(frame);
    trailing.set([9, 8, 7], frame.length);
    const decoded = requireValue(G2FrameCodec.decode(trailing), 'packet with trailing bytes');
    expect(decoded.payload).toEqual(payload);
  });

  it('encodesEmptyPayloadAsNoFramesAndRejectsSingleFrame', () => {
    expect(G2FrameCodec.encode(0xe0, new Uint8Array(0), 1)).toEqual([]);
    expect(() => G2FrameCodec.encodeSingle(0xe0, new Uint8Array(0), 1)).toThrow();
    const payload = Uint8Array.from([8, 12, 16, 79, 114, 0]);
    const frame = G2FrameCodec.encodeSingle(0xe0, payload, 7, true, 247);
    expect(requireValue(G2FrameCodec.decode(frame), 'single packet').payload).toEqual(payload);
  });

  it('rejectsMalformedFrameLengthsAndSequences', () => {
    const payload = Uint8Array.from([1, 2]);
    const valid = requireAt(G2FrameCodec.encode(0xe0, payload, 1, true), 0, 'valid frame');

    const zeroTotal = valid.slice();
    zeroTotal[4] = 0;
    expect(G2FrameCodec.decode(zeroTotal)).toBeNull();

    const zeroSerial = valid.slice();
    zeroSerial[5] = 0;
    expect(G2FrameCodec.decode(zeroSerial)).toBeNull();

    const serialBeyondTotal = valid.slice();
    serialBeyondTotal[5] = 2;
    expect(G2FrameCodec.decode(serialBeyondTotal)).toBeNull();

    const shortLast = valid.slice();
    shortLast[3] = 1;
    expect(G2FrameCodec.decode(shortLast)).toBeNull();

    const truncatedPayload = valid.slice();
    truncatedPayload[3] = (requireAt(truncatedPayload, 3, 'packetLen') + 1) & 0xff;
    expect(G2FrameCodec.decode(truncatedPayload)).toBeNull();
  });

  it('reassemblerTracksDroppedFramesAcrossClearAndKeepsInterleavedKeys', () => {
    const reassembler = new G2Reassembler();
    expect(reassembler.feed(new Uint8Array(0))).toBeNull();
    expect(reassembler.droppedBadFrames).toBe(1);

    const payloadA = Uint8Array.from({ length: 500 }, (_, index) => (index * 7) & 0xff);
    const payloadB = Uint8Array.from({ length: 231 }, (_, index) => (index * 5 + 1) & 0xff);
    const framesA = G2FrameCodec.encode(0xe0, payloadA, 5, true, 1, 2, 247);
    const framesB = G2FrameCodec.encode(0x09, payloadB, 5, true, 1, 2, 247);

    const firstA = reassembler.feed(requireAt(framesA, 0, 'A0'));
    const firstB = reassembler.feed(requireAt(framesB, 0, 'B0'));
    const secondA = reassembler.feed(requireAt(framesA, 1, 'A1'));
    const secondB = reassembler.feed(requireAt(framesB, 1, 'B1'));
    const thirdA = reassembler.feed(requireAt(framesA, 2, 'A2'));
    expect(firstA).toBeNull();
    expect(firstB).toBeNull();
    expect(secondA).toBeNull();

    const messageB = requireValue(secondB, 'message B');
    expect(messageB.serviceId).toBe(0x09);
    expect(messageB.syncId).toBe(5);
    expect(messageB.payload).toEqual(payloadB);
    expect(messageB.crcOk).toBe(true);
    expect(messageB.packetCount).toBe(2);

    const messageA = requireValue(thirdA, 'message A');
    expect(messageA.serviceId).toBe(0xe0);
    expect(messageA.syncId).toBe(5);
    expect(messageA.payload).toEqual(payloadA);
    expect(messageA.crcOk).toBe(true);
    expect(messageA.packetCount).toBe(3);

    expect(reassembler.droppedBadFrames).toBe(1);
    reassembler.clear();
    expect(reassembler.droppedBadFrames).toBe(1);
  });

  it('reassemblerReplacesPartialWhenPacketTotalChanges', () => {
    const payloadLarge = Uint8Array.from({ length: 500 }, (_, index) => (index * 3) & 0xff);
    const payloadSmall = Uint8Array.from({ length: 231 }, (_, index) => (index * 11) & 0xff);
    const large = G2FrameCodec.encode(0xe0, payloadLarge, 8, true, 1, 2, 247);
    const small = G2FrameCodec.encode(0xe0, payloadSmall, 8, true, 1, 2, 247);
    const reassembler = new G2Reassembler();

    expect(reassembler.feed(requireAt(large, 0, 'large first'))).toBeNull();
    expect(reassembler.feed(requireAt(small, 0, 'small first'))).toBeNull();
    const message = requireValue(reassembler.feed(requireAt(small, 1, 'small last')), 'small message');
    expect(message.payload).toEqual(payloadSmall);
    expect(message.crcOk).toBe(true);
    expect(message.packetCount).toBe(2);
  });

  it('decodes the G2Setting report firmware 2.5.0.14 sends', () => {
    // Captured from Renode G2 in reply to the app's config request type 1.
    const frame = requireValue(
      decodeHex('aa123d210101090008021004221908011064180620013208322e352e302e31343801401e900101968f'),
      'frame',
    );
    const message = requireValue(new G2Reassembler().feed(frame), 'message');
    expect(message.serviceId).toBe(0x09);
    expect(message.crcOk).toBe(true);
    const report = requireValue(G2SettingProto.parse(message.payload).report, 'report');
    expect(report.settingInfoType).toBe(1);
    expect(report.rightSoftwareVersion).toBe('2.5.0.14');
    expect(G2FrameCodec.decode(frame.slice(0, 36))).toBeNull();
  });
});
