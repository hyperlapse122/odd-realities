import { NativeEmulator, type NativeEmulator as NativeEmulatorInstance } from './native.ts';
import {
  parseEvents,
  parseG2SendResult,
  parseRecord,
  parseScenarioList,
  parseSchemaMessage,
  parseSnapshot,
  parseStatus,
  parseStringList,
  parseWireResult,
} from './guards.ts';
import {
  G2_SERVICES,
  R1_COMMANDS,
  type DeviceEvent,
  type EmulatorOptions,
  type EmulatorSnapshot,
  type EmulatorStatus,
  type G2SendResult,
  type G2Snapshot,
  type MessageOptions,
  type R1SendOptions,
  type R1Snapshot,
  type ScenarioSummary,
  type SendOptions,
  type SchemaMessage,
  type WireResult,
} from './types.ts';

export { G2_SERVICES, R1_COMMANDS };
export type {
  DeviceEvent,
  EmulatorOptions,
  EmulatorSnapshot,
  EmulatorStatus,
  G2SendResult,
  G2Snapshot,
  MessageOptions,
  OutgoingFrame,
  R1SendOptions,
  R1Snapshot,
  ScenarioSummary,
  SchemaField,
  SchemaMessage,
  SendOptions,
  WireResult,
} from './types.ts';

/** Ergonomic Even G2 facade over one emulator session. */
export class EvenG2 {
  constructor(private readonly emulator: Emulator) {}

  send(sid: string | number, payload = '', options: SendOptions = {}): G2SendResult {
    return this.emulator.g2Send(sid, payload, options);
  }

  message(message: string, fields: Record<string, unknown> = {}, options: MessageOptions = {}): G2SendResult {
    return this.emulator.g2Message(message, fields, options);
  }

  service(sid: string | number, fields: Record<string, unknown> = {}, options: SendOptions = {}): G2SendResult {
    return this.emulator.g2Service(sid, fields, options);
  }

  inject(kind: string, payload: Record<string, unknown> = {}): WireResult {
    return this.emulator.inject('g2', kind, payload);
  }

  snapshot(): G2Snapshot {
    return this.emulator.snapshot().g2 ?? {};
  }

  events(since = 0, limit = 500): DeviceEvent[] {
    return this.emulator.events(since, 'g2', limit);
  }

  advance(ms: number): void {
    this.emulator.advance(ms);
  }

  screenshotPng(scale = 1): Buffer {
    return this.emulator.screenshotPng('g2', scale);
  }

  screenshot4bpp(): Buffer {
    return this.emulator.screenshot4bpp('g2');
  }

  auth(magic = 1, options: SendOptions = {}): G2SendResult {
    return this.message('DevCfgDataPackage', {
      commandId: 4,
      magicRandom: magic,
      authMgr: { secAuth: true, phoneType: 4 },
    }, { sid: '0x80', ...options });
  }

  setRole(role = 1, magic = 2, options: SendOptions = {}): G2SendResult {
    return this.message('DevCfgDataPackage', {
      commandId: 5,
      magicRandom: magic,
      roleChange: { asCmdRole: role },
    }, { sid: '0x80', ...options });
  }

  timeSync(timestamp: number, timezone = 0, magic = 3, options: SendOptions = {}): G2SendResult {
    return this.message('DevCfgDataPackage', {
      commandId: 128,
      magicRandom: magic,
      timeSync: { timestamp, timezone },
    }, { sid: '0x80', ...options });
  }

  heartbeat(magic = 4, options: SendOptions = {}): G2SendResult {
    return this.message('DevCfgDataPackage', { commandId: 14, magicRandom: magic }, { sid: '0x80', ...options });
  }

  createTextPage(text: string, options: {
    magic?: number;
    widgetId?: number;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    containerId?: number;
    containerName?: string;
    flags?: number;
  } = {}): G2SendResult {
    const {
      magic = 5,
      widgetId = 10000,
      x = 12,
      y = 12,
      width = 280,
      height = 80,
      containerId = 1,
      containerName = 'main',
      flags = 0x20,
    } = options;
    return this.message('evenhub_main_msg_ctx', {
      Cmd: 0,
      MagicRandom: magic,
      CreateMessage: {
        ContainerTotalNum: 1,
        TextObject: [{
          ContainerID: containerId,
          ContainerName: containerName,
          IsEventCapture: 1,
          Content: text,
          XPosition: x,
          YPosition: y,
          Width: width,
          Height: height,
        }],
        widgetId,
      },
    }, { sid: '0xE0', flags });
  }

  gesture(action: string): WireResult {
    return this.inject('gesture', { action });
  }

  click(): WireResult {
    return this.gesture('click');
  }

  headUp(): WireResult {
    return this.inject('head_up', {});
  }

  headDown(): WireResult {
    return this.inject('head_down', {});
  }
}

/** Ergonomic Even R1 facade over one emulator session. */
export class EvenR1 {
  constructor(private readonly emulator: Emulator) {}

  send(
    module: string | number,
    cmd: string | number,
    sub: string | number,
    payload = '',
    options: R1SendOptions = {},
  ): WireResult {
    return this.emulator.r1Send(module, cmd, sub, payload, options);
  }

  inject(kind: string, payload: Record<string, unknown> = {}): WireResult {
    return this.emulator.inject('r1', kind, payload);
  }

  snapshot(): R1Snapshot {
    return this.emulator.snapshot().r1 ?? {};
  }

  events(since = 0, limit = 500): DeviceEvent[] {
    return this.emulator.events(since, 'r1', limit);
  }

  advance(ms: number): void {
    this.emulator.advance(ms);
  }

  pairAuth(): WireResult {
    return this.send('system', 0, 'pairAuth', '01', { status: 2 });
  }

  deviceStatus(serial = 0x1234): WireResult {
    return this.send('system', 0, 'deviceStatus', '', { status: 0, serial });
  }

  healthSettingsStatus(): WireResult {
    return this.send('system', 0, 'healthSettingsStatus', '', { status: 0 });
  }

  systemSettingsStatus(): WireResult {
    return this.send('system', 0, 'systemSettingsStatus', '', { status: 0 });
  }

  timeSync(timestamp: number, timezone = 0): WireResult {
    const payload = new Uint8Array(12);
    const view = new DataView(payload.buffer);
    view.setInt16(0, timezone, true);
    view.setUint32(2, timestamp >>> 0, true);
    const hex = Array.from(payload, (b) => b.toString(16).padStart(2, '0')).join('');
    return this.send('system', 0, 'systemTime', hex, { status: 2 });
  }

  linkToGlasses(payloadHex: string): WireResult {
    return this.send('system', 0, 'linkToGlasses', payloadHex, { status: 2 });
  }

  getAlgoKeyStatus(): WireResult {
    return this.send('system', 0, 'getAlgoKeyStatus', '', { status: 0 });
  }

  setAlgoKey(key: string): WireResult {
    const bytes = new TextEncoder().encode(key);
    const payload = [bytes.length, ...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    return this.send('system', 0, 'setAlgoKey', payload, { status: 2 });
  }

  deleteRingInfo(): WireResult {
    return this.send('system', 0, 'deleteRingInfo', '02', { status: 2 });
  }

  wear(worn = true): WireResult {
    return this.inject('wear', { worn });
  }

  setHeartRate(value: number): WireResult {
    return this.inject('set_hr', { value });
  }

  setSpO2(value: number): WireResult {
    return this.inject('set_spo2', { value });
  }

  setHrv(value: number): WireResult {
    return this.inject('set_hrv', { value });
  }

  setTemperature(value: number): WireResult {
    return this.inject('set_temp', { value });
  }

  setSteps(value: number): WireResult {
    return this.inject('set_steps', { value });
  }

  sleepStart(): WireResult {
    return this.inject('sleep_start', {});
  }

  sleepEnd(): WireResult {
    return this.inject('sleep_end', {});
  }
}

/** One live emulator session shared by G2, R1, protocol, scenario and screenshot APIs. */
export class Emulator {
  private readonly native: NativeEmulatorInstance;
  readonly g2: EvenG2;
  readonly r1: EvenR1;

  constructor(options: EmulatorOptions) {
    this.native = new NativeEmulator(options);
    this.g2 = new EvenG2(this);
    this.r1 = new EvenR1(this);
  }

  static open(options: EmulatorOptions): Emulator {
    return new Emulator(options);
  }

  status(): EmulatorStatus {
    return parseStatus(this.native.status());
  }

  snapshot(): EmulatorSnapshot {
    return parseSnapshot(this.native.snapshot());
  }

  capabilities(): Record<string, unknown> {
    return parseRecord(this.native.capabilities());
  }

  features(): Record<string, unknown> {
    return parseRecord(this.native.features());
  }

  advance(ms: number): Record<string, unknown> {
    return parseRecord(this.native.advance(ms));
  }

  reset(device?: string): Record<string, unknown> {
    return parseRecord(this.native.reset(device));
  }

  events(since = 0, device?: string, limit = 500): DeviceEvent[] {
    return parseEvents(this.native.events(since, device, limit));
  }

  lastEventSeq(): number {
    return this.native.lastEventSeq();
  }

  inject(device: string, kind: string, payload: Record<string, unknown> = {}): WireResult {
    return parseWireResult(this.native.inject(device, kind, payload));
  }

  sendWire(device: string, channel: string, data: string): WireResult {
    return parseWireResult(this.native.sendWire(device, channel, data));
  }

  g2Send(sid: string | number, payload = '', options: SendOptions = {}): G2SendResult {
    return parseG2SendResult(this.native.g2Send(
      sid,
      payload,
      options.flags,
      options.syncId,
      options.mtu,
      options.channel,
    ));
  }

  g2Message(message: string, fields: Record<string, unknown> = {}, options: MessageOptions = {}): G2SendResult {
    return parseG2SendResult(this.native.g2Message(
      message,
      fields,
      options.sid,
      options.flags,
      options.syncId,
      options.mtu,
      options.channel,
    ));
  }

  g2Service(sid: string | number, fields: Record<string, unknown> = {}, options: SendOptions = {}): G2SendResult {
    return parseG2SendResult(this.native.g2Service(
      sid,
      fields,
      options.flags,
      options.syncId,
      options.mtu,
      options.channel,
    ));
  }

  r1Send(
    module: string | number,
    cmd: string | number,
    sub: string | number,
    payload = '',
    options: R1SendOptions = {},
  ): WireResult {
    return parseWireResult(this.native.r1Send(
      module,
      cmd,
      sub,
      payload,
      options.status,
      options.serial,
      options.variant,
      options.channel,
    ));
  }

  command(method: string, params: Record<string, unknown> = {}): unknown {
    return this.native.command(method, params);
  }

  scenarioRun(scenario: Record<string, unknown>): Record<string, unknown> {
    return parseRecord(this.native.scenarioRun(scenario));
  }

  scenarioRunFile(file: string): Record<string, unknown> {
    return parseRecord(this.native.scenarioRunFile(file));
  }

  scenarios(): ScenarioSummary[] {
    return parseScenarioList(this.native.scenarios());
  }

  schemaMessages(): string[] {
    return parseStringList(this.native.schemaMessages());
  }

  schemaMessage(message: string): SchemaMessage {
    return parseSchemaMessage(this.native.schemaMessage(message));
  }

  screenshotPng(device = 'g2', scale = 1): Buffer {
    return this.native.screenshotPng(device, scale);
  }

  screenshot4bpp(device = 'g2'): Buffer {
    return this.native.screenshot4bpp(device);
  }

  files(): string[] {
    return parseStringList(this.native.files());
  }

  fileGet(path: string): Record<string, unknown> {
    return parseRecord(this.native.fileGet(path));
  }

  filePut(path: string, data: string): Record<string, unknown> {
    return parseRecord(this.native.filePut(path, data));
  }

  fileDelete(path: string): Record<string, unknown> {
    return parseRecord(this.native.fileDelete(path));
  }

  close(): void {
    this.native.close();
  }

  dispose(): void {
    this.close();
  }
}

/** The addon session behind `emulator`, for the in-process raw-GATT bridge. */
export function nativeEmulatorOf(emulator: Emulator): NativeEmulatorInstance {
  return emulator['native'];
}

export function openEmulator(options: EmulatorOptions = {}): Emulator {
  return Emulator.open(options);
}
