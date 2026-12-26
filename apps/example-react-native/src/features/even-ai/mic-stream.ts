import { G2MicCodec, encodeHex, sha256Hex } from '@hyperlapse122/odd-realities-protocol';

import {
  LC3_FRAMES_PER_PACKET,
  LC3_PCM_BYTES_PER_FRAME,
  type EvenLc3Api,
  type Lc3Failure,
  type Lc3FrameStatus,
} from '../../../modules/even-lc3/src/even-lc3';

const PCM_RING_CAPACITY_BYTES = 256 * 1024;
const RAW_PACKET_RING_CAPACITY = 64;
const ACCEPTED_PACKET_LENGTHS = new Set([200, 204, 205]);
const WAVEFORM_BUCKETS = 32;

export type MicDecoderState = 'unavailable' | 'idle' | 'open' | 'error' | 'closed';

export interface MicRawPacket {
  readonly marker: number | null;
  readonly seq: number | null;
  readonly length: number;
  readonly metadataLength: number;
  readonly metadataHex: string;
  readonly frameStatus: readonly Lc3FrameStatus[] | null;
  readonly data: Uint8Array;
  readonly metadata: Uint8Array;
  readonly receivedAtMs: number;
}

export interface MicStreamStats {
  readonly packets: number;
  readonly bytes: number;
  readonly lastSeq: number | null;
  readonly dropped: number;
  readonly resets: number;
  readonly lastMarker: number | null;
  readonly lastPacketLength: number | null;
  readonly lastRawHex: string;
  readonly lastAtMs: number | null;
  readonly metadataLength: number | null;
  readonly metadataHex: string;
  readonly pcmBytes: number;
  readonly pcmFrames: number;
  readonly pcmRingBytes: number;
  readonly pcmLastHex: string;
  readonly pcmError: string | null;
  readonly pcmSha256: string | null;
  readonly waveform: readonly number[];
  readonly decoder: MicDecoderState;
}

export interface MicStreamSnapshot {
  readonly pcm: Uint8Array;
  readonly pcmSha256: string | null;
  readonly rawPackets: readonly MicRawPacket[];
  readonly stats: MicStreamStats;
}

export interface MicPacketResult {
  readonly marker: number | null;
  readonly seq: number | null;
  readonly isResync: boolean;
  readonly droppedDelta: number;
  readonly rawLength: number;
  readonly metadata: Uint8Array;
  readonly frameStatus: readonly Lc3FrameStatus[] | null;
  readonly pcmBytes: number;
  readonly pcm: Uint8Array | null;
  readonly pcmError: string | null;
  readonly stats: MicStreamStats;
}

export function pcmWaveform(pcm: Uint8Array, buckets = WAVEFORM_BUCKETS): readonly number[] {
  if (pcm.length < 2 || buckets <= 0) return [];
  const sampleCount = Math.floor(pcm.length / 2);
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const perBucket = Math.max(1, Math.floor(sampleCount / buckets));
  const output: number[] = [];
  for (let bucket = 0; bucket < buckets; bucket += 1) {
    const start = bucket * perBucket;
    if (start >= sampleCount) break;
    const end = Math.min(sampleCount, start + perBucket);
    let peak = 0;
    for (let index = start; index < end; index += 1) {
      const amplitude = Math.min(1, Math.abs(view.getInt16(index * 2, true)) / 32768);
      if (amplitude > peak) peak = amplitude;
    }
    output.push(Number(peak.toFixed(3)));
  }
  return output;
}

function failure(code: Lc3Failure['code'], message: string): Lc3Failure {
  return { ok: false, code, message };
}

function failureText(result: Lc3Failure): string {
  return `${result.code}: ${result.message}`;
}

export class EvenMicStream {
  private readonly pcmRing: Uint8Array;
  private readonly rawCapacity: number;
  private readonly rawPackets: MicRawPacket[] = [];
  private pcmStart = 0;
  private pcmLength = 0;
  private handle: number | null = null;
  private decoderState: MicDecoderState;
  private closed = false;

  private packetCount = 0;
  private byteCount = 0;
  private lastSeq: number | null = null;
  private dropped = 0;
  private resets = 0;
  private lastMarker: number | null = null;
  private lastPacketLength: number | null = null;
  private lastRawHex = '';
  private lastAtMs: number | null = null;
  private metadataLength: number | null = null;
  private metadataHex = '';

  private pcmTotalBytes = 0;
  private pcmTotalFrames = 0;
  private pcmLastHex = '';
  private pcmError: string | null = null;
  private pcmSha256: string | null = null;
  private waveform: readonly number[] = [];

  constructor(
    private readonly decoder: EvenLc3Api,
    options: {
      readonly pcmCapacityBytes?: number;
      readonly rawCapacity?: number;
    } = {},
  ) {
    this.pcmRing = new Uint8Array(options.pcmCapacityBytes ?? PCM_RING_CAPACITY_BYTES);
    this.rawCapacity = options.rawCapacity ?? RAW_PACKET_RING_CAPACITY;
    this.decoderState = decoder.isSupported() ? 'idle' : 'unavailable';
  }

  private async ensureHandle(): Promise<{ ok: true; handle: number } | Lc3Failure> {
    if (!this.decoder.isSupported()) {
      this.decoderState = 'unavailable';
      return failure('module_unavailable', 'EvenLc3 native decoder unavailable');
    }
    if (this.handle !== null) return { ok: true, handle: this.handle };
    const opened = await this.decoder.open();
    if (!opened.ok) {
      this.decoderState = opened.code === 'module_unavailable' ? 'unavailable' : 'error';
      return opened;
    }
    this.handle = opened.handle;
    this.decoderState = 'open';
    return { ok: true, handle: opened.handle };
  }

  private clearPcmOutputs(): void {
    this.pcmStart = 0;
    this.pcmLength = 0;
    this.rawPackets.length = 0;
    this.pcmTotalBytes = 0;
    this.pcmTotalFrames = 0;
    this.pcmLastHex = '';
    this.pcmError = null;
    this.pcmSha256 = null;
    this.waveform = [];
  }

  private clearAll(): void {
    this.clearPcmOutputs();
    this.packetCount = 0;
    this.byteCount = 0;
    this.lastSeq = null;
    this.dropped = 0;
    this.resets = 0;
    this.lastMarker = null;
    this.lastPacketLength = null;
    this.lastRawHex = '';
    this.lastAtMs = null;
    this.metadataLength = null;
    this.metadataHex = '';
  }

  private appendPcm(pcm: Uint8Array): void {
    const capacity = this.pcmRing.length;
    if (pcm.length === 0 || capacity === 0) return;
    if (pcm.length >= capacity) {
      this.pcmRing.set(pcm.subarray(pcm.length - capacity));
      this.pcmStart = 0;
      this.pcmLength = capacity;
      return;
    }
    const writeAt = (this.pcmStart + this.pcmLength) % capacity;
    if (writeAt + pcm.length <= capacity) {
      this.pcmRing.set(pcm, writeAt);
    } else {
      const first = capacity - writeAt;
      this.pcmRing.set(pcm.subarray(0, first), writeAt);
      this.pcmRing.set(pcm.subarray(first), 0);
    }
    const total = this.pcmLength + pcm.length;
    if (total > capacity) {
      this.pcmStart = (this.pcmStart + (total - capacity)) % capacity;
      this.pcmLength = capacity;
    } else {
      this.pcmLength = total;
    }
  }

  readPcmRing(): Uint8Array {
    if (this.pcmLength === 0) return new Uint8Array(0);
    const output = new Uint8Array(this.pcmLength);
    const first = Math.min(this.pcmLength, this.pcmRing.length - this.pcmStart);
    output.set(this.pcmRing.subarray(this.pcmStart, this.pcmStart + first), 0);
    if (first < this.pcmLength) {
      output.set(this.pcmRing.subarray(0, this.pcmLength - first), first);
    }
    return output;
  }

  private pushRawPacket(packet: MicRawPacket): void {
    this.rawPackets.push(packet);
    if (this.rawPackets.length > this.rawCapacity) {
      this.rawPackets.splice(0, this.rawPackets.length - this.rawCapacity);
    }
  }

  async processPacket(data: Uint8Array, receivedAtMs: number): Promise<MicPacketResult | null> {
    if (this.closed || data.length < 2) return null;
    const markerByte = data[0]! & 0xff;
    const hasHeader = markerByte === 0xcc || markerByte === 0xcd;
    const seq = hasHeader ? data[1]! & 0xff : null;
    const isResync = markerByte === 0xcd;
    const previousSeq = isResync ? null : this.lastSeq;
    let droppedDelta = 0;
    if (seq !== null && previousSeq !== null) {
      const diff = (seq - ((previousSeq + 1) & 0xff)) & 0xff;
      if (diff >= 1 && diff <= 127) droppedDelta = diff;
    }
    if (isResync) this.resets += 1;
    this.dropped += droppedDelta;
    if (seq !== null) this.lastSeq = seq;
    else if (isResync) this.lastSeq = null;
    this.packetCount += 1;
    this.byteCount += data.length;
    this.lastMarker = markerByte;
    this.lastPacketLength = data.length;
    this.lastAtMs = receivedAtMs;
    this.lastRawHex = encodeHex(data.subarray(0, Math.min(data.length, 24)));

    const parsed = G2MicCodec.parse(data);
    const fallbackMetadata = parsed?.trailing.slice() ?? new Uint8Array(0);
    let metadata = fallbackMetadata;
    let frameStatus: readonly Lc3FrameStatus[] | null = null;
    let pcmBytes = 0;
    let pcm: Uint8Array | null = null;
    let pcmError: string | null = null;

    if (!ACCEPTED_PACKET_LENGTHS.has(data.length)) {
      pcmError = `invalid_length: packet ${data.length}B (expected 200, 204, or 205)`;
    } else {
      const opened = await this.ensureHandle();
      if (!opened.ok) {
        pcmError = failureText(opened);
      } else {
        const decoded = await this.decoder.decodePacket(opened.handle, data);
        if (!decoded.ok) {
          pcmError = failureText(decoded);
          if (decoded.code === 'invalid_handle' || decoded.code === 'closed_handle') {
            this.handle = null;
            this.decoderState = 'error';
          } else if (decoded.code === 'module_unavailable') {
            this.handle = null;
            this.decoderState = 'unavailable';
          }
        } else {
          metadata = decoded.metadata.slice();
          frameStatus = decoded.frameStatus;
          pcmBytes = decoded.pcmBytes;
          pcm = decoded.pcm;
          this.appendPcm(decoded.pcm);
          this.pcmTotalBytes += decoded.pcmBytes;
          this.pcmTotalFrames += decoded.frames;
          this.pcmLastHex = encodeHex(decoded.pcm.subarray(0, Math.min(decoded.pcm.length, 32)));
          this.pcmError = null;
          this.pcmSha256 = sha256Hex(decoded.pcm);
          this.waveform = pcmWaveform(decoded.pcm, WAVEFORM_BUCKETS);
          this.decoderState = 'open';
        }
      }
    }

    this.metadataLength = metadata.length;
    this.metadataHex = encodeHex(metadata);
    if (pcmError !== null) {
      this.pcmError = pcmError;
      this.pcmLastHex = '';
      this.pcmSha256 = null;
      this.waveform = [];
    }
    this.pushRawPacket({
      marker: markerByte,
      seq,
      length: data.length,
      metadataLength: metadata.length,
      metadataHex: encodeHex(metadata),
      frameStatus,
      data: data.slice(),
      metadata: metadata.slice(),
      receivedAtMs,
    });

    return {
      marker: markerByte,
      seq,
      isResync,
      droppedDelta,
      rawLength: data.length,
      metadata,
      frameStatus,
      pcmBytes,
      pcm,
      pcmError,
      stats: this.stats(),
    };
  }

  stats(): MicStreamStats {
    return {
      packets: this.packetCount,
      bytes: this.byteCount,
      lastSeq: this.lastSeq,
      dropped: this.dropped,
      resets: this.resets,
      lastMarker: this.lastMarker,
      lastPacketLength: this.lastPacketLength,
      lastRawHex: this.lastRawHex,
      lastAtMs: this.lastAtMs,
      metadataLength: this.metadataLength,
      metadataHex: this.metadataHex,
      pcmBytes: this.pcmTotalBytes,
      pcmFrames: this.pcmTotalFrames,
      pcmRingBytes: this.pcmLength,
      pcmLastHex: this.pcmLastHex,
      pcmError: this.pcmError,
      pcmSha256: this.pcmSha256,
      waveform: this.waveform,
      decoder: this.decoderState,
    };
  }

  snapshot(): MicStreamSnapshot {
    const pcm = this.readPcmRing();
    return {
      pcm,
      pcmSha256: pcm.length > 0 ? sha256Hex(pcm) : null,
      rawPackets: this.rawPackets.map((packet) => ({
        ...packet,
        data: packet.data.slice(),
        metadata: packet.metadata.slice(),
      })),
      stats: this.stats(),
    };
  }

  private async closeHandle(): Promise<string | null> {
    const handle = this.handle;
    this.handle = null;
    if (handle === null) return null;
    const result = await this.decoder.close(handle);
    if (!result.ok) {
      this.pcmError = failureText(result);
      return failureText(result);
    }
    return null;
  }

  async reset(): Promise<string | null> {
    const failureMessage = await this.closeHandle();
    this.clearPcmOutputs();
    this.pcmError = null;
    if (!this.closed) {
      this.decoderState = this.decoder.isSupported() ? 'idle' : 'unavailable';
    }
    return failureMessage;
  }

  async endSession(): Promise<string | null> {
    const failureMessage = await this.closeHandle();
    this.lastSeq = null;
    if (!this.closed) {
      this.decoderState = this.decoder.isSupported() ? 'idle' : 'unavailable';
    }
    return failureMessage;
  }

  async close(): Promise<string | null> {
    const failureMessage = await this.closeHandle();
    this.closed = true;
    this.clearAll();
    this.decoderState = 'closed';
    return failureMessage;
  }
}

export const MIC_STREAM_CONSTANTS = Object.freeze({
  pcmRingCapacityBytes: PCM_RING_CAPACITY_BYTES,
  rawPacketRingCapacity: RAW_PACKET_RING_CAPACITY,
  framesPerPacket: LC3_FRAMES_PER_PACKET,
  pcmBytesPerFrame: LC3_PCM_BYTES_PER_FRAME,
});
