import { describe, expect, it } from 'vitest';
import { sha256 } from '../src/byte/sha256.js';
import { encodeHex } from '../src/hex.js';
import { R1DfuProto } from '../src/dfu/r1-dfu-proto.js';
import { GoMoreLocal } from '../src/gomore/gomore-local.js';
import { GoMoreRawStore } from '../src/gomore/gomore-raw-store.js';
import { RingV2Codec } from '../src/ring/ring-v2-codec.js';
import {
  RingCmd,
  RingFlags,
  RingProtocol,
  RingSub,
  RingV2,
} from '../src/ring/ring-protocol.js';
import { encodeUtf8 } from '../src/byte/utf8.js';
import { R1HealthFrameUi } from '../src/model/models.js';
import { requireAt, requireValue } from './helpers.js';

function frame(epochMs: number): R1HealthFrameUi {
  return {
    time: '00:00:00.000',
    metric: 'heartRate',
    summary: 'heartRate',
    hex: '00',
    values: { bpm: 60 },
    epochMs,
    moduleWire: 2,
    cmdWire: 1,
    subWire: 2,
    status: 0,
  };
}

describe('ProtocolPortExtras', () => {
  it('ringV2CodecExtractsPaddedSystemInfo', () => {
    const hw = encodeUtf8('HW2.5.0');
    const sw = encodeUtf8('SW2.5.1');
    const serial = encodeUtf8('SN1234567890ABCD');
    const payload = new Uint8Array(16 + 16 + serial.length);
    payload.set(hw, 0);
    payload.set(sw, 16);
    payload.set(serial, 32);
    const parsed = RingV2Codec.parseSystemInfo(payload);
    expect(parsed.hw).toBe('HW2.5.0');
    expect(parsed.sw).toBe('SW2.5.1');
    expect(parsed.serial).toBe('SN1234567890ABCD');
    expect(parsed.raw).toBe(encodeHex(payload));
    expect(RingV2Codec.parseSystemInfo(new Uint8Array(0))).toEqual({
      hw: null,
      sw: null,
      serial: null,
      raw: '',
    });
  });

  it('rawStoreTrimsToMaxLinesAndFiltersInvalidExportLines', () => {
    const store = new GoMoreRawStore();
    for (let index = 1; index <= GoMoreRawStore.MAX_LINES + 1; index += 1) {
      expect(store.append(frame(index))).toBe(true);
    }
    expect(store.count()).toBe(GoMoreRawStore.MAX_LINES);
    const loaded = store.load();
    expect(loaded).toHaveLength(200);
    expect(requireAt(loaded, 0, 'first loaded').epochMs).toBe(
      GoMoreRawStore.MAX_LINES + 1 - 199,
    );
    expect(requireAt(loaded, loaded.length - 1, 'last loaded').epochMs).toBe(
      GoMoreRawStore.MAX_LINES + 1,
    );
    expect(store.rawTsv.split('\n')[0]).toMatch(/^2\t/);

    const valid = store.rawTsv;
    const polluted = `# comment\nnot-a-frame\n${valid}`;
    const reloaded = new GoMoreRawStore(polluted);
    expect(reloaded.load(3000)).toHaveLength(GoMoreRawStore.MAX_LINES);
    const exported = requireValue(reloaded.exportText(), 'export');
    expect(exported).not.toContain('not-a-frame');
    expect(exported).toContain('\n2001\t2\t');

    const seeded = new GoMoreRawStore();
    expect(seeded.append(frame(7))).toBe(true);
    const reloadedSeed = new GoMoreRawStore(seeded.rawTsv);
    expect(reloadedSeed.append(frame(8))).toBe(true);
    expect(reloadedSeed.count()).toBe(2);
    expect(reloadedSeed.load().map((item) => item.epochMs)).toEqual([7, 8]);
  });

  it('sha256AndLocalKeyMatchReferenceVector', () => {
    expect(encodeHex(sha256(encodeUtf8('abc'))).toLowerCase()).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(GoMoreLocal.generateLocalKey('uuid-a')).toBe(
      '0660c577829a840ebb471a3ed2c0644bc89ee3c5e23af17f30911f0958125f71',
    );
  });

  it('legacyFirmwareSerialAndHealthTailDecoders', () => {
    const hash = Uint8Array.from([1, 2, 3, 4]);
    const firmwarePayload = new Uint8Array(34);
    firmwarePayload.set(encodeUtf8('R1HW'), 2);
    firmwarePayload.set(encodeUtf8('R1SW'), 18);
    const firmwarePacket = requireValue(
      RingProtocol.decode(
        RingProtocol.encode(
          1,
          RingCmd.FIRMWARE,
          RingSub.FIRMWARE_RESPONSE,
          firmwarePayload,
          RingFlags.RESPONSE,
          1,
          hash,
        ),
      ),
      'firmware packet',
    );
    expect(RingProtocol.decodeFirmware(firmwarePacket)).toEqual({
      hw: 'R1HW',
      sw: 'R1SW',
    });

    const serialPacket = requireValue(
      RingProtocol.decode(
        RingProtocol.encode(
          2,
          RingCmd.SERIAL,
          RingSub.SERIAL_PUSH,
          encodeUtf8('xx SN1234567890ABCD yy'),
          RingFlags.PUSH,
          1,
          hash,
        ),
      ),
      'serial packet',
    );
    expect(RingProtocol.decodeSerial(serialPacket)).toBe('SN1234567890ABCD');

    expect(RingProtocol.decodeActivityTail(Uint8Array.from([1, 0, 2, 1, 0xee]))).toEqual([
      1,
      258,
    ]);
    expect(RingV2.subName(1, 99)).toBe('sub#99');
    expect(RingV2.moduleWire(5)).toBe(127);
    expect(RingV2.cmdWire(11)).toBe(127);
    expect(RingProtocol.macBytesOrNull('11-22-33-44-55-66')).toEqual(
      Uint8Array.from([0x11, 0x22, 0x33, 0x44, 0x55, 0x66]),
    );
  });

  it('dfuCalcCrcAndReceiptParsing', () => {
    const calc = requireValue(
      R1DfuProto.parseCalcCrcResult(
        requireValue(
          R1DfuProto.parseResponse(
            Uint8Array.from([0x60, 0x03, 0x01, 0x10, 0, 0, 0, 0x78, 0x56, 0x34, 0x12]),
          ),
          'calc response',
        ),
      ),
      'calc result',
    );
    expect(calc).toEqual([16, 0x12345678]);
    const receipt = requireValue(
      R1DfuProto.parseReceipt({
        op: 0x05,
        status: 0x01,
        payload: Uint8Array.from([0x05, 0, 0, 0, 0x01, 0x02, 0x03, 0x04]),
        ok: true,
      }),
      'receipt',
    );
    expect(receipt).toEqual([5, 0x04030201]);
    expect(R1DfuProto.packets(Uint8Array.from([1, 2, 3, 4]), 1, 4)).toEqual([
      Uint8Array.from([2, 3, 4]),
    ]);
  });
});

it('ignores trailing NUL padding without losing the original packet bytes', () => {
  const bytes = new Uint8Array(32768);
  bytes.set([65, 66, 67, 68]);
  const parsed = RingV2Codec.parseSystemInfo(bytes);
  expect(parsed.raw).toHaveLength(bytes.length * 2);
  expect(parsed.hw).toBe('ABCD');
});
