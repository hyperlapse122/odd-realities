import { compute as computeCrc } from './crc16.js';

export interface G2Packet {
  headId: number;
  sourceId: number;
  destinationId: number;
  syncId: number;
  packetLen: number;
  packetTotalNum: number;
  packetSerialNum: number;
  serviceId: number;
  notify: boolean;
  resultCode: number;
  syncBoth: boolean;
  version: number;
  payload: Uint8Array;
  crc: number | null;
}

export interface G2Message {
  serviceId: number;
  syncId: number;
  notify: boolean;
  resultCode: number;
  sourceId: number;
  destinationId: number;
  payload: Uint8Array;
  crcOk: boolean;
  packetCount: number;
}

interface PartialMessage {
  total: number;
  chunks: Map<number, Uint8Array>;
  lastCrc: number | null;
}

export class G2FrameCodec {
  static readonly MAGIC = 0xaa;
  static readonly HEADER_SIZE = 8;
  static readonly CRC_SIZE = 2;
  static readonly MAX_WIRE_PAYLOAD = 253;

  static encode(
    serviceId: number,
    payload: Uint8Array,
    syncId: number,
    syncBoth = true,
    sourceId = 1,
    destinationId = 2,
    mtu = 247,
    notify = false,
    resultCode = 0,
    version = 0,
  ): Uint8Array[] {
    if (payload.length === 0) return [];
    if (!Number.isInteger(mtu) || mtu < 23) throw new RangeError('MTU must be an integer of at least 23');
    const maxPayload = Math.min(mtu - 15, G2FrameCodec.MAX_WIRE_PAYLOAD);
    const threshold = Math.min(
      Math.max(2, Math.min(mtu - 17, G2FrameCodec.MAX_WIRE_PAYLOAD - G2FrameCodec.CRC_SIZE)),
      maxPayload,
    );
    const ranges: Array<{ start: number; end: number }> = [];
    let offset = 0;
    while (offset < payload.length) {
      const remaining = payload.length - offset;
      let size: number;
      if (remaining <= threshold) {
        size = remaining;
      } else {
        const candidate = Math.min(remaining - threshold, maxPayload);
        size = Math.min(Math.max(candidate, 2), maxPayload);
      }
      ranges.push({ start: offset, end: offset + size });
      if (ranges.length > 255) throw new RangeError('G2 payload requires more than 255 frames');
      offset += size;
    }

    const total = ranges.length;
    const crc = computeCrc(payload);
    const frames: Uint8Array[] = [];
    for (const [index, range] of ranges.entries()) {
      const serial = index + 1;
      const isLast = serial === total;
      const chunk = payload.slice(range.start, range.end);
      const packetLen = chunk.length + (isLast ? G2FrameCodec.CRC_SIZE : 0);
      const out = new Uint8Array(G2FrameCodec.HEADER_SIZE + packetLen);
      out[0] = G2FrameCodec.MAGIC;
      out[1] = ((destinationId & 0x0f) << 4) | (sourceId & 0x0f);
      out[2] = syncId & 0xff;
      out[3] = packetLen & 0xff;
      out[4] = total & 0xff;
      out[5] = serial & 0xff;
      out[6] = serviceId & 0xff;
      let flags = 0;
      if (notify) flags |= 0x01;
      flags |= (resultCode & 0x0f) << 1;
      if (syncBoth) flags |= 0x20;
      flags |= (version & 0x03) << 6;
      out[7] = flags;
      out.set(chunk, G2FrameCodec.HEADER_SIZE);
      if (isLast) {
        const at = G2FrameCodec.HEADER_SIZE + chunk.length;
        out[at] = crc & 0xff;
        out[at + 1] = (crc >>> 8) & 0xff;
      }
      frames.push(out);
    }
    return frames;
  }

  static decode(data: Uint8Array): G2Packet | null {
    if (data.length < G2FrameCodec.HEADER_SIZE) return null;
    const magic = data[0];
    if (magic === undefined || magic !== G2FrameCodec.MAGIC) return null;
    const b1 = data[1];
    const syncId = data[2];
    const packetLen = data[3];
    const total = data[4];
    const serial = data[5];
    const serviceId = data[6];
    const flags = data[7];
    if (
      b1 === undefined ||
      syncId === undefined ||
      packetLen === undefined ||
      total === undefined ||
      serial === undefined ||
      serviceId === undefined ||
      flags === undefined
    ) {
      return null;
    }
    if (total <= 0 || serial <= 0 || serial > total) return null;
    if (data.length < G2FrameCodec.HEADER_SIZE + packetLen) return null;
    const isLast = serial === total;
    let payloadLen: number;
    if (isLast) {
      if (packetLen < G2FrameCodec.CRC_SIZE) return null;
      payloadLen = packetLen - G2FrameCodec.CRC_SIZE;
    } else {
      payloadLen = packetLen;
    }
    const payload = data.slice(G2FrameCodec.HEADER_SIZE, G2FrameCodec.HEADER_SIZE + payloadLen);
    let crc: number | null = null;
    if (isLast) {
      const at = G2FrameCodec.HEADER_SIZE + payloadLen;
      const low = data[at];
      const high = data[at + 1];
      if (low === undefined || high === undefined) return null;
      crc = low | (high << 8);
    }
    return {
      headId: G2FrameCodec.MAGIC,
      sourceId: b1 & 0x0f,
      destinationId: (b1 >>> 4) & 0x0f,
      syncId,
      packetLen,
      packetTotalNum: total,
      packetSerialNum: serial,
      serviceId,
      notify: (flags & 0x01) !== 0,
      resultCode: (flags >>> 1) & 0x0f,
      syncBoth: (flags & 0x20) !== 0,
      version: (flags >>> 6) & 0x03,
      payload,
      crc,
    };
  }

  static encodeSingle(
    serviceId: number,
    payload: Uint8Array,
    syncId: number,
    syncBoth = true,
    mtu = 247,
  ): Uint8Array {
    const frames = G2FrameCodec.encode(serviceId, payload, syncId, syncBoth, 1, 2, mtu);
    if (frames.length > 1) throw new RangeError('Payload does not fit in a single G2 frame');
    const frame = frames[0];
    if (frame === undefined) {
      throw new Error('Cannot encode an empty payload as a single frame');
    }
    return frame;
  }
}

export class G2Reassembler {
  private readonly pending = new Map<string, PartialMessage>();
  private badFrameCount = 0;

  get droppedBadFrames(): number {
    return this.badFrameCount;
  }

  clear(): void {
    this.pending.clear();
  }

  feed(raw: Uint8Array): G2Message | null {
    const packet = G2FrameCodec.decode(raw);
    if (packet === null) {
      this.badFrameCount += 1;
      return null;
    }
    const key = `${packet.syncId}:${packet.serviceId}`;
    if (packet.packetTotalNum === 1) {
      const computed = computeCrc(packet.payload);
      return {
        serviceId: packet.serviceId,
        syncId: packet.syncId,
        notify: packet.notify,
        resultCode: packet.resultCode,
        sourceId: packet.sourceId,
        destinationId: packet.destinationId,
        payload: packet.payload,
        crcOk: packet.crc === computed,
        packetCount: 1,
      };
    }

    const existing = this.pending.get(key);
    let partial: PartialMessage;
    if (existing === undefined || existing.total !== packet.packetTotalNum) {
      partial = { total: packet.packetTotalNum, chunks: new Map(), lastCrc: null };
      this.pending.set(key, partial);
    } else {
      partial = existing;
    }
    partial.chunks.set(packet.packetSerialNum, packet.payload);
    if (packet.packetSerialNum === packet.packetTotalNum) partial.lastCrc = packet.crc;

    const lastCrc = partial.lastCrc;
    if (partial.chunks.size >= partial.total && lastCrc !== null) {
      this.pending.delete(key);
      const chunks: Uint8Array[] = [];
      let length = 0;
      for (let index = 1; index <= partial.total; index += 1) {
        const chunk = partial.chunks.get(index);
        if (chunk === undefined) return null;
        chunks.push(chunk);
        length += chunk.length;
      }
      const payload = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        payload.set(chunk, offset);
        offset += chunk.length;
      }
      const crcOk = computeCrc(payload) === lastCrc;
      return {
        serviceId: packet.serviceId,
        syncId: packet.syncId,
        notify: packet.notify,
        resultCode: packet.resultCode,
        sourceId: packet.sourceId,
        destinationId: packet.destinationId,
        payload,
        crcOk,
        packetCount: partial.total,
      };
    }
    return null;
  }
}
