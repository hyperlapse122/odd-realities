import {
  Crc16,
  G2OtaProto,
  R1DfuProto,
  RingProtocol,
  encodeUtf8,
  type Bundle,
  type RingPacket,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import {
  R1Link,
  type ActiveLink,
  type LogDraft,
  type SessionHost,
  RoleOperationQueue,
  type EnqueueOptions,
  createFixedClock,
  freezeSnapshot,
  createInitialSnapshot,
  patchLink,
  patchR1,
  type ActiveRole,
  type CompanionSnapshot,
  type LogEntry,
} from '@hyperlapse122/odd-realities-react-native/session';
import type {
  AppError,
  DeviceRole,
  FirmwareLinkProfile,
  GattConnection,
  GattNotification,
  Outcome,
  ScannedDevice,
  TransportCapabilities,
} from '@hyperlapse122/odd-realities-react-native/transport';
import type { FirmwareConnection, FirmwareTransportPort } from '../../../src/features/health/firmware/transport';

export const FIXED_EPOCH_MS = Date.UTC(2026, 11, 18, 3, 4, 5);
export const FIXED_OFFSET_MINUTES = 540;

export function ok<T>(value: T): Outcome<T> {
  return { ok: true, value };
}

export function fail<T>(code: string, message: string, retryable = false): Outcome<T> {
  return { ok: false, error: { code, message, retryable } };
}

export const TEST_CAPABILITIES: TransportCapabilities = {
  backend: 'renode',
  executesFirmware: true,
  modeledRingBinding: true,
  bondControl: false,
  macAddress: true,
  g2LeftMic: true,
  g2Ota: true,
  r1Dfu: true,
};

export const TEST_DEVICES: readonly ScannedDevice[] = [
  {
    id: 'g2_r',
    role: 'g2_r',
    name: 'Even G2_S21_R_0201',
    address: '02:45:76:00:02:01',
    rssi: -40,
  },
  {
    id: 'g2_l',
    role: 'g2_l',
    name: 'Even G2_S21_L_0201',
    address: '02:45:76:00:02:02',
    rssi: -45,
  },
  {
    id: 'r1',
    role: 'r1',
    name: 'EVEN R1_000101',
    address: '02:45:76:00:01:01',
    rssi: -50,
  },
];

export async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve();
}

interface FakeHostOptions {
  readonly capabilities?: TransportCapabilities;
  readonly devices?: readonly ScannedDevice[];
  readonly notificationTimeoutMs?: number;
  readonly logLimit?: number;
}

export class FakeFeatureHost implements SessionHost {
  readonly clock = createFixedClock(FIXED_EPOCH_MS, FIXED_OFFSET_MINUTES);
  readonly notificationTimeoutMs: number;
  private snapshot: CompanionSnapshot;
  private readonly active: Partial<Record<ActiveRole, ActiveLink>> = {};
  private readonly epochs: Record<ActiveRole, number> = { g2_r: 1, g2_l: 1, r1: 1 };
  private readonly queues: Record<ActiveRole, RoleOperationQueue> = {
    g2_r: new RoleOperationQueue(),
    g2_l: new RoleOperationQueue(),
    r1: new RoleOperationQueue(),
  };
  private readonly logLimit: number;
  private logCounter = 0;

  constructor(options: FakeHostOptions = {}) {
    this.notificationTimeoutMs = options.notificationTimeoutMs ?? 1_000;
    this.logLimit = options.logLimit ?? 300;
    const base = createInitialSnapshot();
    const capabilities = options.capabilities ?? TEST_CAPABILITIES;
    const devices = options.devices ?? TEST_DEVICES;
    this.snapshot = freezeSnapshot({
      ...base,
      backend: capabilities.backend,
      executesFirmware: capabilities.executesFirmware,
      capabilities,
      scan: { status: 'idle', devices, error: null },
    });
  }

  getSnapshot = (): CompanionSnapshot => this.snapshot;

  apply(updater: (current: CompanionSnapshot) => CompanionSnapshot): void {
    const current = this.snapshot;
    const next = updater(current);
    if (next !== current) this.snapshot = freezeSnapshot(next);
  }

  mutate(updater: (current: CompanionSnapshot) => CompanionSnapshot): void {
    this.apply(updater);
  }

  appendLog(draft: LogDraft): void {
    this.apply((current) => this.withLog(current, draft));
  }

  withLog(current: CompanionSnapshot, draft: LogDraft): CompanionSnapshot {
    this.logCounter += 1;
    const entry: LogEntry = {
      id: this.logCounter,
      timeMs: this.clock.date.now().getTime(),
      dir: draft.dir,
      tag: this.clean(draft.tag),
      label: this.clean(draft.label),
      summary: this.clean(draft.summary),
      hex: draft.redacted === true ? '[redacted]' : draft.hex ?? null,
      redacted: draft.redacted === true,
    };
    const logs = [entry, ...current.logs].slice(0, this.logLimit);
    return { ...current, logs };
  }

  withError(
    current: CompanionSnapshot,
    source: string,
    code: string,
    message: string,
  ): CompanionSnapshot {
    return {
      ...current,
      errorState: {
        code,
        message: this.clean(message),
        source,
        at: this.clock.date.now().getTime(),
      },
    };
  }

  reportFailure(role: ActiveRole, code: string, message: string, label: string): void {
    this.apply((current) => {
      const logged = this.withLog(current, {
        dir: 'SYS',
        tag: role === 'r1' ? 'R1' : role === 'g2_l' ? 'G2L' : 'G2',
        label,
        summary: `${code}: ${message}`,
      });
      return this.withError(logged, role, code, message);
    });
  }

  reportOperationBusy(role: ActiveRole, action: string): void {
    this.reportFailure(role, 'operation_busy', `${action} rejected: operation queue is full`, 'OPERATION_BUSY');
  }

  clean(text: string): string {
    return text;
  }

  activeLink(role: ActiveRole): ActiveLink | undefined {
    return this.active[role];
  }

  isCurrentEpoch(role: ActiveRole, epoch: number): boolean {
    return this.epochs[role] === epoch && this.active[role]?.epoch === epoch;
  }

  isCurrentLink(
    role: ActiveRole,
    epoch: number,
    generation: number,
    connection: GattConnection,
  ): boolean {
    const record = this.active[role];
    return (
      record !== undefined
      && this.epochs[role] === epoch
      && record.epoch === epoch
      && record.generation === generation
      && record.connection === connection
      && connection.connected
    );
  }

  enqueueRole(role: ActiveRole, task: () => Promise<void>, options?: EnqueueOptions): Promise<void> {
    return this.queues[role].enqueue(task, options);
  }

  bondCapableTransport(): null {
    return null;
  }

  attachLink(role: Exclude<ActiveRole, 'g2_l'>, connection: GattConnection, device: ScannedDevice): ActiveLink {
    const record: ActiveLink = {
      role,
      epoch: this.epochs[role],
      generation: connection.generation,
      device,
      connection,
      unsubscribe: () => {},
    };
    this.active[role] = record;
    this.apply((current) => {
      if (role === 'r1') {
        const patched = patchLink(current, 'r1', {
          device,
          phase: 'ready',
          connected: true,
          ready: true,
          generation: connection.generation,
          mtu: connection.mtu,
          error: null,
        });
        return patchR1(patched, {
          pair: { status: 'ok', result: 3, error: null },
          timeSync: {
            ...current.r1.timeSync,
            status: 'ok',
            result: 3,
            error: null,
            unixSec: Math.floor(FIXED_EPOCH_MS / 1000),
            timezoneHours: FIXED_OFFSET_MINUTES / 60,
          },
        });
      }
      return patchLink(current, 'g2_r', {
        device,
        phase: 'ready',
        connected: true,
        ready: true,
        generation: connection.generation,
        mtu: connection.mtu,
        error: null,
      });
    });
    return record;
  }

  detachLink(role: ActiveRole): void {
    delete this.active[role];
    this.apply((current) => patchLink(current, role, {
      phase: 'disconnected',
      connected: false,
      ready: false,
    }));
  }
}

export interface R1TestConnectionOptions {
  readonly generation?: number;
  readonly capabilities?: TransportCapabilities;
}

export class R1TestConnection implements GattConnection {
  readonly role = 'r1' as const;
  readonly generation: number;
  readonly capabilities: TransportCapabilities;
  mtu = 247;
  connected = true;
  readonly writes: Array<{ readonly characteristic: string; readonly data: Uint8Array; readonly withResponse: boolean }> = [];
  readonly subscribed: string[] = [];
  handler: ((packet: RingPacket, connection: R1TestConnection) => void) | null = null;
  failNextWrite: AppError | null = null;
  private readonly listeners = new Set<(notification: GattNotification) => void>();

  constructor(options: R1TestConnectionOptions = {}) {
    this.generation = options.generation ?? 1;
    this.capabilities = options.capabilities ?? TEST_CAPABILITIES;
  }

  write(characteristic: string, data: Uint8Array, withResponse = false): Promise<Outcome<void>> {
    if (!this.connected) return Promise.resolve(fail('disconnected', 'Connection closed'));
    if (this.failNextWrite !== null) {
      const error = this.failNextWrite;
      this.failNextWrite = null;
      return Promise.resolve({ ok: false, error });
    }
    this.writes.push({ characteristic, data: data.slice(), withResponse });
    if (characteristic.toLowerCase() === GATT_UUIDS.R1_MAIN_WRITE.toLowerCase()) {
      const packet = RingProtocol.decode(data);
      if (packet !== null) this.handler?.(packet, this);
    }
    return Promise.resolve(ok(undefined));
  }

  read(): Promise<Outcome<Uint8Array>> {
    return Promise.resolve(fail('read_unsupported', 'No reads'));
  }

  subscribe(characteristic: string): Promise<Outcome<void>> {
    this.subscribed.push(characteristic);
    return Promise.resolve(ok(undefined));
  }

  requestMtu(bytes: number): Promise<Outcome<number>> {
    this.mtu = bytes;
    return Promise.resolve(ok(bytes));
  }

  onNotification(listener: (notification: GattNotification) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  disconnect(): Promise<void> {
    this.connected = false;
    return Promise.resolve();
  }

  emitR1(notification: GattNotification): void {
    for (const listener of [...this.listeners]) listener(notification);
  }

  emitPacket(options: {
    readonly moduleWire: number;
    readonly cmdWire: number;
    readonly subWire: number;
    readonly seq: number;
    readonly status: number;
    readonly payload?: Uint8Array;
  }): void {
    const bytes = RingProtocol.encodeV2Raw(
      options.seq,
      options.moduleWire,
      options.cmdWire,
      options.subWire,
      options.payload ?? new Uint8Array(0),
      options.status,
      0x64,
      0x64,
      'firmware',
    );
    this.emitR1({ characteristic: GATT_UUIDS.R1_MAIN_NOTIFY, data: bytes });
  }

  emitRaw(bytes: Uint8Array): void {
    this.emitR1({ characteristic: GATT_UUIDS.R1_MAIN_NOTIFY, data: bytes });
  }
}

export interface R1ResponderOptions {
  readonly algoStatus?: number;
  readonly algoUuid?: string;
  readonly config1Payload?: Uint8Array;
  readonly config2Payload?: Uint8Array;
  readonly drop?: (packet: RingPacket) => boolean;
  readonly ackStatus?: (packet: RingPacket) => number | undefined;
  readonly responsePayload?: (packet: RingPacket) => Uint8Array | undefined;
  readonly staleAckOnce?: (packet: RingPacket) => boolean;
}

export function createR1Responder(
  connection: R1TestConnection,
  options: R1ResponderOptions = {},
): void {
  const config1 = options.config1Payload ?? (() => {
    const payload = new Uint8Array(12);
    const view = new DataView(payload.buffer);
    view.setUint32(0, 1_700_000_000, true);
    payload[4] = 1;
    return payload;
  })();
  const config2 = options.config2Payload ?? (() => {
    const payload = new Uint8Array(12);
    const view = new DataView(payload.buffer);
    view.setUint32(0, 1_700_000_000, true);
    payload[4] = 1;
    payload[5] = 0;
    return payload;
  })();
  let staleSent = false;
  connection.handler = (packet, conn) => {
    if (!packet.v2) return;
    if (options.drop?.(packet) === true) return;
    let status = options.ackStatus?.(packet) ?? 0x03;
    let payload = options.responsePayload?.(packet);
    if (payload === undefined) {
      if (packet.module === 1 && packet.cmd === 0 && packet.sub === 11) {
        const algoStatus = options.algoStatus ?? 0;
        const uuid = encodeUtf8(options.algoUuid ?? '');
        payload = new Uint8Array(2 + uuid.length);
        payload[0] = algoStatus;
        payload[1] = 0;
        payload.set(uuid, 2);
      } else if (packet.module === 1 && packet.cmd === 0 && packet.sub === 14) {
        payload = config1;
      } else if (packet.module === 1 && packet.cmd === 0 && packet.sub === 15) {
        payload = config2;
      } else {
        payload = new Uint8Array(0);
      }
    }
    if (options.staleAckOnce?.(packet) === true && !staleSent) {
      staleSent = true;
      conn.emitPacket({
        moduleWire: packet.module,
        cmdWire: packet.cmd,
        subWire: packet.sub,
        seq: (packet.seq + 1) & 0xff,
        status,
        payload,
      });
    }
    conn.emitPacket({
      moduleWire: packet.module,
      cmdWire: packet.cmd,
      subWire: packet.sub,
      seq: packet.seq,
      status,
      payload,
    });
  };
}

export function createR1LinkFor(host: FakeFeatureHost): R1Link {
  return new R1Link(host);
}

export class FakeFirmwareConnection implements FirmwareConnection {
  readonly role: Exclude<DeviceRole, 'unknown'>;
  readonly generation: number;
  readonly capabilities?: TransportCapabilities;
  mtu = 247;
  connected = true;
  readonly writes: Array<{ readonly characteristic: string; readonly data: Uint8Array; readonly withResponse: boolean }> = [];
  readonly subscribed: string[] = [];
  failedSubscribes = new Set<string>();
  writeFailure: AppError | null = null;
  mtuLimit: number | null = null;
  onWrite: ((characteristic: string, data: Uint8Array, withResponse: boolean, connection: FakeFirmwareConnection) => void) | null = null;
  /** Refuses a write the peer's GATT server would reject, before it reaches onWrite. */
  writeGate: ((characteristic: string, connection: FakeFirmwareConnection) => AppError | null) | null = null;
  private readonly listeners = new Set<(notification: GattNotification) => void>();
  private readonly disconnectListeners = new Set<() => void>();

  constructor(options: {
    readonly role: Exclude<DeviceRole, 'unknown'>;
    readonly generation: number;
    readonly capabilities?: TransportCapabilities;
    readonly mtu?: number;
  }) {
    this.role = options.role;
    this.generation = options.generation;
    this.capabilities = options.capabilities ?? TEST_CAPABILITIES;
    this.mtu = options.mtu ?? 247;
  }

  async write(
    characteristic: string,
    data: Uint8Array,
    withResponse = false,
  ): Promise<Outcome<void>> {
    if (!this.connected) return fail('disconnected', 'Firmware connection closed');
    if (this.writeFailure !== null) {
      const error = this.writeFailure;
      this.writeFailure = null;
      return { ok: false, error };
    }
    const rejected = this.writeGate?.(characteristic, this) ?? null;
    if (rejected !== null) return { ok: false, error: rejected };
    this.writes.push({ characteristic, data: data.slice(), withResponse });
    this.onWrite?.(characteristic, data, withResponse, this);
    return ok(undefined);
  }

  async subscribe(characteristic: string): Promise<Outcome<void>> {
    if (!this.connected) return fail('disconnected', 'Firmware connection closed');
    if (this.failedSubscribes.has(characteristic.toLowerCase())) {
      return fail('characteristic_not_available', `Characteristic ${characteristic} unavailable`);
    }
    this.subscribed.push(characteristic);
    return ok(undefined);
  }

  async requestMtu(bytes: number): Promise<Outcome<number>> {
    if (!this.connected) return fail('disconnected', 'Firmware connection closed');
    this.mtu = this.mtuLimit === null ? bytes : Math.min(bytes, this.mtuLimit);
    return ok(this.mtu);
  }

  onNotification(listener: (notification: GattNotification) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onDisconnected(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => {
      this.disconnectListeners.delete(listener);
    };
  }

  emit(characteristic: string, data: Uint8Array): void {
    for (const listener of [...this.listeners]) {
      listener({ characteristic, data: data.slice() });
    }
  }

  dropFromRemote(): void {
    if (!this.connected) return;
    this.connected = false;
    for (const listener of [...this.disconnectListeners]) listener();
    this.listeners.clear();
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    this.connected = false;
    this.onWrite = null;
    for (const listener of [...this.disconnectListeners]) listener();
    this.listeners.clear();
  }
}

type FakeConnectHandler = (
  device: ScannedDevice,
  generation: number,
  profile: FirmwareLinkProfile,
) => Promise<Outcome<FirmwareConnection>> | Outcome<FirmwareConnection>;

export class FakeFirmwareTransport implements FirmwareTransportPort {
  readonly connectCalls: ScannedDevice[] = [];
  readonly connectProfiles: FirmwareLinkProfile[] = [];
  readonly connections: FakeFirmwareConnection[] = [];
  private generation = 0;
  connectHandler: FakeConnectHandler;

  constructor(connectHandler?: FakeConnectHandler) {
    this.connectHandler = connectHandler ?? ((device, generation) => {
      const connection = new FakeFirmwareConnection({ role: device.role === 'unknown' ? 'r1' : device.role, generation });
      this.connections.push(connection);
      return ok(connection);
    });
  }

  async connectFirmware(
    device: ScannedDevice,
    profile: FirmwareLinkProfile,
    signal: AbortSignal,
  ): Promise<Outcome<FirmwareConnection>> {
    this.connectCalls.push(device);
    this.connectProfiles.push(profile);
    if (signal.aborted) return fail('aborted', 'Aborted');
    this.generation += 1;
    const outcome = await this.connectHandler(device, this.generation, profile);
    if (outcome.ok && outcome.value instanceof FakeFirmwareConnection) {
      if (!this.connections.includes(outcome.value)) this.connections.push(outcome.value);
    }
    return outcome;
  }
}

export type G2BlockReply = number | 'drop';

export interface FakeG2OtaOptions {
  readonly beginStatuses?: readonly number[];
  readonly fileCheckStatuses?: readonly number[];
  readonly blockReplies?: readonly G2BlockReply[];
  readonly endStatuses?: readonly number[];
  readonly endDelayMs?: number | 'drop';
  readonly emitCharacteristic?: string;
  readonly staleBlockAckEvery?: boolean;
  /** Added to every ACK sequence, modelling firmware that does not echo it. */
  readonly ackSeqOffset?: number;
}

export interface FakeG2OtaEvent {
  readonly type: 'begin' | 'fileCheck' | 'blockMarker' | 'block' | 'end' | 'heartbeat' | 'malformed';
  readonly seq?: number;
  readonly header?: Uint8Array;
  readonly block?: Uint8Array;
  readonly detail?: string;
}

export class FakeG2OtaDevice {
  readonly events: FakeG2OtaEvent[] = [];
  readonly acks: Array<{ seq: number; sid: number; opcode: number; status: number }> = [];
  private readonly options: FakeG2OtaOptions;
  private readonly queues = {
    begin: [] as number[],
    fileCheck: [] as number[],
    block: [] as G2BlockReply[],
    end: [] as number[],
  };
  private readonly frameState = new WeakMap<FakeFirmwareConnection, Map<number, {
    sid: number;
    total: number;
    chunks: Uint8Array[];
    nextIndex: number;
  }>>();
  private staleCounter = 0;

  constructor(options: FakeG2OtaOptions = {}) {
    this.options = options;
    this.queues.begin.push(...(options.beginStatuses ?? []));
    this.queues.fileCheck.push(...(options.fileCheckStatuses ?? []));
    this.queues.block.push(...(options.blockReplies ?? []));
    this.queues.end.push(...(options.endStatuses ?? []));
  }

  attach(connection: FakeFirmwareConnection): void {
    connection.onWrite = (characteristic, data, _withResponse, conn) => {
      if (
        characteristic !== G2OtaProto.DATA_WRITE
        && characteristic !== G2OtaProto.CTRL_WRITE
      ) {
        return;
      }
      this.handleFrame(conn, data);
    };
  }

  private nextStatus(queue: number[], fallback = 0): number {
    return queue.shift() ?? fallback;
  }

  private nextBlockReply(): G2BlockReply {
    return this.queues.block.shift() ?? 0;
  }

  private handleFrame(connection: FakeFirmwareConnection, frame: Uint8Array): void {
    if (frame.length < 8 || frame[0] !== 0xaa || frame[1] !== 0x21) {
      this.events.push({ type: 'malformed', detail: 'bad frame header' });
      return;
    }
    const seq = frame[2]!;
    const chunkLen = frame[3]!;
    const total = frame[4]!;
    const index = frame[5]!;
    const sid = frame[6]!;
    const flags = frame[7]!;
    if (flags !== 0 || chunkLen !== frame.length - 8 || index < 1 || index > total) {
      this.events.push({ type: 'malformed', detail: `bad header seq=${seq} len=${chunkLen} idx=${index}/${total}` });
      return;
    }
    let map = this.frameState.get(connection);
    if (map === undefined) {
      map = new Map();
      this.frameState.set(connection, map);
    }
    let entry = map.get(seq);
    if (entry === undefined || entry.sid !== sid || entry.total !== total) {
      entry = { sid, total, chunks: [], nextIndex: 1 };
      map.set(seq, entry);
    }
    if (index !== entry.nextIndex) {
      this.events.push({ type: 'malformed', detail: `out of order fragment seq=${seq} ${index}!=${entry.nextIndex}` });
      return;
    }
    entry.chunks.push(frame.slice(8));
    entry.nextIndex += 1;
    if (entry.nextIndex <= entry.total) return;
    map.delete(seq);
    const body = new Uint8Array(entry.chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of entry.chunks) {
      body.set(chunk, offset);
      offset += chunk.length;
    }
    if (body.length < 2) {
      this.events.push({ type: 'malformed', detail: `short body seq=${seq}` });
      return;
    }
    const payload = body.slice(0, body.length - 2);
    const storedCrc = body[body.length - 2]! | (body[body.length - 1]! << 8);
    const calculated = Crc16.compute(payload);
    if (storedCrc !== calculated) {
      this.events.push({ type: 'malformed', detail: `crc mismatch seq=${seq}` });
      return;
    }
    this.handlePayload(connection, sid, seq, payload);
  }

  private handlePayload(
    connection: FakeFirmwareConnection,
    sid: number,
    seq: number,
    payload: Uint8Array,
  ): void {
    if (sid === G2OtaProto.SID_HEARTBEAT) {
      this.events.push({ type: 'heartbeat', seq });
      return;
    }
    if (sid === G2OtaProto.SID_CONTROL) {
      const opcode = payload[0]!;
      if (opcode === G2OtaProto.Op.BEGIN) {
        this.events.push({ type: 'begin', seq });
        const status = this.nextStatus(this.queues.begin);
        this.sendAck(connection, seq, sid, opcode, status);
        return;
      }
      if (opcode === G2OtaProto.Op.FILE_CHECK) {
        const header = payload.slice(1);
        this.events.push({ type: 'fileCheck', seq, header });
        if (header.length !== 128) {
          this.sendAck(connection, seq, sid, opcode, G2OtaProto.Status.HEADER_ERR);
          return;
        }
        const status = this.nextStatus(this.queues.fileCheck);
        this.sendAck(connection, seq, sid, opcode, status);
        return;
      }
      if (opcode === G2OtaProto.Op.BLOCK) {
        this.events.push({ type: 'blockMarker', seq });
        return;
      }
      if (opcode === G2OtaProto.Op.END) {
        this.events.push({ type: 'end', seq });
        const status = this.nextStatus(this.queues.end);
        const delay = this.options.endDelayMs;
        if (delay === 'drop') return;
        if (delay !== undefined) {
          setTimeout(() => this.sendAck(connection, seq, sid, opcode, status), delay);
          return;
        }
        this.sendAck(connection, seq, sid, opcode, status);
        return;
      }
      this.events.push({ type: 'malformed', detail: `unknown opcode ${opcode}` });
      return;
    }
    if (sid === G2OtaProto.SID_BLOCK) {
      this.events.push({ type: 'block', seq, block: payload.slice() });
      const reply = this.nextBlockReply();
      if (reply === 'drop') return;
      if (this.options.staleBlockAckEvery === true) {
        this.staleCounter += 1;
        const staleSeq = (seq + 0x33 + this.staleCounter) & 0xff;
        this.sendAck(connection, staleSeq, sid, G2OtaProto.Op.BLOCK, 0);
      }
      this.sendAck(connection, seq, sid, G2OtaProto.Op.BLOCK, reply);
      return;
    }
    this.events.push({ type: 'malformed', detail: `unknown sid ${sid}` });
  }

  private sendAck(
    connection: FakeFirmwareConnection,
    seq: number,
    sid: number,
    opcode: number,
    status: number,
  ): void {
    seq += this.options.ackSeqOffset ?? 0;
    const payload = Uint8Array.of(opcode, status);
    const crc = Crc16.compute(payload);
    const frame = Uint8Array.of(
      0xaa,
      0x12,
      seq & 0xff,
      4,
      1,
      1,
      sid & 0xff,
      0,
      opcode & 0xff,
      status & 0xff,
      crc & 0xff,
      (crc >>> 8) & 0xff,
    );
    this.acks.push({ seq: seq & 0xff, sid, opcode, status });
    connection.emit(this.options.emitCharacteristic ?? G2OtaProto.DATA_NOTIFY, frame);
  }
}

export interface FakeR1DfuOptions {
  readonly maxSize?: number;
  readonly hasButtonless?: boolean;
  readonly buttonlessDisconnect?: boolean;
  readonly crcFailures?: number;
  readonly dataCrcFailures?: number;
  readonly prnFailures?: number;
  readonly dropResponseCount?: number;
  readonly hangOps?: readonly number[];
  readonly expectedFirmwareSize?: number;
  /** Max object size reported by SELECT(DATA) only; CREATE still enforces `maxSize`. */
  readonly dataSelectMaxSize?: number;
}

export interface FakeR1DfuSeed {
  readonly committedInit?: Uint8Array;
  readonly committedFirmware?: Uint8Array;
  readonly objectType?: number | null;
  readonly objectDeclaredSize?: number;
  readonly objectData?: Uint8Array;
  readonly packetsInObject?: number;
  readonly prn?: number;
  readonly initValidated?: boolean;
}

export class FakeR1DfuDevice {
  maxSize: number;
  dataSelectMaxSize: number | undefined;
  hasButtonless: boolean;
  buttonlessDisconnect = true;
  crcFailures: number;
  dataCrcFailures: number;
  prnFailures: number;
  dropResponseCount: number;
  hangOps: Set<number>;
  expectedFirmwareSize: number | undefined;
  committedInit = new Uint8Array(0);
  committedFirmware = new Uint8Array(0);
  selectedType: number | null = null;
  objectType: number | null = null;
  objectDeclaredSize = 0;
  objectData = new Uint8Array(0);
  packetsInObject = 0;
  prn = 0;
  initValidated = false;
  completed = false;
  readonly controlWrites: Array<{ readonly payload: Uint8Array; readonly withResponse: boolean }> = [];
  readonly packetWrites: Array<{ readonly data: Uint8Array; readonly withResponse: boolean }> = [];
  readonly responses: Array<{ readonly op: number; readonly status: number; readonly payload: Uint8Array }> = [];
  readonly buttonlessWrites: Array<{ readonly data: Uint8Array; readonly withResponse: boolean }> = [];

  constructor(options: FakeR1DfuOptions = {}) {
    this.maxSize = options.maxSize ?? 4096;
    this.dataSelectMaxSize = options.dataSelectMaxSize;
    this.hasButtonless = options.hasButtonless ?? true;
    this.buttonlessDisconnect = options.buttonlessDisconnect ?? true;
    this.crcFailures = options.crcFailures ?? 0;
    this.dataCrcFailures = options.dataCrcFailures ?? 0;
    this.prnFailures = options.prnFailures ?? 0;
    this.dropResponseCount = options.dropResponseCount ?? 0;
    this.hangOps = new Set(options.hangOps ?? []);
    this.expectedFirmwareSize = options.expectedFirmwareSize;
  }

  seed(seed: FakeR1DfuSeed): void {
    if (seed.committedInit !== undefined) this.committedInit = seed.committedInit.slice();
    if (seed.committedFirmware !== undefined) this.committedFirmware = seed.committedFirmware.slice();
    if (seed.objectType !== undefined) this.objectType = seed.objectType;
    if (seed.objectDeclaredSize !== undefined) this.objectDeclaredSize = seed.objectDeclaredSize;
    if (seed.objectData !== undefined) this.objectData = seed.objectData.slice();
    if (seed.packetsInObject !== undefined) this.packetsInObject = seed.packetsInObject;
    if (seed.prn !== undefined) this.prn = seed.prn;
    if (seed.initValidated !== undefined) this.initValidated = seed.initValidated;
  }

  attach(connection: FakeFirmwareConnection): void {
    // Nordic ble_dfu rejects ENTER_BOOTLOADER with ATT 0xFD until indications are enabled.
    connection.writeGate = (characteristic, conn) => (
      characteristic.toLowerCase() === R1DfuProto.DFU_BUTTONLESS.toLowerCase()
      && !conn.subscribed.some((uuid) => uuid.toLowerCase() === R1DfuProto.DFU_BUTTONLESS.toLowerCase())
        ? { code: 'write_failed', message: 'ATT error 0xFD (CCCD improperly configured)', retryable: false }
        : null
    );
    connection.onWrite = (characteristic, data, withResponse, conn) => {
      const normalized = characteristic.toLowerCase();
      if (normalized === R1DfuProto.DFU_BUTTONLESS.toLowerCase()) {
        this.buttonlessWrites.push({ data: data.slice(), withResponse });
        if (data[0] === 1) {
          if (this.buttonlessDisconnect) conn.dropFromRemote();
        }
        return;
      }
      if (normalized === R1DfuProto.DFU_CONTROL.toLowerCase()) {
        this.controlWrites.push({ payload: data.slice(), withResponse });
        this.handleControl(conn, data);
        return;
      }
      if (normalized === R1DfuProto.DFU_PACKET.toLowerCase()) {
        this.packetWrites.push({ data: data.slice(), withResponse });
        this.handlePacket(conn, data);
      }
    };
  }

  private response(op: number, status: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
    const out = new Uint8Array(3 + payload.length);
    out[0] = 0x60;
    out[1] = op;
    out[2] = status;
    out.set(payload, 3);
    this.responses.push({ op, status, payload: payload.slice() });
    return out;
  }

  private emitResponse(connection: FakeFirmwareConnection, op: number, status: number, payload?: Uint8Array): void {
    connection.emit(R1DfuProto.DFU_CONTROL, this.response(op, status, payload));
  }

  private prefixFor(type: number): Uint8Array {
    const base = type === 1 ? this.committedInit : this.committedFirmware;
    if (this.objectType !== type) return base.slice();
    const out = new Uint8Array(base.length + this.objectData.length);
    out.set(base, 0);
    out.set(this.objectData, base.length);
    return out;
  }

  private prefixState(type: number): { offset: number; crc: number } {
    const prefix = this.prefixFor(type);
    return { offset: prefix.length, crc: R1DfuProto.crc32(prefix) };
  }

  private handleControl(connection: FakeFirmwareConnection, data: Uint8Array): void {
    if (data.length === 0) return;
    const op = data[0]!;
    if (this.hangOps.has(op)) return;
    if (this.dropResponseCount > 0) {
      this.dropResponseCount -= 1;
      return;
    }
    if (op === R1DfuProto.Op.SELECT) {
      const type = data[1] ?? 0;
      if (type !== 1 && type !== 2) {
        this.emitResponse(connection, op, 7);
        return;
      }
      this.selectedType = type;
      const state = this.prefixState(type);
      const payload = new Uint8Array(12);
      const view = new DataView(payload.buffer);
      const reported = type === 2 ? (this.dataSelectMaxSize ?? this.maxSize) : this.maxSize;
      view.setUint32(0, reported >>> 0, true);
      view.setUint32(4, state.offset >>> 0, true);
      view.setUint32(8, state.crc >>> 0, true);
      this.emitResponse(connection, op, 1, payload);
      return;
    }
    if (op === R1DfuProto.Op.CREATE) {
      if (data.length < 6) {
        this.emitResponse(connection, op, 3);
        return;
      }
      const type = data[1]!;
      const size = new DataView(data.buffer, data.byteOffset + 2, 4).getUint32(0, true);
      if ((type !== 1 && type !== 2) || size === 0 || size > this.maxSize) {
        this.emitResponse(connection, op, 3);
        return;
      }
      if (type === 2 && !this.initValidated) {
        this.emitResponse(connection, op, 8);
        return;
      }
      this.selectedType = type;
      this.objectType = type;
      this.objectDeclaredSize = size;
      this.objectData = new Uint8Array(0);
      this.packetsInObject = 0;
      this.emitResponse(connection, op, 1);
      return;
    }
    if (op === R1DfuProto.Op.SET_PRN) {
      if (data.length < 3) {
        this.emitResponse(connection, op, 3);
        return;
      }
      this.prn = data[1]! | (data[2]! << 8);
      this.packetsInObject = 0;
      this.emitResponse(connection, op, 1);
      return;
    }
    if (op === R1DfuProto.Op.CALC_CRC) {
      const type = this.objectType ?? (this.lastType());
      if (type === null) {
        this.emitResponse(connection, op, 8);
        return;
      }
      const state = this.prefixState(type);
      let crc = state.crc;
      if (this.crcFailures > 0) {
        this.crcFailures -= 1;
        crc = (crc ^ 0x1) >>> 0;
      } else if (type === 2 && this.dataCrcFailures > 0) {
        this.dataCrcFailures -= 1;
        crc = (crc ^ 0x1) >>> 0;
      }
      const payload = new Uint8Array(8);
      const view = new DataView(payload.buffer);
      view.setUint32(0, state.offset >>> 0, true);
      view.setUint32(4, crc >>> 0, true);
      this.emitResponse(connection, op, 1, payload);
      return;
    }
    if (op === R1DfuProto.Op.EXECUTE) {
      this.handleExecute(connection);
      return;
    }
    if (op === R1DfuProto.Op.REQUEST_RECEIPT) {
      const type = this.objectType;
      if (type === null) {
        this.emitResponse(connection, op, 8);
        return;
      }
      const state = this.prefixState(type);
      const payload = new Uint8Array(8);
      const view = new DataView(payload.buffer);
      view.setUint32(0, state.offset >>> 0, true);
      view.setUint32(4, state.crc >>> 0, true);
      this.emitResponse(connection, op, 1, payload);
      return;
    }
    this.emitResponse(connection, op, 2);
  }

  private lastType(): number | null {
    const last = this.controlWrites.at(-1);
    if (last === undefined) return null;
    const op = last.payload[0];
    if (op === R1DfuProto.Op.SELECT || op === R1DfuProto.Op.CREATE) return last.payload[1] ?? null;
    return null;
  }

  private handleExecute(connection: FakeFirmwareConnection): void {
    if (this.objectType === null) {
      if (this.initValidated || this.completed) {
        this.emitResponse(connection, R1DfuProto.Op.EXECUTE, 1);
      } else {
        this.emitResponse(connection, R1DfuProto.Op.EXECUTE, 8);
      }
      return;
    }
    if (this.selectedType !== null && this.selectedType !== this.objectType) {
      // Restoring/validating a previously committed object type while another
      // in-progress object is present is a successful no-op in the target model.
      if (this.initValidated || this.completed) {
        this.emitResponse(connection, R1DfuProto.Op.EXECUTE, 1);
      } else {
        this.emitResponse(connection, R1DfuProto.Op.EXECUTE, 8);
      }
      return;
    }
    if (this.objectData.length !== this.objectDeclaredSize) {
      this.emitResponse(connection, R1DfuProto.Op.EXECUTE, 6);
      return;
    }
    if (this.objectType === 1) {
      this.committedInit = this.objectData.slice();
      this.initValidated = true;
    } else {
      const merged = new Uint8Array(this.committedFirmware.length + this.objectData.length);
      merged.set(this.committedFirmware, 0);
      merged.set(this.objectData, this.committedFirmware.length);
      this.committedFirmware = merged;
      if (
        this.expectedFirmwareSize !== undefined
        && this.committedFirmware.length === this.expectedFirmwareSize
      ) {
        this.completed = true;
      }
    }
    this.objectType = null;
    this.objectData = new Uint8Array(0);
    this.objectDeclaredSize = 0;
    this.emitResponse(connection, R1DfuProto.Op.EXECUTE, 1);
  }

  private handlePacket(connection: FakeFirmwareConnection, data: Uint8Array): void {
    if (this.objectType === null || data.length === 0) return;
    const remaining = this.objectDeclaredSize - this.objectData.length;
    if (remaining <= 0) return;
    const take = Math.min(data.length, remaining);
    const next = new Uint8Array(this.objectData.length + take);
    next.set(this.objectData, 0);
    next.set(data.slice(0, take), this.objectData.length);
    this.objectData = next;
    this.packetsInObject += 1;
    if (this.prn > 0 && this.packetsInObject % this.prn === 0) {
      const state = this.prefixState(this.objectType);
      let offset = state.offset;
      let crc = state.crc;
      if (this.prnFailures > 0) {
        this.prnFailures -= 1;
        offset = (offset + 1) | 0;
        crc = (crc ^ 0x1) >>> 0;
      }
      const payload = new Uint8Array(8);
      const view = new DataView(payload.buffer);
      view.setUint32(0, offset >>> 0, true);
      view.setUint32(4, crc >>> 0, true);
      this.emitResponse(connection, R1DfuProto.Op.CALC_CRC, 1, payload);
    }
  }
}

export function createG2OtaTransport(
  device: FakeG2OtaDevice,
  side: 'LEFT' | 'RIGHT',
  options: { readonly mtu?: number; readonly mtuLimit?: number; readonly capabilities?: TransportCapabilities; readonly connectionFailure?: AppError } = {},
): FakeFirmwareTransport {
  const transport = new FakeFirmwareTransport();
  let connections = 0;
  transport.connectHandler = (scanned, generation) => {
    if (options.connectionFailure !== undefined) {
      return fail(options.connectionFailure.code, options.connectionFailure.message);
    }
    connections += 1;
    const connection = new FakeFirmwareConnection({
      role: side === 'LEFT' ? 'g2_l' : 'g2_r',
      generation,
      capabilities: options.capabilities ?? TEST_CAPABILITIES,
      mtu: options.mtu ?? 247,
    });
    if (options.mtuLimit !== undefined) connection.mtuLimit = options.mtuLimit;
    device.attach(connection);
    if (connections === 1) void scanned;
    return ok(connection);
  };
  return transport;
}

export function createR1DfuTransport(
  device: FakeR1DfuDevice,
  options: { readonly capabilities?: TransportCapabilities; readonly connectionFailure?: AppError | ((attempt: number) => AppError | null) } = {},
): FakeFirmwareTransport {
  const transport = new FakeFirmwareTransport();
  let attempts = 0;
  transport.connectHandler = (scanned, generation, profile) => {
    void scanned;
    attempts += 1;
    const failure = typeof options.connectionFailure === 'function'
      ? options.connectionFailure(attempts)
      : options.connectionFailure ?? null;
    if (failure !== null) return fail(failure.code, failure.message);
    if (profile === 'r1_dfu_buttonless' && !device.hasButtonless) {
      // A ring in its bootloader exposes FE59 without the buttonless characteristic.
      return fail('characteristic_not_found', `Required characteristic not found: ${R1DfuProto.DFU_BUTTONLESS}`);
    }
    const connection = new FakeFirmwareConnection({
      role: 'r1',
      generation,
      capabilities: options.capabilities ?? TEST_CAPABILITIES,
      mtu: 23,
    });
    device.attach(connection);
    return ok(connection);
  };
  return transport;
}

export function createBundleHeader(componentIndex: number, bundle: Bundle): Uint8Array {
  return bundle.components[componentIndex]!.header.slice();
}
