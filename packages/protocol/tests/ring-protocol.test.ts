import { describe, expect, it } from 'vitest';
import { decodeUtf8, encodeUtf8 } from '../src/byte/utf8.js';
import { decodeHex, encodeHex } from '../src/hex.js';
import { R1HealthProtocol } from '../src/ring/r1-health-protocol.js';
import {
  RingCmd,
  RingFlags,
  RingProtocol,
  RingSub,
  RingV2,
} from '../src/ring/ring-protocol.js';
import { requireValue } from './helpers.js';

describe('RingProtocolTest', () => {
  it('legacyPacketRoundTripStillDecodes', () => {
    const hash = Uint8Array.from([0x97, 0x19, 0x53, 0xf9]);
    const packet = RingProtocol.encode(
      1,
      RingCmd.PAIR_AUTH,
      RingSub.PAIR_AUTH,
      Uint8Array.from([0x3f, 0x01, 0x01]),
      RingFlags.REQUEST,
      0x01,
      hash,
    );
    expect(encodeHex(packet).toLowerCase()).toBe('00971953f964016401000000080d003f0101');
    const decoded = requireValue(RingProtocol.decode(packet), 'legacy packet');
    expect(decoded.v2).toBe(false);
    expect(decoded.seq).toBe(1);
    expect(decoded.cmd).toBe(0x08);
    expect(decoded.sub).toBe(0x0d);
    expect(decoded.flags).toBe(RingFlags.REQUEST);
    expect(decoded.payload).toEqual(Uint8Array.from([0x3f, 0x01, 0x01]));
  });

  it('pairAuthV2RoundTripWithValidCrc', () => {
    const packet = RingProtocol.pairAuthInit(1);
    expect(packet[0]).toBe(0x00);
    expect(packet[5]).toBe(0x64);
    const decoded = requireValue(RingProtocol.decode(packet), 'pairAuth packet');
    expect(decoded.v2).toBe(true);
    expect(decoded.crc32Ok).toBe(true);
    expect(decoded.crc16Ok).toBe(true);
    expect(decoded.seq).toBe(1);
    expect(decoded.module).toBe(1);
    expect(decoded.cmdOrdinal).toBe(0);
    expect(decoded.subOrdinal).toBe(RingV2.SUB_PAIR_AUTH);
    expect(decoded.sub).toBe(8);
    expect(decoded.status).toBe(0);
    expect(decoded.declaredLength).toBe(13);
    expect(decoded.payload).toEqual(Uint8Array.from([0x01]));
    expect(RingProtocol.pairAuthInit(1)).toEqual(packet);
  });

  it('crc16AndCrc32MatchReferenceVectors', () => {
    const vector = encodeUtf8('123456789');
    expect(RingProtocol.crc16(vector)).toBe(0x4b37);
    expect(RingProtocol.crc32(vector)).toBe(0xcbf43926);
    const frame = RingProtocol.encodeV2(
      7,
      RingV2.MOD_SYSTEM,
      RingV2.CMD_SYSTEM,
      RingV2.SUB_SYSTEM_TIME,
      new Uint8Array(0),
    );
    const decoded = requireValue(RingProtocol.decode(frame), 'frame');
    expect(decoded.crc16Ok && decoded.crc32Ok).toBe(true);
    const bad = frame.slice();
    bad[12] = bad[12]! ^ 1;
    const badDecoded = RingProtocol.decode(bad);
    expect(badDecoded === null || !badDecoded.v2).toBe(true);
  });

  it('configAndTimeSyncUseV2SystemSettings', () => {
    const c1 = requireValue(RingProtocol.decode(RingProtocol.config1Get(2)), 'config1');
    expect(c1.sub).toBe(RingV2.WIRE_HEALTH_SETTINGS_STATUS);
    expect(c1.subOrdinal).toBe(RingV2.SUB_HEALTH_SETTINGS_STATUS);
    const c2 = requireValue(RingProtocol.decode(RingProtocol.config2Get(3)), 'config2');
    expect(c2.sub).toBe(RingV2.WIRE_SYSTEM_SETTINGS_STATUS);
    expect(c2.subOrdinal).toBe(RingV2.SUB_SYSTEM_SETTINGS_STATUS);
    const ts = requireValue(
      RingProtocol.decode(RingProtocol.timeSync(4, 0x69dd330c, 0)),
      'timeSync',
    );
    expect(ts.sub).toBe(RingV2.WIRE_SYSTEM_TIME);
    expect(ts.status).toBe(0x02);
    expect(ts.payload.length).toBe(12);
    expect(
      ts.payload[2]! |
        (ts.payload[3]! << 8) |
        (ts.payload[4]! << 16) |
        (ts.payload[5]! << 24),
    ).toBe(0x69dd330c);
  });

  it('timeSyncEncodesExplicitTimezoneOffsets', () => {
    const seoul = requireValue(
      RingProtocol.decode(RingProtocol.timeSync(41, 0x69dd330c, 9)),
      'Seoul timeSync',
    );
    expect(seoul.payload[0]).toBe(0x09);
    expect(seoul.payload[1]).toBe(0x00);
    expect(
      seoul.payload[2]! |
        (seoul.payload[3]! << 8) |
        (seoul.payload[4]! << 16) |
        (seoul.payload[5]! << 24),
    ).toBe(0x69dd330c);
    expect(seoul.crc16Ok && seoul.crc32Ok).toBe(true);

    const newYork = requireValue(
      RingProtocol.decode(RingProtocol.timeSync(42, 0x69dd330c, -5)),
      'negative timeSync',
    );
    expect(newYork.payload[0]).toBe(0xfb);
    expect(newYork.payload[1]).toBe(0xff);
    expect(RingProtocol.timeSync(42, 0x69dd330c, -5)).toEqual(
      RingProtocol.timeSync(42, 0x69dd330c, -5),
    );
    expect(() => RingProtocol.timeSync(43, 0x69dd330c, 1.5)).toThrow(/integer/);
  });

  it('goMoreAlgoKeyRequestAndSetWireFormat', () => {
    const req = requireValue(RingProtocol.decode(RingProtocol.algoKeyRequest(5)), 'algoKeyRequest');
    expect(req.v2).toBe(true);
    expect(req.module).toBe(1);
    expect(req.cmdOrdinal).toBe(RingV2.CMD_SYSTEM);
    expect(req.subOrdinal).toBe(RingV2.SUB_GET_ALGO_KEY_STATUS);
    expect(req.sub).toBe(11);
    expect(req.status).toBe(0);
    expect(req.payload.length).toBe(0);

    const key64 = '0123456789abcdef'.repeat(4);
    expect(RingProtocol.isValidGoMorePKey(key64)).toBe(true);
    expect(key64.length).toBe(64);
    expect(RingProtocol.isValidGoMorePKey('abc123')).toBe(false);
    const set = requireValue(
      RingProtocol.decode(RingProtocol.algoKeySet(6, key64)),
      'algoKeySet',
    );
    expect(set.subOrdinal).toBe(RingV2.SUB_SET_ALGO_KEY);
    expect(set.sub).toBe(12);
    expect(set.status).toBe(RingV2.STATUS_METHOD_SET);
    expect(set.payload.length).toBe(1 + 64);
    expect(set.payload[0]).toBe(0x40);
    expect(decodeUtf8(set.payload.slice(1))).toBe(key64);
    expect(set.crc16Ok && set.crc32Ok).toBe(true);

    const unicode = requireValue(
      RingProtocol.decode(RingProtocol.algoKeySet(7, 'é')),
      'unicode algoKeySet',
    );
    expect(unicode.payload[0]).toBe(1);
    expect(unicode.payload.length).toBe(1 + 2);
    expect(decodeUtf8(unicode.payload.slice(1))).toBe('é');

    expect(RingProtocol.isValidGoMorePKey('€'.repeat(64))).toBe(false);
    expect(encodeUtf8('€'.repeat(64)).length).toBe(192);

    const rawKey = Uint8Array.from({ length: 64 }, (_, index) => 0x80 + (index & 0x3f));
    const rawSet = requireValue(
      RingProtocol.decode(RingProtocol.algoKeySet(8, rawKey)),
      'raw algoKeySet',
    );
    expect(rawSet.payload[0]).toBe(64);
    expect(rawSet.payload.length).toBe(65);
    expect(rawSet.payload.slice(1)).toEqual(rawKey);
  });

  it('ackStatusOkDetection', () => {
    expect(RingProtocol.isAckOk(0x00)).toBe(false);
    expect(RingProtocol.isAckOk(0x02)).toBe(false);
    expect(RingProtocol.isAckOk(0x01)).toBe(true);
    expect(RingProtocol.isAckOk(0x03)).toBe(true);
    expect(RingProtocol.isAckOk(0x05)).toBe(false);
    expect(RingProtocol.isAckOk(0x09)).toBe(false);
    expect(RingProtocol.isAckOk(0x0d)).toBe(false);
  });

  it('getAlgoKeyStatusParsesStatusAndUuidFromOffset2', () => {
    const uuidBytes = encodeUtf8('ring-uuid-1234');
    const payload = new Uint8Array(2 + uuidBytes.length);
    payload[0] = 1;
    payload[1] = 0x24;
    payload.set(uuidBytes, 2);
    const raw = RingProtocol.encodeV2Raw(9, 1, 0, 11, payload, 0);
    const parsed = requireValue(
      RingProtocol.parseGetAlgoKey(requireValue(RingProtocol.decode(raw), 'algoKey packet')),
      'parsed algoKey',
    );
    expect(parsed.status).toBe(1);
    expect(parsed.prefixByte).toBe(0x24);
    expect(parsed.uuid).toBe('ring-uuid-1234');

    const done = requireValue(
      RingProtocol.decode(RingProtocol.encodeV2Raw(10, 1, 0, 11, Uint8Array.of(0))),
      'done packet',
    );
    const doneParsed = requireValue(RingProtocol.parseGetAlgoKey(done), 'done parsed');
    expect(doneParsed.status).toBe(0);
    expect(doneParsed.uuid).toBe('');

    const abc = encodeUtf8('abc');
    const paddedPayload = new Uint8Array(2 + abc.length + 2);
    paddedPayload.set(abc, 2);
    const padded = requireValue(
      RingProtocol.decode(RingProtocol.encodeV2Raw(11, 1, 0, 11, paddedPayload, 0)),
      'padded packet',
    );
    expect(requireValue(RingProtocol.parseGetAlgoKey(padded), 'padded parsed').uuid).toBe('abc');
  });

  it('moduleAndSubWireTablesMatchOfficialLookup', () => {
    expect(RingV2.moduleWire(0)).toBe(1);
    expect(RingV2.moduleWire(1)).toBe(2);
    expect(RingV2.moduleWire(2)).toBe(3);
    expect(RingV2.cmdWire(1)).toBe(1);
    expect(RingV2.cmdWire(9)).toBe(8);
    expect(RingV2.cmdWire(10)).toBe(9);
    expect(RingV2.subWire(1, RingV2.SUB_DAILY)).toBe(1);
    expect(RingV2.subWire(1, RingV2.SUB_HEART_RATE_TEST_OPEN)).toBe(4);
    expect(RingV2.subWire(7, RingV2.SUB_SPORT_RUN_START)).toBe(0);
    expect(RingV2.subName(1, 1)).toBe('daily');
  });

  it('legacyHealthPushDecodingStillWorks', () => {
    const raw = requireValue(
      decodeHex(
        '0012345678640164100002000124' +
          '00' +
          '670b0310ff406adc692331dd69510b5656560c5353530e515151',
      ),
      'raw health push',
    );
    const packet = requireValue(RingProtocol.decode(raw), 'health packet');
    expect(packet.v2).toBe(false);
    const push = requireValue(RingProtocol.tryDecodeHealthPush(packet), 'health push');
    expect(push.kind).toBe('heartRate');
    expect(RingProtocol.extractBpm(push.tail)).toBe(86);
  });

  it('rejectsMalformedFrames', () => {
    expect(RingProtocol.decode(new Uint8Array(0))).toBeNull();
    expect(RingProtocol.decode(Uint8Array.from([0x01, 0x02, 0x03]))).toBeNull();
    expect(RingProtocol.decode(new Uint8Array(18))).toBeNull();
  });

  it('reversedMacHelperForG2Fields', () => {
    expect(RingProtocol.macBytesReversedOrNull('02:10:20:80:FE:40')).toEqual(
      Uint8Array.from([0x40, 0xfe, 0x80, 0x20, 0x10, 0x02]),
    );
    expect(RingProtocol.macBytesReversedOrNull('not-a-mac')).toBeNull();
  });

  it('linkToGlassesUsesRightAndLeftReversedMac12Bytes', () => {
    const packet = requireValue(
      RingProtocol.decode(
        RingProtocol.linkToGlasses('02:10:20:80:FE:40', '11:22:33:44:55:66', 7),
      ),
      'link packet',
    );
    expect(packet.v2).toBe(true);
    expect(packet.module).toBe(1);
    expect(packet.cmdOrdinal).toBe(RingV2.CMD_SYSTEM);
    expect(packet.subOrdinal).toBe(RingV2.SUB_ADV_START);
    expect(packet.sub).toBe(10);
    expect(packet.status).toBe(0);
    expect(packet.payload.length).toBe(12);
    expect(packet.payload).toEqual(
      Uint8Array.from([
        0x40, 0xfe, 0x80, 0x20, 0x10, 0x02,
        0x66, 0x55, 0x44, 0x33, 0x22, 0x11,
      ]),
    );
    expect(packet.crc16Ok && packet.crc32Ok).toBe(true);
  });

  it('settingsStatusPayloadLayoutMatchesWireModel', () => {
    const health = RingProtocol.encodeHealthSettingsStatus(0x69dd330c, true);
    expect(health.length).toBe(24);
    expect(health[0]).toBe(0x0c);
    expect(health[1]).toBe(0x33);
    expect(health[2]).toBe(0xdd);
    expect(health[3]).toBe(0x69);
    expect(health[4]).toBe(1);
    expect(health.slice(5, 24).every((byte) => byte === 0)).toBe(true);
    expect(
      RingProtocol.describeHealthSettingsStatus(encodeHex(health.slice(0, 12))),
    ).toContain('health_enable=1');

    const system = RingProtocol.encodeSystemSettingsStatus(
      0x69dd330c,
      0,
      1,
      Uint8Array.from([1, 2, 3, 4, 5, 6]),
    );
    expect(system.length).toBe(24);
    expect(system[4]).toBe(0);
    expect(system[5]).toBe(1);
    expect(system.slice(6, 12)).toEqual(Uint8Array.from([1, 2, 3, 4, 5, 6]));
    expect(system.slice(12, 24).every((byte) => byte === 0)).toBe(true);
    expect(RingProtocol.describeSystemSettingsStatus(encodeHex(system))).toContain(
      'sw_type=0 sw_status=1',
    );
  });

  it('deleteRingInfoUsesWire132SetAndOneBytePayload', () => {
    const packet = requireValue(
      RingProtocol.decode(RingProtocol.deleteRingInfo(9)),
      'delete packet',
    );
    expect(packet.module).toBe(1);
    expect(packet.cmdOrdinal).toBe(RingV2.CMD_SYSTEM);
    expect(packet.subOrdinal).toBe(RingV2.SUB_DELETE_RING_INFO);
    expect(packet.sub).toBe(132);
    expect(packet.status).toBe(RingV2.STATUS_METHOD_SET);
    expect(packet.payload).toEqual(Uint8Array.from([0x02]));
    expect(packet.crc16Ok && packet.crc32Ok).toBe(true);
    expect(() => RingProtocol.deleteRingInfo(10, 0x03)).toThrow();
  });

  it('decodes the firmware CRC-32C pairAuth response vector', () => {
    const bytes = requireValue(
      decodeHex('00a25aac9264016401000300080d00a76400'),
      'firmware response bytes',
    );
    const parsed = requireValue(RingProtocol.decode(bytes), 'firmware pairAuth response');
    expect(parsed.v2).toBe(true);
    expect(parsed.variant).toBe('firmware');
    expect(parsed.status).toBe(3);
    expect(parsed.seq).toBe(1);
    expect(parsed.payload).toEqual(Uint8Array.from([0x00]));
    expect(parsed.crc16Ok).toBe(true);
    expect(parsed.crc32Ok).toBe(true);
  });

  it('encodes and decodes the firmware CRC-32C variant without app-frame ambiguity', () => {
    const bytes = RingProtocol.encodeV2Raw(
      1,
      1,
      0,
      8,
      Uint8Array.from([0x00]),
      3,
      0x64,
      0x64,
      'firmware',
    );
    expect(bytes).toEqual(requireValue(decodeHex('00a25aac9264016401000300080d00a76400'), 'vector'));
    expect(RingProtocol.decode(bytes)?.variant).toBe('firmware');
    expect(RingProtocol.decode(RingProtocol.pairAuthInit(1))?.variant).toBe('app');
  });

  it('converts app-variant v2 frames to the firmware CRC-32C variant for R1 wire writes', () => {
    const converted = RingProtocol.toFirmwareVariant(RingProtocol.pairAuthInit(1));
    expect(encodeHex(converted).toLowerCase()).toBe('00570e230164016401000000080d0026b101');
    expect(RingProtocol.decode(converted)?.variant).toBe('firmware');
    expect(RingProtocol.decode(converted)?.seq).toBe(1);
    expect(RingProtocol.decode(converted)?.payload).toEqual(Uint8Array.from([1]));

    const firmwareFrame = RingProtocol.encodeV2Raw(1, 1, 0, 8, Uint8Array.of(1), 0, 0x64, 0x64, 'firmware');
    expect(RingProtocol.toFirmwareVariant(firmwareFrame)).toEqual(firmwareFrame);
    const legacy = decodeHex('00971953f964016401000000080d003f0101');
    expect(RingProtocol.toFirmwareVariant(requireValue(legacy, 'legacy frame'))).toEqual(legacy);
    const short = Uint8Array.from([0x00, 0x11, 0x22]);
    expect(RingProtocol.toFirmwareVariant(short)).toEqual(short);
  });

  it('starts a sport run with a sequence above one byte', () => {
    const packet = R1HealthProtocol.sportRunStart(262, Uint8Array.of(1, 2, 3, 4));
    expect(encodeHex(packet).toLowerCase()).toBe('0045e1614d64036406010007001000576201020304');
  });

  it('requests one day of temperature with a little-endian day selector', () => {
    const packet = R1HealthProtocol.temperatureDaily(260, R1HealthProtocol.daySelectorPayload(3));
    expect(encodeHex(packet).toLowerCase()).toBe('00f7737055640264040100030110007c2e03000000');
  });

  it('syncs a fixed UTC time', () => {
    expect(encodeHex(RingProtocol.timeSync(6699, 1765000123, 0)).toLowerCase()).toBe('0080bfe9516401642b1a0200051800621d0000bbc33369000000000000');
  });

  it('does not accept a frame as v2 when any model or payload byte changes', () => {
    const packet = RingProtocol.timeSync(6699, 1765000123, 0);
    const intact = requireValue(RingProtocol.decode(packet), 'intact frame');
    expect([intact.v2, intact.crc32Ok, intact.crc16Ok]).toEqual([true, true, true]);
    for (let index = 5; index < packet.length; index += 1) {
      const damaged = packet.slice();
      damaged[index]! ^= 0x01;
      expect(RingProtocol.decode(damaged)?.v2, `byte ${index}`).not.toBe(true);
    }
  });
});
