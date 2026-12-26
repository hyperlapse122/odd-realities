import {
  DeviceClassifier,
  DeviceFamily,
  G2OtaProto,
  Side,
  type Bundle,
  type Component,
  type OtaAck,
} from '@hyperlapse122/odd-realities-protocol';

import type { GattNotification, ScannedDevice } from '@hyperlapse122/odd-realities-react-native/transport';
import type { FirmwareProvisioner } from './cache';
import { firmwareTarget, type G2OtaState } from './types';
import type { FirmwareConnection, FirmwareTransportPort } from './transport';
import { deviceClock, type DeviceTimer } from '@hyperlapse122/odd-realities-react-native/session';

export interface G2OtaTiming {
  readonly settleMs: number;
  readonly heartbeatIntervalMs: number;
  readonly beginTimeoutMs: number;
  readonly controlTimeoutMs: number;
  readonly endTimeoutMs: number;
  readonly blockTimeoutMs: number;
  readonly rebootWaitMs: number;
  readonly nakRetryDelayMs: number;
  readonly nakAttempts: number;
  readonly componentAttempts: number;
  readonly beginAttempts: number;
  readonly ackTimeoutMs: number;
}

export const DEFAULT_G2_OTA_TIMING: G2OtaTiming = {
  settleMs: 2_500,
  heartbeatIntervalMs: 12_000,
  beginTimeoutMs: 8_000,
  controlTimeoutMs: 8_000,
  endTimeoutMs: 300_000,
  blockTimeoutMs: 4_000,
  rebootWaitMs: 10_000,
  nakRetryDelayMs: 80,
  nakAttempts: 3,
  componentAttempts: 3,
  beginAttempts: 3,
  ackTimeoutMs: 5_000,
};

export class G2OtaError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'G2OtaError';
    this.code = code;
  }
}

export class G2OtaCancelledError extends Error {
  constructor() {
    super('G2 OTA cancelled');
    this.name = 'G2OtaCancelledError';
  }
}

export interface G2OtaLogEvent {
  readonly label: string;
  readonly summary: string;
}

export interface G2OtaTransferDeps {
  readonly transport: FirmwareTransportPort;
  readonly provisioner: FirmwareProvisioner;
  readonly timing?: Partial<G2OtaTiming>;
  readonly now?: () => number;
  readonly onState?: (state: G2OtaState) => void;
  readonly onLog?: (event: G2OtaLogEvent) => void;
}

interface PendingAck {
  readonly opcode: number;
  readonly resolve: (ack: OtaAck) => void;
  readonly reject: (error: Error) => void;
  readonly timer: DeviceTimer;
  readonly onAbort: () => void;
  readonly signal: AbortSignal;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new G2OtaCancelledError());
  return new Promise((resolve, reject) => {
    const timer = deviceClock.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      deviceClock.clearTimeout(timer);
      reject(new G2OtaCancelledError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function chunkBlocks(payload: Uint8Array): Uint8Array[] {
  if (payload.length === 0) return [new Uint8Array(0)];
  const blocks: Uint8Array[] = [];
  for (let offset = 0; offset < payload.length; offset += G2OtaProto.BLOCK_BYTES) {
    blocks.push(payload.slice(offset, Math.min(offset + G2OtaProto.BLOCK_BYTES, payload.length)));
  }
  return blocks;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (typeof code === 'string' && code.length > 0) return code;
  }
  return fallback;
}

export class G2OtaTransfer {
  private readonly transport: FirmwareTransportPort;
  private readonly provisioner: FirmwareProvisioner;
  private readonly timing: G2OtaTiming;
  private readonly now: () => number;
  private readonly onState: ((state: G2OtaState) => void) | undefined;
  private readonly onLog: ((event: G2OtaLogEvent) => void) | undefined;
  private state: G2OtaState;
  private controller: AbortController | null = null;
  private activePromise: Promise<void> | null = null;
  private connection: FirmwareConnection | null = null;
  private unsubscribeNotifications: (() => void) | null = null;
  private pendingAcks: PendingAck[] = [];
  private heartbeatTimer: DeviceTimer | null = null;
  private heartbeatBusy = false;
  private sequence = 0;
  private side: 'LEFT' | 'RIGHT' = 'RIGHT';
  private device: ScannedDevice | null = null;

  constructor(deps: G2OtaTransferDeps) {
    this.transport = deps.transport;
    this.provisioner = deps.provisioner;
    this.timing = { ...DEFAULT_G2_OTA_TIMING, ...deps.timing };
    this.now = deps.now ?? (() => Date.now());
    this.onState = deps.onState;
    this.onLog = deps.onLog;
    this.state = {
      status: 'idle',
      phase: 'idle',
      label: 'G2 OTA idle',
      progress: 0,
      error: null,
      target: null,
      updatedAtMs: this.now(),
      side: null,
      verification: null,
      version: null,
      componentIndex: 0,
      componentCount: 0,
      blockIndex: 0,
      blockCount: 0,
      attempt: 0,
    };
  }

  get currentState(): G2OtaState {
    return this.state;
  }

  private publish(patch: Partial<G2OtaState>): void {
    this.state = { ...this.state, ...patch, updatedAtMs: this.now() };
    this.onState?.(this.state);
  }

  private log(label: string, summary: string): void {
    this.onLog?.({ label, summary });
  }

  private transition(
    status: G2OtaState['status'],
    phase: string,
    label: string,
    patch: Partial<G2OtaState> = {},
  ): void {
    this.publish({ status, phase, label, error: null, ...patch });
  }

  private fail(error: unknown): void {
    const code = errorCode(error, 'g2_ota_failed');
    const message = errorMessage(error);
    this.publish({
      status: 'failed',
      phase: 'failed',
      label: `G2 OTA failed: ${message}`,
      error: { code, message },
    });
    this.log('G2_OTA_FAILED', `${code}: ${message}`);
  }

  private cancelled(): void {
    this.publish({
      status: 'cancelled',
      phase: 'cancelled',
      label: 'G2 OTA cancelled',
      error: null,
    });
    this.log('G2_OTA_CANCELLED', 'G2 OTA cancelled by user');
  }

  start(side: 'LEFT' | 'RIGHT', device: ScannedDevice): Promise<void> {
    if (this.activePromise !== null) {
      return Promise.reject(new G2OtaError('g2_ota_busy', 'A G2 OTA transfer is already running'));
    }
    this.side = side;
    const controller = new AbortController();
    this.controller = controller;
    const run = this.run(side, device, controller.signal);
    this.activePromise = run;
    const clear = (): void => {
      if (this.activePromise === run) this.activePromise = null;
      if (this.controller === controller) this.controller = null;
    };
    void run.then(clear, clear);
    return run;
  }

  cancel(): Promise<void> {
    this.controller?.abort();
    return this.activePromise ?? Promise.resolve();
  }

  async dispose(): Promise<void> {
    await this.cancel();
  }

  private async run(side: 'LEFT' | 'RIGHT', device: ScannedDevice, signal: AbortSignal): Promise<void> {
    this.device = device;
    const expectedSide = side === 'LEFT' ? Side.LEFT : Side.RIGHT;
    const expectedRole = side === 'LEFT' ? 'g2_l' : 'g2_r';
    this.publish({
      status: 'preparing',
      phase: 'verifying',
      label: 'Verifying pinned G2 bundle',
      progress: 0,
      error: null,
      target: firmwareTarget(device, side),
      side,
      verification: null,
      version: null,
      componentIndex: 0,
      componentCount: 0,
      blockIndex: 0,
      blockCount: 0,
      attempt: 0,
    });
    let bundle: Bundle;
    try {
      if (device.role !== expectedRole) {
        throw new G2OtaError(
          'wrong_g2_side',
          `Refusing to flash ${side}: target device is ${device.role}`,
        );
      }
      const [family, detectedSide] = DeviceClassifier.classify(device.name);
      if (family !== DeviceFamily.G2 || detectedSide === null) {
        throw new G2OtaError(
          'g2_side_unverified',
          `Cannot verify G2 side from device name '${device.name}'`,
        );
      }
      if (detectedSide !== expectedSide) {
        throw new G2OtaError(
          'wrong_g2_side',
          `Device name indicates ${detectedSide}, expected ${expectedSide}`,
        );
      }
      bundle = await this.provisioner.prepareG2Bundle(signal);
      if (signal.aborted) throw new G2OtaCancelledError();
      this.publish({
        version: bundle.version,
        componentCount: bundle.components.length,
        label: `G2 OTA ${bundle.version} verified`,
      });
    } catch (error) {
      if (error instanceof G2OtaCancelledError || signal.aborted) this.cancelled();
      else this.fail(error);
      return;
    }

    try {
      // A fresh BEGIN resets the peer's transfer state, including earlier components.
      for (let restart = 0; ; restart += 1) {
        await this.beginWithRetries(bundle, signal);
        try {
          for (let componentIndex = 0; componentIndex < bundle.components.length; componentIndex += 1) {
            const component = bundle.components[componentIndex]!;
            await this.transferComponent(bundle, component, componentIndex, signal);
            if (signal.aborted) throw new G2OtaCancelledError();
          }
          break;
        } catch (error) {
          if (signal.aborted || restart > 0 || errorCode(error, '') !== 'g2_ota_interrupted') {
            throw error;
          }
          this.log('G2_OTA_RESTART', 'Link lost before END; restarting from BEGIN');
        }
      }
      this.transition('completed', 'completed', `G2 OTA ${bundle.version} accepted. Reconnect to verify the installed version.`, {
        verification: { status: 'accepted' },
        progress: 100,
        attempt: 0,
      });
      this.log('G2_OTA_COMPLETE', `${bundle.version} ${bundle.components.length} components transferred`);
    } catch (error) {
      if (error instanceof G2OtaCancelledError || signal.aborted) this.cancelled();
      else this.fail(error);
    } finally {
      await this.cleanupConnection();
      this.device = null;
    }
  }

  private async beginWithRetries(bundle: Bundle, signal: AbortSignal): Promise<void> {
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= this.timing.beginAttempts; attempt += 1) {
      if (signal.aborted) throw new G2OtaCancelledError();
      try {
        await this.connectFresh(signal);
        this.transition('transferring', 'begin', `G2 OTA ${bundle.version} BEGIN`, {
          progress: 0,
          attempt,
          componentIndex: 0,
          blockIndex: 0,
        });
        const ack = await this.sendControlAwait(
          G2OtaProto.Op.BEGIN,
          new Uint8Array(0),
          this.timing.beginTimeoutMs,
          signal,
        );
        if (ack.status !== G2OtaProto.Status.SUCCESS) {
          throw new G2OtaError(
            'begin_rejected',
            `BEGIN status=${G2OtaProto.Status.label(ack.status)}`,
          );
        }
        return;
      } catch (error) {
        if (error instanceof G2OtaCancelledError || signal.aborted) throw error;
        if (
          error instanceof G2OtaError
          && (
            error.code === 'g2_ota_unsupported'
            || error.code === 'g2_ota_mtu_low'
            || error.code === 'g2_ota_mtu_failed'
            || error.code === 'wrong_g2_side'
          )
        ) {
          throw error;
        }
        lastError = error;
        this.log('G2_OTA_BEGIN_RETRY', `${attempt}/${this.timing.beginAttempts}: ${errorMessage(error)}`);
        if (attempt >= this.timing.beginAttempts) {
          throw new G2OtaError('begin_failed', `BEGIN failed: ${errorMessage(error)}`);
        }
        await this.cleanupConnection();
      }
    }
    throw new G2OtaError('begin_failed', `BEGIN failed: ${errorMessage(lastError)}`);
  }

  private async connectFresh(signal: AbortSignal): Promise<void> {
    await this.cleanupConnection();
    if (signal.aborted) throw new G2OtaCancelledError();
    const device = this.device;
    if (device === null) throw new G2OtaError('g2_ota_no_device', 'G2 OTA device was cleared');
    const outcome = await this.transport.connectFirmware(device, 'g2_ota', signal);
    if (signal.aborted) {
      if (outcome.ok) await outcome.value.disconnect().catch(() => {});
      throw new G2OtaCancelledError();
    }
    if (!outcome.ok) {
      throw new G2OtaError(
        'g2_ota_connect_failed',
        `${outcome.error.code}: ${outcome.error.message}`,
      );
    }
    const connection = outcome.value;
    const expectedRole = this.side === 'LEFT' ? 'g2_l' : 'g2_r';
    if (connection.role !== expectedRole) {
      await connection.disconnect().catch(() => {});
      throw new G2OtaError(
        'wrong_g2_side',
        `Connected ${connection.role}, expected ${expectedRole} for ${this.side}`,
      );
    }
    if (connection.capabilities?.g2Ota === false) {
      await connection.disconnect().catch(() => {});
      throw new G2OtaError('g2_ota_unsupported', 'Transport reports G2 OTA is unsupported');
    }
    try {
      const dataSubscribed = await connection.subscribe(G2OtaProto.DATA_NOTIFY);
      if (!dataSubscribed.ok) {
        throw new G2OtaError(
          'g2_ota_subscribe_failed',
          `DATA_NOTIFY subscribe failed: ${dataSubscribed.error.code}: ${dataSubscribed.error.message}`,
        );
      }
      const ctrlSubscribed = await connection.subscribe(G2OtaProto.CTRL_NOTIFY);
      if (!ctrlSubscribed.ok) {
        throw new G2OtaError(
          'g2_ota_subscribe_failed',
          `CTRL_NOTIFY subscribe failed: ${ctrlSubscribed.error.code}: ${ctrlSubscribed.error.message}`,
        );
      }
      const mtuOutcome = await connection.requestMtu(247);
      if (!mtuOutcome.ok) {
        throw new G2OtaError(
          'g2_ota_mtu_failed',
          `MTU request failed: ${mtuOutcome.error.code}: ${mtuOutcome.error.message}`,
        );
      }
      if (mtuOutcome.value - 3 < 240) {
        throw new G2OtaError(
          'g2_ota_mtu_low',
          `MTU ${mtuOutcome.value} is below the OTA minimum (243)`,
        );
      }
    } catch (error) {
      await connection.disconnect().catch(() => {});
      throw error;
    }
    if (!connection.connected) {
      await connection.disconnect().catch(() => {});
      throw new G2OtaError('g2_ota_disconnected', 'G2 OTA connection closed during setup');
    }
    this.connection = connection;
    this.sequence = 0;
    this.unsubscribeNotifications = connection.onNotification((notification) => {
      this.handleNotification(notification);
    });
    this.log('G2_OTA_CONNECTED', `side=${this.side} mtu=${connection.mtu}`);
    await abortableDelay(this.timing.settleMs, signal);
    if (signal.aborted) throw new G2OtaCancelledError();
    this.startHeartbeat();
  }

  private async cleanupConnection(): Promise<void> {
    this.stopHeartbeat();
    this.rejectPendingAcks(new G2OtaCancelledError());
    this.unsubscribeNotifications?.();
    this.unsubscribeNotifications = null;
    const connection = this.connection;
    this.connection = null;
    if (connection !== null) {
      await connection.disconnect().catch(() => {});
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = deviceClock.setTimeout(() => {
      this.startHeartbeat();
      void this.sendHeartbeat();
    }, this.timing.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      deviceClock.clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private async sendHeartbeat(): Promise<void> {
    if (this.heartbeatBusy || this.connection === null) return;
    this.heartbeatBusy = true;
    try {
      const connection = this.connection;
      const seq = this.nextSeq();
      const frames = G2OtaProto.heartbeat(seq);
      for (const frame of frames) {
        if (this.controller?.signal.aborted === true) return;
        const outcome = await connection.write(G2OtaProto.CTRL_WRITE, frame, false);
        if (!outcome.ok || !connection.connected) return;
      }
    } catch {
      this.log('G2_OTA_HEARTBEAT_FAILED', 'Heartbeat write failed');
    } finally {
      this.heartbeatBusy = false;
    }
  }

  private nextSeq(): number {
    this.sequence = (this.sequence + 1) & 0xff;
    return this.sequence;
  }

  private handleNotification(notification: GattNotification): void {
    const ack = G2OtaProto.parseAck(notification.data);
    if (ack === null) return;
    const index = this.pendingAcks.findIndex((waiter) => waiter.opcode === ack.opcode);
    if (index < 0) return;
    const waiter = this.pendingAcks[index]!;
    this.pendingAcks.splice(index, 1);
    deviceClock.clearTimeout(waiter.timer);
    waiter.signal.removeEventListener('abort', waiter.onAbort);
    waiter.resolve(ack);
  }

  private rejectPendingAcks(error: Error): void {
    const pending = this.pendingAcks.splice(0);
    for (const waiter of pending) {
      deviceClock.clearTimeout(waiter.timer);
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      waiter.reject(error);
    }
  }

  private waitForAck(
    opcode: number,
    sequence: number,
    timeoutMs: number,
    signal: AbortSignal,
  ): { readonly promise: Promise<OtaAck>; readonly cancel: (error: Error) => void } {
    let entry: PendingAck | null = null;
    const promise = new Promise<OtaAck>((resolve, reject) => {
      if (signal.aborted) {
        reject(new G2OtaCancelledError());
        return;
      }
      const onAbort = (): void => {
        if (entry !== null) {
          const index = this.pendingAcks.indexOf(entry);
          if (index >= 0) this.pendingAcks.splice(index, 1);
          deviceClock.clearTimeout(entry.timer);
          reject(new G2OtaCancelledError());
        }
      };
      const timer = deviceClock.setTimeout(() => {
        if (entry !== null) {
          const index = this.pendingAcks.indexOf(entry);
          if (index >= 0) this.pendingAcks.splice(index, 1);
        }
        signal.removeEventListener('abort', onAbort);
        reject(new G2OtaError('ack_timeout', `ACK timeout opcode=${opcode} seq=${sequence}`));
      }, timeoutMs);
      entry = { opcode, resolve, reject, timer, onAbort, signal };
      signal.addEventListener('abort', onAbort, { once: true });
      this.pendingAcks.push(entry);
    });
    void promise.catch(() => undefined);
    return {
      promise,
      cancel: (error: Error) => {
        if (entry !== null) {
          const index = this.pendingAcks.indexOf(entry);
          if (index >= 0) this.pendingAcks.splice(index, 1);
          deviceClock.clearTimeout(entry.timer);
          entry.signal.removeEventListener('abort', entry.onAbort);
        }
        rejectPromise(entry, error);
      },
    };
  }

  private async writeFrames(
    connection: FirmwareConnection,
    characteristic: string,
    frames: readonly Uint8Array[],
    signal: AbortSignal,
  ): Promise<void> {
    for (const frame of frames) {
      if (signal.aborted) throw new G2OtaCancelledError();
      if (!connection.connected) throw new G2OtaError('g2_ota_disconnected', 'G2 OTA link disconnected');
      const outcome = await connection.write(characteristic, frame, false);
      if (!outcome.ok) {
        throw new G2OtaError(
          'write_failed',
          `${outcome.error.code}: ${outcome.error.message}`,
        );
      }
    }
  }

  private async sendControlAwait(
    opcode: number,
    data: Uint8Array,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<OtaAck> {
    const connection = this.requireConnection();
    const seq = this.nextSeq();
    const frames = G2OtaProto.control(opcode, data, seq);
    const waiter = this.waitForAck(opcode, seq, timeoutMs, signal);
    try {
      await this.writeFrames(connection, G2OtaProto.DATA_WRITE, frames, signal);
      return await waiter.promise;
    } catch (error) {
      waiter.cancel(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  private requireConnection(): FirmwareConnection {
    if (this.connection === null) {
      throw new G2OtaError('g2_ota_disconnected', 'G2 OTA connection is not open');
    }
    return this.connection;
  }

  private async transferComponent(
    bundle: Bundle,
    component: Component,
    componentIndex: number,
    signal: AbortSignal,
  ): Promise<void> {
    const blocks = chunkBlocks(component.payload);
    const totalComponents = bundle.components.length;
    const baseProgress = Math.floor((componentIndex * 100) / totalComponents);
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= this.timing.componentAttempts; attempt += 1) {
      if (signal.aborted) throw new G2OtaCancelledError();
      let endStarted = false;
      try {
        this.transition(
          'transferring',
          'component',
          `G2 OTA ${componentIndex + 1}/${totalComponents} ${component.name} (attempt ${attempt}/${this.timing.componentAttempts})`,
          {
            progress: Math.min(99, baseProgress),
            componentIndex: componentIndex + 1,
            blockIndex: 0,
            blockCount: blocks.length,
            attempt,
          },
        );
        const check = await this.sendControlAwait(
          G2OtaProto.Op.FILE_CHECK,
          component.header,
          this.timing.controlTimeoutMs,
          signal,
        );
        if (check.status !== G2OtaProto.Status.SUCCESS) {
          throw new G2OtaError(
            'file_check_rejected',
            `FILE_CHECK status=${G2OtaProto.Status.label(check.status)}`,
          );
        }
        for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
          const block = blocks[blockIndex]!;
          await this.sendBlockWithRetries(block, blockIndex, blocks.length, signal);
          const componentFraction = (blockIndex + 1) / blocks.length;
          const progress = Math.floor(
            ((componentIndex * 100) + componentFraction * 100) / totalComponents,
          );
          this.publish({
            progress: Math.min(99, progress),
            blockIndex: blockIndex + 1,
            blockCount: blocks.length,
            label: `G2 OTA ${componentIndex + 1}/${totalComponents} ${component.name} block ${blockIndex + 1}/${blocks.length}`,
          });
        }
        endStarted = true;
        const end = await this.sendControlAwait(
          G2OtaProto.Op.END,
          new Uint8Array(0),
          this.timing.endTimeoutMs,
          signal,
        );
        if (!G2OtaProto.END_OK.has(end.status)) {
          throw new G2OtaError(
            'end_rejected',
            `END status=${G2OtaProto.Status.label(end.status)}`,
          );
        }
        this.log(
          'G2_OTA_COMPONENT',
          `${componentIndex + 1}/${totalComponents} ${component.name} END=${G2OtaProto.Status.label(end.status)} blocks=${blocks.length}`,
        );
        if (componentIndex === totalComponents - 1) {
          if (
            end.status === G2OtaProto.Status.UPDATING
            || end.status === G2OtaProto.Status.SYS_RESTART
          ) {
            this.stopHeartbeat();
            this.transition(
              'restarting',
              'reboot',
              `G2 OTA ${bundle.version} waiting for glasses reboot`,
              { progress: 100 },
            );
            await abortableDelay(this.timing.rebootWaitMs, signal);
          }
        }
        return;
      } catch (error) {
        if (error instanceof G2OtaCancelledError || signal.aborted) throw error;
        // The device may already be applying the image when the END reply is lost.
        if (endStarted && errorCode(error, '') !== 'end_rejected') throw error;
        if (this.connection?.connected === false) {
          if (endStarted) throw error;
          throw new G2OtaError('g2_ota_interrupted', errorMessage(error));
        }
        lastError = error;
        this.log(
          'G2_OTA_COMPONENT_RETRY',
          `${componentIndex + 1}/${totalComponents} attempt ${attempt}/${this.timing.componentAttempts}: ${errorMessage(error)}`,
        );
        if (attempt >= this.timing.componentAttempts) {
          throw new G2OtaError(
            'component_failed',
            `${component.name} failed: ${errorMessage(error)}`,
          );
        }
      }
    }
    throw new G2OtaError('component_failed', errorMessage(lastError));
  }

  private async sendBlockWithRetries(
    block: Uint8Array,
    blockIndex: number,
    blockCount: number,
    signal: AbortSignal,
  ): Promise<void> {
    const connection = this.requireConnection();
    let nakCount = 0;
    for (;;) {
      if (signal.aborted) throw new G2OtaCancelledError();
      const seq = this.nextSeq();
      const frames = G2OtaProto.block(block, seq);
      const waiter = this.waitForAck(G2OtaProto.Op.BLOCK, seq, this.timing.blockTimeoutMs, signal);
      let ack: OtaAck;
      try {
        if (connection.writeOtaBlock) {
          if (signal.aborted) throw new G2OtaCancelledError();
          const outcome = await connection.writeOtaBlock(G2OtaProto.DATA_WRITE, frames);
          if (!outcome.ok) throw new G2OtaError('write_failed', `${outcome.error.code}: ${outcome.error.message}`);
        } else {
          await this.writeFrames(connection, G2OtaProto.DATA_WRITE, frames, signal);
        }
        ack = await waiter.promise;
      } catch (error) {
        waiter.cancel(error instanceof Error ? error : new Error(String(error)));
        throw error;
      }
      if (ack.status === G2OtaProto.Status.SUCCESS) return;
      nakCount += 1;
      this.log(
        'G2_OTA_BLOCK_NAK',
        `block ${blockIndex + 1}/${blockCount} status=${G2OtaProto.Status.label(ack.status)} (${nakCount}/${this.timing.nakAttempts})`,
      );
      if (nakCount >= this.timing.nakAttempts) {
        throw new G2OtaError(
          'block_nak_exhausted',
          `block ${blockIndex + 1}/${blockCount} NAK ${nakCount} times (last=${G2OtaProto.Status.label(ack.status)})`,
        );
      }
      await abortableDelay(this.timing.nakRetryDelayMs, signal);
    }
  }
}

function rejectPromise(entry: PendingAck | null, error: Error): void {
  if (entry !== null) entry.reject(error);
}
