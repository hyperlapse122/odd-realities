import {
  LC3_STREAM_BYTES,
  isLc3PacketLength,
  type EvenLc3Api,
  type Lc3CloseResult,
  type Lc3DecodeResult,
} from './even-lc3.js';

export type MicDecoderState = 'unavailable' | 'idle' | 'open' | 'error' | 'closed';

export interface G2MicStreamState {
  readonly decoder: MicDecoderState;
  readonly lastSeq: number | null;
  readonly dropped: number;
  readonly resets: number;
}

export interface G2MicPacketResult {
  readonly marker: number;
  readonly seq: number | null;
  readonly isResync: boolean;
  readonly droppedDelta: number;
  readonly metadata: Uint8Array;
  readonly decoded: Lc3DecodeResult;
}

/** Decodes G2 microphone notifications in submission order using one lazily opened handle. */
export class G2MicStreamDecoder {
  private pending: Promise<void> = Promise.resolve();
  private handle: number | null = null;
  private decoderState: MicDecoderState;
  private lastSeq: number | null = null;
  private dropped = 0;
  private resets = 0;

  constructor(private readonly decoder: EvenLc3Api) {
    this.decoderState = decoder.isSupported() ? 'idle' : 'unavailable';
  }

  state(): G2MicStreamState {
    return {
      decoder: this.decoderState,
      lastSeq: this.lastSeq,
      dropped: this.dropped,
      resets: this.resets,
    };
  }

  processPacket(data: Uint8Array): Promise<G2MicPacketResult | null> {
    const packet = new Uint8Array(data);
    return this.enqueue(async () => {
      const marker = packet[0];
      const sequence = packet[1];
      if (this.decoderState === 'closed' || marker === undefined || sequence === undefined) return null;
      const isResync = packet.length !== 205 && marker === 0xcd;
      const seq = packet.length === 205 ? packet[204]! : marker === 0xcc || isResync ? sequence : null;
      let droppedDelta = 0;
      if (!isResync && seq !== null && this.lastSeq !== null) {
        const gap = (seq - this.lastSeq - 1) & 0xff;
        if (gap <= 127) {
          droppedDelta = gap;
          this.lastSeq = seq;
        }
      } else if (seq !== null) {
        this.lastSeq = seq;
      }
      if (isResync) this.resets += 1;
      this.dropped += droppedDelta;

      const decoded = await this.decode(packet);
      return {
        marker,
        seq,
        isResync,
        droppedDelta,
        metadata: decoded.ok ? decoded.metadata : packet.slice(LC3_STREAM_BYTES),
        decoded,
      };
    });
  }

  /** Releases the handle so the next packet starts with a fresh codec state. */
  reset(): Promise<Lc3CloseResult> {
    return this.enqueue(() => this.releaseHandle());
  }

  /** Releases the handle and starts sequence tracking anew on the next packet. */
  endSession(): Promise<Lc3CloseResult> {
    return this.enqueue(async () => {
      const result = await this.releaseHandle();
      this.lastSeq = null;
      return result;
    });
  }

  /** Releases the handle and permanently closes this stream. */
  close(): Promise<Lc3CloseResult> {
    return this.enqueue(async () => {
      const result = await this.releaseHandle();
      this.decoderState = 'closed';
      this.lastSeq = null;
      this.dropped = 0;
      this.resets = 0;
      return result;
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  private async decode(packet: Uint8Array): Promise<Lc3DecodeResult> {
    if (!isLc3PacketLength(packet.length)) {
      return { ok: false, code: 'invalid_length', message: `packet ${packet.length}B (expected 200, 204, or 205)` };
    }
    if (!this.decoder.isSupported()) {
      this.decoderState = 'unavailable';
      return { ok: false, code: 'module_unavailable', message: 'EvenLc3 native decoder unavailable' };
    }
    if (this.handle === null) {
      const opened = await this.decoder.open();
      if (!opened.ok) {
        this.decoderState = opened.code === 'module_unavailable' ? 'unavailable' : 'error';
        return opened;
      }
      this.handle = opened.handle;
      this.decoderState = 'open';
    }
    const decoded = await this.decoder.decodePacket(this.handle, packet);
    if (decoded.ok) {
      this.decoderState = 'open';
    } else if (decoded.code === 'invalid_handle' || decoded.code === 'closed_handle') {
      this.handle = null;
      this.decoderState = 'error';
    } else if (decoded.code === 'module_unavailable') {
      this.handle = null;
      this.decoderState = 'unavailable';
    }
    return decoded;
  }

  private async releaseHandle(): Promise<Lc3CloseResult> {
    if (this.decoderState === 'closed') return { ok: true };
    const handle = this.handle;
    this.handle = null;
    const result = handle === null ? { ok: true as const } : await this.decoder.close(handle);
    this.decoderState = this.decoder.isSupported() ? 'idle' : 'unavailable';
    return result;
  }
}
