import {
  G2FrameCodec,
  G2Reassembler,
  type G2Message,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import type { GattNotification, Outcome } from '../transport.js';
import { bytesToHex } from './redaction.js';
import type { ActiveLink, SessionHost } from './session-host.js';
import { failOutcome, okOutcome, roleTag } from './session-utils.js';
import type { ActiveRole } from './types.js';

const G2_CONTROL_WRITE = GATT_UUIDS.G2_CONTROL_WRITE;

export interface G2WriteOptions {
  readonly syncBoth: boolean;
  readonly label: string;
  readonly summary: string;
  readonly redacted?: boolean;
}

const MAGIC_COUNT = 255;

export class G2MagicExhaustedError extends Error {
  readonly code = 'g2_magic_exhausted';

  constructor() {
    super(`All ${MAGIC_COUNT} G2 request magics are in flight`);
  }
}

/**
 * Per-session G2 link capability: raw fragmented writes and frame reassembly.
 * The sync id, request magic, and reassembly buffers are shared by every G2
 * owner in the session. A request that waits for a reply takes its magic from
 * `withMagic`, which keeps it reserved until the request settles; a write no
 * one waits on takes `fireAndForgetMagic`. Neither hands out a reserved magic.
 */
export class G2Link {
  private syncId = 0;
  private magic = 0;
  private readonly reservedMagics = new Set<number>();
  private readonly reassemblers = new WeakMap<ActiveLink, G2Reassembler>();

  constructor(private readonly host: SessionHost, firmwareSession = false) {
    // Renode keeps the last setting magic across phone process restarts.
    if (firmwareSession) this.magic = Math.floor(Math.random() * MAGIC_COUNT);
  }

  private nextSyncId(): number {
    this.syncId = this.syncId >= 255 ? 0 : this.syncId + 1;
    return this.syncId;
  }

  private allocateMagic(): number | null {
    for (let step = 0; step < MAGIC_COUNT; step += 1) {
      this.magic = this.magic >= MAGIC_COUNT ? 1 : this.magic + 1;
      if (!this.reservedMagics.has(this.magic)) return this.magic;
    }
    return null;
  }

  /**
   * Runs one request under a reserved magic and releases it once the request
   * settles. Fails with `g2_magic_exhausted` when all 255 magics are in flight.
   */
  async withMagic<T>(request: (magic: number) => Promise<Outcome<T>>): Promise<Outcome<T>> {
    const magic = this.allocateMagic();
    if (magic === null) {
      return failOutcome('g2_magic_exhausted', `All ${MAGIC_COUNT} G2 request magics are in flight`, true);
    }
    this.reservedMagics.add(magic);
    try {
      return await request(magic);
    } finally {
      this.reservedMagics.delete(magic);
    }
  }

  /**
   * A magic for a write no waiter answers (acks, heartbeats, replies to the
   * glasses). It skips reserved magics, so it never collides with a request
   * in flight, but nothing keeps it from being reused afterwards: a write
   * whose reply is awaited must take its magic from `withMagic` instead.
   * Throws a `g2_magic_exhausted` error when every magic is reserved.
   */
  fireAndForgetMagic(): number {
    const magic = this.allocateMagic();
    if (magic === null) throw new G2MagicExhaustedError();
    return magic;
  }

  async writePayload(
    role: ActiveRole,
    epoch: number,
    generation: number,
    record: ActiveLink,
    serviceId: number,
    payload: Uint8Array,
    options: G2WriteOptions,
  ): Promise<Outcome<void>> {
    let frames: Uint8Array[];
    try {
      frames = G2FrameCodec.encode(
        serviceId,
        payload,
        this.nextSyncId(),
        options.syncBoth,
        1,
        2,
        Math.max(record.connection.mtu, 23),
      );
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return failOutcome('invalid_g2_frame', error.message, false);
    }
    if (frames.length === 0) {
      return failOutcome('empty_payload', 'Refusing to encode an empty G2 payload', false);
    }
    for (const [index, frame] of frames.entries()) {
      this.host.appendLog({
        dir: 'TX',
        tag: roleTag(role),
        label: options.label,
        summary: `${options.summary} (${index + 1}/${frames.length})`,
        hex: bytesToHex(frame),
        redacted: options.redacted === true,
      });
      const outcome = await record.connection.write(G2_CONTROL_WRITE, frame, false);
      if (!this.host.isCurrentLink(role, epoch, generation, record.connection)) {
        return failOutcome('stale_operation', 'Connection generation was replaced during write', true);
      }
      if (!outcome.ok) {
        this.host.reportFailure(role, outcome.error.code, outcome.error.message, 'WRITE_FAILED');
        return outcome;
      }
    }
    return okOutcome(undefined);
  }

  readNotification(
    role: ActiveRole,
    epoch: number,
    generation: number,
    record: ActiveLink,
    notification: GattNotification,
  ): G2Message | null {
    const packet = G2FrameCodec.decode(notification.data);
    if (packet === null) {
      this.host.apply((current) => {
        const logged = this.host.withLog(current, {
          dir: 'RX',
          tag: roleTag(role),
          label: 'G2_FRAME_UNPARSEABLE',
          summary: `Unparseable G2 frame (${notification.data.length}B)`,
          hex: bytesToHex(notification.data),
        });
        return this.host.withError(
          logged,
          role,
          'g2_frame_parse',
          `Unparseable G2 frame on ${role} (${notification.data.length} bytes)`,
        );
      });
      return null;
    }
    let reassembler = this.reassemblers.get(record);
    if (reassembler === undefined) {
      reassembler = new G2Reassembler();
      this.reassemblers.set(record, reassembler);
    }
    const message = reassembler.feed(notification.data);
    if (message === null) {
      this.host.appendLog({
        dir: 'RX',
        tag: roleTag(role),
        label: 'G2_FRAME_PARTIAL',
        summary: `G2 frame ${packet.packetSerialNum}/${packet.packetTotalNum} svc=0x${packet.serviceId.toString(16)} sync=${packet.syncId}`,
        hex: bytesToHex(notification.data),
      });
      return null;
    }
    if (!message.crcOk) {
      this.host.apply((current) => {
        const logged = this.host.withLog(current, {
          dir: 'RX',
          tag: roleTag(role),
          label: 'G2_CRC_MISMATCH',
          summary: `G2 CRC mismatch svc=0x${message.serviceId.toString(16)} sync=${message.syncId}`,
          hex: bytesToHex(message.payload),
        });
        return this.host.withError(logged, role, 'g2_crc_mismatch', 'G2 message CRC mismatch');
      });
      return null;
    }
    return message;
  }
}
