import {
  DevCfgCmd,
  DevCfgProto,
  G2FrameCodec,
  G2Reassembler,
  G2Sid,
  G2SettingProto,
  ProtoWriter,
  RingProtocol,
  type DevCfgEvent,
  type G2SettingEvent,
  type RingPacket,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';
import {
  type EnsureBondResult,
  type AppError,
  type FirmwareLinkProfile,
  type GattConnection,
  type GattNotification,
  type GattTransport,
  type Outcome,
  type ScannedDevice,
  type TransportCapabilities,
} from '@hyperlapse122/odd-realities-react-native/transport';

export const DEFAULT_DEVICES: readonly ScannedDevice[] = [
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

/** A bridge on dual G2 firmware with OTA reboot, so both lenses carry the mic and OTA services. */
export const EMULATOR_CAPABILITIES: TransportCapabilities = {
  backend: 'renode',
  executesFirmware: true,
  modeledRingBinding: true,
  bondControl: false,
  macAddress: true,
  g2LeftMic: true,
  g2Ota: true,
  r1Dfu: true,
};

export const RENODE_CAPABILITIES: TransportCapabilities = {
  backend: 'renode',
  executesFirmware: true,
  bondControl: false,
  macAddress: true,
  g2LeftMic: false,
  g2Ota: false,
  r1Dfu: true,
};

export const ANDROID_CAPABILITIES: TransportCapabilities = {
  backend: 'hardware',
  executesFirmware: false,
  bondControl: true,
  macAddress: true,
  g2LeftMic: true,
  g2Ota: true,
  r1Dfu: true,
};

export const IOS_CAPABILITIES: TransportCapabilities = {
  backend: 'hardware',
  executesFirmware: false,
  bondControl: false,
  macAddress: false,
  g2LeftMic: true,
  g2Ota: true,
  r1Dfu: true,
};

function okOutcome<T>(value: T): Outcome<T> {
  return { ok: true, value };
}

function failOutcome<T>(code: string, message: string): Outcome<T> {
  return { ok: false, error: { code, message, retryable: true } };
}

export async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

export interface FakeWriteRecord {
  readonly characteristic: string;
  readonly data: Uint8Array;
  readonly withResponse: boolean;
}

export class FakeConnection implements GattConnection {
  readonly role: GattConnection['role'];
  readonly generation: number;
  readonly capabilities: TransportCapabilities;
  readonly writes: FakeWriteRecord[] = [];
  readonly subscribed: string[] = [];
  readonly unsubscribedListeners: Array<(notification: GattNotification) => void> = [];
  mtu = 23;
  connected = true;
  disconnectCalls = 0;

  private readonly listeners = new Set<(notification: GattNotification) => void>();
  private readonly disconnectListeners = new Set<(error: AppError) => void>();
  private readonly reassembler = new G2Reassembler();
  private readonly notificationMtu: number;
  failNextWrite: AppError | null = null;
  failMtu: AppError | null = null;
  suppressResponses = false;
  rejectSettingNext = false;
  readonly settingReads: number[] = [];
  dropNextSettingRead = false;
  authResult = 0;
  pairAckStatus = 3;
  /** Outer G2 result code stamped on every responder frame. */
  g2ResultCode = 0;
  timeAckStatus = 3;
  brightness = 60;
  autoBrightness = false;
  silentMode = false;
  wearDetection = true;
  battery = 82;
  paired = false;
  r1TimeSync: { readonly unixSec: number; readonly timezoneHours: number } | null = null;
  g2TimeSync: { readonly unixSec: number; readonly timezone: number } | null = null;
  lastAuthMagic: number | null = null;
  /** Answers v2 ring requests other than pair and time sync with status 3; null leaves them unanswered. */
  ringReply: ((packet: RingPacket) => Uint8Array) | null = null;
  /** Answers each write this long after it lands, like firmware running below real time. */
  responseDelayMs = 0;
  private pendingAuthMagic: number | null = null;

  constructor(options: {
    readonly role: GattConnection['role'];
    readonly generation: number;
    readonly capabilities: TransportCapabilities;
  }) {
    this.role = options.role;
    this.generation = options.generation;
    this.capabilities = options.capabilities;
    this.notificationMtu = 247;
  }

  onNotification(listener: (notification: GattNotification) => void): () => void {
    if (!this.connected) return () => {};
    this.listeners.add(listener);
    this.unsubscribedListeners.push(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async write(
    characteristic: string,
    data: Uint8Array,
    withResponse = false,
  ): Promise<Outcome<void>> {
    if (!this.connected) return failOutcome('disconnected', 'Connection is closed');
    const failure = this.failNextWrite;
    if (failure !== null) {
      this.failNextWrite = null;
      return { ok: false, error: failure };
    }
    this.writes.push({ characteristic, data: data.slice(), withResponse });
    if (this.suppressResponses) return okOutcome(undefined);
    if (this.responseDelayMs === 0) {
      this.respondToWrite(characteristic, data);
    } else {
      const written = data.slice();
      setTimeout(() => {
        if (this.connected) this.respondToWrite(characteristic, written);
      }, this.responseDelayMs);
    }
    return okOutcome(undefined);
  }

  async read(): Promise<Outcome<Uint8Array>> {
    return failOutcome('read_unsupported', 'No characteristic reads');
  }

  async subscribe(characteristic: string): Promise<Outcome<void>> {
    if (!this.connected) return failOutcome('disconnected', 'Connection is closed');
    this.subscribed.push(characteristic);
    return okOutcome(undefined);
  }

  async requestMtu(bytes: number): Promise<Outcome<number>> {
    if (!this.connected) return failOutcome('disconnected', 'Connection is closed');
    const failure = this.failMtu;
    if (failure !== null) {
      this.failMtu = null;
      return { ok: false, error: failure };
    }
    this.mtu = bytes;
    return okOutcome(bytes);
  }

  onDisconnected(listener: (error: AppError) => void): () => void {
    this.disconnectListeners.add(listener);
    return () => { this.disconnectListeners.delete(listener); };
  }

  async dropLink(error: AppError): Promise<void> {
    if (!this.connected) return;
    const listeners = [...this.disconnectListeners];
    await this.disconnect();
    for (const listener of listeners) listener(error);
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls += 1;
    this.connected = false;
    this.listeners.clear();
    this.disconnectListeners.clear();
  }

  emit(characteristic: string, data: Uint8Array): void {
    const notification: GattNotification = { characteristic, data: data.slice() };
    this.emitNotification(notification);
  }

  /** Delivers a notification directly to a listener captured before unsubscribe. */
  emitToListener(listener: (notification: GattNotification) => void, data: Uint8Array): void {
    listener({ characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY, data: data.slice() });
  }

  emitNotification(notification: GattNotification): void {
    for (const listener of [...this.listeners]) {
      listener(notification);
    }
  }

  emitAsyncAuthNotification(): void {
    if (this.pendingAuthMagic === null) return;
    const magic = (this.pendingAuthMagic % 255) + 1;
    const payload = DevCfgProto.packageWith(
      DevCfgCmd.AUTH,
      magic,
      DevCfgCmd.FIELD_AUTH,
      DevCfgProto.authMgr(true, 4, 0),
    );
    this.emitG2Frame(G2Sid.UX_DEVICE_SETTINGS, payload, 200);
  }

  private respondToWrite(characteristic: string, data: Uint8Array): void {
    if (characteristic.toLowerCase() === GATT_UUIDS.G2_CONTROL_WRITE.toLowerCase()) {
      const packet = G2FrameCodec.decode(data);
      if (packet === null) return;
      const message = this.reassembler.feed(data);
      if (message === null) return;
      if (!message.crcOk) return;
      if (message.serviceId === G2Sid.UX_DEVICE_SETTINGS) {
        this.handleDevCfg(DevCfgProto.parse(message.payload), packet.syncId);
      } else if (message.serviceId === G2Sid.UI_SETTING) {
        this.handleSetting(G2SettingProto.parse(message.payload));
      }
      return;
    }
    if (characteristic.toLowerCase() === GATT_UUIDS.R1_MAIN_WRITE.toLowerCase()) {
      this.handleRingWrite(data);
    }
  }

  private emitG2Frame(serviceId: number, payload: Uint8Array, syncId: number): void {
    const frames = G2FrameCodec.encode(
      serviceId,
      payload,
      syncId,
      true,
      2,
      1,
      this.notificationMtu,
      true,
      this.g2ResultCode,
    );
    for (const frame of frames) {
      this.emit(GATT_UUIDS.G2_CONTROL_NOTIFY, frame);
    }
  }

  private emitDevCfg(
    serviceId: number,
    commandId: number,
    magic: number,
    field: number,
    body: Uint8Array,
    syncId: number,
  ): void {
    const payload = DevCfgProto.packageWith(commandId, magic, field, body);
    this.emitG2Frame(serviceId, payload, syncId);
  }

  private handleDevCfg(event: DevCfgEvent, syncId: number): void {
    if (event.authMgr !== null) {
      this.pendingAuthMagic = event.magic;
      this.lastAuthMagic = event.magic;
      this.emitDevCfg(
        G2Sid.UX_DEVICE_SETTINGS,
        DevCfgCmd.AUTH,
        event.magic,
        3,
        DevCfgProto.authMgr(true, 4, this.authResult),
        syncId,
      );
      return;
    }
    if (event.roleChange !== null) {
      this.emitDevCfg(
        G2Sid.UX_DEVICE_SETTINGS,
        DevCfgCmd.PIPE_ROLE_CHANGE,
        event.magic,
        4,
        DevCfgProto.pipeRoleChange(event.roleChange.asCmdRole, 0),
        syncId,
      );
      return;
    }
    if (event.timeSync !== null) {
      this.g2TimeSync = {
        unixSec: Number(event.timeSync.timestamp),
        timezone: Number(event.timeSync.timezone),
      };
      const writer = new ProtoWriter();
      writer.int64Always(1, event.timeSync.timestamp);
      writer.int64Always(2, event.timeSync.timezone);
      writer.intAlways(3, 0);
      this.emitDevCfg(
        G2Sid.UX_DEVICE_SETTINGS,
        DevCfgCmd.TIME_SYNC,
        event.magic,
        128,
        writer.toByteArray(),
        syncId,
      );
    }
  }

  firmwareVersions: readonly [string | null, string | null] = ['2.5.0.14', '2.5.0.14'];

  private buildSettingReport(magic: number): Uint8Array {
    const report = new ProtoWriter();
    report.intAlways(1, 1);
    report.intAlways(2, this.brightness);
    const [left, right] = this.firmwareVersions;
    if (left !== null) report.string(5, left);
    if (right !== null) report.string(6, right);
    report.intAlways(10, this.wearDetection ? 1 : 0);
    report.intAlways(12, this.battery);
    report.intAlways(13, 0);
    report.intAlways(14, this.silentMode ? 1 : 0);
    report.intAlways(18, this.autoBrightness ? 1 : 0);
    const pkg = new ProtoWriter();
    pkg.intAlways(1, 2);
    pkg.intAlways(2, magic);
    pkg.message(4, report.toByteArray());
    return pkg.toByteArray();
  }

  private handleSetting(event: G2SettingEvent): void {
    if (event.commandId === 1 && event.info !== null) {
      const info = event.info;
      let receiveFlag = 0;
      if (this.rejectSettingNext) {
        this.rejectSettingNext = false;
        receiveFlag = 1;
      }
      if (info.brightnessLevel !== null) {
        if (info.brightnessLevel < 2 || info.brightnessLevel > 100) receiveFlag = 1;
        else this.brightness = info.brightnessLevel;
      }
      if (info.autoAdjust !== null) this.autoBrightness = info.autoAdjust !== 0;
      if (info.silentMode !== null) this.silentMode = info.silentMode !== 0;
      if (info.wearDetection !== null) this.wearDetection = info.wearDetection !== 0;
      const body = new ProtoWriter();
      body.intAlways(1, event.magic);
      body.intAlways(2, receiveFlag);
      const ack = new ProtoWriter();
      ack.intAlways(1, 4);
      ack.intAlways(2, (event.magic + 1) & 0xff);
      ack.message(6, body.toByteArray());
      this.emitG2Frame(G2Sid.UI_SETTING, ack.toByteArray(), 9);
      return;
    }
    if (event.commandId === 2) {
      this.settingReads.push(event.magic);
      if (this.dropNextSettingRead) {
        this.dropNextSettingRead = false;
        return;
      }
      this.emitG2Frame(G2Sid.UI_SETTING, this.buildSettingReport(event.magic), 9);
    }
  }

  private handleRingWrite(data: Uint8Array): void {
    const packet = RingProtocol.decode(data);
    if (packet === null || !packet.v2) return;
    if (packet.cmdOrdinal === 0 && packet.subOrdinal === 7) {
      this.paired = true;
      const ack = RingProtocol.encodeV2Raw(
        packet.seq,
        1,
        0,
        8,
        Uint8Array.of(0),
        this.pairAckStatus,
        0x64,
        0x64,
        'firmware',
      );
      this.emit(GATT_UUIDS.R1_MAIN_NOTIFY, ack);
      return;
    }
    if (packet.cmdOrdinal === 0 && packet.subOrdinal === 4) {
      const payload = packet.payload;
      if (payload.length >= 6) {
        const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        const timezoneHours = view.getInt16(0, true);
        const unixSec = view.getUint32(2, true);
        this.r1TimeSync = { unixSec, timezoneHours };
      }
      const ack = RingProtocol.encodeV2Raw(
        packet.seq,
        1,
        0,
        5,
        new Uint8Array(0),
        this.timeAckStatus,
        0x64,
        0x64,
        'firmware',
      );
      this.emit(GATT_UUIDS.R1_MAIN_NOTIFY, ack);
      return;
    }
    if (this.ringReply === null) return;
    const reply = RingProtocol.encodeV2Raw(
      packet.seq,
      packet.module,
      packet.cmd,
      packet.sub,
      this.ringReply(packet),
      0x03,
      0x64,
      0x64,
      'firmware',
    );
    this.emit(GATT_UUIDS.R1_MAIN_NOTIFY, reply);
  }
}

export interface FakeTransportOptions {
  readonly devices?: readonly ScannedDevice[];
  readonly capabilities?: TransportCapabilities;
  readonly bondResult?: Outcome<EnsureBondResult>;
  readonly bondDelayMs?: number;
}

export class FakeTransport implements GattTransport {
  readonly capabilities: TransportCapabilities;
  readonly devices: readonly ScannedDevice[];
  readonly connections: FakeConnection[] = [];
  readonly bondCalls: ScannedDevice[] = [];
  readonly scanSignals: AbortSignal[] = [];
  disposed = false;
  bondResult: Outcome<EnsureBondResult>;
  scanEndsImmediately = false;
  connectionMutator: ((connection: FakeConnection) => void) | null = null;

  private readonly generations: Record<GattConnection['role'], number> = {
    g2_r: 0,
    g2_l: 0,
    r1: 0,
  };

  constructor(options: FakeTransportOptions = {}) {
    this.devices = options.devices ?? DEFAULT_DEVICES;
    this.capabilities = options.capabilities ?? EMULATOR_CAPABILITIES;
    this.bondResult = options.bondResult ?? okOutcome({
      supported: true,
      available: true,
      state: 'bonded',
      reason: null,
      completed: true,
    });
  }

  /** What checkAccess reports; null means Bluetooth is ready. */
  accessOutcome: Outcome<void> | null = null;

  async checkAccess(): Promise<Outcome<void>> {
    return this.accessOutcome ?? { ok: true, value: undefined };
  }

  async *scan(signal: AbortSignal): AsyncGenerator<ScannedDevice> {
    this.scanSignals.push(signal);
    for (const device of this.devices) {
      if (signal.aborted) return;
      yield device;
    }
    if (this.scanEndsImmediately) return;
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
  }

  async connect(device: ScannedDevice, signal: AbortSignal): Promise<Outcome<GattConnection>> {
    if (signal.aborted) return failOutcome('aborted', 'Connection aborted');
    if (device.role === 'unknown') return failOutcome('unsupported_device', 'Unknown role');
    if (this.disposed) return failOutcome('transport_disposed', 'Transport disposed');
    this.generations[device.role] += 1;
    const connection = new FakeConnection({
      role: device.role,
      generation: this.generations[device.role],
      capabilities: this.capabilities,
    });
    this.connections.push(connection);
    this.connectionMutator?.(connection);
    return okOutcome(connection);
  }

  connectFirmware(
    device: ScannedDevice,
    _profile: FirmwareLinkProfile,
    signal: AbortSignal,
  ): Promise<Outcome<GattConnection>> {
    return this.connect(device, signal);
  }

  async ensureBond(device: ScannedDevice): Promise<Outcome<EnsureBondResult>> {
    this.bondCalls.push(device);
    return this.bondResult;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const connection of this.connections) {
      await connection.disconnect();
    }
  }

  lastConnection(): FakeConnection {
    const connection = this.connections[this.connections.length - 1];
    if (connection === undefined) throw new Error('no fake connection yet');
    return connection;
  }
}
