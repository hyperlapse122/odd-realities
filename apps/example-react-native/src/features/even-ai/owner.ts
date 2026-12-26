import { inferenceAvailability, runInference, transcribeG2Pcm, type ExampleProviders } from '../local-providers';
import {
  EvenAiCmd,
  EvenAiEventType,
  EvenAiHistoryDirection,
  EvenAiHistoryPacketType,
  EvenAiHistoryStatus,
  EvenAiProto,
  EvenAiSkill,
  EvenAiSkillFeature,
  EvenAiStatus,
  EvenAiVad,
  EvenHubProto,
  G2Sid,
  MockBackend,
  type EvenAiAgentMenuInfo,
  type EvenAiHistoryPageRequest,
  type EvenAiPacket,
  type EvenAiSkillActionUI,
  type EvenAiSkillCalendarItem,
  type EvenAiSkillFeatureUI,
  type EvenAiSkillInfo,
  type EvenAiSkillItemListUI,
  type EvenAiSkillActionItem,
  type EvenAiSkillTextList,
  type EvenAiSkillTodoItem,
  type EvenAiSkillValueUI,
  type EvenHubEvent,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import type { EvenAudioApi } from '../../../modules/even-audio/src/even-audio';
import type { EvenLc3Api } from '../../../modules/even-lc3/src/even-lc3';
import type { Outcome } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  failOutcome,
  okOutcome,
  errorCodeOf,
  errorMessageOf,
  type LogDraft,
  type ActiveLink,
  type SessionHost,
  type ActiveRole,
  type WaiterHandle,
  ResponseWaiterSet,
  type G2FeatureMessage,
  type G2FeatureOwner,
  type G2FeatureRawNotification,
  type G2Link,
  featureState,
  withFeatureState,
  deviceClock,
  type DeviceTimer,
} from '@hyperlapse122/odd-realities-react-native/session';
import {
  clearBusy,
  evenAiEventLabel,
  formatClockTime,
  formatHistoryDirection,
  historyRecordViewFromProtocol,
  initialEvenAiState,
  mergeHistoryRecord,
  promptErrorLabel,
  setBusy,
  skillViewFromInfo,
  triggerSourceLabel,
  upsertSkill,
  type EvenAiBusyKey,
  type EvenAiHistoryRecordView,
  type EvenAiMicState,
  type EvenAiSkillView,
  type EvenAiState,
} from './model';
import {
  appendLocalHistory,
  createLocalHistoryRecord,
  defaultHistoryAnchor,
  localHistoryToProtocol,
  localHistoryViews,
  mockAiAnswer,
  normalizeMockQuestion,
  seedLocalHistory,
  selectLocalHistoryPage,
  type LocalHistoryRecord,
  type MockAiClock,
} from './mock-ai';
import { EvenMicStream, type MicPacketResult, type MicStreamSnapshot, type MicStreamStats } from './mic-stream';
import { PhoneMicCapture } from './phone-mic';

export interface EvenAiTimings {
  readonly speechCaptureMs: number;
  readonly vadCaptureTimeoutMs: number;
  readonly wakeConfigDelayMs: number;
  readonly wakeAudioDelayMs: number;
  readonly askWakeDelayMs: number;
  readonly analyseDelayMs: number;
  readonly replyChunkDelayMs: number;
  readonly heartbeatIntervalMs: number;
  readonly historyItemDelayMs: number;
  readonly hubHeartbeatIntervalMs: number;
  readonly agentSwitchInfoDelayMs: number;
}

export const DEFAULT_EVEN_AI_TIMINGS: EvenAiTimings = {
  speechCaptureMs: 4000,
  vadCaptureTimeoutMs: 12000,
  wakeConfigDelayMs: 80,
  wakeAudioDelayMs: 60,
  askWakeDelayMs: 300,
  analyseDelayMs: 350,
  replyChunkDelayMs: 120,
  heartbeatIntervalMs: 5000,
  historyItemDelayMs: 40,
  hubHeartbeatIntervalMs: 5000,
  agentSwitchInfoDelayMs: 30,
};

export interface EvenAiOwnerOptions {
  readonly decoder: EvenLc3Api;
  readonly audio: EvenAudioApi;
  readonly providers?: ExampleProviders;
  readonly timings?: Partial<EvenAiTimings>;
}

interface PendingHistoryRequest {
  readonly requestId: number;
  readonly direction: number;
  readonly sessionId: number;
  readonly role: ActiveRole;
  readonly epoch: number;
  readonly generation: number;
  readonly waiter: WaiterHandle<EvenAiPacket>;
}

interface PendingAgentSwitch {
  readonly requestId: number;
  readonly sessionId: number;
  readonly role: ActiveRole;
  readonly epoch: number;
  readonly generation: number;
}

const RECENT_G2_PCM_BYTES = 8 * 16_000 * 2;

interface MicCapture {
  readonly wake: AbortController | null;
  readonly role: 'g2_l';
  readonly epoch: number;
  readonly generation: number;
  readonly link: ActiveLink;
  readonly data: Uint8Array;
  readonly micGeneration: number;
  readonly speechListeners: readonly SpeechCapture[];
  /** `micStops` when the packet arrived; a stop since then outranks the packet's "streaming". */
  readonly micStops: number;
}

interface SpeechCapture {
  readonly pcm: Promise<Uint8Array>;
  start(): void;
  append(pcm: Uint8Array): void;
  finish(): void;
  cancel(): void;
}

/** UI state gets mic stats at most 10 times a second; the stream keeps exact totals. */
const MIC_STATS_PUBLISH_INTERVAL_MS = 100;

const DEMO_AGENTS: readonly { readonly agentId: number; readonly name: string }[] = [
  { agentId: 1, name: 'Even AI' },
  { agentId: 2, name: 'Muse' },
  { agentId: 3, name: 'Grok Bot' },
  { agentId: 4, name: 'Hark Pro' },
  { agentId: 5, name: 'Custom agent' },
];

const HOME_GREETING = 'How can I help?';
const HOME_SUGGESTIONS: ReadonlyArray<readonly [number, string]> = [
  [1, 'What is on my schedule today?'],
  [2, 'How is the weather'],
  [3, 'Translate this'],
];

function commandName(commandId: number): string {
  switch (commandId) {
    case EvenAiCmd.CTRL:
      return 'CTRL';
    case EvenAiCmd.VAD_INFO:
      return 'VAD';
    case EvenAiCmd.ASK_INFO:
      return 'ASK';
    case EvenAiCmd.ANALYSE_INFO:
      return 'ANALYSE';
    case EvenAiCmd.REPLY_INFO:
      return 'REPLY';
    case EvenAiCmd.SKILL:
      return 'SKILL';
    case EvenAiCmd.PROMPT_INFO:
      return 'PROMPT';
    case EvenAiCmd.EVENT:
      return 'EVENT';
    case EvenAiCmd.HEARTBEAT:
      return 'HEARTBEAT';
    case EvenAiCmd.CONFIG:
      return 'CONFIG';
    case EvenAiCmd.HOME:
      return 'HOME';
    case EvenAiCmd.HISTORY:
      return 'HISTORY';
    case EvenAiCmd.AGENT_SYNC:
      return 'AGENT_SYNC';
    case EvenAiCmd.AGENT_MENU_REQUEST:
      return 'AGENT_MENU_REQUEST';
    case EvenAiCmd.AGENT_SWITCH_REQUEST:
      return 'AGENT_SWITCH_REQUEST';
    case EvenAiCmd.AGENT_SWITCH_RESPONSE:
      return 'AGENT_SWITCH_RESPONSE';
    case EvenAiCmd.AGENT_SWITCH_INFO:
      return 'AGENT_SWITCH_INFO';
    case 161:
      return 'COMM_RSP';
    default:
      return `CMD_${commandId}`;
  }
}

function summarizePacket(packet: EvenAiPacket): string {
  const parts: string[] = [
    `EvenAI cmd=${packet.commandId} magic=${packet.magic} session=${packet.sessionId}`,
  ];
  if (packet.ctrl !== null) {
    parts.push(
      `ctrl(status=${packet.ctrl.status}, err=${packet.ctrl.errorCode}, src=${packet.ctrl.triggerSource ?? '-'}, layer=${packet.ctrl.displayLayer ?? '-'})`,
    );
  }
  if (packet.vad !== null) {
    parts.push(`vad(${packet.vad.vadStatus}, err=${packet.vad.errorCode})`);
  }
  if (packet.ask !== null) {
    parts.push(
      `ask(len=${packet.ask.text.length}, cmd=${packet.ask.cmdCnt}, turn=${packet.ask.turnId.toString()}, id=${packet.ask.id.toString()})`,
    );
  }
  if (packet.analyseError !== null) parts.push(`analyse(err=${packet.analyseError})`);
  if (packet.reply !== null) {
    parts.push(
      `reply(len=${packet.reply.text.length}, end=${packet.reply.fTextEnd}, cmd=${packet.reply.cmdCnt}, turn=${packet.reply.turnId.toString()}, id=${packet.reply.id.toString()})`,
    );
  }
  if (packet.event !== null) {
    parts.push(`event(${evenAiEventLabel(packet.event.event)}, err=${packet.event.errorCode})`);
  }
  if (packet.heartbeat !== null) {
    parts.push(`hb(${packet.heartbeat.hbCnt}, err=${packet.heartbeat.errorCode})`);
  }
  if (packet.prompt !== null) {
    parts.push(`prompt(type=${packet.prompt.promptType}, len=${packet.prompt.text.length})`);
  }
  if (packet.home !== null) {
    parts.push(`home(greetingLen=${packet.home.greeting.length}, suggestions=${packet.home.suggestions.length})`);
  }
  if (packet.commError !== null) parts.push(`commErr=${packet.commError}`);
  if (packet.config !== null) {
    parts.push(
      `cfg(voice=${packet.config.voiceSwitch}, speed=${packet.config.streamSpeed}, duplex=${packet.config.duplexMode}, stream=${packet.config.streamEnable})`,
    );
  }
  if (packet.agentMenu !== null) {
    parts.push(`agentMenu(rev=${packet.agentMenu.revision}, cur=${packet.agentMenu.currentAgentId}, items=${packet.agentMenu.items.length})`);
  }
  if (packet.agentMenuReq) parts.push('agentMenuReq');
  if (packet.agentSwitchReq !== null) {
    parts.push(
      `agentSwitchReq(req=${packet.agentSwitchReq.requestId}, agent=${packet.agentSwitchReq.agentId}, rev=${packet.agentSwitchReq.revision})`,
    );
  }
  if (packet.agentSwitchRsp !== null) {
    parts.push(
      `agentSwitchRsp(req=${packet.agentSwitchRsp.requestId}, result=${packet.agentSwitchRsp.result}, cur=${packet.agentSwitchRsp.currentAgentId})`,
    );
  }
  if (packet.agentSwitchInfo !== null) {
    parts.push(`agentSwitchInfo(primaryLen=${packet.agentSwitchInfo.primaryText.length})`);
  }
  if (packet.skill !== null) {
    parts.push(
      `skill(#${packet.skill.skillInstanceId}, id=${packet.skill.skillId}, textLen=${packet.skill.text.length}, end=${packet.skill.fTextEnd}, turn=${packet.skill.turnId.toString()}, rec=${packet.skill.id.toString()})`,
    );
  }
  if (packet.history !== null) {
    const history = packet.history;
    parts.push(`history(type=${history.packetType}`);
    if (history.pageRequest !== null) {
      parts.push(
        ` req=${history.pageRequest.requestId} dir=${history.pageRequest.direction} anchor=${history.pageRequest.anchorId.toString()} max=${history.pageRequest.maxRecords}`,
      );
    }
    if (history.pageItem !== null) {
      parts.push(
        ` item=${history.pageItem.itemIndex}/${history.pageItem.requestId} askLen=${history.pageItem.record?.ask?.text.length ?? 0} replyLen=${history.pageItem.record?.reply?.text.length ?? 0}`,
      );
    }
    if (history.pageEnd !== null) {
      parts.push(
        ` end=${history.pageEnd.itemCount} status=${history.pageEnd.status} older=${history.pageEnd.hasOlder} newer=${history.pageEnd.hasNewer}`,
      );
    }
    if (history.deleteRecord !== null) {
      parts.push(` deleteRecord=${history.deleteRecord.id.toString()}@${history.deleteRecord.createdAtUtcS.toString()}`);
    }
    if (history.deleteTopic !== null) {
      parts.push(` deleteTopic=${history.deleteTopic.topicId.toString()}`);
    }
    parts.push(` err=${history.errorCode})`);
  }
  return parts.join(' ');
}

export class EvenAiOwner implements G2FeatureOwner {
  private readonly timings: EvenAiTimings;
  private readonly decoderAvailable: boolean;
  private readonly initialState: EvenAiState;
  readonly mic: EvenMicStream;
  private wakePcmBytes = 0;
  private autoSpeechBytes = 0;
  private autoSilenceBytes = 0;
  private autoSpeechActive = false;
  private readonly phoneMic: PhoneMicCapture;

  private readonly aiWaiters: ResponseWaiterSet<EvenAiPacket>;
  private readonly hubWaiters: ResponseWaiterSet<EvenHubEvent>;
  private readonly life = new AbortController();
  private readonly pendingHistory = new Map<number, PendingHistoryRequest>();
  private pendingAgentSwitch: PendingAgentSwitch | null = null;

  private sessionId = 1;
  private turnId = 0n;
  private suppressedPeerTurn = 0n;
  private heartbeatCount = 0;
  private hubCounter = 0;
  private historyReqId = 0;
  private skillInstanceSeq = 1000;
  private recordSeq = 100n;
  private localHistory: readonly LocalHistoryRecord[] = [];
  private localHistorySeeded = false;
  private voiceConfigKey: string | null = null;
  private disposed = false;
  private micGeneration = 0;
  private micStops = 0;
  private micQueue: Promise<void> = Promise.resolve();
  private speechQueue: Promise<void> = Promise.resolve();
  private readonly speechListeners = new Set<SpeechCapture>();
  private readonly speechCaptures = new Set<SpeechCapture>();
  private vadCapture: SpeechCapture | null = null;
  private speechOwnsMic = false;
  /** The newest processed packet whose stats the UI state does not show yet. */
  private micUnpublished: { readonly result: MicPacketResult; readonly micGeneration: number } | null = null;
  private micPublishedAtMs: number | null = null;
  private micPublishTimer: ReturnType<typeof setTimeout> | null = null;
  private micLastPcmError: string | null = null;
  private sessionController: AbortController | null = null;
  private askController: AbortController | null = null;
  private askJobSeq = 0;
  private hubKeepaliveController: AbortController | null = null;
  private hubKeepaliveKey: string | null = null;
  /** The one live microphone-enable operation; stop, exit and disconnect abort it. */
  private audioEnable: {
    readonly controller: AbortController;
    readonly ready: Promise<Outcome<void>>;
  } | null = null;

  constructor(
    private readonly host: SessionHost,
    private readonly link: G2Link,
    private readonly options: EvenAiOwnerOptions,
  ) {
    this.timings = { ...DEFAULT_EVEN_AI_TIMINGS, ...options.timings };
    this.mic = new EvenMicStream(options.decoder);
    this.decoderAvailable = options.decoder.isSupported();
    this.initialState = initialEvenAiState(this.decoderAvailable, options.audio.isSupported());
    if (options.providers?.mode === 'local') {
      this.initialState = {
        ...this.initialState,
        ...(options.providers.source === 'apple' ? { appleInference: true } : { inferenceMode: 'local' as const }),
        ...(options.providers.speechSource ? { speechSource: options.providers.speechSource } : {}),
        ...(options.providers.speechDisabled ? { speechDisabled: true } : {}),
      };
    }
    this.phoneMic = new PhoneMicCapture(options.audio, (phoneMic) =>
      this.update((state) => ({ ...state, phoneMic })),
    );
    this.aiWaiters = new ResponseWaiterSet(this.host.notificationTimeoutMs);
    this.hubWaiters = new ResponseWaiterSet(this.host.notificationTimeoutMs);
    this.host.apply((current) =>
      featureState(current, 'ai') === null
        ? withFeatureState(current, 'ai', this.initialState)
        : current,
    );
    if (options.providers?.mode === 'local' && options.providers.source === 'apple') {
      void inferenceAvailability(options.providers).then((status) => {
        if (!this.disposed && this.state().inferenceStatus === undefined) {
          this.updateInferenceStatus(status === 'available' ? undefined : status);
        }
      });
    }
  }

  private updateInferenceStatus(fallback: string | undefined): void {
    this.update((state) => ({
      ...state,
      inferenceMode: fallback ? undefined : 'apple',
      inferenceStatus: fallback ? `Mock fallback. ${fallback}` : 'available',
    }));
  }

  private state(): EvenAiState {
    return featureState<EvenAiState>(this.host.getSnapshot(), 'ai') ?? this.initialState;
  }

  private update(updater: (state: EvenAiState) => EvenAiState): void {
    this.host.apply((current) => {
      const existing = featureState<EvenAiState>(current, 'ai') ?? this.initialState;
      const next = updater(existing);
      if (next === existing) return current;
      return withFeatureState(current, 'ai', next);
    });
  }

  private log(draft: LogDraft): void {
    this.host.appendLog(draft);
  }

  private reportFailure(code: string, message: string, label = 'EVENAI_ERROR'): void {
    const clean = this.host.clean(message);
    this.host.apply((current) => {
      const existing = featureState<EvenAiState>(current, 'ai') ?? this.initialState;
      const next = withFeatureState(current, 'ai', { ...existing, error: clean });
      const logged = this.host.withLog(next, {
        dir: 'SYS',
        tag: 'AI',
        label,
        summary: `${code}: ${clean}`,
      });
      return this.host.withError(logged, 'ai', code, clean);
    });
  }

  private nowMs(): number {
    const now = this.host.clock.date.now().getTime();
    return Number.isFinite(now) ? now : 0;
  }

  private offsetAt(epochMs: number): number {
    const offset = this.host.clock.timeZone.offsetMinutesAt(epochMs);
    return Number.isFinite(offset) ? offset : 0;
  }

  private mockClock(): MockAiClock {
    const nowMs = this.nowMs();
    return { nowMs, offsetMinutes: this.offsetAt(nowMs) };
  }

  private clockText(): string {
    const nowMs = this.nowMs();
    return formatClockTime(nowMs, this.offsetAt(nowMs));
  }

  private nextHistoryRequestId(): number {
    this.historyReqId = (this.historyReqId + 1) & 0xff;
    return this.historyReqId;
  }

  private bumpUiSession(): void {
    this.sessionId = this.sessionId >= 999 ? 1 : this.sessionId + 1;
    this.turnId = 0n;
    this.suppressedPeerTurn = 0n;
    this.heartbeatCount = 0;
    this.update((state) => ({
      ...state,
      sessionId: this.sessionId,
      turnId: 0n,
      heartbeatCount: 0,
    }));
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    if (signal?.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        deviceClock.clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = (): void => finish();
      const timer = deviceClock.setTimeout(finish, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private bindAbort<T>(
    handle: WaiterHandle<T>,
    signal?: AbortSignal,
  ): WaiterHandle<T> {
    if (signal === undefined) return handle;
    if (signal.aborted) {
      handle.cancel();
      return handle;
    }
    const onAbort = (): void => handle.cancel();
    signal.addEventListener('abort', onAbort, { once: true });
    void handle.promise.finally(() => signal.removeEventListener('abort', onAbort));
    return handle;
  }

  private requireG2Ready(action: string): ActiveLink | null {
    if (this.disposed) return null;
    const snapshot = this.host.getSnapshot();
    const record = this.host.activeLink('g2_r');
    const usable =
      record !== undefined
      && record.connection.connected
      && snapshot.g2.right.ready
      && snapshot.g2.auth.status === 'ok'
      && !snapshot.disposed
      && this.host.isCurrentLink('g2_r', record.epoch, record.generation, record.connection);
    if (!usable) {
      this.reportFailure(
        'g2_not_ready',
        `${action} requires a ready authenticated G2 right lens`,
        'EVENAI_REJECTED',
      );
      return null;
    }
    return record;
  }

  private queueWrite(
    action: string,
    record: ActiveLink,
    epoch: number,
    generation: number,
    serviceId: number,
    payload: Uint8Array,
    label: string,
    summary: string,
    redacted: boolean,
  ): Promise<Outcome<void>> {
    let settled = false;
    let resolveOutcome: (outcome: Outcome<void>) => void = () => {};
    const promise = new Promise<Outcome<void>>((resolve) => {
      resolveOutcome = resolve;
    });
    const finish = (outcome: Outcome<void>): void => {
      if (settled) return;
      settled = true;
      resolveOutcome(outcome);
    };
    try {
      void this.host.enqueueRole(
        'g2_r',
        async () => {
          try {
            if (!this.host.isCurrentLink(record.role, epoch, generation, record.connection)) {
              finish(failOutcome('stale_operation', 'Connection generation was replaced before write', true));
              return;
            }
            const outcome = await this.link.writePayload(
              'g2_r',
              epoch,
              generation,
              record,
              serviceId,
              payload,
              { syncBoth: true, label, summary, redacted },
            );
            finish(outcome);
          } catch (error) {
            finish(failOutcome(errorCodeOf(error, 'write_failed'), errorMessageOf(error), true));
          }
        },
        {
          onRejected: () => {
            this.host.reportOperationBusy('g2_r', action);
            finish(failOutcome('operation_busy', `${action} rejected: operation queue is full`, false));
          },
        },
      );
    } catch (error) {
      finish(failOutcome(errorCodeOf(error, 'queue_failed'), errorMessageOf(error), false));
    }
    return promise;
  }

  private sendEvenAiPayload(
    record: ActiveLink,
    epoch: number,
    generation: number,
    payload: Uint8Array,
    label: string,
    summary: string,
    redacted: boolean,
  ): Promise<Outcome<void>> {
    return this.queueWrite(
      `Even AI ${label}`,
      record,
      epoch,
      generation,
      G2Sid.UI_EVEN_AI,
      payload,
      label,
      summary,
      redacted,
    );
  }

  private sendHubPayload(
    record: ActiveLink,
    epoch: number,
    generation: number,
    payload: Uint8Array,
    label: string,
    summary: string,
    redacted = false,
  ): Promise<Outcome<void>> {
    return this.queueWrite(
      `EvenHub ${label}`,
      record,
      epoch,
      generation,
      G2Sid.UI_EVENHUB,
      payload,
      label,
      summary,
      redacted,
    );
  }

  private async runAction(
    key: EvenAiBusyKey,
    actionName: string,
    task: (record: ActiveLink) => Promise<void>,
  ): Promise<void> {
    if (this.disposed) return;
    const record = this.requireG2Ready(actionName);
    if (record === null) return;
    this.update((state) => setBusy(state, key, true));
    try {
      await task(record);
    } catch (error) {
      this.reportFailure(
        errorCodeOf(error, 'evenai_action_failed'),
        errorMessageOf(error),
        'EVENAI_ERROR',
      );
    } finally {
      this.update((state) => setBusy(state, key, false));
    }
  }

  private micStateFromStats(
    stats: MicStreamStats,
    previous: EvenAiMicState,
    overrides?: { readonly streaming?: boolean; readonly armed?: boolean },
  ): EvenAiMicState {
    const lastAt = stats.lastAtMs;
    return {
      ...previous,
      streaming: overrides?.streaming ?? previous.streaming,
      armed: overrides?.armed ?? previous.armed,
      packets: stats.packets,
      bytes: stats.bytes,
      lastSeq: stats.lastSeq,
      dropped: stats.dropped,
      resets: stats.resets,
      lastHex: stats.lastRawHex,
      lastAt: lastAt === null ? null : formatClockTime(lastAt, this.offsetAt(lastAt)),
      lastMarker: stats.lastMarker,
      lastPacketLength: stats.lastPacketLength,
      metadataLength: stats.metadataLength,
      metadataHex: stats.metadataHex,
      pcmBytes: stats.pcmBytes,
      pcmFrames: stats.pcmFrames,
      pcmRingBytes: stats.pcmRingBytes,
      pcmLastHex: stats.pcmLastHex,
      pcmError: stats.pcmError,
      pcmSha256: stats.pcmSha256,
      waveform: stats.waveform,
      decoder: stats.decoder,
    };
  }

  captureG2Pcm(signal: AbortSignal): Promise<Uint8Array> {
    const task = this.speechQueue.then(() => this.recordSpeech(signal));
    this.speechQueue = task.then(() => {}, () => {});
    return task;
  }

  private async recordSpeech(signal: AbortSignal): Promise<Uint8Array> {
    if (signal.aborted) throw new Error('Microphone capture cancelled.');
    const record = this.requireG2Ready('Local speech capture');
    if (record === null || !this.host.getSnapshot().g2.left.connected) {
      throw new Error('Connect both G2 lenses to capture microphone audio.');
    }
    if (!this.decoderAvailable || this.host.getSnapshot().capabilities?.g2LeftMic === false) {
      throw new Error('Decoded G2 microphone audio is unsupported on this backend.');
    }
    const mic = this.state().mic;
    const enableController = new AbortController();
    const capture = this.createSpeechCapture(this.timings.speechCaptureMs, false);
    const onAbort = (): void => capture.cancel();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const enable = async (): Promise<void> => {
        if (!mic.armed && !mic.streaming) {
          const pending = this.audioEnable;
          if (pending === null) this.speechOwnsMic = true;
          const result = await (pending?.ready ?? this.enableAudioStreamInternal(
            record, record.epoch, record.generation, enableController.signal, true,
          ));
          if (!result.ok) throw new Error(result.error.message);
        }
        capture.start();
      };
      const [pcm] = await Promise.all([capture.pcm, enable()]);
      if (signal.aborted) throw new Error('Microphone capture cancelled.');
      return pcm;
    } finally {
      enableController.abort();
      capture.cancel();
      signal.removeEventListener('abort', onAbort);
      if (this.speechOwnsMic && !this.disposed
        && this.host.isCurrentLink(record.role, record.epoch, record.generation, record.connection)) {
        this.speechOwnsMic = false;
        const result = await this.disableAudioStreamInternal(record, record.epoch, record.generation);
        if (!result.ok && !signal.aborted) throw new Error(result.error.message);
      }
    }
  }

  private createSpeechCapture(durationMs: number, waitForVadEnd: boolean): SpeechCapture {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let timer: DeviceTimer | undefined;
    let resolve!: (pcm: Uint8Array) => void;
    let reject!: (error: Error) => void;
    const pcm = new Promise<Uint8Array>((accept, fail) => {
      resolve = accept;
      reject = fail;
    });
    const settle = (error?: Error): void => {
      if (!this.speechCaptures.delete(capture)) return;
      this.speechListeners.delete(capture);
      deviceClock.clearTimeout(timer);
      if (error || size === 0) {
        reject(error ?? new Error('No fresh G2 microphone audio arrived before capture ended.'));
      } else {
        const output = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          output.set(chunk, offset);
          offset += chunk.length;
        }
        resolve(output);
      }
    };
    const capture: SpeechCapture = {
      pcm,
      start: () => {
        if (!this.speechCaptures.has(capture)) return;
        this.speechListeners.add(capture);
        timer = deviceClock.setTimeout(() => {
          settle(waitForVadEnd ? new Error('Timed out waiting for the end of the G2 utterance.') : undefined);
        }, durationMs);
      },
      append: (chunk) => {
        if (!this.speechCaptures.has(capture)) return;
        chunks.push(chunk);
        size += chunk.length;
      },
      finish: () => {
        if (!this.speechListeners.delete(capture)) return;
        void this.micQueue.then(() => settle());
      },
      cancel: () => settle(new Error('Microphone capture cancelled.')),
    };
    this.speechCaptures.add(capture);
    return capture;
  }

  private cancelSpeechCaptures(): void {
    this.autoSpeechBytes = 0;
    this.autoSilenceBytes = 0;
    this.autoSpeechActive = false;
    this.vadCapture = null;
    for (const capture of this.speechCaptures) capture.cancel();
  }

  getMicStreamSnapshot(): MicStreamSnapshot {
    return this.mic.snapshot();
  }

  /**
   * Shows the newest packet's stats in UI state. The packet path calls this at most every
   * MIC_STATS_PUBLISH_INTERVAL_MS; a timer or whenMicIdle publishes the rest.
   */
  private publishMicStats(nowMs: number, streaming: boolean | undefined): void {
    if (this.micPublishTimer !== null) clearTimeout(this.micPublishTimer);
    this.micPublishTimer = null;
    const pending = this.micUnpublished;
    this.micUnpublished = null;
    if (pending === null || this.disposed || pending.micGeneration !== this.micGeneration) return;
    this.micPublishedAtMs = nowMs;
    const { result } = pending;
    this.update((state) => {
      const mic = this.micStateFromStats(this.mic.stats(), state.mic, streaming === undefined ? undefined : { streaming });
      const listening = state.active && (state.status.startsWith('Invoked') || state.status.startsWith('Listening') || state.status.startsWith('Waiting for microphone data'));
      const status = !listening
        ? state.status
        : result.pcmBytes > 0
          ? `Listening (PCM ${mic.pcmBytes}B)`
          : `Listening (LC3 ${result.rawLength}B${result.pcmError === null ? '' : ` · ${result.pcmError}`})`;
      return { ...state, status, mic };
    });
  }

  /** Resolves once queued mic packets are processed and their stats are in UI state. */
  whenMicIdle(): Promise<void> {
    return this.micQueue.then(() => this.publishMicStats(this.nowMs(), undefined));
  }

  private clearPendingHistoryForRole(role: ActiveRole): void {
    for (const [requestId, pending] of [...this.pendingHistory]) {
      if (pending.role === role) this.pendingHistory.delete(requestId);
    }
  }

  cancelWaitersForRole(role: ActiveRole, code: string, message: string): void {
    this.aiWaiters.cancelRole(role, code, message);
    this.hubWaiters.cancelRole(role, code, message);
    if (role === 'g2_l' || role === 'g2_r') this.cancelSpeechCaptures();
    if (role === 'g2_r') {
      this.speechOwnsMic = false;
      this.clearPendingHistoryForRole(role);
      this.pendingAgentSwitch = null;
      this.wakePcmBytes = 0;
      this.sessionController?.abort();
      this.sessionController = null;
      this.askController?.abort();
      this.askController = null;
      this.askJobSeq += 1;
      this.stopHubKeepalive();
      this.abortAudioEnable();
      this.update((state) => {
        const engaged = state.active || state.mic.armed || state.mic.streaming;
        return {
          ...state,
          active: false,
          status: engaged ? 'Disconnected' : state.status,
          trigger: null,
          lastEvent: null,
          busy: clearBusy(state).busy,
          pageOpen: false,
          mic: { ...state.mic, streaming: false, armed: false },
        };
      });
      this.micGeneration += 1;
      this.micQueue = this.micQueue
        .then(async () => {
          await this.mic.reset();
          this.update((state) => ({
            ...state,
            mic: this.micStateFromStats(this.mic.stats(), state.mic, {
              streaming: false,
              armed: false,
            }),
          }));
        })
        .catch((error) => {
          this.log({ dir: 'SYS', tag: 'MIC', label: 'MIC_RESET_ERROR', summary: errorMessageOf(error) });
        });
      this.voiceConfigKey = null;
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_DISCONNECTED',
        summary: `Even AI reset for g2_r: ${code}`,
      });
    } else if (role === 'g2_l') {
      this.wakePcmBytes = 0;
      this.micGeneration += 1;
      this.update((state) => ({
        ...state,
        status:
          state.active && state.status.startsWith('Listening')
            ? 'Invoked — listening'
            : state.status,
        mic: { ...state.mic, streaming: false, armed: false },
      }));
      this.micQueue = this.micQueue
        .then(async () => {
          await this.mic.endSession();
          this.update((state) => ({
            ...state,
            mic: this.micStateFromStats(this.mic.stats(), state.mic, {
              streaming: false,
              armed: false,
            }),
          }));
        })
        .catch((error) => {
          this.log({ dir: 'SYS', tag: 'MIC', label: 'MIC_SESSION_END_ERROR', summary: errorMessageOf(error) });
        });
    }
  }

  cancelAllWaiters(code: string, message: string): void {
    this.aiWaiters.cancelAll(code, message);
    this.hubWaiters.cancelAll(code, message);
    this.pendingHistory.clear();
    this.pendingAgentSwitch = null;
    this.wakePcmBytes = 0;
    this.sessionController?.abort();
    this.sessionController = null;
    this.askController?.abort();
    this.askController = null;
    this.askJobSeq += 1;
    this.stopHubKeepalive();
    this.abortAudioEnable();
    this.life.abort();
    this.cancelSpeechCaptures();
    this.disposed = true;
    this.micGeneration += 1;
    if (this.micPublishTimer !== null) clearTimeout(this.micPublishTimer);
    this.micPublishTimer = null;
    this.update((state) => ({
      ...state,
      active: false,
      status: 'Disposed',
      trigger: null,
      lastEvent: null,
      busy: clearBusy(state).busy,
      pageOpen: false,
      mic: { ...state.mic, streaming: false, armed: false },
    }));
    this.micQueue = this.micQueue
      .then(async () => {
        await this.mic.close();
        this.update((state) => ({
          ...state,
          mic: this.micStateFromStats(this.mic.stats(), state.mic, {
            streaming: false,
            armed: false,
          }),
        }));
      })
      .catch((error) => {
        this.log({ dir: 'SYS', tag: 'MIC', label: 'MIC_CLOSE_ERROR', summary: errorMessageOf(error) });
      });
    this.log({
      dir: 'SYS',
      tag: 'AI',
      label: 'EVENAI_DISPOSED',
      summary: `Even AI owner disposed: ${code}`,
    });
  }

  async dispose(): Promise<void> {
    if (!this.disposed) this.cancelAllWaiters('disposed', 'Even AI owner disposed');
    await this.phoneMic.stop();
    await this.whenMicIdle();
  }

  // ---- Phone microphone ------------------------------------------------

  phoneMicStart(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return this.phoneMic.start();
  }

  phoneMicStop(): Promise<void> {
    return this.phoneMic.stop();
  }

  /** Retained phone PCM (16 kHz mono S16LE), separate from the glasses LC3 PCM in `getMicStreamSnapshot`. */
  getPhoneMicPcm(): Uint8Array {
    return this.phoneMic.pcm();
  }

  // ---- EvenHub page + audio control ------------------------------------

  private async ensureHubPage(
    record: ActiveLink,
    epoch: number,
    generation: number,
    signal?: AbortSignal,
  ): Promise<Outcome<void>> {
    if (this.state().pageOpen) return okOutcome(undefined);
    if (signal?.aborted) {
      return failOutcome('cancelled', 'EvenHub page creation cancelled', false);
    }
    return this.link.withMagic(async (magic) => {
      const waiter = this.bindAbort(
        this.hubWaiters.wait({
          role: 'g2_r',
          epoch,
          generation,
          tag: undefined,
          timeoutMessage: `Timed out waiting for EvenHub create page ack (magic=${magic})`,
          cancelMessage: 'EvenHub create page waiter cancelled',
          matches: (event) => event.responseField === 4 && event.magic === magic,
        }),
        signal,
      );
      try {
        const payload = EvenHubProto.createPage('Even AI', 'Preparing microphone stream…', magic);
        const write = await this.sendHubPayload(
          record,
          epoch,
          generation,
          payload,
          'HUB_CREATE',
          `EvenHub create page magic=${magic}`,
        );
        if (!write.ok) return write;
        const outcome = await waiter.promise;
        if (!outcome.ok) return outcome;
        if (!outcome.value.isSuccess) {
          return failOutcome(
            'evenhub_create_rejected',
            `EvenHub create page rejected (code ${outcome.value.responseError ?? '?'})`,
            false,
          );
        }
        return okOutcome(undefined);
      } finally {
        waiter.cancel();
      }
    });
  }

  private abortAudioEnable(): void {
    this.audioEnable?.controller.abort();
    this.audioEnable = null;
  }

  private async enableAudioStreamInternal(
    record: ActiveLink,
    epoch: number,
    generation: number,
    outerSignal?: AbortSignal,
    speechOwned = false,
  ): Promise<Outcome<void>> {
    if (outerSignal?.aborted) {
      return failOutcome('cancelled', 'Microphone stream enable cancelled', false);
    }
    if (!speechOwned) this.speechOwnsMic = false;
    this.abortAudioEnable();
    const controller = new AbortController();
    const operation = {
      controller,
      ready: Promise.resolve().then(() => this.runAudioEnable(record, epoch, generation, controller.signal)),
    };
    this.audioEnable = operation;
    const forwardAbort = (): void => controller.abort();
    outerSignal?.addEventListener('abort', forwardAbort, { once: true });
    try {
      return await operation.ready;
    } finally {
      outerSignal?.removeEventListener('abort', forwardAbort);
      if (this.audioEnable === operation) this.audioEnable = null;
    }
  }

  private async runAudioEnable(
    record: ActiveLink,
    epoch: number,
    generation: number,
    signal: AbortSignal,
    retryClosedPage = true,
  ): Promise<Outcome<void>> {
    const page = await this.ensureHubPage(record, epoch, generation, signal);
    if (!page.ok) return page;
    if (signal.aborted) {
      return failOutcome('cancelled', 'Microphone stream enable cancelled', false);
    }
    const result = await this.link.withMagic<void>(async (magic) => {
      const waiter = this.bindAbort(
        this.hubWaiters.wait({
          role: 'g2_r',
          epoch,
          generation,
          tag: undefined,
          timeoutMessage: `Timed out waiting for AudioCtrCmd ack (magic=${magic})`,
          cancelMessage: 'AudioCtrCmd waiter cancelled',
          matches: (event) => event.responseField === 19 && event.magic === magic,
        }),
        signal,
      );
      try {
        const payload = EvenHubProto.audioCtr(true, magic);
        const write = await this.sendHubPayload(
          record,
          epoch,
          generation,
          payload,
          'AUDIO_ON',
          `AudioCtrCmd enable=1 magic=${magic}`,
        );
        if (!write.ok) return write;
        const outcome = await waiter.promise;
        if (!outcome.ok) return outcome;
        if (signal.aborted) {
          return failOutcome('cancelled', 'Microphone stream enable cancelled', false);
        }
        if (outcome.value.audioEnabled !== 1) {
          return failOutcome(
            'audio_rejected',
            `Microphone stream enable rejected (AudioStat=${outcome.value.audioEnabled ?? '?'})`,
            false,
          );
        }
        this.update((state) => ({
          ...state,
          error: null,
          mic: { ...state.mic, armed: true },
        }));
        this.startHubKeepalive(record, epoch, generation);
        return okOutcome(undefined);
      } finally {
        waiter.cancel();
      }
    });
    if (!result.ok && result.error.code === 'audio_rejected' && retryClosedPage && !signal.aborted) {
      this.update((state) => ({ ...state, pageOpen: false }));
      return this.runAudioEnable(record, epoch, generation, signal, false);
    }
    return result;
  }

  private async disableAudioStreamInternal(
    record: ActiveLink,
    epoch: number,
    generation: number,
  ): Promise<Outcome<void>> {
    this.speechOwnsMic = false;
    this.abortAudioEnable();
    const magic = this.link.fireAndForgetMagic();
    const payload = EvenHubProto.audioCtr(false, magic);
    const outcome = await this.sendHubPayload(
      record,
      epoch,
      generation,
      payload,
      'AUDIO_OFF',
      `AudioCtrCmd enable=0 magic=${magic}`,
    );
    this.micStops += 1;
    this.update((state) => ({
      ...state,
      mic: { ...state.mic, streaming: false, armed: false },
    }));
    if (!this.state().active) this.stopHubKeepalive();
    return outcome;
  }

  private startHubKeepalive(record: ActiveLink, epoch: number, generation: number): void {
    const key = `${epoch}:${generation}`;
    if (
      this.hubKeepaliveController !== null
      && !this.hubKeepaliveController.signal.aborted
      && this.hubKeepaliveKey === key
    ) {
      return;
    }
    this.stopHubKeepalive();
    const controller = new AbortController();
    this.hubKeepaliveController = controller;
    this.hubKeepaliveKey = key;
    void this.runHubKeepalive(record, epoch, generation, controller)
      .catch((error) => {
        if (!controller.signal.aborted) {
          this.log({ dir: 'SYS', tag: 'HUB', label: 'HUB_HB_ERROR', summary: errorMessageOf(error) });
        }
      })
      .finally(() => {
        if (this.hubKeepaliveController === controller) {
          this.hubKeepaliveController = null;
          this.hubKeepaliveKey = null;
        }
      });
  }

  private stopHubKeepalive(): void {
    this.hubKeepaliveController?.abort();
    this.hubKeepaliveController = null;
    this.hubKeepaliveKey = null;
  }

  private async runHubKeepalive(
    record: ActiveLink,
    epoch: number,
    generation: number,
    controller: AbortController,
  ): Promise<void> {
    const signal = controller.signal;
    while (!signal.aborted) {
      await this.sleep(this.timings.hubHeartbeatIntervalMs, signal);
      if (signal.aborted) return;
      if (!this.host.isCurrentLink(record.role, epoch, generation, record.connection)) return;
      const state = this.state();
      if (!state.pageOpen || (!state.mic.armed && !state.mic.streaming && !state.active)) return;
      this.hubCounter = (this.hubCounter + 1) & 0xff;
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenHubProto.heartbeat(this.hubCounter, magic);
      const outcome = await this.sendHubPayload(
        record,
        epoch,
        generation,
        payload,
        'HUB_HB',
        `EvenHub heartbeat cnt=${this.hubCounter} magic=${magic}`,
      );
      if (!outcome.ok) return;
    }
  }

  // ---- Even AI actions --------------------------------------------------

  async onG2Ready(): Promise<void> {
    if (this.disposed) return;
    const record = this.requireG2Ready('Even AI voice wake config');
    if (record === null) return;
    const key = `${record.epoch}:${record.generation}`;
    if (this.voiceConfigKey === key) return;
    if (this.state().active) return;
    this.update((state) => setBusy(state, 'voiceWake', true));
    try {
      // A phone restart can leave the dual firmware listening to an orphaned
      // session. It ignores every new wake until it receives CTRL EXIT.
      const capabilities = record.connection.capabilities;
      if (capabilities.backend === 'renode' && capabilities.g2LeftMic) {
        const exit = await this.sendEvenAiPayload(
          record, record.epoch, record.generation,
          EvenAiProto.ctrl(this.link.fireAndForgetMagic(), EvenAiStatus.EXIT, 0),
          'AI_RESET_ON_CONNECT', 'Clear stale firmware wake before enabling voice', false,
        );
        if (this.disposed || this.state().active || !this.host.isCurrentLink(
          record.role, record.epoch, record.generation, record.connection,
        )) return;
        if (!exit.ok) this.reportFailure(exit.error.code, exit.error.message, 'EVENAI_EXIT_FAILED');
      }
      const outcome = await this.sendConfigInternal(record, record.epoch, record.generation, true, true);
      if (outcome.ok) this.voiceConfigKey = key;
    } catch (error) {
      this.reportFailure(
        errorCodeOf(error, 'evenai_config_failed'),
        errorMessageOf(error),
        'EVENAI_CONFIG_FAILED',
      );
    } finally {
      this.update((state) => setBusy(state, 'voiceWake', false));
    }
  }

  private async sendConfigInternal(
    record: ActiveLink,
    epoch: number,
    generation: number,
    enable: boolean,
    logIt: boolean,
  ): Promise<Outcome<void>> {
    const magic = this.link.fireAndForgetMagic();
    // Firmware 2.5.0.14's SVC_EvenAIWakeup refuses a codec wake (source 1) while
    // EvenAIConfig.voiceSwitch is 1 and accepts it while it is 0 (see renode-g2.md). On means
    // the glasses accept the local Hey Even wake, so On sends 0 and Off sends 1.
    const voiceSwitch = enable ? 0 : 1;
    const payload = EvenAiProto.config(
      magic,
      voiceSwitch,
      1,
      0,
      1,
      30,
      this.sessionId,
    );
    const outcome = await this.sendEvenAiPayload(
      record,
      epoch,
      generation,
      payload,
      'AI_CONFIG',
      `Even AI CONFIG voice=${voiceSwitch} stream=1 duplex=0 autoExit=30 session=${this.sessionId} magic=${magic}`,
      false,
    );
    if (!outcome.ok) {
      this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_CONFIG_FAILED');
      return outcome;
    }
    this.update((state) => ({ ...state, voiceEnabled: enable, error: null }));
    if (logIt) {
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_CONFIG',
        summary: enable
          ? 'Sending Even AI config: voice wake ("Hey Even") on, streaming responses enabled'
          : 'Sending Even AI config: voice wake off',
      });
    }
    return outcome;
  }

  setVoiceWake(enable: boolean): Promise<void> {
    return this.runAction('voiceWake', 'Even AI voice wake', async (record) => {
      const outcome = await this.sendConfigInternal(
        record,
        record.epoch,
        record.generation,
        enable,
        true,
      );
      if (outcome.ok) {
        this.voiceConfigKey = `${record.epoch}:${record.generation}`;
      }
    });
  }

  private startWakeSession(
    record: ActiveLink,
    epoch: number,
    generation: number,
    triggerSource: number | null,
  ): void {
    this.wakePcmBytes = 0;
    this.sessionController?.abort();
    this.askController?.abort();
    this.askController = null;
    const controller = new AbortController();
    this.sessionController = controller;
    this.turnId = 0n;
    this.suppressedPeerTurn = 0n;
    this.heartbeatCount = 0;
    const source = triggerSourceLabel(triggerSource);
    this.update((state) => ({
      ...state,
      active: true,
      status: 'Invoked — listening',
      trigger: source,
      error: null,
      lastEvent: `WAKE_UP (${source})`,
      sessionId: this.sessionId,
      turnId: 0n,
      heartbeatCount: 0,
    }));
    this.log({
      dir: 'SYS',
      tag: 'AI',
      label: 'EVENAI_WAKE',
      summary: `Even AI invoked: ${source} (session=${this.sessionId})`,
    });
    void this.runWakeSetup(record, epoch, generation, controller).catch((error) => {
      if (!controller.signal.aborted) {
        this.reportFailure(
          errorCodeOf(error, 'evenai_wake_setup_failed'),
          errorMessageOf(error),
          'EVENAI_WAKE_FAILED',
        );
      }
    });
  }

  private async runWakeSetup(
    record: ActiveLink,
    epoch: number,
    generation: number,
    controller: AbortController,
  ): Promise<void> {
    const signal = controller.signal;
    const current = (): boolean =>
      !this.disposed
      && !signal.aborted
      && this.state().active
      && this.host.isCurrentLink(record.role, epoch, generation, record.connection);
    await this.sleep(this.timings.wakeConfigDelayMs, signal);
    if (!current()) return;
    const config = await this.sendConfigInternal(record, epoch, generation, true, false);
    if (!config.ok && !current()) return;
    // A firmware wake already opens the left microphone. Creating an EvenHub
    // page here replaces the native Even AI page and makes firmware send EXIT.
    const capabilities = this.host.getSnapshot().capabilities;
    if (capabilities?.backend === 'renode' && capabilities.g2LeftMic) {
      if (current()) await this.runHeartbeatLoop(record, epoch, generation, signal);
      return;
    }
    await this.sleep(this.timings.wakeAudioDelayMs, signal);
    if (!current()) return;
    const audio = await this.enableAudioStreamInternal(record, epoch, generation, signal);
    if (!audio.ok && !signal.aborted && current()) {
      this.reportFailure(audio.error.code, audio.error.message, 'EVENAI_AUDIO_FAILED');
    }
    if (!current()) return;
    await this.runHeartbeatLoop(record, epoch, generation, signal);
  }

  private async runHeartbeatLoop(
    record: ActiveLink,
    epoch: number,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    while (!signal.aborted) {
      await this.sleep(this.timings.heartbeatIntervalMs, signal);
      if (signal.aborted) return;
      if (
        !this.state().active
        || !this.host.isCurrentLink(record.role, epoch, generation, record.connection)
      ) {
        return;
      }
      this.heartbeatCount = (this.heartbeatCount + 1) & 0xff;
      this.update((state) => ({ ...state, heartbeatCount: this.heartbeatCount }));
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.heartbeat(magic, this.sessionId, this.heartbeatCount);
      const outcome = await this.sendEvenAiPayload(
        record,
        epoch,
        generation,
        payload,
        'AI_HB',
        `Even AI HEARTBEAT cnt=${this.heartbeatCount} session=${this.sessionId} magic=${magic}`,
        false,
      );
      if (!outcome.ok) {
        if (!signal.aborted) {
          this.log({
            dir: 'SYS',
            tag: 'AI',
            label: 'EVENAI_HEARTBEAT_FAILED',
            summary: `${outcome.error.code}: ${outcome.error.message}`,
          });
        }
        return;
      }
    }
  }

  private requireFirmwareWake(): boolean {
    if (this.host.getSnapshot().capabilities?.backend !== 'renode') return false;
    this.reportFailure('firmware_wake_required', 'Use Hey Even or the touchpad on the emulator to start a firmware session.', 'EVENAI_WAKE_FAILED');
    return true;
  }

  async simulateHeyEven(): Promise<void> {
    if (this.disposed || this.requireFirmwareWake()) return;
    const record = this.requireG2Ready('Even AI wake');
    if (record === null) return;
    this.update((state) => setBusy(state, 'wake', true));
    try {
      if (this.state().active) return;
      this.bumpUiSession();
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.ctrl(
        magic,
        EvenAiStatus.WAKE_UP,
        this.sessionId,
        1,
        1,
      );
      const outcome = await this.sendEvenAiPayload(
        record,
        record.epoch,
        record.generation,
        payload,
        'AI_WAKE',
        `Even AI CTRL WAKE_UP session=${this.sessionId} trigger=1 layer=1 magic=${magic}`,
        false,
      );
      if (!outcome.ok) {
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_WAKE_FAILED');
        return;
      }
      this.startWakeSession(record, record.epoch, record.generation, 1);
    } catch (error) {
      this.reportFailure(errorCodeOf(error, 'evenai_wake_failed'), errorMessageOf(error), 'EVENAI_WAKE_FAILED');
    } finally {
      this.update((state) => setBusy(state, 'wake', false));
    }
  }

  private finishEvenAi(
    reason: string,
    record?: ActiveLink,
    epoch?: number,
    generation?: number,
  ): Promise<Outcome<void>> | null {
    this.wakePcmBytes = 0;
    this.sessionController?.abort();
    this.sessionController = null;
    this.askController?.abort();
    this.askController = null;
    this.askJobSeq += 1;
    this.stopHubKeepalive();
    this.abortAudioEnable();
    this.speechOwnsMic = false;
    this.cancelSpeechCaptures();
    this.aiWaiters.cancelRole('g2_r', 'cancelled', 'Even AI session ended');
    this.clearPendingHistoryForRole('g2_r');
    this.pendingAgentSwitch = null;
    let wasStreaming = false;
    this.micStops += 1;
    this.update((state) => {
      wasStreaming = state.mic.streaming || state.mic.armed || state.active;
      return {
        ...state,
        active: false,
        status: reason,
        busy: { ...state.busy, ask: false, wake: false },
        mic: { ...state.mic, streaming: false, armed: false },
      };
    });
    this.log({
      dir: 'SYS',
      tag: 'AI',
      label: 'EVENAI_END',
      summary: `Even AI session ended: ${reason}`,
    });
    if (
      !wasStreaming
      || record === undefined
      || epoch === undefined
      || generation === undefined
      || !this.host.isCurrentLink(record.role, epoch, generation, record.connection)
    ) {
      return null;
    }
    return this.disableAudioStreamInternal(record, epoch, generation);
  }

  async exit(): Promise<void> {
    if (this.disposed || !this.state().active || this.state().busy.exit) return;
    const record = this.requireG2Ready('Even AI exit');
    if (record === null) return;
    this.update((state) => setBusy(state, 'exit', true));
    try {
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.ctrl(magic, EvenAiStatus.EXIT, this.sessionId);
      const outcome = await this.sendEvenAiPayload(
        record,
        record.epoch,
        record.generation,
        payload,
        'AI_EXIT',
        `Even AI CTRL EXIT session=${this.sessionId} magic=${magic}`,
        false,
      );
      if (!outcome.ok) {
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_EXIT_FAILED');
      }
      const stop = this.finishEvenAi('Ended', record, record.epoch, record.generation);
      if (stop !== null) {
        const stopOutcome = await stop;
        if (!stopOutcome.ok && outcome.ok) {
          this.reportFailure(
            stopOutcome.error.code,
            stopOutcome.error.message,
            'EVENAI_AUDIO_STOP_FAILED',
          );
        }
      }
    } catch (error) {
      this.reportFailure(errorCodeOf(error, 'evenai_exit_failed'), errorMessageOf(error), 'EVENAI_EXIT_FAILED');
    } finally {
      this.update((state) => setBusy(state, 'exit', false));
    }
  }

  sendEvent(event: number): Promise<void> {
    return this.runAction('event', 'Even AI event', async (record) => {
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.event(magic, this.sessionId, event);
      const outcome = await this.sendEvenAiPayload(
        record,
        record.epoch,
        record.generation,
        payload,
        'AI_EVENT',
        `Even AI EVENT code=${event} session=${this.sessionId} magic=${magic}`,
        false,
      );
      if (!outcome.ok) {
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_EVENT_FAILED');
      }
    });
  }

  private async sendAgentMenuInternal(
    record: ActiveLink,
    epoch: number,
    generation: number,
  ): Promise<Outcome<void>> {
    const menu: EvenAiAgentMenuInfo = {
      revision: 1,
      currentAgentId: 1,
      items: DEMO_AGENTS.map((agent) => ({ ...agent })),
    };
    const magic = this.link.fireAndForgetMagic();
    const payload = EvenAiProto.agentMenu(magic, 0, menu);
    const outcome = await this.sendEvenAiPayload(
      record,
      epoch,
      generation,
      payload,
      'AI_AGENT_MENU',
      `Even AI AGENT_SYNC revision=1 current=1 items=${menu.items.length} magic=${magic}`,
      false,
    );
    if (!outcome.ok) return outcome;
    this.update((state) => ({
      ...state,
      agents: menu.items.map((agent) => agent.name),
      agentItems: menu.items.map((agent) => ({ ...agent })),
      currentAgent: 'Even AI',
    }));
    this.log({
      dir: 'SYS',
      tag: 'AI',
      label: 'EVENAI_AGENT_MENU',
      summary: `Demo agent menu sent (${menu.items.map((agent) => agent.name).join(', ')})`,
    });
    return outcome;
  }

  sendAgentMenu(): Promise<void> {
    return this.runAction('agentMenu', 'Even AI agent menu', async (record) => {
      const outcome = await this.sendAgentMenuInternal(record, record.epoch, record.generation);
      if (!outcome.ok) {
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_AGENT_MENU_FAILED');
      }
    });
  }

  selectAgent(agentId: number, agentName: string): Promise<void> {
    return this.runAction('selectAgent', 'Even AI agent switch', async (record) => {
      const outcome = await this.link.withMagic((requestId) =>
        this.requestAgentSwitch(record, requestId, agentId, agentName));
      if (!outcome.ok) {
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_AGENT_SWITCH_FAILED');
      }
    });
  }

  /**
   * The reply names `requestId`. Firmware without agent switching (2.5.0.14) answers the frame
   * magic with an error instead, so both carry the one number the caller holds reserved.
   */
  private async requestAgentSwitch(
    record: ActiveLink,
    requestId: number,
    agentId: number,
    agentName: string,
  ): Promise<Outcome<void>> {
    const magic = requestId;
    const sessionId = this.sessionId;
    const waiter = this.aiWaiters.wait({
      role: 'g2_r',
      epoch: record.epoch,
      generation: record.generation,
      tag: undefined,
      timeoutMessage: `Timed out waiting for Even AI agent switch response (requestId=${requestId})`,
      cancelMessage: 'Even AI agent switch waiter cancelled',
      matches: (packet) =>
        (packet.sessionId === sessionId || packet.sessionId === 0 || sessionId === 0)
        && (packet.commandId === EvenAiCmd.AGENT_SWITCH_RESPONSE
          ? packet.agentSwitchRsp?.requestId === requestId
          : packet.magic === magic && packet.commError !== null && packet.commError !== 0),
    });
    this.pendingAgentSwitch = {
      requestId,
      sessionId,
      role: 'g2_r',
      epoch: record.epoch,
      generation: record.generation,
    };
    try {
      const payload = EvenAiProto.agentSwitchRequest(magic, sessionId, {
        requestId,
        revision: 1,
        agentId,
      });
      const write = await this.sendEvenAiPayload(
        record,
        record.epoch,
        record.generation,
        payload,
        'AI_AGENT_REQ',
        `Even AI AGENT_SWITCH_REQUEST requestId=${requestId} revision=1 agent=${agentId} session=${sessionId} magic=${magic}`,
        false,
      );
      if (!write.ok) return write;
      this.update((state) => ({ ...state, status: `Agent switch request: ${agentName}` }));
      const outcome = await waiter.promise;
      if (!outcome.ok) return outcome;
      const response = outcome.value.agentSwitchRsp;
      if (outcome.value.commError !== null && outcome.value.commError !== 0) {
        return failOutcome(
          'agent_switch_rejected',
          `This G2 firmware rejected the agent switch (error ${outcome.value.commError})`,
          false,
        );
      }
      if (response === null) {
        return failOutcome('invalid_response', 'Missing agent switch response', false);
      }
      if (response.result !== 0) {
        return failOutcome('agent_switch_failed', `Agent switch failed result=${response.result}`, false);
      }
      this.update((state) => ({
        ...state,
        currentAgent: agentName,
        status: `Agent switched: ${agentName}`,
        error: null,
      }));
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_AGENT_SWITCHED',
        summary: `Agent switch accepted: ${agentName} (requestId=${requestId})`,
      });
      return okOutcome(undefined);
    } finally {
      if (this.pendingAgentSwitch?.requestId === requestId) {
        this.pendingAgentSwitch = null;
      }
      waiter.cancel();
    }
  }

  private async sendHomeInternal(
    record: ActiveLink,
    epoch: number,
    generation: number,
    sessionId: number,
  ): Promise<Outcome<void>> {
    const magic = this.link.fireAndForgetMagic();
    const payload = EvenAiProto.home(
      magic,
      sessionId,
      HOME_GREETING,
      HOME_SUGGESTIONS,
    );
    return this.sendEvenAiPayload(
      record,
      epoch,
      generation,
      payload,
      'AI_HOME',
      `Even AI HOME session=${sessionId} suggestions=${HOME_SUGGESTIONS.length} magic=${magic}`,
      false,
    );
  }

  home(): Promise<void> {
    return this.runAction('home', 'Even AI home', async (record) => {
      const outcome = await this.sendHomeInternal(
        record,
        record.epoch,
        record.generation,
        this.sessionId,
      );
      if (!outcome.ok) {
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_HOME_FAILED');
      }
    });
  }

  private buildDemoSkill(skillId: number, instanceId: number): EvenAiSkillInfo {
    const brightness = this.host.getSnapshot().g2.settings.brightness ?? 60;
    const base: EvenAiSkillInfo = {
      streamEnable: 0,
      skillId,
      skillParam: 0,
      text: '',
      errorCode: 0,
      fTextEnd: 1,
      skillInstanceId: instanceId,
      actionUi: null,
      itemListUi: null,
      valueUi: null,
      featureUi: null,
      turnId: this.turnId,
      id: BigInt(instanceId % 1000),
    };
    const action = (actionId: number, text: string): EvenAiSkillActionItem => ({ actionId, text });
    const actionUi = (
      primaryText: string,
      secondaryText: string,
      actions: EvenAiSkillActionItem[],
      focusedActionId = 1,
      selectionMode = 0,
      selectedActionIds: number[] = [],
      minSelectionCount = 0,
      maxSelectionCount = 0,
    ): EvenAiSkillActionUI => ({
      primaryText,
      secondaryText,
      actions,
      focusedActionId,
      selectionMode,
      selectedActionIds,
      minSelectionCount,
      maxSelectionCount,
    });
    const featureUi = (
      feature: number,
      primaryText: string,
      secondaryText: string,
    ): EvenAiSkillFeatureUI => ({ feature, primaryText, secondaryText });
    const itemListUi = (
      resultText: string,
      textList: EvenAiSkillTextList | null,
      todoList: EvenAiSkillTodoItem[] = [],
      calendarList: EvenAiSkillCalendarItem[] = [],
    ): EvenAiSkillItemListUI => ({ resultText, textList, todoList, calendarList });
    const valueUi = (
      brightnessPercent: number | null,
      distance: number | null,
      heightLevel: number | null,
      resultText: string,
    ): EvenAiSkillValueUI => ({ brightnessPercent, distance, heightLevel, resultText });
    switch (skillId) {
      case EvenAiSkill.BRIGHTNESS:
      case EvenAiSkill.AUTO_BRIGHTNESS:
        return {
          ...base,
          text: 'Adjust brightness?',
          actionUi: actionUi(
            'Brightness',
            `Current ${brightness}%`,
            [action(1, 'Brighter'), action(2, 'Darker'), action(3, 'Auto')],
            1,
            0,
            [],
            1,
            1,
          ),
          valueUi: valueUi(brightness, 0, 1, `Brightness ${brightness}%`),
          featureUi: featureUi(EvenAiSkillFeature.NONE, 'Brightness', 'Glasses brightness control'),
        };
      case EvenAiSkill.TRANSLATE_CTRL:
        return {
          ...base,
          text: 'Select a translation language pair',
          featureUi: featureUi(EvenAiSkillFeature.TRANSLATE, 'Translate', 'Live translation'),
          itemListUi: itemListUi(
            'Translation language',
            {
              items: [
                'Korean → English',
                'Korean → Japanese',
                'Korean → Chinese',
                'English → Korean',
              ],
              secondaryTexts: ['Current pair: en-ja'],
            },
          ),
          actionUi: actionUi(
            'Start translation',
            'Select a language, then confirm',
            [],
            1,
          ),
        };
      case EvenAiSkill.QUICKLIST: {
        const items = MockBackend.sampleQuicklist();
        return {
          ...base,
          text: 'Quicklist items',
          featureUi: featureUi(EvenAiSkillFeature.NONE, 'Quicklist', 'To-do list'),
          itemListUi: itemListUi(
            "Today's tasks",
            null,
            items.map((item) => ({
              title: item.text,
              dueTimeText: '',
              completed: item.done,
            })),
          ),
        };
      }
      case EvenAiSkill.NOTE: {
        const notes = MockBackend.sampleNotes();
        const items = notes.length > 0 ? notes.map((note) => note.title) : ['Welcome', 'Meeting notes'];
        const secondary =
          notes.length > 0 ? notes.map((note) => note.body.slice(0, 24)) : [];
        return {
          ...base,
          text: 'Recent notes',
          featureUi: featureUi(EvenAiSkillFeature.NONE, 'Notes', 'Notes list'),
          itemListUi: itemListUi(
            `Notes: ${notes.length}`,
            { items, secondaryTexts: secondary },
          ),
          actionUi: actionUi('Open note', 'Shows the selected note', [], 1),
        };
      }
      case EvenAiSkill.CALENDAR: {
        const events = MockBackend.calendar();
        return {
          ...base,
          text: "Today's schedule",
          featureUi: featureUi(EvenAiSkillFeature.NONE, 'schedule', 'Calendar'),
          itemListUi: itemListUi(
            "Today's schedule",
            null,
            [],
            events.slice(0, 4).map((event) => ({
              title: event.title,
              timeText: event.time,
              locationText: event.location,
            })),
          ),
          actionUi: actionUi(
            'View schedule',
            'Shows the schedule on the glasses',
            [],
            1,
          ),
        };
      }
      default: {
        const name = EvenAiSkill.name(skillId);
        return {
          ...base,
          text: `${name} — run this skill?`,
          actionUi: actionUi(
            `${name} Run`,
            'Confirm to run the selected action',
            [action(1, 'Confirm'), action(2, 'Cancel')],
            1,
            0,
            [],
            1,
            1,
          ),
          itemListUi: itemListUi(name, {
            items: ['Feature 1', 'Feature 2', 'Feature 3'],
            secondaryTexts: [],
          }),
        };
      }
    }
  }

  sendDemoSkill(skillId: number): Promise<void> {
    return this.runAction('skill', 'Even AI demo skill', async (record) => {
      this.skillInstanceSeq += 1;
      const instanceId = this.skillInstanceSeq;
      const updatedAt = this.clockText();
      const info = this.buildDemoSkill(skillId, instanceId);
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.skill(magic, this.sessionId, info);
      const outcome = await this.sendEvenAiPayload(
        record,
        record.epoch,
        record.generation,
        payload,
        'AI_SKILL',
        `Even AI SKILL ${EvenAiSkill.name(skillId)} instance=${instanceId} magic=${magic} session=${this.sessionId}`,
        true,
      );
      if (!outcome.ok) {
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_SKILL_FAILED');
        return;
      }
      const view = skillViewFromInfo(info, updatedAt);
      this.update((state) => {
        const { skills, merged } = upsertSkill(state.skills, view);
        return {
          ...state,
          skills,
          selectedSkill: merged,
          status: `Skill UI: ${merged.skillName} (#${merged.instanceId})`,
          error: null,
        };
      });
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_SKILL_SENT',
        summary: `Demo SKILL sent: ${view.skillName} #${instanceId} actions=${view.actions.length} textList=${view.textItems.length}`,
      });
    });
  }

  private findSkill(instanceId: number): EvenAiSkillView | null {
    const state = this.state();
    if (state.selectedSkill?.instanceId === instanceId) return state.selectedSkill;
    for (let index = state.skills.length - 1; index >= 0; index -= 1) {
      const skill = state.skills[index];
      if (skill !== undefined && skill.instanceId === instanceId) return skill;
    }
    return null;
  }

  private upsertSkillAndEvent(
    skill: EvenAiSkillView | null,
    updateView: ((view: EvenAiSkillView) => EvenAiSkillView) | null,
    eventText: string,
    select: boolean,
  ): void {
    this.update((state) => {
      let next = { ...state, skillEvent: eventText };
      if (skill !== null && updateView !== null) {
        const updated = updateView(skill);
        const { skills, merged } = upsertSkill(state.skills, updated);
        next = {
          ...next,
          skills,
          selectedSkill: select ? merged : state.selectedSkill,
        };
      }
      return next;
    });
  }

  confirmSkill(instanceId: number, selectedActionIds: readonly number[]): Promise<void> {
    return this.runAction('skillConfirm', 'Even AI skill confirm', async (record) => {
      const skill = this.findSkill(instanceId);
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.skillActionConfirm(
        magic,
        this.sessionId,
        instanceId,
        selectedActionIds,
      );
      const outcome = await this.sendEvenAiPayload(
        record,
        record.epoch,
        record.generation,
        payload,
        'AI_SKILL_CONFIRM',
        `Even AI SKILL_ACTION_CONFIRM instance=${instanceId} actions=${selectedActionIds.join(',')} session=${this.sessionId} magic=${magic}`,
        false,
      );
      const actionText = selectedActionIds
        .map((id) => skill?.actions.find(([actionId]) => actionId === id)?.[1] ?? `#${id}`)
        .join(',');
      const sent = outcome.ok ? 'sent' : 'failed';
      if (outcome.ok) {
        this.upsertSkillAndEvent(
          skill,
          (view) => ({
            ...view,
            selectedActionIds: [...selectedActionIds],
            active: false,
            updatedAt: this.clockText(),
          }),
          `SKILL_ACTION_CONFIRM #${instanceId} actions=[${actionText}] (${sent})`,
          true,
        );
        this.log({
          dir: 'SYS',
          tag: 'AI',
          label: 'EVENAI_SKILL_CONFIRM',
          summary: `SKILL_ACTION_CONFIRM #${instanceId} actions=${selectedActionIds.join(',')} (${actionText})`,
        });
        if (
          skill?.skillId === EvenAiSkill.BRIGHTNESS
          || skill?.skillId === EvenAiSkill.AUTO_BRIGHTNESS
        ) {
          const current = this.host.getSnapshot().g2.settings.brightness ?? 60;
          const choice = selectedActionIds[0];
          const target = choice === 1 ? Math.min(100, current + 10) : choice === 2 ? Math.max(0, current - 10) : 60;
          this.log({
            dir: 'SYS',
            tag: 'AI',
            label: 'EVENAI_SKILL_BRIGHTNESS',
            summary: `Brightness skill confirmed → mock brightness ${current}% → ${target}%`,
          });
        }
      } else {
        this.upsertSkillAndEvent(
          null,
          null,
          `SKILL_ACTION_CONFIRM #${instanceId} actions=[${actionText}] (${sent})`,
          false,
        );
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_SKILL_CONFIRM_FAILED');
      }
    });
  }

  cancelSkill(instanceId: number): Promise<void> {
    return this.runAction('skillCancel', 'Even AI skill cancel', async (record) => {
      const skill = this.findSkill(instanceId);
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.skillActionCancel(magic, this.sessionId, instanceId);
      const outcome = await this.sendEvenAiPayload(
        record,
        record.epoch,
        record.generation,
        payload,
        'AI_SKILL_CANCEL',
        `Even AI SKILL_ACTION_CANCEL instance=${instanceId} session=${this.sessionId} magic=${magic}`,
        false,
      );
      const sent = outcome.ok ? 'sent' : 'failed';
      if (outcome.ok) {
        this.upsertSkillAndEvent(
          skill,
          (view) => ({ ...view, active: false, updatedAt: this.clockText() }),
          `SKILL_ACTION_CANCEL #${instanceId} (${sent})`,
          true,
        );
        this.log({
          dir: 'SYS',
          tag: 'AI',
          label: 'EVENAI_SKILL_CANCEL',
          summary: `SKILL_ACTION_CANCEL #${instanceId} (${sent})`,
        });
      } else {
        this.upsertSkillAndEvent(
          null,
          null,
          `SKILL_ACTION_CANCEL #${instanceId} (${sent})`,
          false,
        );
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_SKILL_CANCEL_FAILED');
      }
    });
  }

  skillTimeout(instanceId: number): Promise<void> {
    return this.runAction('skillTimeout', 'Even AI skill timeout', async (record) => {
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.skillActionConfirmTimeout(magic, this.sessionId, instanceId);
      const outcome = await this.sendEvenAiPayload(
        record,
        record.epoch,
        record.generation,
        payload,
        'AI_SKILL_TIMEOUT',
        `Even AI SKILL_ACTION_CONFIRM_TIMEOUT instance=${instanceId} session=${this.sessionId} magic=${magic}`,
        false,
      );
      const sent = outcome.ok ? 'sent' : 'failed';
      this.upsertSkillAndEvent(
        null,
        null,
        `SKILL_ACTION_CONFIRM_TIMEOUT #${instanceId} (${sent})`,
        false,
      );
      if (!outcome.ok) {
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_SKILL_TIMEOUT_FAILED');
      } else {
        this.log({
          dir: 'SYS',
          tag: 'AI',
          label: 'EVENAI_SKILL_TIMEOUT',
          summary: `SKILL_ACTION_CONFIRM_TIMEOUT #${instanceId} (${sent})`,
        });
      }
    });
  }

  suggestionConfirm(suggestionId: number): Promise<void> {
    return this.runAction('suggestion', 'Even AI suggestion confirm', async (record) => {
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.suggestionConfirm(magic, this.sessionId, suggestionId);
      const outcome = await this.sendEvenAiPayload(
        record,
        record.epoch,
        record.generation,
        payload,
        'AI_SUGGESTION_CONFIRM',
        `Even AI SUGGESTION_CONFIRM suggestion=${suggestionId} session=${this.sessionId} magic=${magic}`,
        false,
      );
      const sent = outcome.ok ? 'sent' : 'failed';
      this.update((state) => ({
        ...state,
        lastSuggestionId: outcome.ok ? suggestionId : state.lastSuggestionId,
        skillEvent: `SUGGESTION_CONFIRM #${suggestionId} (${sent})`,
      }));
      if (!outcome.ok) {
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_SUGGESTION_FAILED');
      } else {
        this.log({
          dir: 'SYS',
          tag: 'AI',
          label: 'EVENAI_SUGGESTION_CONFIRM',
          summary: `SUGGESTION_CONFIRM #${suggestionId} (${sent})`,
        });
      }
    });
  }

  // ---- Question / mock AI flow -----------------------------------------

  /** True while this ask still owns the UI: not superseded, aborted, ended, or on a replaced link. */
  private askIsLive(record: ActiveLink, signal: AbortSignal, jobSeq: number): boolean {
    return (
      !signal.aborted
      && this.askJobSeq === jobSeq
      && this.state().active
      && this.host.isCurrentLink(record.role, record.epoch, record.generation, record.connection)
    );
  }

  async askG2Recording(): Promise<void> {
    if (this.disposed || this.state().busy.ask) return;
    const capabilities = this.host.getSnapshot().capabilities;
    const providers = this.options.providers;
    let failure: string;
    if (capabilities?.backend !== 'renode' || !capabilities.g2LeftMic || !this.state().active) {
      failure = 'Start an Even AI wake in the dual-Renode session first.';
    } else if (providers?.mode !== 'local' || providers.speechDisabled || providers.speechSource === 'apple') {
      failure = 'Enable host speech transcription before asking from the glasses microphone.';
    } else {
      const ring = this.mic.readPcmRing();
      const pcm = ring.subarray(Math.max(0, ring.length - this.wakePcmBytes));
      const samples = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      let audibleSamples = 0;
      for (let i = 0; i + 1 < pcm.length; i += 2) {
        if (Math.abs(samples.getInt16(i, true)) >= 256) audibleSamples += 1;
      }
      if (audibleSamples >= 160) {
        this.vadCapture?.cancel();
        this.vadCapture = null;
        this.autoSpeechActive = false;
        this.autoSpeechBytes = 0;
        this.autoSilenceBytes = 0;
        await this.askQuestion(Promise.resolve(pcm), true);
        return;
      }
      failure = pcm.length === 0
        ? 'No recent decoded glasses audio. Speak during the current wake and try again.'
        : 'Recent glasses audio is too quiet. Speak into the Mac microphone and try again.';
    }
    this.reportFailure('g2_recording_unavailable', failure, 'EVENAI_ASK_FAILED');
  }

  askPhoneRecording(): Promise<void> {
    if (this.options.providers?.mode !== 'local' || this.options.providers.speechDisabled
      || this.state().phoneMic.status !== 'idle') {
      return Promise.resolve();
    }
    return this.askQuestion(Promise.resolve(this.phoneMic.pcm()));
  }

  askMock(question: string): Promise<void> {
    return this.askQuestion(question);
  }

  private async askQuestion(question: string | Promise<Uint8Array>, showTranscript = false): Promise<void> {
    if (this.disposed) return;
    const record = this.requireG2Ready('Even AI question');
    if (record === null) return;

    const wake = this.sessionController;
    const jobSeq = this.askJobSeq + 1;
    this.askJobSeq = jobSeq;
    this.update((state) => setBusy(showTranscript
      ? { ...state, lastQuestion: null, lastAnswer: null, status: 'Transcribing', error: null }
      : state, 'ask', true));
    try {
      const previousAsk = this.askController;
      this.askController = null;
      previousAsk?.abort();
      const wasActive = this.state().active;
      if (!wasActive) {
        if (this.requireFirmwareWake()) return;
        this.bumpUiSession();
        const ctrlMagic = this.link.fireAndForgetMagic();
        const ctrlPayload = EvenAiProto.ctrl(
          ctrlMagic,
          EvenAiStatus.WAKE_UP,
          this.sessionId,
          1,
          1,
        );
        const ctrlOutcome = await this.sendEvenAiPayload(
          record,
          record.epoch,
          record.generation,
          ctrlPayload,
          'AI_WAKE',
          `Even AI CTRL WAKE_UP session=${this.sessionId} trigger=1 layer=1 magic=${ctrlMagic}`,
          false,
        );
        if (this.askJobSeq !== jobSeq) return;
        if (!ctrlOutcome.ok) {
          this.reportFailure(ctrlOutcome.error.code, ctrlOutcome.error.message, 'EVENAI_WAKE_FAILED');
          return;
        }
        this.startWakeSession(record, record.epoch, record.generation, 1);
      }
      const controller = new AbortController();
      this.askController = controller;
      try {
        if (!wasActive) {
          await this.sleep(this.timings.askWakeDelayMs, controller.signal);
        }
        if (!this.askIsLive(record, controller.signal, jobSeq)) return;
        const providers = this.options.providers;
        let normalizedQuestion: string;
        if (typeof question === 'string') {
          normalizedQuestion = normalizeMockQuestion(question);
        } else if (providers?.mode === 'local') {
          const pcm = await question;
          if (!this.askIsLive(record, controller.signal, jobSeq)) return;
          normalizedQuestion = await transcribeG2Pcm(providers.asr, pcm, controller.signal);
        } else {
          return;
        }
        if (!this.askIsLive(record, controller.signal, jobSeq)) return;
        if (showTranscript) this.update((state) => ({ ...state, lastQuestion: normalizedQuestion }));
        const magic = this.link.fireAndForgetMagic();
        this.turnId += 1n;
        const payload = EvenAiProto.ask(magic, this.sessionId, normalizedQuestion, 0, 0, 0, 0, this.turnId);
        const outcome = await this.sendEvenAiPayload(
          record,
          record.epoch,
          record.generation,
          payload,
          'AI_ASK',
          `Even AI ASK textLen=${normalizedQuestion.length} session=${this.sessionId} magic=${magic}`,
          true,
        );
        if (!outcome.ok) {
          if (!controller.signal.aborted) {
            this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_ASK_FAILED');
          }
          return;
        }
        if (!this.askIsLive(record, controller.signal, jobSeq)) return;
        this.update((state) => ({
          ...state,
          lastQuestion: normalizedQuestion,
          lastAnswer: null,
          lastReplyTurnId: null,
          status: 'Analyzing',
          error: null,
        }));
        this.log({
          dir: 'SYS',
          tag: 'AI',
          label: 'EVENAI_ASK',
          summary: `Question chars=${normalizedQuestion.length}`,
        });
        await this.sendEvenAiAnswer(record, normalizedQuestion, controller.signal, jobSeq);
      } finally {
        if (this.askController === controller) this.askController = null;
      }
    } catch (error) {
      if (this.askJobSeq === jobSeq && !this.disposed && (!showTranscript || wake === this.sessionController)) {
        this.reportFailure(errorCodeOf(error, 'evenai_ask_failed'), errorMessageOf(error), 'EVENAI_ASK_FAILED');
      }
    } finally {
      if (this.askJobSeq === jobSeq) {
        this.update((state) => setBusy(showTranscript && state.status === 'Transcribing'
          ? { ...state, status: 'Question failed' }
          : state, 'ask', false));
      }
    }
  }

  private async sendEvenAiAnswer(
    record: ActiveLink,
    question: string,
    signal: AbortSignal,
    jobSeq: number,
  ): Promise<void> {
    const { epoch, generation } = record;
    if (signal.aborted) return;
    const analyseMagic = this.link.fireAndForgetMagic();
    const analysePayload = EvenAiProto.analyse(analyseMagic, this.sessionId);
    const analyseOutcome = await this.sendEvenAiPayload(
      record,
      epoch,
      generation,
      analysePayload,
      'AI_ANALYSE',
      `Even AI ANALYSE session=${this.sessionId} magic=${analyseMagic}`,
      false,
    );
    if (!analyseOutcome.ok) {
      if (!signal.aborted) {
        this.reportFailure(
          analyseOutcome.error.code,
          analyseOutcome.error.message,
          'EVENAI_ANALYSE_FAILED',
        );
      }
      return;
    }
    await this.sleep(this.timings.analyseDelayMs, signal);
    if (!this.askIsLive(record, signal, jobSeq)) return;
    const turnId = this.turnId;
    this.update((state) => ({ ...state, turnId }));
    const providers = this.options.providers;
    const { value: answer, fallback } = await runInference(
      providers, signal,
      (local) => local.ai.answer(question, signal),
      () => mockAiAnswer(question, this.mockClock()),
    );
    if (!this.askIsLive(record, signal, jobSeq)) return;
    if (providers?.mode === 'local') {
      if (providers.source === 'apple') {
        this.updateInferenceStatus(fallback);
      } else if (fallback || this.state().inferenceStatus) {
        this.update((state) => ({
          ...state,
          inferenceStatus: fallback ? `Mock fallback. ${fallback}` : 'available',
        }));
      }
    }
    this.log({
      dir: 'SYS',
      tag: 'AI',
      label: providers?.mode === 'local' && !fallback ? 'EVENAI_LOCAL_ANSWER' : 'EVENAI_MOCK_ANSWER',
      summary: `AI response chars=${answer.length} turn=${turnId.toString()}`,
    });
    const chunks = EvenAiProto.splitText(answer, 512);
    let partial = '';
    let completed = false;
    for (let index = 0; index < chunks.length; index += 1) {
      if (!this.askIsLive(record, signal, jobSeq)) return;
      const chunk = chunks[index] ?? '';
      const last = index === chunks.length - 1;
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.reply(
        magic,
        this.sessionId,
        chunk,
        index,
        1,
        0,
        last ? 1 : 0,
        turnId,
        BigInt(index + 1),
      );
      const outcome = await this.sendEvenAiPayload(
        record,
        epoch,
        generation,
        payload,
        'AI_REPLY',
        `Even AI REPLY chunk=${index + 1}/${chunks.length} fTextEnd=${last ? 1 : 0} turn=${turnId.toString()} magic=${magic}`,
        true,
      );
      if (!outcome.ok) {
        if (!signal.aborted) {
          this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_REPLY_FAILED');
        }
        return;
      }
      if (!this.askIsLive(record, signal, jobSeq)) return;
      partial += chunk;
      completed = last;
      this.update((state) => ({
        ...state,
        lastAnswer: partial,
        lastReplyTurnId: turnId,
        status: last
          ? 'Idle (response complete)'
          : `Streaming response (${index + 1}/${chunks.length})`,
        error: null,
      }));
      if (!last) await this.sleep(this.timings.replyChunkDelayMs, signal);
    }
    if (completed && this.askIsLive(record, signal, jobSeq)) {
      this.recordLocalAiHistory(question, answer, turnId);
    }
  }

  private ensureLocalHistorySeeded(): void {
    if (this.localHistorySeeded) return;
    this.localHistorySeeded = true;
    const clock = this.mockClock();
    const seeded = seedLocalHistory(clock, this.recordSeq);
    this.localHistory = seeded.records;
    this.recordSeq = seeded.nextSeq;
    const views = localHistoryViews(this.localHistory, clock.offsetMinutes);
    this.update((state) => ({
      ...state,
      historyRecords: views.reduce(
        (records, view) => mergeHistoryRecord(records, view),
        state.historyRecords,
      ),
    }));
  }

  private recordLocalAiHistory(question: string, answer: string, turnId: bigint): void {
    this.ensureLocalHistorySeeded();
    const clock = this.mockClock();
    const createdAtUtcS = BigInt(Math.floor(clock.nowMs / 1000));
    const { record, nextSeq } = createLocalHistoryRecord(
      question,
      answer,
      turnId,
      createdAtUtcS,
      this.recordSeq,
    );
    this.recordSeq = nextSeq;
    this.localHistory = appendLocalHistory(this.localHistory, record);
    const view = historyRecordViewFromProtocol(
      localHistoryToProtocol(record),
      0,
      null,
      clock.offsetMinutes,
    );
    this.update((state) => ({
      ...state,
      historyRecords: mergeHistoryRecord(state.historyRecords, view),
    }));
  }

  // ---- History ----------------------------------------------------------

  private async sendHistoryPage(
    record: ActiveLink,
    epoch: number,
    generation: number,
    request: EvenAiHistoryPageRequest,
    sessionId: number,
  ): Promise<Outcome<void>> {
    this.ensureLocalHistorySeeded();
    const clock = this.mockClock();
    const page = selectLocalHistoryPage(this.localHistory, request, clock.offsetMinutes);
    this.log({
      dir: 'SYS',
      tag: 'AI',
      label: 'EVENAI_HISTORY_RESPONSE',
      summary: `HISTORY response: requestId=${request.requestId} direction=${request.direction} items=${page.page.length} hasOlder=${page.hasOlder} hasNewer=${page.hasNewer}`,
    });
    let sent = 0;
    for (let index = 0; index < page.page.length; index += 1) {
      if (this.disposed || this.life.signal.aborted) {
        return failOutcome('cancelled', 'Even AI history serving cancelled', false);
      }
      if (!this.host.isCurrentLink(record.role, epoch, generation, record.connection)) {
        return failOutcome('stale_operation', 'Connection generation changed while sending history', true);
      }
      const entry = page.page[index];
      if (entry === undefined) continue;
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.historyPageItem(
        magic,
        sessionId,
        request.requestId,
        request.direction,
        index,
        localHistoryToProtocol(entry),
        index === 0 ? page.topic : null,
      );
      const outcome = await this.sendEvenAiPayload(
        record,
        epoch,
        generation,
        payload,
        'AI_HISTORY_ITEM',
        `Even AI HISTORY_PAGE_ITEM requestId=${request.requestId} idx=${index} magic=${magic}`,
        true,
      );
      if (!outcome.ok) return outcome;
      sent += 1;
      if (index < page.page.length - 1) {
        await this.sleep(this.timings.historyItemDelayMs, this.life.signal);
      }
    }
    if (this.disposed || this.life.signal.aborted) {
      return failOutcome('cancelled', 'Even AI history serving cancelled', false);
    }
    if (!this.host.isCurrentLink(record.role, epoch, generation, record.connection)) {
      return failOutcome('stale_operation', 'Connection generation changed while sending history', true);
    }
    const endMagic = this.link.fireAndForgetMagic();
    const endPayload = EvenAiProto.historyPageEnd(
      endMagic,
      sessionId,
      request.requestId,
      request.direction,
      EvenAiHistoryStatus.OK,
      sent,
      page.hasOlder,
      page.hasNewer,
    );
    const endOutcome = await this.sendEvenAiPayload(
      record,
      epoch,
      generation,
      endPayload,
      'AI_HISTORY_END',
      `Even AI HISTORY_PAGE_END requestId=${request.requestId} items=${sent} magic=${endMagic}`,
      false,
    );
    if (!endOutcome.ok) return endOutcome;
    this.update((state) => ({
      ...state,
      historyStatus: `Local history sent: ${sent} items (requestId=${request.requestId})`,
      historyPageInfo: `items=${sent} hasOlder=${page.hasOlder} hasNewer=${page.hasNewer}`,
    }));
    return okOutcome(undefined);
  }

  private async serveHistoryPageForDevice(
    record: ActiveLink,
    epoch: number,
    generation: number,
    request: EvenAiHistoryPageRequest,
    sessionId: number,
  ): Promise<void> {
    if (this.disposed) return;
    try {
      const outcome = await this.sendHistoryPage(record, epoch, generation, request, sessionId);
      if (!outcome.ok) {
        this.reportFailure(
          outcome.error.code,
          outcome.error.message,
          'EVENAI_HISTORY_SERVE_FAILED',
        );
      }
    } catch (error) {
      this.reportFailure(
        errorCodeOf(error, 'evenai_history_serve_failed'),
        errorMessageOf(error),
        'EVENAI_HISTORY_SERVE_FAILED',
      );
    }
  }

  async serveLocalHistory(request?: EvenAiHistoryPageRequest): Promise<void> {
    if (this.disposed) return;
    const record = this.requireG2Ready('Even AI local history');
    if (record === null) return;
    const resolved: EvenAiHistoryPageRequest = request ?? {
      requestId: this.nextHistoryRequestId(),
      direction: EvenAiHistoryDirection.LATEST,
      anchorId: 0n,
      maxRecords: 20,
    };
    this.update((state) => setBusy(state, 'serveHistory', true));
    try {
      this.update((state) => ({ ...state, lastHistoryRequestId: resolved.requestId }));
      const outcome = await this.sendHistoryPage(
        record,
        record.epoch,
        record.generation,
        resolved,
        this.sessionId,
      );
      if (!outcome.ok) {
        this.reportFailure(
          outcome.error.code,
          outcome.error.message,
          'EVENAI_HISTORY_SERVE_FAILED',
        );
      }
    } catch (error) {
      this.reportFailure(
        errorCodeOf(error, 'evenai_history_serve_failed'),
        errorMessageOf(error),
        'EVENAI_HISTORY_SERVE_FAILED',
      );
    } finally {
      this.update((state) => setBusy(state, 'serveHistory', false));
    }
  }

  async requestHistory(direction: number, anchorId?: bigint): Promise<void> {
    if (this.disposed) return;
    const record = this.requireG2Ready('Even AI history request');
    if (record === null) return;
    const anchor = anchorId ?? defaultHistoryAnchor(direction, this.mockClock());
    const maxRecords = 20;
    const requestId = this.nextHistoryRequestId();
    const sessionId = this.sessionId;
    this.update((state) => setBusy(state, 'history', true));
    const waiter = this.aiWaiters.wait({
      role: 'g2_r',
      epoch: record.epoch,
      generation: record.generation,
      tag: undefined,
      timeoutMessage: `Timed out waiting for Even AI history page end (requestId=${requestId})`,
      cancelMessage: 'Even AI history request cancelled',
      matches: (packet) =>
        packet.commandId === EvenAiCmd.HISTORY
        && packet.history !== null
        && packet.history.pageEnd !== null
        && packet.history.pageEnd.requestId === requestId
        && packet.history.pageEnd.direction === direction
        && (packet.sessionId === sessionId || packet.sessionId === 0 || sessionId === 0),
    });
    const pending: PendingHistoryRequest = {
      requestId,
      direction,
      sessionId,
      role: 'g2_r',
      epoch: record.epoch,
      generation: record.generation,
      waiter,
    };
    try {
      const existing = this.pendingHistory.get(requestId);
      if (existing !== undefined) {
        existing.waiter.cancel();
        this.pendingHistory.delete(requestId);
      }
      this.pendingHistory.set(requestId, pending);
      const magic = this.link.fireAndForgetMagic();
      const payload = EvenAiProto.historyPageRequest(
        magic,
        sessionId,
        requestId,
        direction,
        anchor,
        maxRecords,
      );
      const dirLabel = formatHistoryDirection(direction) || 'UNKNOWN';
      const outcome = await this.sendEvenAiPayload(
        record,
        record.epoch,
        record.generation,
        payload,
        'AI_HISTORY_REQ',
        `Even AI HISTORY_PAGE_REQUEST direction=${dirLabel} requestId=${requestId} anchor=${anchor.toString()} max=${maxRecords} magic=${magic}`,
        true,
      );
      if (!outcome.ok) {
        this.update((state) => ({
          ...state,
          historyStatus: 'Request send failed',
          lastHistoryRequestId: requestId,
        }));
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_HISTORY_FAILED');
        return;
      }
      this.update((state) => ({
        ...state,
        historyStatus: `Request sent: ${dirLabel} (requestId=${requestId})`,
        lastHistoryRequestId: requestId,
      }));
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_HISTORY_REQUEST',
        summary: `HISTORY_PAGE_REQUEST direction=${dirLabel} requestId=${requestId} anchor=${anchor.toString()} max=${maxRecords}`,
      });
      const endOutcome = await waiter.promise;
      if (!endOutcome.ok) {
        if (endOutcome.error.code === 'cancelled') {
          this.update((state) => ({
            ...state,
            historyStatus: `Request cancelled (requestId=${requestId})`,
          }));
        } else {
          this.update((state) => ({
            ...state,
            historyStatus: `Request failed: ${endOutcome.error.message}`,
          }));
          this.reportFailure(
            endOutcome.error.code,
            endOutcome.error.message,
            'EVENAI_HISTORY_FAILED',
          );
        }
      }
    } catch (error) {
      this.reportFailure(
        errorCodeOf(error, 'evenai_history_failed'),
        errorMessageOf(error),
        'EVENAI_HISTORY_FAILED',
      );
    } finally {
      this.pendingHistory.delete(requestId);
      waiter.cancel();
      this.update((state) => setBusy(state, 'history', false));
    }
  }

  // ---- Microphone stream actions ---------------------------------------

  async audioStart(): Promise<void> {
    if (this.disposed) return;
    const record = this.requireG2Ready('Microphone stream start');
    if (record === null) return;
    if (!this.decoderAvailable) {
      this.reportFailure(
        'decoder_unavailable',
        'EvenLc3 native decoder is unavailable on this build',
        'EVENAI_AUDIO_FAILED',
      );
      return;
    }
    const capabilities = this.host.getSnapshot().capabilities;
    if (capabilities !== null && !capabilities.g2LeftMic) {
      this.reportFailure(
        'mic_unsupported',
        'Left-lens microphone transport is unsupported on this backend',
        'EVENAI_AUDIO_FAILED',
      );
      return;
    }
    this.update((state) => setBusy(state, 'audioStart', true));
    try {
      if (!this.host.getSnapshot().g2.left.connected) {
        this.log({
          dir: 'SYS',
          tag: 'MIC',
          label: 'MIC_LEFT_WARNING',
          summary:
            'Warning: left (L) lens not connected. Scan and connect the L lens together to receive the LC3 stream',
        });
      }
      const outcome = await this.enableAudioStreamInternal(
        record,
        record.epoch,
        record.generation,
      );
      if (!outcome.ok) {
        this.reportFailure(outcome.error.code, outcome.error.message, 'EVENAI_AUDIO_FAILED');
        return;
      }
      this.log({
        dir: 'SYS',
        tag: 'MIC',
        label: 'MIC_AUDIO_ON',
        summary: 'Microphone stream enabled (AudioCtrRes stat=1)',
      });
    } catch (error) {
      this.reportFailure(
        errorCodeOf(error, 'evenai_audio_start_failed'),
        errorMessageOf(error),
        'EVENAI_AUDIO_FAILED',
      );
    } finally {
      this.update((state) => setBusy(state, 'audioStart', false));
    }
  }

  async audioStop(): Promise<void> {
    if (this.disposed) return;
    const record = this.requireG2Ready('Microphone stream stop');
    if (record === null) return;
    this.speechOwnsMic = false;
    this.cancelSpeechCaptures();
    this.update((state) => setBusy(state, 'audioStop', true));
    try {
      const outcome = await this.disableAudioStreamInternal(
        record,
        record.epoch,
        record.generation,
      );
      if (!outcome.ok) {
        this.reportFailure(
          outcome.error.code,
          outcome.error.message,
          'EVENAI_AUDIO_STOP_FAILED',
        );
        return;
      }
      this.log({
        dir: 'SYS',
        tag: 'MIC',
        label: 'MIC_AUDIO_OFF',
        summary: 'Microphone stream disabled (AudioCtrCmd enable=0)',
      });
    } catch (error) {
      this.reportFailure(
        errorCodeOf(error, 'evenai_audio_stop_failed'),
        errorMessageOf(error),
        'EVENAI_AUDIO_STOP_FAILED',
      );
    } finally {
      this.update((state) => setBusy(state, 'audioStop', false));
    }
  }

  async resetMicPcm(): Promise<void> {
    if (this.disposed) return;
    this.cancelSpeechCaptures();
    this.wakePcmBytes = 0;
    this.update((state) => setBusy(state, 'resetMic', true));
    try {
      this.micGeneration += 1;
      let closeFailure: string | null = null;
      this.micQueue = this.micQueue
        .then(async () => {
          closeFailure = await this.mic.reset();
          this.update((state) => ({
            ...state,
            mic: this.micStateFromStats(this.mic.stats(), state.mic, {
              streaming: state.mic.streaming,
              armed: state.mic.armed,
            }),
          }));
        })
        .catch((error) => {
          this.log({
            dir: 'SYS',
            tag: 'MIC',
            label: 'MIC_RESET_ERROR',
            summary: errorMessageOf(error),
          });
        });
      await this.micQueue;
      if (closeFailure !== null) {
        this.log({
          dir: 'SYS',
          tag: 'MIC',
          label: 'MIC_RESET_WARNING',
          summary: `LC3 decoder close failed during reset: ${closeFailure}`,
        });
      }
      this.log({
        dir: 'SYS',
        tag: 'MIC',
        label: 'MIC_RESET',
        summary: 'LC3 decoder/PCM buffer reset',
      });
    } finally {
      this.update((state) => setBusy(state, 'resetMic', false));
    }
  }

  handleG2RawNotification(input: G2FeatureRawNotification): void {
    if (this.disposed) return;
    const { role, epoch, generation, link, notification } = input;
    if (role !== 'g2_l') return;
    if (
      notification.characteristic.toLowerCase() !== GATT_UUIDS.G2_RENDER_NOTIFY.toLowerCase()
    ) {
      return;
    }
    if (!this.host.isCurrentLink(role, epoch, generation, link.connection)) return;
    if (notification.data.length < 2) return;
    const capture: MicCapture = {
      wake: this.sessionController,
      role,
      epoch,
      generation,
      link,
      data: notification.data.slice(),
      micGeneration: this.micGeneration,
      // Snapshot at arrival so packets waiting on the decoder cannot enter a later utterance.
      speechListeners: [...this.speechListeners],
      micStops: this.micStops,
    };
    this.micQueue = this.micQueue
      .then(async () => {
        await this.processMicCapture(capture);
      })
      .catch((error) => {
        this.log({
          dir: 'SYS',
          tag: 'MIC',
          label: 'MIC_PROCESS_ERROR',
          summary: errorMessageOf(error),
        });
      });
  }

  private async processMicCapture(capture: MicCapture): Promise<void> {
    if (this.disposed || capture.micGeneration !== this.micGeneration) return;
    if (
      !this.host.isCurrentLink(
        capture.role,
        capture.epoch,
        capture.generation,
        capture.link.connection,
      )
    ) {
      return;
    }
    const receivedAtMs = this.nowMs();
    const result = await this.mic.processPacket(capture.data, receivedAtMs);
    if (result === null) return;
    if (this.disposed || capture.micGeneration !== this.micGeneration) return;
    const previous = this.state();
    if (result.pcm !== null && result.pcm.length > 0 && capture.micStops === this.micStops) {
      if (capture.wake !== null && capture.wake === this.sessionController
        && this.host.getSnapshot().capabilities?.backend === 'renode'
        && this.host.isCurrentLink(capture.role, capture.epoch, capture.generation, capture.link.connection)) {
        this.wakePcmBytes = Math.min(RECENT_G2_PCM_BYTES, this.wakePcmBytes + result.pcm.length);
        const providers = this.options.providers;
        if (this.state().active && providers?.mode === 'local'
          && !providers.speechDisabled && providers.speechSource !== 'apple'
          && this.vadCapture === null && !this.state().busy.ask) {
          const samples = new DataView(result.pcm.buffer, result.pcm.byteOffset, result.pcm.byteLength);
          let audible = 0;
          for (let i = 0; i + 1 < samples.byteLength; i += 2) {
            if (Math.abs(samples.getInt16(i, true)) >= 256) audible++;
          }
          if (audible >= 8) {
            this.autoSpeechActive = true;
            this.autoSilenceBytes = 0;
          } else if (this.autoSpeechActive) {
            this.autoSilenceBytes += result.pcm.length;
          }
          if (this.autoSpeechActive) this.autoSpeechBytes += result.pcm.length;
          if (this.autoSpeechActive && this.autoSilenceBytes >= 16000) {
            const ring = this.mic.readPcmRing();
            const pcm = ring.slice(Math.max(0, ring.length - Math.min(this.autoSpeechBytes, RECENT_G2_PCM_BYTES)));
            this.autoSpeechActive = false;
            this.autoSpeechBytes = 0;
            this.autoSilenceBytes = 0;
            void this.askQuestion(Promise.resolve(pcm), true);
          }
        }
      }
      for (const listener of capture.speechListeners) listener.append(result.pcm);
    }
    this.micUnpublished = { result, micGeneration: capture.micGeneration };
    // As in Kotlin, a packet means the stream is on, unless the app stopped it after the packet came in.
    const streaming = capture.micStops === this.micStops ? true : undefined;
    const due = this.micPublishedAtMs === null || receivedAtMs - this.micPublishedAtMs >= MIC_STATS_PUBLISH_INTERVAL_MS;
    if ((streaming === true && !previous.mic.streaming) || due) {
      this.publishMicStats(receivedAtMs, streaming);
    } else if (this.micPublishTimer === null) {
      this.micPublishTimer = setTimeout(() => this.publishMicStats(this.nowMs(), undefined), MIC_STATS_PUBLISH_INTERVAL_MS);
    }
    const { stats } = result;
    const packets = stats.packets;
    if (packets === 1 || packets % 100 === 0) {
      this.log({
        dir: 'RX',
        tag: 'MIC',
        label: 'MIC_PACKET',
        summary: `LC3 microphone packet #${packets} ${result.rawLength}B marker=0x${(result.marker ?? 0).toString(16)} seq=${result.seq ?? '-'} pcm=${result.pcmBytes}B total LC3=${stats.bytes}B PCM=${stats.pcmBytes}B`,
      });
    }
    if (
      result.pcmError !== null
      && (this.micLastPcmError !== result.pcmError || packets % 20 === 1)
    ) {
      this.log({
        dir: 'SYS',
        tag: 'MIC',
        label: 'MIC_DECODE_ERROR',
        summary: `LC3→PCM failed: ${result.pcmError}`,
      });
    }
    this.micLastPcmError = result.pcmError;
  }

  // ---- Incoming G2 messages --------------------------------------------

  handleG2Message(input: G2FeatureMessage): void {
    if (this.disposed) return;
    const { role, epoch, generation, link, message } = input;
    if (role !== 'g2_r') return;
    if (!this.host.isCurrentLink(role, epoch, generation, link.connection)) return;
    if (message.serviceId === G2Sid.UI_EVEN_AI) {
      this.handleEvenAiPacket(role, epoch, generation, link, message.payload);
    } else if (message.serviceId === G2Sid.UI_EVENHUB) {
      this.handleEvenHubPacket(role, epoch, generation, message.payload);
    }
  }

  /** A nonzero outer resultCode fails the waiter of that exact request now; no state changes. */
  handleG2Rejected(input: G2FeatureMessage): void {
    if (this.disposed) return;
    const { role, epoch, generation, link, message } = input;
    if (role !== 'g2_r') return;
    if (!this.host.isCurrentLink(role, epoch, generation, link.connection)) return;
    const text = `G2 svc=0x${message.serviceId.toString(16)} returned result code ${message.resultCode}`;
    try {
      if (message.serviceId === G2Sid.UI_EVEN_AI) {
        const packet = EvenAiProto.parse(message.payload);
        for (const waiter of this.aiWaiters.matching(role, epoch, generation, packet)) {
          waiter.settle(failOutcome('g2_result_code', text, false));
        }
      } else if (message.serviceId === G2Sid.UI_EVENHUB) {
        const event = EvenHubProto.parse(message.payload);
        for (const waiter of this.hubWaiters.matching(role, epoch, generation, event)) {
          waiter.settle(failOutcome('g2_result_code', text, false));
        }
      }
    } catch (error) {
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_REJECTED_PARSE_FAILED',
        summary: errorMessageOf(error),
      });
    }
  }

  private handleEvenAiPacket(
    role: ActiveRole,
    epoch: number,
    generation: number,
    link: ActiveLink,
    payload: Uint8Array,
  ): void {
    let packet: EvenAiPacket;
    try {
      packet = EvenAiProto.parse(payload);
    } catch (error) {
      this.reportFailure(
        'evenai_parse_failed',
        errorMessageOf(error),
        'EVENAI_PARSE_FAILED',
      );
      return;
    }
    if (
      packet.sessionId > 0
      && packet.sessionId !== this.sessionId
      && (packet.commandId === EvenAiCmd.CTRL
        || packet.commandId === EvenAiCmd.HEARTBEAT
        || packet.commandId === 161)
    ) {
      this.sessionId = packet.sessionId;
      this.update((state) => ({ ...state, sessionId: packet.sessionId }));
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_SESSION_SYNC',
        summary: `Adopted Even AI session ${packet.sessionId} from cmd=${packet.commandId} magic=${packet.magic}`,
      });
    }
    const waiters = this.aiWaiters.matching(role, epoch, generation, packet);
    this.log({
      dir: 'RX',
      tag: 'AI',
      label: `EVENAI_${commandName(packet.commandId)}_RX`,
      summary: summarizePacket(packet),
    });
    const effects = this.applyIncomingPacket(role, epoch, generation, link, packet);
    for (const waiter of waiters) waiter.settle(okOutcome(packet));
    for (const effect of effects) effect();
  }

  private applyIncomingPacket(
    role: ActiveRole,
    epoch: number,
    generation: number,
    link: ActiveLink,
    packet: EvenAiPacket,
  ): Array<() => void> {
    const effects: Array<() => void> = [];
    const nowText = this.clockText();
    if (packet.ctrl !== null) {
      const ctrl = packet.ctrl;
      if (ctrl.errorCode !== 0) {
        const message = `EvenAI ctrl error ${ctrl.errorCode}`;
        this.update((state) => ({ ...state, error: message }));
      }
      if (ctrl.status === EvenAiStatus.WAKE_UP) {
        if (!this.state().active) {
          effects.push(() => {
            this.startWakeSession(link, epoch, generation, ctrl.triggerSource);
          });
        }
      } else if (ctrl.status === EvenAiStatus.EXIT || ctrl.status === EvenAiStatus.STANDBY) {
        const reason = ctrl.status === EvenAiStatus.EXIT ? 'Ended from glasses' : 'Idle';
        effects.push(() => {
          const stop = this.finishEvenAi(reason, link, epoch, generation);
          if (stop !== null) {
            void stop.then((outcome) => {
              if (!outcome.ok) {
                this.log({
                  dir: 'SYS',
                  tag: 'AI',
                  label: 'EVENAI_AUDIO_STOP_FAILED',
                  summary: `${outcome.error.code}: ${outcome.error.message}`,
                });
              }
            });
          }
        });
      }
    }
    if (packet.vad !== null) {
      const vad = packet.vad;
      if (vad.errorCode !== 0) {
        const message = `EvenAI VAD error ${vad.errorCode}`;
        this.update((state) => ({ ...state, error: message }));
      }
      if (vad.vadStatus === EvenAiVad.START) {
        this.autoSpeechActive = false;
        this.autoSpeechBytes = 0;
        this.autoSilenceBytes = 0;
        if (this.state().active && this.options.providers?.mode === 'local' && !this.options.providers.speechDisabled) {
          this.vadCapture?.cancel();
          this.vadCapture = this.createSpeechCapture(this.timings.vadCaptureTimeoutMs, true);
          this.vadCapture.start();
          void this.vadCapture.pcm.catch(() => {});
        }
        this.update((state) => ({
          ...state,
          status: 'Voice detected (VAD start)',
          lastEvent: 'VAD_START',
        }));
        this.log({ dir: 'SYS', tag: 'AI', label: 'EVENAI_VAD', summary: 'VAD start — speak now' });
      } else if (vad.vadStatus === EvenAiVad.END) {
        this.update((state) => ({
          ...state,
          status: 'Voice input complete (VAD end)',
          lastEvent: 'VAD_END',
        }));
        this.log({
          dir: 'SYS',
          tag: 'AI',
          label: 'EVENAI_VAD',
          summary: 'VAD end — processing voice input',
        });
        if (this.state().active) {
          effects.push(() => {
            if (this.options.providers?.mode === 'local') {
              const capture = this.vadCapture;
              this.vadCapture = null;
              if (capture !== null) {
                capture.finish();
                void this.askQuestion(capture.pcm);
              }
            } else {
              void this.askMock("Hey Even, what's on my schedule today?");
            }
          });
        }
      } else if (vad.vadStatus === EvenAiVad.TIMEOUT) {
        this.vadCapture?.cancel();
        this.vadCapture = null;
        this.update((state) => ({
          ...state,
          status: 'Input timed out (VAD timeout)',
          lastEvent: 'VAD_TIMEOUT',
        }));
      }
    }
    if (packet.event !== null) {
      const event = packet.event;
      const name = evenAiEventLabel(event.event);
      this.update((state) => ({ ...state, lastEvent: name }));
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_EVENT',
        summary: `Even AI event: ${name} (err=${event.errorCode})`,
      });
      switch (event.event) {
        case EvenAiEventType.SKILL_ACTION_CONFIRM: {
          const skillAction = event.skillAction;
          const instanceId = skillAction?.skillInstanceId ?? 0;
          const actions = skillAction?.selectedActionIds ?? [];
          const skill = this.findSkill(instanceId);
          const actionText = actions
            .map((id) => skill?.actions.find(([actionId]) => actionId === id)?.[1] ?? `#${id}`)
            .join(',');
          this.upsertSkillAndEvent(
            skill,
            (view) => ({
              ...view,
              selectedActionIds: [...actions],
              active: false,
              updatedAt: nowText,
            }),
            `SKILL_ACTION_CONFIRM received #${instanceId} [${actionText}]`,
            true,
          );
          this.log({
            dir: 'SYS',
            tag: 'AI',
            label: 'EVENAI_SKILL_CONFIRM_RX',
            summary: `Skill confirm received #${instanceId} actions=${actions.join(',')} (${actionText})`,
          });
          break;
        }
        case EvenAiEventType.SKILL_ACTION_CONFIRM_TIMEOUT: {
          const instanceId = event.skillActionConfirmTimeout?.skillInstanceId ?? 0;
          const skill = this.findSkill(instanceId);
          this.upsertSkillAndEvent(
            skill,
            (view) => ({ ...view, active: false, updatedAt: nowText }),
            `SKILL_ACTION_CONFIRM_TIMEOUT received #${instanceId}`,
            true,
          );
          this.log({
            dir: 'SYS',
            tag: 'AI',
            label: 'EVENAI_SKILL_TIMEOUT_RX',
            summary: `Skill confirm timeout received #${instanceId}`,
          });
          break;
        }
        case EvenAiEventType.SKILL_ACTION_CANCEL: {
          const instanceId = event.skillActionCancel?.skillInstanceId ?? 0;
          const skill = this.findSkill(instanceId);
          this.upsertSkillAndEvent(
            skill,
            (view) => ({ ...view, active: false, updatedAt: nowText }),
            `SKILL_ACTION_CANCEL received #${instanceId}`,
            true,
          );
          this.log({
            dir: 'SYS',
            tag: 'AI',
            label: 'EVENAI_SKILL_CANCEL_RX',
            summary: `Skill cancel received #${instanceId}`,
          });
          break;
        }
        case EvenAiEventType.SUGGESTION_CONFIRM: {
          const suggestionId = event.suggestionConfirm?.suggestionId ?? 0;
          this.update((state) => ({
            ...state,
            lastSuggestionId: suggestionId,
            skillEvent: `SUGGESTION_CONFIRM received #${suggestionId}`,
          }));
          this.log({
            dir: 'SYS',
            tag: 'AI',
            label: 'EVENAI_SUGGESTION_CONFIRM_RX',
            summary: `Suggestion confirm received suggestionId=${suggestionId}`,
          });
          break;
        }
        case EvenAiEventType.STREAM_COMPLETE:
          this.update((state) => ({ ...state, status: 'Idle (response complete)' }));
          break;
        case EvenAiEventType.HOME_REQUEST: {
          if (this.state().active && this.askController === null) {
            effects.push(() => {
              if (!this.state().active || this.askController !== null) return;
              const sessionId = packet.sessionId > 0 ? packet.sessionId : this.sessionId;
              void this.sendHomeInternal(link, epoch, generation, sessionId).then((outcome) => {
                if (outcome.ok) {
                  this.log({
                    dir: 'SYS',
                    tag: 'AI',
                    label: 'EVENAI_HOME',
                    summary: 'EvenAI home screen response sent',
                  });
                } else {
                  this.log({
                    dir: 'SYS',
                    tag: 'AI',
                    label: 'EVENAI_HOME_FAILED',
                    summary: `${outcome.error.code}: ${outcome.error.message}`,
                  });
                }
              });
            });
          }
          break;
        }
        default:
          break;
      }
    }
    if (packet.prompt !== null) {
      const label = promptErrorLabel(packet.prompt.promptType);
      this.update((state) => ({ ...state, error: label, status: label }));
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_PROMPT',
        summary: `Even AI prompt type=${packet.prompt.promptType} error=${label}`,
      });
    }
    if (packet.reply !== null) {
      const reply = packet.reply;
      if (this.askController !== null && reply.turnId > this.suppressedPeerTurn) {
        this.suppressedPeerTurn = reply.turnId;
      }
      const locallyOwned = this.askController !== null || (reply.turnId > 0n
        && (reply.turnId <= this.turnId || reply.turnId <= this.suppressedPeerTurn));
      if (!locallyOwned && reply.errorCode !== 0) {
        const message = `EvenAI reply error ${reply.errorCode}`;
        this.update((state) => ({ ...state, error: message }));
      }
      if (!locallyOwned && reply.text.length > 0) {
        this.update((state) => {
          const newTurn = state.lastReplyTurnId === null || state.lastReplyTurnId !== reply.turnId;
          const nextAnswer =
            reply.cmdCnt === 0 || newTurn
              ? reply.text
              : `${state.lastAnswer ?? ''}${reply.text}`;
          return {
            ...state,
            lastAnswer: nextAnswer,
            lastReplyTurnId: reply.turnId,
            status: reply.fTextEnd !== 0 ? 'Idle (response complete)' : 'Streaming response',
          };
        });
      } else if (!locallyOwned && reply.fTextEnd !== 0) {
        this.update((state) => ({
          ...state,
          lastReplyTurnId: reply.turnId,
          status: 'Idle (response complete)',
        }));
      }
    }
    if (packet.ask !== null && packet.ask.text.length > 0) {
      const question = packet.ask.text;
      this.update((state) => ({ ...state, lastQuestion: question }));
    }
    if (packet.skill !== null) {
      const view = skillViewFromInfo(packet.skill, nowText);
      this.update((state) => {
        const { skills, merged } = upsertSkill(state.skills, view);
        return {
          ...state,
          skills,
          selectedSkill: merged,
          status: `Skill UI: ${merged.skillName} (#${merged.instanceId})`,
        };
      });
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_SKILL_INFO',
        summary: `SKILL_INFO #${packet.skill.skillInstanceId} ${EvenAiSkill.name(packet.skill.skillId)} textLen=${packet.skill.text.length} items=${packet.skill.itemListUi?.textList?.items.length ?? 0} fTextEnd=${packet.skill.fTextEnd}`,
      });
    }
    if (packet.history !== null) {
      this.applyIncomingHistory(role, epoch, generation, link, packet, effects);
    }
    if (packet.commandId === EvenAiCmd.AGENT_MENU_REQUEST || packet.agentMenuReq) {
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_AGENT_MENU_REQUEST',
        summary: 'EvenAI agent menu request received → sending demo agent menu',
      });
      effects.push(() => {
        void this.sendAgentMenuInternal(link, epoch, generation).then((outcome) => {
          if (!outcome.ok) {
            this.log({
              dir: 'SYS',
              tag: 'AI',
              label: 'EVENAI_AGENT_MENU_FAILED',
              summary: `${outcome.error.code}: ${outcome.error.message}`,
            });
          }
        });
      });
    }
    if (packet.agentMenu !== null && packet.commandId !== EvenAiCmd.AGENT_MENU_REQUEST) {
      const menu = packet.agentMenu;
      const items = menu.items.map((item) => ({ agentId: item.agentId, name: item.name }));
      const current = items.find((item) => item.agentId === menu.currentAgentId)?.name ?? null;
      this.update((state) => ({
        ...state,
        agents: items.map((item) => item.name),
        agentItems: items,
        currentAgent: current,
        status: `Agent menu: ${items.length}`,
      }));
    }
    if (packet.agentSwitchReq !== null) {
      const request = packet.agentSwitchReq;
      effects.push(() => {
        void this.sendAgentSwitchResponse(
          link,
          epoch,
          generation,
          request.requestId,
          request.agentId,
          packet.sessionId,
        );
      });
    }
    if (packet.agentSwitchRsp !== null) {
      const response = packet.agentSwitchRsp;
      const pending = this.pendingAgentSwitch;
      const matches =
        pending !== null
        && pending.requestId === response.requestId
        && pending.role === role
        && pending.epoch === epoch
        && pending.generation === generation
        && (packet.sessionId === pending.sessionId
          || packet.sessionId === 0
          || pending.sessionId === 0);
      if (matches) {
        if (response.result !== 0) {
          this.update((state) => ({
            ...state,
            error: `Agent switch failed result=${response.result}`,
          }));
        } else {
          const matched = this.state().agentItems.find(
            (item) => item.agentId === response.currentAgentId,
          );
          if (matched !== undefined) {
            this.update((state) => ({ ...state, currentAgent: matched.name }));
          }
        }
      } else {
        this.log({
          dir: 'SYS',
          tag: 'AI',
          label: 'EVENAI_AGENT_UNMATCHED',
          summary: `Ignored unmatched agent switch response requestId=${response.requestId} result=${response.result}`,
        });
      }
    }
    if (packet.agentSwitchInfo !== null) {
      const info = packet.agentSwitchInfo;
      this.update((state) => ({
        ...state,
        currentAgent: info.primaryText,
        status: `Agent: ${info.primaryText}`,
      }));
    }
    if (packet.commError !== null && packet.commError !== 0) {
      this.update((state) => ({
        ...state,
        error: `EvenAI response error ${packet.commError}`,
      }));
    }
    if (packet.heartbeat !== null) {
      const heartbeat = packet.heartbeat;
      this.update((state) => ({
        ...state,
        lastEvent: `HEARTBEAT ${heartbeat.hbCnt}`,
      }));
      if (heartbeat.errorCode !== 0) {
        this.update((state) => ({
          ...state,
          error: `EvenAI heartbeat error ${heartbeat.errorCode}`,
        }));
      }
    }
    if (packet.config !== null) {
      const voiceEnabled = packet.config.voiceSwitch !== 1;
      this.update((state) => ({ ...state, voiceEnabled }));
    }
    if (packet.analyseError !== null && packet.analyseError !== 0) {
      this.update((state) => ({
        ...state,
        error: `EvenAI analyse error ${packet.analyseError}`,
      }));
    }
    return effects;
  }

  private applyIncomingHistory(
    role: ActiveRole,
    epoch: number,
    generation: number,
    link: ActiveLink,
    packet: EvenAiPacket,
    effects: Array<() => void>,
  ): void {
    const history = packet.history;
    if (history === null) return;
    switch (history.packetType) {
      case EvenAiHistoryPacketType.PAGE_REQUEST: {
        const request = history.pageRequest ?? {
          requestId: 0,
          direction: 0,
          anchorId: 0n,
          maxRecords: 0,
        };
        this.log({
          dir: 'SYS',
          tag: 'AI',
          label: 'EVENAI_HISTORY_PAGE_REQUEST',
          summary: `Glasses HISTORY request received: requestId=${request.requestId} direction=${request.direction} anchor=${request.anchorId.toString()} max=${request.maxRecords} → responding with local history`,
        });
        this.update((state) => ({
          ...state,
          historyStatus: `Glasses page request received (dir=${request.direction})`,
          lastHistoryRequestId: request.requestId,
        }));
        effects.push(() => {
          void this.serveHistoryPageForDevice(link, epoch, generation, request, packet.sessionId);
        });
        break;
      }
      case EvenAiHistoryPacketType.PAGE_ITEM: {
        const item = history.pageItem;
        if (item === null) break;
        const pending = this.pendingHistory.get(item.requestId);
        const matches =
          pending !== undefined
          && pending.direction === item.direction
          && pending.role === role
          && pending.epoch === epoch
          && pending.generation === generation
          && (packet.sessionId === pending.sessionId
            || packet.sessionId === 0
            || pending.sessionId === 0);
        if (!matches) {
          this.log({
            dir: 'SYS',
            tag: 'AI',
            label: 'EVENAI_HISTORY_UNMATCHED',
            summary: `Ignored unmatched history page item requestId=${item.requestId} direction=${item.direction}`,
          });
          break;
        }
        const view: EvenAiHistoryRecordView | null =
          item.record === null
            ? null
            : historyRecordViewFromProtocol(
                item.record,
                item.direction,
                item.topic,
                this.offsetAt(this.nowMs()),
              );
        this.update((state) => ({
          ...state,
          historyRecords:
            view === null ? state.historyRecords : mergeHistoryRecord(state.historyRecords, view),
          historyStatus: `Page item received #${item.itemIndex} (requestId=${item.requestId})`,
        }));
        this.log({
          dir: 'SYS',
          tag: 'AI',
          label: 'EVENAI_HISTORY_ITEM',
          summary: `HISTORY_PAGE_ITEM requestId=${item.requestId} dir=${item.direction} idx=${item.itemIndex} askLen=${item.record?.ask?.text.length ?? 0} replyLen=${item.record?.reply?.text.length ?? 0}`,
        });
        break;
      }
      case EvenAiHistoryPacketType.PAGE_END: {
        const end = history.pageEnd;
        if (end === null) break;
        const pending = this.pendingHistory.get(end.requestId);
        const matches =
          pending !== undefined
          && pending.direction === end.direction
          && pending.role === role
          && pending.epoch === epoch
          && pending.generation === generation
          && (packet.sessionId === pending.sessionId
            || packet.sessionId === 0
            || pending.sessionId === 0);
        if (!matches) {
          this.log({
            dir: 'SYS',
            tag: 'AI',
            label: 'EVENAI_HISTORY_UNMATCHED',
            summary: `Ignored unmatched history page end requestId=${end.requestId} direction=${end.direction}`,
          });
          break;
        }
        const pageInfo = `requestId=${end.requestId} dir=${end.direction} items=${end.itemCount} older=${end.hasOlder} newer=${end.hasNewer}`;
        if (end.status !== EvenAiHistoryStatus.OK) {
          this.update((state) => ({
            ...state,
            historyStatus: `Complete with error: ${end.itemCount} items (status=${end.status}, older=${end.hasOlder}, newer=${end.hasNewer})`,
            historyPageInfo: pageInfo,
            error: `EvenAI history error status=${end.status}`,
          }));
        } else {
          this.update((state) => ({
            ...state,
            historyStatus: `Complete: ${end.itemCount} items (status=${end.status}, older=${end.hasOlder}, newer=${end.hasNewer})`,
            historyPageInfo: pageInfo,
          }));
        }
        this.log({
          dir: 'SYS',
          tag: 'AI',
          label: 'EVENAI_HISTORY_END',
          summary: `HISTORY_PAGE_END requestId=${end.requestId} direction=${end.direction} status=${end.status} items=${end.itemCount} hasOlder=${end.hasOlder} hasNewer=${end.hasNewer}`,
        });
        break;
      }
      default:
        this.log({
          dir: 'SYS',
          tag: 'AI',
          label: 'EVENAI_HISTORY_UNKNOWN',
          summary: `HISTORY UNKNOWN packet type=${history.packetType} bytes=${packet.raw.length}`,
        });
        break;
    }
    if (history.deleteRecord !== null) {
      const deleted = history.deleteRecord;
      this.localHistory = this.localHistory.filter(
        (record) => !(record.createdAtUtcS === deleted.createdAtUtcS && record.replyId === deleted.id),
      );
      this.update((state) => ({
        ...state,
        historyRecords: state.historyRecords.filter(
          (record) =>
            !(record.createdAtUtcS === deleted.createdAtUtcS && record.replyId === deleted.id),
        ),
        historyStatus: `Record deleted id=${deleted.id.toString()} @${deleted.createdAtUtcS.toString()}`,
      }));
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_HISTORY_DELETE_RECORD',
        summary: `HISTORY deleteRecord id=${deleted.id.toString()} createdAt=${deleted.createdAtUtcS.toString()}`,
      });
    }
    if (history.deleteTopic !== null) {
      const deleted = history.deleteTopic;
      this.localHistory = this.localHistory.filter(
        (record) =>
          !(record.createdAtUtcS >= deleted.startAtUtcS && record.createdAtUtcS <= deleted.endAtUtcS),
      );
      this.update((state) => ({
        ...state,
        historyRecords: state.historyRecords.filter(
          (record) =>
            !(record.createdAtUtcS >= deleted.startAtUtcS && record.createdAtUtcS <= deleted.endAtUtcS),
        ),
        historyStatus: `Topic deleted topic=${deleted.topicId.toString()} (${deleted.recordCount})`,
      }));
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_HISTORY_DELETE_TOPIC',
        summary: `HISTORY deleteTopic topic=${deleted.topicId.toString()} count=${deleted.recordCount}`,
      });
    }
    if (history.errorCode !== 0) {
      this.update((state) => ({
        ...state,
        historyStatus: `HISTORY error code=${history.errorCode}`,
      }));
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_HISTORY_ERROR',
        summary: `HISTORY error code=${history.errorCode}`,
      });
    }
  }

  private async sendAgentSwitchResponse(
    link: ActiveLink,
    epoch: number,
    generation: number,
    requestId: number,
    agentId: number,
    packetSessionId: number,
  ): Promise<void> {
    if (this.disposed) return;
    const currentCheck = (): boolean =>
      !this.disposed
      && this.host.isCurrentLink(link.role, epoch, generation, link.connection);
    if (!currentCheck()) return;
    const sessionId = packetSessionId > 0 ? packetSessionId : this.sessionId;
    const state = this.state();
    const agentName =
      state.agentItems.find((item) => item.agentId === agentId)?.name ?? `Agent ${agentId}`;
    try {
      const responseMagic = this.link.fireAndForgetMagic();
      const responsePayload = EvenAiProto.agentSwitchResponse(responseMagic, sessionId, {
        requestId,
        result: 0,
        revision: 1,
        currentAgentId: agentId,
      });
      const responseOutcome = await this.sendEvenAiPayload(
        link,
        epoch,
        generation,
        responsePayload,
        'AI_AGENT_RSP',
        `EvenAI AGENT_SWITCH_RESPONSE requestId=${requestId} agent=${agentId} session=${sessionId} magic=${responseMagic}`,
        false,
      );
      if (!responseOutcome.ok) {
        this.reportFailure(
          responseOutcome.error.code,
          responseOutcome.error.message,
          'EVENAI_AGENT_SWITCH_FAILED',
        );
        return;
      }
      await this.sleep(this.timings.agentSwitchInfoDelayMs, this.life.signal);
      if (!currentCheck()) return;
      const infoMagic = this.link.fireAndForgetMagic();
      const infoPayload = EvenAiProto.agentSwitchInfo(infoMagic, sessionId, {
        id: BigInt(agentId),
        primaryText: agentName,
        secondaryText: 'Switched to demo agent',
        anchorId: 0n,
      });
      const infoOutcome = await this.sendEvenAiPayload(
        link,
        epoch,
        generation,
        infoPayload,
        'AI_AGENT_INFO',
        `EvenAI AGENT_SWITCH_INFO agent=${agentId} session=${sessionId} magic=${infoMagic}`,
        false,
      );
      if (!infoOutcome.ok) {
        this.reportFailure(
          infoOutcome.error.code,
          infoOutcome.error.message,
          'EVENAI_AGENT_SWITCH_FAILED',
        );
        return;
      }
      this.update((state) => ({
        ...state,
        currentAgent: agentName,
        status: `Agent switched: ${agentName}`,
      }));
      this.log({
        dir: 'SYS',
        tag: 'AI',
        label: 'EVENAI_AGENT_SWITCHED',
        summary: `Agent switch response: ${agentId} → ${agentName}`,
      });
    } catch (error) {
      this.reportFailure(
        errorCodeOf(error, 'evenai_agent_switch_failed'),
        errorMessageOf(error),
        'EVENAI_AGENT_SWITCH_FAILED',
      );
    }
  }

  private handleEvenHubPacket(
    role: ActiveRole,
    epoch: number,
    generation: number,
    payload: Uint8Array,
  ): void {
    let event: EvenHubEvent;
    try {
      event = EvenHubProto.parse(payload);
    } catch (error) {
      this.log({
        dir: 'SYS',
        tag: 'HUB',
        label: 'EVENHUB_PARSE_FAILED',
        summary: errorMessageOf(error),
      });
      return;
    }
    const waiters = this.hubWaiters.matching(role, epoch, generation, event);
    const isAck = event.responseField === 4 || event.responseField === 19;
    if (isAck && waiters.length === 0) {
      this.log({
        dir: 'SYS',
        tag: 'HUB',
        label: 'EVENHUB_ACK_UNMATCHED',
        summary: `Ignored EvenHub ack field=${event.responseField} magic=${event.magic}: no live operation`,
      });
      return;
    }
    if (event.responseField === 19) {
      const enabled = event.audioEnabled === 1;
      if (enabled) {
        this.update((state) => ({
          ...state,
          status:
            !state.active
            || state.status.startsWith('Invoked')
            || state.status.startsWith('Listening')
              ? 'Waiting for microphone data'
              : state.status,
          mic: { ...state.mic, armed: true },
        }));
        this.log({
          dir: 'SYS',
          tag: 'HUB',
          label: 'EVENHUB_AUDIO_ENABLED',
          summary: 'Microphone stream enabled (AudioCtrRes stat=1)',
        });
      } else {
        this.micStops += 1;
        this.update((state) => ({
          ...state,
          mic: { ...state.mic, armed: false, streaming: false },
        }));
        this.log({
          dir: 'SYS',
          tag: 'HUB',
          label: 'EVENHUB_AUDIO_REJECTED',
          summary: `Microphone stream disabled/rejected (AudioCtrRes stat=${event.audioEnabled ?? '-'})`,
        });
      }
    } else if (event.responseField === 4) {
      if (event.isSuccess) {
        this.update((state) => ({ ...state, pageOpen: true }));
        this.log({
          dir: 'SYS',
          tag: 'HUB',
          label: 'EVENHUB_PAGE_ACK',
          summary: `EvenHub create page ok (magic=${event.magic})`,
        });
      } else {
        this.update((state) => ({
          ...state,
          pageOpen: false,
          error: `EvenHub create page error code ${event.responseError ?? '?'}`,
        }));
        this.log({
          dir: 'SYS',
          tag: 'HUB',
          label: 'EVENHUB_PAGE_ERROR',
          summary: `EvenHub create page failed magic=${event.magic} code=${event.responseError ?? '?'}`,
        });
      }
    } else if (
      event.sysEvent !== null
      || event.listEvent !== null
      || event.textEvent !== null
    ) {
      const description = EvenHubProto.describeEvent(event);
      if (description !== null && this.state().active) {
        this.update((state) => ({ ...state, lastEvent: description }));
      }
    }
    for (const waiter of waiters) waiter.settle(okOutcome(event));
  }
}
