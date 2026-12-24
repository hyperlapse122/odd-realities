import { G2OtaProto } from '../g2/g2-ota-proto.js';

export const PEER_IDS = ['g2_r', 'g2_l', 'r1'] as const;
export type PeerId = (typeof PEER_IDS)[number];

export function isPeerId(value: unknown): value is PeerId {
  return value === 'g2_r' || value === 'g2_l' || value === 'r1';
}

export const GATT_DEFAULT_MTU = 23;
export const GATT_MIN_MTU = 23;
export const GATT_MAX_MTU = 517;
export const GATT_ATT_HEADER_BYTES = 3;
export const GATT_MAX_WRITE_BYTES = GATT_MAX_MTU - GATT_ATT_HEADER_BYTES;
export const CCCD_UUID = '00002902-0000-1000-8000-00805f9b34fb';

export const GATT_UUIDS = {
  GAP_SERVICE: '00001800-0000-1000-8000-00805f9b34fb',
  DEVICE_NAME: '00002a00-0000-1000-8000-00805f9b34fb',
  G2_CONTROL_SERVICE: '00002760-08c2-11e1-9073-0e8ac72e5450',
  G2_CONTROL_WRITE: '00002760-08c2-11e1-9073-0e8ac72e5401',
  G2_CONTROL_NOTIFY: '00002760-08c2-11e1-9073-0e8ac72e5402',
  G2_RENDER_SERVICE: '00002760-08c2-11e1-9073-0e8ac72e6450',
  G2_RENDER_NOTIFY: '00002760-08c2-11e1-9073-0e8ac72e6402',
  G2_FILE_SERVICE: '00002760-08c2-11e1-9073-0e8ac72e7450',
  G2_FILE_WRITE: '00002760-08c2-11e1-9073-0e8ac72e7401',
  G2_FILE_NOTIFY: '00002760-08c2-11e1-9073-0e8ac72e7402',
  G2_OTA_SERVICE: '00002760-08c2-11e1-9073-0e8ac72e1001',
  G2_OTA_WRITE: '00002760-08c2-11e1-9073-0e8ac72e0001',
  G2_OTA_NOTIFY: '00002760-08c2-11e1-9073-0e8ac72e0002',
  R1_MAIN_SERVICE: 'bae80001-4f05-4503-8e65-3af1f7329d1f',
  R1_MAIN_WRITE: 'bae80012-4f05-4503-8e65-3af1f7329d1f',
  R1_MAIN_NOTIFY: 'bae80013-4f05-4503-8e65-3af1f7329d1f',
  R1_DFU_SERVICE: '0000fe59-0000-1000-8000-00805f9b34fb',
  R1_DFU_CONTROL: '8ec90001-f315-4f60-9fb8-838830daea50',
  R1_DFU_PACKET: '8ec90002-f315-4f60-9fb8-838830daea50',
  R1_DFU_BUTTONLESS: '8ec90003-f315-4f60-9fb8-838830daea50',
} as const;

export type GattCharacteristicProperty = 'read' | 'write' | 'writeWithoutResponse' | 'notify';

export interface GattWriteRoute {
  readonly device: string;
  readonly channel: string;
}

export interface GattWireCoordinates {
  readonly service: string;
  readonly characteristic: string;
}

export interface GattCharacteristicSpec {
  readonly uuid: string;
  readonly properties: readonly GattCharacteristicProperty[];
  readonly writeRoute: GattWriteRoute | null;
  readonly notifyWire: GattWireCoordinates | null;
}

export interface GattServiceSpec {
  readonly uuid: string;
  readonly characteristics: readonly GattCharacteristicSpec[];
}

export interface GattCharacteristicDescriptor {
  readonly uuid: string;
  readonly properties: readonly GattCharacteristicProperty[];
}

export interface GattServiceDescriptor {
  readonly uuid: string;
  readonly characteristics: readonly GattCharacteristicDescriptor[];
}

function g2ControlService(peer: 'g2_r' | 'g2_l'): GattServiceSpec {
  return {
    uuid: GATT_UUIDS.G2_CONTROL_SERVICE,
    characteristics: [
      {
        uuid: GATT_UUIDS.G2_CONTROL_WRITE,
        properties: ['writeWithoutResponse'],
        writeRoute: { device: 'g2', channel: peer },
        notifyWire: null,
      },
      {
        uuid: GATT_UUIDS.G2_CONTROL_NOTIFY,
        properties: ['notify'],
        writeRoute: null,
        notifyWire: { service: '5450', characteristic: '5402' },
      },
    ],
  };
}

const G2_RENDER_SERVICE: GattServiceSpec = {
  uuid: GATT_UUIDS.G2_RENDER_SERVICE,
  characteristics: [
    {
      uuid: GATT_UUIDS.G2_RENDER_NOTIFY,
      properties: ['notify'],
      writeRoute: null,
      notifyWire: { service: '6450', characteristic: '6402' },
    },
  ],
};

function g2FileService(peer: 'g2_r' | 'g2_l'): GattServiceSpec {
  return {
    uuid: GATT_UUIDS.G2_FILE_SERVICE,
    characteristics: [
      {
        uuid: GATT_UUIDS.G2_FILE_WRITE,
        properties: ['writeWithoutResponse'],
        writeRoute: { device: 'g2', channel: `${peer}_file` },
        notifyWire: null,
      },
      {
        uuid: GATT_UUIDS.G2_FILE_NOTIFY,
        properties: ['notify'],
        writeRoute: null,
        notifyWire: { service: '7450', characteristic: '7402' },
      },
    ],
  };
}

function g2OtaService(peer: 'g2_r' | 'g2_l'): GattServiceSpec {
  return {
    uuid: GATT_UUIDS.G2_OTA_SERVICE,
    characteristics: [
      {
        uuid: GATT_UUIDS.G2_OTA_WRITE,
        properties: ['writeWithoutResponse'],
        writeRoute: { device: 'g2', channel: `${peer}_ota` },
        notifyWire: null,
      },
      {
        uuid: GATT_UUIDS.G2_OTA_NOTIFY,
        properties: ['notify'],
        writeRoute: null,
        notifyWire: { service: '1001', characteristic: '0002' },
      },
    ],
  };
}

const R1_MAIN_SERVICE: GattServiceSpec = {
  uuid: GATT_UUIDS.R1_MAIN_SERVICE,
  characteristics: [
    {
      uuid: GATT_UUIDS.R1_MAIN_WRITE,
      properties: ['write', 'writeWithoutResponse'],
      writeRoute: { device: 'r1', channel: 'r1' },
      notifyWire: null,
    },
    {
      uuid: GATT_UUIDS.R1_MAIN_NOTIFY,
      properties: ['notify'],
      writeRoute: null,
      notifyWire: { service: 'BAE80001', characteristic: 'BAE80013' },
    },
  ],
};

const R1_DFU_SERVICE: GattServiceSpec = {
  uuid: GATT_UUIDS.R1_DFU_SERVICE,
  characteristics: [
    {
      uuid: GATT_UUIDS.R1_DFU_CONTROL,
      properties: ['write', 'notify'],
      writeRoute: { device: 'r1', channel: GATT_UUIDS.R1_DFU_CONTROL },
      notifyWire: { service: 'FE59', characteristic: '8EC90001' },
    },
    {
      uuid: GATT_UUIDS.R1_DFU_PACKET,
      properties: ['writeWithoutResponse'],
      writeRoute: { device: 'r1', channel: GATT_UUIDS.R1_DFU_PACKET },
      notifyWire: { service: 'FE59', characteristic: '8EC90002' },
    },
    {
      uuid: GATT_UUIDS.R1_DFU_BUTTONLESS,
      properties: ['write', 'notify'],
      writeRoute: { device: 'r1', channel: GATT_UUIDS.R1_DFU_BUTTONLESS },
      notifyWire: { service: 'FE59', characteristic: '8EC90003' },
    },
  ],
};

const GAP_SERVICE: GattServiceSpec = {
  uuid: GATT_UUIDS.GAP_SERVICE,
  characteristics: [{
    uuid: GATT_UUIDS.DEVICE_NAME,
    properties: ['read'],
    writeRoute: null,
    notifyWire: null,
  }],
};

/** Every service and characteristic a peer can expose in any mode: the wire schema. */
export const GATT_SERVICES_BY_PEER: Readonly<Record<PeerId, readonly GattServiceSpec[]>> = {
  g2_r: [GAP_SERVICE, g2ControlService('g2_r'), g2FileService('g2_r'), g2OtaService('g2_r')],
  g2_l: [GAP_SERVICE, g2ControlService('g2_l'), G2_RENDER_SERVICE, g2FileService('g2_l'), g2OtaService('g2_l')],
  r1: [GAP_SERVICE, R1_MAIN_SERVICE, R1_DFU_SERVICE],
};

/**
 * R1 runs either its application or the Nordic Secure DFU bootloader. The
 * application exposes the main service and FE59 with only the buttonless
 * characteristic; the bootloader exposes FE59 control and packet and nothing else.
 */
export type R1Mode = 'application' | 'bootloader';

function pickCharacteristics(service: GattServiceSpec, uuids: readonly string[]): GattServiceSpec {
  return { uuid: service.uuid, characteristics: service.characteristics.filter((c) => uuids.includes(c.uuid)) };
}

const R1_SERVICES_BY_MODE: Readonly<Record<R1Mode, readonly GattServiceSpec[]>> = {
  application: [GAP_SERVICE, R1_MAIN_SERVICE, pickCharacteristics(R1_DFU_SERVICE, [GATT_UUIDS.R1_DFU_BUTTONLESS])],
  bootloader: [pickCharacteristics(R1_DFU_SERVICE, [GATT_UUIDS.R1_DFU_CONTROL, GATT_UUIDS.R1_DFU_PACKET])],
};

/** The services a peer exposes right now; R1's depend on its mode. */
export function exposedGattServices(peer: PeerId, r1Mode: R1Mode): readonly GattServiceSpec[] {
  return peer === 'r1' ? R1_SERVICES_BY_MODE[r1Mode] : GATT_SERVICES_BY_PEER[peer];
}

export function describeServices(services: readonly GattServiceSpec[]): readonly GattServiceDescriptor[] {
  return services.map((service) => ({
    uuid: service.uuid,
    characteristics: service.characteristics.map((characteristic) => ({
      uuid: characteristic.uuid,
      properties: [...characteristic.properties],
    })),
  }));
}

export function describeGattServices(peer: PeerId, r1Mode: R1Mode = 'application'): readonly GattServiceDescriptor[] {
  return describeServices(exposedGattServices(peer, r1Mode));
}

export interface ResolvedCharacteristic {
  readonly peer: PeerId;
  readonly service: string;
  readonly characteristic: GattCharacteristicSpec;
}

export function resolvePeerCharacteristic(peer: PeerId, uuid: string): ResolvedCharacteristic | null {
  const wanted = uuid.trim().toLowerCase();
  for (const service of GATT_SERVICES_BY_PEER[peer]) {
    for (const characteristic of service.characteristics) {
      if (characteristic.uuid.toLowerCase() === wanted) {
        return { peer, service: service.uuid, characteristic };
      }
    }
  }
  return null;
}

export interface NotificationCoordinates {
  readonly service: string;
  readonly characteristic: string;
}

export function resolveNotificationCharacteristic(
  peer: PeerId,
  wireService: string,
  wireCharacteristic: string,
): NotificationCoordinates | null {
  const serviceTag = wireService.trim().toLowerCase();
  const characteristicTag = wireCharacteristic.trim().toLowerCase();
  for (const service of GATT_SERVICES_BY_PEER[peer]) {
    for (const characteristic of service.characteristics) {
      const wire = characteristic.notifyWire;
      if (wire === null) continue;
      const serviceMatches =
        serviceTag === wire.service.toLowerCase() || serviceTag === service.uuid.toLowerCase();
      const characteristicMatches =
        characteristicTag === wire.characteristic.toLowerCase()
        || characteristicTag === characteristic.uuid.toLowerCase();
      if (serviceMatches && characteristicMatches) {
        return { service: service.uuid, characteristic: characteristic.uuid };
      }
    }
  }
  return null;
}

interface CharacteristicCatalogEntry {
  readonly serviceUuid: string;
  readonly spec: GattCharacteristicSpec;
}

const CHARACTERISTIC_CATALOG = new Map<string, CharacteristicCatalogEntry>();
const SERVICE_CATALOG = new Map<string, GattServiceSpec>();

for (const peer of PEER_IDS) {
  for (const service of GATT_SERVICES_BY_PEER[peer]) {
    const serviceKey = service.uuid.toLowerCase();
    if (!SERVICE_CATALOG.has(serviceKey)) SERVICE_CATALOG.set(serviceKey, service);
    for (const spec of service.characteristics) {
      const key = spec.uuid.toLowerCase();
      if (!CHARACTERISTIC_CATALOG.has(key)) {
        CHARACTERISTIC_CATALOG.set(key, { serviceUuid: service.uuid, spec });
      }
    }
  }
}

export interface CharacteristicMapping {
  readonly serviceUuid: string;
  readonly characteristic: GattCharacteristicSpec;
}

export function findCharacteristicMapping(uuid: string): CharacteristicMapping | null {
  const entry = CHARACTERISTIC_CATALOG.get(uuid.trim().toLowerCase());
  if (entry === undefined) return null;
  return { serviceUuid: entry.serviceUuid, characteristic: entry.spec };
}

export function isKnownServiceUuid(uuid: string): boolean {
  return SERVICE_CATALOG.has(uuid.trim().toLowerCase());
}

export const GATT_ERROR_CODES = {
  INVALID_JSON: 'INVALID_JSON',
  INVALID_MESSAGE: 'INVALID_MESSAGE',
  INVALID_REQUEST_ID: 'INVALID_REQUEST_ID',
  UNKNOWN_COMMAND: 'UNKNOWN_COMMAND',
  UNKNOWN_PEER: 'UNKNOWN_PEER',
  INVALID_CONNECTION_ID: 'INVALID_CONNECTION_ID',
  UNKNOWN_CONNECTION: 'UNKNOWN_CONNECTION',
  STALE_CONNECTION: 'STALE_CONNECTION',
  CONNECTION_CLOSED: 'CONNECTION_CLOSED',
  INVALID_BASE64: 'INVALID_BASE64',
  UNKNOWN_CHARACTERISTIC: 'UNKNOWN_CHARACTERISTIC',
  CHARACTERISTIC_NOT_AVAILABLE: 'CHARACTERISTIC_NOT_AVAILABLE',
  CHARACTERISTIC_NOT_READABLE: 'CHARACTERISTIC_NOT_READABLE',
  CHARACTERISTIC_NOT_WRITABLE: 'CHARACTERISTIC_NOT_WRITABLE',
  CHARACTERISTIC_NOT_NOTIFIABLE: 'CHARACTERISTIC_NOT_NOTIFIABLE',
  WRITE_TYPE_NOT_SUPPORTED: 'WRITE_TYPE_NOT_SUPPORTED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  MTU_EXCEEDED: 'MTU_EXCEEDED',
  INVALID_MTU: 'INVALID_MTU',
  QUEUE_OVERFLOW: 'QUEUE_OVERFLOW',
  ATT_ERROR: 'ATT_ERROR',
  EMULATOR_ERROR: 'EMULATOR_ERROR',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type GattErrorCode = (typeof GATT_ERROR_CODES)[keyof typeof GATT_ERROR_CODES];

export function isGattErrorCode(value: unknown): value is GattErrorCode {
  return typeof value === 'string'
    && Object.values(GATT_ERROR_CODES).some((code) => code === value);
}

export type RequestId = string | number;
export type ConnectionId = string & { readonly __brand: 'ConnectionId' };

const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CONNECTION_ID_PATTERN = /^conn-(g2_r|g2_l|r1)-([1-9][0-9]{0,8})$/;

export function isRequestId(value: unknown): value is RequestId {
  if (typeof value === 'string') return REQUEST_ID_PATTERN.test(value);
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isConnectionId(value: unknown): value is ConnectionId {
  return typeof value === 'string' && CONNECTION_ID_PATTERN.test(value);
}

export function makeConnectionId(peer: PeerId, generation: number): ConnectionId | null {
  if (!Number.isSafeInteger(generation) || generation <= 0) return null;
  const value = `conn-${peer}-${generation}`;
  return isConnectionId(value) ? value : null;
}

export interface ParsedConnectionId {
  readonly peer: PeerId;
  readonly generation: number;
}

export function parseConnectionId(value: unknown): ParsedConnectionId | null {
  if (!isConnectionId(value)) return null;
  const match = CONNECTION_ID_PATTERN.exec(value);
  if (match === null) return null;
  const peer = match[1];
  const generationText = match[2];
  if (peer === undefined || generationText === undefined || !isPeerId(peer)) return null;
  const generation = Number(generationText);
  if (!Number.isSafeInteger(generation) || generation <= 0) return null;
  return { peer, generation };
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function base64Index(code: number): number {
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 71;
  if (code >= 48 && code <= 57) return code + 4;
  if (code === 43) return 62;
  if (code === 47) return 63;
  return -1;
}

export function encodeBase64(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index] ?? 0;
    const b1 = bytes[index + 1];
    const b2 = bytes[index + 2];
    out += BASE64_ALPHABET.charAt((b0 >> 2) & 0x3f);
    out += BASE64_ALPHABET.charAt(((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4));
    if (b1 === undefined) {
      out += '==';
    } else if (b2 === undefined) {
      out += BASE64_ALPHABET.charAt(((b1 & 0x0f) << 2) | 0);
      out += '=';
    } else {
      out += BASE64_ALPHABET.charAt(((b1 & 0x0f) << 2) | ((b2 >> 6) & 0x03));
      out += BASE64_ALPHABET.charAt(b2 & 0x3f);
    }
  }
  return out;
}

export function decodeBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0 || !BASE64_PATTERN.test(text)) return null;
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const outLength = (text.length / 4) * 3 - padding;
  const out = new Uint8Array(outLength);
  let write = 0;
  for (let index = 0; index < text.length; index += 4) {
    const c0 = base64Index(text.charCodeAt(index));
    const c1 = base64Index(text.charCodeAt(index + 1));
    const third = text.charAt(index + 2);
    const fourth = text.charAt(index + 3);
    const c2 = third === '=' ? -1 : base64Index(third.charCodeAt(0));
    const c3 = fourth === '=' ? -1 : base64Index(fourth.charCodeAt(0));
    if (c0 < 0 || c1 < 0 || (third !== '=' && c2 < 0) || (fourth !== '=' && c3 < 0)) return null;
    if (third === '=' && fourth !== '=') return null;
    if (write < outLength) out[write] = (c0 << 2) | (c1 >> 4);
    write += 1;
    if (c2 >= 0 && write < outLength) out[write] = ((c1 & 0x0f) << 4) | (c2 >> 2);
    if (c2 >= 0) write += 1;
    if (c3 >= 0 && write < outLength) out[write] = ((c2 & 0x03) << 6) | c3;
    if (c3 >= 0) write += 1;
  }
  return encodeBase64(out) === text ? out : null;
}

export function isBase64(value: unknown): value is string {
  return typeof value === 'string' && decodeBase64(value) !== null;
}

export const MAC_ADDRESS_PATTERN = /^(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;

export function isMacAddress(value: unknown): value is string {
  return typeof value === 'string' && MAC_ADDRESS_PATTERN.test(value);
}

export interface EmulatorMetadata {
  readonly backend: string;
  readonly executesFirmware: boolean;
  readonly g2LeftMic?: boolean;
}

export interface Advertisement {
  readonly peer: PeerId;
  readonly name: string;
  readonly address: string;
  readonly connectable: boolean;
  readonly serviceUuids: readonly string[];
  readonly emulator: EmulatorMetadata;
}

export interface ConnectionInfo {
  readonly otaBlock?: true;
  readonly connectionId: ConnectionId;
  readonly peer: PeerId;
  readonly generation: number;
  readonly mtu: number;
  readonly name: string;
  readonly address: string;
  readonly services: readonly GattServiceDescriptor[];
  readonly emulator: EmulatorMetadata;
}

export interface ScanStartCommand {
  readonly type: 'scan_start';
  readonly requestId: RequestId;
}

export interface ScanStopCommand {
  readonly type: 'scan_stop';
  readonly requestId: RequestId;
}

export interface ConnectCommand {
  readonly type: 'connect';
  readonly requestId: RequestId;
  readonly peer: PeerId;
}

export interface DisconnectCommand {
  readonly type: 'disconnect';
  readonly requestId: RequestId;
  readonly connectionId: ConnectionId;
}

export interface SubscribeCommand {
  readonly type: 'subscribe';
  readonly requestId: RequestId;
  readonly connectionId: ConnectionId;
  readonly characteristic: string;
  readonly enable: boolean;
}

export interface ReadCommand {
  readonly type: 'read';
  readonly requestId: RequestId;
  readonly connectionId: ConnectionId;
  readonly characteristic: string;
}

export interface WriteCommand {
  readonly type: 'write';
  readonly requestId: RequestId;
  readonly connectionId: ConnectionId;
  readonly characteristic: string;
  readonly data: string;
  readonly withResponse: boolean;
  readonly otaBlock?: true;
}

export interface RequestMtuCommand {
  readonly type: 'request_mtu';
  readonly requestId: RequestId;
  readonly connectionId: ConnectionId;
  readonly mtu: number;
}

/**
 * Answered once the emulated devices have run to `untilMs` on the bridge's clock, after every
 * notification from before then. A harness that drives the clock also holds the devices there until
 * the client's next `wait_clock`. The bridge's clock starts at 0 and never goes back.
 */
export interface WaitClockCommand {
  readonly type: 'wait_clock';
  readonly requestId: RequestId;
  readonly untilMs: number;
}

export type ClientCommand =
  | ScanStartCommand
  | ScanStopCommand
  | ConnectCommand
  | DisconnectCommand
  | SubscribeCommand
  | ReadCommand
  | WriteCommand
  | RequestMtuCommand
  | WaitClockCommand;

export const CLIENT_COMMAND_TYPES = [
  'scan_start',
  'scan_stop',
  'connect',
  'disconnect',
  'subscribe',
  'read',
  'write',
  'request_mtu',
  'wait_clock',
] as const;
export type ClientCommandType = (typeof CLIENT_COMMAND_TYPES)[number];

export interface ScanStartResult {
  readonly scanning: boolean;
  readonly advertisements: readonly Advertisement[];
}

export interface ScanStopResult {
  readonly scanning: boolean;
}

export interface DisconnectResult {
  readonly connectionId: ConnectionId;
  readonly disconnected: boolean;
}

export interface SubscribeResult {
  readonly connectionId: ConnectionId;
  readonly characteristic: string;
  readonly subscribed: boolean;
}

export interface ReadResult {
  readonly connectionId: ConnectionId;
  readonly characteristic: string;
  readonly data: string;
}

export interface WriteResult {
  readonly connectionId: ConnectionId;
  readonly characteristic: string;
  readonly written: number;
  readonly withResponse: boolean;
}

export interface RequestMtuResult {
  readonly connectionId: ConnectionId;
  readonly mtu: number;
  readonly previousMtu: number;
}

export interface WaitClockResult {
  readonly timeMs: number;
}

export interface ResponseMessage<C extends ClientCommandType, R> {
  readonly type: 'response';
  readonly command: C;
  readonly requestId: RequestId;
  readonly result: R;
}

export type ServerResponseMessage =
  | ResponseMessage<'scan_start', ScanStartResult>
  | ResponseMessage<'scan_stop', ScanStopResult>
  | ResponseMessage<'connect', ConnectionInfo>
  | ResponseMessage<'disconnect', DisconnectResult>
  | ResponseMessage<'subscribe', SubscribeResult>
  | ResponseMessage<'read', ReadResult>
  | ResponseMessage<'write', WriteResult>
  | ResponseMessage<'request_mtu', RequestMtuResult>
  | ResponseMessage<'wait_clock', WaitClockResult>;

export interface NotificationMessage {
  readonly type: 'notification';
  readonly connectionId: ConnectionId;
  readonly peer: PeerId;
  readonly generation: number;
  readonly service: string;
  readonly characteristic: string;
  readonly data: string;
  readonly length: number;
  readonly seq: number;
  readonly timeMs: number;
}

export interface AdvertisementMessage {
  readonly type: 'advertisement';
  readonly advertisement: Advertisement;
}

export type DisconnectReason =
  | 'requested'
  | 'replaced'
  | 'peer_disconnected'
  | 'socket_closed'
  | 'bridge_closed'
  | 'error';

export interface DisconnectedMessage {
  readonly type: 'disconnected';
  readonly connectionId: ConnectionId;
  readonly peer: PeerId;
  readonly generation: number;
  readonly reason: DisconnectReason;
}

export interface ErrorMessage {
  readonly type: 'error';
  readonly requestId: RequestId | null;
  readonly code: GattErrorCode;
  readonly message: string;
}

export type ServerMessage =
  | ServerResponseMessage
  | NotificationMessage
  | AdvertisementMessage
  | DisconnectedMessage
  | ErrorMessage;

export interface ParseSuccess<T> {
  readonly ok: true;
  readonly value: T;
}

export interface ParseFailure {
  readonly ok: false;
  readonly code: GattErrorCode;
  readonly message: string;
  readonly requestId: RequestId | null;
}

export type ParseResult<T> = ParseSuccess<T> | ParseFailure;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isSafeIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isMtu(value: unknown): value is number {
  return isSafeIntegerInRange(value, GATT_MIN_MTU, GATT_MAX_MTU);
}

function success<T>(value: T): ParseSuccess<T> {
  return { ok: true, value };
}

function failure<T>(code: GattErrorCode, message: string, requestId: RequestId | null = null): ParseFailure {
  return { ok: false, code, message, requestId };
}

function extractRawRequestId(record: Record<string, unknown>): unknown {
  return record.requestId !== undefined ? record.requestId : record.id;
}

function isGattProperty(value: unknown): value is GattCharacteristicProperty {
  return value === 'read' || value === 'write' || value === 'writeWithoutResponse' || value === 'notify';
}

function parseEmulatorMetadata(value: unknown): EmulatorMetadata | null {
  if (!isRecord(value)) return null;
  const backend = value.backend;
  const executesFirmware = value.executesFirmware;
  if (!isNonEmptyString(backend) || typeof executesFirmware !== 'boolean') return null;
  return { backend, executesFirmware, ...(typeof value.g2LeftMic === 'boolean' ? { g2LeftMic: value.g2LeftMic } : {}) };
}

export function parseAdvertisement(value: unknown): Advertisement | null {
  if (!isRecord(value)) return null;
  const peer = value.peer;
  const name = value.name;
  const address = value.address;
  const connectable = value.connectable;
  const serviceUuids = value.serviceUuids;
  const emulator = parseEmulatorMetadata(value.emulator);
  if (!isPeerId(peer) || !isNonEmptyString(name) || !isMacAddress(address) || typeof connectable !== 'boolean') return null;
  if (!Array.isArray(serviceUuids) || emulator === null) return null;
  const uuids: string[] = [];
  for (const entry of serviceUuids) {
    if (typeof entry !== 'string' || !isKnownServiceUuid(entry)) return null;
    const service = GATT_SERVICES_BY_PEER[peer].find((candidate) => candidate.uuid.toLowerCase() === entry.trim().toLowerCase());
    if (service === undefined) return null;
    uuids.push(service.uuid);
  }
  return { peer, name, address, connectable, serviceUuids: uuids, emulator };
}

function parseServiceDescriptor(value: unknown, peer: PeerId): GattServiceDescriptor | null {
  if (!isRecord(value)) return null;
  const uuid = value.uuid;
  const characteristicsRaw = value.characteristics;
  if (typeof uuid !== 'string' || !isKnownServiceUuid(uuid)) return null;
  const serviceSpec = GATT_SERVICES_BY_PEER[peer].find(
    (candidate) => candidate.uuid.toLowerCase() === uuid.trim().toLowerCase(),
  );
  if (serviceSpec === undefined || !Array.isArray(characteristicsRaw)) return null;
  const characteristics: GattCharacteristicDescriptor[] = [];
  for (const entry of characteristicsRaw) {
    if (!isRecord(entry)) return null;
    const characteristicUuid = entry.uuid;
    const propertiesRaw = entry.properties;
    if (typeof characteristicUuid !== 'string' || !Array.isArray(propertiesRaw)) return null;
    const known = serviceSpec.characteristics.find(
      (candidate) => candidate.uuid.toLowerCase() === characteristicUuid.toLowerCase(),
    );
    if (known === undefined) return null;
    const properties: GattCharacteristicProperty[] = [];
    for (const property of propertiesRaw) {
      if (!isGattProperty(property) || !known.properties.includes(property)) return null;
      properties.push(property);
    }
    if (properties.length === 0) return null;
    characteristics.push({ uuid: known.uuid, properties });
  }
  if (characteristics.length === 0) return null;
  return { uuid: serviceSpec.uuid, characteristics };
}

export function parseConnectionInfo(value: unknown): ConnectionInfo | null {
  if (!isRecord(value)) return null;
  const connectionId = value.connectionId;
  const peer = value.peer;
  const generation = value.generation;
  const mtu = value.mtu;
  const name = value.name;
  const address = value.address;
  const servicesRaw = value.services;
  const emulator = parseEmulatorMetadata(value.emulator);
  if (!isConnectionId(connectionId) || !isPeerId(peer) || !isSafeIntegerInRange(generation, 1, 999_999_999)) return null;
  const parsedId = parseConnectionId(connectionId);
  if (parsedId === null || parsedId.peer !== peer || parsedId.generation !== generation) return null;
  if (!isMtu(mtu) || !isNonEmptyString(name) || !isMacAddress(address) || emulator === null) return null;
  if (!Array.isArray(servicesRaw)) return null;
  const services: GattServiceDescriptor[] = [];
  for (const entry of servicesRaw) {
    const service = parseServiceDescriptor(entry, peer);
    if (service === null) return null;
    services.push(service);
  }
  if (services.length === 0) return null;
  return { connectionId, peer, generation, mtu, name, address, services, emulator,
    ...(value.otaBlock === true ? { otaBlock: true as const } : {}) };
}

function parseScanStartResult(value: unknown): ScanStartResult | null {
  if (!isRecord(value) || typeof value.scanning !== 'boolean' || !Array.isArray(value.advertisements)) return null;
  const advertisements: Advertisement[] = [];
  for (const entry of value.advertisements) {
    const advertisement = parseAdvertisement(entry);
    if (advertisement === null) return null;
    advertisements.push(advertisement);
  }
  return { scanning: value.scanning, advertisements };
}

function parseDisconnectResult(value: unknown): DisconnectResult | null {
  if (!isRecord(value) || !isConnectionId(value.connectionId) || typeof value.disconnected !== 'boolean') return null;
  return { connectionId: value.connectionId, disconnected: value.disconnected };
}

function parseSubscribeResult(value: unknown): SubscribeResult | null {
  if (!isRecord(value) || !isConnectionId(value.connectionId) || typeof value.subscribed !== 'boolean') return null;
  if (typeof value.characteristic !== 'string') return null;
  const parsedId = parseConnectionId(value.connectionId);
  if (parsedId === null) return null;
  const mapping = resolvePeerCharacteristic(parsedId.peer, value.characteristic);
  if (mapping === null || !mapping.characteristic.properties.includes('notify')) return null;
  return {
    connectionId: value.connectionId,
    characteristic: mapping.characteristic.uuid,
    subscribed: value.subscribed,
  };
}

const OTA_BODY_BYTES = G2OtaProto.BLOCK_BYTES + 2;
const OTA_MAX_WRITE_BYTES = 11 + OTA_BODY_BYTES + 8 * Math.ceil(OTA_BODY_BYTES / G2OtaProto.FRAG_BYTES);

function parseWriteResult(value: unknown): WriteResult | null {
  if (!isRecord(value) || !isConnectionId(value.connectionId) || typeof value.withResponse !== 'boolean') return null;
  if (!isSafeIntegerInRange(value.written, 0, OTA_MAX_WRITE_BYTES)) return null;
  if (typeof value.characteristic !== 'string') return null;
  const parsedId = parseConnectionId(value.connectionId);
  if (parsedId === null) return null;
  const mapping = resolvePeerCharacteristic(parsedId.peer, value.characteristic);
  if (mapping === null || (value.written > GATT_MAX_WRITE_BYTES && mapping.characteristic.uuid !== GATT_UUIDS.G2_OTA_WRITE)) return null;
  const properties = mapping.characteristic.properties;
  const supported = value.withResponse ? properties.includes('write') : properties.includes('writeWithoutResponse');
  if (!supported) return null;
  return {
    connectionId: value.connectionId,
    characteristic: mapping.characteristic.uuid,
    written: value.written,
    withResponse: value.withResponse,
  };
}

function parseRequestMtuResult(value: unknown): RequestMtuResult | null {
  if (!isRecord(value) || !isConnectionId(value.connectionId)) return null;
  if (!isMtu(value.mtu) || !isMtu(value.previousMtu)) return null;
  return { connectionId: value.connectionId, mtu: value.mtu, previousMtu: value.previousMtu };
}

function parseNotificationMessage(record: Record<string, unknown>): NotificationMessage | null {
  const connectionId = record.connectionId;
  const peer = record.peer;
  const generation = record.generation;
  const service = record.service;
  const characteristic = record.characteristic;
  const data = record.data;
  const length = record.length;
  const seq = record.seq;
  const timeMs = record.timeMs;
  if (!isConnectionId(connectionId) || !isPeerId(peer) || !isSafeIntegerInRange(generation, 1, 999_999_999)) return null;
  const parsedId = parseConnectionId(connectionId);
  if (parsedId === null || parsedId.peer !== peer || parsedId.generation !== generation) return null;
  if (typeof service !== 'string' || typeof characteristic !== 'string' || typeof data !== 'string') return null;
  const resolved = resolvePeerCharacteristic(peer, characteristic);
  if (
    resolved === null
    || resolved.service.toLowerCase() !== service.trim().toLowerCase()
    || !resolved.characteristic.properties.includes('notify')
  ) {
    return null;
  }
  const bytes = decodeBase64(data);
  if (bytes === null) return null;
  if (!isSafeIntegerInRange(length, 0, GATT_MAX_WRITE_BYTES)) return null;
  if (length !== bytes.length) return null;
  if (!isSafeIntegerInRange(seq, 0, Number.MAX_SAFE_INTEGER)) return null;
  if (!isSafeIntegerInRange(timeMs, 0, Number.MAX_SAFE_INTEGER)) return null;
  return {
    type: 'notification',
    connectionId,
    peer,
    generation,
    service: resolved.service,
    characteristic: resolved.characteristic.uuid,
    data,
    length,
    seq,
    timeMs,
  };
}

const DISCONNECT_REASONS: readonly DisconnectReason[] = [
  'requested',
  'replaced',
  'peer_disconnected',
  'socket_closed',
  'bridge_closed',
  'error',
];

function isDisconnectReason(value: unknown): value is DisconnectReason {
  return typeof value === 'string' && DISCONNECT_REASONS.some((reason) => reason === value);
}

function parseDisconnectedMessage(record: Record<string, unknown>): DisconnectedMessage | null {
  const connectionId = record.connectionId;
  const peer = record.peer;
  const generation = record.generation;
  const reason = record.reason;
  if (!isConnectionId(connectionId) || !isPeerId(peer) || !isSafeIntegerInRange(generation, 1, 999_999_999)) return null;
  const parsedId = parseConnectionId(connectionId);
  if (parsedId === null || parsedId.peer !== peer || parsedId.generation !== generation) return null;
  if (!isDisconnectReason(reason)) return null;
  return { type: 'disconnected', connectionId, peer, generation, reason };
}

function parseErrorMessage(record: Record<string, unknown>): ErrorMessage | null {
  const requestId = record.requestId;
  const code = record.code;
  const message = record.message;
  if (requestId !== null && !isRequestId(requestId)) return null;
  if (!isGattErrorCode(code) || typeof message !== 'string' || message.length === 0) return null;
  return { type: 'error', requestId, code, message };
}

function validOtaBlock(bytes: Uint8Array): boolean {
  if (bytes.length < 22 || bytes.length > OTA_MAX_WRITE_BYTES) return false;
  const seq = bytes[2]!;
  let offset = 0;
  const body: number[] = [];
  let index = 0;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return false;
    const length = bytes[offset + 3]!;
    if (offset + 8 + length > bytes.length) return false;
    if (index > 0) body.push(...bytes.subarray(offset + 8, offset + 8 + length));
    offset += 8 + length;
    index++;
  }
  if (body.length < 3 || body.length > OTA_BODY_BYTES) return false;
  const frames = G2OtaProto.block(Uint8Array.from(body.slice(0, -2)), seq);
  const expected = frames.flatMap(frame => Array.from(frame));
  return expected.length === bytes.length && expected.every((byte, i) => byte === bytes[i]);
}

export function parseClientMessage(input: unknown): ParseResult<ClientCommand> {
  if (!isRecord(input)) {
    return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'message must be a JSON object');
  }
  const rawRequestId = extractRawRequestId(input);
  if (!isRequestId(rawRequestId)) {
    return failure(
      GATT_ERROR_CODES.INVALID_REQUEST_ID,
      'requestId must be a non-empty identifier string or a non-negative safe integer',
    );
  }
  const requestId = rawRequestId;
  const type = input.type;
  if (typeof type !== 'string') {
    return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'message type must be a string', requestId);
  }
  switch (type) {
    case 'scan_start':
      return success({ type: 'scan_start', requestId });
    case 'scan_stop':
      return success({ type: 'scan_stop', requestId });
    case 'connect': {
      const peer = input.peer;
      if (!isPeerId(peer)) {
        return failure(GATT_ERROR_CODES.UNKNOWN_PEER, 'peer must be g2_r, g2_l, or r1', requestId);
      }
      return success({ type: 'connect', requestId, peer });
    }
    case 'disconnect': {
      const connectionId = input.connectionId;
      if (!isConnectionId(connectionId)) {
        return failure(GATT_ERROR_CODES.INVALID_CONNECTION_ID, 'connectionId is not a valid connection id', requestId);
      }
      return success({ type: 'disconnect', requestId, connectionId });
    }
    case 'subscribe': {
      const connectionId = input.connectionId;
      if (!isConnectionId(connectionId)) {
        return failure(GATT_ERROR_CODES.INVALID_CONNECTION_ID, 'connectionId is not a valid connection id', requestId);
      }
      const characteristic = input.characteristic;
      if (typeof characteristic !== 'string') {
        return failure(GATT_ERROR_CODES.UNKNOWN_CHARACTERISTIC, 'characteristic must be a GATT UUID string', requestId);
      }
      const mapping = findCharacteristicMapping(characteristic);
      if (mapping === null) {
        return failure(GATT_ERROR_CODES.UNKNOWN_CHARACTERISTIC, `unknown characteristic ${characteristic}`, requestId);
      }
      if (!mapping.characteristic.properties.includes('notify')) {
        return failure(
          GATT_ERROR_CODES.CHARACTERISTIC_NOT_NOTIFIABLE,
          `characteristic ${mapping.characteristic.uuid} does not support notifications`,
          requestId,
        );
      }
      const enable = input.enable;
      if (typeof enable !== 'boolean') {
        return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'enable must be a boolean', requestId);
      }
      return success({
        type: 'subscribe',
        requestId,
        connectionId,
        characteristic: mapping.characteristic.uuid,
        enable,
      });
    }
    case 'read': {
      const connectionId = input.connectionId;
      if (!isConnectionId(connectionId)) {
        return failure(GATT_ERROR_CODES.INVALID_CONNECTION_ID, 'connectionId is not a valid connection id', requestId);
      }
      const characteristic = typeof input.characteristic === 'string'
        ? findCharacteristicMapping(input.characteristic)
        : null;
      if (characteristic === null) {
        return failure(GATT_ERROR_CODES.UNKNOWN_CHARACTERISTIC, 'unknown characteristic', requestId);
      }
      return success({ type: 'read', requestId, connectionId, characteristic: characteristic.characteristic.uuid });
    }
    case 'write': {
      const connectionId = input.connectionId;
      if (!isConnectionId(connectionId)) {
        return failure(GATT_ERROR_CODES.INVALID_CONNECTION_ID, 'connectionId is not a valid connection id', requestId);
      }
      const characteristic = input.characteristic;
      if (typeof characteristic !== 'string') {
        return failure(GATT_ERROR_CODES.UNKNOWN_CHARACTERISTIC, 'characteristic must be a GATT UUID string', requestId);
      }
      const mapping = findCharacteristicMapping(characteristic);
      if (mapping === null) {
        return failure(GATT_ERROR_CODES.UNKNOWN_CHARACTERISTIC, `unknown characteristic ${characteristic}`, requestId);
      }
      if (
        !mapping.characteristic.properties.includes('write')
        && !mapping.characteristic.properties.includes('writeWithoutResponse')
      ) {
        return failure(
          GATT_ERROR_CODES.CHARACTERISTIC_NOT_WRITABLE,
          `characteristic ${mapping.characteristic.uuid} is not writable`,
          requestId,
        );
      }
      const withResponse = input.withResponse;
      if (typeof withResponse !== 'boolean') {
        return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'withResponse must be a boolean', requestId);
      }
      const supported = withResponse
        ? mapping.characteristic.properties.includes('write')
        : mapping.characteristic.properties.includes('writeWithoutResponse');
      if (!supported) {
        return failure(
          GATT_ERROR_CODES.WRITE_TYPE_NOT_SUPPORTED,
          withResponse
            ? `characteristic ${mapping.characteristic.uuid} does not support write with response`
            : `characteristic ${mapping.characteristic.uuid} does not support write without response`,
          requestId,
        );
      }
      const data = input.data;
      if (typeof data !== 'string') {
        return failure(GATT_ERROR_CODES.INVALID_BASE64, 'data must be a base64 string', requestId);
      }
      const bytes = decodeBase64(data);
      if (bytes === null) {
        return failure(GATT_ERROR_CODES.INVALID_BASE64, 'data is not valid canonical base64', requestId);
      }
      const otaBlock = input.otaBlock === true;
      if (input.otaBlock !== undefined && input.otaBlock !== true) {
        return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'otaBlock must be true when present', requestId);
      }
      if (otaBlock) {
        if (withResponse || mapping.characteristic.uuid !== GATT_UUIDS.G2_OTA_WRITE || !validOtaBlock(bytes)) {
          return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid OTA block', requestId);
        }
      } else if (bytes.length > GATT_MAX_WRITE_BYTES) {
        return failure(
          GATT_ERROR_CODES.PAYLOAD_TOO_LARGE,
          `write payload ${bytes.length} bytes exceeds maximum ${GATT_MAX_WRITE_BYTES}`,
          requestId,
        );
      }
      return success({
        type: 'write',
        requestId,
        connectionId,
        characteristic: mapping.characteristic.uuid,
        data,
        withResponse,
        ...(otaBlock ? { otaBlock: true as const } : {}),
      });
    }
    case 'request_mtu': {
      const connectionId = input.connectionId;
      if (!isConnectionId(connectionId)) {
        return failure(GATT_ERROR_CODES.INVALID_CONNECTION_ID, 'connectionId is not a valid connection id', requestId);
      }
      const mtu = input.mtu;
      if (!isMtu(mtu)) {
        return failure(
          GATT_ERROR_CODES.INVALID_MTU,
          `mtu must be an integer in ${GATT_MIN_MTU}..${GATT_MAX_MTU}`,
          requestId,
        );
      }
      return success({ type: 'request_mtu', requestId, connectionId, mtu });
    }
    case 'wait_clock': {
      const untilMs = input.untilMs;
      if (!isDeviceTime(untilMs)) {
        return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'untilMs must be a non-negative integer', requestId);
      }
      return success({ type: 'wait_clock', requestId, untilMs });
    }
    default:
      return failure(GATT_ERROR_CODES.UNKNOWN_COMMAND, `unknown command ${type}`, requestId);
  }
}

function isDeviceTime(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

export function parseServerMessage(input: unknown): ParseResult<ServerMessage> {
  if (!isRecord(input)) {
    return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'server message must be a JSON object');
  }
  const type = input.type;
  if (typeof type !== 'string') {
    return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'server message type must be a string');
  }
  if (type === 'response') {
    const requestId = input.requestId;
    if (!isRequestId(requestId)) {
      return failure(GATT_ERROR_CODES.INVALID_REQUEST_ID, 'response requestId is invalid');
    }
    const command = input.command;
    const result = input.result;
    switch (command) {
      case 'scan_start': {
        const parsed = parseScanStartResult(result);
        if (parsed === null) return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid scan_start result', requestId);
        return success({ type: 'response', command: 'scan_start', requestId, result: parsed });
      }
      case 'scan_stop': {
        if (!isRecord(result) || typeof result.scanning !== 'boolean') {
          return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid scan_stop result', requestId);
        }
        return success({ type: 'response', command: 'scan_stop', requestId, result: { scanning: result.scanning } });
      }
      case 'connect': {
        const parsed = parseConnectionInfo(result);
        if (parsed === null) return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid connect result', requestId);
        return success({ type: 'response', command: 'connect', requestId, result: parsed });
      }
      case 'disconnect': {
        const parsed = parseDisconnectResult(result);
        if (parsed === null) return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid disconnect result', requestId);
        return success({ type: 'response', command: 'disconnect', requestId, result: parsed });
      }
      case 'subscribe': {
        const parsed = parseSubscribeResult(result);
        if (parsed === null) return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid subscribe result', requestId);
        return success({ type: 'response', command: 'subscribe', requestId, result: parsed });
      }
      case 'read': {
        if (!isRecord(result) || !isConnectionId(result.connectionId)
          || typeof result.characteristic !== 'string' || typeof result.data !== 'string'
          || decodeBase64(result.data) === null) {
          return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid read result', requestId);
        }
        const peer = parseConnectionId(result.connectionId)?.peer;
        const mapping = peer === undefined ? null : resolvePeerCharacteristic(peer, result.characteristic);
        if (!mapping?.characteristic.properties.includes('read')) {
          return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid read characteristic', requestId);
        }
        return success({ type: 'response', command: 'read', requestId, result: {
          connectionId: result.connectionId,
          characteristic: mapping.characteristic.uuid,
          data: result.data,
        } });
      }
      case 'write': {
        const parsed = parseWriteResult(result);
        if (parsed === null) return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid write result', requestId);
        return success({ type: 'response', command: 'write', requestId, result: parsed });
      }
      case 'request_mtu': {
        const parsed = parseRequestMtuResult(result);
        if (parsed === null) return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid request_mtu result', requestId);
        return success({ type: 'response', command: 'request_mtu', requestId, result: parsed });
      }
      case 'wait_clock': {
        if (!isRecord(result) || !isDeviceTime(result.timeMs)) {
          return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid wait_clock result', requestId);
        }
        return success({ type: 'response', command: 'wait_clock', requestId, result: { timeMs: result.timeMs } });
      }
      default:
        return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'response command is invalid', requestId);
    }
  }
  if (type === 'notification') {
    const parsed = parseNotificationMessage(input);
    if (parsed === null) return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid notification message');
    return success(parsed);
  }
  if (type === 'advertisement') {
    const parsed = parseAdvertisement(input.advertisement);
    if (parsed === null) return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid advertisement message');
    return success({ type: 'advertisement', advertisement: parsed });
  }
  if (type === 'disconnected') {
    const parsed = parseDisconnectedMessage(input);
    if (parsed === null) return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid disconnected message');
    return success(parsed);
  }
  if (type === 'error') {
    const parsed = parseErrorMessage(input);
    if (parsed === null) return failure(GATT_ERROR_CODES.INVALID_MESSAGE, 'invalid error message');
    return success(parsed);
  }
  return failure(GATT_ERROR_CODES.INVALID_MESSAGE, `unknown server message type ${type}`);
}
