import {
  DeviceClassifier,
  DeviceFamily,
  R1DfuProto,
  type DfuResponse,
  type DfuSelectResult,
} from '@hyperlapse122/odd-realities-protocol';

import type {
  AppError,
  FirmwareLinkProfile,
  GattNotification,
  Outcome,
  ScannedDevice,
} from '@hyperlapse122/odd-realities-react-native/transport';
import type { FirmwareProvisioner } from './cache';
import type { VerifiedR1Package } from './verify';
import type { FirmwareConnection, FirmwareTransportPort } from './transport';
import { firmwareTarget, type R1DfuState } from './types';
import { deviceClock, type DeviceTimer } from '@hyperlapse122/odd-realities-react-native/session';

export interface R1DfuTiming {
  readonly firstDataObjectSettleMs: number;
  readonly objectRetrySettleMs: number;
  readonly objectAttempts: number;
  readonly responseTimeoutMs: number;
  readonly prnTimeoutMs: number;
  readonly buttonlessDisconnectTimeoutMs: number;
  readonly buttonlessDelayMs: number;
  readonly bootloaderProbeDelayMs: number;
  readonly pollIntervalMs: number;
  readonly packetProgressEvery: number;
}

export const DEFAULT_R1_DFU_TIMING: R1DfuTiming = {
  firstDataObjectSettleMs: R1DfuProto.FIRST_DATA_OBJECT_SETTLE_MS,
  objectRetrySettleMs: R1DfuProto.OBJECT_RETRY_SETTLE_MS,
  objectAttempts: R1DfuProto.OBJECT_ATTEMPTS,
  responseTimeoutMs: R1DfuProto.RESPONSE_TIMEOUT_MS,
  prnTimeoutMs: 10_000,
  buttonlessDisconnectTimeoutMs: 15_000,
  buttonlessDelayMs: 1_200,
  bootloaderProbeDelayMs: 300,
  pollIntervalMs: 25,
  packetProgressEvery: 64,
};

/** FirmwareUpdater.kt:402 uses this when SELECT(DATA) reports maxSize <= 0. */
const DEFAULT_DATA_OBJECT_SIZE = 4096;

export class R1DfuError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'R1DfuError';
    this.code = code;
  }
}

export class DfuCrcError extends R1DfuError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = 'DfuCrcError';
  }
}

export class R1DfuCancelledError extends Error {
  constructor() {
    super('R1 DFU cancelled');
    this.name = 'R1DfuCancelledError';
  }
}

export interface R1DfuLogEvent {
  readonly label: string;
  readonly summary: string;
}

export interface R1DfuTransferDeps {
  readonly transport: FirmwareTransportPort;
  readonly provisioner: FirmwareProvisioner;
  readonly timing?: Partial<R1DfuTiming>;
  readonly now?: () => number;
  readonly onState?: (state: R1DfuState) => void;
  readonly onLog?: (event: R1DfuLogEvent) => void;
}

interface PendingResponse {
  readonly matches: (response: DfuResponse) => boolean;
  readonly resolve: (response: DfuResponse) => void;
  readonly reject: (error: Error) => void;
  readonly timer: DeviceTimer;
  readonly onAbort: () => void;
  readonly signal: AbortSignal;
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

/** Discovery results that mean FE59 lacks the buttonless characteristic, as in the bootloader. */
const BUTTONLESS_ABSENT_CODES: ReadonlySet<string> = new Set(['service_not_found', 'characteristic_not_found']);

function isSecurityFailure(text: string): boolean {
  return /(bond|auth|sec|encrypt|pair|smp|not.?paired)/i.test(text);
}

function transportFailure(error: AppError, phase: string): R1DfuError {
  const text = `${error.code} ${error.message}`;
  if (isSecurityFailure(text)) {
    return new R1DfuError(
      error.code,
      `R1 DFU ${phase} requires an OS-bonded/encrypted ring (${error.code}: ${error.message}). Pair and bond R1 from Devices, then retry DFU.`,
    );
  }
  return new R1DfuError(error.code, `R1 DFU ${phase} failed: ${error.code}: ${error.message}`);
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new R1DfuCancelledError());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = deviceClock.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      deviceClock.clearTimeout(timer);
      reject(new R1DfuCancelledError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function hex32(value: number): string {
  return (value >>> 0).toString(16).padStart(8, '0');
}

export class R1DfuTransfer {
  private readonly transport: FirmwareTransportPort;
  private readonly provisioner: FirmwareProvisioner;
  private readonly timing: R1DfuTiming;
  private readonly now: () => number;
  private readonly onState: ((state: R1DfuState) => void) | undefined;
  private readonly onLog: ((event: R1DfuLogEvent) => void) | undefined;
  private state: R1DfuState;
  private controller: AbortController | null = null;
  private activePromise: Promise<void> | null = null;
  private connection: FirmwareConnection | null = null;
  private unsubscribe: (() => void) | null = null;
  private pendingResponses: PendingResponse[] = [];
  private queuedResponses: DfuResponse[] = [];

  constructor(deps: R1DfuTransferDeps) {
    this.transport = deps.transport;
    this.provisioner = deps.provisioner;
    this.timing = { ...DEFAULT_R1_DFU_TIMING, ...deps.timing };
    this.now = deps.now ?? (() => Date.now());
    this.onState = deps.onState;
    this.onLog = deps.onLog;
    this.state = {
      status: 'idle',
      phase: 'idle',
      label: 'R1 DFU idle',
      progress: 0,
      error: null,
      target: null,
      updatedAtMs: this.now(),
      version: null,
      objectKind: null,
      bytesSent: 0,
      bytesTotal: 0,
      maxObjectSize: null,
    };
  }

  get currentState(): R1DfuState {
    return this.state;
  }

  private publish(patch: Partial<R1DfuState>): void {
    this.state = { ...this.state, ...patch, updatedAtMs: this.now() };
    this.onState?.(this.state);
  }

  private log(label: string, summary: string): void {
    this.onLog?.({ label, summary });
  }

  private transition(
    status: R1DfuState['status'],
    phase: string,
    label: string,
    patch: Partial<R1DfuState> = {},
  ): void {
    this.publish({ status, phase, label, error: null, ...patch });
  }

  private fail(error: unknown): void {
    const code = errorCode(error, 'r1_dfu_failed');
    const message = errorMessage(error);
    this.publish({
      status: 'failed',
      phase: 'failed',
      label: `R1 DFU failed: ${message}`,
      error: { code, message },
    });
    this.log('R1_DFU_FAILED', `${code}: ${message}`);
  }

  private cancelled(): void {
    this.publish({
      status: 'cancelled',
      phase: 'cancelled',
      label: 'R1 DFU cancelled',
      error: null,
    });
    this.log('R1_DFU_CANCELLED', 'R1 DFU cancelled by user');
  }

  start(device: ScannedDevice): Promise<void> {
    if (this.activePromise !== null) {
      return Promise.reject(new R1DfuError('r1_dfu_busy', 'An R1 DFU transfer is already running'));
    }
    const controller = new AbortController();
    this.controller = controller;
    const run = this.run(device, controller.signal);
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

  private async run(device: ScannedDevice, signal: AbortSignal): Promise<void> {
    this.publish({
      status: 'preparing',
      phase: 'verifying',
      label: 'Verifying pinned R1 firmware',
      progress: 0,
      error: null,
      target: firmwareTarget(device, null),
      version: null,
      objectKind: null,
      bytesSent: 0,
      bytesTotal: 0,
      maxObjectSize: null,
    });
    let pkg: VerifiedR1Package;
    try {
      const [family] = DeviceClassifier.classify(device.name);
      if (device.role !== 'r1' || (family !== DeviceFamily.R1 && family !== DeviceFamily.UNKNOWN)) {
        throw new R1DfuError('wrong_r1_device', `Refusing R1 DFU for device '${device.name}'`);
      }
      pkg = await this.provisioner.prepareR1Package(signal);
      if (signal.aborted) throw new R1DfuCancelledError();
      this.publish({
        version: pkg.version,
        bytesTotal: pkg.bin.length,
        label: `R1 DFU ${pkg.version} verified (${pkg.dat.length}B init, ${pkg.bin.length}B app)`,
      });
    } catch (error) {
      if (error instanceof R1DfuCancelledError || signal.aborted) this.cancelled();
      else this.fail(error);
      return;
    }
    try {
      await this.enterBootloaderAndConnect(device, signal);
      await this.transferInitObject(pkg, signal);
      const maxObjectSize = await this.transferAppObjects(pkg, signal);
      this.transition('completed', 'completed', 'R1 DFU complete — ring restarts; reconnect from Devices', {
        progress: 100,
        objectKind: null,
        bytesSent: pkg.bin.length,
        bytesTotal: pkg.bin.length,
        maxObjectSize,
      });
      this.log('R1_DFU_COMPLETE', `R1 ${pkg.version} transferred; ring restarts`);
    } catch (error) {
      if (error instanceof R1DfuCancelledError || signal.aborted) this.cancelled();
      else this.fail(error);
    } finally {
      await this.cleanupConnection();
    }
  }

  private async connectDevice(
    device: ScannedDevice,
    profile: FirmwareLinkProfile,
    signal: AbortSignal,
  ): Promise<Outcome<FirmwareConnection>> {
    let outcome;
    try {
      outcome = await this.transport.connectFirmware(device, profile, signal);
    } catch (error) {
      throw new R1DfuError('r1_dfu_connect_failed', `R1 DFU connect failed: ${errorMessage(error)}`);
    }
    if (signal.aborted) {
      if (outcome.ok) await outcome.value.disconnect().catch(() => {});
      throw new R1DfuCancelledError();
    }
    if (!outcome.ok) return outcome;
    const connection = outcome.value;
    if (connection.role !== 'r1') {
      await connection.disconnect().catch(() => {});
      throw new R1DfuError('wrong_r1_device', `Connected ${connection.role}, expected r1`);
    }
    if (connection.capabilities?.r1Dfu === false) {
      await connection.disconnect().catch(() => {});
      throw new R1DfuError('r1_dfu_unsupported', 'Transport reports R1 DFU is unsupported');
    }
    return outcome;
  }

  /**
   * A ring in application mode exposes FE59 with the buttonless characteristic;
   * its bootloader exposes FE59 without it. Only that discovery result means the
   * ring already runs the bootloader. Kotlin FirmwareUpdater collapses every
   * probe failure into one boolean and tries the bootloader anyway, so a timeout
   * or out-of-range ring there fails later at the bootloader connect; this port
   * fails at the probe instead, with the probe's own error.
   */
  private async enterBootloaderAndConnect(device: ScannedDevice, signal: AbortSignal): Promise<void> {
    this.transition('connecting', 'buttonless', 'R1 DFU application-mode buttonless entry', {
      progress: 0,
    });
    const probe = await this.connectDevice(device, 'r1_dfu_buttonless', signal);
    if (probe.ok) {
      const buttonless = await this.subscribeButtonless(probe.value);
      if (!buttonless.ok) throw transportFailure(buttonless.error, 'buttonless subscribe');
      await this.sendEnterBootloader(buttonless.value, signal);
    } else if (BUTTONLESS_ABSENT_CODES.has(probe.error.code)) {
      this.log(
        'R1_DFU_BOOTLOADER_MODE',
        `Buttonless DFU unavailable (${probe.error.code}); assuming DFU bootloader mode`,
      );
      await abortableDelay(this.timing.bootloaderProbeDelayMs, signal);
    } else {
      throw transportFailure(probe.error, 'buttonless entry');
    }
    if (signal.aborted) throw new R1DfuCancelledError();
    this.transition('connecting', 'dfu-connect', 'Connecting R1 DFU bootloader (FE59)', {
      progress: 1,
    });
    const opened = await this.connectDevice(device, 'r1_dfu_bootloader', signal);
    if (!opened.ok) throw transportFailure(opened.error, 'bootloader connect');
    const dfu = opened.value;
    try {
      const subscribed = await dfu.subscribe(R1DfuProto.DFU_CONTROL);
      if (!subscribed.ok) throw transportFailure(subscribed.error, 'control subscribe');
      const mtu = await dfu.requestMtu(23);
      if (!mtu.ok) throw transportFailure(mtu.error, 'MTU request');
      if (mtu.value < 23) {
        throw new R1DfuError('r1_dfu_mtu_low', `R1 DFU MTU ${mtu.value} is below 23`);
      }
    } catch (error) {
      await dfu.disconnect().catch(() => {});
      throw error;
    }
    this.connection = dfu;
    this.unsubscribe = dfu.onNotification((notification) => this.handleNotification(notification));
    this.log('R1_DFU_CONNECTED', `R1 DFU bootloader connected mtu=${dfu.mtu}`);
  }

  /** Disconnects the probe when its CCCD cannot be enabled. */
  private async subscribeButtonless(probe: FirmwareConnection): Promise<Outcome<FirmwareConnection>> {
    const subscribed = await probe.subscribe(R1DfuProto.DFU_BUTTONLESS);
    if (subscribed.ok) return { ok: true, value: probe };
    await probe.disconnect().catch(() => {});
    return subscribed;
  }

  private async sendEnterBootloader(probe: FirmwareConnection, signal: AbortSignal): Promise<void> {
    try {
      this.log('R1_DFU_BUTTONLESS', 'R1 application mode detected; sending ENTER_BOOTLOADER');
      const wrote = await probe.write(
        R1DfuProto.DFU_BUTTONLESS,
        R1DfuProto.enterBootloaderPayload(),
        true,
      );
      if (!wrote.ok) throw transportFailure(wrote.error, 'buttonless write');
      const timeout = probe.capabilities?.backend === 'hardware'
        ? this.timing.buttonlessDisconnectTimeoutMs
        : Math.min(300, this.timing.buttonlessDisconnectTimeoutMs);
      const dropped = await this.waitForDisconnect(probe, timeout, signal);
      if (!dropped) {
        this.log('R1_DFU_BUTTONLESS_NO_DISCONNECT', 'No disconnect after buttonless; reconnecting DFU anyway');
      }
    } finally {
      await probe.disconnect().catch(() => {});
    }
    await abortableDelay(this.timing.buttonlessDelayMs, signal);
  }

  private async waitForDisconnect(
    connection: FirmwareConnection,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (!connection.connected) return true;
    if (signal.aborted) throw new R1DfuCancelledError();
    return await new Promise<boolean>((resolve, reject) => {
      let settled = false;
      let poll: DeviceTimer | null = null;
      let timeout: DeviceTimer | null = null;
      let unsubscribe: (() => void) | null = null;
      const cleanup = (): void => {
        deviceClock.clearTimeout(poll);
        deviceClock.clearTimeout(timeout);
        unsubscribe?.();
        signal.removeEventListener('abort', onAbort);
      };
      const finish = (value: boolean): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new R1DfuCancelledError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      unsubscribe = connection.onDisconnected?.(() => finish(true)) ?? null;
      const pollLater = (): void => {
        poll = deviceClock.setTimeout(() => {
          if (connection.connected) pollLater();
          else finish(true);
        }, this.timing.pollIntervalMs);
      };
      pollLater();
      timeout = deviceClock.setTimeout(() => finish(false), timeoutMs);
    });
  }

  private handleNotification(notification: GattNotification): void {
    const response = R1DfuProto.parseResponse(notification.data);
    if (response === null) return;
    const index = this.pendingResponses.findIndex((waiter) => waiter.matches(response));
    if (index < 0) {
      this.queuedResponses.push(response);
      if (this.queuedResponses.length > 64) this.queuedResponses.shift();
      return;
    }
    const waiter = this.pendingResponses[index]!;
    this.pendingResponses.splice(index, 1);
    deviceClock.clearTimeout(waiter.timer);
    waiter.signal.removeEventListener('abort', waiter.onAbort);
    waiter.resolve(response);
  }

  private clearQueuedResponses(): void {
    this.queuedResponses = [];
  }

  private rejectPendingResponses(error: Error): void {
    for (const waiter of this.pendingResponses.splice(0)) {
      deviceClock.clearTimeout(waiter.timer);
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      waiter.reject(error);
    }
  }

  private waitForResponse(
    matches: (response: DfuResponse) => boolean,
    timeoutMs: number,
    signal: AbortSignal,
    description: string,
  ): { readonly promise: Promise<DfuResponse>; readonly cancel: (error: Error) => void } {
    const queuedIndex = this.queuedResponses.findIndex(matches);
    if (queuedIndex >= 0) {
      const [queued] = this.queuedResponses.splice(queuedIndex, 1);
      return {
        promise: Promise.resolve(queued!),
        cancel: () => {},
      };
    }
    let waiter: PendingResponse | null = null;
    let rejectFn: (error: Error) => void = () => {};
    const promise = new Promise<DfuResponse>((resolve, reject) => {
      rejectFn = reject;
      if (signal.aborted) {
        reject(new R1DfuCancelledError());
        return;
      }
      const onAbort = (): void => {
        if (waiter === null) return;
        const index = this.pendingResponses.indexOf(waiter);
        if (index >= 0) this.pendingResponses.splice(index, 1);
        deviceClock.clearTimeout(waiter.timer);
        reject(new R1DfuCancelledError());
      };
      const timer = deviceClock.setTimeout(() => {
        if (waiter !== null) {
          const index = this.pendingResponses.indexOf(waiter);
          if (index >= 0) this.pendingResponses.splice(index, 1);
        }
        signal.removeEventListener('abort', onAbort);
        reject(new R1DfuError('r1_dfu_timeout', `R1 DFU response timeout (${description})`));
      }, timeoutMs);
      waiter = { matches, resolve, reject, timer, onAbort, signal };
      signal.addEventListener('abort', onAbort, { once: true });
      this.pendingResponses.push(waiter);
    });
    void promise.catch(() => undefined);
    return {
      promise,
      cancel: (error: Error) => {
        if (waiter !== null) {
          const index = this.pendingResponses.indexOf(waiter);
          if (index >= 0) this.pendingResponses.splice(index, 1);
          deviceClock.clearTimeout(waiter.timer);
          waiter.signal.removeEventListener('abort', waiter.onAbort);
        }
        rejectFn(error);
      },
    };
  }

  private requireConnection(): FirmwareConnection {
    if (this.connection === null) {
      throw new R1DfuError('r1_dfu_disconnected', 'R1 DFU connection is not open');
    }
    return this.connection;
  }

  private async sendControl(
    payload: Uint8Array,
    expectedOp: number,
    signal: AbortSignal,
    description: string,
  ): Promise<DfuResponse> {
    const connection = this.requireConnection();
    this.clearQueuedResponses();
    const waiter = this.waitForResponse(
      (response) => response.op === expectedOp,
      this.timing.responseTimeoutMs,
      signal,
      description,
    );
    try {
      if (signal.aborted) throw new R1DfuCancelledError();
      const wrote = await connection.write(R1DfuProto.DFU_CONTROL, payload, true);
      if (!wrote.ok) throw transportFailure(wrote.error, `${description} write`);
      const response = await waiter.promise;
      if (!response.ok) {
        throw new R1DfuError(
          'r1_dfu_command_rejected',
          `R1 DFU ${description} status=${response.status}`,
        );
      }
      return response;
    } catch (error) {
      waiter.cancel(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  private async select(type: number, signal: AbortSignal): Promise<DfuSelectResult> {
    const response = await this.sendControl(
      R1DfuProto.selectPayload(type),
      R1DfuProto.Op.SELECT,
      signal,
      `SELECT(${type})`,
    );
    const result = R1DfuProto.parseSelectResult(response);
    if (result === null) throw new R1DfuError('r1_dfu_select_parse', 'SELECT response parse failed');
    return result;
  }

  private async create(type: number, size: number, signal: AbortSignal): Promise<void> {
    await this.sendControl(
      R1DfuProto.createObjectPayload(type, size),
      R1DfuProto.Op.CREATE,
      signal,
      `CREATE(${type},${size})`,
    );
  }

  private async setPrn(interval: number, signal: AbortSignal): Promise<void> {
    await this.sendControl(
      R1DfuProto.setPrnPayload(interval),
      R1DfuProto.Op.SET_PRN,
      signal,
      `SET_PRN(${interval})`,
    );
  }

  private async calcCrc(signal: AbortSignal): Promise<readonly [number, number]> {
    const response = await this.sendControl(
      R1DfuProto.calcCrcPayload(),
      R1DfuProto.Op.CALC_CRC,
      signal,
      'CALC_CRC',
    );
    const result = R1DfuProto.parseCalcCrcResult(response);
    if (result === null) throw new R1DfuError('r1_dfu_calc_crc_parse', 'CALC_CRC response parse failed');
    return result;
  }

  private async execute(signal: AbortSignal): Promise<void> {
    await this.sendControl(
      R1DfuProto.executePayload(),
      R1DfuProto.Op.EXECUTE,
      signal,
      'EXECUTE',
    );
  }

  private async writePackets(
    source: Uint8Array,
    from: number,
    to: number,
    prn: number,
    signal: AbortSignal,
    onProgress: (sentBytes: number) => void,
  ): Promise<void> {
    const connection = this.requireConnection();
    const packets = R1DfuProto.packets(source, from, to);
    for (let index = 0; index < packets.length; index += 1) {
      if (signal.aborted) throw new R1DfuCancelledError();
      const count = index + 1;
      const boundary = prn > 0 && count % prn === 0;
      let receiptWaiter: { readonly promise: Promise<DfuResponse>; readonly cancel: (error: Error) => void } | null = null;
      if (boundary) {
        this.clearQueuedResponses();
        receiptWaiter = this.waitForResponse(
          (response) => response.op === R1DfuProto.Op.CALC_CRC,
          this.timing.prnTimeoutMs,
          signal,
          'PRN receipt',
        );
      }
      try {
        const wrote = await connection.write(R1DfuProto.DFU_PACKET, packets[index]!, false);
        if (!wrote.ok) throw transportFailure(wrote.error, 'packet write');
        if (receiptWaiter !== null) {
          const response = await receiptWaiter.promise;
          if (!response.ok) {
            throw new DfuCrcError('r1_dfu_prn_failed', `PRN receipt status=${response.status}`);
          }
          const receipt = R1DfuProto.parseReceipt(response);
          if (receipt === null) {
            throw new DfuCrcError('r1_dfu_prn_parse', 'PRN receipt parse failed');
          }
          const [offset, crc] = receipt;
          const covered = Math.min(count * R1DfuProto.PACKET_BYTES, to - from);
          const expectedOffset = (from + covered) | 0;
          if (offset !== expectedOffset) {
            throw new DfuCrcError(
              'r1_dfu_crc_mismatch',
              `PRN offset mismatch offset=${offset} expected=${expectedOffset}`,
            );
          }
          const expectedCrc = R1DfuProto.crc32(source, expectedOffset);
          if (crc !== expectedCrc) {
            throw new DfuCrcError(
              'r1_dfu_crc_mismatch',
              `PRN CRC mismatch offset=${offset} crc=${hex32(crc)} expected=${hex32(expectedCrc)}`,
            );
          }
        }
      } catch (error) {
        receiptWaiter?.cancel(error instanceof Error ? error : new Error(String(error)));
        throw error;
      }
      const covered = Math.min(count * R1DfuProto.PACKET_BYTES, to - from);
      if (count % this.timing.packetProgressEvery === 0 || index === packets.length - 1) {
        onProgress(from + covered);
      }
    }
  }

  private async transferInitObject(pkg: VerifiedR1Package, signal: AbortSignal): Promise<void> {
    this.transition('transferring', 'init', 'R1 DFU init packets (application.dat)', {
      progress: 1,
      objectKind: 'init',
      bytesSent: 0,
      bytesTotal: pkg.dat.length,
      label: `R1 DFU init packets (${pkg.dat.length}B)`,
    });
    await this.setPrn(0, signal);
    const selected = await this.select(R1DfuProto.ObjType.COMMAND, signal);
    this.publish({ maxObjectSize: selected.maxSize });
    if (selected.maxSize < pkg.dat.length) {
      throw new R1DfuError(
        'r1_dfu_max_size',
        `init object maxSize ${selected.maxSize} < ${pkg.dat.length}`,
      );
    }
    if (selected.offset < 0 || selected.offset > pkg.dat.length) {
      throw new R1DfuError(
        'r1_dfu_offset_invalid',
        `init offset ${selected.offset} is outside init length ${pkg.dat.length}`,
      );
    }
    const resumeCrc = R1DfuProto.crc32(pkg.dat, selected.offset);
    const canResume = selected.offset > 0
      && selected.offset <= pkg.dat.length
      && resumeCrc === selected.crc;
    const reportInitProgress = (sent: number): void => {
      const progress = Math.min(2, 1 + Math.floor((sent * 100) / Math.max(1, pkg.dat.length)) / 100);
      this.publish({ bytesSent: sent, progress });
    };
    if (canResume) {
      if (selected.offset === pkg.dat.length) {
        await this.execute(signal);
        this.log('R1_DFU_INIT_RESUME', `init object already complete at ${selected.offset}B`);
      } else {
        await this.writePackets(pkg.dat, selected.offset, pkg.dat.length, 0, signal, reportInitProgress);
        const [offset, crc] = await this.calcCrc(signal);
        const expectedCrc = R1DfuProto.crc32(pkg.dat, pkg.dat.length);
        if (offset !== pkg.dat.length || crc !== expectedCrc) {
          throw new DfuCrcError(
            'r1_dfu_crc_mismatch',
            `init CRC mismatch offset=${offset}/${pkg.dat.length} crc=${hex32(crc)}/${hex32(expectedCrc)}`,
          );
        }
        await this.execute(signal);
        this.log('R1_DFU_INIT_RESUME', `init object resumed at ${selected.offset}B`);
      }
    } else {
      await this.create(R1DfuProto.ObjType.COMMAND, pkg.dat.length, signal);
      await this.writePackets(pkg.dat, 0, pkg.dat.length, 0, signal, reportInitProgress);
      const [offset, crc] = await this.calcCrc(signal);
      const expectedCrc = R1DfuProto.crc32(pkg.dat, pkg.dat.length);
      if (offset !== pkg.dat.length || crc !== expectedCrc) {
        throw new DfuCrcError(
          'r1_dfu_crc_mismatch',
          `init CRC mismatch offset=${offset}/${pkg.dat.length} crc=${hex32(crc)}/${hex32(expectedCrc)}`,
        );
      }
      await this.execute(signal);
      this.log('R1_DFU_INIT', `init object transferred ${pkg.dat.length}B`);
    }
    this.publish({ bytesSent: pkg.dat.length, progress: 2 });
  }

  private async transferAppObjects(pkg: VerifiedR1Package, signal: AbortSignal): Promise<number> {
    this.publish({
      status: 'transferring',
      phase: 'data',
      objectKind: 'data',
      progress: 2,
      bytesSent: 0,
      bytesTotal: pkg.bin.length,
      label: 'Preparing R1 DFU app image',
      error: null,
    });
    await this.setPrn(R1DfuProto.PRN_INTERVAL, signal);
    const firstSelect = await this.select(R1DfuProto.ObjType.DATA, signal);
    const maxSize = firstSelect.maxSize > 0 ? firstSelect.maxSize : DEFAULT_DATA_OBJECT_SIZE;
    this.publish({ maxObjectSize: maxSize });
    let offset = firstSelect.offset;
    if (offset < 0 || offset > pkg.bin.length) {
      throw new R1DfuError(
        'r1_dfu_offset_invalid',
        `DFU offset ${firstSelect.offset} is outside app length ${pkg.bin.length}`,
      );
    }
    const reportedCrcMatches = offset > 0 && R1DfuProto.crc32(pkg.bin, offset) === firstSelect.crc;
    if (offset > 0 && !reportedCrcMatches) {
      const remainder = offset % maxSize;
      offset = remainder === 0 ? Math.max(0, offset - maxSize) : offset - remainder;
      this.log(
        'R1_DFU_REWIND',
        `R1 DFU CRC mismatch at ${firstSelect.offset}B -> rewinding to object start ${offset}B`,
      );
    } else if (reportedCrcMatches && offset === pkg.bin.length) {
      await this.execute(signal);
      this.log('R1_DFU_RESUME', 'R1 DFU already complete; EXECUTE resent');
      this.publish({ bytesSent: pkg.bin.length, progress: 100 });
      return maxSize;
    } else if (reportedCrcMatches && offset > 0 && offset % maxSize === 0) {
      await this.execute(signal);
      this.log('R1_DFU_RESUME', `boundary offset=${offset}B; previous EXECUTE resent`);
    } else if (reportedCrcMatches && offset > 0 && offset % maxSize !== 0) {
      const boundary = Math.min(pkg.bin.length, offset + (maxSize - (offset % maxSize)));
      await this.writePackets(
        pkg.bin,
        offset,
        boundary,
        R1DfuProto.PRN_INTERVAL,
        signal,
        (sent) => this.reportAppProgress(sent, pkg.bin.length, 'R1 DFU resume check'),
      );
      const [crcOffset, crc] = await this.calcCrc(signal);
      const expectedCrc = R1DfuProto.crc32(pkg.bin, boundary);
      if (crcOffset !== boundary || crc !== expectedCrc) {
        throw new DfuCrcError(
          'r1_dfu_crc_mismatch',
          `resume object CRC mismatch off=${crcOffset}/${boundary} crc=${hex32(crc)}/${hex32(expectedCrc)}`,
        );
      }
      await this.execute(signal);
      offset = boundary;
      this.log('R1_DFU_RESUME', `R1 DFU resumed at ${offset}B`);
    }
    while (offset < pkg.bin.length) {
      const end = Math.min(offset + maxSize, pkg.bin.length);
      const objectEnd = end;
      let objectOk = false;
      let lastError: unknown = null;
      for (let attempt = 1; attempt <= this.timing.objectAttempts; attempt += 1) {
        if (signal.aborted) throw new R1DfuCancelledError();
        try {
          await this.create(R1DfuProto.ObjType.DATA, objectEnd - offset, signal);
          if (offset === 0) await abortableDelay(this.timing.firstDataObjectSettleMs, signal);
          await this.writePackets(
            pkg.bin,
            offset,
            objectEnd,
            R1DfuProto.PRN_INTERVAL,
            signal,
            (sent) => this.reportAppProgress(sent, pkg.bin.length, `R1 DFU app ${sent}/${pkg.bin.length}`),
          );
          const [crcOffset, crc] = await this.calcCrc(signal);
          const expectedCrc = R1DfuProto.crc32(pkg.bin, objectEnd);
          if (crcOffset !== objectEnd || crc !== expectedCrc) {
            throw new DfuCrcError(
              'r1_dfu_crc_mismatch',
              `object CRC mismatch off=${crcOffset}/${objectEnd} crc=${hex32(crc)}/${hex32(expectedCrc)}`,
            );
          }
          objectOk = true;
          break;
        } catch (error) {
          if (error instanceof R1DfuCancelledError || signal.aborted) throw error;
          if (error instanceof DfuCrcError) {
            lastError = error;
            this.log(
              'R1_DFU_OBJECT_RETRY',
              `${offset}/${objectEnd} attempt ${attempt}/${this.timing.objectAttempts}: ${error.message}`,
            );
            if (attempt >= this.timing.objectAttempts) {
              throw new R1DfuError(error.code, error.message);
            }
            await abortableDelay(this.timing.objectRetrySettleMs, signal);
            continue;
          }
          throw error;
        }
      }
      if (!objectOk) {
        throw new R1DfuError('r1_dfu_object_failed', errorMessage(lastError));
      }
      await this.execute(signal);
      offset = objectEnd;
      this.publish({
        bytesSent: offset,
        progress: Math.min(99, Math.round(2 + (offset * 97) / pkg.bin.length)),
        label: `R1 DFU app ${offset}/${pkg.bin.length}`,
      });
    }
    return maxSize;
  }

  private reportAppProgress(sentBytes: number, totalBytes: number, label: string): void {
    this.publish({
      bytesSent: sentBytes,
      progress: Math.min(99, Math.round(2 + (sentBytes * 97) / Math.max(1, totalBytes))),
      label,
    });
  }

  private async cleanupConnection(): Promise<void> {
    this.rejectPendingResponses(new R1DfuCancelledError());
    this.clearQueuedResponses();
    this.unsubscribe?.();
    this.unsubscribe = null;
    const connection = this.connection;
    this.connection = null;
    if (connection !== null) {
      await connection.disconnect().catch(() => {});
    }
  }
}
