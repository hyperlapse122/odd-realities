import { readU32Le } from '../byte/bytes.js';
import { computeCrc32 } from '../byte/crc32.js';

export interface DfuResponse {
  readonly op: number;
  readonly status: number;
  readonly payload: Uint8Array;
  readonly ok: boolean;
}

export interface DfuSelectResult {
  readonly maxSize: number;
  readonly offset: number;
  readonly crc: number;
}

export const DfuOp = {
  CREATE: 0x01,
  SET_PRN: 0x02,
  CALC_CRC: 0x03,
  EXECUTE: 0x04,
  REQUEST_RECEIPT: 0x05,
  SELECT: 0x06,
} as const;

export const DfuObjType = {
  COMMAND: 0x01,
  DATA: 0x02,
} as const;

export class R1DfuProto {
  private constructor() {}

  /** Known archived release. Hash pins identify bytes, not the firmware signer. */
  static readonly PREVIOUS = Object.freeze({
    VERSION: '2.5.0.0005',
    ARCHIVE_SHA256: '8f54bee3ae7eea0b3a442dd59201eedf07262a17e54130fa4e018f4cad94a0e8',
    APPLICATION_SHA256: '2cb544e05413dec300f1b6e490af722c7e68c9b308ba085dc6353b1344a7bc1c',
    APPLICATION_SIZE: 619_252,
    DAT_SHA256: '266029c48a43382f7ccbe3a6ee07683aed2164f3a198ceaa966d96fb0c26a0d1',
    DAT_SIZE: 141,
  });
  static readonly VERSION = '2.5.1.0007';
  static readonly ARCHIVE_SHA256 =
    '488a941ab47afc04d63863e26285fc62a02e1f566a9c62b4b42c2cc2fe0435a6';
  static readonly APPLICATION_SHA256 =
    'd3363ee5573ccd69204643229b06c0b6ecf7a0fd55f5dc8f4b2b5e0fc029d43c';
  static readonly APPLICATION_SIZE = 624_852;
  static readonly DAT_SHA256 =
    '9dc8c79fdfb6ecd3d1dbad937b72a35f9b13cf60ae527440efe269a264e7eeae';
  static readonly DAT_SIZE = 141;
  static readonly PACKET_BYTES = 20;
  static readonly PRN_INTERVAL = 12;
  static readonly FIRST_DATA_OBJECT_SETTLE_MS = 400;
  static readonly OBJECT_RETRY_SETTLE_MS = 150;
  static readonly OBJECT_ATTEMPTS = 3;
  static readonly RESPONSE_TIMEOUT_MS = 10_000;

  static readonly DFU_SERVICE = '0000fe59-0000-1000-8000-00805f9b34fb';
  static readonly DFU_CONTROL = '8ec90001-f315-4f60-9fb8-838830daea50';
  static readonly DFU_PACKET = '8ec90002-f315-4f60-9fb8-838830daea50';
  static readonly DFU_BUTTONLESS = '8ec90003-f315-4f60-9fb8-838830daea50';

  static readonly Op = DfuOp;
  static readonly ObjType = DfuObjType;
  static readonly RESPONSE_CODE = 0x60;
  static readonly STATUS_SUCCESS = 0x01;

  static crc32(data: Uint8Array, length: number = data.length): number {
    return computeCrc32(data, 0, length);
  }

  static createObjectPayload(type: number, size: number): Uint8Array {
    return Uint8Array.of(
      DfuOp.CREATE,
      type & 0xff,
      size & 0xff,
      (size >>> 8) & 0xff,
      (size >>> 16) & 0xff,
      (size >>> 24) & 0xff,
    );
  }

  static setPrnPayload(interval: number): Uint8Array {
    return Uint8Array.of(
      DfuOp.SET_PRN,
      interval & 0xff,
      (interval >>> 8) & 0xff,
    );
  }

  static selectPayload(type: number): Uint8Array {
    return Uint8Array.of(DfuOp.SELECT, type & 0xff);
  }

  static calcCrcPayload(): Uint8Array {
    return Uint8Array.of(DfuOp.CALC_CRC);
  }

  static executePayload(): Uint8Array {
    return Uint8Array.of(DfuOp.EXECUTE);
  }

  static enterBootloaderPayload(): Uint8Array {
    return Uint8Array.of(0x01);
  }

  static parseResponse(bytes: Uint8Array): DfuResponse | null {
    if (bytes.length < 3 || bytes[0] !== R1DfuProto.RESPONSE_CODE) return null;
    const op = bytes[1]!;
    const status = bytes[2]!;
    return {
      op,
      status,
      payload: bytes.length > 3 ? bytes.slice(3) : new Uint8Array(0),
      ok: status === R1DfuProto.STATUS_SUCCESS,
    };
  }

  static parseSelectResult(response: DfuResponse): DfuSelectResult | null {
    if (
      !response.ok ||
      response.op !== DfuOp.SELECT ||
      response.payload.length < 12
    ) {
      return null;
    }
    return {
      maxSize: readU32Le(response.payload, 0) | 0,
      offset: readU32Le(response.payload, 4) | 0,
      crc: readU32Le(response.payload, 8),
    };
  }

  static parseCalcCrcResult(response: DfuResponse): [number, number] | null {
    if (!response.ok || response.op !== DfuOp.CALC_CRC || response.payload.length < 8) {
      return null;
    }
    return [readU32Le(response.payload, 0) | 0, readU32Le(response.payload, 4)];
  }

  static parseReceipt(response: DfuResponse): [number, number] | null {
    if (!response.ok || response.payload.length < 8) return null;
    return [readU32Le(response.payload, 0) | 0, readU32Le(response.payload, 4)];
  }

  static packets(
    data: Uint8Array,
    start = 0,
    end = data.length,
  ): Uint8Array[] {
    const out: Uint8Array[] = [];
    let offset = start;
    while (offset < end) {
      const size = Math.min(R1DfuProto.PACKET_BYTES, end - offset);
      out.push(data.slice(offset, offset + size));
      offset += size;
    }
    return out;
  }
}
