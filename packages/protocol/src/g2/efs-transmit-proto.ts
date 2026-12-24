import { computeEvenCrc32c } from '../byte/crc32.js';
import { isKotlinBlank } from './codec-helpers.js';

export const EfsFileType = {
  NOTIFICATION_JSON_WHITELIST: 0,
  ANDROID_MSG_JSON_NOTIFICATION: 1,
  TRACEPOINT_FILE: 3,
  OTHER_FILE: 170,
};

export const EfsSendCid = {
  SEND_START: 0,
  SEND_DATA: 1,
  SEND_RESULT_CHECK: 2,
};

export const EfsExportCid = {
  EXPORT_START: 0,
  EXPORT_DATA: 1,
  EXPORT_RESULT_CHECK: 2,
  EXPORT_CANCEL: 3,
};

export const EfsRsp = {
  SUCCESS: 0,
  START_ERR: 1,
  DATA_CRC_ERR: 2,
  FLASH_WRITE_ERR: 3,
  TIMEOUT: 4,
  NO_RESOURCES: 5,
  RESULT_CHECK_FAIL: 6,
  FAIL: 7,
  CANCEL: 8,
  label(code: number): string {
    switch (code) {
      case 0:
        return 'SUCCESS';
      case 1:
        return 'START_ERR';
      case 2:
        return 'DATA_CRC_ERR';
      case 3:
        return 'FLASH_WRITE_ERR';
      case 4:
        return 'TIMEOUT';
      case 5:
        return 'NO_RESOURCES';
      case 6:
        return 'RESULT_CHECK_FAIL';
      case 7:
        return 'FAIL';
      case 8:
        return 'CANCEL';
      default:
        return `UNKNOWN(${code})`;
    }
  },
};

export interface FileResponse {
  cid: number;
  rsp: number;
  extra: Uint8Array;
  readonly ok: boolean;
}

function putU32LE(buffer: Uint8Array, offset: number, value: number): void {
  const bits = value >>> 0;
  buffer[offset] = bits & 0xff;
  buffer[offset + 1] = (bits >>> 8) & 0xff;
  buffer[offset + 2] = (bits >>> 16) & 0xff;
  buffer[offset + 3] = (bits >>> 24) & 0xff;
}

function encodeAscii(value: string): Uint8Array {
  const characters = [...value];
  const bytes = new Uint8Array(characters.length);
  for (let index = 0; index < characters.length; index += 1) {
    const code = characters[index]!.codePointAt(0)!;
    bytes[index] = code < 0x80 ? code : 0x3f;
  }
  return bytes;
}

function response(cid: number, rsp: number, extra: Uint8Array): FileResponse {
  return { cid, rsp, extra, ok: rsp === EfsRsp.SUCCESS };
}

export class EfsTransmitProto {
  private constructor() {}

  static readonly FileType = EfsFileType;
  static readonly SendCid = EfsSendCid;
  static readonly ExportCid = EfsExportCid;
  static readonly Rsp = EfsRsp;
  static readonly SEND_CHUNK_SIZE = 4096;
  static readonly NOTIFICATION_FILE_PATH = 'user/notify_whitelist.json';

  static pathFor(fileType: number, explicitPath: string | null = null): string {
    if (explicitPath !== null && !isKotlinBlank(explicitPath)) return explicitPath;
    if (
      fileType === EfsFileType.NOTIFICATION_JSON_WHITELIST ||
      fileType === EfsFileType.ANDROID_MSG_JSON_NOTIFICATION
    ) {
      return EfsTransmitProto.NOTIFICATION_FILE_PATH;
    }
    return EfsTransmitProto.NOTIFICATION_FILE_PATH;
  }

  /** The CRC-32C the firmware checks a received file with. */
  static crc(data: Uint8Array): number {
    return computeEvenCrc32c(data);
  }

  static buildStartPayload(
    fileType: number,
    data: Uint8Array,
    path: string = EfsTransmitProto.pathFor(fileType),
  ): Uint8Array {
    const out = new Uint8Array(93);
    out[0] = EfsSendCid.SEND_START;
    putU32LE(out, 1, fileType);
    putU32LE(out, 5, data.length);
    putU32LE(out, 9, EfsTransmitProto.crc(data));
    const pathBytes = encodeAscii(path);
    const copyLength = Math.min(pathBytes.length, 63);
    out.set(pathBytes.slice(0, copyLength), 13);
    return out;
  }

  static buildSendDataHeader(): Uint8Array {
    return Uint8Array.of(EfsSendCid.SEND_DATA);
  }

  static buildResultCheck(): Uint8Array {
    return Uint8Array.of(EfsSendCid.SEND_RESULT_CHECK);
  }

  static chunks(data: Uint8Array, chunkSize = EfsTransmitProto.SEND_CHUNK_SIZE): Uint8Array[] {
    if (chunkSize <= 0) throw new RangeError('chunkSize must be > 0');
    if (data.length === 0) return [];
    const out: Uint8Array[] = [];
    let offset = 0;
    while (offset < data.length) {
      const end = Math.min(offset + chunkSize, data.length);
      out.push(data.slice(offset, end));
      offset = end;
    }
    return out;
  }

  static buildExportStartPayload(cid: number, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(1 + data.length);
    out[0] = cid;
    out.set(data, 1);
    return out;
  }

  static parseSendResponse(payload: Uint8Array): FileResponse | null {
    if (payload.length < 2) return null;
    const cid = payload[0];
    const rsp = payload[1];
    if (cid === undefined || rsp === undefined) return null;
    return response(cid, rsp, new Uint8Array(0));
  }

  static parseExportResponse(payload: Uint8Array): FileResponse | null {
    if (payload.length < 2) return null;
    const cid = payload[0];
    const rsp = payload[1];
    if (cid === undefined || rsp === undefined) return null;
    const extra = payload.length > 2 ? payload.slice(2) : new Uint8Array(0);
    return response(cid, rsp, extra);
  }
}
