import { G2OtaProto } from '@hyperlapse122/odd-realities-protocol';

import {
  GATT_ATT_HEADER_BYTES,
  GATT_MAX_MTU,
  GATT_MAX_WRITE_BYTES,
  GATT_MIN_MTU,
  decodeBase64,
  encodeBase64,
  findCharacteristicMapping,
  isPeerId,
  resolvePeerCharacteristic,
  type Advertisement,
  type ClientCommand,
  type ConnectionId,
  type DisconnectedMessage,
  type GattServiceDescriptor,
  type NotificationMessage,
  type PeerId,
  type ResolvedCharacteristic,
  type ServerMessage,
  type ServerResponseMessage,
} from '@hyperlapse122/odd-realities-protocol/transport';

import {
  EmulatorGattRequestFailure,
  EmulatorGattTransportError,
  appErrorFromFailure,
  failOutcome,
  failureFromUnknown,
  failureOutcome,
  okOutcome,
} from './emulator-gatt-errors';
import { EmulatorGattSocketClient } from './emulator-gatt-socket';
import {
  EMULATOR_CAPABILITIES,
  bridgeRejection,
  resolveEmulatorGattConfig,
  type EmulatorGattDiagnostic,
  type EmulatorGattTransportConfig,
  type EmulatorGattTransportOptions,
} from './emulator-gatt-types';
import {
  APP_LINK_REQUIREMENTS,
  FIRMWARE_LINK_PROFILES,
  missingGattRequirement,
  type GattRequirement,
  type AppError,
  type DeviceRole,
  type FirmwareLinkProfile,
  type GattConnection,
  type GattNotification,
  type GattTransport,
  type Outcome,
  type ScannedDevice,
  type TransportCapabilities,
} from '@hyperlapse122/odd-realities-react-native/transport';

export { EmulatorGattTransportError };
export type {
  EmulatorGattDiagnostic,
  EmulatorGattTransportConfig,
  EmulatorGattTransportOptions,
  EmulatorGattWebSocket,
  EmulatorGattWebSocketFactory,
} from './emulator-gatt-types';

const SCAN_QUEUE_LIMIT = 64;
/** The bridge answers at once, or after running the firmware for a write, so only a dead one takes this long. */
const DEAD_BRIDGE_MS = 60_000;

interface ScanSession {
  readonly queue: ScannedDevice[];
  readonly seen: Set<string>;
  wake: (() => void) | null;
  ended: boolean;
  failure: EmulatorGattRequestFailure | null;
  started: boolean;
}

interface QueuedWrite {
  readonly characteristic: string;
  readonly dataBase64: string;
  readonly byteLength: number;
  readonly otaBlock?: true;
  readonly withResponse: boolean;
  readonly resolve: (outcome: Outcome<void>) => void;
}

interface ConnectionCallbacks {
  readonly isActive: (connection: EmulatorGattConnection) => boolean;
  readonly onConnectionClosed: (
    connection: EmulatorGattConnection,
    failure: EmulatorGattRequestFailure,
    notifyServer: boolean,
  ) => void;
  readonly onDiagnostic: (diagnostic: EmulatorGattDiagnostic) => void;
}

interface ConnectionInit {
  readonly otaBlock: boolean;
  readonly connectionId: ConnectionId;
  readonly role: Exclude<DeviceRole, 'unknown'>;
  readonly generation: number;
  readonly mtu: number;
  /** What the bridge's service discovery returned for this connection. */
  readonly services: readonly GattServiceDescriptor[];
  readonly capabilities: TransportCapabilities;
  readonly config: EmulatorGattTransportConfig;
  readonly socket: EmulatorGattSocketClient;
  readonly callbacks: ConnectionCallbacks;
}

function scannedDeviceFromAdvertisement(advertisement: Advertisement): ScannedDevice {
  return {
    id: advertisement.peer,
    role: advertisement.peer,
    name: advertisement.name,
    address: advertisement.address,
    rssi: null,
  };
}

function peerForDevice(device: ScannedDevice): PeerId | null {
  if (device.role !== 'unknown') return device.role;
  if (isPeerId(device.id)) return device.id;
  return null;
}

function isTerminalConnectionFailure(failure: EmulatorGattRequestFailure): boolean {
  switch (failure.code) {
    case 'stale_connection':
    case 'connection_closed':
    case 'disconnected':
    case 'socket_closed':
    case 'transport_disposed':
    case 'unknown_connection':
      return true;
    default:
      return false;
  }
}

function disconnectFailure(reason: DisconnectedMessage['reason']): EmulatorGattRequestFailure {
  switch (reason) {
    case 'requested':
      return new EmulatorGattRequestFailure('disconnected', 'Connection was disconnected', true);
    case 'replaced':
      return new EmulatorGattRequestFailure(
        'stale_connection',
        'Connection was replaced by a newer generation',
        true,
      );
    case 'peer_disconnected':
      return new EmulatorGattRequestFailure('disconnected', 'Peer dropped the connection', true);
    case 'socket_closed':
      return new EmulatorGattRequestFailure(
        'connection_closed',
        'Connection closed because the WebSocket closed',
        true,
      );
    case 'bridge_closed':
      return new EmulatorGattRequestFailure(
        'connection_closed',
        'Connection closed because the bridge closed',
        true,
      );
    case 'error':
      return new EmulatorGattRequestFailure(
        'connection_closed',
        'Connection closed after a bridge error',
        true,
      );
    default: {
      const exhaustive: never = reason;
      void exhaustive;
      return new EmulatorGattRequestFailure('connection_closed', 'Connection closed', true);
    }
  }
}

export class EmulatorGattConnection implements GattConnection {
  readonly connectionId: ConnectionId;
  readonly role: Exclude<DeviceRole, 'unknown'>;
  readonly generation: number;
  readonly capabilities: TransportCapabilities;
  readonly writeOtaBlock?: (characteristic: string, frames: readonly Uint8Array[]) => Promise<Outcome<void>>;
  readonly serviceUuids: ReadonlySet<string>;
  readonly serviceByCharacteristic: ReadonlyMap<string, string>;

  private readonly config: EmulatorGattTransportConfig;
  private readonly socket: EmulatorGattSocketClient;
  private readonly callbacks: ConnectionCallbacks;
  private readonly listeners = new Set<(notification: GattNotification) => void>();
  private readonly writeQueue: QueuedWrite[] = [];
  private writeInFlight: QueuedWrite | null = null;
  private currentMtu: number;
  private currentConnected = true;
  private readonly disconnectListeners = new Set<(error: AppError) => void>();
  private closedReason: EmulatorGattRequestFailure | null = null;

  constructor(options: ConnectionInit) {
    this.connectionId = options.connectionId;
    this.role = options.role;
    this.generation = options.generation;
    this.capabilities = options.capabilities;
    if (options.otaBlock && options.capabilities.g2Ota && options.role !== 'r1') {
      this.writeOtaBlock = this.enqueueOtaBlock.bind(this);
    }
    this.config = options.config;
    this.socket = options.socket;
    this.callbacks = options.callbacks;
    this.currentMtu = options.mtu;
    const serviceByCharacteristic = new Map<string, string>();
    for (const service of options.services) {
      for (const characteristic of service.characteristics) {
        serviceByCharacteristic.set(characteristic.uuid.toLowerCase(), service.uuid.toLowerCase());
      }
    }
    this.serviceUuids = new Set(options.services.map((service) => service.uuid.toLowerCase()));
    this.serviceByCharacteristic = serviceByCharacteristic;
  }

  /** Resolves a characteristic only if this connection's discovery found it. */
  private discovered(characteristic: string): ResolvedCharacteristic | null {
    const mapping = resolvePeerCharacteristic(this.role, characteristic);
    if (mapping === null) return null;
    const service = this.serviceByCharacteristic.get(mapping.characteristic.uuid.toLowerCase());
    return service === mapping.service.toLowerCase() ? mapping : null;
  }

  get mtu(): number {
    return this.currentMtu;
  }

  get connected(): boolean {
    return this.isReady();
  }

  onDisconnected(listener: (error: AppError) => void): () => void {
    if (this.closedReason !== null) listener(appErrorFromFailure(this.closedReason));
    else this.disconnectListeners.add(listener);
    return () => { this.disconnectListeners.delete(listener); };
  }


  onNotification(listener: (notification: GattNotification) => void): () => void {
    if (!this.isReady()) return () => {};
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
    if (!this.isReady()) return failureOutcome(this.closedFailure());
    if (!(data instanceof Uint8Array)) {
      return failOutcome('invalid_data', 'GATT write data must be a Uint8Array', false);
    }
    const mapping = this.discovered(characteristic);
    if (mapping === null) {
      return failOutcome(
        'unknown_characteristic',
        `Characteristic ${characteristic.trim()} is not available on ${this.role}`,
        false,
      );
    }
    const properties = mapping.characteristic.properties;
    if (!properties.includes('write') && !properties.includes('writeWithoutResponse')) {
      return failOutcome(
        'characteristic_not_writable',
        `Characteristic ${mapping.characteristic.uuid} does not support writes`,
        false,
      );
    }
    const modeSupported = withResponse
      ? properties.includes('write')
      : properties.includes('writeWithoutResponse');
    if (!modeSupported) {
      return failOutcome(
        'write_type_not_supported',
        withResponse
          ? `Characteristic ${mapping.characteristic.uuid} does not support write with response`
          : `Characteristic ${mapping.characteristic.uuid} does not support write without response`,
        false,
      );
    }
    if (data.length > GATT_MAX_WRITE_BYTES) {
      return failOutcome(
        'payload_too_large',
        `Write payload ${data.length} bytes exceeds maximum ${GATT_MAX_WRITE_BYTES}`,
        false,
      );
    }
    const maxPayload = this.currentMtu - GATT_ATT_HEADER_BYTES;
    if (data.length > maxPayload) {
      return failOutcome(
        'mtu_exceeded',
        `Write of ${data.length} bytes exceeds the ${maxPayload}-byte payload for MTU ${this.currentMtu}`,
        false,
      );
    }
    if (this.writeQueue.length >= this.config.writeQueueLimit) {
      return failOutcome(
        'queue_overflow',
        `Write queue is full (${this.config.writeQueueLimit} pending writes)`,
        true,
      );
    }
    const dataBase64 = encodeBase64(data);
    const characteristicUuid = mapping.characteristic.uuid;
    return new Promise<Outcome<void>>((resolve) => {
      this.writeQueue.push({
        characteristic: characteristicUuid,
        dataBase64,
        byteLength: data.length,
        withResponse,
        resolve,
      });
      this.pumpWrites();
    });
  }

  private async enqueueOtaBlock(characteristic: string, frames: readonly Uint8Array[]): Promise<Outcome<void>> {
    if (!this.isReady()) return failureOutcome(this.closedFailure());
    const mapping = this.discovered(characteristic);
    if (mapping === null || mapping.characteristic.uuid.toLowerCase() !== G2OtaProto.DATA_WRITE
      || !mapping.characteristic.properties.includes('writeWithoutResponse')) {
      return failOutcome('characteristic_not_available', 'OTA characteristic is not writable', false);
    }
    if (frames.length === 0 || frames.some((frame) => !(frame instanceof Uint8Array)
      || frame.length > GATT_MAX_WRITE_BYTES || frame.length > this.currentMtu - GATT_ATT_HEADER_BYTES)) {
      return failOutcome('mtu_exceeded', 'An OTA frame exceeds the negotiated MTU or the block is empty', false);
    }
    if (this.writeQueue.length >= this.config.writeQueueLimit) {
      return failOutcome('queue_overflow', `Write queue is full (${this.config.writeQueueLimit} pending writes)`, true);
    }
    const data = new Uint8Array(frames.reduce((length, frame) => length + frame.length, 0));
    let offset = 0;
    for (const frame of frames) { data.set(frame, offset); offset += frame.length; }
    return new Promise<Outcome<void>>((resolve) => {
      this.writeQueue.push({ characteristic: mapping.characteristic.uuid, dataBase64: encodeBase64(data),
        byteLength: data.length, otaBlock: true, withResponse: false, resolve });
      this.pumpWrites();
    });
  }

  async read(characteristic: string): Promise<Outcome<Uint8Array>> {
    if (!this.isReady()) return failureOutcome(this.closedFailure());
    const known = findCharacteristicMapping(characteristic);
    if (known === null) return failOutcome('unknown_characteristic', 'Unknown characteristic', false);
    const mapping = this.discovered(characteristic);
    if (mapping === null) {
      return failOutcome('characteristic_not_available', 'Characteristic is not available on this connection', false);
    }
    if (!mapping.characteristic.properties.includes('read')) {
      return failOutcome('characteristic_not_readable', 'Characteristic is not readable', false);
    }
    const uuid = mapping.characteristic.uuid;
    try {
      const response = await this.request({
        type: 'read',
        requestId: this.socket.nextRequestId(),
        connectionId: this.connectionId,
        characteristic: uuid,
      });
      if (!this.isReady()) return failureOutcome(this.closedFailure());
      if (response.command !== 'read' || response.result.connectionId !== this.connectionId
        || response.result.characteristic !== uuid) {
        return this.protocolFailure('Read response did not match the requested characteristic');
      }
      const data = decodeBase64(response.result.data);
      return data === null ? this.protocolFailure('Invalid read data') : okOutcome(data);
    } catch (error) {
      const failure = failureFromUnknown(error, 'read_failed');
      if (isTerminalConnectionFailure(failure)) {
        this.callbacks.onConnectionClosed(this, failure, false);
      }
      return failureOutcome(failure);
    }
  }

  async subscribe(characteristic: string): Promise<Outcome<void>> {
    if (!this.isReady()) return failureOutcome(this.closedFailure());
    const globalMapping = findCharacteristicMapping(characteristic);
    if (globalMapping === null) {
      return failOutcome('unknown_characteristic', `Unknown characteristic: ${characteristic.trim()}`, false);
    }
    const mapping = this.discovered(characteristic);
    if (mapping === null) {
      return failOutcome(
        'characteristic_not_available',
        `Characteristic ${globalMapping.characteristic.uuid} is not available on ${this.role}`,
        false,
      );
    }
    if (!mapping.characteristic.properties.includes('notify')) {
      return failOutcome(
        'characteristic_not_notifiable',
        `Characteristic ${mapping.characteristic.uuid} does not support notifications`,
        false,
      );
    }
    const characteristicUuid = mapping.characteristic.uuid;
    try {
      const requestId = this.socket.nextRequestId();
      const response = await this.request({
        type: 'subscribe',
        requestId,
        connectionId: this.connectionId,
        characteristic: characteristicUuid,
        enable: true,
      });
      if (response.command !== 'subscribe') {
        return this.protocolFailure('Expected subscribe response');
      }
      const result = response.result;
      if (
        result.connectionId !== this.connectionId
        || !result.subscribed
        || result.characteristic.toLowerCase() !== characteristicUuid.toLowerCase()
      ) {
        return this.protocolFailure(
          'Subscribe response did not confirm the requested CCCD subscription',
        );
      }
      return okOutcome(undefined);
    } catch (error) {
      const failure = failureFromUnknown(error, 'subscribe_failed');
      if (isTerminalConnectionFailure(failure)) {
        this.callbacks.onConnectionClosed(this, failure, false);
      }
      return failureOutcome(failure);
    }
  }

  async requestMtu(bytes: number): Promise<Outcome<number>> {
    if (!this.isReady()) return failureOutcome(this.closedFailure());
    if (!Number.isSafeInteger(bytes) || bytes < GATT_MIN_MTU || bytes > GATT_MAX_MTU) {
      return failOutcome(
        'invalid_mtu',
        `MTU must be an integer in ${GATT_MIN_MTU}..${GATT_MAX_MTU}`,
        false,
      );
    }
    try {
      const requestId = this.socket.nextRequestId();
      const response = await this.request({
        type: 'request_mtu',
        requestId,
        connectionId: this.connectionId,
        mtu: bytes,
      });
      if (response.command !== 'request_mtu') {
        return this.protocolFailure('Expected request_mtu response');
      }
      const result = response.result;
      if (result.connectionId !== this.connectionId) {
        return this.protocolFailure('request_mtu response was for a different connection');
      }
      this.currentMtu = result.mtu;
      return okOutcome(result.mtu);
    } catch (error) {
      const failure = failureFromUnknown(error, 'mtu_failed');
      if (isTerminalConnectionFailure(failure)) {
        this.callbacks.onConnectionClosed(this, failure, false);
      }
      return failureOutcome(failure);
    }
  }

  async disconnect(): Promise<void> {
    if (!this.isReady()) {
      this.markClosed(this.closedFailure());
      return;
    }
    try {
      const requestId = this.socket.nextRequestId();
      const response = await this.request({
        type: 'disconnect',
        requestId,
        connectionId: this.connectionId,
      });
      if (response.command !== 'disconnect') {
        this.protocolFailure('Expected disconnect response');
      } else if (
        response.result.connectionId !== this.connectionId
        || !response.result.disconnected
      ) {
        this.protocolFailure('disconnect response did not confirm the connection id');
      }
    } catch (error) {
      const failure = failureFromUnknown(error, 'disconnect_failed');
      if (
        failure.code !== 'transport_disposed'
        && failure.code !== 'socket_closed'
        && failure.code !== 'connection_closed'
      ) {
        this.callbacks.onDiagnostic({
          kind: 'server_error',
          message: `disconnect failed: ${failure.message}`,
        });
      }
    } finally {
      this.callbacks.onConnectionClosed(
        this,
        new EmulatorGattRequestFailure('disconnected', 'Connection disconnected', true),
        false,
      );
    }
  }

  markClosed(failure: EmulatorGattRequestFailure): void {
    if (this.closedReason === null) this.closedReason = failure;
    this.currentConnected = false;
    this.listeners.clear();
    // The in-flight write settles through its own request: a bridge ack read in
    // the same burst as this disconnect still counts as written.
    const queued = this.writeQueue.splice(0);
    for (const item of queued) item.resolve(failureOutcome(failure));
    const listeners = [...this.disconnectListeners];
    this.disconnectListeners.clear();
    const error = appErrorFromFailure(failure);
    for (const listener of listeners) listener(error);
  }

  receiveNotification(message: NotificationMessage): void {
    if (!this.isReady()) return;
    const bytes = decodeBase64(message.data);
    if (bytes === null) {
      this.callbacks.onDiagnostic({
        kind: 'malformed_message',
        message: 'notification data is not canonical base64',
      });
      return;
    }
    const notification: GattNotification = {
      characteristic: message.characteristic,
      data: bytes,
      sequence: message.seq,
    };
    for (const listener of [...this.listeners]) {
      try {
        listener(notification);
      } catch {
        // One notification listener must not stop delivery to the others.
      }
    }
  }

  private isReady(): boolean {
    return this.currentConnected
      && this.closedReason === null
      && this.callbacks.isActive(this);
  }

  private closedFailure(): EmulatorGattRequestFailure {
    return this.closedReason
      ?? new EmulatorGattRequestFailure('disconnected', 'Connection is not ready', true);
  }

  private request(command: ClientCommand): Promise<ServerResponseMessage> {
    return this.socket.request(command, {
      timeoutMs: this.config.requestTimeoutMs,
      connectionId: this.connectionId,
    });
  }

  private protocolFailure<T>(message: string): Outcome<T> {
    this.callbacks.onDiagnostic({ kind: 'malformed_message', message });
    return failOutcome('protocol_error', message, false);
  }

  private pumpWrites(): void {
    if (!this.isReady() || this.writeInFlight !== null) return;
    const next = this.writeQueue.shift();
    if (next === undefined) return;
    this.writeInFlight = next;
    const requestId = this.socket.nextRequestId();
    const command: ClientCommand = {
      type: 'write',
      requestId,
      connectionId: this.connectionId,
      characteristic: next.characteristic,
      data: next.dataBase64,
      withResponse: next.withResponse,
      ...(next.otaBlock ? { otaBlock: true as const } : {}),
    };
    this.request(command).then(
      (response) => {
        if (this.writeInFlight !== next) return;
        this.writeInFlight = null;
        if (response.command !== 'write') {
          next.resolve(this.protocolFailure('Expected write response'));
          this.pumpWrites();
          return;
        }
        const result = response.result;
        if (
          result.connectionId !== this.connectionId
          || result.withResponse !== next.withResponse
          || result.written !== next.byteLength
          || result.characteristic.toLowerCase() !== next.characteristic.toLowerCase()
        ) {
          next.resolve(
            this.protocolFailure('Write response did not match the queued write'),
          );
          this.pumpWrites();
          return;
        }
        next.resolve(okOutcome(undefined));
        this.pumpWrites();
      },
      (error: unknown) => {
        if (this.writeInFlight !== next) return;
        this.writeInFlight = null;
        const failure = failureFromUnknown(error, 'write_failed');
        next.resolve(failureOutcome(failure));
        if (failure.code === 'request_timeout' || isTerminalConnectionFailure(failure)) {
          this.callbacks.onConnectionClosed(this, failure, failure.code === 'request_timeout');
          return;
        }
        this.pumpWrites();
      },
    );
  }
}

export class EmulatorGattTransport implements GattTransport {
  private readonly config: EmulatorGattTransportConfig;
  private readonly socket: EmulatorGattSocketClient;
  private readonly onDiagnostic: ((diagnostic: EmulatorGattDiagnostic) => void) | undefined;
  private readonly diagnosticsList: EmulatorGattDiagnostic[] = [];
  private readonly connectionsById = new Map<ConnectionId, EmulatorGattConnection>();
  private readonly activeByPeer = new Map<PeerId, EmulatorGattConnection>();
  private readonly scans = new Set<ScanSession>();
  private currentCapabilities: TransportCapabilities;
  private disposed = false;
  private closePromise: Promise<void> | null = null;

  constructor(options: EmulatorGattTransportOptions) {
    if (typeof options.url !== 'string' || options.url.trim().length === 0) {
      throw new RangeError('url must be a non-empty WebSocket URL');
    }
    if (typeof options.token !== 'string' || options.token.length === 0) {
      throw new RangeError('token must be a non-empty string');
    }
    this.config = resolveEmulatorGattConfig({
      requestTimeoutMs: DEAD_BRIDGE_MS,
      ...options.config,
    });
    this.currentCapabilities = EMULATOR_CAPABILITIES;
    this.onDiagnostic = options.onDiagnostic;
    this.socket = new EmulatorGattSocketClient({
      url: options.url,
      token: options.token,
      ...(options.webSocketFactory !== undefined
        ? { webSocketFactory: options.webSocketFactory }
        : {}),
      config: this.config,
      ...(options.clock !== undefined ? { clock: options.clock } : {}),
      callbacks: {
        onAdvertisement: (advertisement) => this.handleAdvertisement(advertisement),
        onNotification: (message) => this.handleNotification(message),
        onDisconnected: (message) => this.handleDisconnected(message),
        onDiagnostic: (diagnostic) => this.recordDiagnostic(diagnostic),
        onSocketDown: (failure) => this.handleSocketDown(failure),
      },
    });
  }

  get capabilities(): TransportCapabilities {
    return this.currentCapabilities;
  }

  get diagnostics(): readonly EmulatorGattDiagnostic[] {
    return [...this.diagnosticsList];
  }

  async *scan(signal: AbortSignal): AsyncGenerator<ScannedDevice> {
    if (this.disposed) {
      throw new EmulatorGattTransportError('transport_disposed', 'Transport was disposed', false);
    }
    if (signal.aborted) return;
    const session: ScanSession = {
      queue: [],
      seen: new Set<string>(),
      wake: null,
      ended: false,
      failure: null,
      started: false,
    };
    let stopPromise: Promise<void> | null = null;
    const stopScanRequest = (): Promise<void> => {
      if (stopPromise !== null) return stopPromise;
      session.ended = true;
      const wake = session.wake;
      session.wake = null;
      wake?.();
      if (!session.started || this.disposed) {
        stopPromise = Promise.resolve();
        return stopPromise;
      }
      stopPromise = this.requestStopScanBestEffort();
      return stopPromise;
    };
    const onAbort = (): void => {
      void stopScanRequest();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    this.scans.add(session);
    try {
      await this.socket.ensureOpen(signal);
      if (signal.aborted) return;
      if (this.disposed) {
        throw new EmulatorGattTransportError('transport_disposed', 'Transport was disposed', false);
      }
      session.started = true;
      const requestId = this.socket.nextRequestId();
      const response = await this.socket.request(
        { type: 'scan_start', requestId },
        { timeoutMs: this.config.requestTimeoutMs, signal },
      );
      if (response.command !== 'scan_start') {
        this.recordDiagnostic({ kind: 'malformed_message', message: 'Expected scan_start response' });
        throw new EmulatorGattTransportError('protocol_error', 'Expected scan_start response', false);
      }
      if (!response.result.scanning) {
        throw new EmulatorGattTransportError('scan_failed', 'Bridge did not start scanning', true);
      }
      for (const advertisement of response.result.advertisements) {
        this.enqueueScanAdvertisement(session, advertisement);
      }
      while (!signal.aborted) {
        const next = session.queue.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        if (session.failure !== null) {
          const failure = session.failure;
          throw new EmulatorGattTransportError(
            failure.code,
            failure.message,
            failure.retryable,
            failure.causeMessage,
          );
        }
        if (session.ended) break;
        await new Promise<void>((resolve) => {
          session.wake = resolve;
        });
      }
      if (session.failure !== null && !signal.aborted) {
        const failure = session.failure;
        throw new EmulatorGattTransportError(
          failure.code,
          failure.message,
          failure.retryable,
          failure.causeMessage,
        );
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof EmulatorGattTransportError) throw error;
      const failure = failureFromUnknown(error, 'scan_failed');
      if (failure.code === 'aborted') return;
      throw new EmulatorGattTransportError(
        failure.code,
        failure.message,
        failure.retryable,
        failure.causeMessage,
      );
    } finally {
      signal.removeEventListener('abort', onAbort);
      session.ended = true;
      this.scans.delete(session);
      const wake = session.wake;
      session.wake = null;
      wake?.();
      await stopScanRequest();
    }
  }

  /** Like BlePlxGattTransport, a session link fails with service_not_found when the peer lacks its app services. */
  async connect(device: ScannedDevice, signal: AbortSignal): Promise<Outcome<GattConnection>> {
    const peer = peerForDevice(device);
    if (peer === null) {
      return failOutcome('unsupported_device', `Unsupported device role for ${device.name}`, false);
    }
    return await this.openValidatedLink(device, APP_LINK_REQUIREMENTS[peer], signal);
  }

  async connectFirmware(
    device: ScannedDevice,
    profile: FirmwareLinkProfile,
    signal: AbortSignal,
  ): Promise<Outcome<GattConnection>> {
    const spec = FIRMWARE_LINK_PROFILES[profile];
    const peer = peerForDevice(device);
    if (peer === null || !spec.roles.includes(peer)) {
      return failOutcome('unsupported_device', `${profile} does not apply to ${device.name}`, false);
    }
    return await this.openValidatedLink(device, spec.required, signal);
  }

  private async openValidatedLink(
    device: ScannedDevice,
    required: readonly GattRequirement[],
    signal: AbortSignal,
  ): Promise<Outcome<GattConnection>> {
    const opened = await this.openLink(device, signal);
    if (!opened.ok) return opened;
    const connection = opened.value;
    const missing = missingGattRequirement(
      required,
      connection.serviceUuids,
      connection.serviceByCharacteristic,
    );
    if (missing !== null) {
      await connection.disconnect();
      return { ok: false, error: missing };
    }
    return opened;
  }

  private async openLink(device: ScannedDevice, signal: AbortSignal): Promise<Outcome<EmulatorGattConnection>> {
    if (this.disposed) {
      return failOutcome('transport_disposed', 'Transport was disposed', false);
    }
    if (signal.aborted) return failOutcome('aborted', 'Connection aborted', true);
    const peer = peerForDevice(device);
    if (peer === null) {
      return failOutcome('unsupported_device', `Unsupported device role for ${device.name}`, false);
    }
    try {
      await this.socket.ensureOpen(signal);
    } catch (error) {
      const failure = failureFromUnknown(error, 'connect_failed');
      return failureOutcome(failure);
    }
    if (signal.aborted) return failOutcome('aborted', 'Connection aborted', true);
    if (this.disposed) {
      return failOutcome('transport_disposed', 'Transport was disposed', false);
    }
    const requestId = this.socket.nextRequestId();
    let response: ServerResponseMessage;
    try {
      response = await this.socket.request(
        { type: 'connect', requestId, peer },
        {
          timeoutMs: this.config.requestTimeoutMs,
          signal,
          onLateResponse: (message) => this.handleLateConnectResponse(message),
        },
      );
    } catch (error) {
      const failure = failureFromUnknown(error, 'connect_failed');
      return failureOutcome(failure);
    }
    if (response.command !== 'connect') {
      this.recordDiagnostic({ kind: 'malformed_message', message: 'Expected connect response' });
      return failOutcome('protocol_error', 'Expected connect response', false);
    }
    const info = response.result;
    if (info.peer !== peer) {
      this.recordDiagnostic({
        kind: 'malformed_message',
        message: `connect response peer ${info.peer} did not match requested peer ${peer}`,
      });
      return failOutcome('protocol_error', 'Connect response peer did not match the requested peer', false);
    }
    if (signal.aborted) {
      void this.sendBestEffortDisconnect(info.connectionId);
      return failOutcome('aborted', 'Connection aborted', true);
    }
    const rejection = bridgeRejection(info.emulator);
    if (rejection !== null) {
      this.recordDiagnostic({ kind: 'malformed_message', message: rejection });
      void this.sendBestEffortDisconnect(info.connectionId);
      return failOutcome('protocol_error', rejection, false);
    }
    const g2Ota = FIRMWARE_LINK_PROFILES.g2_ota.required.every((requirement) =>
      info.services.some((service) => service.uuid.toLowerCase() === requirement.service
        && requirement.characteristics.every((characteristic) =>
          service.characteristics.some((item) => item.uuid.toLowerCase() === characteristic))));
    const connectionCapabilities = {
      ...EMULATOR_CAPABILITIES,
      g2LeftMic: info.emulator.g2LeftMic === true,
      g2Ota: info.peer === 'r1' ? this.currentCapabilities.g2Ota : g2Ota,
    };
    this.currentCapabilities = connectionCapabilities;
    const connection = new EmulatorGattConnection({
      connectionId: info.connectionId,
      role: info.peer,
      generation: info.generation,
      mtu: info.mtu,
      services: info.services,
      capabilities: connectionCapabilities,
      otaBlock: info.otaBlock === true,
      config: this.config,
      socket: this.socket,
      callbacks: {
        isActive: (candidate) => this.isConnectionActive(candidate),
        onConnectionClosed: (candidate, failure, notifyServer) => {
          this.closeLocalConnection(candidate, failure, notifyServer);
        },
        onDiagnostic: (diagnostic) => this.recordDiagnostic(diagnostic),
      },
    });
    const previous = this.activeByPeer.get(peer);
    if (previous !== undefined && previous !== connection) {
      this.closeLocalConnection(
        previous,
        new EmulatorGattRequestFailure(
          'stale_connection',
          `Connection for ${peer} was replaced by generation ${connection.generation}`,
          true,
        ),
        false,
      );
    }
    this.connectionsById.set(connection.connectionId, connection);
    this.activeByPeer.set(peer, connection);
    return okOutcome(connection);
  }

  close(): Promise<void> {
    if (this.closePromise !== null) return this.closePromise;
    this.disposed = true;
    const failure = new EmulatorGattRequestFailure(
      'transport_disposed',
      'Transport was closed',
      false,
    );
    for (const connection of [...this.connectionsById.values()]) {
      this.closeLocalConnection(connection, failure, false);
    }
    for (const session of [...this.scans]) {
      session.ended = true;
      session.failure = session.failure ?? failure;
      const wake = session.wake;
      session.wake = null;
      wake?.();
    }
    this.scans.clear();
    this.closePromise = this.socket.close();
    return this.closePromise;
  }

  dispose(): Promise<void> {
    return this.close();
  }

  private recordDiagnostic(diagnostic: EmulatorGattDiagnostic): void {
    this.diagnosticsList.push(diagnostic);
    if (this.diagnosticsList.length > this.config.maxDiagnostics) {
      this.diagnosticsList.splice(0, this.diagnosticsList.length - this.config.maxDiagnostics);
    }
    try {
      this.onDiagnostic?.(diagnostic);
    } catch {
      // Diagnostics reporting must not break transport message handling.
    }
  }

  private isConnectionActive(connection: EmulatorGattConnection): boolean {
    return !this.disposed
      && this.connectionsById.get(connection.connectionId) === connection
      && this.activeByPeer.get(connection.role) === connection;
  }

  private closeLocalConnection(
    connection: EmulatorGattConnection,
    failure: EmulatorGattRequestFailure,
    notifyServer: boolean,
  ): void {
    connection.markClosed(failure);
    if (this.connectionsById.get(connection.connectionId) === connection) {
      this.connectionsById.delete(connection.connectionId);
    }
    if (this.activeByPeer.get(connection.role) === connection) {
      this.activeByPeer.delete(connection.role);
    }
    this.socket.failConnectionRequests(connection.connectionId, failure);
    if (notifyServer) void this.sendBestEffortDisconnect(connection.connectionId);
  }

  private handleAdvertisement(advertisement: Advertisement): void {
    for (const session of this.scans) {
      if (session.ended) continue;
      this.enqueueScanAdvertisement(session, advertisement);
    }
  }

  private enqueueScanAdvertisement(session: ScanSession, advertisement: Advertisement): void {
    const key = `${advertisement.peer}|${advertisement.name}|${advertisement.address}`;
    if (session.seen.has(key)) return;
    session.seen.add(key);
    if (session.queue.length >= SCAN_QUEUE_LIMIT) return;
    session.queue.push(scannedDeviceFromAdvertisement(advertisement));
    const wake = session.wake;
    session.wake = null;
    wake?.();
  }

  private handleNotification(message: NotificationMessage): void {
    const connection = this.connectionsById.get(message.connectionId);
    if (connection === undefined) return;
    if (connection.generation !== message.generation || connection.role !== message.peer) return;
    if (!connection.connected) return;
    connection.receiveNotification(message);
  }

  private handleDisconnected(message: DisconnectedMessage): void {
    const connection = this.connectionsById.get(message.connectionId);
    if (connection === undefined) return;
    if (connection.generation !== message.generation || connection.role !== message.peer) return;
    this.closeLocalConnection(connection, disconnectFailure(message.reason), false);
  }

  private handleSocketDown(failure: EmulatorGattRequestFailure): void {
    for (const connection of [...this.connectionsById.values()]) {
      this.closeLocalConnection(connection, failure, false);
    }
    for (const session of [...this.scans]) {
      if (session.ended) continue;
      session.ended = true;
      session.failure = session.failure ?? failure;
      const wake = session.wake;
      session.wake = null;
      wake?.();
    }
  }

  private handleLateConnectResponse(message: ServerMessage): void {
    if (message.type !== 'response' || message.command !== 'connect') return;
    void this.sendBestEffortDisconnect(message.result.connectionId);
  }

  private async sendBestEffortDisconnect(connectionId: ConnectionId): Promise<void> {
    if (this.disposed) return;
    try {
      const requestId = this.socket.nextRequestId();
      await this.socket.request(
        { type: 'disconnect', requestId, connectionId },
        { timeoutMs: Math.min(this.config.requestTimeoutMs, 1000) },
      );
    } catch {
      // The socket or connection may already be gone; the caller keeps its local cleanup result.
    }
  }

  private async requestStopScanBestEffort(): Promise<void> {
    if (this.disposed) return;
    try {
      const requestId = this.socket.nextRequestId();
      await this.socket.request(
        { type: 'scan_stop', requestId },
        { timeoutMs: Math.min(this.config.requestTimeoutMs, 1000) },
      );
    } catch {
      // Stopping a scan on a socket that already closed needs no further action.
    }
  }
}
