import {
  DevCfgProto,
  EvenHubCmd,
  EvenHubProto,
  G2FrameCodec,
  G2Package,
  G2Reassembler,
  G2SettingProto,
  G2Sid,
  NotificationProto,
  ProtoWriter,
  type G2Message,
  type NotificationPacket,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import type {
  FeatureCoreOptions,
  NotificationCapabilityPort,
  ToolsSessionControl,
} from '../../../src/features/tools/core';
import {
  createToolsSettingsFeature,
  type ToolsSettingsFeature,
} from '../../../src/features/tools/feature';
import type { ToolsSettingsStorage } from '../../../src/features/tools/storage';
import {
  effectiveSettings,
  type G2ExtendedSettings,
  type NotificationAccessState,
  type ToolsSettingsState,
} from '../../../src/features/tools/types';
import type { CapturedNotificationInput } from '../../../src/features/tools/notifications';
import {
  createFixedClock,
  type SessionClock,
  G2Link,
  RoleOperationQueue,
  R1Link,
  type ActiveLink,
  type LogDraft,
  type SessionHost,
  failOutcome,
  okOutcome,
  createInitialSnapshot,
  type ActiveRole,
  type CompanionSnapshot,
  type LogEntry,
} from '@hyperlapse122/odd-realities-react-native/session';
import type {
  AppError,
  GattConnection,
  GattNotification,
  Outcome,
  ScannedDevice,
  TransportCapabilities,
} from '@hyperlapse122/odd-realities-react-native/transport';
import {
  ANDROID_CAPABILITIES,
  DEFAULT_DEVICES,
  flushMicrotasks,
} from '../../session/fake-transport';

export const FIXED_EPOCH_MS = Date.UTC(2026, 11, 18, 3, 4, 5);
export const FIXED_OFFSET_MINUTES = 540;

export class MemoryStorage implements ToolsSettingsStorage {
  value: string | null;
  readError: Error | null = null;
  writeError: Error | null = null;
  reads = 0;
  writes = 0;
  clears = 0;

  constructor(value: string | null = null) {
    this.value = value;
  }

  async read(): Promise<string | null> {
    this.reads += 1;
    if (this.readError !== null) throw this.readError;
    return this.value;
  }

  async write(serialized: string): Promise<void> {
    this.writes += 1;
    if (this.writeError !== null) throw this.writeError;
    this.value = serialized;
  }

  async clear(): Promise<void> {
    this.clears += 1;
    this.value = null;
  }
}

export class FakeNotificationCapability implements NotificationCapabilityPort {
  status: NotificationAccessState = {
    supported: true,
    available: true,
    accessGranted: true,
    permissionGranted: true,
    reason: null,
  };
  filter: number | null = 1;
  events: CapturedNotificationInput[] = [];
  captureEnabled = false;
  openResult: { ok: boolean; reason: string | null } = { ok: true, reason: null };
  requestStatus: NotificationAccessState = {
    supported: true,
    available: true,
    accessGranted: true,
    permissionGranted: true,
    reason: null,
  };
  throwStatus = false;
  throwDrain = false;
  private readonly listeners = new Set<(event: CapturedNotificationInput) => void>();
  private seq = 0;

  async getStatus(): Promise<NotificationAccessState> {
    if (this.throwStatus) throw new Error('native boom');
    return this.status;
  }

  async openAccessSettings(): Promise<{ ok: boolean; reason: string | null }> {
    return this.openResult;
  }

  async requestPermission(): Promise<NotificationAccessState> {
    this.status = this.requestStatus;
    return this.requestStatus;
  }

  async getInterruptionFilter(): Promise<number | null> {
    return this.filter;
  }

  /** When set, drainEvents waits for it, so live events can land mid-drain. */
  drainGate: Promise<void> | null = null;

  async drainEvents(): Promise<readonly CapturedNotificationInput[]> {
    if (this.drainGate !== null) await this.drainGate;
    if (this.throwDrain) throw new Error('drain boom');
    return this.events.splice(0);
  }

  async ackEvents(throughSequence: number): Promise<void> {
    this.events = this.events.filter((event) => event.sequence > throughSequence);
  }

  subscribe(listener: (event: CapturedNotificationInput) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async setCaptureEnabled(enabled: boolean): Promise<void> {
    this.captureEnabled = enabled;
  }

  emit(event: Omit<CapturedNotificationInput, 'sequence'>): void {
    this.seq += 1;
    this.emitCaptured({ ...event, sequence: this.seq });
  }

  /** Like the native module, queues a capture for `drainEvents` and also delivers it live. */
  emitCaptured(event: CapturedNotificationInput): void {
    this.events.push(event);
    for (const listener of [...this.listeners]) listener(event);
  }
}

export class TestConnection implements GattConnection {
  readonly role: GattConnection['role'];
  readonly generation: number;
  readonly capabilities: TransportCapabilities;
  mtu = 247;
  connected = true;
  writes: Array<{ characteristic: string; data: Uint8Array; withResponse: boolean }> = [];
  nextWriteFailure: AppError | null = null;
  onG2Message: ((message: G2Message, connection: TestConnection) => void) | null = null;
  onR1Write: ((data: Uint8Array, connection: TestConnection) => void) | null = null;
  private readonly listeners = new Set<(notification: GattNotification) => void>();
  private readonly reassembler = new G2Reassembler();

  constructor(
    role: GattConnection['role'],
    generation: number,
    capabilities: TransportCapabilities,
  ) {
    this.role = role;
    this.generation = generation;
    this.capabilities = capabilities;
  }

  onNotification(listener: (notification: GattNotification) => void): () => void {
    if (!this.connected) return () => {};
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
    if (!this.connected) return failOutcome('disconnected', 'Connection is closed', true);
    if (this.nextWriteFailure !== null) {
      const error = this.nextWriteFailure;
      this.nextWriteFailure = null;
      return { ok: false, error };
    }
    this.writes.push({ characteristic, data: data.slice(), withResponse });
    const lower = characteristic.toLowerCase();
    if (lower === GATT_UUIDS.G2_CONTROL_WRITE.toLowerCase()) {
      const frame = G2FrameCodec.decode(data);
      // The firmware's file router ignores a frame with the sync flag.
      const file = frame?.serviceId === G2Sid.UX_EVEN_FILE_CMD || frame?.serviceId === G2Sid.UX_EVEN_FILE_RAW;
      if (frame !== null && !(file && frame.syncBoth)) {
        const message = this.reassembler.feed(data);
        if (message !== null) this.onG2Message?.(message, this);
      }
    } else if (lower === GATT_UUIDS.R1_MAIN_WRITE.toLowerCase()) {
      this.onR1Write?.(data, this);
    }
    return okOutcome(undefined);
  }

  async read(): Promise<Outcome<Uint8Array>> {
    return failOutcome('read_unsupported', 'No reads', false);
  }

  async subscribe(): Promise<Outcome<void>> {
    return okOutcome(undefined);
  }

  async requestMtu(bytes: number): Promise<Outcome<number>> {
    this.mtu = bytes;
    return okOutcome(bytes);
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    this.listeners.clear();
  }

  emitRaw(characteristic: string, data: Uint8Array): void {
    const notification: GattNotification = { characteristic, data: data.slice() };
    for (const listener of [...this.listeners]) listener(notification);
  }

  /** Outer G2 result code stamped on every responder frame. */
  g2ResultCode = 0;

  emitG2(serviceId: number, payload: Uint8Array, syncId = 77): void {
    const frames = G2FrameCodec.encode(serviceId, payload, syncId, true, 2, 1, 247, true, this.g2ResultCode);
    for (const frame of frames) {
      this.emitRaw(GATT_UUIDS.G2_CONTROL_NOTIFY, frame);
    }
  }
}

export interface FirmwareConfig {
  rejectSettingNext?: boolean;
  settingReceiveFlag?: number;
  settingEcho?: boolean;
  settingReportBytes?: Uint8Array;
  notificationCheckStatus?: number;
  evenHubFailNext?: boolean;
  evenHubFailField?: number | null;
  suppressEvenHubAcks?: boolean;
  fileFailStartTimes?: number;
  fileDataSilent?: boolean;
  fileFailCheckTimes?: number;
  fileDataFailNext?: boolean;
  suppressFileResponses?: boolean;
  settingReport?: {
    brightness?: number;
    autoBrightness?: boolean;
    battery?: number;
    silentMode?: boolean;
    wearDetection?: boolean;
  };
}

function buildSettingAck(magic: number, receiveFlag: number): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, magic);
  body.intAlways(2, receiveFlag);
  const ack = new ProtoWriter();
  ack.intAlways(1, 4);
  ack.intAlways(2, (magic + 1) & 0xff);
  ack.message(6, body.toByteArray());
  return ack.toByteArray();
}

function buildSettingReport(magic: number, config: FirmwareConfig): Uint8Array {
  const report = new ProtoWriter();
  report.intAlways(1, 1);
  report.intAlways(2, config.settingReport?.brightness ?? 70);
  report.intAlways(18, config.settingReport?.autoBrightness === true ? 1 : 0);
  report.string(5, '2.5.0.14');
  report.string(6, '2.5.0.15');
  report.intAlways(10, config.settingReport?.wearDetection === false ? 0 : 1);
  report.intAlways(12, config.settingReport?.battery ?? 77);
  report.intAlways(14, config.settingReport?.silentMode === true ? 1 : 0);
  const pkg = new ProtoWriter();
  pkg.intAlways(1, 2);
  pkg.intAlways(2, magic);
  pkg.message(4, config.settingReportBytes ?? report.toByteArray());
  return pkg.toByteArray();
}

function buildWhitelistCheckResponse(magic: number, crc: number, status: number): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, crc);
  body.intAlways(2, status);
  body.intAlways(3, 0);
  return G2Package.build(NotificationProto.Cmd.WHITELIST_CHK, magic, 7, body.toByteArray());
}

function evenHubAck(command: number, magic: number, field: number, success: boolean): Uint8Array {
  const body = new ProtoWriter();
  if (field === 6) {
    body.intAlways(8, success ? 4 : 5);
  } else if (field === 15) {
    body.intAlways(2, success ? 12 : 1);
  } else {
    const code = EvenHubProto.successCodeForField(field);
    body.intAlways(1, success ? code : code + 1);
  }
  const root = new ProtoWriter();
  root.intAlways(1, command);
  root.intAlways(2, magic);
  root.message(field, body.toByteArray());
  return root.toByteArray();
}

export class FirmwareResponder {
  fileStartFailures = 0;
  fileCheckFailures = 0;
  fileDataFailNext = false;
  suppressFileResponses = false;
  evenHubFailNext = false;
  suppressEvenHubAcks = false;
  evenHubFailField: number | null = null;
  seenSettingInfos: Uint8Array[] = [];
  seenNotificationPackets: NotificationPacket[] = [];
  seenNotificationPayloads: Uint8Array[] = [];
  seenFileCommands: Uint8Array[] = [];
  seenFileRawChunks: Uint8Array[] = [];
  seenModuleConfigs: Array<{ serviceId: number; payload: Uint8Array }> = [];
  seenDevCfg: Array<{ commandId: number; magic: number; payload: Uint8Array }> = [];

  constructor(
    private readonly connection: TestConnection,
    public config: FirmwareConfig = {},
  ) {
    this.fileStartFailures = config.fileFailStartTimes ?? 0;
    this.fileCheckFailures = config.fileFailCheckTimes ?? 0;
    this.fileDataFailNext = config.fileDataFailNext === true;
    this.suppressFileResponses = config.suppressFileResponses === true;
    this.evenHubFailNext = config.evenHubFailNext === true;
    this.suppressEvenHubAcks = config.suppressEvenHubAcks === true;
    this.evenHubFailField = config.evenHubFailField ?? null;
  }

  handleMessage(message: G2Message): void {
    if (message.serviceId === G2Sid.UI_SETTING) {
      this.handleSetting(message.payload);
      return;
    }
    if (message.serviceId === G2Sid.UX_DEVICE_SETTINGS) {
      const event = DevCfgProto.parse(message.payload);
      this.seenDevCfg.push({
        commandId: event.commandId,
        magic: event.magic,
        payload: message.payload,
      });
      return;
    }
    if (message.serviceId === G2Sid.SERVICE_MODULE_CONFIGURE) {
      this.seenModuleConfigs.push({
        serviceId: message.serviceId,
        payload: message.payload,
      });
      return;
    }
    if (message.serviceId === G2Sid.UI_NOTIFICATION) {
      this.handleNotification(message.payload);
      return;
    }
    if (message.serviceId === G2Sid.UX_EVEN_FILE_CMD) {
      this.handleFileCommand(message.payload);
      return;
    }
    if (message.serviceId === G2Sid.UX_EVEN_FILE_RAW) {
      this.seenFileRawChunks.push(message.payload.slice());
      const rsp = this.fileDataFailNext ? 2 : 0;
      this.fileDataFailNext = false;
      if (!this.suppressFileResponses && this.config.fileDataSilent !== true) {
        this.connection.emitG2(G2Sid.UX_EVEN_FILE_RAW, Uint8Array.of(1, rsp));
      }
      return;
    }
    if (message.serviceId === G2Sid.UI_EVENHUB) {
      this.handleEvenHub(message.payload);
    }
  }

  private handleSetting(payload: Uint8Array): void {
    const event = G2SettingProto.parse(payload);
    if (event.commandId === 1 && event.info !== null) {
      this.seenSettingInfos.push(payload);
      let flag = this.config.settingReceiveFlag ?? 0;
      if (this.config.rejectSettingNext === true) {
        this.config.rejectSettingNext = false;
        flag = 1;
      }
      this.connection.emitG2(G2Sid.UI_SETTING,
        this.config.settingEcho ? payload : buildSettingAck(event.magic, flag));
      return;
    }
    if (event.commandId === 2) {
      this.connection.emitG2(G2Sid.UI_SETTING, buildSettingReport(event.magic, this.config));
    }
  }

  private handleNotification(payload: Uint8Array): void {
    const packet = NotificationProto.parsePacket(payload);
    this.seenNotificationPackets.push(packet);
    this.seenNotificationPayloads.push(payload.slice());
    if (packet.cmd === NotificationProto.Cmd.CTRL) {
      this.connection.emitG2(
        G2Sid.UI_NOTIFICATION,
        NotificationProto.commResponse(packet.magic, packet.cmd, 0),
      );
      return;
    }
    if (packet.cmd === NotificationProto.Cmd.WHITELIST_CTRL) {
      const body = new ProtoWriter();
      body.intAlways(1, packet.whitelistCtrlDisable ?? 0);
      body.intAlways(2, 0);
      this.connection.emitG2(
        G2Sid.UI_NOTIFICATION,
        G2Package.build(NotificationProto.Cmd.WHITELIST_CTRL, packet.magic, 6, body.toByteArray()),
      );
      return;
    }
    if (packet.cmd === NotificationProto.Cmd.WHITELIST_CHK) {
      const crc = packet.whitelistCheck?.crc ?? 0;
      this.connection.emitG2(
        G2Sid.UI_NOTIFICATION,
        buildWhitelistCheckResponse(
          packet.magic,
          crc,
          this.config.notificationCheckStatus ?? NotificationProto.WhitelistCheck.SUCCESS,
        ),
      );
    }
  }

  private handleFileCommand(payload: Uint8Array): void {
    this.seenFileCommands.push(payload.slice());
    if (this.suppressFileResponses) return;
    const cid = payload[0] ?? -1;
    // The firmware answers the DATA header with nothing.
    if (cid === 1) return;
    let rsp = 0;
    if (cid === 0 && this.fileStartFailures > 0) {
      this.fileStartFailures -= 1;
      rsp = 1;
    } else if (cid === 2 && this.fileCheckFailures > 0) {
      this.fileCheckFailures -= 1;
      rsp = 6;
    }
    this.connection.emitG2(G2Sid.UX_EVEN_FILE_CMD, Uint8Array.of(cid, rsp));
  }

  private handleEvenHub(payload: Uint8Array): void {
    const event = EvenHubProto.parse(payload);
    if (this.suppressEvenHubAcks) return;
    const command = event.cmd;
    let responseField: number;
    let responseCmd: number;
    if (command === EvenHubCmd.CREATE_PAGE) {
      responseField = 4;
      responseCmd = EvenHubCmd.CREATE_PAGE_ACK;
    } else if (command === EvenHubCmd.IMAGE_RAW_DATA) {
      responseField = 6;
      responseCmd = EvenHubCmd.IMAGE_RAW_DATA_ACK;
    } else if (command === EvenHubCmd.REBUILD_PAGE) {
      responseField = 8;
      responseCmd = EvenHubCmd.REBUILD_PAGE_ACK;
    } else if (command === EvenHubCmd.TEXT_UPDATE) {
      responseField = 10;
      responseCmd = EvenHubCmd.TEXT_UPDATE_ACK;
    } else if (command === EvenHubCmd.SHUTDOWN) {
      responseField = 12;
      responseCmd = EvenHubCmd.SHUTDOWN_ACK;
    } else if (command === EvenHubCmd.HEARTBEAT) {
      responseField = 15;
      responseCmd = EvenHubCmd.HEARTBEAT_ACK;
    } else {
      return;
    }
    let success = true;
    if (this.evenHubFailNext) {
      this.evenHubFailNext = false;
      success = false;
    }
    if (this.evenHubFailField === responseField) success = false;
    this.connection.emitG2(
      G2Sid.UI_EVENHUB,
      evenHubAck(responseCmd, event.magic, responseField, success),
    );
  }
}

class TestHost implements SessionHost {
  readonly clock;
  readonly notificationTimeoutMs: number;
  snapshot: CompanionSnapshot;
  private logCounter = 0;
  private readonly queues: Record<ActiveRole, RoleOperationQueue> = {
    g2_r: new RoleOperationQueue(),
    g2_l: new RoleOperationQueue(),
    r1: new RoleOperationQueue(),
  };
  private readonly links = new Map<ActiveRole, ActiveLink>();
  private readonly logLimit = 300;

  constructor(options: {
    readonly snapshot: CompanionSnapshot;
    readonly clock: SessionHost['clock'];
    readonly notificationTimeoutMs: number;
  }) {
    this.snapshot = options.snapshot;
    this.clock = options.clock;
    this.notificationTimeoutMs = options.notificationTimeoutMs;
  }

  setLink(link: ActiveLink): void {
    this.links.set(link.role, link);
  }

  getSnapshot(): CompanionSnapshot {
    return this.snapshot;
  }

  apply(updater: (current: CompanionSnapshot) => CompanionSnapshot): void {
    const next = updater(this.snapshot);
    if (next !== this.snapshot) this.snapshot = next;
  }

  private createLogEntry(draft: LogDraft): LogEntry {
    this.logCounter += 1;
    const redacted = draft.redacted === true;
    return {
      id: this.logCounter,
      timeMs: this.clock.date.now().getTime(),
      dir: draft.dir,
      tag: draft.tag,
      label: draft.label,
      summary: this.clean(draft.summary),
      hex: draft.hex === undefined || draft.hex === null
        ? null
        : redacted
          ? '[redacted]'
          : draft.hex,
      redacted,
    };
  }

  private prependLogs(current: CompanionSnapshot, drafts: readonly LogDraft[]): readonly LogEntry[] {
    if (drafts.length === 0) return current.logs;
    return [...drafts.map((draft) => this.createLogEntry(draft)).reverse(), ...current.logs].slice(
      0,
      this.logLimit,
    );
  }

  withLog(current: CompanionSnapshot, draft: LogDraft): CompanionSnapshot {
    return { ...current, logs: this.prependLogs(current, [draft]) };
  }

  appendLog(draft: LogDraft): void {
    this.apply((current) => this.withLog(current, draft));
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
        tag: role,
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
    return this.links.get(role);
  }

  isCurrentEpoch(role: ActiveRole, epoch: number): boolean {
    return this.links.get(role)?.epoch === epoch;
  }

  isCurrentLink(
    role: ActiveRole,
    epoch: number,
    generation: number,
    connection: GattConnection,
  ): boolean {
    const link = this.links.get(role);
    return (
      link !== undefined
      && link.epoch === epoch
      && link.generation === generation
      && link.connection === connection
      && connection.connected
    );
  }

  enqueueRole(
    role: ActiveRole,
    task: () => Promise<void>,
    options?: Parameters<SessionHost['enqueueRole']>[2],
  ): Promise<void> {
    return this.queues[role].enqueue(task, options);
  }

  bondCapableTransport(): null {
    return null;
  }
}

function deviceFor(role: 'g2_r' | 'g2_l' | 'r1'): ScannedDevice {
  const device = DEFAULT_DEVICES.find((entry) => entry.role === role);
  if (device === undefined) throw new Error(`missing ${role}`);
  return device;
}

export interface HarnessOptions {
  readonly storage?: MemoryStorage | null;
  readonly notifications?: FakeNotificationCapability | null;
  readonly sessionControl?: ToolsSessionControl | null;
  readonly capabilities?: TransportCapabilities;
  readonly firmware?: FirmwareConfig;
  readonly configureResponder?: (responder: FirmwareResponder, connection: TestConnection) => void;
  readonly clock?: SessionClock;
  readonly featureOptions?: Partial<FeatureCoreOptions>;
}

export interface Harness {
  readonly feature: ToolsSettingsFeature;
  readonly host: TestHost;
  readonly g2Link: G2Link;
  readonly r1Link: R1Link;
  readonly g2Connection: TestConnection;
  readonly g2LeftConnection: TestConnection;
  readonly r1Connection: TestConnection;
  readonly responder: FirmwareResponder;
  readonly storage: MemoryStorage | null;
  readonly notifications: FakeNotificationCapability | null;
  readonly g2LinkRecord: ActiveLink;
  readonly r1LinkRecord: ActiveLink;
  state(): ToolsSettingsState;
  /** The settings view every screen reads: core-owned fields from the session, the rest from Tools. */
  settings(): G2ExtendedSettings;
  snapshot(): CompanionSnapshot;
  g2Messages(): G2Message[];
  dispose(): Promise<void>;
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const capabilities = options.capabilities ?? ANDROID_CAPABILITIES;
  const clock = options.clock ?? createFixedClock(FIXED_EPOCH_MS, FIXED_OFFSET_MINUTES);
  const initial = createInitialSnapshot();
  const g2Device = deviceFor('g2_r');
  const g2LeftDevice = deviceFor('g2_l');
  const r1Device = deviceFor('r1');
  const snapshot: CompanionSnapshot = {
    ...initial,
    backend: capabilities.backend,
    executesFirmware: capabilities.executesFirmware,
    capabilities,
    g2: {
      ...initial.g2,
      right: {
        ...initial.g2.right,
        device: g2Device,
        phase: 'ready',
        connected: true,
        ready: true,
        generation: 1,
        mtu: 247,
      },
      left: {
        ...initial.g2.left,
        device: g2LeftDevice,
        phase: 'ready',
        connected: true,
        ready: true,
        generation: 1,
        mtu: 247,
      },
      auth: { status: 'ok', result: 0, error: null },
      pipeRole: { status: 'ok', result: 0, error: null },
    },
    r1: {
      ...initial.r1,
      link: {
        ...initial.r1.link,
        device: r1Device,
        phase: 'ready',
        connected: true,
        ready: true,
        generation: 1,
        mtu: 247,
      },
      pair: { status: 'ok', result: 3, error: null },
    },
  };
  const host = new TestHost({ snapshot, clock, notificationTimeoutMs: 250 });
  const g2Connection = new TestConnection('g2_r', 1, capabilities);
  const g2LeftConnection = new TestConnection('g2_l', 1, capabilities);
  const r1Connection = new TestConnection('r1', 1, capabilities);
  const makeLink = (
    role: ActiveRole,
    device: ScannedDevice,
    connection: TestConnection,
  ): ActiveLink => ({
    role,
    epoch: 1,
    generation: 1,
    device,
    connection,
    unsubscribe: () => {},
  });
  const g2LinkRecord = makeLink('g2_r', g2Device, g2Connection);
  const g2LeftLinkRecord = makeLink('g2_l', g2LeftDevice, g2LeftConnection);
  const r1LinkRecord = makeLink('r1', r1Device, r1Connection);
  host.setLink(g2LinkRecord);
  host.setLink(g2LeftLinkRecord);
  host.setLink(r1LinkRecord);

  const g2Link = new G2Link(host);
  const r1Link = new R1Link(host);
  const responder = new FirmwareResponder(g2Connection, options.firmware);
  options.configureResponder?.(responder, g2Connection);
  g2Connection.onG2Message = (message) => {
    responder.handleMessage(message);
  };
  const g2Messages: G2Message[] = [];

  const feature = createToolsSettingsFeature({
    host,
    g2Link,
    r1Link,
    storage: options.storage ?? null,
    notifications: options.notifications ?? null,
    sessionControl: options.sessionControl ?? null,
    fileTimeoutMs: 250,
    notificationTimeoutMs: 250,
    evenHubTimeoutMs: 250,
    fileRetries: 2,
    retryDelayMs: 0,
    fileStepDelayMs: 0,
    ringCommandDelayMs: 0,
    fragmentDelayMs: 0,
    offlinePairingPollMs: 5,
    offlinePairingTimeoutMs: 50,
    evenHubHeartbeatMs: 0,
    ...options.featureOptions,
  });

  // Route incoming G2 frames through the shared G2Link, then to the feature owner.
  g2Connection.onNotification((notification) => {
    if (notification.characteristic.toLowerCase() !== GATT_UUIDS.G2_CONTROL_NOTIFY.toLowerCase()) {
      return;
    }
    const message = g2Link.readNotification(
      'g2_r',
      1,
      1,
      g2LinkRecord,
      notification,
    );
    if (message === null) return;
    g2Messages.push(message);
    // Like CompanionSession, a nonzero outer result code reaches owners only through handleG2Rejected.
    const input = { role: 'g2_r', epoch: 1, generation: 1, link: g2LinkRecord, message } as const;
    if (message.resultCode !== 0) feature.handleG2Rejected(input);
    else feature.handleG2Message(input);
  });

  return {
    feature,
    host,
    g2Link,
    r1Link,
    g2Connection,
    g2LeftConnection,
    r1Connection,
    responder,
    storage: options.storage ?? null,
    notifications: options.notifications ?? null,
    g2LinkRecord,
    r1LinkRecord,
    state: () => feature.core.state,
    settings: () => effectiveSettings(host.getSnapshot(), feature.core.state.settings),
    snapshot: () => host.getSnapshot(),
    g2Messages: () => g2Messages,
    dispose: () => feature.dispose(),
  };
}

export async function settle(rounds = 12): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
  await flushMicrotasks(rounds);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await flushMicrotasks(rounds);
}

export function encodedG2Payloads(connection: TestConnection, serviceId?: number): Uint8Array[] {
  const reassembler = new G2Reassembler();
  const payloads: Uint8Array[] = [];
  for (const write of connection.writes) {
    if (write.characteristic.toLowerCase() !== GATT_UUIDS.G2_CONTROL_WRITE.toLowerCase()) continue;
    const decoded = G2FrameCodec.decode(write.data);
    if (decoded === null) continue;
    const message = reassembler.feed(write.data);
    if (message === null) continue;
    if (serviceId === undefined || message.serviceId === serviceId) {
      payloads.push(message.payload.slice());
    }
  }
  return payloads;
}

export function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
