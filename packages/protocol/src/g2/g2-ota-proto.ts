import { Crc16 } from './crc16.js';

/**
 * G2 BLE OTA wire envelope for the webflasher-compatible OTA path.
 *
 * Header is 8 bytes [0xAA, 0x21, seq, chunkLen, totalFragments, fragIndex, sid, 0x00]
 * with the CRC-16/CCITT-FALSE appended inside the body before chunking. Fragments
 * are rigid 232-byte splits, and the body CRC is only on the last fragment.
 */

export interface OtaAck {
  sequence: number;
  sid: number;
  flag: number;
  opcode: number;
  status: number;
}

export const G2OtaProto = {
  DATA_SERVICE: '00002760-08c2-11e1-9073-0e8ac72e1001',
  DATA_WRITE: '00002760-08c2-11e1-9073-0e8ac72e0001',
  DATA_NOTIFY: '00002760-08c2-11e1-9073-0e8ac72e0002',
  CTRL_SERVICE: '00002760-08c2-11e1-9073-0e8ac72e5450',
  CTRL_WRITE: '00002760-08c2-11e1-9073-0e8ac72e5401',
  CTRL_NOTIFY: '00002760-08c2-11e1-9073-0e8ac72e5402',

  SID_CONTROL: 0xc0,
  SID_BLOCK: 0xc1,
  SID_HEARTBEAT: 0x80,
  BLOCK_BYTES: 4096,
  FRAG_BYTES: 232,

  Op: {
    BEGIN: 0x00,
    FILE_CHECK: 0x01,
    BLOCK: 0x02,
    END: 0x03,
  },

  Status: {
    SUCCESS: 0,
    HEADER_ERR: 1,
    PATH_ERR: 2,
    CRC_ERR: 3,
    TIMEOUT: 4,
    NO_RESOURCES: 5,
    FLASH_WRITE_ERR: 6,
    CHECK_FAIL: 7,
    UPDATING: 8,
    SYS_RESTART: 9,
    FAIL: 10,
    label(code: number): string {
      switch (code) {
        case 0:
          return 'SUCCESS';
        case 1:
          return 'HEADER_ERR';
        case 2:
          return 'PATH_ERR';
        case 3:
          return 'CRC_ERR';
        case 4:
          return 'TIMEOUT';
        case 5:
          return 'NO_RESOURCES';
        case 6:
          return 'FLASH_WRITE_ERR';
        case 7:
          return 'CHECK_FAIL';
        case 8:
          return 'UPDATING';
        case 9:
          return 'SYS_RESTART';
        case 10:
          return 'FAIL';
        default:
          return `UNKNOWN(${code})`;
      }
    },
  },

  END_OK: new Set([0, 8, 9]),

  /** Builds OTA AA frames for a payload; seq is shared by all fragments of this body. */
  envelope(sid: number, payload: Uint8Array, seq: number): Uint8Array[] {
    const crc = Crc16.compute(payload);
    const body = new Uint8Array(payload.length + 2);
    body.set(payload);
    body[payload.length] = crc & 0xff;
    body[payload.length + 1] = (crc >>> 8) & 0xff;
    const total = Math.max(1, Math.ceil(body.length / G2OtaProto.FRAG_BYTES));
    const frames: Uint8Array[] = [];
    for (let index = 0; index < total; index += 1) {
      const start = index * G2OtaProto.FRAG_BYTES;
      const end = Math.min(start + G2OtaProto.FRAG_BYTES, body.length);
      const chunk = body.subarray(start, end);
      const frame = new Uint8Array(8 + chunk.length);
      frame[0] = 0xaa;
      frame[1] = 0x21;
      frame[2] = seq & 0xff;
      frame[3] = chunk.length;
      frame[4] = total;
      frame[5] = index + 1;
      frame[6] = sid & 0xff;
      frame[7] = 0x00;
      frame.set(chunk, 8);
      frames.push(frame);
    }
    return frames;
  },

  control(opcode: number, data: Uint8Array, seq: number): Uint8Array[] {
    const payload = new Uint8Array(1 + data.length);
    payload[0] = opcode & 0xff;
    payload.set(data, 1);
    return G2OtaProto.envelope(G2OtaProto.SID_CONTROL, payload, seq);
  },

  begin(seq: number): Uint8Array[] {
    return G2OtaProto.control(G2OtaProto.Op.BEGIN, new Uint8Array(0), seq);
  },

  fileCheck(header: Uint8Array, seq: number): Uint8Array[] {
    if (header.length !== 128) {
      throw new RangeError('component header must be 128 bytes');
    }
    return G2OtaProto.control(G2OtaProto.Op.FILE_CHECK, header, seq);
  },

  end(seq: number): Uint8Array[] {
    return G2OtaProto.control(G2OtaProto.Op.END, new Uint8Array(0), seq);
  },

  /** Marker on 0xC0 followed by block data on 0xC1, both sharing one seq. */
  block(block: Uint8Array, seq: number): Uint8Array[] {
    return [
      ...G2OtaProto.control(G2OtaProto.Op.BLOCK, new Uint8Array(0), seq),
      ...G2OtaProto.envelope(G2OtaProto.SID_BLOCK, block, seq),
    ];
  },

  /** Heartbeat frame on sid 0x80, payload 08 0e 10 26 6a 00. */
  heartbeat(seq: number): Uint8Array[] {
    return G2OtaProto.envelope(
      G2OtaProto.SID_HEARTBEAT,
      Uint8Array.of(0x08, 0x0e, 0x10, 0x26, 0x6a, 0x00),
      seq,
    );
  },

  parseAck(frame: Uint8Array): OtaAck | null {
    if (frame.length < 10) return null;
    if ((frame[0]! & 0xff) !== 0xaa || (frame[1]! & 0xff) !== 0x12) return null;
    const payloadLength = (frame[3]! & 0xff) - 2;
    if (payloadLength < 2 || 8 + 2 > frame.length) return null;
    return {
      sequence: frame[2]! & 0xff,
      sid: frame[6]! & 0xff,
      flag: frame[7]! & 0xff,
      opcode: frame[8]! & 0xff,
      status: frame[9]! & 0xff,
    };
  },
};
