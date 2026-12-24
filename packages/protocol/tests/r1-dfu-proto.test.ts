import { describe, expect, it } from 'vitest';
import { encodeUtf8 } from '../src/byte/utf8.js';
import { R1DfuProto } from '../src/dfu/r1-dfu-proto.js';
import { requireValue } from './helpers.js';

describe('R1DfuProtoTest', () => {
  it('commandPayloadsAndCrc', () => {
    expect(R1DfuProto.crc32(encodeUtf8('123456789'))).toBe(0xcbf43926);
    expect(R1DfuProto.createObjectPayload(2, 4096)).toEqual(
      Uint8Array.from([0x01, 0x02, 0x00, 0x10, 0x00, 0x00]),
    );
    expect(R1DfuProto.setPrnPayload(12)).toEqual(Uint8Array.from([0x02, 0x0c, 0x00]));
    expect(R1DfuProto.selectPayload(1)).toEqual(Uint8Array.from([0x06, 0x01]));
    expect(R1DfuProto.calcCrcPayload()).toEqual(Uint8Array.from([0x03]));
    expect(R1DfuProto.executePayload()).toEqual(Uint8Array.from([0x04]));
    expect(R1DfuProto.enterBootloaderPayload()).toEqual(Uint8Array.from([0x01]));
  });

  it('parsesResponsesAndSelectResult', () => {
    const response = requireValue(
      R1DfuProto.parseResponse(
        Uint8Array.from([
          0x60, 0x06, 0x01, 0x00, 0x10, 0x00, 0x00, 0x10,
          0x00, 0x00, 0x00, 0x78, 0x56, 0x34, 0x12,
        ]),
      ),
      'DFU response',
    );
    expect(response.ok).toBe(true);
    const selected = requireValue(R1DfuProto.parseSelectResult(response), 'select result');
    expect(selected.maxSize).toBe(4096);
    expect(selected.offset).toBe(16);
    expect(selected.crc).toBe(0x12345678);
    expect(
      requireValue(
        R1DfuProto.parseResponse(Uint8Array.from([0x60, 0x04, 0x01])),
        'op response',
      ).op,
    ).toBe(0x04);
    expect(R1DfuProto.packets(new Uint8Array(0)).length).toBe(0);
    const packets = R1DfuProto.packets(new Uint8Array(141));
    expect(packets.length).toBe(8);
    expect(packets[packets.length - 1]!.length).toBe(1);
  });
});
