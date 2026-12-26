import {
  RingProtocol,
  RingV2,
  systemTime,
  type RingPacket,
} from '@hyperlapse122/odd-realities-protocol';

import type { AppError, GattNotification, Outcome } from '../transport.js';
import type { R1Link } from './r1-link.js';
import { bytesToHex } from './redaction.js';
import { ResponseWaiterSet } from './response-waiters.js';
import type { ActiveLink, ProtocolOwner, SessionHost } from './session-host.js';
import {
  errorCodeOf,
  errorMessageOf,
  failOutcome,
  okOutcome,
} from './session-utils.js';
import { isMacAddress } from './transport-utils.js';
import {
  clearError,
  idleR1TimeSync,
  linkFor,
  patchLink,
  patchR1,
  type ActiveRole,
} from './types.js';

function r1PacketLabel(packet: RingPacket): string {
  if (!packet.v2) return 'R1_LEGACY_RX';
  if (packet.cmdOrdinal === 0 && packet.subOrdinal === 7) return 'R1_PAIR_AUTH_RX';
  if (packet.cmdOrdinal === 0 && packet.subOrdinal === 4) return 'R1_TIME_SYNC_RX';
  return 'R1_PACKET_RX';
}

function summarizeRing(packet: RingPacket): string {
  if (!packet.v2) {
    return `ring legacy cmd=0x${packet.cmd.toString(16)} sub=0x${packet.sub.toString(16)} payload=${packet.payload.length}B`;
  }
  const ack = RingProtocol.isAckOk(packet.status);
  return `ring v2 seq=${packet.seq} module=${packet.module} cmd=${packet.cmdOrdinal} sub=${packet.subOrdinal} status=0x${packet.status.toString(16)} ack=${String(ack)} payload=${packet.payload.length}B`;
}

function matchesR1AckPacket(
  packet: RingPacket,
  moduleOrdinal: number,
  cmdOrdinal: number,
  subOrdinal: number,
  seq: number,
): boolean {
  if (!packet.v2 || (packet.status & 0x01) === 0) return false;
  const expectedSubWire = RingV2.subWire(cmdOrdinal, subOrdinal);
  return expectedSubWire !== null
    && packet.seq === seq
    && packet.module === RingV2.moduleWire(moduleOrdinal)
    && packet.cmdOrdinal === cmdOrdinal
    && packet.cmd === RingV2.cmdWire(cmdOrdinal)
    && packet.subOrdinal === subOrdinal
    && packet.sub === expectedSubWire;
}

/**
 * R1 protocol owner: OS bonding, pair/time sequences, actions, notification
 * dispatch, and ACK waiters.
 */
export class R1Protocol implements ProtocolOwner {
  private readonly waiters: ResponseWaiterSet<RingPacket, void>;

  constructor(
    private readonly host: SessionHost,
    readonly link: R1Link,
  ) {
    this.waiters = new ResponseWaiterSet(this.host.notificationTimeoutMs);
  }

  private waitForAck(
    role: ActiveRole,
    epoch: number,
    generation: number,
    moduleOrdinal: number,
    cmdOrdinal: number,
    subOrdinal: number,
    seq: number,
  ) {
    return this.waiters.wait({
      role,
      epoch,
      generation,
      tag: undefined,
      timeoutMessage: `Timed out waiting for R1 ack sub ${subOrdinal} seq ${seq}`,
      cancelMessage: 'R1 ack waiter cancelled',
      matches: (packet) => matchesR1AckPacket(packet, moduleOrdinal, cmdOrdinal, subOrdinal, seq),
    });
  }

  cancelWaitersForRole(role: ActiveRole, code: string, message: string): void {
    this.waiters.cancelRole(role, code, message);
  }

  cancelAllWaiters(code: string, message: string): void {
    this.waiters.cancelAll(code, message);
  }

  private async sendAwaitAck(
    role: ActiveRole,
    epoch: number,
    generation: number,
    record: ActiveLink,
    options: {
      readonly moduleOrdinal: number;
      readonly cmdOrdinal: number;
      readonly subOrdinal: number;
      readonly build: (seq: number) => Uint8Array;
      readonly describe: (seq: number) => string;
      readonly label: string;
      readonly redacted?: boolean;
    },
  ): Promise<Outcome<RingPacket>> {
    const seq = this.link.nextSeq();
    const waiter = this.waitForAck(
      role,
      epoch,
      generation,
      options.moduleOrdinal,
      options.cmdOrdinal,
      options.subOrdinal,
      seq,
    );
    try {
      const bytes = options.build(seq);
      const write = await this.link.write(role, epoch, generation, record, bytes, {
        label: options.label,
        summary: options.describe(seq),
        ...(options.redacted === true ? { redacted: true } : {}),
      });
      if (!write.ok) return write;
      return await waiter.promise;
    } finally {
      waiter.cancel();
    }
  }

  private async runOsBond(role: ActiveRole, epoch: number, record: ActiveLink): Promise<void> {
    const capabilities = record.connection.capabilities;
    if (!capabilities.bondControl || !capabilities.macAddress) {
      let detail = `${capabilities.backend} emulator has no OS pairing`;
      if (capabilities.backend === 'hardware' && !capabilities.macAddress) {
        detail = 'iOS has no OS bond API or MAC addresses';
      } else if (capabilities.backend === 'hardware') {
        detail = 'EvenBond is unavailable on this device';
      }
      this.host.apply((state) =>
        patchR1(state, {
          osBond: { status: 'skipped', supported: false, detail },
        }),
      );
      this.host.appendLog({
        dir: 'SYS',
        tag: 'R1',
        label: 'R1_BOND_UNAVAILABLE',
        summary: `OS bonding not used: ${detail}`,
      });
      return;
    }
    const address = record.device.address;
    if (address === null || !isMacAddress(address)) {
      this.host.apply((state) => {
        const patched = patchR1(state, {
          osBond: { status: 'failed', supported: true, detail: 'Device has no Android MAC address' },
        });
        const logged = this.host.withLog(patched, {
          dir: 'SYS',
          tag: 'R1',
          label: 'R1_BOND_FAILED',
          summary: 'OS bonding requires an Android MAC address; refusing to use a non-MAC identifier',
        });
        return this.host.withError(logged, 'r1', 'bond_invalid_address', 'R1 OS bonding requires an Android MAC address');
      });
      return;
    }
    const transport = this.host.bondCapableTransport();
    if (transport === null) {
      this.host.apply((state) => {
        const patched = patchR1(state, {
          osBond: { status: 'failed', supported: true, detail: 'EvenBond transport is unavailable' },
        });
        const logged = this.host.withLog(patched, {
          dir: 'SYS',
          tag: 'R1',
          label: 'R1_BOND_FAILED',
          summary: 'EvenBond transport is unavailable',
        });
        return this.host.withError(logged, 'r1', 'bond_unavailable', 'EvenBond transport is unavailable');
      });
      return;
    }
    this.host.apply((state) =>
      patchR1(state, {
        osBond: { status: 'pending', supported: true, detail: `Bonding ${address}` },
      }),
    );
    this.host.appendLog({
      dir: 'SYS',
      tag: 'R1',
      label: 'R1_BOND_START',
      summary: `Requesting Android OS bond for ${address}`,
    });
    try {
      const result = await transport.ensureBond(record.device);
      if (!this.host.isCurrentEpoch(role, epoch)) return;
      if (result.ok && result.value.completed && result.value.state === 'bonded') {
        this.host.apply((state) => {
          const patched = patchR1(state, {
            osBond: { status: 'bonded', supported: true, detail: 'EvenBond bonded' },
          });
          return this.host.withLog(patched, {
            dir: 'SYS',
            tag: 'R1',
            label: 'R1_BOND_OK',
            summary: `Android OS bond bonded ${address}`,
          });
        });
        return;
      }
      const message = this.host.clean(result.ok
        ? `OS bonding did not complete (${result.value.state}/${String(result.value.reason)})`
        : result.error.message);
      const code = result.ok ? 'bond_failed' : result.error.code;
      this.host.apply((state) => {
        const patched = patchR1(state, {
          osBond: { status: 'failed', supported: true, detail: message },
        });
        const logged = this.host.withLog(patched, {
          dir: 'SYS',
          tag: 'R1',
          label: 'R1_BOND_FAILED',
          summary: `${code}: ${message}`,
        });
        return this.host.withError(logged, 'r1', code, message);
      });
    } catch (error) {
      if (!this.host.isCurrentEpoch(role, epoch)) return;
      const message = this.host.clean(errorMessageOf(error));
      this.host.apply((state) => {
        const patched = patchR1(state, {
          osBond: { status: 'failed', supported: true, detail: message },
        });
        const logged = this.host.withLog(patched, {
          dir: 'SYS',
          tag: 'R1',
          label: 'R1_BOND_FAILED',
          summary: `bond_failed: ${message}`,
        });
        return this.host.withError(logged, 'r1', 'bond_failed', message);
      });
    }
  }

  async runSession(epoch: number, record: ActiveLink): Promise<void> {
    const role: ActiveRole = 'r1';
    const generation = record.generation;
    const connection = record.connection;
    const current = (): boolean => this.host.isCurrentLink(role, epoch, generation, connection);
    this.host.apply((state) => {
      const cleared = clearError(state, 'r1');
      const patched = patchLink(cleared, 'r1', {
        phase: 'pairing',
        connected: true,
        ready: false,
        error: null,
      });
      return patchR1(patched, {
        pair: { status: 'pending', result: null, error: null },
        timeSync: idleR1TimeSync(),
      });
    });
    try {
      await this.runOsBond(role, epoch, record);
      if (!current()) return;

      const pair = await this.sendAwaitAck(role, epoch, generation, record, {
        moduleOrdinal: RingV2.MOD_SYSTEM,
        cmdOrdinal: RingV2.CMD_SYSTEM,
        subOrdinal: 7,
        build: (seq) => RingProtocol.pairAuthInit(seq),
        describe: (seq) => `pairAuth PHONE seq=${seq}`,
        label: 'R1_PAIR_AUTH_TX',
        redacted: true,
      });
      if (!current()) return;
      if (!pair.ok) {
        this.failSequence(record, epoch, pair.error, 'pair');
        return;
      }
      if (!RingProtocol.isAckOk(pair.value.status)) {
        this.failSequence(
          record,
          epoch,
          {
            code: 'r1_pair_rejected',
            message: `R1 pairAuth ack status 0x${pair.value.status.toString(16)}`,
            retryable: true,
          },
          'pair',
        );
        return;
      }

      this.host.apply((state) =>
        patchLink(state, 'r1', { phase: 'syncing-time' }),
      );
      let unixSec = 0;
      let timezoneHours = 0;
      try {
        const time = systemTime(this.host.clock.date, this.host.clock.timeZone);
        unixSec = time.unixSec;
        timezoneHours = time.timezoneHours;
      } catch (error) {
        this.failSequence(
          record,
          epoch,
          { code: 'time_provider_failed', message: errorMessageOf(error), retryable: false },
          'time_sync',
        );
        return;
      }
      this.host.apply((state) =>
        patchR1(patchLink(state, 'r1', {}), {
          timeSync: {
            status: 'pending',
            result: null,
            error: null,
            unixSec,
            timezoneHours,
          },
        }),
      );
      const sync = await this.sendAwaitAck(role, epoch, generation, record, {
        moduleOrdinal: RingV2.MOD_SYSTEM,
        cmdOrdinal: RingV2.CMD_SYSTEM,
        subOrdinal: 4,
        build: (seq) => RingProtocol.timeSync(seq, unixSec, timezoneHours),
        describe: (seq) => `timeSync unix=${unixSec} tz=${timezoneHours}h seq=${seq}`,
        label: 'R1_TIME_SYNC_TX',
      });
      if (!current()) return;
      if (!sync.ok) {
        this.failSequence(record, epoch, sync.error, 'time_sync');
        return;
      }
      if (!RingProtocol.isAckOk(sync.value.status)) {
        this.failSequence(
          record,
          epoch,
          {
            code: 'r1_time_sync_failed',
            message: `R1 timeSync ack status 0x${sync.value.status.toString(16)}`,
            retryable: true,
          },
          'time_sync',
        );
        return;
      }

      this.host.apply((state) => {
        const patched = patchLink(state, 'r1', {
          phase: 'ready',
          connected: true,
          ready: true,
          error: null,
        });
        return this.host.withLog(patched, {
          dir: 'SYS',
          tag: 'R1',
          label: 'R1_READY',
          summary: `Ring paired and time synced on generation ${generation}`,
        });
      });
    } catch (error) {
      if (current()) {
        this.failSequence(
          record,
          epoch,
          {
            code: errorCodeOf(error, 'r1_sequence_failed'),
            message: errorMessageOf(error),
            retryable: true,
          },
          'session',
        );
      }
    }
  }

  private failSequence(
    record: ActiveLink,
    epoch: number,
    error: AppError,
    step: 'pair' | 'time_sync' | 'session' | 'operation',
  ): void {
    if (!this.host.isCurrentEpoch(record.role, epoch)) return;
    this.host.apply((state) => {
      let next = state;
      const link = linkFor(next, 'r1');
      const message = this.host.clean(error.message);
      if (this.host.activeLink('r1') === record && link.generation === record.generation) {
        next = patchLink(next, 'r1', {
          phase: 'error',
          connected: record.connection.connected,
          ready: false,
          error: message,
        });
      }
      if (step === 'pair') {
        next = patchR1(next, {
          pair: { status: 'failed', result: null, error: message },
        });
      } else if (step === 'time_sync') {
        next = patchR1(next, {
          timeSync: { ...next.r1.timeSync, status: 'failed', error: message },
        });
      }
      const logged = this.host.withLog(next, {
        dir: 'SYS',
        tag: 'R1',
        label: 'R1_SESSION_FAILED',
        summary: `${step}: ${error.code}: ${error.message}`,
      });
      return this.host.withError(logged, 'r1', error.code, error.message);
    });
  }

  retryPair(): Promise<void> {
    const record = this.host.activeLink('r1');
    if (record === undefined) {
      this.host.reportFailure('r1', 'not_connected', 'Ring R1 is not connected', 'R1_PAIR_REJECTED');
      return Promise.resolve();
    }
    const epoch = record.epoch;
    return this.host.enqueueRole('r1', async () => {
      if (!this.host.isCurrentLink('r1', epoch, record.generation, record.connection)) return;
      await this.runSession(epoch, record);
    }, {
      onRejected: () => {
        this.host.reportOperationBusy('r1', 'R1 pair retry');
      },
    });
  }

  syncTime(): Promise<void> {
    const snapshot = this.host.getSnapshot();
    const record = this.host.activeLink('r1');
    if (
      record === undefined
      || !record.connection.connected
      || snapshot.r1.pair.status !== 'ok'
      || snapshot.r1.link.phase !== 'ready'
    ) {
      this.host.reportFailure('r1', 'r1_not_ready', 'R1 time sync requires a paired ready ring', 'R1_TIME_REJECTED');
      return Promise.resolve();
    }
    const epoch = record.epoch;
    return this.host.enqueueRole('r1', async () => {
      const active = this.host.activeLink('r1');
      if (active === undefined || !this.host.isCurrentLink('r1', epoch, active.generation, active.connection)) {
        return;
      }
      if (!this.host.getSnapshot().r1.link.ready || this.host.getSnapshot().r1.pair.status !== 'ok') return;
      try {
        const time = systemTime(this.host.clock.date, this.host.clock.timeZone);
        this.host.apply((state) => {
          const cleared = clearError(state, 'r1');
          return patchR1(cleared, {
            timeSync: {
              status: 'pending',
              result: null,
              error: null,
              unixSec: time.unixSec,
              timezoneHours: time.timezoneHours,
            },
          });
        });
        const outcome = await this.sendAwaitAck('r1', epoch, active.generation, active, {
          moduleOrdinal: RingV2.MOD_SYSTEM,
          cmdOrdinal: RingV2.CMD_SYSTEM,
          subOrdinal: 4,
          build: (seq) => RingProtocol.timeSync(seq, time.unixSec, time.timezoneHours),
          describe: (seq) => `timeSync unix=${time.unixSec} tz=${time.timezoneHours}h seq=${seq}`,
          label: 'R1_TIME_SYNC_TX',
        });
        if (!this.host.isCurrentLink('r1', epoch, active.generation, active.connection)) return;
        if (!outcome.ok) {
          this.failSequence(active, epoch, outcome.error, 'time_sync');
          return;
        }
        if (!RingProtocol.isAckOk(outcome.value.status)) {
          this.failSequence(
            active,
            epoch,
            {
              code: 'r1_time_sync_failed',
              message: `R1 timeSync ack status 0x${outcome.value.status.toString(16)}`,
              retryable: true,
            },
            'time_sync',
          );
        }
      } catch (error) {
        if (this.host.isCurrentLink('r1', epoch, active.generation, active.connection)) {
          this.failSequence(
            active,
            epoch,
            { code: 'time_provider_failed', message: errorMessageOf(error), retryable: false },
            'time_sync',
          );
        }
      }
    }, {
      onRejected: () => {
        this.host.reportOperationBusy('r1', 'R1 time sync');
      },
    });
  }

  /** Applies an R1 notification to core state and returns the decoded packet for fan-out. */
  handleNotification(record: ActiveLink, notification: GattNotification): RingPacket | null {
    const { epoch, generation } = record;
    const packet = this.link.decodeNotification(notification);
    if (packet === null) return null;
    const label = r1PacketLabel(packet);
    const redacted = packet.v2 && packet.cmdOrdinal === 0 && packet.subOrdinal === 7;
    const waiters = this.waiters.matching('r1', epoch, generation, packet);
    this.host.apply((current) => {
      if (!this.host.isCurrentEpoch('r1', epoch)) return current;
      let next = current;
      if (waiters.length > 0 && packet.v2) {
        const ok = RingProtocol.isAckOk(packet.status);
        if (packet.subOrdinal === 7) {
          next = patchR1(next, {
            pair: {
              status: ok ? 'ok' : 'failed',
              result: packet.status,
              error: ok ? null : `status 0x${packet.status.toString(16)}`,
            },
          });
          if (!ok) {
            next = this.host.withError(next, 'r1', 'r1_pair_rejected', `R1 pairAuth ack status 0x${packet.status.toString(16)}`);
          }
        } else if (packet.subOrdinal === 4) {
          const existing = next.r1.timeSync;
          next = patchR1(next, {
            timeSync: {
              ...existing,
              status: ok ? 'ok' : 'failed',
              result: packet.status,
              error: ok ? null : `status 0x${packet.status.toString(16)}`,
            },
          });
          if (!ok) {
            next = this.host.withError(next, 'r1', 'r1_time_sync_failed', `R1 timeSync ack status 0x${packet.status.toString(16)}`);
          }
        }
      }
      next = this.host.withLog(next, {
        dir: 'RX',
        tag: 'R1',
        label,
        summary: summarizeRing(packet),
        hex: bytesToHex(notification.data),
        redacted,
      });
      return next;
    });
    for (const waiter of waiters) waiter.settle(okOutcome(packet));
    return packet;
  }
}
