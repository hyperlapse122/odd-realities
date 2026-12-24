import { decodePaddedText } from './padded-text.js';
import { computeCrc32, computeEvenCrc32c } from '../byte/crc32.js';
import {
  readU16Le,
  readU32Be,
  readU32Le,
  writeU16Le,
  writeU32Le,
} from '../byte/bytes.js';
import { decodeUtf8, encodeUtf8 } from '../byte/utf8.js';
import { decodeHex } from '../hex.js';

export const RingFlags = {
  REQUEST: 0x0000,
  SET: 0x0001,
  PUSH: 0x0002,
  RESPONSE: 0x0003,
} as const;

export const RingCmd = {
  HEART_RATE: 0x01,
  FIRMWARE: 0x02,
  TEMPERATURE: 0x03,
  HRV: 0x04,
  ACTIVITY: 0x05,
  SLEEP: 0x06,
  SPORT_RUN_CTRL: 0x07,
  PAIR_AUTH: 0x08,
  HEALTH_SETTING: 0x09,
  LINK_TO_GLASSES: 0x0a,
  ALGO_KEY: 0x0b,
  CONFIG1: 0x0e,
  CONFIG2: 0x0f,
  SERIAL: 0x11,
  PHONE_STATUS: 0x7e,
  PHONE_STATUS_ACK: 0x7f,
} as const;

export const RingSub = {
  PAIR_AUTH: 0x0d,
  CONFIG_GET: 0x0c,
  HRV_INIT: 0x18,
  TIME_SYNC: 0x12,
  LINK_TO_GLASSES: 0x12,
  HEART_RATE_PUSH: 0x24,
  ACTIVITY_PUSH: 0x20,
  MULTI_PUSH: 0x28,
  FIRMWARE_RESPONSE: 0x2c,
  SERIAL_PUSH: 0x85,
} as const;

const SUB_WIRE_TABLE: Readonly<Record<number, Readonly<Record<number, number>>>> = {
  0: {
    0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 6: 7, 7: 8,
    8: 9, 9: 10, 10: 11, 11: 12, 12: 14, 13: 15, 14: 16,
    15: 17, 16: 18, 17: 19, 18: 126, 19: 127, 20: 128,
    21: 129, 22: 130, 23: 132, 41: 133, 42: 134,
  },
  1: { 24: 1, 25: 2, 27: 3, 37: 4, 38: 5 },
  2: { 24: 1, 25: 2, 27: 3, 39: 4 },
  3: { 24: 1, 25: 2, 27: 3 },
  4: { 24: 1, 25: 2, 27: 3, 36: 4 },
  5: { 24: 1, 26: 2 },
  6: { 24: 1, 28: 2, 29: 3 },
  7: { 31: 0, 32: 1 },
  8: { 33: 0 },
  9: { 35: 1, 40: 2 },
  10: { 34: 0 },
};

const SUB_NAMES = [
  'deviceStatus', 'deviceInfo', 'wearStatus', 'userInfo', 'systemTime',
  'touchStatus', 'touchSwitch', 'pairAuth', 'otaStart', 'advStart',
  'getAlgoKeyStatus', 'setAlgoKey', 'healthSettingsStatus', 'systemSettingsStatus',
  'deviceSn', 'nvRecover', 'powerControl', 'pairDelete', 'packetAck', 'heartbeatPack',
  'ringGlassesHeartbeatPack', 'ringGlassesShakeHands', 'removeRingNotify',
  'deleteRingInfo', 'daily', 'point', 'allDayActivity', 'measure', 'forceAwake',
  'sleepReportReady', 'reportEnable', 'sportRunStart', 'sportRunStop', 'sportRunData',
  'sportState', 'vivoState', 'hrvTestOpen', 'heartRateTestOpen', 'heartRateTestClose',
  'spo2TestOpen', 'vivoTestOpen', 'heartbeatV2', 'reportTime',
] as const;

export class RingV2 {
  private constructor() {}

  static readonly MOD_SYSTEM = 0;
  static readonly MOD_HEALTH = 1;
  static readonly MOD_SPORT = 2;

  static readonly CMD_SYSTEM = 0;
  static readonly CMD_HEART_RATE = 1;
  static readonly CMD_SPO2 = 2;
  static readonly CMD_TEMPERATURE = 3;
  static readonly CMD_HRV = 4;
  static readonly CMD_ACTIVITY = 5;
  static readonly CMD_SLEEP = 6;
  static readonly CMD_SPORT_RUN_CTRL = 7;
  static readonly CMD_SPORT_RUN_DATA = 8;
  static readonly CMD_VIVO = 9;
  static readonly CMD_SPORT_STATE = 10;

  static readonly SUB_DEVICE_STATUS = 0;
  static readonly SUB_DEVICE_INFO = 1;
  static readonly SUB_WEAR_STATUS = 2;
  static readonly SUB_USER_INFO = 3;
  static readonly SUB_SYSTEM_TIME = 4;
  static readonly SUB_TOUCH_STATUS = 5;
  static readonly SUB_TOUCH_SWITCH = 6;
  static readonly SUB_PAIR_AUTH = 7;
  static readonly SUB_OTA_START = 8;
  static readonly SUB_ADV_START = 9;
  static readonly SUB_GET_ALGO_KEY_STATUS = 10;
  static readonly SUB_SET_ALGO_KEY = 11;
  static readonly SUB_HEALTH_SETTINGS_STATUS = 12;
  static readonly SUB_SYSTEM_SETTINGS_STATUS = 13;
  static readonly SUB_DEVICE_SN = 14;
  static readonly SUB_NV_RECOVER = 15;
  static readonly SUB_POWER_CONTROL = 16;
  static readonly SUB_PAIR_DELETE = 17;
  static readonly SUB_PACKET_ACK = 18;
  static readonly SUB_HEARTBEAT_PACK = 19;
  static readonly SUB_RING_GLASSES_HEARTBEAT_PACK = 20;
  static readonly SUB_RING_GLASSES_SHAKE_HANDS = 21;
  static readonly SUB_REMOVE_RING_NOTIFY = 22;
  static readonly SUB_DELETE_RING_INFO = 23;
  static readonly SUB_DAILY = 24;
  static readonly SUB_POINT = 25;
  static readonly SUB_ALL_DAY_ACTIVITY = 26;
  static readonly SUB_MEASURE = 27;
  static readonly SUB_FORCE_AWAKE = 28;
  static readonly SUB_SLEEP_REPORT_READY = 29;
  static readonly SUB_REPORT_ENABLE = 30;
  static readonly SUB_SPORT_RUN_START = 31;
  static readonly SUB_SPORT_RUN_STOP = 32;
  static readonly SUB_SPORT_RUN_DATA = 33;
  static readonly SUB_SPORT_STATE = 34;
  static readonly SUB_VIVO_STATE = 35;
  static readonly SUB_HRV_TEST_OPEN = 36;
  static readonly SUB_HEART_RATE_TEST_OPEN = 37;
  static readonly SUB_HEART_RATE_TEST_CLOSE = 38;
  static readonly SUB_SPO2_TEST_OPEN = 39;
  static readonly SUB_VIVO_TEST_OPEN = 40;
  static readonly SUB_HEARTBEAT_V2 = 41;
  static readonly SUB_REPORT_TIME = 42;

  static readonly WIRE_DEVICE_STATUS = 1;
  static readonly WIRE_DEVICE_INFO = 2;
  static readonly WIRE_WEAR_STATUS = 3;
  static readonly WIRE_USER_INFO = 4;
  static readonly WIRE_SYSTEM_TIME = 5;
  static readonly WIRE_TOUCH_STATUS = 6;
  static readonly WIRE_TOUCH_SWITCH = 7;
  static readonly WIRE_PAIR_AUTH = 8;
  static readonly WIRE_OTA_START = 9;
  static readonly WIRE_ADV_START = 10;
  static readonly WIRE_GET_ALGO_KEY_STATUS = 11;
  static readonly WIRE_SET_ALGO_KEY = 12;
  static readonly WIRE_HEALTH_SETTINGS_STATUS = 14;
  static readonly WIRE_SYSTEM_SETTINGS_STATUS = 15;
  static readonly WIRE_DEVICE_SN = 16;
  static readonly WIRE_HEARTBEAT_V2 = 133;
  static readonly WIRE_REPORT_TIME = 134;

  static readonly STATUS_NOTIFY = 0x00;
  static readonly STATUS_ACK_TYPE = 0x01;
  static readonly STATUS_METHOD_SET = 0x02;

  static moduleWire(moduleOrdinal: number): number {
    if (moduleOrdinal === 0) return 1;
    if (moduleOrdinal === 1) return 2;
    if (moduleOrdinal === 2) return 3;
    return 127;
  }

  static cmdWire(cmdOrdinal: number): number {
    if (cmdOrdinal >= 0 && cmdOrdinal <= 8) return cmdOrdinal;
    if (cmdOrdinal === 9) return 8;
    if (cmdOrdinal === 10) return 9;
    return 127;
  }

  static subWire(cmdOrdinal: number, subOrdinal: number): number | null {
    return SUB_WIRE_TABLE[cmdOrdinal]?.[subOrdinal] ?? null;
  }

  static subOrdinal(cmdOrdinal: number, wireSub: number): number | null {
    for (let ordinal = 0; ordinal <= 42; ordinal += 1) {
      if (RingV2.subWire(cmdOrdinal, ordinal) === wireSub) return ordinal;
    }
    return null;
  }

  static subName(cmdOrdinal: number, wireSub: number): string {
    const ordinal = RingV2.subOrdinal(cmdOrdinal, wireSub);
    if (ordinal === null) return `sub#${wireSub}`;
    return SUB_NAMES[ordinal] ?? `sub#${wireSub}`;
  }
}

export type RingFrameVariant = 'app' | 'firmware';

export interface RingPacket {
  seqGroup: number;
  seq: number;
  flags: number;
  cmd: number;
  sub: number;
  payload: Uint8Array;
  hash: Uint8Array;
  v2: boolean;
  module: number;
  cmdOrdinal: number;
  subOrdinal: number;
  status: number;
  version: number;
  moduleVersion: number;
  declaredLength: number;
  crc16: number;
  crc32: number;
  crc16Ok: boolean;
  crc32Ok: boolean;
  variant: RingFrameVariant | null;
}

export interface RingHealthPush {
  cmd: number;
  sub: number;
  kind: string;
  flagByte: number;
  windowStartUnix: number;
  sampleUnix: number;
  tail: Uint8Array;
  payload: Uint8Array;
}

export interface RingFirmware {
  hw: string;
  sw: string;
}

export interface RingGetAlgoKey {
  status: number;
  uuid: string;
  prefixByte: number;
}

const EMPTY = new Uint8Array(0);

export class RingProtocol {
  private constructor() {}

  static readonly GOMORE_PKEY_LENGTH = 64;

  static randomBytes(length: number): Uint8Array {
    const bytes = new Uint8Array(length);
    const cryptoApi = globalThis.crypto;
    if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
      cryptoApi.getRandomValues(bytes);
      return bytes;
    }
    for (let index = 0; index < length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
    return bytes;
  }

  static encode(
    seq: number,
    cmd: number,
    sub: number,
    payload: Uint8Array = EMPTY,
    flags: number = RingFlags.REQUEST,
    seqGroup = 0x01,
    hash: Uint8Array | null = null,
  ): Uint8Array {
    const packetHash = hash ?? RingProtocol.randomBytes(4);
    if (packetHash.length !== 4) {
      throw new Error('ring packet hash must be 4 bytes');
    }
    const out = new Uint8Array(15 + payload.length);
    out[0] = 0x00;
    out.set(packetHash, 1);
    out[5] = 0x64;
    out[6] = seqGroup & 0xff;
    out[7] = 0x64;
    out[8] = seq & 0xff;
    out[9] = (flags >>> 8) & 0xff;
    out[10] = flags & 0xff;
    out[11] = 0x00;
    out[12] = cmd & 0xff;
    out[13] = sub & 0xff;
    out[14] = 0x00;
    out.set(payload, 15);
    return out;
  }

  static crc16(data: Uint8Array, offset = 0, length: number = data.length - offset): number {
    if (offset < 0 || length < 0 || offset + length > data.length) {
      throw new RangeError('CRC-16 input range is outside the data');
    }
    let crc = 0xffff;
    const end = offset + length;
    for (let index = offset; index < end; index += 1) {
      crc ^= data[index]!;
      for (let bit = 0; bit < 8; bit += 1) {
        crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
      }
    }
    return crc & 0xffff;
  }

  static crc32(data: Uint8Array): number {
    return computeCrc32(data);
  }

  static encodeV2(
    serialId: number,
    moduleOrdinal: number,
    cmdOrdinal: number,
    subOrdinal: number,
    payload: Uint8Array = EMPTY,
    status = 0,
    version = 0x64,
    moduleVersion = 0x64,
  ): Uint8Array {
    const subWire = RingV2.subWire(cmdOrdinal, subOrdinal);
    if (subWire === null) {
      throw new Error(`unknown R1 sub ordinal ${subOrdinal} for cmd ${cmdOrdinal}`);
    }
    return RingProtocol.encodeV2Raw(
      serialId,
      RingV2.moduleWire(moduleOrdinal),
      RingV2.cmdWire(cmdOrdinal),
      subWire,
      payload,
      status,
      version,
      moduleVersion,
    );
  }

  static encodeV2Raw(
    serialId: number,
    moduleWire: number,
    cmdWire: number,
    subWire: number,
    payload: Uint8Array = EMPTY,
    status = 0,
    version = 0x64,
    moduleVersion = 0x64,
    variant: RingFrameVariant = 'app',
  ): Uint8Array {
    const totalLength = 12 + payload.length;
    const model = new Uint8Array(totalLength);
    model[0] = version & 0xff;
    model[1] = moduleWire & 0xff;
    model[2] = moduleVersion & 0xff;
    model[3] = serialId & 0xff;
    model[4] = (serialId >>> 8) & 0xff;
    model[5] = status & 0xff;
    model[6] = cmdWire & 0xff;
    model[7] = subWire & 0xff;
    writeU16Le(model, 8, totalLength);
    model[10] = 0;
    model[11] = 0;
    model.set(payload, 12);
    const c16 = RingProtocol.crc16(model);
    writeU16Le(model, 10, c16);
    const c32 = variant === 'app' ? RingProtocol.crc32(model) : computeEvenCrc32c(model);
    const out = new Uint8Array(5 + model.length);
    out[0] = 0x00;
    if (variant === 'app') {
      out[1] = (c32 >>> 24) & 0xff;
      out[2] = (c32 >>> 16) & 0xff;
      out[3] = (c32 >>> 8) & 0xff;
    } else {
      out[1] = c32 & 0xff;
      out[2] = (c32 >>> 8) & 0xff;
      out[3] = (c32 >>> 16) & 0xff;
    }
    out[4] = (variant === 'app' ? c32 : c32 >>> 24) & 0xff;
    out.set(model, 5);
    return out;
  }

  /**
   * R1 firmware 2.5.0.0005 verifies the outer v2 CRC as CRC-32C little-endian (the firmware
   * variant), while the app-variant helpers produce IEEE CRC-32 big-endian. Convert v2 frames
   * at the R1 wire boundary; legacy and non-v2 frames pass through unchanged.
   */
  static toFirmwareVariant(frame: Uint8Array): Uint8Array {
    if (frame.length < 17 || frame[0] !== 0x00 || frame[5] !== 0x64 || frame[7] !== 0x64) {
      return frame;
    }
    const out = frame.slice();
    writeU32Le(out, 1, computeEvenCrc32c(frame.subarray(5)));
    return out;
  }

  static decode(buf: Uint8Array): RingPacket | null {
    if (buf.length < 15 || buf[0] !== 0x00) return null;
    if (buf.length >= 17 && buf[5] === 0x64 && buf[7] === 0x64) {
      const model = buf.slice(5);
      const declaredLength = readU16Le(model, 8);
      if (declaredLength === model.length) {
        const appCrc = RingProtocol.crc32(model);
        const firmwareCrc = computeEvenCrc32c(model);
        const variant = readU32Be(buf, 1) === appCrc
          ? 'app'
          : readU32Le(buf, 1) === firmwareCrc
            ? 'firmware'
            : null;
        const storedCrc32 = variant === 'firmware' ? firmwareCrc : appCrc;
        const storedCrc16 = readU16Le(model, 10);
        const zeroed = model.slice();
        zeroed[10] = 0;
        zeroed[11] = 0;
        const calcCrc16 = RingProtocol.crc16(zeroed);
        if (variant !== null && storedCrc16 === calcCrc16) {
          const moduleWire = model[1]!;
          const cmdWire = model[6]!;
          const subWire = model[7]!;
          const moduleOrdinal = moduleWire - 1;
          let cmdOrdinal = -1;
          if (cmdWire <= 7) {
            cmdOrdinal = cmdWire;
          } else if (cmdWire === 8) {
            if (moduleOrdinal === RingV2.MOD_HEALTH) cmdOrdinal = RingV2.CMD_VIVO;
            else if (moduleOrdinal === RingV2.MOD_SPORT) cmdOrdinal = RingV2.CMD_SPORT_RUN_DATA;
          } else if (cmdWire === 9) {
            if (moduleOrdinal === RingV2.MOD_SPORT) cmdOrdinal = RingV2.CMD_SPORT_STATE;
          }
          return {
            seqGroup: moduleWire,
            seq: readU16Le(model, 3),
            flags: model[5]!,
            cmd: cmdWire,
            sub: subWire,
            payload: model.slice(12),
            hash: buf.slice(1, 5),
            v2: true,
            module: moduleWire,
            cmdOrdinal,
            subOrdinal:
              cmdOrdinal >= 0 ? RingV2.subOrdinal(cmdOrdinal, subWire) ?? -1 : -1,
            status: model[5]!,
            version: model[0]!,
            moduleVersion: model[2]!,
            declaredLength,
            crc16: storedCrc16,
            crc32: storedCrc32,
            crc16Ok: true,
            crc32Ok: true,
            variant,
          };
        }
      }
    }

    if (buf.length < 15) return null;
    if (buf[5] !== 0x64 || buf[7] !== 0x64) return null;
    return {
      seqGroup: buf[6]!,
      seq: buf[8]!,
      flags: (buf[9]! << 8) | buf[10]!,
      cmd: buf[12]!,
      sub: buf[13]!,
      payload: buf.slice(15),
      hash: buf.slice(1, 5),
      v2: false,
      module: 0,
      cmdOrdinal: -1,
      subOrdinal: -1,
      status: 0,
      version: 0,
      moduleVersion: 0,
      declaredLength: 0,
      crc16: 0,
      crc32: 0,
      crc16Ok: true,
      crc32Ok: true,
      variant: null,
    };
  }

  static pairAuthInit(seq: number, payload: Uint8Array = Uint8Array.of(0x01)): Uint8Array {
    return RingProtocol.encodeV2(
      seq,
      RingV2.MOD_SYSTEM,
      RingV2.CMD_SYSTEM,
      RingV2.SUB_PAIR_AUTH,
      payload,
      0,
    );
  }

  static config1Get(seq: number): Uint8Array {
    return RingProtocol.encodeV2(
      seq,
      RingV2.MOD_SYSTEM,
      RingV2.CMD_SYSTEM,
      RingV2.SUB_HEALTH_SETTINGS_STATUS,
      EMPTY,
      0,
    );
  }

  static config2Get(seq: number): Uint8Array {
    return RingProtocol.encodeV2(
      seq,
      RingV2.MOD_SYSTEM,
      RingV2.CMD_SYSTEM,
      RingV2.SUB_SYSTEM_SETTINGS_STATUS,
      EMPTY,
      0,
    );
  }

  static timeSync(seq: number, unixSec: number, timezoneHours: number): Uint8Array {
    if (!Number.isInteger(timezoneHours)) {
      throw new RangeError('timezoneHours must be an integer');
    }
    const payload = new Uint8Array(12);
    writeU16Le(payload, 0, timezoneHours);
    writeU32Le(payload, 2, unixSec);
    return RingProtocol.encodeV2(
      seq,
      RingV2.MOD_SYSTEM,
      RingV2.CMD_SYSTEM,
      RingV2.SUB_SYSTEM_TIME,
      payload,
      RingV2.STATUS_METHOD_SET,
    );
  }

  static hrvInit(seq: number): Uint8Array {
    return RingProtocol.encodeV2(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_HRV,
      RingV2.SUB_HRV_TEST_OPEN,
      EMPTY,
      // Firmware 2.5.0.0005 ignores a test start without the SET method.
      RingV2.STATUS_METHOD_SET,
    );
  }

  static linkToGlasses(
    rightGlassesMac: string,
    leftGlassesMac: string,
    seq: number,
  ): Uint8Array {
    const right = RingProtocol.macBytesReversedOrNull(rightGlassesMac);
    if (right === null) throw new Error(`invalid right MAC: ${rightGlassesMac}`);
    const left = RingProtocol.macBytesReversedOrNull(leftGlassesMac);
    if (left === null) throw new Error(`invalid left MAC: ${leftGlassesMac}`);
    const payload = new Uint8Array(right.length + left.length);
    payload.set(right, 0);
    payload.set(left, right.length);
    return RingProtocol.encodeV2Raw(seq, 1, 0, 10, payload, 0);
  }

  static algoKeyRequest(seq: number): Uint8Array {
    return RingProtocol.encodeV2(
      seq,
      RingV2.MOD_SYSTEM,
      RingV2.CMD_SYSTEM,
      RingV2.SUB_GET_ALGO_KEY_STATUS,
      EMPTY,
      0,
    );
  }

  static isValidGoMorePKey(pkey: string): boolean {
    return (
      pkey.length === RingProtocol.GOMORE_PKEY_LENGTH &&
      encodeUtf8(pkey).length === RingProtocol.GOMORE_PKEY_LENGTH
    );
  }

  static isAckOk(status: number): boolean {
    return (status & 0x01) !== 0 && ((status >>> 2) & 0x03) === 0;
  }

  static algoKeySet(seq: number, pkey: string): Uint8Array;
  static algoKeySet(seq: number, key: Uint8Array): Uint8Array;
  static algoKeySet(seq: number, key: string | Uint8Array): Uint8Array {
    if (typeof key === 'string') {
      if (key.length === 0 || key.length > 255) {
        throw new Error('pkey String.length must be 1..255');
      }
      const bytes = encodeUtf8(key);
      if (bytes.length > 0xffff) {
        throw new Error('pkey UTF-8 length too long');
      }
      const payload = new Uint8Array(1 + bytes.length);
      payload[0] = key.length & 0xff;
      payload.set(bytes, 1);
      return RingProtocol.encodeV2(
        seq,
        RingV2.MOD_SYSTEM,
        RingV2.CMD_SYSTEM,
        RingV2.SUB_SET_ALGO_KEY,
        payload,
        RingV2.STATUS_METHOD_SET,
      );
    }
    if (key.length === 0 || key.length > 255) {
      throw new Error('pkey byte length must be 1..255');
    }
    const payload = new Uint8Array(1 + key.length);
    payload[0] = key.length & 0xff;
    payload.set(key, 1);
    return RingProtocol.encodeV2(
      seq,
      RingV2.MOD_SYSTEM,
      RingV2.CMD_SYSTEM,
      RingV2.SUB_SET_ALGO_KEY,
      payload,
      RingV2.STATUS_METHOD_SET,
    );
  }

  static buildCommand(
    seq: number,
    moduleOrdinal: number,
    cmdOrdinal: number,
    subOrdinal: number,
    payload: Uint8Array = EMPTY,
    setMethod = false,
    ackType = false,
  ): Uint8Array {
    return RingProtocol.encodeV2(
      seq,
      moduleOrdinal,
      cmdOrdinal,
      subOrdinal,
      payload,
      (ackType ? RingV2.STATUS_ACK_TYPE : 0) | (setMethod ? RingV2.STATUS_METHOD_SET : 0),
    );
  }

  static parseGetAlgoKey(packet: RingPacket): RingGetAlgoKey | null {
    if (
      !packet.v2 ||
      packet.cmdOrdinal !== RingV2.CMD_SYSTEM ||
      packet.subOrdinal !== RingV2.SUB_GET_ALGO_KEY_STATUS
    ) {
      return null;
    }
    if (packet.payload.length === 0) return null;
    const status = packet.payload[0]!;
    const prefixByte = packet.payload.length > 1 ? packet.payload[1]! : 0;
    const raw = packet.payload.length > 2 ? packet.payload.slice(2) : EMPTY;
    const uuid = decodePaddedText(raw);
    return { status, uuid, prefixByte };
  }

  static encodeHealthSettingsStatus(unixSec: number, enable: boolean): Uint8Array {
    const payload = new Uint8Array(24);
    writeU32Le(payload, 0, unixSec);
    payload[4] = enable ? 1 : 0;
    return payload;
  }

  static encodeSystemSettingsStatus(
    unixSec: number,
    swType: number,
    swStatus: number,
    swReserved: Uint8Array = new Uint8Array(6),
  ): Uint8Array {
    if (swReserved.length !== 6) {
      throw new Error('swReserved must be 6 bytes');
    }
    const payload = new Uint8Array(24);
    writeU32Le(payload, 0, unixSec);
    payload[4] = swType & 0xff;
    payload[5] = swStatus & 0xff;
    payload.set(swReserved, 6);
    return payload;
  }

  static describeHealthSettingsStatus(hex: string): string {
    const bytes = decodeHex(hex);
    if (bytes === null) return hex;
    if (bytes.length < 5) return `raw=${hex.slice(0, 26)}`;
    const timestamp = readU32Le(bytes, 0);
    const enable = bytes[4]!;
    return `settings_time=${timestamp} health_enable=${enable} size=${bytes.length}B`;
  }

  static describeSystemSettingsStatus(hex: string): string {
    const bytes = decodeHex(hex);
    if (bytes === null) return hex;
    if (bytes.length < 6) return `raw=${hex.slice(0, 26)}`;
    const timestamp = readU32Le(bytes, 0);
    const swType = bytes[4]!;
    const swStatus = bytes[5]!;
    return `settings_time=${timestamp} sw_type=${swType} sw_status=${swStatus} size=${bytes.length}B`;
  }

  static describeConfigBlob(hex: string): string {
    const bytes = decodeHex(hex);
    if (bytes === null) return hex;
    if (bytes.length < 4) return `raw=${hex.slice(0, 26)}`;
    const payload = bytes.length > 2 ? bytes.slice(2) : bytes;
    const cfg = payload.length > 2 ? payload[2]! : null;
    return `blob=${hex.slice(0, 40)}… cfg=${cfg ?? '-'}`;
  }

  static deleteRingInfo(seq: number, type = 0x02): Uint8Array {
    if (type !== 0x01 && type !== 0x02) {
      throw new Error('deleteRingInfo type must be 1 or 2');
    }
    return RingProtocol.encodeV2(
      seq,
      RingV2.MOD_SYSTEM,
      RingV2.CMD_SYSTEM,
      RingV2.SUB_DELETE_RING_INFO,
      Uint8Array.of(type),
      RingV2.STATUS_METHOD_SET,
    );
  }

  static macBytesOrNull(mac: string | null | undefined): Uint8Array | null {
    if (mac === null || mac === undefined) return null;
    const hex = mac.replace(/:/g, '').replace(/-/g, '');
    if (!/^[0-9a-fA-F]{12}$/.test(hex)) return null;
    const bytes = new Uint8Array(6);
    for (let index = 0; index < 6; index += 1) {
      bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    }
    return bytes;
  }

  static macBytesReversedOrNull(mac: string | null | undefined): Uint8Array | null {
    const bytes = RingProtocol.macBytesOrNull(mac);
    if (bytes === null) return null;
    bytes.reverse();
    return bytes;
  }

  static decodeFirmware(packet: RingPacket): RingFirmware | null {
    if (packet.v2) return null;
    if (packet.cmd !== RingCmd.FIRMWARE || packet.sub !== RingSub.FIRMWARE_RESPONSE) {
      return null;
    }
    if (packet.payload.length < 34) return null;
    const decodeField = (field: Uint8Array): string =>
      decodeUtf8(field)
        .replace(/\u0000+$/, '')
        .replace(/[\x00-\x1f]+/g, '');
    return {
      hw: decodeField(packet.payload.slice(2, 18)),
      sw: decodeField(packet.payload.slice(18, 34)),
    };
  }

  static decodeSerial(packet: RingPacket): string | null {
    if (packet.v2) return null;
    if (packet.cmd !== RingCmd.SERIAL || packet.sub !== RingSub.SERIAL_PUSH) {
      return null;
    }
    const ascii = decodeUtf8(packet.payload);
    return /[A-Z0-9]{15,}/.exec(ascii)?.[0] ?? null;
  }

  static tryDecodeHealthPush(packet: RingPacket): RingHealthPush | null {
    if (packet.v2) return null;
    if (packet.cmd !== RingCmd.HEART_RATE) return null;
    const payload = packet.payload;
    if (payload.length < 13) return null;
    if (payload[3] !== 0x10 || payload[4] !== 0xff) return null;
    const windowStart = readU32Le(payload, 5);
    const sample = readU32Le(payload, 9);
    let kind = 'other';
    if (packet.sub === RingSub.HEART_RATE_PUSH) kind = 'heartRate';
    else if (packet.sub === RingSub.ACTIVITY_PUSH) kind = 'activity';
    else if (packet.sub === RingSub.MULTI_PUSH) kind = 'multi';
    return {
      cmd: packet.cmd,
      sub: packet.sub,
      kind,
      flagByte: payload[2]!,
      windowStartUnix: windowStart,
      sampleUnix: sample,
      tail: payload.slice(13),
      payload,
    };
  }

  static decodeHeartRateGroups(tail: Uint8Array): Array<[number, number[]]> {
    const out: Array<[number, number[]]> = [];
    let index = 0;
    while (index + 3 < tail.length) {
      out.push([
        tail[index]!,
        [tail[index + 1]!, tail[index + 2]!, tail[index + 3]!],
      ]);
      index += 4;
    }
    return out;
  }

  static extractBpm(tail: Uint8Array): number | null {
    let latest: number | null = null;
    for (const [, values] of RingProtocol.decodeHeartRateGroups(tail)) {
      for (const value of values) {
        if (value >= 30 && value <= 220 && (latest === null || value > latest)) {
          latest = value;
        }
      }
    }
    return latest;
  }

  static decodeActivityTail(tail: Uint8Array): number[] {
    const out: number[] = [];
    let index = 0;
    while (index + 1 < tail.length) {
      out.push(tail[index]! | (tail[index + 1]! << 8));
      index += 2;
    }
    return out;
  }
}
