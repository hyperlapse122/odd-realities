import { DeviceClassifier, DeviceFamily, Side } from '@hyperlapse122/odd-realities-protocol';

import type {
  AppError,
  DiscoveredGattService,
  DeviceRole,
  FirmwareLinkProfile,
  GattConnection,
  GattNotification,
  GattTransport,
  Outcome,
  ScannedDevice,
  TransportCapabilities,
} from './types.js';
import type {
  BondStatus,
  EnsureBondResult,
  UnbondResult,
} from './even-bond.js';
import { decodeBase64, encodeBase64 } from './ble-plx-base64.js';
import { BLE_PLX_UUIDS, normalizeUuid } from './ble-plx-uuids.js';
import {
  APP_LINK_REQUIREMENTS,
  FIRMWARE_LINK_PROFILES,
  missingGattRequirement,
  type GattRequirement,
} from './firmware-profiles.js';
import {
  DEFAULT_BLE_PLX_CONFIG,
  type BleCharacteristicLike,
  type BleConnectionOptions,
  type BleErrorLike,
  type BleManagerLike,
  type BlePlxPlatform,
  type BlePlxTransportConfig,
  type BleScanDeviceLike,
  type BleScanOptions,
  type BleSubscriptionLike,
} from './ble-plx-types.js';
import {
  appError,
  failOutcome,
  mapBleFailure,
  messageOf,
  okOutcome,
} from './ble-plx-errors.js';

const DEFAULT_ATT_MTU = 23;
const MAX_ATT_MTU = 517;
const SCAN_BUFFER_LIMIT = 64;
const SCAN_SEEN_LIMIT = 512;
const SCAN_OPTIONS: BleScanOptions = Object.freeze({ scanMode: 'lowLatency' });
const MAC_ADDRESS = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;

export class BleTransportError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean, cause?: string) {
    super(cause === undefined ? message : `${message}: ${cause}`);
    this.name = 'BleTransportError';
    this.code = code;
    this.retryable = retryable;
  }
}

/** What a link must discover, and which notify characteristics it monitors as soon as it opens. */
interface LinkProfile {
  readonly role: Exclude<DeviceRole, 'unknown'>;
  readonly required: readonly GattRequirement[];
  readonly monitored: readonly string[];
}

const APP_PROFILES: Readonly<Record<Exclude<DeviceRole, 'unknown'>, LinkProfile>> = Object.freeze({
  g2_r: { role: 'g2_r', required: APP_LINK_REQUIREMENTS.g2_r, monitored: [BLE_PLX_UUIDS.g2Notify] },
  g2_l: {
    role: 'g2_l',
    required: APP_LINK_REQUIREMENTS.g2_l,
    monitored: [BLE_PLX_UUIDS.g2Notify, BLE_PLX_UUIDS.g2RawNotify],
  },
  r1: { role: 'r1', required: APP_LINK_REQUIREMENTS.r1, monitored: [BLE_PLX_UUIDS.ringNotify] },
});

/** Firmware links subscribe explicitly, so they monitor nothing up front. */
function firmwareLinkProfile(
  role: Exclude<DeviceRole, 'unknown'>,
  profile: FirmwareLinkProfile,
): LinkProfile {
  return { role, required: FIRMWARE_LINK_PROFILES[profile].required, monitored: [] };
}

function roleForName(name: string): Exclude<DeviceRole, 'unknown'> | 'unknown' {
  const [family, side] = DeviceClassifier.classify(name);
  if (family === DeviceFamily.G2) {
    if (side === Side.LEFT) return 'g2_l';
    // Legacy chooseG2Target treats a G2 without side suffix as the command channel.
    return 'g2_r';
  }
  if (family === DeviceFamily.R1) return 'r1';
  return 'unknown';
}

export function isMacAddress(value: string): boolean {
  return MAC_ADDRESS.test(value);
}

function runBle<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return operation();
  } catch (error) {
    return Promise.reject(error);
  }
}

interface LinkedSignal {
  readonly signal: AbortSignal;
  dispose(): void;
}

function linkSignals(...signals: readonly (AbortSignal | undefined)[]): LinkedSignal {
  const controller = new AbortController();
  const registrations: Array<{ signal: AbortSignal; listener: () => void }> = [];
  const abort = (): void => {
    if (!controller.signal.aborted) controller.abort();
  };
  for (const signal of signals) {
    if (signal === undefined) continue;
    if (signal.aborted) {
      abort();
      break;
    }
    const listener = (): void => abort();
    signal.addEventListener('abort', listener, { once: true });
    registrations.push({ signal, listener });
  }
  return {
    signal: controller.signal,
    dispose: () => {
      for (const registration of registrations) {
        registration.signal.removeEventListener('abort', registration.listener);
      }
    },
  };
}

type BoundResult<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'error'; readonly error: AppError }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'closed' };

interface BoundOptions {
  readonly timeoutMs: number;
  readonly timeoutError: () => AppError;
  readonly signal?: AbortSignal;
  readonly linkSignal?: AbortSignal;
  readonly fallbackCode: string;
  readonly onTimeout?: () => void;
  readonly onAbort?: () => void;
  readonly onLinkClosed?: () => void;
}

function raceWithBound<T>(promise: Promise<T>, options: BoundOptions): Promise<BoundResult<T>> {
  return new Promise<BoundResult<T>>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const onAbort = (): void => {
      options.onAbort?.();
      finish({ kind: 'aborted' });
    };
    const onLinkClosed = (): void => {
      options.onLinkClosed?.();
      finish({ kind: 'closed' });
    };
    const cleanup = (): void => {
      if (timer !== null) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      options.linkSignal?.removeEventListener('abort', onLinkClosed);
    };
    const finish = (result: BoundResult<T>): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    promise.then(
      (value) => finish({ kind: 'ok', value }),
      (error: unknown) => finish({ kind: 'error', error: mapBleFailure(error, options.fallbackCode) }),
    );

    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    if (options.linkSignal?.aborted) {
      onLinkClosed();
      return;
    }
    timer = setTimeout(() => {
      options.onTimeout?.();
      finish({ kind: 'error', error: options.timeoutError() });
    }, options.timeoutMs);
    options.signal?.addEventListener('abort', onAbort, { once: true });
    options.linkSignal?.addEventListener('abort', onLinkClosed, { once: true });
  });
}

interface MonitorRecord {
  readonly subscription: BleSubscriptionLike;
  readonly transactionId: string;
  readonly serviceUuid: string;
}

interface WriteRequest {
  readonly serviceUuid: string;
  readonly characteristicUuid: string;
  readonly base64: string;
  readonly withResponse: boolean;
  readonly resolve: (outcome: Outcome<void>) => void;
}

interface LinkOptions {
  readonly manager: BleManagerLike;
  readonly config: BlePlxTransportConfig;
  readonly capabilities: TransportCapabilities;
  readonly deviceId: string;
  readonly role: Exclude<DeviceRole, 'unknown'>;
  readonly generation: number;
  readonly profile: LinkProfile;
  readonly onClosed: () => void;
}

class BlePlxLink implements GattConnection {
  readonly role: Exclude<DeviceRole, 'unknown'>;
  readonly generation: number;
  readonly capabilities: TransportCapabilities;

  private readonly manager: BleManagerLike;
  private readonly config: BlePlxTransportConfig;
  private readonly deviceId: string;
  private readonly profile: LinkProfile;
  private readonly serviceByCharacteristic = new Map<string, string>();
  private discoveredServices: readonly DiscoveredGattService[] | null = null;
  private readonly monitors = new Map<string, MonitorRecord>();
  private readonly listeners = new Set<(notification: GattNotification) => void>();
  private readonly writeQueue: WriteRequest[] = [];
  private readonly linkAbort = new AbortController();

  private readonly onClosed: () => void;
  private writeInFlight: WriteRequest | null = null;
  private disconnectSubscription: BleSubscriptionLike | null = null;
  private shutdownPromise: Promise<void> | null = null;
  private transactionCounter = 0;
  private state: 'connecting' | 'ready' | 'closed' = 'connecting';
  private currentMtu = DEFAULT_ATT_MTU;
  private failure: AppError | null = null;
  private closedOnce = false;

  constructor(options: LinkOptions) {
    this.manager = options.manager;
    this.config = options.config;
    this.capabilities = options.capabilities;
    this.deviceId = options.deviceId;
    this.role = options.role;
    this.generation = options.generation;
    this.profile = options.profile;
    this.onClosed = options.onClosed;
  }

  get mtu(): number {
    return this.currentMtu;
  }

  get discoveredGatt(): readonly DiscoveredGattService[] | null {
    return this.discoveredServices;
  }

  get connected(): boolean {
    return this.state === 'ready' && !this.linkAbort.signal.aborted;
  }

  onDisconnected(listener: (error: AppError) => void): () => void {
    const notify = (): void => {
      listener(this.failure ?? appError('disconnected', 'Device disconnected', true));
    };
    const signal = this.linkAbort.signal;
    if (signal.aborted) notify();
    else signal.addEventListener('abort', notify, { once: true });
    return () => signal.removeEventListener('abort', notify);
  }


  onNotification(listener: (notification: GattNotification) => void): () => void {
    if (this.isClosed()) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async write(
    characteristic: string,
    data: Uint8Array,
    withResponse = false,
  ): Promise<Outcome<void>> {
    if (!this.isReady()) {
      return failOutcome('disconnected', 'Connection is not ready', true);
    }
    const characteristicUuid = normalizeUuid(characteristic);
    const serviceUuid = this.serviceByCharacteristic.get(characteristicUuid);
    if (serviceUuid === undefined) {
      return failOutcome(
        'unknown_characteristic',
        `Unknown characteristic: ${characteristicUuid}`,
        false,
      );
    }
    if (!(data instanceof Uint8Array)) {
      return failOutcome('invalid_data', 'BLE write data must be a Uint8Array', false);
    }
    const maxPayload = Math.max(0, this.currentMtu - 3);
    if (data.length > maxPayload) {
      return failOutcome(
        'write_too_large',
        `Write of ${data.length} bytes exceeds the ${maxPayload}-byte payload for MTU ${this.currentMtu}`,
        false,
      );
    }
    if (this.writeQueue.length >= this.config.writeQueueLimit) {
      return failOutcome(
        'write_backpressure',
        `Write queue is full (${this.config.writeQueueLimit} pending writes)`,
        true,
      );
    }
    const base64 = encodeBase64(data);
    return await new Promise<Outcome<void>>((resolve) => {
      this.writeQueue.push({
        serviceUuid,
        characteristicUuid,
        base64,
        withResponse,
        resolve,
      });
      this.pumpWrites();
    });
  }

  async read(characteristic: string): Promise<Outcome<Uint8Array>> {
    if (!this.isReady()) {
      return failOutcome('disconnected', 'Connection is not ready', true);
    }
    const characteristicUuid = normalizeUuid(characteristic);
    const serviceUuid = this.serviceByCharacteristic.get(characteristicUuid);
    if (serviceUuid === undefined) {
      return failOutcome(
        'unknown_characteristic',
        `Unknown characteristic: ${characteristicUuid}`,
        false,
      );
    }
    const transactionId = this.nextTransactionId('read');
    const result = await raceWithBound(
      runBle(() =>
        this.manager.readCharacteristicForDevice(
          this.deviceId,
          serviceUuid,
          characteristicUuid,
          transactionId,
        ),
      ),
      {
        timeoutMs: this.config.readTimeoutMs,
        timeoutError: () => appError('read_timeout', 'BLE read timed out', true),
        linkSignal: this.linkAbort.signal,
        fallbackCode: 'read_failed',
        onTimeout: () => {
          void this.safeCancelTransaction(transactionId);
        },
      },
    );
    if (result.kind === 'ok') {
      const encoded = result.value.value;
      if (typeof encoded !== 'string') {
        return failOutcome('read_failed', 'Characteristic read returned no value', true);
      }
      try {
        return okOutcome(decodeBase64(encoded));
      } catch (error) {
        return failOutcome(
          'read_failed',
          'Characteristic read returned invalid base64',
          false,
          messageOf(error),
        );
      }
    }
    if (result.kind === 'error') {
      if (result.error.code === 'disconnected') {
        void this.shutdown(result.error, false);
      }
      return failOutcome(
        result.error.code,
        result.error.message,
        result.error.retryable,
        result.error.cause,
      );
    }
    return failOutcome('disconnected', 'Connection closed during read', true);
  }

  async subscribe(characteristic: string): Promise<Outcome<void>> {
    if (!this.isReady()) {
      return failOutcome('disconnected', 'Connection is not ready', true);
    }
    const characteristicUuid = normalizeUuid(characteristic);
    const serviceUuid = this.serviceByCharacteristic.get(characteristicUuid);
    if (serviceUuid === undefined) {
      return failOutcome(
        'unknown_characteristic',
        `Unknown characteristic: ${characteristicUuid}`,
        false,
      );
    }
    if (this.monitors.has(characteristicUuid)) {
      return okOutcome(undefined);
    }
    try {
      this.startMonitor(characteristicUuid);
    } catch (error) {
      const mapped = mapBleFailure(error, 'monitor_failed');
      return failOutcome(
        'monitor_failed',
        `Failed to monitor ${characteristicUuid}`,
        mapped.retryable,
        mapped.message,
      );
    }
    if (this.isClosed()) {
      const failure = this.failure;
      if (failure !== null) {
        return failOutcome(failure.code, failure.message, failure.retryable, failure.cause);
      }
      return failOutcome('disconnected', 'Connection closed while subscribing', true);
    }
    return okOutcome(undefined);
  }

  async requestMtu(bytes: number): Promise<Outcome<number>> {
    if (!this.isReady()) {
      return failOutcome('disconnected', 'Connection is not ready', true);
    }
    const result = await this.requestMtuAttempt(bytes, { linkSignal: this.linkAbort.signal });
    if (result.kind === 'ok') {
      this.currentMtu = result.value;
      return okOutcome(result.value);
    }
    if (result.kind === 'error') {
      return failOutcome(
        result.error.code,
        result.error.message,
        result.error.retryable,
        result.error.cause,
      );
    }
    return failOutcome('disconnected', 'Connection closed during MTU request', true);
  }

  disconnect(): Promise<void> {
    return this.shutdown(null, true);
  }

  disposeFromTransport(): Promise<void> {
    return this.shutdown(
      appError('transport_disposed', 'Transport was disposed', false),
      true,
    );
  }

  async connect(signal: AbortSignal): Promise<Outcome<GattConnection>> {
    const combined = linkSignals(signal, this.linkAbort.signal);
    const opSignal = combined.signal;
    try {
      if (this.isClosed()) return this.failedConnectOutcome();
      let acceptConnection = true;
      const connectionOptions: BleConnectionOptions = {
        autoConnect: false,
        timeout: this.config.connectTimeoutMs,
      };
      const rawConnect = runBle(() =>
        this.manager.connectToDevice(this.deviceId, connectionOptions),
      );
      const guardedConnect = rawConnect.then((device) => {
        if (!acceptConnection || this.isClosed() || opSignal.aborted) {
          void this.cancelNativeConnection();
        }
        return device;
      });
      const connectResult = await raceWithBound(guardedConnect, {
        timeoutMs: this.config.connectTimeoutMs,
        timeoutError: () => appError('connect_timeout', 'Bluetooth connection timed out', true),
        signal: opSignal,
        fallbackCode: 'connect_failed',
        onTimeout: () => {
          void this.cancelNativeConnection();
        },
        onAbort: () => {
          void this.cancelNativeConnection();
        },
      });
      if (connectResult.kind !== 'ok') {
        acceptConnection = false;
        return await this.failConnect(this.resultError(connectResult, 'Connection failed'));
      }
      if (this.isClosed() || opSignal.aborted) {
        acceptConnection = false;
        return await this.failConnect(
          this.failure ??
            (opSignal.aborted
              ? appError('aborted', 'Connection aborted', true)
              : appError('disconnected', 'Connection closed during setup', true)),
        );
      }
      try {
        this.disconnectSubscription = this.manager.onDeviceDisconnected(
          this.deviceId,
          (error) => {
            if (this.isClosed()) return;
            const mapped =
              error === null
                ? appError('disconnected', 'Device disconnected', true)
                : mapBleFailure(error, 'disconnected');
            void this.shutdown(mapped, false);
          },
        );
      } catch (error) {
        const mapped = mapBleFailure(error, 'monitor_failed');
        return await this.failConnect(
          appError(
            'monitor_failed',
            'Failed to observe device disconnection',
            mapped.retryable,
            mapped.message,
          ),
        );
      }

      const discoverResult = await raceWithBound(
        runBle(() =>
          this.manager.discoverAllServicesAndCharacteristicsForDevice(this.deviceId),
        ),
        {
          timeoutMs: this.config.discoverTimeoutMs,
          timeoutError: () =>
            appError('discovery_timeout', 'Service discovery timed out', true),
          signal: opSignal,
          fallbackCode: 'discovery_failed',
          onAbort: () => {
            void this.cancelNativeConnection();
          },
        },
      );
      if (discoverResult.kind !== 'ok') {
        acceptConnection = false;
        return await this.failConnect(this.resultError(discoverResult, 'Service discovery failed'));
      }

      const enumResult = await raceWithBound(
        this.enumerateServices(opSignal),
        {
          timeoutMs: this.config.discoverTimeoutMs,
          timeoutError: () => appError('discovery_timeout', 'Service discovery timed out', true),
          signal: opSignal,
          fallbackCode: 'discovery_failed',
          onAbort: () => {
            void this.cancelNativeConnection();
          },
        },
      );
      if (enumResult.kind !== 'ok') {
        acceptConnection = false;
        return await this.failConnect(this.resultError(enumResult, 'Service discovery failed'));
      }
      this.serviceByCharacteristic.clear();
      for (const [uuid, serviceUuid] of enumResult.value.serviceByCharacteristic) {
        this.serviceByCharacteristic.set(uuid, serviceUuid);
      }
      this.discoveredServices = enumResult.value.services;
      const validationError = this.validateProfile(
        enumResult.value.serviceUuids,
        enumResult.value.serviceByCharacteristic,
      );
      if (validationError !== null) {
        acceptConnection = false;
        return await this.failConnect(validationError);
      }

      try {
        for (const characteristic of this.profile.monitored) this.startMonitor(characteristic);
      } catch (error) {
        const mapped = mapBleFailure(error, 'monitor_failed');
        return await this.failConnect(
          appError(
            'monitor_failed',
            'Failed to enable notification monitoring',
            mapped.retryable,
            mapped.message,
          ),
        );
      }
      if (this.isClosed()) {
        acceptConnection = false;
        return await this.failedConnectOutcome();
      }

      const mtuResult = await this.requestMtuAttempt(this.config.mtuRequestBytes, {
        signal: opSignal,
      });
      if (mtuResult.kind === 'ok') {
        this.currentMtu = mtuResult.value;
      } else if (mtuResult.kind === 'error') {
        // Legacy fallback: failed or timed-out negotiation stays on the default ATT MTU.
        this.currentMtu = DEFAULT_ATT_MTU;
      } else {
        acceptConnection = false;
        return await this.failConnect(this.resultError(mtuResult, 'MTU negotiation aborted'));
      }
      if (this.isClosed() || opSignal.aborted) {
        acceptConnection = false;
        return await this.failConnect(
          this.failure ??
            (opSignal.aborted
              ? appError('aborted', 'Connection aborted', true)
              : appError('disconnected', 'Connection closed during setup', true)),
        );
      }
      this.state = 'ready';
      return okOutcome(this);
    } catch (error) {
      return await this.failConnect(mapBleFailure(error, 'connect_failed'));
    } finally {
      combined.dispose();
    }
  }

  private async enumerateServices(signal: AbortSignal): Promise<{
    readonly serviceUuids: ReadonlySet<string>;
    readonly serviceByCharacteristic: ReadonlyMap<string, string>;
    readonly services: readonly DiscoveredGattService[];
  }> {
    const services = await this.manager.servicesForDevice(this.deviceId);
    const serviceUuids = new Set<string>();
    const serviceByCharacteristic = new Map<string, string>();
    const inventory: DiscoveredGattService[] = [];
    for (const service of services) {
      if (signal.aborted || this.isClosed()) break;
      const serviceUuid = normalizeUuid(service.uuid);
      serviceUuids.add(serviceUuid);
      const characteristics = await this.manager.characteristicsForDevice(
        this.deviceId,
        service.uuid,
      );
      if (signal.aborted || this.isClosed()) break;
      inventory.push({ uuid: serviceUuid, characteristics: characteristics.map((entry) => normalizeUuid(entry.uuid)) });
      for (const characteristic of characteristics) {
        serviceByCharacteristic.set(normalizeUuid(characteristic.uuid), serviceUuid);
      }
    }
    return { serviceUuids, serviceByCharacteristic, services: inventory };
  }

  private validateProfile(
    serviceUuids: ReadonlySet<string>,
    serviceByCharacteristic: ReadonlyMap<string, string>,
  ): AppError | null {
    return missingGattRequirement(this.profile.required, serviceUuids, serviceByCharacteristic);
  }

  private async requestMtuAttempt(
    requested: number,
    options: { readonly signal?: AbortSignal; readonly linkSignal?: AbortSignal },
  ): Promise<BoundResult<number>> {
    if (!Number.isInteger(requested) || requested < DEFAULT_ATT_MTU || requested > MAX_ATT_MTU) {
      return {
        kind: 'error',
        error: appError(
          'invalid_mtu',
          `MTU must be an integer between ${DEFAULT_ATT_MTU} and ${MAX_ATT_MTU}`,
          false,
        ),
      };
    }
    const transactionId = this.nextTransactionId('mtu');
    const result = await raceWithBound(
      runBle(() => this.manager.requestMTUForDevice(this.deviceId, requested, transactionId)),
      {
        timeoutMs: this.config.mtuTimeoutMs,
        timeoutError: () => appError('mtu_timeout', 'MTU request timed out', true),
        signal: options.signal,
        linkSignal: options.linkSignal,
        fallbackCode: 'mtu_failed',
        onTimeout: () => {
          void this.safeCancelTransaction(transactionId);
        },
      },
    );
    if (result.kind === 'ok') {
      const value = result.value.mtu;
      if (typeof value === 'number' && value > 0) {
        return { kind: 'ok', value };
      }
      return {
        kind: 'error',
        error: appError('mtu_failed', 'MTU response did not contain a positive MTU', true),
      };
    }
    return result;
  }

  private startMonitor(characteristicUuid: string): void {
    const serviceUuid = this.serviceByCharacteristic.get(characteristicUuid);
    if (serviceUuid === undefined) {
      throw appError('unknown_characteristic', `Unknown characteristic: ${characteristicUuid}`, false);
    }
    const transactionId = this.nextTransactionId('monitor');
    const subscription = this.manager.monitorCharacteristicForDevice(
      this.deviceId,
      serviceUuid,
      characteristicUuid,
      (error, characteristic) => {
        this.handleMonitorEvent(characteristicUuid, error, characteristic);
      },
      transactionId,
    );
    if (this.isClosed()) {
      try {
        subscription.remove();
      } catch {
        // The link already failed; cleanup failures are ignored.
      }
      return;
    }
    this.monitors.set(characteristicUuid, { subscription, transactionId, serviceUuid });
  }

  private handleMonitorEvent(
    characteristicUuid: string,
    error: BleErrorLike | null,
    characteristic: BleCharacteristicLike | null,
  ): void {
    if (this.isClosed()) return;
    if (error !== null) {
      const mapped = mapBleFailure(error, 'monitor_failed');
      const failure = appError(
        'monitor_failed',
        `Notification monitor failed for ${characteristicUuid}`,
        mapped.retryable,
        mapped.message,
      );
      void this.shutdown(failure, true);
      return;
    }
    if (characteristic === null) return;
    const encoded = characteristic.value;
    if (typeof encoded !== 'string') return;
    let data: Uint8Array;
    try {
      data = decodeBase64(encoded);
    } catch {
      return;
    }
    if (this.state !== 'ready' || this.isClosed()) return;
    const notification: GattNotification = { characteristic: characteristicUuid, data };
    for (const listener of [...this.listeners]) {
      try {
        listener(notification);
      } catch {
        // One notification listener must not break delivery to other listeners.
      }
    }
  }

  private pumpWrites(): void {
    if (this.state !== 'ready' || this.isClosed() || this.writeInFlight !== null) return;
    const next = this.writeQueue.shift();
    if (next === undefined) return;
    this.writeInFlight = next;
    const transactionId = this.nextTransactionId('write');
    const writePromise = runBle(() =>
      next.withResponse
        ? this.manager.writeCharacteristicWithResponseForDevice(
            this.deviceId,
            next.serviceUuid,
            next.characteristicUuid,
            next.base64,
            transactionId,
          )
        : this.manager.writeCharacteristicWithoutResponseForDevice(
            this.deviceId,
            next.serviceUuid,
            next.characteristicUuid,
            next.base64,
            transactionId,
          ),
    );
    void raceWithBound(writePromise, {
      timeoutMs: this.config.writeTimeoutMs,
      timeoutError: () => appError('write_timeout', 'BLE write timed out', true),
      linkSignal: this.linkAbort.signal,
      fallbackCode: 'write_failed',
      onTimeout: () => {
        void this.safeCancelTransaction(transactionId);
      },
    }).then((result) => {
      if (this.writeInFlight !== next) return;
      this.writeInFlight = null;
      if (result.kind === 'ok') {
        next.resolve(okOutcome(undefined));
        this.pumpWrites();
        return;
      }
      if (result.kind === 'error') {
        next.resolve(
          failOutcome(
            result.error.code,
            result.error.message,
            result.error.retryable,
            result.error.cause,
          ),
        );
        if (result.error.code === 'write_timeout') {
          // Never follow a timed-out write with another write that a late callback could complete.
          void this.shutdown(result.error, true);
          return;
        }
        if (result.error.code === 'disconnected') {
          void this.shutdown(result.error, false);
          return;
        }
        this.pumpWrites();
        return;
      }
      const error = this.failure ?? appError('disconnected', 'Connection closed during write', true);
      next.resolve(failOutcome(error.code, error.message, error.retryable, error.cause));
    });
  }

  private async safeCancelTransaction(transactionId: string): Promise<void> {
    const cancel = this.manager.cancelTransaction;
    if (cancel === undefined) return;
    try {
      await cancel.call(this.manager, transactionId);
    } catch {
      // Cancelling an already completed or unsupported transaction is best-effort.
    }
  }

  private nextTransactionId(kind: string): string {
    this.transactionCounter += 1;
    return `gen-${this.generation}-${kind}-${this.transactionCounter}`;
  }

  private isClosed(): boolean {
    return this.state === 'closed';
  }

  private isReady(): boolean {
    return this.state === 'ready' && !this.linkAbort.signal.aborted;
  }

  private resultError(result: BoundResult<unknown>, fallbackMessage: string): AppError {
    if (result.kind === 'error') return result.error;
    if (this.failure !== null) return this.failure;
    if (result.kind === 'aborted') return appError('aborted', fallbackMessage, true);
    if (result.kind === 'closed') return appError('disconnected', fallbackMessage, true);
    return appError('connect_failed', fallbackMessage, true);
  }

  private async failConnect(error: AppError): Promise<Outcome<GattConnection>> {
    await this.shutdown(error, true);
    const failure = this.failure ?? error;
    return failOutcome(failure.code, failure.message, failure.retryable, failure.cause);
  }

  private async failedConnectOutcome(): Promise<Outcome<GattConnection>> {
    const failure =
      this.failure ?? appError('disconnected', 'Connection closed during setup', true);
    await this.shutdown(failure, true);
    return failOutcome(failure.code, failure.message, failure.retryable, failure.cause);
  }

  private shutdown(error: AppError | null, cancelConnection: boolean): Promise<void> {
    if (error !== null && this.failure === null) this.failure = error;
    if (this.shutdownPromise !== null) return this.shutdownPromise;
    this.state = 'closed';
    if (!this.linkAbort.signal.aborted) this.linkAbort.abort();
    const writeError = this.failure ?? appError('disconnected', 'Connection is closed', true);
    const inFlight = this.writeInFlight;
    this.writeInFlight = null;
    if (inFlight !== null) {
      inFlight.resolve(
        failOutcome(writeError.code, writeError.message, writeError.retryable, writeError.cause),
      );
    }
    while (this.writeQueue.length > 0) {
      const queued = this.writeQueue.shift();
      if (queued !== undefined) {
        queued.resolve(
          failOutcome(writeError.code, writeError.message, writeError.retryable, writeError.cause),
        );
      }
    }
    this.removeMonitors();
    if (this.disconnectSubscription !== null) {
      try {
        this.disconnectSubscription.remove();
      } catch {
        // Native subscription cleanup is best-effort after a link is already closed.
      }
      this.disconnectSubscription = null;
    }
    this.listeners.clear();
    this.serviceByCharacteristic.clear();
    if (!this.closedOnce) {
      this.closedOnce = true;
      this.onClosed();
    }
    this.shutdownPromise = cancelConnection
      ? this.cancelNativeConnection()
      : Promise.resolve();
    return this.shutdownPromise;
  }

  private removeMonitors(): void {
    const records = [...this.monitors.values()];
    this.monitors.clear();
    for (const record of records) {
      try {
        record.subscription.remove();
      } catch {
        // Native monitor subscription may already be gone.
      }
    }
  }

  private async cancelNativeConnection(): Promise<void> {
    let cancel: Promise<unknown>;
    try {
      cancel = this.manager.cancelDeviceConnection(this.deviceId);
    } catch {
      return;
    }
    await raceWithBound(cancel, {
      timeoutMs: this.config.disconnectTimeoutMs,
      timeoutError: () =>
        appError('disconnect_timeout', 'Timed out cancelling BLE connection', true),
      fallbackCode: 'disconnect_failed',
    });
  }
}

export interface BlePlxTransportOptions {
  readonly manager: BleManagerLike;
  readonly platform: BlePlxPlatform;
  readonly config?: Partial<BlePlxTransportConfig>;
}

export class BlePlxTransport implements GattTransport {
  readonly capabilities: TransportCapabilities;

  private readonly manager: BleManagerLike;
  private readonly platform: BlePlxPlatform;
  private readonly config: BlePlxTransportConfig;
  private readonly activeLinks = new Set<BlePlxLink>();
  private scanState: 'active' | Promise<void> | null = null;
  private readonly disposeController = new AbortController();
  private generationCounter = 0;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(options: BlePlxTransportOptions) {
    this.manager = options.manager;
    this.platform = options.platform;
    this.config = { ...DEFAULT_BLE_PLX_CONFIG, ...options.config };
    this.capabilities = Object.freeze({
      backend: 'hardware',
      executesFirmware: false,
      bondControl:
        options.platform.os === 'android' && options.platform.bond.isSupported(),
      macAddress: options.platform.os === 'android',
      g2LeftMic: true,
      g2Ota: true,
      r1Dfu: true,
    });
  }

  async *scan(signal: AbortSignal): AsyncGenerator<ScannedDevice> {
    if (this.scanState !== null && this.scanState !== 'active') {
      const result = await this.waitForScanStop(this.scanState, signal);
      if (result.kind === 'error') {
        const { code, message, retryable, cause } = result.error;
        throw new BleTransportError(code, message, retryable, cause);
      }
    }
    if (this.disposed) {
      throw new BleTransportError('transport_disposed', 'Transport was disposed', false);
    }
    if (signal.aborted) return;
    if (this.scanState !== null) {
      throw new BleTransportError('scan_in_progress', 'A BLE scan is already active', true);
    }
    const combined = linkSignals(signal, this.disposeController.signal);
    const queue: ScannedDevice[] = [];
    const seen = new Set<string>();
    let wake: (() => void) | null = null;
    let scanError: AppError | null = null;
    let scanFinished = false;
    let startAttempted = false;
    let stopPromise: Promise<void> | null = null;

    const notify = (): void => {
      const current = wake;
      wake = null;
      current?.();
    };
    const stopScan = (): Promise<void> => {
      if (stopPromise !== null) return stopPromise;
      scanFinished = true;
      notify();
      const stopped = startAttempted ? runBle(() => this.manager.stopDeviceScan()) : Promise.resolve();
      const pending = stopped.finally(() => {
        this.scanState = null;
      });
      this.scanState = pending;
      stopPromise = this.waitForScanStop(pending).then(() => {});
      return stopPromise;
    };
    const takeScanError = (): AppError | null => {
      const error = scanError;
      scanError = null;
      return error;
    };
    const onAbort = (): void => {
      void stopScan();
      notify();
    };

    this.scanState = 'active';
    combined.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const ready = await this.ensureReady(combined.signal);
      if (!ready.ok) {
        if (this.disposed) {
          throw new BleTransportError('transport_disposed', 'Transport was disposed', false);
        }
        if (signal.aborted) return;
        throw new BleTransportError(
          ready.error.code,
          ready.error.message,
          ready.error.retryable,
          ready.error.cause,
        );
      }
      if (combined.signal.aborted) {
        if (this.disposed) {
          throw new BleTransportError('transport_disposed', 'Transport was disposed', false);
        }
        return;
      }

      const listener = (
        error: BleErrorLike | null,
        scanned: BleScanDeviceLike | null,
      ): void => {
        if (scanFinished || combined.signal.aborted) return;
        if (error !== null) {
          if (scanError === null) scanError = mapBleFailure(error, 'scan_failed');
          notify();
          return;
        }
        if (scanned === null) return;
        const name = (scanned.name ?? scanned.localName ?? '').trim();
        if (name.length === 0) return;
        const role = roleForName(name);
        if (role === 'unknown') return;
        const id = scanned.id;
        if (id.length === 0 || seen.has(id)) return;
        if (queue.length >= SCAN_BUFFER_LIMIT) return;
        seen.add(id);
        if (seen.size > SCAN_SEEN_LIMIT) {
          const oldest = seen.values().next().value;
          if (typeof oldest === 'string') seen.delete(oldest);
        }
        queue.push({
          id,
          role,
          name,
          address: this.platform.os === 'android' ? id : null,
          rssi: typeof scanned.rssi === 'number' ? scanned.rssi : null,
        });
        notify();
      };

      startAttempted = true;
      const startResult = await raceWithBound(
        runBle(() => this.manager.startDeviceScan(null, SCAN_OPTIONS, listener)),
        {
          timeoutMs: this.config.connectTimeoutMs,
          timeoutError: () => appError('scan_failed', 'BLE scan did not start in time', true),
          signal: combined.signal,
          fallbackCode: 'scan_failed',
        },
      );
      if (startResult.kind === 'ok') {
        // Continue below to drain scanned devices.
      } else if (startResult.kind === 'aborted') {
        if (this.disposed) {
          throw new BleTransportError('transport_disposed', 'Transport was disposed', false);
        }
        return;
      } else if (startResult.kind === 'error') {
        throw new BleTransportError(
          startResult.error.code,
          startResult.error.message,
          startResult.error.retryable,
          startResult.error.cause,
        );
      } else {
        throw new BleTransportError(
          'scan_failed',
          'BLE scan stopped while starting',
          true,
        );
      }

      while (!combined.signal.aborted) {
        if (queue.length > 0) {
          const device = queue.shift();
          if (device !== undefined) {
            yield device;
            continue;
          }
        }
        const pendingError = takeScanError();
        if (pendingError !== null) {
          throw new BleTransportError(
            pendingError.code,
            pendingError.message,
            pendingError.retryable,
            pendingError.cause,
          );
        }
        if (scanFinished) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      combined.signal.removeEventListener('abort', onAbort);
      combined.dispose();
      await stopScan();
    }
  }

  async connect(device: ScannedDevice, signal: AbortSignal): Promise<Outcome<GattConnection>> {
    if (device.role === 'unknown') {
      return failOutcome(
        'unsupported_device',
        `Unsupported device role for ${device.name}`,
        false,
      );
    }
    return await this.openLink(device, APP_PROFILES[device.role], signal);
  }

  /**
   * Kotlin FirmwareUpdater reconnects to the same BluetoothDevice for the
   * bootloader, so this opens the same device id. A ring already in its
   * bootloader advertises as DfuTarg, which the classifier scans as r1.
   */
  async connectFirmware(
    device: ScannedDevice,
    profile: FirmwareLinkProfile,
    signal: AbortSignal,
  ): Promise<Outcome<GattConnection>> {
    if (device.role === 'unknown' || !FIRMWARE_LINK_PROFILES[profile].roles.includes(device.role)) {
      return failOutcome(
        'unsupported_device',
        `${profile} does not apply to ${device.name} (${device.role})`,
        false,
      );
    }
    return await this.openLink(device, firmwareLinkProfile(device.role, profile), signal);
  }

  private async openLink(
    device: ScannedDevice,
    profile: LinkProfile,
    signal: AbortSignal,
  ): Promise<Outcome<GattConnection>> {
    if (this.disposed) {
      return failOutcome('transport_disposed', 'Transport was disposed', false);
    }
    if (signal.aborted) {
      return failOutcome('aborted', 'Connection aborted', true);
    }
    if (device.id.trim().length === 0) {
      return failOutcome('invalid_device', 'Device id is empty', false);
    }
    const combined = linkSignals(signal, this.disposeController.signal);
    try {
      const ready = await this.ensureReady(combined.signal);
      if (!ready.ok) {
        if (this.disposed) return failOutcome('transport_disposed', 'Transport was disposed', false);
        if (signal.aborted) return failOutcome('aborted', 'Connection aborted', true);
        return ready;
      }
      if (this.disposed) return failOutcome('transport_disposed', 'Transport was disposed', false);
      if (signal.aborted) return failOutcome('aborted', 'Connection aborted', true);

      const generation = ++this.generationCounter;
      let link: BlePlxLink | null = null;
      link = new BlePlxLink({
        manager: this.manager,
        config: this.config,
        capabilities: this.capabilities,
        deviceId: device.id,
        role: profile.role,
        generation,
        profile,
        onClosed: () => {
          if (link !== null) this.activeLinks.delete(link);
        },
      });
      this.activeLinks.add(link);
      return await link.connect(combined.signal);
    } finally {
      combined.dispose();
    }
  }

  async bondState(device: ScannedDevice): Promise<Outcome<BondStatus>> {
    const target = this.bondTarget(device);
    if (!target.ok) return target;
    try {
      const status = await this.platform.bond.bondState(target.value);
      if (
        status.supported &&
        status.available &&
        status.reason === null &&
        status.state !== 'unsupported'
      ) {
        return okOutcome(status);
      }
      return this.bondStatusError(status, 'Failed to read OS bond state');
    } catch (error) {
      return failOutcome(
        'bond_failed',
        'EvenBond bondState call failed',
        true,
        messageOf(error),
      );
    }
  }

  async ensureBond(
    device: ScannedDevice,
    timeoutMs: number = this.config.bondTimeoutMs,
  ): Promise<Outcome<EnsureBondResult>> {
    const target = this.bondTarget(device);
    if (!target.ok) return target;
    try {
      const result = await this.platform.bond.ensureBond(target.value, timeoutMs);
      if (result.completed && result.state === 'bonded') return okOutcome(result);
      return this.bondStatusError(result, 'OS bonding did not complete');
    } catch (error) {
      return failOutcome(
        'bond_failed',
        'EvenBond ensureBond call failed',
        true,
        messageOf(error),
      );
    }
  }

  async unbond(device: ScannedDevice): Promise<Outcome<UnbondResult>> {
    const target = this.bondTarget(device);
    if (!target.ok) return target;
    try {
      const result = await this.platform.bond.unbond(target.value);
      if (result.removed) return okOutcome(result);
      return this.bondStatusError(result, 'OS bond removal failed');
    } catch (error) {
      return failOutcome(
        'bond_failed',
        'EvenBond unbond call failed',
        true,
        messageOf(error),
      );
    }
  }

  async dispose(): Promise<void> {
    if (this.disposePromise !== null) return this.disposePromise;
    this.disposed = true;
    this.disposeController.abort();
    this.disposePromise = (async () => {
      if (this.scanState !== null && this.scanState !== 'active') {
        await this.waitForScanStop(this.scanState);
      }
      const links = [...this.activeLinks];
      await Promise.allSettled(links.map((link) => link.disposeFromTransport()));
      await raceWithBound(runBle(() => this.manager.destroy()), {
        timeoutMs: this.config.disconnectTimeoutMs,
        timeoutError: () => appError('dispose_timeout', 'Timed out destroying BLE manager', true),
        fallbackCode: 'dispose_failed',
      });
    })();
    return this.disposePromise;
  }

  private bondTarget(device: ScannedDevice): Outcome<string> {
    if (this.disposed) {
      return failOutcome('transport_disposed', 'Transport was disposed', false);
    }
    if (this.platform.os !== 'android') {
      return failOutcome(
        'bond_unsupported',
        'OS bond control is not available on this platform',
        false,
      );
    }
    if (!this.platform.bond.isSupported()) {
      return failOutcome(
        'bond_unavailable',
        'EvenBond native module is not available',
        false,
      );
    }
    const address = device.address;
    if (address === null || address.trim().length === 0) {
      return failOutcome(
        'missing_address',
        'Device has no Android MAC address for bond control',
        false,
      );
    }
    const trimmed = address.trim();
    if (!isMacAddress(trimmed)) {
      return failOutcome(
        'invalid_address',
        'Bond control requires an Android MAC address',
        false,
      );
    }
    return okOutcome(trimmed);
  }

  private bondStatusError<T extends BondStatus>(
    status: T,
    fallbackMessage: string,
  ): Outcome<never> {
    const message = `${fallbackMessage} (${status.reason ?? status.state})`;
    switch (status.reason) {
      case 'unsupported_platform':
        return failOutcome('bond_unsupported', message, false);
      case 'timeout':
        return failOutcome('bond_timeout', message, true);
      case 'permission_denied':
        return failOutcome('permission_denied', message, true);
      case 'invalid_address':
        return failOutcome('invalid_address', message, false);
      case 'invalid_timeout':
        return failOutcome('invalid_timeout', message, false);
      case 'module_unavailable':
      case 'context_unavailable':
      case 'adapter_unavailable':
      case 'bluetooth_off':
        return failOutcome('bond_unavailable', message, true);
      case 'request_failed':
      case 'remove_failed':
      case 'receiver_error':
      case 'busy':
      case 'native_error':
      case null:
        return failOutcome('bond_failed', message, true);
      default: {
        const exhaustive: never = status.reason;
        return failOutcome('bond_failed', `${exhaustive}`, false);
      }
    }
  }

  checkAccess(signal: AbortSignal): Promise<Outcome<void>> {
    return this.ensureReady(signal);
  }

  private async ensureReady(signal: AbortSignal): Promise<Outcome<void>> {
    if (this.disposed) {
      return failOutcome('transport_disposed', 'Transport was disposed', false);
    }
    if (signal.aborted) {
      return failOutcome('aborted', 'Operation aborted', true);
    }
    const permissionResult = await raceWithBound(
      runBle(() =>
        this.platform.requestPermissions(this.manager, {
          signal,
          timeoutMs: this.config.permissionTimeoutMs,
        }),
      ),
      {
        timeoutMs: this.config.permissionTimeoutMs,
        timeoutError: () =>
          appError('permission_timeout', 'Timed out requesting Bluetooth permissions', true),
        signal,
        fallbackCode: 'permission_denied',
      },
    );
    if (permissionResult.kind === 'aborted') {
      return failOutcome('aborted', 'Bluetooth permission request aborted', true);
    }
    if (permissionResult.kind === 'closed') {
      return failOutcome('transport_disposed', 'Transport was disposed', false);
    }
    if (permissionResult.kind === 'error') {
      return failOutcome(
        permissionResult.error.code,
        permissionResult.error.message,
        permissionResult.error.retryable,
        permissionResult.error.cause,
      );
    }
    const permission = permissionResult.value;
    if (!permission.ok) return permission;
    if (this.disposed) {
      return failOutcome('transport_disposed', 'Transport was disposed', false);
    }
    if (signal.aborted) {
      return failOutcome('aborted', 'Operation aborted', true);
    }

    const stateResult = await raceWithBound(runBle(() => this.manager.state()), {
      timeoutMs: this.config.stateTimeoutMs,
      timeoutError: () =>
        appError('bluetooth_unavailable', 'Bluetooth state check timed out', true),
      signal,
      fallbackCode: 'bluetooth_unavailable',
    });
    if (stateResult.kind === 'aborted') {
      return failOutcome('aborted', 'Operation aborted', true);
    }
    if (stateResult.kind === 'error') {
      return failOutcome(
        stateResult.error.code,
        stateResult.error.message,
        stateResult.error.retryable,
        stateResult.error.cause,
      );
    }
    if (stateResult.kind === 'closed') {
      return failOutcome('transport_disposed', 'Transport was disposed', false);
    }
    switch (stateResult.value) {
      case 'PoweredOn':
        return okOutcome(undefined);
      case 'PoweredOff':
        return failOutcome('bluetooth_off', 'Bluetooth is powered off', true);
      case 'Unauthorized':
        return failOutcome(
          'permission_denied',
          'Bluetooth permission is not authorized',
          true,
        );
      case 'Unsupported':
        return failOutcome(
          'bluetooth_unavailable',
          'Bluetooth LE is not supported on this device',
          false,
        );
      default:
        return failOutcome(
          'bluetooth_unavailable',
          `Bluetooth is unavailable (${String(stateResult.value)})`,
          true,
        );
    }
  }

  private waitForScanStop(pending: Promise<void>, signal?: AbortSignal): Promise<BoundResult<void>> {
    return raceWithBound(pending, {
      signal,
      linkSignal: signal ? this.disposeController.signal : undefined,
      timeoutMs: this.config.disconnectTimeoutMs,
      timeoutError: () =>
        appError('scan_stop_timeout', 'Timed out stopping BLE scan', true),
      fallbackCode: 'scan_stop_failed',
    });
  }
}
