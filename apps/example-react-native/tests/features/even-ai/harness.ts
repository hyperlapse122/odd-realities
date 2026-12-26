import {
  EvenAiPacket,
  EvenAiProto,
  EvenHubCmd,
  EvenHubProto,
  G2Reassembler,
  G2Sid,
  ProtoReader,
  ProtoWriter,
  type EvenHubEvent,
  type G2Message,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import { createEvenAudio, type EvenAudioApi } from '../../../modules/even-audio/src/even-audio';
import { createEvenLc3, type EvenLc3Api } from '../../../modules/even-lc3/src/even-lc3';
import {
  createFixedClock,
  featureState,
  G2Link,
  RoleOperationQueue,
  type ActiveLink,
  type LogDraft,
  type SessionHost,
  type G2FeatureMessage,
  type G2FeatureRawNotification,
  freezeSnapshot,
  SessionStore,
  createInitialSnapshot,
  patchG2,
  patchLink,
  patchSettings,
  type ActiveRole,
  type CompanionSnapshot,
  type LogEntry,
  failOutcome,
  okOutcome,
} from '@hyperlapse122/odd-realities-react-native/session';
import {
  DEFAULT_EVEN_AI_TIMINGS,
  EvenAiOwner,
  type EvenAiTimings,
} from '../../../src/features/even-ai/owner';
import type { ExampleProviders } from '../../../src/features/local-providers';
import { initialEvenAiState, type EvenAiState } from '../../../src/features/even-ai/model';
import type {
  GattConnection,
  GattNotification,
  Outcome,
  ScannedDevice,
  TransportCapabilities,
} from '@hyperlapse122/odd-realities-react-native/transport';
import { ANDROID_CAPABILITIES, DEFAULT_DEVICES } from '../../session/fake-transport';

export const FIXED_EPOCH_MS = Date.UTC(2026, 11, 18, 3, 4, 5);
export const FIXED_OFFSET_MINUTES = 0;

export async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

export class RecordingConnection implements GattConnection {
  readonly role: GattConnection['role'];
  readonly generation: number;
  readonly capabilities: TransportCapabilities;
  readonly writes: Array<{
    readonly characteristic: string;
    readonly data: Uint8Array;
    readonly withResponse: boolean;
  }> = [];
  mtu = 247;
  connected = true;
  onWrite: ((characteristic: string, data: Uint8Array) => void) | null = null;

  constructor(options: {
    readonly role: GattConnection['role'];
    readonly generation: number;
    readonly capabilities: TransportCapabilities;
  }) {
    this.role = options.role;
    this.generation = options.generation;
    this.capabilities = options.capabilities;
  }

  write(
    characteristic: string,
    data: Uint8Array,
    withResponse = false,
  ): Promise<Outcome<void>> {
    if (!this.connected) {
      return Promise.resolve(failOutcome('disconnected', 'Connection is closed'));
    }
    this.writes.push({ characteristic, data: data.slice(), withResponse });
    this.onWrite?.(characteristic, data);
    return Promise.resolve(okOutcome(undefined));
  }

  read(): Promise<Outcome<Uint8Array>> {
    return Promise.resolve(failOutcome('read_unsupported', 'No characteristic reads'));
  }

  subscribe(): Promise<Outcome<void>> {
    return Promise.resolve(okOutcome(undefined));
  }

  requestMtu(bytes: number): Promise<Outcome<number>> {
    this.mtu = bytes;
    return Promise.resolve(okOutcome(bytes));
  }

  onNotification(): () => void {
    return () => {};
  }

  disconnect(): Promise<void> {
    this.connected = false;
    return Promise.resolve();
  }
}

export interface HarnessOptions {
  readonly decoder?: EvenLc3Api;
  readonly audio?: EvenAudioApi;
  readonly providers?: ExampleProviders;
  readonly timings?: Partial<EvenAiTimings>;
  readonly timeoutMs?: number;
  readonly autoHub?: boolean | number;
  readonly capabilities?: TransportCapabilities;
  readonly g2LeftReady?: boolean;
  readonly brightness?: number;
  readonly logsLimit?: number;
}

export class OwnerHarness {
  readonly clock = createFixedClock(FIXED_EPOCH_MS, FIXED_OFFSET_MINUTES);
  readonly rightConnection: RecordingConnection;
  readonly leftConnection: RecordingConnection;
  readonly leftLink: ActiveLink;
  readonly rightLink: ActiveLink;
  private readonly store: SessionStore<CompanionSnapshot>;
  private readonly queues: Record<ActiveRole, RoleOperationQueue> = {
    g2_r: new RoleOperationQueue(),
    g2_l: new RoleOperationQueue(),
    r1: new RoleOperationQueue(),
  };
  private readonly epochs: Record<ActiveRole, number> = { g2_r: 1, g2_l: 1, r1: 1 };
  private logCounter = 0;
  private notificationTimeoutMs: number;
  private logsLimit: number;
  readonly host: SessionHost;
  readonly owner: EvenAiOwner;
  readonly link: G2Link;
  readonly decoder: EvenLc3Api;
  readonly audio: EvenAudioApi;
  private nextSyncId = 0;
  /** Every AI feature state the store published, in order. */
  readonly publishedAiStates: EvenAiState[] = [];

  constructor(options: HarnessOptions = {}) {
    const capabilities = options.capabilities ?? ANDROID_CAPABILITIES;
    this.rightConnection = new RecordingConnection({
      role: 'g2_r',
      generation: 1,
      capabilities,
    });
    this.leftConnection = new RecordingConnection({
      role: 'g2_l',
      generation: 1,
      capabilities,
    });
    const deviceFor = (role: 'g2_r' | 'g2_l'): ScannedDevice => {
      const found = DEFAULT_DEVICES.find((device) => device.role === role);
      if (found === undefined) throw new Error(`missing device ${role}`);
      return found;
    };
    const rightDevice = deviceFor('g2_r');
    const leftDevice = deviceFor('g2_l');
    const g2LeftReady = options.g2LeftReady ?? true;
    let snapshot = createInitialSnapshot();
    snapshot = {
      ...snapshot,
      backend: capabilities.backend,
      executesFirmware: capabilities.executesFirmware,
      capabilities,
    };
    snapshot = patchLink(snapshot, 'g2_r', {
      device: rightDevice,
      phase: 'ready',
      connected: true,
      ready: true,
      generation: 1,
      mtu: 247,
      error: null,
    });
    snapshot = patchLink(snapshot, 'g2_l', {
      device: leftDevice,
      phase: g2LeftReady ? 'ready' : 'disconnected',
      connected: g2LeftReady,
      ready: g2LeftReady,
      generation: g2LeftReady ? 1 : null,
      mtu: g2LeftReady ? 247 : null,
      error: null,
    });
    snapshot = patchG2(snapshot, {
      auth: { status: 'ok', result: 0, error: null },
      configRequested: true,
    });
    snapshot = patchSettings(snapshot, { brightness: options.brightness ?? 70 });
    this.store = new SessionStore<CompanionSnapshot>(freezeSnapshot(snapshot));
    this.notificationTimeoutMs = options.timeoutMs ?? 250;
    this.logsLimit = options.logsLimit ?? 300;
    this.decoder = options.decoder ?? createEvenLc3(null, 'other');
    this.audio = options.audio ?? createEvenAudio(null, 'other');
    this.rightLink = {
      role: 'g2_r',
      epoch: 1,
      generation: 1,
      device: rightDevice,
      connection: this.rightConnection,
      unsubscribe: () => {},
    };
    this.leftLink = {
      role: 'g2_l',
      epoch: 1,
      generation: 1,
      device: leftDevice,
      connection: this.leftConnection,
      unsubscribe: () => {},
    };
    this.host = {
      clock: this.clock,
      notificationTimeoutMs: this.notificationTimeoutMs,
      getSnapshot: () => this.store.getSnapshot(),
      apply: (updater) => this.apply(updater),
      appendLog: (draft) => {
        this.apply((current) => this.withLog(current, draft));
      },
      withLog: (current, draft) => this.withLog(current, draft),
      withError: (current, source, code, message) => ({
        ...current,
        errorState: {
          code,
          message,
          source,
          at: this.clock.date.now().getTime(),
        },
      }),
      reportFailure: (role, code, message, label) => {
        this.apply((current) => {
          const logged = this.withLog(current, {
            dir: 'SYS',
            tag: role === 'g2_r' ? 'G2' : role === 'g2_l' ? 'G2L' : 'R1',
            label,
            summary: `${code}: ${message}`,
          });
          return {
            ...logged,
            errorState: { code, message, source: role, at: this.clock.date.now().getTime() },
          };
        });
      },
      reportOperationBusy: (role, action) => {
        this.host.reportFailure(
          role,
          'operation_busy',
          `${action} rejected: operation queue is full`,
          'OPERATION_BUSY',
        );
      },
      clean: (text) => text,
      activeLink: (role) => {
        if (role === 'g2_r') return this.rightLink;
        if (role === 'g2_l') return this.leftLink;
        return undefined;
      },
      isCurrentEpoch: (role, epoch) => this.epochs[role] === epoch,
      isCurrentLink: (role, epoch, generation, connection) => {
        const link = role === 'g2_r' ? this.rightLink : role === 'g2_l' ? this.leftLink : null;
        return (
          link !== null
          && this.epochs[role] === epoch
          && link.epoch === epoch
          && link.generation === generation
          && link.connection === connection
          && connection.connected
        );
      },
      enqueueRole: (role, task, enqueueOptions) =>
        this.queues[role].enqueue(task, enqueueOptions),
      bondCapableTransport: () => null,
    };
    this.link = new G2Link(this.host);
    this.owner = new EvenAiOwner(this.host, this.link, {
      decoder: this.decoder,
      audio: this.audio,
      providers: options.providers,
      ...(options.timings !== undefined ? { timings: options.timings } : {}),
    });
    if (options.autoHub !== undefined && options.autoHub !== false) {
      this.autoAckHub(options.autoHub === true ? 1 : options.autoHub);
    }
  }

  private apply(updater: (current: CompanionSnapshot) => CompanionSnapshot): void {
    const current = this.store.getSnapshot();
    const next = updater(current);
    if (next === current) return;
    this.store.publish(freezeSnapshot(next));
    const ai = featureState<EvenAiState>(next, 'ai');
    if (ai !== null && ai !== featureState<EvenAiState>(current, 'ai')) {
      this.publishedAiStates.push(ai);
    }
  }

  private withLog(current: CompanionSnapshot, draft: LogDraft): CompanionSnapshot {
    this.logCounter += 1;
    const redacted = draft.redacted === true;
    const rawHex = draft.hex ?? null;
    const entry: LogEntry = {
      id: this.logCounter,
      timeMs: this.clock.date.now().getTime(),
      dir: draft.dir,
      tag: draft.tag,
      label: draft.label,
      summary: draft.summary,
      hex: rawHex === null ? null : redacted ? '[redacted]' : rawHex,
      redacted,
    };
    return { ...current, logs: [entry, ...current.logs].slice(0, this.logsLimit) };
  }

  state(): EvenAiState {
    return featureState<EvenAiState>(this.host.getSnapshot(), 'ai') ??
      initialEvenAiState(this.decoder.isSupported(), this.audio.isSupported());
  }

  get logs(): readonly LogEntry[] {
    return this.host.getSnapshot().logs;
  }

  autoAckHub(audioStat: number | (() => number) = 1): void {
    const reassembler = new G2Reassembler();
    this.rightConnection.onWrite = (characteristic, data) => {
      if (characteristic.toLowerCase() !== GATT_UUIDS.G2_CONTROL_WRITE.toLowerCase()) return;
      const message = reassembler.feed(data);
      if (message === null || !message.crcOk || message.serviceId !== G2Sid.UI_EVENHUB) return;
      const event = EvenHubProto.parse(message.payload);
      if (event.cmd === EvenHubCmd.CREATE_PAGE) {
        queueMicrotask(() => this.ackCreatePage(event.magic));
      } else if (event.cmd === EvenHubCmd.AUDIO_CTR) {
        const reader = new ProtoReader(message.payload);
        const cmd = reader.message(18);
        const enable = cmd?.int(1) ?? 0;
        const stat = enable !== 0 ? (typeof audioStat === 'function' ? audioStat() : audioStat) : 0;
        queueMicrotask(() => this.ackAudio(event.magic, stat));
      }
    };
  }

  ackCreatePage(magic: number, code = 0): void {
    const body = new ProtoWriter();
    body.intAlways(1, code);
    this.emitEvenHub(EvenHubProto.wrapperRaw(EvenHubCmd.CREATE_PAGE_ACK, magic, 4, body.toByteArray()));
  }

  ackAudio(magic: number, stat: number): void {
    const body = new ProtoWriter();
    body.intAlways(1, stat);
    this.emitEvenHub(EvenHubProto.wrapperRaw(EvenHubCmd.AUDIO_CTR_ACK, magic, 19, body.toByteArray()));
  }

  emitEvenAi(payload: Uint8Array): void {
    this.emitG2({ serviceId: G2Sid.UI_EVEN_AI, payload });
  }

  emitEvenHub(payload: Uint8Array): void {
    this.emitG2({ serviceId: G2Sid.UI_EVENHUB, payload });
  }

  emitG2(options: { readonly serviceId: number; readonly payload: Uint8Array }): void {
    this.owner.handleG2Message(this.featureMessage(options.serviceId, options.payload, 0));
  }

  /** What the session hands owners for a frame with a nonzero outer resultCode. */
  rejectG2(serviceId: number, payload: Uint8Array, resultCode: number): void {
    this.owner.handleG2Rejected(this.featureMessage(serviceId, payload, resultCode));
  }

  private featureMessage(serviceId: number, payload: Uint8Array, resultCode: number): G2FeatureMessage {
    this.nextSyncId = (this.nextSyncId + 1) & 0xff;
    const message: G2Message = {
      serviceId,
      syncId: this.nextSyncId,
      notify: true,
      resultCode,
      sourceId: 2,
      destinationId: 1,
      payload,
      crcOk: true,
      packetCount: 1,
    };
    return { role: 'g2_r', epoch: 1, generation: 1, link: this.rightLink, message };
  }

  /** Hands one mic notification to the owner without waiting for it to be processed. */
  queueMic(data: Uint8Array): void {
    const notification: GattNotification = {
      characteristic: GATT_UUIDS.G2_RENDER_NOTIFY,
      data: data.slice(),
    };
    const input: G2FeatureRawNotification = {
      role: 'g2_l',
      epoch: 1,
      generation: 1,
      link: this.leftLink,
      notification,
    };
    this.owner.handleG2RawNotification(input);
  }

  async emitMic(data: Uint8Array): Promise<void> {
    this.queueMic(data);
    await this.owner.whenMicIdle();
  }

  sentMessages(): G2Message[] {
    const reassembler = new G2Reassembler();
    const messages: G2Message[] = [];
    for (const write of this.rightConnection.writes) {
      if (write.characteristic.toLowerCase() !== GATT_UUIDS.G2_CONTROL_WRITE.toLowerCase()) {
        continue;
      }
      const decoded = reassembler.feed(write.data);
      if (decoded !== null) messages.push(decoded);
    }
    return messages;
  }

  evenAiSent(): EvenAiPacket[] {
    return this.sentMessages()
      .filter((message) => message.serviceId === G2Sid.UI_EVEN_AI)
      .map((message) => EvenAiProto.parse(message.payload));
  }

  evenHubSent(): EvenHubEvent[] {
    return this.sentMessages()
      .filter((message) => message.serviceId === G2Sid.UI_EVENHUB)
      .map((message) => EvenHubProto.parse(message.payload));
  }

  clearWrites(): void {
    this.rightConnection.writes.length = 0;
  }

  async cleanup(): Promise<void> {
    await this.owner.dispose();
    await this.rightConnection.disconnect();
    await this.leftConnection.disconnect();
  }
}

export function makeAutoHubTimings(
  overrides: Partial<EvenAiTimings> = {},
): EvenAiTimings {
  return {
    ...DEFAULT_EVEN_AI_TIMINGS,
    wakeConfigDelayMs: 0,
    wakeAudioDelayMs: 0,
    askWakeDelayMs: 0,
    analyseDelayMs: 0,
    replyChunkDelayMs: 0,
    heartbeatIntervalMs: 60_000,
    historyItemDelayMs: 0,
    hubHeartbeatIntervalMs: 60_000,
    agentSwitchInfoDelayMs: 0,
    ...overrides,
  };
}
