import { RingProtocol, type RingPacket } from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import type { GattNotification, Outcome } from '../transport.js';
import { bytesToHex } from './redaction.js';
import type { ActiveLink, SessionHost } from './session-host.js';
import { failOutcome, okOutcome, roleTag } from './session-utils.js';
import type { ActiveRole } from './types.js';

const R1_MAIN_WRITE = GATT_UUIDS.R1_MAIN_WRITE;

export interface R1WriteOptions {
  readonly label: string;
  readonly summary: string;
  readonly redacted?: boolean;
}

/**
 * Per-session R1 link capability: sequence allocation, raw writes, and frame
 * decode/logging. Feature owners share one instance to keep the sequence.
 */
export class R1Link {
  private seq = 0;

  constructor(private readonly host: SessionHost) {}

  nextSeq(): number {
    this.seq = (this.seq + 1) & 0xff;
    return this.seq;
  }

  async write(
    role: ActiveRole,
    epoch: number,
    generation: number,
    record: ActiveLink,
    bytes: Uint8Array,
    options: R1WriteOptions,
  ): Promise<Outcome<void>> {
    const wireBytes = RingProtocol.toFirmwareVariant(bytes);
    this.host.appendLog({
      dir: 'TX',
      tag: roleTag(role),
      label: options.label,
      summary: options.summary,
      hex: bytesToHex(wireBytes),
      redacted: options.redacted === true,
    });
    const outcome = await record.connection.write(R1_MAIN_WRITE, wireBytes, false);
    if (!this.host.isCurrentLink(role, epoch, generation, record.connection)) {
      return failOutcome('stale_operation', 'Connection generation was replaced during write', true);
    }
    if (!outcome.ok) {
      this.host.reportFailure(role, outcome.error.code, outcome.error.message, 'WRITE_FAILED');
      return outcome;
    }
    return okOutcome(undefined);
  }

  decodeNotification(notification: GattNotification): RingPacket | null {
    const packet = RingProtocol.decode(notification.data);
    if (packet === null) {
      this.host.apply((current) => {
        const logged = this.host.withLog(current, {
          dir: 'RX',
          tag: 'R1',
          label: 'R1_FRAME_UNPARSEABLE',
          summary: `Unparseable R1 frame (${notification.data.length}B)`,
          hex: bytesToHex(notification.data),
        });
        return this.host.withError(
          logged,
          'r1',
          'r1_frame_parse',
          `Unparseable R1 frame (${notification.data.length} bytes)`,
        );
      });
      return null;
    }
    return packet;
  }
}
