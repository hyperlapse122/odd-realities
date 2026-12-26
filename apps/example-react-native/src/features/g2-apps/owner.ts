import { dashboardOptions, languageOptions, settingLabel } from '../tools/setting-options';
import { runInference, transcribeG2Pcm, type ExampleProviders } from '../local-providers';
import {
  AudioReportProto,
  ConversateProto,
  DashboardExtLayout,
  DashboardExtProto,
  DashboardProto,
  decodeUtf8,
  GlassesCaseProto,
  EvenHubCmd,
  EvenHubImage,
  EvenHubProto,
  G2Package,
  G2Sid,
  formatInt64,
  HealthProto,
  MenuProto,
  ModuleConfigProto,
  NavigationProto,
  NotificationProto,
  NoteProto,
  OnboardingProto,
  QuicklistProto,
  RingRelayProto,
  SyncInfoProto,
  TelepromptProto,
  TerminalProto,
  TranscribeProto,
  TranslateProto,
  type AudioReportPacket,
  type ConversatePacket,
  type DashboardExtPacket,
  type DashboardPacket,
  type EvenHubEvent,
  type EvenHubImageTile,
  type G2Message,
  type AppIds,
  type Int64,
  type MenuPacket,
  type ModuleConfig,
  type NotePacket,
  type NotificationPacket,
  type OnboardingPacket,
  type QuicklistPacket,
  type RelayPacket,
  type TelepromptPacket,
  type TerminalPacket,
  type TranscribePacket,
  type TranslatePacket,
} from '@hyperlapse122/odd-realities-protocol';

import {
  featureState,
  publishFeatureState,
  withFeatureState,
  type G2FeatureMessage,
  type G2FeatureOwner,
  type ActiveLink,
  type SessionHost,
  type G2Link,
  type ActiveRole,
  type CompanionSnapshot,
  bytesToHex,
  failOutcome,
  okOutcome,
  ResponseWaiterSet,
  type ResponseWaiterEntry,
  type WaiterHandle,
  deviceClock,
  type DeviceTimer,
} from '@hyperlapse122/odd-realities-react-native/session';
import type { Outcome } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  G2AppsLocalEngine,
  LocalCapacityError,
  MAX_NOTE_BODY_CHARS,
  noteIdBytes,
  sanitizePersistableText,
  type G2AppsDataStore,
} from './local-engine';
import {
  argbPreviewPngDataUri,
  evenHubPageTilesForImage,
  normalizeRawImage,
  scaleRawImageToFit,
  type RawImageInput,
} from './png';
import {
  buildAudioReportStartPacket,
  buildAudioReportStopPacket,
  buildConversatePrepNoteListPacket,
  buildConversatePrepNotePackets,
  buildConversateStartPackets,
  CONVERSATE_SETTINGS,
  buildDashboardAutoClosePacket,
  buildDashboardDemoPackets,
  buildDashboardExtDataPacket,
  buildDashboardExtInfoRequest,
  buildDashboardExtLayoutFile,
  buildDashboardExtUpgradeRequest,
  buildDashboardExtWidgetCtxResponse,
  buildEvenHubMenuPacket,
  buildHealthMetricUi,
  buildHealthSnapshotPackets,
  buildLanguageIndexPacket,
  buildLocalNoteFromDraft,
  buildMenuInfoPacket,
  buildNavigationInfoPacket,
  buildNavigationStartPackets,
  buildNavigationTickPackets,
  buildNoteCommResp,
  buildNoteDetailMetaPacket,
  buildNoteDraftAsrPacket,
  buildNoteListPackets,
  buildNoteModifiedListPacket,
  buildNotePagePacket,
  buildOnboardingPacket,
  buildQuicklistAddPacket,
  buildQuicklistCommResp,
  buildQuicklistFullSyncPacket,
  buildQuicklistItemPacket,
  buildSyncInfoRequestPacket,
  buildTelepromptControlPacket,
  buildTelepromptFileListPacket,
  buildTelepromptPagePacket,
  buildTelepromptStartPackets,
  buildTerminalAskPackets,
  buildTerminalOpenPacket,
  buildTranscribeStartPackets,
  buildTranslateControlPacket,
  buildTranslateModePacket,
  buildTranslateResultPacket,
  evenHubImageCreatePacket,
  evenHubImageFragmentPacket,
  evenHubImageRebuildPacket,
  parseNavigationResponse,
  quicklistWireUid,
  type NavigationResponse,
} from './packets';
import {
  cancelledOp,
  confirmedOp,
  createEmptyG2AppsState,
  failedOp,
  pendingOp,
  sentOp,
  type AppsConfirmation,
  type AppsOpState,
  type G2AppsState,
} from './types';

const G2_APPS_KEY = 'g2-apps' as const;

export interface G2AppsOwnerOptions {
  readonly providers?: ExampleProviders;
  readonly captureG2Pcm?: (signal: AbortSignal) => Promise<Uint8Array>;
  readonly locale?: string;
  readonly store?: G2AppsDataStore;
  readonly engine?: G2AppsLocalEngine;
  readonly evenHubTimeoutMs?: number;
  readonly dashboardExtTimeoutMs?: number;
  readonly audioReportTimeoutMs?: number;
  readonly appTimeoutMs?: number;
  readonly retryAttempts?: number;
  readonly imageFragmentDelayMs?: number;
  readonly evenHubHeartbeatMs?: number;
  readonly navigationTickMs?: number;
  /** Multiplies the Translate and Conversate stream delays (Kotlin's 900/600/80/500/3000 ms). */
  readonly streamTimeScale?: number;
  readonly telepromptHeartbeatMs?: number;
  readonly maxImageBytes?: number;
}

type OpSectionKey =
  | 'translate'
  | 'note'
  | 'quicklist'
  | 'teleprompt'
  | 'transcribe'
  | 'conversate'
  | 'navigation'
  | 'terminal'
  | 'dashboard'
  | 'evenHub'
  | 'health'
  | 'audioReport'
  | 'syncInfo'
  | 'menu'
  | 'onboarding'
  | 'fileService';

type AppInboundKind =
  | 'translate'
  | 'audio'
  | 'note'
  | 'quicklist'
  | 'teleprompt'
  | 'transcribe'
  | 'conversate'
  | 'navigation'
  | 'terminal'
  | 'dashboard'
  | 'evenhub'
  | 'health'
  | 'sync-info'
  | 'module-config'
  | 'menu'
  | 'onboarding'
  | 'glasses-case'
  | 'ring-relay'
  | 'notification'
  | 'dashboard-ext';

type AppInbound =
  | { readonly kind: 'translate'; readonly magic: number; readonly packet: TranslatePacket }
  | { readonly kind: 'audio'; readonly magic: number; readonly packet: AudioReportPacket }
  | { readonly kind: 'note'; readonly magic: number; readonly packet: NotePacket }
  | { readonly kind: 'quicklist'; readonly magic: number; readonly packet: QuicklistPacket }
  | { readonly kind: 'teleprompt'; readonly magic: number; readonly packet: TelepromptPacket }
  | { readonly kind: 'transcribe'; readonly magic: number; readonly packet: TranscribePacket }
  | { readonly kind: 'conversate'; readonly magic: number; readonly packet: ConversatePacket }
  | { readonly kind: 'navigation'; readonly magic: number; readonly packet: NavigationResponse }
  | { readonly kind: 'terminal'; readonly magic: number; readonly packet: TerminalPacket }
  | { readonly kind: 'dashboard'; readonly magic: number; readonly packet: DashboardPacket }
  | { readonly kind: 'evenhub'; readonly magic: number; readonly packet: EvenHubEvent }
  | { readonly kind: 'health'; readonly magic: number; readonly packet: ReturnType<typeof HealthProto.parse> }
  | { readonly kind: 'sync-info'; readonly magic: number; readonly cmd: number; readonly ids: AppIds | null }
  | { readonly kind: 'module-config'; readonly magic: number; readonly packet: ModuleConfig }
  | { readonly kind: 'menu'; readonly magic: number; readonly packet: MenuPacket }
  | { readonly kind: 'onboarding'; readonly magic: number; readonly packet: OnboardingPacket }
  | { readonly kind: 'glasses-case'; readonly magic: number; readonly packet: ReturnType<typeof GlassesCaseProto.parse> }
  | { readonly kind: 'ring-relay'; readonly magic: number; readonly packet: RelayPacket }
  | { readonly kind: 'notification'; readonly magic: number; readonly packet: NotificationPacket }
  | { readonly kind: 'dashboard-ext'; readonly magic: number; readonly packet: DashboardExtPacket }
  /** A frame the glasses answered with a nonzero outer resultCode; it fails the waiter for its service and magic. */
  | { readonly kind: 'rejected'; readonly target: AppInboundKind; readonly magic: number; readonly resultCode: number };

interface AppWaiterTag {
  readonly kind: AppInboundKind;
  readonly magic: number;
  readonly label: string;
  readonly expectedCmd?: number;
  readonly expectedField?: number;
  readonly expectedSessionId?: number;
  readonly expectedFragmentIndex?: number;
  readonly expectedTotalSize?: number;
}

class OperationToken {
  cancelled = false;
  private readonly controller = new AbortController();
  private readonly listeners = new Set<() => void>();

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.controller.abort();
    for (const listener of [...this.listeners]) listener();
    this.listeners.clear();
  }

  onCancel(listener: () => void): () => void {
    if (this.cancelled) {
      listener();
      return () => {};
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

interface OpContext {
  readonly token: OperationToken;
  readonly record: ActiveLink;
  readonly role: 'g2_r';
  readonly epoch: number;
  readonly generation: number;
}

/**
 * One DashboardExt layout upload. A device push that beats its waiter is kept only in the
 * phase where the device may legitimately send it: TRANSMIT_START once the upgrade request
 * is on the wire, UPDATE_SUCCESS once the final fragment is.
 */
interface DashboardExtUpload {
  readonly generation: number;
  phase: 'preparing' | 'awaiting-start' | 'fragments' | 'awaiting-success';
  readonly early: Map<number, DashboardExtPacket>;
}

interface EvenHubImageState {
  readonly title: string;
  readonly tiles: readonly EvenHubImageTile[];
  readonly previewWidth: number;
  readonly previewHeight: number;
  readonly previewPng: Uint8Array;
  readonly previewDataUri: string;
}

function errorMessageOfText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleepMs(ms: number, token: OperationToken): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!token.cancelled);
  return new Promise<boolean>((resolve) => {
    if (token.cancelled) {
      resolve(false);
      return;
    }
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      deviceClock.clearTimeout(timer);
      unsubscribe();
      resolve(value);
    };
    const timer = deviceClock.setTimeout(() => finish(!token.cancelled), ms);
    const unsubscribe = token.onCancel(() => finish(false));
  });
}

function retryable(code: string): boolean {
  return code === 'timeout' || code === 'disconnected' || code === 'replaced' || code === 'operation_busy';
}

function awaitWriteFailure(code: string, message: string): Outcome<never> {
  return failOutcome(code, message, retryable(code));
}

function isSectionKey(key: keyof G2AppsState): key is OpSectionKey {
  return key !== 'revision' && key !== 'local' && key !== 'lastError';
}

function patchFailure(
  state: G2AppsState,
  section: OpSectionKey,
  op: AppsOpState,
  statusText: string,
): G2AppsState {
  const error = op.error ?? 'Unknown error';
  switch (section) {
    case 'translate':
      return { ...state, translate: { ...state.translate, status: statusText, lastError: error, op } };
    case 'note':
      return { ...state, note: { ...state.note, status: statusText, error, op } };
    case 'quicklist':
      return { ...state, quicklist: { ...state.quicklist, status: statusText, error, op } };
    case 'teleprompt':
      return { ...state, teleprompt: { ...state.teleprompt, status: statusText, error, op } };
    case 'transcribe':
      return { ...state, transcribe: { ...state.transcribe, status: statusText, error, op } };
    case 'conversate':
      return { ...state, conversate: { ...state.conversate, status: statusText, error, op } };
    case 'navigation':
      return { ...state, navigation: { ...state.navigation, status: statusText, active: false, error, op } };
    case 'terminal':
      return { ...state, terminal: { ...state.terminal, status: statusText, error, op } };
    case 'dashboard':
      return { ...state, dashboard: { ...state.dashboard, status: statusText, error, op } };
    case 'evenHub':
      return { ...state, evenHub: { ...state.evenHub, error, op } };
    case 'health':
      return { ...state, health: { ...state.health, error, op } };
    case 'audioReport':
      return { ...state, audioReport: { ...state.audioReport, status: statusText, error, op } };
    case 'syncInfo':
      return { ...state, syncInfo: { ...state.syncInfo, status: statusText, error, op } };
    case 'menu':
      return { ...state, menu: { ...state.menu, status: statusText, error, op } };
    case 'onboarding':
      return { ...state, onboarding: { ...state.onboarding, status: statusText, error, op } };
    case 'fileService':
      return { ...state, fileService: { ...state.fileService, status: statusText, lastError: error, op } };
  }
}

type InboundOf<K extends AppInboundKind> = Extract<AppInbound, { kind: K }>;

/** A reply settles a waiter only with the request magic and the reply field naming the sent command. */
/** How long a started glasses app may take to report itself open. */
const APP_OPEN_TIMEOUT_MS = 3000;
/**
 * The firmware shows its Conversate loading page for about 2 s, drops the transcript that arrives
 * before it ends, and does not report the end.
 */
const CONVERSATE_LOADING_MS = 2100;
/**
 * The firmware closes its navigation page about 4 s after an arrival, also when a new navigation
 * has started by then.
 */
const ARRIVAL_PAGE_MS = 5000;
interface SequenceCommand {
  readonly serviceId: number;
  readonly payload: Uint8Array;
  readonly txLabel: string;
  readonly summary: string;
}
/** How long the glasses may take to turn to a terminal session; they need about 50 ms. */
const TERMINAL_SESSION_SHOWN_MS = 2000;
/** The glasses close a terminal after 20 s without a message. */
const TERMINAL_HEARTBEAT_MS = 5000;

function replyTo<K extends AppInboundKind>(
  kind: K,
  namesSentCommand: (event: InboundOf<K>) => boolean,
): (event: AppInbound, magic: number) => boolean {
  return (event, magic) =>
    event.kind === kind && event.magic === magic && namesSentCommand(event as InboundOf<K>);
}

/**
 * G2 Apps transport owner. It owns G2 app protocol sequencing, scoped ACK/response
 * waiters, retries/timeouts, bounded per-role queue usage, cancellation/reconnect/dispose,
 * immutable 'g2-apps' snapshot publication, and redacted logs. Local app domain data
 * lives in G2AppsLocalEngine and is never treated as device success.
 */
export class G2AppsOwner implements G2FeatureOwner {
  readonly engine: G2AppsLocalEngine;
  private readonly host: SessionHost;
  /** Magics for writes no waiter answers; awaited requests reserve theirs with `g2Link.withMagic`. */
  private readonly fireAndForgetMagic: () => number;
  private readonly appWaiters: ResponseWaiterSet<AppInbound, AppWaiterTag>;
  private readonly evenHubWaiters: ResponseWaiterSet<AppInbound, AppWaiterTag>;
  private readonly dashboardExtWaiters: ResponseWaiterSet<AppInbound, AppWaiterTag>;
  private readonly audioWaiters: ResponseWaiterSet<AppInbound, AppWaiterTag>;
  private readonly tokens = new Set<OperationToken>();
  private readonly options: Required<Pick<
    G2AppsOwnerOptions,
    'retryAttempts' | 'imageFragmentDelayMs' | 'evenHubHeartbeatMs' | 'navigationTickMs' | 'telepromptHeartbeatMs' | 'maxImageBytes' | 'streamTimeScale'
  >>;
  private readonly g2Link: G2Link;
  private currentImage: EvenHubImageState | null = null;
  private dashboardExtUpload: DashboardExtUpload | null = null;
  private imageToken: OperationToken | null = null;
  private imageSessionSeq = 0;
  private terminalSeq = 0;
  private terminalSessionId = 0;
  private terminalContentId = 1;
  private terminalHeartbeat: OperationToken | null = null;
  /** The session the glasses last said they show, and who waits for it. */
  private terminalShown: { sessionId: number | null; readonly waiting: Set<OperationToken> } = { sessionId: null, waiting: new Set() };
  private telepromptSession: { readonly token: OperationToken; readonly fileId: string } | null = null;
  private navigationSession: { readonly token: OperationToken } | null = null;
  /** The arrival page the glasses still show; cancelled when they close it. */
  private arrivalPage: OperationToken | null = null;
  private transcribeToken: OperationToken | null = null;
  private translateSession: { readonly token: OperationToken } | null = null;
  private readonly glassesAppWaiters = new Map<number, Set<() => void>>();
  private conversateSession: { readonly token: OperationToken } | null = null;
  private evenHubHeartbeat: { readonly token: OperationToken } | null = null;
  private disposed = false;
  private initialState: G2AppsState;

  constructor(
    host: SessionHost,
    link: G2Link,
    private readonly providerOptions: G2AppsOwnerOptions = {},
  ) {
    const options = providerOptions;
    this.host = host;
    this.g2Link = link;
    this.fireAndForgetMagic = () => link.fireAndForgetMagic();
    const timeout = host.notificationTimeoutMs;
    this.appWaiters = new ResponseWaiterSet<AppInbound, AppWaiterTag>(options.appTimeoutMs ?? timeout);
    this.evenHubWaiters = new ResponseWaiterSet<AppInbound, AppWaiterTag>(
      options.evenHubTimeoutMs ?? Math.max(timeout, 1600),
    );
    this.dashboardExtWaiters = new ResponseWaiterSet<AppInbound, AppWaiterTag>(
      options.dashboardExtTimeoutMs ?? Math.max(timeout, 4000),
    );
    this.audioWaiters = new ResponseWaiterSet<AppInbound, AppWaiterTag>(
      options.audioReportTimeoutMs ?? Math.max(timeout, 6000),
    );
    this.options = {
      retryAttempts: Math.max(1, options.retryAttempts ?? 2),
      imageFragmentDelayMs: Math.max(0, options.imageFragmentDelayMs ?? 160),
      evenHubHeartbeatMs: Math.max(1000, options.evenHubHeartbeatMs ?? 2500),
      navigationTickMs: Math.max(1, options.navigationTickMs ?? 2000),
      streamTimeScale: Math.max(0, options.streamTimeScale ?? 1),
      telepromptHeartbeatMs: Math.max(100, options.telepromptHeartbeatMs ?? 2500),
      maxImageBytes: Math.max(1024, options.maxImageBytes ?? 2 * 1024 * 1024),
    };
    this.engine = options.engine ?? new G2AppsLocalEngine({
      clock: host.clock,
      ...(options.locale !== undefined ? { locale: options.locale } : {}),
      ...(options.store !== undefined ? { store: options.store } : {}),
    });
    this.initialState = createEmptyG2AppsState(this.engine.snapshot().data);
    publishFeatureState(host, G2_APPS_KEY, this.initialState);
  }

  // ---- snapshot publication and helpers ---------------------------------

  private stateFrom(current: CompanionSnapshot): G2AppsState {
    const state = featureState<G2AppsState>(current, G2_APPS_KEY);
    return state ?? this.initialState;
  }

  getState(): G2AppsState {
    return this.stateFrom(this.host.getSnapshot());
  }

  private update(updater: (state: G2AppsState) => G2AppsState): void {
    this.host.apply((current) => {
      const previous = this.stateFrom(current);
      const nextRaw = updater(previous);
      const local = this.engine.snapshot();
      const next: G2AppsState = {
        ...nextRaw,
        revision: previous.revision + 1,
        local: local.data,
        lastError: local.persistenceError !== null && nextRaw.lastError === null
          ? {
              code: 'persistence_error',
              message: local.persistenceError,
              operation: 'local-persistence',
              at: this.host.clock.date.now().getTime(),
            }
          : nextRaw.lastError,
      };
      return withFeatureState(current, G2_APPS_KEY, next);
    });
  }

  private log(
    label: string,
    summary: string,
    options: { readonly dir?: 'TX' | 'RX' | 'SYS'; readonly hex?: Uint8Array; readonly redacted?: boolean } = {},
  ): void {
    this.host.appendLog({
      dir: options.dir ?? 'SYS',
      tag: 'APPS',
      label,
      summary: this.host.clean(summary),
      hex: options.hex === undefined ? null : bytesToHex(options.hex),
      redacted: options.redacted === true,
    });
  }

  private recordFailure(
    operation: string,
    code: string,
    message: string,
    section?: OpSectionKey,
    confirmation: AppsConfirmation = 'write',
  ): void {
    const clean = this.host.clean(message);
    if (section !== undefined) {
      this.update((state) =>
        patchFailure(
          state,
          section,
          failedOp(confirmation, operation, clean),
          code === 'g2_not_ready' ? 'G2 not ready' : `${operation} failed`,
        ),
      );
    }
    this.host.reportFailure('g2_r', code, clean, 'G2_APPS_FAILED');
  }

  /** Runs a local mutation; a full collection is reported as an explicit failure and changes nothing. */
  private mutateLocal<T>(operation: string, section: OpSectionKey, mutate: () => T): { readonly ok: true; readonly value: T } | { readonly ok: false } {
    try {
      return { ok: true, value: mutate() };
    } catch (error) {
      if (!(error instanceof LocalCapacityError)) throw error;
      this.recordFailure(operation, 'local_capacity', error.message, section, 'write');
      return { ok: false };
    }
  }

  private failContext(
    ctx: OpContext,
    operation: string,
    section: OpSectionKey,
    confirmation: AppsConfirmation,
    outcome: Extract<Outcome<never>, { ok: false }>,
    statusText?: string,
  ): void {
    if (ctx.token.cancelled) return;
    const op = failedOp(confirmation, operation, outcome.error.message, 1);
    this.update((state) => patchFailure(state, section, op, statusText ?? `${operation} failed`));
    this.host.reportFailure('g2_r', outcome.error.code, this.host.clean(outcome.error.message), 'G2_APPS_FAILED');
  }

  private readyRightLens(): ActiveLink | null {
    const snapshot = this.host.getSnapshot();
    const link = this.host.activeLink('g2_r');
    const ready =
      link !== undefined
      && link.connection.connected
      && snapshot.g2.right.connected
      && snapshot.g2.right.ready
      && snapshot.g2.auth.status === 'ok';
    return ready ? link : null;
  }

  private requireReady(
    operation: string,
    section: OpSectionKey,
    confirmation: AppsConfirmation,
  ): ActiveLink | null {
    if (this.disposed || this.host.getSnapshot().disposed) {
      this.recordFailure(operation, 'disposed', 'Session was disposed', section, confirmation);
      return null;
    }
    const link = this.readyRightLens();
    if (!link) {
      this.recordFailure(
        operation,
        'g2_not_ready',
        `${operation} requires a ready authenticated G2 right lens`,
        section,
        confirmation,
      );
      return null;
    }
    return link;
  }

  private isCurrent(ctx: OpContext): boolean {
    return (
      !ctx.token.cancelled
      && !this.disposed
      && this.host.isCurrentLink(ctx.role, ctx.epoch, ctx.generation, ctx.record.connection)
    );
  }

  private makeContext(record: ActiveLink): OpContext {
    return {
      token: new OperationToken(),
      record,
      role: 'g2_r',
      epoch: record.epoch,
      generation: record.generation,
    };
  }

  private enqueueWithToken(
    record: ActiveLink,
    operation: string,
    section: OpSectionKey,
    confirmation: AppsConfirmation,
    task: (ctx: OpContext) => Promise<void>,
    onToken?: (token: OperationToken) => void,
    prepare?: (ctx: OpContext) => Promise<void>,
  ): Promise<void> {
    const ctx = this.makeContext(record);
    this.tokens.add(ctx.token);
    onToken?.(ctx.token);
    const dispatch = () => this.host.enqueueRole(
      'g2_r',
      async () => {
        try {
          if (!this.isCurrent(ctx)) return;
          await task(ctx);
        } catch (error) {
          if (this.isCurrent(ctx)) {
            const failure = awaitWriteFailure('g2_apps_error', errorMessageOfText(error));
            if (!failure.ok) this.failContext(ctx, operation, section, confirmation, failure);
          }
        } finally {
          this.tokens.delete(ctx.token);
        }
      },
      {
        onRejected: () => {
          this.tokens.delete(ctx.token);
          ctx.token.cancel();
          this.recordFailure(
            operation,
            'operation_busy',
            `${operation} rejected: operation queue is full`,
            section,
            confirmation,
          );
        },
      },
    );
    if (!prepare) return dispatch().then(() => {}, () => {});
    return (async () => {
      try {
        if (!this.isCurrent(ctx)) return;
        await prepare(ctx);
        if (!this.isCurrent(ctx)) return;
        await dispatch();
      } catch (error) {
        if (this.isCurrent(ctx)) {
          const failure = awaitWriteFailure('g2_apps_error', errorMessageOfText(error));
          if (!failure.ok) this.failContext(ctx, operation, section, confirmation, failure);
        }
      } finally {
        this.tokens.delete(ctx.token);
      }
    })();
  }

  private async writePayload(
    ctx: OpContext,
    serviceId: number,
    payload: Uint8Array,
    label: string,
    summary: string,
  ): Promise<Outcome<void>> {
    if (!this.isCurrent(ctx)) {
      return failOutcome('cancelled', 'Operation was cancelled', false);
    }
    return this.g2Link.writePayload(
      ctx.role,
      ctx.epoch,
      ctx.generation,
      ctx.record,
      serviceId,
      payload,
      // App payloads carry user text (notes, lists, prompts, menus, images); their bytes never reach logs.
      { syncBoth: true, label, summary, redacted: true },
    );
  }

  private waitFor(
    set: ResponseWaiterSet<AppInbound, AppWaiterTag>,
    ctx: OpContext,
    options: {
      readonly kind: AppInboundKind;
      readonly magic: number;
      readonly tag: Omit<AppWaiterTag, 'kind' | 'magic'>;
      readonly timeoutMessage: string;
      readonly cancelMessage: string;
      readonly matches?: (event: AppInbound) => boolean;
    },
  ): WaiterHandle<AppInbound> {
    const tag: AppWaiterTag = { ...options.tag, kind: options.kind, magic: options.magic };
    return set.wait({
      role: ctx.role,
      epoch: ctx.epoch,
      generation: ctx.generation,
      tag,
      timeoutMessage: options.timeoutMessage,
      cancelMessage: options.cancelMessage,
      matches: (event) => {
        if (event.kind === 'rejected') return event.target === tag.kind && event.magic === tag.magic;
        return options.matches !== undefined
          ? options.matches(event)
          : event.kind === options.kind && event.magic === options.magic;
      },
    });
  }

  private async attemptCommand(
    ctx: OpContext,
    params: {
      readonly operation: string;
      readonly section: OpSectionKey;
      readonly confirmation: AppsConfirmation;
      readonly serviceId: number;
      readonly txLabel: string;
      readonly summary: string;
      readonly set: ResponseWaiterSet<AppInbound, AppWaiterTag>;
      readonly kind: AppInboundKind;
      readonly label: string;
      readonly timeoutMessage: string;
      readonly cancelMessage: string;
      readonly attempts?: number;
      readonly expectedCmd?: number;
      readonly expectedField?: number;
      readonly expectedSessionId?: number;
      readonly expectedFragmentIndex?: number;
      readonly expectedTotalSize?: number;
      readonly matches?: (event: AppInbound, magic: number) => boolean;
      readonly payload: (magic: number) => Uint8Array;
    },
  ): Promise<Outcome<AppInbound>> {
    const attempts = Math.max(1, params.attempts ?? this.options.retryAttempts);
    let last: Outcome<AppInbound> = failOutcome('not_sent', `${params.operation} was not sent`, true);
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (!this.isCurrent(ctx)) {
        return failOutcome('cancelled', `${params.operation} was cancelled`, false);
      }
      const outcome = await this.g2Link.withMagic(async (magic) => {
        const tag: Omit<AppWaiterTag, 'kind' | 'magic'> = {
          label: params.label,
          ...(params.expectedCmd !== undefined ? { expectedCmd: params.expectedCmd } : {}),
          ...(params.expectedField !== undefined ? { expectedField: params.expectedField } : {}),
          ...(params.expectedSessionId !== undefined ? { expectedSessionId: params.expectedSessionId } : {}),
          ...(params.expectedFragmentIndex !== undefined ? { expectedFragmentIndex: params.expectedFragmentIndex } : {}),
          ...(params.expectedTotalSize !== undefined ? { expectedTotalSize: params.expectedTotalSize } : {}),
        };
        const waiter = this.waitFor(params.set, ctx, {
          kind: params.kind,
          magic,
          tag,
          timeoutMessage: params.timeoutMessage,
          cancelMessage: params.cancelMessage,
          ...(params.matches !== undefined
            ? { matches: (event) => params.matches?.(event, magic) ?? false }
            : {}),
        });
        const unsubscribe = ctx.token.onCancel(() => waiter.cancel());
        try {
          const payload = params.payload(magic);
          const write = await this.writePayload(
            ctx,
            params.serviceId,
            payload,
            params.txLabel,
            `${params.summary} magic=${magic} attempt=${attempt}/${attempts}`,
          );
          if (!write.ok) return write;
          return await waiter.promise;
        } finally {
          unsubscribe();
          waiter.cancel();
        }
      });
      last = outcome;
      if (outcome.ok) return outcome;
      if (!outcome.error.retryable || !this.isCurrent(ctx) || attempt === attempts) break;
    }
    return last;
  }

  private async sendAckCommand(
    ctx: OpContext,
    params: {
      readonly operation: string;
      readonly section: OpSectionKey;
      readonly confirmation: AppsConfirmation;
      readonly serviceId: number;
      readonly txLabel: string;
      readonly summary: string;
      readonly set: ResponseWaiterSet<AppInbound, AppWaiterTag>;
      readonly kind: AppInboundKind;
      readonly label: string;
      readonly timeoutMessage: string;
      readonly cancelMessage: string;
      readonly attempts?: number;
      readonly expectedCmd?: number;
      readonly expectedField?: number;
      readonly expectedSessionId?: number;
      readonly expectedFragmentIndex?: number;
      readonly expectedTotalSize?: number;
      readonly matches?: (event: AppInbound, magic: number) => boolean;
      readonly payload: (magic: number) => Uint8Array;
    },
  ): Promise<Outcome<AppInbound>> {
    return this.attemptCommand(ctx, params);
  }

  private async writeSequence(
    ctx: OpContext,
    commands: readonly SequenceCommand[],
  ): Promise<Outcome<void>> {
    for (const command of commands) {
      if (!this.isCurrent(ctx)) return failOutcome('cancelled', 'Operation was cancelled', false);
      const outcome = await this.writePayload(
        ctx,
        command.serviceId,
        command.payload,
        command.txLabel,
        command.summary,
      );
      if (!outcome.ok) return outcome;
    }
    return okOutcome(undefined);
  }

  // ---- ProtocolOwner cancellation / disposal -----------------------------

  cancelWaitersForRole(role: ActiveRole, code: string, message: string): void {
    this.appWaiters.cancelRole(role, code, message);
    this.evenHubWaiters.cancelRole(role, code, message);
    this.dashboardExtWaiters.cancelRole(role, code, message);
    this.audioWaiters.cancelRole(role, code, message);
    if (role !== 'g2_r') return;
    for (const token of [...this.tokens]) token.cancel();
    this.tokens.clear();
    this.stopStreams(code, message);
    this.markPendingCancelled(code, message);
  }

  cancelAllWaiters(code: string, message: string): void {
    this.appWaiters.cancelAll(code, message);
    this.evenHubWaiters.cancelAll(code, message);
    this.dashboardExtWaiters.cancelAll(code, message);
    this.audioWaiters.cancelAll(code, message);
    for (const token of [...this.tokens]) token.cancel();
    this.tokens.clear();
    this.stopStreams(code, message);
    this.markPendingCancelled(code, message);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelAllWaiters('disposed', 'Session was disposed');
  }

  private stopStreams(code: string, message: string): void {
    this.telepromptSession?.token.cancel();
    this.telepromptSession = null;
    this.navigationSession?.token.cancel();
    this.navigationSession = null;
    this.arrivalPage?.cancel();
    this.arrivalPage = null;
    this.translateSession?.token.cancel();
    this.translateSession = null;
    this.conversateSession?.token.cancel();
    this.conversateSession = null;
    this.evenHubHeartbeat?.token.cancel();
    this.evenHubHeartbeat = null;
    this.stopTerminalHeartbeat();
    const text = `${code}: ${message}`;
    this.update((state) => ({
      ...state,
      translate: { ...state.translate, active: false },
      teleprompt: {
        ...state.teleprompt,
        active: false,
        playing: false,
        status: state.teleprompt.active ? `Stopped (${code})` : state.teleprompt.status,
      },
      transcribe: { ...state.transcribe, active: false },
      conversate: { ...state.conversate, active: false },
      navigation: {
        ...state.navigation,
        active: false,
        status: state.navigation.active ? `Navigation cancelled (${code})` : state.navigation.status,
      },
      audioReport: {
        ...state.audioReport,
        active: false,
        status: state.audioReport.active ? `Cancelled (${code})` : state.audioReport.status,
        error: state.audioReport.active ? text : state.audioReport.error,
      },
      evenHub: {
        ...state.evenHub,
        imageStatus: state.evenHub.imageStatus.startsWith('Sending') ? `Image transfer cancelled (${code})` : state.evenHub.imageStatus,
      },
    }));
  }

  private markPendingCancelled(code: string, message: string): void {
    const text = `${code}: ${message}`;
    this.update((state) => {
      const keys: OpSectionKey[] = [
        'translate',
        'note',
        'quicklist',
        'teleprompt',
        'transcribe',
        'conversate',
        'navigation',
        'terminal',
        'dashboard',
        'evenHub',
        'health',
        'audioReport',
        'syncInfo',
        'menu',
        'onboarding',
        'fileService',
      ];
      let next = state;
      for (const key of keys) {
        if (!isSectionKey(key)) continue;
        const section = next[key] as { readonly op: AppsOpState };
        if (section.op.status !== 'pending') continue;
        const op = cancelledOp(section.op.confirmation, section.op.detail, text, section.op.attempts);
        next = patchFailure(next, key, op, 'Cancelled');
      }
      return next;
    });
  }

  private markCancelledWithinTask(operation: string, section: OpSectionKey, confirmation: AppsConfirmation): void {
    const op = cancelledOp(confirmation, operation, 'Operation was cancelled');
    this.update((state) => patchFailure(state, section, op, `${operation} cancelled`));
  }

  // ---- Translate / Conversate streams -------------------------------------

  /**
   * Resolves once the glasses name `appId` as an open app. The firmware confirms a start
   * before its page is up and refuses page data until then. A page that was already open
   * sends no new notice, so the wait ends after a time either way. False: cancelled.
   */
  private async waitForGlassesApp(appId: number, token: OperationToken): Promise<boolean> {
    const { backgroundAppId, foregroundAppId } = this.getState().syncInfo;
    if (backgroundAppId === appId || foregroundAppId === appId) return !token.cancelled;
    const waiters = this.glassesAppWaiters.get(appId) ?? new Set();
    this.glassesAppWaiters.set(appId, waiters);
    let opened = (): void => undefined;
    const notice = new Promise<boolean>((resolve) => {
      opened = () => resolve(!token.cancelled);
      waiters.add(opened);
    });
    try {
      return await Promise.race([notice, sleepMs(this.scaledMs(APP_OPEN_TIMEOUT_MS), token)]);
    } finally {
      waiters.delete(opened);
    }
  }

  private scaledMs(ms: number): number {
    return Math.max(1, Math.round(ms * this.options.streamTimeScale));
  }

  /**
   * Plays an app session the way the Kotlin jobs do: each step is written and followed by its
   * delay, a paused session sends a heartbeat every 500 ms, and a session that outlives its
   * steps sends a heartbeat every 3 s. It ends when the session goes inactive, is cancelled,
   * or the link changes.
   */
  private async runAppStream(
    token: OperationToken,
    record: ActiveLink,
    stream: {
      readonly operation: string;
      readonly section: 'translate' | 'conversate';
      readonly serviceId: number;
      /** Resolves when the glasses take the first step; false ends the stream. */
      readonly ready?: () => Promise<boolean>;
      readonly isLive: () => boolean;
      readonly isPaused: () => boolean;
      readonly heartbeat: { readonly payload: () => Uint8Array; readonly txLabel: string };
      readonly steps: readonly {
        readonly payload: () => Uint8Array;
        readonly txLabel: string;
        readonly summary: string;
        readonly delayMs: number;
        readonly after?: () => void;
      }[];
      readonly onEnd?: () => void;
    },
  ): Promise<void> {
    const ctx: OpContext = { token, record, role: 'g2_r', epoch: record.epoch, generation: record.generation };
    if (!(await stream.ready?.() ?? true)) return;
    let next = 0;
    while (this.isCurrent(ctx) && stream.isLive()) {
      const step = stream.isPaused() ? undefined : stream.steps[next];
      const write = step ?? { payload: stream.heartbeat.payload, txLabel: stream.heartbeat.txLabel, summary: `${stream.operation} heartbeat` };
      const sent = await this.writePayload(ctx, stream.serviceId, write.payload(), write.txLabel, write.summary);
      if (!sent.ok) {
        if (!token.cancelled && !this.disposed) {
          this.recordFailure(stream.operation, sent.error.code, sent.error.message, stream.section, 'write');
        }
        return;
      }
      if (step !== undefined) {
        next += 1;
        step.after?.();
      }
      const delayMs = step?.delayMs ?? (stream.isPaused() ? 500 : 3000);
      if (!(await sleepMs(this.scaledMs(delayMs), token))) return;
    }
    if (!token.cancelled) stream.onEnd?.();
  }

  private startTranslateStream(record: ActiveLink, pair: string): void {
    this.translateSession?.token.cancel();
    const session = { token: new OperationToken() };
    this.translateSession = session;
    void this.runTranslateStream(record, pair, session.token).catch((error: unknown) => {
      if (!session.token.cancelled && !this.disposed) {
        this.recordFailure('Translate stream', 'local_provider_failed', errorMessageOfText(error), 'translate', 'write');
      }
    });
  }

  private async runTranslateStream(record: ActiveLink, pair: string, token: OperationToken): Promise<void> {
    const targetLang = G2AppsLocalEngine.targetLangFromPair(pair);
    const providers = this.providerOptions.providers;
    const { value: samples, fallback } = await runInference(
      providers, token.signal,
      async (local) => {
        const src = await this.recognize(local, token, pair.split(/[-_>]/)[0]);
        if (token.cancelled) throw new Error('Translation cancelled.');
        return [{ src, dst: await local.ai.translate(src, targetLang, token.signal) }];
      },
      () => this.engine.translateSamples(pair),
    );
    await this.runAppStream(token, record, {
      operation: 'Translate stream',
      section: 'translate',
      serviceId: G2Sid.UI_TRANSLATE,
      isLive: () => this.getState().translate.active,
      isPaused: () => this.getState().translate.paused,
      heartbeat: { payload: () => TranslateProto.heartbeat(this.fireAndForgetMagic()), txLabel: 'TRANS_HB' },
      steps: samples.map((sample, index) => {
        const end = index === samples.length - 1;
        return {
          payload: () => buildTranslateResultPacket(sample.src, sample.dst, end, this.fireAndForgetMagic),
          txLabel: 'TRANS_RESULT',
          summary: `Translate result target=${targetLang} end=${end ? 1 : 0}`,
          delayMs: 900,
          after: () => this.update((state) => ({
            ...state,
            translate: {
              ...state.translate,
              lastSrc: sample.src,
              lastDst: sample.dst,
              status: fallback ? `Mock translation. ${fallback}`
                : end ? 'Translation result sent' : 'Streaming translation result',
            },
          })),
        };
      }),
    });
  }

  private async recognize(providers: Extract<ExampleProviders, { mode: 'local' }>, token: OperationToken, language?: string): Promise<string> {
    if (providers.speechDisabled) {
      throw new Error('Voice transcription is off. Select Apple or host speech separately to use recordings.');
    }
    const capture = this.providerOptions.captureG2Pcm;
    if (capture === undefined) throw new Error('G2 microphone capture is unavailable.');
    const pcm = await capture(token.signal);
    if (token.cancelled) throw new Error('Microphone capture cancelled.');
    return transcribeG2Pcm(providers.asr, pcm, token.signal, language);
  }

  /** The glasses close the open app when another one starts, and refuse its heartbeats from then on. */
  private stopStreamsOfOtherApps(starting: number): void {
    if (starting !== G2Sid.UI_TRANSLATE) this.stopTranslateStream();
    if (starting !== G2Sid.UI_CONVERSATE) this.stopConversateStream();
    if (starting !== G2Sid.UI_TERMINAL) this.stopTerminalHeartbeat();
  }

  private stopTranslateStream(): void {
    this.translateSession?.token.cancel();
    this.translateSession = null;
  }

  // ---- Public G2 Apps actions -------------------------------------------

  /** Changing the pair of an active session reopens it with the new pair, as Kotlin does. */
  g2TranslateSetLanguagePair(pair: string): Promise<void> {
    const normalized = pair.trim() || 'en-ja';
    this.update((state) => ({
      ...state,
      translate: {
        ...state.translate,
        languagePair: normalized,
        status: `Language pair ${normalized}`,
        lastError: null,
        op: sentOp('local', `language pair ${normalized}`),
      },
    }));
    this.log('TRANS_LANG_PAIR', `Translate language pair set ${normalized}`, { dir: 'SYS' });
    if (!this.getState().translate.active) return Promise.resolve();
    this.stopTranslateStream();
    return this.g2TranslateControl(TranslateProto.Ctrl.OPEN);
  }

  g2TranslateControl(cmd: number): Promise<void> {
    const operation = `Translate control ${cmd}`;
    const record = this.requireReady(operation, 'translate', 'ack');
    if (record === null) return Promise.resolve();
    if (cmd === TranslateProto.Ctrl.CLOSE) this.stopTranslateStream();
    return this.enqueueWithToken(record, operation, 'translate', 'ack', async (ctx) => {
      if (cmd === TranslateProto.Ctrl.OPEN) this.stopStreamsOfOtherApps(G2Sid.UI_TRANSLATE);
      this.update((state) => ({
        ...state,
        translate: {
          ...state.translate,
          status: 'Sending translate control',
          lastError: null,
          op: pendingOp('ack', operation),
        },
      }));
      const pair = this.getState().translate.languagePair;
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'translate',
        confirmation: 'ack',
        serviceId: G2Sid.UI_TRANSLATE,
        txLabel: cmd === TranslateProto.Ctrl.OPEN ? 'TRANS_OPEN' : cmd === TranslateProto.Ctrl.CLOSE ? 'TRANS_CLOSE' : cmd === TranslateProto.Ctrl.PAUSE ? 'TRANS_PAUSE' : 'TRANS_RESUME',
        summary: `Translate ctrl cmd=${cmd} pair=${pair}`,
        set: this.appWaiters,
        kind: 'translate',
        label: 'translate-ctrl',
        timeoutMessage: `Timed out waiting for Translate response cmd=${cmd}`,
        cancelMessage: 'Translate control cancelled',
        payload: (magic) => buildTranslateControlPacket(cmd, pair, this.getState().translate.useAudio, () => magic),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'translate', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'translate', 'ack', outcome);
        return;
      }
      if (cmd === TranslateProto.Ctrl.OPEN) {
        this.update((state) => ({
          ...state,
          translate: {
            ...state.translate,
            active: true,
            paused: false,
            status: 'Translation session active',
            lastError: null,
            op: confirmedOp('ack', 'translate open acknowledged; results stream'),
          },
        }));
        this.startTranslateStream(ctx.record, pair);
        return;
      }
      const closing = cmd === TranslateProto.Ctrl.CLOSE;
      const paused = cmd === TranslateProto.Ctrl.PAUSE;
      this.update((state) => ({
        ...state,
        translate: {
          ...state.translate,
          active: closing ? false : state.translate.active || cmd === TranslateProto.Ctrl.RESUME,
          paused: closing ? false : paused,
          status: closing ? 'Translation stopped' : paused ? 'Translation paused' : 'Translation resumed',
          lastError: null,
          op: confirmedOp('ack', `translate control ${cmd} acknowledged`),
        },
      }));
    });
  }

  g2TranslateModeSwitch(mode: number): Promise<void> {
    const operation = `Translate mode switch ${mode}`;
    const record = this.requireReady(operation, 'translate', 'ack');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'translate', 'ack', async (ctx) => {
      this.update((state) => ({
        ...state,
        translate: {
          ...state.translate,
          status: 'Sending mode switch',
          op: pendingOp('ack', operation),
        },
      }));
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'translate',
        confirmation: 'ack',
        serviceId: G2Sid.UI_TRANSLATE,
        txLabel: 'TRANS_MODE',
        summary: `Translate mode switch mode=${mode}`,
        set: this.appWaiters,
        kind: 'translate',
        label: 'translate-mode',
        timeoutMessage: `Timed out waiting for Translate mode switch response mode=${mode}`,
        cancelMessage: 'Translate mode switch cancelled',
        payload: (magic) => buildTranslateModePacket(mode, () => magic),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'translate', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'translate', 'ack', outcome);
        return;
      }
      this.update((state) => ({
        ...state,
        translate: {
          ...state.translate,
          status: `Mode switch: ${mode}`,
          op: confirmedOp('ack', `mode switch ${mode} acknowledged`),
        },
      }));
    });
  }

  g2TranslateSendResult(source: string, target?: string | null): Promise<void> {
    const operation = 'Translate send result';
    const record = this.requireReady(operation, 'translate', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'translate', 'write', async (ctx) => {
      const state = this.getState();
      const targetLang = target ?? G2AppsLocalEngine.targetLangFromPair(state.translate.languagePair);
      const providers = this.providerOptions.providers;
      const { value: translated, fallback } = await runInference(
        providers, ctx.token.signal,
        async (local) => ({ src: source, dst: await local.ai.translate(source, targetLang, ctx.token.signal) }),
        () => this.engine.translate(source, targetLang),
      );
      if (!this.isCurrent(ctx)) return;
      this.update((current) => ({
        ...current,
        translate: {
          ...current.translate,
          status: 'Sending translation result',
          op: pendingOp('write', operation),
        },
      }));
      const outcome = await this.writePayload(
        ctx,
        G2Sid.UI_TRANSLATE,
        buildTranslateResultPacket(translated.src, translated.dst, true, this.fireAndForgetMagic),
        'TRANS_RESULT',
        `Translate result target=${targetLang} srcLen=${translated.src.length} dstLen=${translated.dst.length}`,
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'translate', 'write');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'translate', 'write', outcome);
        return;
      }
      this.update((current) => ({
        ...current,
        translate: {
          ...current.translate,
          active: true,
          lastSrc: translated.src,
          lastDst: translated.dst,
          lastError: null,
          status: fallback ? `Mock translation. ${fallback}` : 'Translation result sent (no protocol ACK)',
          op: sentOp('write', `translation sent target=${targetLang}; protocol has no ACK`),
        },
      }));
      this.log(
        'TRANS_RESULT',
        `Translation result sent target=${targetLang} srcLen=${translated.src.length} dstLen=${translated.dst.length}`,
        { dir: 'SYS', redacted: true },
      );
    });
  }

  // ---- Note --------------------------------------------------------------

  private noteListResponseTask(ctx: OpContext, request: { dir: number; requestId: number }, label: string): Promise<void> {
    return (async () => {
      const packets = buildNoteListPackets(this.engine, request, this.fireAndForgetMagic);
      const result = await this.writeSequence(ctx, [
        {
          serviceId: G2Sid.UI_NOTE,
          payload: packets.first,
          txLabel: label,
          summary: `Note list dir=${request.dir} req=${request.requestId}`,
        },
        {
          serviceId: G2Sid.UI_NOTE,
          payload: packets.end,
          txLabel: `${label}_END`,
          summary: `Note list end req=${request.requestId}`,
        },
      ]);
      if (!result.ok) throw new Error(result.error.message);
    })();
  }

  g2NoteSimulateListRequest(dir = NoteProto.BatchDir.INIT): Promise<void> {
    const operation = 'Note list request';
    const record = this.requireReady(operation, 'note', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'note', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        note: {
          ...state.note,
          active: true,
          status: 'Sending note list',
          error: null,
          op: pendingOp('write', operation),
        },
      }));
      const request = { dir, requestId: 1 };
      const packets = buildNoteListPackets(this.engine, request, this.fireAndForgetMagic);
      const result = await this.writeSequence(ctx, [
        { serviceId: G2Sid.UI_NOTE, payload: packets.first, txLabel: 'NOTE_LIST', summary: `Note list dir=${dir}` },
        { serviceId: G2Sid.UI_NOTE, payload: packets.end, txLabel: 'NOTE_LIST_END', summary: `Note list end req=${request.requestId}` },
      ]);
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'note', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'note', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        note: {
          ...state.note,
          active: true,
          items: this.engine.noteEntries(),
          status: `Note list sent (${this.engine.allNotes().length} notes, no protocol ACK)`,
          error: null,
          op: sentOp('write', 'note list packets sent; no protocol ACK'),
        },
      }));
    });
  }

  g2NoteSimulateDetailRequest(noteId: Int64): Promise<void> {
    const operation = 'Note detail request';
    const record = this.requireReady(operation, 'note', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'note', 'write', async (ctx) => {
      const note = this.engine.findNote(noteId);
      if (note === null) {
        this.failContext(ctx, operation, 'note', 'write', { ok: false, error: { code: 'note_not_found', message: `Note ${formatInt64(noteId)} not found`, retryable: false } });
        return;
      }
      this.update((state) => ({
        ...state,
        note: { ...state.note, active: true, status: 'Sending note detail meta', op: pendingOp('write', operation) },
      }));
      const packet = buildNoteDetailMetaPacket(
        this.engine,
        { noteId: noteIdBytes(note.id), requestId: 2 },
        this.fireAndForgetMagic,
      );
      const result = await this.writePayload(
        ctx,
        G2Sid.UI_NOTE,
        packet,
        'NOTE_META',
        `Note detail meta noteLen=${note.title.length} bodyLen=${note.body.length}`,
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'note', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'note', 'write', result);
        return;
      }
      const pages = this.engine.notePagesFor(note);
      this.update((state) => ({
        ...state,
        note: {
          ...state.note,
          active: true,
          selectedTitle: note.title,
          selectedNoteId: bytesToHex(noteIdBytes(note.id)),
          totalPages: pages.length,
          totalLines: pages[0]?.totalLines ?? 0,
          status: 'Note detail meta sent (no protocol ACK)',
          error: null,
          op: sentOp('write', 'note meta sent; no protocol ACK'),
        },
      }));
    });
  }

  g2NoteSimulatePageRequest(noteId: Int64, pageId: number): Promise<void> {
    const operation = 'Note page request';
    const record = this.requireReady(operation, 'note', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'note', 'write', async (ctx) => {
      const note = this.engine.findNote(noteId);
      if (note === null) {
        this.failContext(ctx, operation, 'note', 'write', { ok: false, error: { code: 'note_not_found', message: `Note ${formatInt64(noteId)} not found`, retryable: false } });
        return;
      }
      this.update((state) => ({
        ...state,
        note: { ...state.note, active: true, status: 'Sending note page', op: pendingOp('write', operation) },
      }));
      const built = buildNotePagePacket(
        this.engine,
        { noteId: noteIdBytes(note.id), pageId, requestId: 3 },
        this.fireAndForgetMagic,
      );
      const result = await this.writePayload(
        ctx,
        G2Sid.UI_NOTE,
        built.packet,
        'NOTE_PAGE',
        `Note page id=${pageId} found=${String(built.page !== null)}`,
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'note', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'note', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        note: {
          ...state.note,
          active: true,
          selectedTitle: note.title,
          selectedNoteId: bytesToHex(noteIdBytes(note.id)),
          totalPages: built.page?.totalPages ?? state.note.totalPages,
          totalLines: built.page?.totalLines ?? state.note.totalLines,
          currentPage: built.page?.pageId ?? pageId,
          currentText: built.page?.text ?? '',
          status: built.page === null ? `Note page ${pageId} not found` : `Note page ${pageId} sent (no protocol ACK)`,
          error: built.page === null ? `Note page ${pageId} not found` : null,
          op: built.page === null
            ? failedOp('write', operation, `Note page ${pageId} not found`)
            : sentOp('write', 'note page sent; no protocol ACK'),
        },
      }));
    });
  }

  async g2NoteSimulateDraftSave(draftText: string): Promise<boolean> {
    const operation = 'Note draft save';
    const body = sanitizePersistableText(draftText, MAX_NOTE_BODY_CHARS).trim();
    if (body.length === 0) {
      this.recordFailure(operation, 'empty_draft', 'Draft is empty', 'note', 'write');
      return false;
    }
    const beforeIds = new Set(this.engine.allNotes().map((note) => formatInt64(note.id)));
    const added = this.mutateLocal(operation, 'note', () => this.engine.addNote({ body, title: this.nextDraftTitle(body) }));
    if (!added.ok) return false;
    const saved = added.value;
    if (saved === null) {
      this.recordFailure(operation, 'note_save_failed', 'Could not save draft locally', 'note', 'write');
      return false;
    }
    const savedWasNew = !beforeIds.has(formatInt64(saved.id));
    const record = this.readyRightLens();
    if (!record) {
      this.update(state => ({
        ...state,
        note: {
          ...state.note, items: this.engine.noteEntries(), error: null,
          status: 'Saved on phone. Glasses offline.',
          op: sentOp('local', 'Saved on phone'),
        },
      }));
      return true;
    }
    await this.enqueueWithToken(record, operation, 'note', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        note: {
          ...state.note,
          active: true,
          status: 'Sending draft save response',
          selectedTitle: saved.title,
          selectedNoteId: bytesToHex(noteIdBytes(saved.id)),
          draft: body,
          op: pendingOp('write', operation),
        },
      }));
      const packets = [
        buildNoteCommResp(NoteProto.OsCmd.DRAFT_CONTROL, this.fireAndForgetMagic),
        buildNoteModifiedListPacket(this.engine, this.fireAndForgetMagic),
      ];
      const result = await this.writeSequence(ctx, [
        { serviceId: G2Sid.UI_NOTE, payload: packets[0]!, txLabel: 'NOTE_ACK', summary: 'Note draft commResp' },
        { serviceId: G2Sid.UI_NOTE, payload: packets[1]!, txLabel: 'NOTE_LIST_MOD', summary: 'Note list modified' },
      ]);
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'note', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'note', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        note: {
          ...state.note,
          active: true,
          items: this.engine.noteEntries(),
          selectedTitle: saved.title,
          selectedNoteId: bytesToHex(noteIdBytes(saved.id)),
          draft: body,
          status: savedWasNew
            ? `Note saved locally: ${saved.title}; commResp/list sent (no protocol ACK)`
            : `Note updated locally: ${saved.title}; commResp/list sent (no protocol ACK)`,
          error: null,
          op: sentOp('write', 'note saved locally and refresh packets sent; no protocol ACK'),
        },
      }));
      this.log('NOTE_SAVED', `Note draft saved locally titleLen=${saved.title.length} bodyLen=${saved.body.length}`, { redacted: true });
    });
    return true;
  }

  private nextDraftTitle(_body: string): string {
    const max = this.engine.allNotes().reduce((value, note) => {
      const id = typeof note.id === 'bigint' ? note.id : BigInt(note.id);
      return id > value ? id : value;
    }, 0n);
    const next = max + 1n;
    const id = next <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(next) : next;
    return `Memo ${formatInt64(id)}`;
  }

  g2NoteClose(): Promise<void> {
    const operation = 'Note close';
    const record = this.requireReady(operation, 'note', 'ack');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'note', 'ack', async (ctx) => {
      this.update((state) => ({
        ...state,
        note: { ...state.note, status: 'Sending note close', op: pendingOp('ack', operation) },
      }));
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'note',
        confirmation: 'ack',
        serviceId: G2Sid.UI_NOTE,
        txLabel: 'NOTE_CLOSE',
        summary: 'Note close',
        set: this.appWaiters,
        kind: 'note',
        label: 'note-close',
        matches: replyTo('note', (event) => event.packet.commResp?.ackedCommand === NoteProto.AppCmd.CONTROL),
        timeoutMessage: 'Timed out waiting for Note close response',
        cancelMessage: 'Note close cancelled',
        payload: (magic) => NoteProto.close(magic),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'note', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'note', 'ack', outcome);
        return;
      }
      this.update((state) => ({
        ...state,
        note: {
          ...state.note,
          active: false,
          status: 'Note closed',
          error: null,
          op: confirmedOp('ack', 'note close acknowledged'),
        },
      }));
    });
  }

  g2NoteRefresh(): Promise<void> {
    const operation = 'Note refresh';
    const record = this.requireReady(operation, 'note', 'ack');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'note', 'ack', async (ctx) => {
      this.update((state) => ({
        ...state,
        note: { ...state.note, status: 'Sending note refresh', op: pendingOp('ack', operation) },
      }));
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'note',
        confirmation: 'ack',
        serviceId: G2Sid.UI_NOTE,
        txLabel: 'NOTE_REFRESH',
        summary: 'Note refresh',
        set: this.appWaiters,
        kind: 'note',
        label: 'note-refresh',
        matches: replyTo('note', (event) => event.packet.commResp?.ackedCommand === NoteProto.AppCmd.CONTROL),
        timeoutMessage: 'Timed out waiting for Note refresh response',
        cancelMessage: 'Note refresh cancelled',
        payload: (magic) => NoteProto.refresh(magic),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'note', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'note', 'ack', outcome);
        return;
      }
      this.update((state) => ({
        ...state,
        note: {
          ...state.note,
          status: 'Note refresh acknowledged',
          error: null,
          op: confirmedOp('ack', 'note refresh acknowledged'),
        },
      }));
    });
  }

  // ---- Quicklist ---------------------------------------------------------

  private async sendQuicklistAndWait(
    ctx: OpContext,
    operation: string,
    sentCmd: number,
    payloadForMagic: (magic: number) => Uint8Array,
    txLabel: string,
    summary: string,
  ): Promise<Outcome<AppInbound>> {
    return this.sendAckCommand(ctx, {
      operation,
      section: 'quicklist',
      confirmation: 'ack',
      serviceId: G2Sid.UI_QUICKLIST,
      txLabel,
      summary,
      set: this.appWaiters,
      kind: 'quicklist',
      label: txLabel.toLowerCase(),
      timeoutMessage: `Timed out waiting for Quicklist response (${txLabel})`,
      cancelMessage: 'Quicklist operation cancelled',
      matches: replyTo('quicklist', ({ packet }) => packet.commRespAcked === sentCmd || packet.cmd === sentCmd),
      payload: payloadForMagic,
    });
  }

  g2QuicklistSync(): Promise<void> {
    const operation = 'Quicklist sync';
    const record = this.requireReady(operation, 'quicklist', 'ack');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'quicklist', 'ack', async (ctx) => {
      this.update((state) => ({
        ...state,
        quicklist: { ...state.quicklist, active: true, status: 'Syncing quicklist', error: null, op: pendingOp('ack', operation) },
      }));
      const outcome = await this.sendQuicklistAndWait(
        ctx,
        operation,
        QuicklistProto.Cmd.MULT_ITEMS,
        (magic) => buildQuicklistFullSyncPacket(this.engine, QuicklistProto.DataType.FULL_UPDATE, () => magic),
        'QUICK_FULL',
        `Quicklist full sync items=${this.engine.allQuicklist().length}`,
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'quicklist', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'quicklist', 'ack', outcome);
        return;
      }
      this.update((state) => ({
        ...state,
        quicklist: {
          ...state.quicklist,
          active: true,
          status: `Quicklist synced (${this.engine.allQuicklist().length} items)`,
          error: null,
          op: confirmedOp('ack', 'quicklist sync acknowledged'),
        },
      }));
    });
  }

  g2QuicklistAdd(text: string, done = false): Promise<void> {
    const operation = 'Quicklist add';
    const added = this.mutateLocal(operation, 'quicklist', () => this.engine.quicklistAdd(text, done));
    if (!added.ok) return Promise.resolve();
    const item = added.value;
    if (item === null) {
      this.recordFailure(operation, 'empty_item', 'Quicklist text is empty', 'quicklist', 'ack');
      return Promise.resolve();
    }
    this.update((state) => ({
      ...state,
      quicklist: {
        ...state.quicklist,
        active: true,
        status: `Item added locally: ${item.text}`,
        error: null,
        op: pendingOp('ack', operation),
      },
    }));
    const record = this.requireReady(operation, 'quicklist', 'ack');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'quicklist', 'ack', async (ctx) => {
      const outcome = await this.sendQuicklistAndWait(
        ctx,
        operation,
        QuicklistProto.Cmd.MULT_ITEMS,
        (magic) => buildQuicklistAddPacket(this.engine, item, () => magic),
        'QUICK_ADD',
        'Quicklist add item',
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'quicklist', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'quicklist', 'ack', outcome, 'Quicklist item saved locally; sync failed');
        return;
      }
      this.update((state) => ({
        ...state,
        quicklist: {
          ...state.quicklist,
          active: true,
          status: `Item added and synced: ${item.text}`,
          error: null,
          op: confirmedOp('ack', 'quicklist add acknowledged'),
        },
      }));
    });
  }

  g2QuicklistToggle(uid: number): Promise<void> {
    const operation = 'Quicklist toggle';
    const item = this.engine.quicklistToggle(uid);
    if (item === null) {
      this.recordFailure(operation, 'item_not_found', `Quicklist item ${uid} not found`, 'quicklist', 'ack');
      return Promise.resolve();
    }
    this.update((state) => ({
      ...state,
      quicklist: {
        ...state.quicklist,
        active: true,
        status: `Item toggled locally: ${item.text} done=${String(item.done)}`,
        error: null,
        op: pendingOp('ack', operation),
      },
    }));
    const record = this.requireReady(operation, 'quicklist', 'ack');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'quicklist', 'ack', async (ctx) => {
      const index = this.engine.allQuicklist().findIndex((candidate) => quicklistWireUid(candidate.id) === uid);
      const current = this.engine.allQuicklist()[index];
      if (current === undefined) {
        this.failContext(ctx, operation, 'quicklist', 'ack', { ok: false, error: { code: 'item_not_found', message: `Quicklist item ${uid} not found`, retryable: false } });
        return;
      }
      const outcome = await this.sendQuicklistAndWait(
        ctx,
        operation,
        QuicklistProto.Cmd.ITEM,
        (magic) => buildQuicklistItemPacket(this.engine, current, index, () => magic),
        'QUICK_ITEM',
        `Quicklist toggle uid=${uid}`,
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'quicklist', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'quicklist', 'ack', outcome, 'Quicklist item toggled locally; sync failed');
        return;
      }
      // The commResp answers the toggle; the glasses send nothing back for it.
      const commResp = await this.writePayload(
        ctx,
        G2Sid.UI_QUICKLIST,
        buildQuicklistCommResp(QuicklistProto.Cmd.EVENT, this.fireAndForgetMagic),
        'QUICK_ACK',
        `Quicklist toggle commResp uid=${uid}`,
      );
      if (!commResp.ok) {
        if (this.isCurrent(ctx)) {
          this.failContext(ctx, operation, 'quicklist', 'ack', commResp, 'Quicklist item toggled locally; commResp failed');
        } else {
          this.markCancelledWithinTask(operation, 'quicklist', 'ack');
        }
        return;
      }
      this.update((state) => ({
        ...state,
        quicklist: {
          ...state.quicklist,
          active: true,
          status: `Item toggle response sent: uid=${uid} done=${String(item.done)}`,
          error: null,
          op: confirmedOp('ack', 'quicklist item acknowledged; commResp sent'),
        },
      }));
    });
  }

  // ---- Teleprompt --------------------------------------------------------

  g2TelepromptPresent(title: string, text: string): Promise<void> {
    const operation = 'Teleprompt present';
    const script = this.engine.telepromptSetCustom(title, text);
    const record = this.requireReady(operation, 'teleprompt', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'teleprompt', 'write', async (ctx) => {
      const packets = buildTelepromptStartPackets(this.engine, script.id, this.fireAndForgetMagic);
      this.stopStreamsOfOtherApps(G2Sid.UI_TELEPROMPT);
      this.update((state) => ({
        ...state,
        teleprompt: {
          ...state.teleprompt,
          status: 'Sending teleprompt script',
          title: script.title,
          text: script.body,
          op: pendingOp('write', operation),
        },
      }));
      const result = await this.writeSequence(ctx, [
        { serviceId: G2Sid.UI_TELEPROMPT, payload: packets.start, txLabel: 'TP_START', summary: `Teleprompt start pages=${packets.settings.totalPages}` },
        { serviceId: G2Sid.UI_TELEPROMPT, payload: packets.firstPage, txLabel: 'TP_PAGE', summary: 'Teleprompt page 0' },
      ]);
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'teleprompt', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'teleprompt', 'write', result);
        return;
      }
      const files = this.engine.telepromptScripts().map((item) => [item.id, item.title] as const);
      this.update((state) => ({
        ...state,
        teleprompt: {
          ...state.teleprompt,
          active: true,
          playing: true,
          status: `Start: ${script.title} (${packets.settings.totalPages} pages)`,
          title: script.title,
          text: script.body,
          page: packets.page?.pageId ?? 0,
          totalPages: packets.settings.totalPages,
          scrollMode: 0,
          files: [...files],
          error: null,
          op: sentOp('write', 'teleprompt start/page sent; no protocol ACK'),
        },
      }));
      this.startTelepromptSession(script.id, script.title);
    });
  }

  g2TelepromptRequestFileList(): Promise<void> {
    const operation = 'Teleprompt file list';
    const record = this.requireReady(operation, 'teleprompt', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'teleprompt', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        teleprompt: { ...state.teleprompt, status: 'Sending teleprompt file list', op: pendingOp('write', operation) },
      }));
      const built = buildTelepromptFileListPacket(this.engine, this.fireAndForgetMagic);
      const result = await this.writePayload(
        ctx,
        G2Sid.UI_TELEPROMPT,
        built.packet,
        'TP_FILE_LIST',
        `Teleprompt file list files=${built.files.length}`,
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'teleprompt', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'teleprompt', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        teleprompt: {
          ...state.teleprompt,
          active: true,
          status: `File list sent (${built.files.length})`,
          files: built.files.map((file) => [file.fileId, file.filename] as const),
          error: null,
          op: sentOp('write', 'teleprompt file list sent; no protocol ACK'),
        },
      }));
    });
  }

  g2TelepromptControl(cmd: number): Promise<void> {
    const operation = `Teleprompt control ${cmd}`;
    const record = this.requireReady(operation, 'teleprompt', 'ack');
    if (record === null) return Promise.resolve();
    if (cmd === TelepromptProto.Ctrl.START) {
      const script = this.engine.telepromptScripts()[0];
      if (script === undefined) return Promise.resolve();
      this.engine.telepromptSetCustom(script.title, script.body);
      return this.g2TelepromptPresent(script.title, script.body);
    }
    return this.enqueueWithToken(record, operation, 'teleprompt', 'ack', async (ctx) => {
      this.update((state) => ({
        ...state,
        teleprompt: { ...state.teleprompt, status: `Sending teleprompt control ${cmd}`, op: pendingOp('ack', operation) },
      }));
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'teleprompt',
        confirmation: 'ack',
        serviceId: G2Sid.UI_TELEPROMPT,
        txLabel: 'TP_CTRL',
        summary: `Teleprompt control cmd=${cmd}`,
        set: this.appWaiters,
        kind: 'teleprompt',
        label: 'teleprompt-ctrl',
        matches: replyTo('teleprompt', (event) => event.packet.cmdId === TelepromptProto.Cmd.COMM_RESP),
        timeoutMessage: `Timed out waiting for Teleprompt response cmd=${cmd}`,
        cancelMessage: 'Teleprompt control cancelled',
        attempts: 1,
        payload: (magic) => buildTelepromptControlPacket(cmd, () => magic),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'teleprompt', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'teleprompt', 'ack', outcome);
        return;
      }
      if (cmd === TelepromptProto.Ctrl.CLOSE) {
        this.stopTelepromptSession();
        this.update((state) => ({
          ...state,
          teleprompt: {
            ...state.teleprompt,
            active: false,
            playing: false,
            status: 'Teleprompt closed',
            error: null,
            op: confirmedOp('ack', 'teleprompt close acknowledged'),
          },
        }));
        return;
      }
      this.update((state) => ({
        ...state,
        teleprompt: {
          ...state.teleprompt,
          active: true,
          playing: cmd === TelepromptProto.Ctrl.RESUME,
          status: cmd === TelepromptProto.Ctrl.PAUSE ? 'Teleprompt paused' : 'Teleprompt resumed',
          error: null,
          op: confirmedOp('ack', `teleprompt control ${cmd} acknowledged`),
        },
      }));
    });
  }

  private startTelepromptSession(fileId: string, _title: string): void {
    this.stopTelepromptSession();
    const token = new OperationToken();
    this.telepromptSession = { token, fileId };
    void this.runTelepromptHeartbeat(token, fileId);
  }

  private stopTelepromptSession(): void {
    this.telepromptSession?.token.cancel();
    this.telepromptSession = null;
  }

  private async runTelepromptHeartbeat(token: OperationToken, fileId: string): Promise<void> {
    if (!(await this.waitForGlassesApp(G2Sid.UI_TELEPROMPT, token))) return;
    while (!token.cancelled && !this.disposed) {
      const active = await sleepMs(this.options.telepromptHeartbeatMs, token);
      if (!active || token.cancelled || this.disposed) return;
      const state = this.getState();
      if (!state.teleprompt.active) return;
      const record = this.host.activeLink('g2_r');
      if (record === undefined || !this.host.getSnapshot().g2.right.ready) return;
      const payload = TelepromptProto.heartBeat(
        this.fireAndForgetMagic(),
        {
          appPageId: state.teleprompt.page,
          appLineId: 0,
          osPageId: state.teleprompt.page,
          osLineId: 0,
        },
      );
      const outcome = await this.g2Link.writePayload(
        'g2_r',
        record.epoch,
        record.generation,
        record,
        G2Sid.UI_TELEPROMPT,
        payload,
        { syncBoth: true, label: 'TP_HB', summary: `Teleprompt heartbeat file=${fileId} page=${state.teleprompt.page}` },
      );
      if (!outcome.ok) return;
      this.log('TP_HB', `Teleprompt heartbeat sent page=${state.teleprompt.page}`, { dir: 'TX' });
    }
  }

  // ---- Transcribe --------------------------------------------------------

  g2TranscribeStart(demo = false): Promise<void> {
    const operation = 'Transcribe start';
    const record = this.requireReady(operation, 'transcribe', 'write');
    if (record === null) return Promise.resolve();
    const providers = this.providerOptions.providers;
    const local = !demo && providers?.mode === 'local';
    this.transcribeToken?.cancel();
    let token: OperationToken | undefined;
    let text = '';
    return this.enqueueWithToken(record, operation, 'transcribe', 'write', async (ctx) => {
      if (!this.isCurrent(ctx)) return;
      const packets = buildTranscribeStartPackets(this.engine, this.fireAndForgetMagic, text);
      this.stopStreamsOfOtherApps(G2Sid.UI_TRANSCRIBE);
      const commands = [
        { serviceId: G2Sid.UI_TRANSCRIBE, payload: packets.start, txLabel: 'TR_START', summary: 'Transcribe start' },
        ...packets.results.map((payload, index) => ({
          serviceId: G2Sid.UI_TRANSCRIBE,
          payload,
          txLabel: 'TR_RESULT',
          summary: `Transcribe result chunk=${index + 1}/${packets.results.length}`,
          redacted: true,
        })),
        { serviceId: G2Sid.UI_TRANSCRIBE, payload: packets.heartbeat, txLabel: 'TR_HB', summary: 'Transcribe heartbeat' },
      ];
      const result = await this.writeSequence(ctx, commands);
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'transcribe', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'transcribe', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        transcribe: {
          ...state.transcribe,
          active: true,
          paused: false,
          text,
          status: local ? 'Transcript sent (no protocol ACK)' : 'Dictation demo sent (no protocol ACK)',
          error: null,
          op: sentOp('write', 'transcribe start/results sent; no protocol ACK'),
        },
      }));
    }, (operationToken) => {
      token = operationToken;
      if (local) this.transcribeToken = operationToken;
    }, async (ctx) => {
      this.update((state) => ({
        ...state,
        transcribe: {
          ...state.transcribe,
          active: true,
          paused: false,
          status: local ? 'Listening for speech' : 'Sending dictation demo',
          text: '',
          lastEvent: null,
          error: null,
          op: pendingOp('write', operation),
        },
      }));
      text = local ? await this.recognize(providers, ctx.token) : this.engine.transcribeText();
      if (!this.isCurrent(ctx)) return;
    }).finally(() => {
      if (this.transcribeToken === token) this.transcribeToken = null;
    });
  }

  g2TranscribeStop(): Promise<void> {
    this.transcribeToken?.cancel();
    return this.sendTranscribeControl(TranscribeProto.Ctrl.CLOSE, 'Transcribe stop');
  }

  g2TranscribeControl(cmd: number): Promise<void> {
    if (cmd === TranscribeProto.Ctrl.START) return this.g2TranscribeStart();
    if (cmd === TranscribeProto.Ctrl.CLOSE || cmd === TranscribeProto.Ctrl.STOP) return this.g2TranscribeStop();
    return this.sendTranscribeControl(cmd, `Transcribe control ${cmd}`);
  }

  private sendTranscribeControl(cmd: number, operation: string): Promise<void> {
    const record = this.requireReady(operation, 'transcribe', 'ack');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'transcribe', 'ack', async (ctx) => {
      this.update((state) => ({
        ...state,
        transcribe: { ...state.transcribe, status: `Sending ${operation}`, op: pendingOp('ack', operation) },
      }));
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'transcribe',
        confirmation: 'ack',
        serviceId: G2Sid.UI_TRANSCRIBE,
        txLabel: cmd === TranscribeProto.Ctrl.CLOSE ? 'TR_STOP' : 'TR_CTRL',
        summary: `Transcribe control cmd=${cmd}`,
        set: this.appWaiters,
        kind: 'transcribe',
        label: 'transcribe-ctrl',
        matches: replyTo('transcribe', (event) => event.packet.notify?.[0] === cmd),
        timeoutMessage: `Timed out waiting for Transcribe response cmd=${cmd}`,
        cancelMessage: 'Transcribe control cancelled',
        attempts: 1,
        payload: (magic) => TranscribeProto.control(magic, cmd),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'transcribe', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'transcribe', 'ack', outcome);
        return;
      }
      const closing = cmd === TranscribeProto.Ctrl.CLOSE || cmd === TranscribeProto.Ctrl.STOP;
      this.update((state) => ({
        ...state,
        transcribe: {
          ...state.transcribe,
          active: closing ? false : true,
          paused: cmd === TranscribeProto.Ctrl.PAUSE,
          status: closing ? 'Dictation stopped' : cmd === TranscribeProto.Ctrl.PAUSE ? 'Dictation paused' : 'Dictation resumed',
          lastEvent: `Control cmd=${cmd}`,
          error: null,
          op: confirmedOp('ack', `transcribe control ${cmd} acknowledged`),
        },
      }));
    });
  }

  // ---- Conversate --------------------------------------------------------

  get usesAppleInference(): boolean {
    const providers = this.providerOptions.providers;
    return providers?.mode === 'local' && providers.source === 'apple';
  }

  g2ConversateStart(input?: string, demo = false): Promise<void> {
    const operation = 'Conversate start';
    const record = this.requireReady(operation, 'conversate', 'write');
    if (record === null) return Promise.resolve();
    this.stopConversateStream();
    const session = { token: new OperationToken() };
    this.conversateSession = session;
    let conversation: { transcript?: string; summary?: string } = {};
    let fallback: string | undefined;
    return this.enqueueWithToken(record, operation, 'conversate', 'write', async (ctx) => {
      if (session.token.cancelled) {
        this.markCancelledWithinTask(operation, 'conversate', 'write');
        return;
      }
      if (!this.isCurrent(ctx) || session.token.cancelled) return;
      const packets = buildConversateStartPackets(this.engine, this.fireAndForgetMagic, conversation.transcript);
      this.stopStreamsOfOtherApps(G2Sid.UI_CONVERSATE);
      const result = await this.writePayload(ctx, G2Sid.UI_CONVERSATE, packets.start, 'CONV_START', 'Conversate start');
      if (!this.isCurrent(ctx) || session.token.cancelled) {
        this.markCancelledWithinTask(operation, 'conversate', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'conversate', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        conversate: {
          ...state.conversate,
          active: true,
          paused: false,
          status: 'Conversation started',
          turns: [],
          tags: [],
          summary: null,
          mode: 1,
          error: null,
          op: sentOp('write', 'conversate start sent; transcript streams; no protocol ACK'),
        },
      }));
      const steps = packets.turns.flatMap((line, index) => {
        const final = index === packets.turns.length - 1;
        const after = (): void => this.update((state) => ({
          ...state,
          conversate: {
            ...state.conversate,
            turns: [...state.conversate.turns, line.turn].slice(-30),
            tags: line.tagText === null ? state.conversate.tags : [...state.conversate.tags, line.tagText].slice(-20),
            status: demo ? 'Conversation demo' : fallback ? `Mock conversation. ${fallback}`
              : final ? 'Conversation transcription complete' : 'Transcribing conversation',
            active: state.conversate.active && !final,
          },
        }));
        const text = { payload: () => line.packet, txLabel: 'CONV_TEXT', summary: 'Conversate transcript chunk' };
        if (line.tag === null) return [{ ...text, delayMs: 600, after }];
        const tag = line.tag;
        return [
          { ...text, delayMs: 80 },
          { payload: () => tag, txLabel: 'CONV_TAG', summary: 'Conversate tag', delayMs: 600, after },
        ];
      });
      void this.runAppStream(session.token, ctx.record, {
        operation: 'Conversate stream',
        section: 'conversate',
        serviceId: G2Sid.UI_CONVERSATE,
        ready: async () => await this.waitForGlassesApp(G2Sid.UI_CONVERSATE, session.token)
          && await sleepMs(this.scaledMs(CONVERSATE_LOADING_MS), session.token),
        isLive: () => this.getState().conversate.active,
        isPaused: () => this.getState().conversate.paused,
        heartbeat: { payload: () => ConversateProto.heartbeat(this.fireAndForgetMagic()), txLabel: 'CONV_HB' },
        steps,
        onEnd: () => this.update((state) => ({
          ...state,
          conversate: { ...state.conversate, summary: conversation.summary ?? this.engine.conversateSummary(state.conversate.turns) },
        })),
      });
    }, undefined, async (ctx) => {
      this.update((state) => ({
        ...state,
        conversate: { ...state.conversate, status: 'Starting conversation', error: null, op: pendingOp('write', operation) },
      }));
      const providers = this.providerOptions.providers;
      let transcript = input?.trim() || undefined;
      ({ value: conversation, fallback } = await runInference<{
        transcript?: string;
        summary?: string;
      }>(
        demo ? { mode: 'mock' } : providers, session.token.signal,
        async (local) => {
          transcript ??= await this.recognize(local, session.token);
          if (session.token.cancelled) throw new Error('Conversation cancelled.');
          const summary = await local.ai.summarize([transcript], session.token.signal);
          return { transcript, summary };
        },
        () => transcript ? { transcript } : {},
      ));
      if (!this.isCurrent(ctx) || session.token.cancelled) return;
    });
  }

  private stopConversateStream(): void {
    this.conversateSession?.token.cancel();
    this.conversateSession = null;
  }

  g2ConversateControl(cmd: number): Promise<void> {
    if (cmd === ConversateProto.Ctrl.START) return this.g2ConversateStart();
    const operation = `Conversate control ${cmd}`;
    const sentCtrl = cmd === ConversateProto.Ctrl.PAUSE || cmd === ConversateProto.Ctrl.RESUME || cmd === ConversateProto.Ctrl.CONFIG
      ? cmd
      : ConversateProto.Ctrl.CLOSE;
    const record = this.requireReady(operation, 'conversate', 'ack');
    if (record === null) return Promise.resolve();
    if (sentCtrl === ConversateProto.Ctrl.CLOSE) this.stopConversateStream();
    return this.enqueueWithToken(record, operation, 'conversate', 'ack', async (ctx) => {
      this.update((state) => ({
        ...state,
        conversate: { ...state.conversate, status: `Sending ${operation}`, op: pendingOp('ack', operation) },
      }));
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'conversate',
        confirmation: 'ack',
        serviceId: G2Sid.UI_CONVERSATE,
        txLabel: 'CONV_CTRL',
        summary: `Conversate control cmd=${cmd}`,
        set: this.appWaiters,
        kind: 'conversate',
        label: 'conversate-ctrl',
        matches: replyTo('conversate', (event) => event.packet.cmdId === ConversateProto.Cmd.COMM_RESP),
        timeoutMessage: `Timed out waiting for Conversate response cmd=${cmd}`,
        cancelMessage: 'Conversate control cancelled',
        attempts: 1,
        payload: (magic) => {
          switch (cmd) {
            case ConversateProto.Ctrl.PAUSE:
              return ConversateProto.pause(magic);
            case ConversateProto.Ctrl.RESUME:
              return ConversateProto.resume(magic);
            case ConversateProto.Ctrl.CONFIG:
              return ConversateProto.config(magic, CONVERSATE_SETTINGS);
            default:
              return ConversateProto.close(magic);
          }
        },
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'conversate', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'conversate', 'ack', outcome);
        return;
      }
      const closing = sentCtrl === ConversateProto.Ctrl.CLOSE;
      this.update((state) => ({
        ...state,
        conversate: {
          ...state.conversate,
          active: closing ? false : state.conversate.active || cmd === ConversateProto.Ctrl.RESUME,
          paused: cmd === ConversateProto.Ctrl.PAUSE,
          status: closing ? 'Conversation closed' : cmd === ConversateProto.Ctrl.PAUSE ? 'Conversation paused' : cmd === ConversateProto.Ctrl.CONFIG ? 'Settings sent' : 'Conversation resumed',
          error: null,
          op: confirmedOp('ack', `conversate control ${cmd} acknowledged`),
        },
      }));
    });
  }

  // ---- Navigation --------------------------------------------------------

  g2NavigationStart(destination: string, instruction = 'Go straight, then turn right', transportMode = 1): Promise<void> {
    const operation = 'Navigation start';
    const dest = destination.trim() || 'Seoul Station';
    const firstInstruction = instruction.trim() || 'Go straight, then turn right';
    const record = this.requireReady(operation, 'navigation', 'write');
    if (record === null) return Promise.resolve();
    // Claim the session before queueing so a later start, stop or arrive supersedes this one.
    this.navigationSession?.token.cancel();
    const session = { token: new OperationToken() };
    this.navigationSession = session;
    return this.enqueueWithToken(record, operation, 'navigation', 'write', async (ctx) => {
      if (session.token.cancelled) {
        this.markCancelledWithinTask(operation, 'navigation', 'write');
        return;
      }
      this.update((state) => ({
        ...state,
        navigation: {
          ...state.navigation,
          active: true,
          status: 'Starting navigation',
          destination: dest,
          instruction: firstInstruction,
          transportMode,
          distance: '120m',
          ticks: 0,
          error: null,
          op: pendingOp('write', operation),
        },
      }));
      if (this.arrivalPage !== null) {
        await sleepMs(this.scaledMs(ARRIVAL_PAGE_MS), this.arrivalPage);
        this.arrivalPage = null;
        if (!this.isCurrent(ctx) || session.token.cancelled) {
          this.markCancelledWithinTask(operation, 'navigation', 'write');
          return;
        }
      }
      const packets = buildNavigationStartPackets(dest, this.fireAndForgetMagic);
      this.stopStreamsOfOtherApps(G2Sid.UI_NAVIGATION);
      const result = await this.writeSequence(
        ctx,
        packets.map((payload, index) => ({
          serviceId: G2Sid.UI_NAVIGATION,
          payload,
          txLabel: index === 0 ? 'NAV_START' : 'NAV_FAV',
          summary: `Navigation start step=${index + 1}`,
        })),
      );
      if (!this.isCurrent(ctx) || session.token.cancelled) {
        this.markCancelledWithinTask(operation, 'navigation', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'navigation', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        navigation: {
          ...state.navigation,
          active: true,
          status: 'Navigation started',
          distance: '120m',
          ticks: 0,
          error: null,
          op: sentOp('write', 'navigation start/favorites sent; ticks follow'),
        },
      }));
      void this.runNavigationTicks(session.token, record, dest);
    });
  }

  private async runNavigationTicks(
    token: OperationToken,
    record: ActiveLink,
    destination: string,
  ): Promise<void> {
    for (let tick = 1; tick <= 6; tick += 1) {
      const active = await sleepMs(this.options.navigationTickMs, token);
      if (!active || token.cancelled || this.disposed) return;
      if (!this.host.getSnapshot().g2.right.ready || !this.host.isCurrentLink('g2_r', record.epoch, record.generation, record.connection)) {
        token.cancel();
        return;
      }
      const current = this.getState().navigation;
      if (!current.active) return;
      const packets = buildNavigationTickPackets({
        destination,
        tick,
        transportMode: current.transportMode ?? 1,
        nextMagic: this.fireAndForgetMagic,
      });
      const ctx: OpContext = {
        token,
        record,
        role: 'g2_r',
        epoch: record.epoch,
        generation: record.generation,
      };
      const commands = [
        { serviceId: G2Sid.UI_NAVIGATION, payload: packets.basicInfo, txLabel: 'NAV_INFO', summary: `Navigation basic info tick=${tick}` },
        { serviceId: G2Sid.UI_NAVIGATION, payload: packets.heartbeat, txLabel: 'NAV_HB', summary: 'Navigation heartbeat' },
      ];
      if (packets.arrive !== null) {
        commands.push({ serviceId: G2Sid.UI_NAVIGATION, payload: packets.arrive, txLabel: 'NAV_ARRIVE', summary: 'Navigation arrive' });
      }
      const result = await this.writeSequence(ctx, commands);
      if (!result.ok) {
        if (!token.cancelled && !this.disposed) {
          this.recordFailure('Navigation tick', result.error.code, result.error.message, 'navigation', 'write');
        }
        return;
      }
      this.update((state) => ({
        ...state,
        navigation: {
          ...state.navigation,
          active: !packets.arrived,
          distance: packets.arrived ? '0m' : packets.remainDistance,
          ticks: tick,
          status: packets.arrived ? 'Arrived at destination' : `Navigating · remaining distance ${packets.remainDistance}`,
          op: packets.arrived
            ? sentOp('write', 'navigation arrive sent; no protocol ACK')
            : sentOp('write', `navigation tick ${tick} sent`),
        },
      }));
      if (packets.arrived) {
        if (this.navigationSession?.token === token) this.navigationSession = null;
        this.arrivalPage = new OperationToken();
        return;
      }
    }
  }

  g2NavigationStop(): Promise<void> {
    const operation = 'Navigation stop';
    this.navigationSession?.token.cancel();
    this.navigationSession = null;
    const record = this.requireReady(operation, 'navigation', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'navigation', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        navigation: { ...state.navigation, active: false, status: 'Ending navigation', op: pendingOp('write', operation) },
      }));
      const result = await this.writePayload(
        ctx,
        G2Sid.UI_NAVIGATION,
        NavigationProto.stop(this.fireAndForgetMagic()),
        'NAV_STOP',
        'Navigation stop',
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'navigation', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'navigation', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        navigation: {
          ...state.navigation,
          active: false,
          status: 'Navigation ended (no protocol ACK)',
          error: null,
          op: sentOp('write', 'navigation stop sent; no protocol ACK'),
        },
      }));
    });
  }

  g2NavigationArrive(): Promise<void> {
    const operation = 'Navigation arrive';
    this.navigationSession?.token.cancel();
    this.navigationSession = null;
    const record = this.requireReady(operation, 'navigation', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'navigation', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        navigation: { ...state.navigation, status: 'Sending arrive', op: pendingOp('write', operation) },
      }));
      const result = await this.writePayload(
        ctx,
        G2Sid.UI_NAVIGATION,
        NavigationProto.arrive(this.fireAndForgetMagic()),
        'NAV_ARRIVE',
        'Navigation arrive',
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'navigation', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'navigation', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        navigation: {
          ...state.navigation,
          active: false,
          distance: '0m',
          status: 'Arrived at destination (no protocol ACK)',
          error: null,
          op: sentOp('write', 'navigation arrive sent; no protocol ACK'),
        },
      }));
      this.arrivalPage = new OperationToken();
    });
  }

  g2NavigationRecalc(): Promise<void> {
    const operation = 'Navigation recalc';
    const record = this.requireReady(operation, 'navigation', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'navigation', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        navigation: { ...state.navigation, status: 'Sending route recalc', op: pendingOp('write', operation) },
      }));
      const result = await this.writePayload(
        ctx,
        G2Sid.UI_NAVIGATION,
        NavigationProto.recalc(this.fireAndForgetMagic()),
        'NAV_RECALC',
        'Navigation recalc',
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'navigation', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'navigation', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        navigation: {
          ...state.navigation,
          status: 'Route recalculated sent (no protocol ACK)',
          error: null,
          op: sentOp('write', 'navigation recalc sent; no protocol ACK'),
        },
      }));
    });
  }

  g2NavigationSwitchTransport(method: number): Promise<void> {
    const operation = `Navigation switch transport ${method}`;
    if (!this.getState().navigation.active) {
      this.update((state) => ({
        ...state,
        navigation: {
          ...state.navigation,
          transportMode: method,
          status: `Transport mode ${method} applies to the next navigation`,
          error: null,
          op: sentOp('local', `transport ${method} selected for the next navigation`),
        },
      }));
      return Promise.resolve();
    }
    const record = this.requireReady(operation, 'navigation', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'navigation', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        navigation: { ...state.navigation, status: 'Switching transport mode', op: pendingOp('write', operation) },
      }));
      const result = await this.writePayload(
        ctx,
        G2Sid.UI_NAVIGATION,
        buildNavigationInfoPacket({
          destination: this.getState().navigation.destination ?? '',
          tick: this.getState().navigation.ticks,
          transportMode: method,
          nextMagic: this.fireAndForgetMagic,
        }),
        'NAV_TRANSPORT',
        `Navigation switch transport method=${method}`,
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'navigation', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'navigation', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        navigation: {
          ...state.navigation,
          transportMode: method,
          status: `Transport mode switch: ${method} (no protocol ACK)`,
          error: null,
          op: sentOp('write', `transport switch ${method} sent; no protocol ACK`),
        },
      }));
    });
  }

  // ---- Terminal ----------------------------------------------------------

  g2TerminalOpenDemo(): Promise<void> {
    const operation = 'Terminal open demo';
    const record = this.requireReady(operation, 'terminal', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'terminal', 'write', async (ctx) => {
      const agents = ['Even AI Demo', 'G2 Assistant'];
      const sessionId = this.terminalSessionId !== 0 ? this.terminalSessionId : null;
      this.update((state) => ({
        ...state,
        terminal: { ...state.terminal, status: 'Opening terminal', op: pendingOp('write', operation) },
      }));
      this.stopStreamsOfOtherApps(G2Sid.UI_TERMINAL);
      const result = await this.writePayload(
        ctx,
        G2Sid.UI_TERMINAL,
        buildTerminalOpenPacket(agents, sessionId, this.fireAndForgetMagic),
        'TERM_OPEN',
        'Terminal open demo',
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'terminal', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'terminal', 'write', result);
        return;
      }
      this.startTerminalHeartbeat();
      this.update((state) => ({
        ...state,
        terminal: {
          ...state.terminal,
          open: true,
          agents,
          status: 'Terminal open (no protocol ACK)',
          error: null,
          op: sentOp('write', 'terminal open sent; no protocol ACK'),
        },
      }));
    });
  }

  g2TerminalAsk(prompt: string): Promise<void> {
    const operation = 'Terminal ask';
    const text = prompt.trim() || 'What is on my schedule today?';
    const record = this.requireReady(operation, 'terminal', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'terminal', 'write', async (ctx) => {
      if (this.terminalSessionId === 0) this.terminalSessionId = ++this.terminalSeq;
      const sessionId = this.terminalSessionId;
      const answer = this.engine.aiAnswer(text);
      this.update((state) => ({
        ...state,
        terminal: {
          ...state.terminal,
          open: true,
          sessionId,
          query: text,
          status: 'Sending terminal question',
          op: pendingOp('write', operation),
        },
      }));
      const result = await this.writeTerminalAnswer(ctx, text, sessionId, answer);
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'terminal', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'terminal', 'write', result);
        return;
      }
      const now = this.engine.nowText();
      this.update((state) => ({
        ...state,
        terminal: {
          ...state.terminal,
          open: true,
          sessionId,
          query: text,
          lines: [
            ...state.terminal.lines,
            { kind: 'user' as const, text, time: now },
            { kind: 'assistant' as const, text: answer, time: now },
          ].slice(-30),
          status: 'Response complete (no protocol ACK)',
          error: null,
          op: sentOp('write', 'terminal question/answer sent; no protocol ACK'),
        },
      }));
      this.log('TERM_ASK', `Terminal demo response sent session=${sessionId} promptLen=${text.length}`, { redacted: true });
    });
  }

  /** Sends a question and its answer to the open terminal. */
  private async writeTerminalAnswer(ctx: OpContext, prompt: string, sessionId: number, answer: string) {
    const contentId = this.terminalContentId;
    this.terminalContentId += 2;
    const [list, ...lines] = buildTerminalAskPackets({ prompt, sessionId, contentId, answer, nextMagic: this.fireAndForgetMagic })
      .map((packet) => ({ serviceId: G2Sid.UI_TERMINAL, ...packet }));
    const ready = this.terminalShown.sessionId === sessionId
      ? await this.writeSequence(ctx, [list!])
      : await this.turnToTerminalSession(ctx, sessionId, [list!]);
    return ready.ok ? this.writeSequence(ctx, lines) : ready;
  }

  /**
   * Turns the glasses to a session and waits until they show it: they clear the screen then, with
   * any line sent before. The session list alone does not take them out of their list of sessions.
   */
  private async turnToTerminalSession(ctx: OpContext, sessionId: number, before: readonly SequenceCommand[]) {
    const shown = new OperationToken();
    this.terminalShown.waiting.add(shown);
    try {
      const result = await this.writeSequence(ctx, [
        ...before,
        { serviceId: G2Sid.UI_TERMINAL, payload: TerminalProto.sessionChange(this.fireAndForgetMagic(), sessionId), txLabel: 'TERM_SESSION', summary: 'Terminal session change' },
      ]);
      if (result.ok) await sleepMs(this.scaledMs(TERMINAL_SESSION_SHOWN_MS), shown);
      return result;
    } finally {
      this.terminalShown.waiting.delete(shown);
    }
  }

  private startTerminalHeartbeat(): void {
    this.stopTerminalHeartbeat();
    const token = new OperationToken();
    this.terminalHeartbeat = token;
    void (async () => {
      while (await sleepMs(TERMINAL_HEARTBEAT_MS, token) && !this.disposed) {
        const record = this.host.activeLink('g2_r');
        if (record === undefined || !this.host.getSnapshot().g2.right.ready) return;
        const outcome = await this.g2Link.writePayload(
          'g2_r',
          record.epoch,
          record.generation,
          record,
          G2Sid.UI_TERMINAL,
          TerminalProto.heartBeat(this.fireAndForgetMagic()),
          { syncBoth: true, label: 'TERM_HB', summary: 'Terminal heartbeat' },
        );
        if (!outcome.ok) return;
      }
    })();
  }

  private stopTerminalHeartbeat(): void {
    this.terminalHeartbeat?.cancel();
    this.terminalHeartbeat = null;
    this.terminalShown.sessionId = null;
  }

  g2TerminalClose(): Promise<void> {
    const operation = 'Terminal close';
    const record = this.requireReady(operation, 'terminal', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'terminal', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        terminal: { ...state.terminal, status: 'Closing terminal', op: pendingOp('write', operation) },
      }));
      this.stopTerminalHeartbeat();
      const result = await this.writePayload(
        ctx,
        G2Sid.UI_TERMINAL,
        TerminalProto.close(this.fireAndForgetMagic(), 0),
        'TERM_CLOSE',
        'Terminal close',
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'terminal', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'terminal', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        terminal: {
          ...state.terminal,
          open: false,
          status: 'Terminal closed (no protocol ACK)',
          error: null,
          op: sentOp('write', 'terminal close sent; no protocol ACK'),
        },
      }));
    });
  }

  // ---- Dashboard / Menu / Onboarding / DashboardExt ----------------------

  g2PushDashboardDemo(): Promise<void> {
    const operation = 'Dashboard demo push';
    const record = this.requireReady(operation, 'dashboard', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'dashboard', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        dashboard: { ...state.dashboard, status: 'Sending dashboard demo', op: pendingOp('write', operation) },
      }));
      const packets = buildDashboardDemoPackets(this.engine, this.fireAndForgetMagic);
      const result = await this.writeSequence(ctx, [
        { serviceId: G2Sid.UI_DASHBOARD, payload: packets.weather, txLabel: 'DASH_WEATHER', summary: 'Dashboard weather' },
        { serviceId: G2Sid.UI_DASHBOARD, payload: packets.schedules, txLabel: 'DASH_SCHEDULE', summary: 'Dashboard schedule' },
      ]);
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'dashboard', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'dashboard', 'write', result);
        return;
      }
      const data = this.engine.snapshot().data;
      const widgets = [
        {
          kind: 'weather',
          title: 'weather',
          lines: [`${data.weather.city} ${data.weather.condition}`, `${data.weather.tempC}°C`],
        },
        {
          kind: 'schedule',
          title: 'schedule',
          lines: data.events.map((event) => `${event.time} ${event.title}`),
        },
      ];
      this.update((state) => ({
        ...state,
        dashboard: {
          ...state.dashboard,
          active: true,
          status: 'Dashboard data sent (no protocol ACK)',
          widgets,
          lastSync: this.engine.nowText(),
          error: null,
          op: sentOp('write', 'dashboard weather/schedule sent; no protocol ACK'),
        },
      }));
    });
  }

  g2PushHealthSnapshot(): Promise<void> {
    const operation = 'Health snapshot push';
    const record = this.requireReady(operation, 'health', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'health', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        health: { ...state.health, lastSent: 'Sending snapshot', op: pendingOp('write', operation) },
      }));
      const packets = buildHealthSnapshotPackets(this.engine, this.fireAndForgetMagic);
      const result = await this.writeSequence(ctx, [
        { serviceId: G2Sid.UI_HEALTH, payload: packets.single, txLabel: 'HEALTH_STEPS', summary: 'Health steps single' },
        { serviceId: G2Sid.UI_HEALTH, payload: packets.mult, txLabel: 'HEALTH_MULT', summary: 'Health mult data' },
        { serviceId: G2Sid.UI_HEALTH, payload: packets.sleep, txLabel: 'HEALTH_SLEEP', summary: 'Health sleep detail' },
      ]);
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'health', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'health', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        health: {
          ...state.health,
          lastSent: 'Health snapshot sent (no protocol ACK)',
          lastUpdated: this.engine.nowText(),
          error: null,
          op: sentOp('write', 'health snapshot sent; no protocol ACK'),
        },
      }));
    });
  }

  g2PushMenuInfo(): Promise<void> {
    const operation = 'Menu info push';
    const record = this.requireReady(operation, 'menu', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'menu', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        menu: { ...state.menu, status: 'Sending menu info', op: pendingOp('write', operation) },
      }));
      const result = await this.writePayload(
        ctx,
        G2Sid.UI_MENU,
        buildMenuInfoPacket(this.engine, this.fireAndForgetMagic),
        'MENU_INFO',
        `Menu info items=${this.engine.menuItems().length}`,
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'menu', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'menu', 'write', result);
        return;
      }
      const items = this.engine.menuItems().map((item) => ({
        itemType: item.itemType,
        iconNum: item.iconNum,
        name: item.itemName,
        appId: item.itemAppId,
      }));
      this.update((state) => ({
        ...state,
        menu: {
          ...state.menu,
          items,
          status: `Menu info sent (${items.length})`,
          error: null,
          op: sentOp('write', 'menu info sent; no protocol ACK'),
        },
      }));
    });
  }

  g2RequestSyncInfo(): Promise<void> {
    const operation = 'SyncInfo request';
    const record = this.requireReady(operation, 'syncInfo', 'response');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'syncInfo', 'response', async (ctx) => {
      this.update((state) => ({
        ...state,
        syncInfo: { ...state.syncInfo, status: 'Requesting SyncInfo', op: pendingOp('response', operation) },
      }));
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'syncInfo',
        confirmation: 'response',
        serviceId: G2Sid.SERVICE_SYNC_INFO,
        txLabel: 'SYNC_REQ',
        summary: 'SyncInfo request',
        set: this.appWaiters,
        kind: 'sync-info',
        label: 'sync-info',
        timeoutMessage: 'Timed out waiting for SyncInfo OS_NOTIFY',
        cancelMessage: 'SyncInfo request cancelled',
        // The device answers with its own magic (see the Rust emulator's handle_syncinfo), so any OS_NOTIFY after the request answers it.
        matches: (event) => event.kind === 'sync-info' && event.cmd === SyncInfoProto.Cmd.OS_NOTIFY,
        payload: (magic) => buildSyncInfoRequestPacket(() => magic),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'syncInfo', 'response');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'syncInfo', 'response', outcome);
        return;
      }
      if (outcome.value.kind !== 'sync-info' || outcome.value.ids === null) {
        this.failContext(ctx, operation, 'syncInfo', 'response', { ok: false, error: { code: 'malformed_ack', message: 'SyncInfo notify did not include app ids', retryable: false } });
        return;
      }
      const ids = outcome.value.ids;
      this.update((state) => ({
        ...state,
        syncInfo: {
          ...state.syncInfo,
          backgroundAppId: ids.backgroundAppId,
          foregroundAppId: ids.foregroundAppId,
          status: `SyncInfo bg=${ids.backgroundAppId} fg=${ids.foregroundAppId}`,
          error: null,
          op: confirmedOp('response', 'SyncInfo OS_NOTIFY received'),
        },
      }));
    });
  }

  g2SetLanguageIndex(index: number): Promise<void> {
    const operation = `Module language ${index}`;
    const record = this.requireReady(operation, 'syncInfo', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'syncInfo', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        syncInfo: { ...state.syncInfo, status: 'Sending module language', op: pendingOp('write', operation) },
      }));
      const result = await this.writePayload(
        ctx,
        G2Sid.SERVICE_MODULE_CONFIGURE,
        buildLanguageIndexPacket(index, this.fireAndForgetMagic),
        'MOD_LANG',
        `Module language index=${index}`,
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'syncInfo', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'syncInfo', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        syncInfo: {
          ...state.syncInfo,
          languageIndex: index,
          status: `Sent language: ${settingLabel(languageOptions, index)}`,
          error: null,
          op: sentOp('write', `Sent ${settingLabel(languageOptions, index)}. The glasses do not confirm this change.`),
        },
      }));
    });
  }

  g2SetDashboardAutoClose(value: number): Promise<void> {
    const operation = `Dashboard auto-close ${value}`;
    const record = this.requireReady(operation, 'syncInfo', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'syncInfo', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        syncInfo: { ...state.syncInfo, status: 'Sending auto-close', op: pendingOp('write', operation) },
      }));
      const result = await this.writePayload(
        ctx,
        G2Sid.SERVICE_MODULE_CONFIGURE,
        buildDashboardAutoClosePacket(value, this.fireAndForgetMagic),
        'MOD_AUTOCLOSE',
        `Dashboard auto-close value=${value}`,
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'syncInfo', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'syncInfo', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        syncInfo: {
          ...state.syncInfo,
          dashboardAutoClose: value,
          status: `Sent dashboard timeout: ${settingLabel(dashboardOptions, value)}`,
          error: null,
          op: sentOp('write', `Sent ${settingLabel(dashboardOptions, value)}. The glasses do not confirm this change.`),
        },
      }));
    });
  }

  g2SendOnboarding(processId: number, subProcessId: number | null = null): Promise<void> {
    const operation = `Onboarding ${processId}`;
    const record = this.requireReady(operation, 'onboarding', 'write');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'onboarding', 'write', async (ctx) => {
      this.update((state) => ({
        ...state,
        onboarding: { ...state.onboarding, status: 'Sending onboarding', op: pendingOp('write', operation) },
      }));
      const result = await this.writePayload(
        ctx,
        G2Sid.UI_ONBOARDING,
        buildOnboardingPacket(processId, subProcessId, this.fireAndForgetMagic),
        'ONB_CFG',
        `Onboarding process=${processId} sub=${subProcessId ?? '-'}`,
      );
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'onboarding', 'write');
        return;
      }
      if (!result.ok) {
        this.failContext(ctx, operation, 'onboarding', 'write', result);
        return;
      }
      this.update((state) => ({
        ...state,
        onboarding: {
          ...state.onboarding,
          processId,
          subProcessId,
          status: `Onboarding process ${processId} sent (no protocol ACK)`,
          error: null,
          op: sentOp('write', 'onboarding config sent; no protocol ACK'),
        },
      }));
    });
  }

  g2DashboardExtSetPos(pos: number): void {
    const value = Math.min(2, Math.max(0, Math.trunc(pos)));
    this.update((state) => ({
      ...state,
      dashboard: { ...state.dashboard, extPos: value, extUploadStatus: `Position set ${value}`, op: sentOp('local', `position ${value}`) },
    }));
  }

  g2DashboardExtToggleWidget(seq: number): void {
    this.update((state) => {
      const current = state.dashboard.extWidgets;
      const next = current.includes(seq)
        ? current.filter((value) => value !== seq)
        : [...current, seq];
      return { ...state, dashboard: { ...state.dashboard, extWidgets: next, op: sentOp('local', 'widget order updated') } };
    });
  }

  g2DashboardExtMoveWidget(seq: number, forward: boolean): void {
    this.update((state) => {
      const next = [...state.dashboard.extWidgets];
      const index = next.indexOf(seq);
      if (index < 0) return state;
      const target = forward ? index - 1 : index + 1;
      if (target < 0 || target >= next.length) return state;
      const [value] = next.splice(index, 1);
      if (value === undefined) return state;
      next.splice(target, 0, value);
      return { ...state, dashboard: { ...state.dashboard, extWidgets: next, op: sentOp('local', 'widget moved') } };
    });
  }

  g2DashboardExtSetUserExt(input: {
    readonly name: string;
    readonly mini: boolean;
    readonly layoutX: number;
    readonly layoutY: number;
    readonly layoutHeight: number;
    readonly layoutLength: number;
  }): void {
    this.update((state) => ({
      ...state,
      dashboard: {
        ...state.dashboard,
        extUserExtName: sanitizePersistableText(input.name.trim() || 'Custom widget', 120),
        extMini: input.mini,
        extLayoutX: Math.trunc(input.layoutX),
        extLayoutY: Math.trunc(input.layoutY),
        extLayoutHeight: Math.max(0, Math.trunc(input.layoutHeight)),
        extLayoutLength: Math.max(0, Math.trunc(input.layoutLength)),
        op: sentOp('local', 'user extension config updated'),
      },
    }));
  }

  g2PreviewDashboardExtLayout(): void {
    const state = this.getState().dashboard;
    const built = buildDashboardExtLayoutFile({
      extPos: state.extPos,
      extWidgets: state.extWidgets,
      extUserExtName: state.extUserExtName,
      extMini: state.extMini,
      extLayoutX: state.extLayoutX,
      extLayoutY: state.extLayoutY,
      extLayoutHeight: state.extLayoutHeight,
      extLayoutLength: state.extLayoutLength,
    });
    this.update((current) => ({
      ...current,
      dashboard: {
        ...current.dashboard,
        extVersion: built.parsed.version,
        extHash: built.parsed.hash,
        extLayoutHash: built.parsed.hash,
        extLastFileSize: built.bytes.length,
        extFragments: built.fragments.length,
        extUploadStatus: built.rejection ?? `Layout file created: ${built.bytes.length}B / ${built.fragments.length} fragments (pos=${built.parsed.pos}, widgets=${built.parsed.widgetSeq.join(',')})`,
        op: built.rejection === null
          ? sentOp('local', 'layout file generated')
          : failedOp('local', 'layout file generation', built.rejection),
      },
    }));
    this.log('DEXT_PREVIEW', `DashboardExt layout generated ${built.bytes.length}B fragments=${built.fragments.length} hash=${built.parsed.hash.slice(0, 16)}`, {
      dir: 'SYS',
    });
  }

  g2RequestDashboardExtInfo(): Promise<void> {
    const operation = 'DashboardExt file info';
    const record = this.requireReady(operation, 'dashboard', 'response');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'dashboard', 'response', async (ctx) => {
      this.update((state) => ({
        ...state,
        dashboard: {
          ...state.dashboard,
          extInfoStatus: 'Requesting PB file info',
          op: pendingOp('response', operation),
        },
      }));
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'dashboard',
        confirmation: 'response',
        serviceId: G2Sid.SERVICE_MODULE_DASHBOARD_EXT,
        txLabel: 'DEXT_INFO',
        summary: 'DashboardExt request file info',
        set: this.dashboardExtWaiters,
        kind: 'dashboard-ext',
        label: 'dashboard-ext-info',
        expectedCmd: DashboardExtLayout.CMD_RESPONSE_INFO,
        timeoutMessage: 'Timed out waiting for DashboardExt file info response',
        cancelMessage: 'DashboardExt file info request cancelled',
        payload: (magic) => buildDashboardExtInfoRequest(() => magic),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'dashboard', 'response');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'dashboard', 'response', outcome);
        return;
      }
      if (outcome.value.kind !== 'dashboard-ext' || outcome.value.packet.pbInfo === null) {
        this.failContext(ctx, operation, 'dashboard', 'response', { ok: false, error: { code: 'malformed_ack', message: 'DashboardExt info response missing pbInfo', retryable: false } });
        return;
      }
      const info = outcome.value.packet.pbInfo;
      this.update((state) => ({
        ...state,
        dashboard: {
          ...state.dashboard,
          extInfoStatus: `File info received: exists=${String(info.exists !== 0)} version=${info.version} hash=${info.hash}`,
          extFileExists: info.exists !== 0,
          extVersion: info.version,
          extHash: info.hash,
          status: 'DashboardExt file info received',
          lastSync: this.engine.nowText(),
          error: null,
          op: confirmedOp('response', 'DashboardExt file info received'),
        },
      }));
    });
  }

  g2UploadDashboardExtLayout(): Promise<void> {
    const operation = 'DashboardExt layout upload';
    const record = this.requireReady(operation, 'dashboard', 'ack');
    if (record === null) return Promise.resolve();
    const state = this.getState().dashboard;
    const built = buildDashboardExtLayoutFile({
      extPos: state.extPos,
      extWidgets: state.extWidgets,
      extUserExtName: state.extUserExtName,
      extMini: state.extMini,
      extLayoutX: state.extLayoutX,
      extLayoutY: state.extLayoutY,
      extLayoutHeight: state.extLayoutHeight,
      extLayoutLength: state.extLayoutLength,
    });
    if (built.rejection !== null) {
      this.recordFailure(operation, 'invalid_layout', built.rejection, 'dashboard', 'ack');
      return Promise.resolve();
    }
    const sessionId = Math.max(1, (Math.trunc(this.host.clock.date.now().getTime() / 16) & 0x7f));
    return this.enqueueWithToken(record, operation, 'dashboard', 'ack', async (ctx) => {
      const upload: DashboardExtUpload = { generation: ctx.generation, phase: 'preparing', early: new Map() };
      this.dashboardExtUpload = upload;
      try {
        await this.uploadDashboardExtLayout(ctx, operation, upload, built, sessionId);
      } finally {
        if (this.dashboardExtUpload === upload) this.dashboardExtUpload = null;
      }
    });
  }

  private async uploadDashboardExtLayout(
    ctx: OpContext,
    operation: string,
    upload: DashboardExtUpload,
    built: ReturnType<typeof buildDashboardExtLayoutFile>,
    sessionId: number,
  ): Promise<void> {
    this.update((current) => ({
      ...current,
      dashboard: {
        ...current.dashboard,
        extVersion: built.parsed.version,
        extHash: built.parsed.hash,
        extLayoutHash: built.parsed.hash,
        extLastFileSize: built.bytes.length,
        extFragments: built.fragments.length,
        extSessionId: sessionId,
        extUploadProgress: 0,
        extUploadStatus: 'Preparing upgrade request',
        error: null,
        op: pendingOp('ack', operation),
      },
    }));
    const upgrade = await this.sendAckCommand(ctx, {
      operation,
      section: 'dashboard',
      confirmation: 'ack',
      serviceId: G2Sid.SERVICE_MODULE_DASHBOARD_EXT,
      txLabel: 'DEXT_UPGRADE_REQ',
      summary: 'DashboardExt request upgrade',
      set: this.dashboardExtWaiters,
      kind: 'dashboard-ext',
      label: 'dashboard-ext-upgrade',
      expectedCmd: DashboardExtLayout.CMD_RESPONSE_UPGRADE,
      timeoutMessage: 'Timed out waiting for DashboardExt upgrade response',
      cancelMessage: 'DashboardExt layout upload cancelled',
      payload: (magic) => {
        upload.phase = 'awaiting-start';
        return buildDashboardExtUpgradeRequest(() => magic);
      },
    });
    if (!this.isCurrent(ctx)) {
      this.markCancelledWithinTask(operation, 'dashboard', 'ack');
      return;
    }
    if (!upgrade.ok) {
      this.failContext(ctx, operation, 'dashboard', 'ack', upgrade);
      return;
    }
    const start = await this.waitForDashboardExtPush(
      ctx,
      upload,
      DashboardExtLayout.CMD_NOTIFY_TRANSMIT_START,
    );
    if (!this.isCurrent(ctx)) {
      this.markCancelledWithinTask(operation, 'dashboard', 'ack');
      return;
    }
    if (!start.ok) {
      this.failContext(ctx, operation, 'dashboard', 'ack', start);
      return;
    }
    upload.phase = 'fragments';
    const lastIndex = built.fragments.length - 1;
    for (const [index, fragment] of built.fragments.entries()) {
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'dashboard',
        confirmation: 'ack',
        serviceId: G2Sid.SERVICE_MODULE_DASHBOARD_EXT,
        txLabel: `DEXT_DATA_F${index}`,
        summary: `DashboardExt fragment index=${index} size=${fragment.length}`,
        set: this.dashboardExtWaiters,
        kind: 'dashboard-ext',
        label: `dashboard-ext-fragment-${index}`,
        expectedCmd: DashboardExtLayout.CMD_RESPONSE_PB_FILE_DATA,
        expectedSessionId: sessionId,
        expectedFragmentIndex: index,
        expectedTotalSize: built.bytes.length,
        timeoutMessage: `Timed out waiting for DashboardExt fragment ${index} ACK`,
        cancelMessage: 'DashboardExt layout upload cancelled',
        attempts: 3,
        payload: (magic) => {
          if (index === lastIndex) upload.phase = 'awaiting-success';
          return buildDashboardExtDataPacket({
            sessionId,
            totalSize: built.bytes.length,
            fragmentIndex: index,
            data: fragment,
            nextMagic: () => magic,
          });
        },
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'dashboard', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'dashboard', 'ack', outcome);
        return;
      }
      const progress = Math.floor(((index + 1) * 100) / built.fragments.length);
      this.update((current) => ({
        ...current,
        dashboard: {
          ...current.dashboard,
          extUploadProgress: progress,
          extUploadStatus: `Fragment ${index + 1}/${built.fragments.length} sent`,
        },
      }));
    }
    const finalOutcome = await this.waitForDashboardExtPush(
      ctx,
      upload,
      DashboardExtLayout.CMD_NOTIFY_UPDATE_SUCCESS,
    );
    if (!this.isCurrent(ctx)) {
      this.markCancelledWithinTask(operation, 'dashboard', 'ack');
      return;
    }
    if (!finalOutcome.ok) {
      this.failContext(ctx, operation, 'dashboard', 'ack', finalOutcome);
      return;
    }
    this.update((current) => ({
      ...current,
      dashboard: {
        ...current.dashboard,
        extUploadProgress: 100,
        extUploadStatus: `Complete: layout applied (version=${built.parsed.version}, ${built.bytes.length}B)`,
        extFileExists: true,
        status: 'DashboardExt layout upload complete',
        lastSync: this.engine.nowText(),
        error: null,
        op: confirmedOp('ack', `layout applied ${built.bytes.length}B/${built.fragments.length} fragments`),
      },
    }));
    this.log('DEXT_UPLOAD', `DashboardExt layout upload complete ${built.bytes.length}B fragments=${built.fragments.length}`, { dir: 'SYS' });
  }

  private validateDashboardExtPushPacket(
    packet: DashboardExtPacket,
    expectedCmd: number,
  ): Outcome<AppInbound> {
    if (packet.cmdId !== expectedCmd) {
      return failOutcome('malformed_ack', `Unexpected DashboardExt push cmd=${packet.cmdId} expected=${expectedCmd}`, false);
    }
    const event: AppInbound = { kind: 'dashboard-ext', magic: packet.magic, packet };
    if (expectedCmd === DashboardExtLayout.CMD_NOTIFY_TRANSMIT_START) {
      if (packet.transmitStartCmd === null) {
        return failOutcome('malformed_ack', 'DashboardExt transmit start missing cmd', false);
      }
      return okOutcome(event);
    }
    if (packet.updateNotify === null) {
      return failOutcome('malformed_ack', 'DashboardExt update notification missing code', false);
    }
    if (packet.updateNotify !== 0) {
      return failOutcome('dashboard_ext_update_failed', `DashboardExt update failed cmd=${packet.updateNotify}`, false);
    }
    return okOutcome(event);
  }

  private waitForDashboardExtPush(
    ctx: OpContext,
    upload: DashboardExtUpload,
    expectedCmd: number,
  ): Promise<Outcome<AppInbound>> {
    const early = upload.early.get(expectedCmd);
    if (early !== undefined) {
      upload.early.delete(expectedCmd);
      return Promise.resolve(this.validateDashboardExtPushPacket(early, expectedCmd));
    }
    return this.g2Link.withMagic((magic) => {
      const waiter = this.waitFor(this.dashboardExtWaiters, ctx, {
        kind: 'dashboard-ext',
        magic,
        tag: { label: `push-${expectedCmd}`, expectedCmd },
        timeoutMessage: `Timed out waiting for DashboardExt callback cmd=${expectedCmd}`,
        cancelMessage: 'DashboardExt layout upload cancelled',
        matches: (event) => event.kind === 'dashboard-ext' && event.packet.cmdId === expectedCmd,
      });
      const unsubscribe = ctx.token.onCancel(() => waiter.cancel());
      return waiter.promise.finally(() => {
        unsubscribe();
        waiter.cancel();
      });
    });
  }

  // ---- EvenHub -----------------------------------------------------------

  g2EvenHubShow(title: string, body: string): Promise<void> {
    const operation = 'EvenHub text page';
    const record = this.requireReady(operation, 'evenHub', 'ack');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'evenHub', 'ack', async (ctx) => {
      this.update((state) => ({
        ...state,
        evenHub: { ...state.evenHub, imageStatus: 'Creating text page', error: null, op: pendingOp('ack', operation) },
      }));
      await this.closeOpenEvenHubPage(ctx, operation);
      const safeTitle = sanitizePersistableText(title.trim() || 'Even Kotlin', 120);
      const safeBody = sanitizePersistableText(body, MAX_NOTE_BODY_CHARS);
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'evenHub',
        confirmation: 'ack',
        serviceId: G2Sid.UI_EVENHUB,
        txLabel: 'HUB_CREATE',
        summary: `EvenHub create text page titleLen=${safeTitle.length} bodyLen=${safeBody.length}`,
        set: this.evenHubWaiters,
        kind: 'evenhub',
        label: 'evenhub-create-page',
        expectedCmd: EvenHubCmd.CREATE_PAGE_ACK,
        expectedField: 4,
        timeoutMessage: 'Timed out waiting for EvenHub create page ACK',
        cancelMessage: 'EvenHub text page cancelled',
        payload: (magic) => EvenHubProto.createPage(safeTitle, safeBody, magic),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'evenHub', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'evenHub', 'ack', outcome);
        return;
      }
      this.update((state) => ({
        ...state,
        evenHub: {
          ...state.evenHub,
          pageOpen: true,
          menuOpen: false,
          imageStatus: 'Text page open',
          lastAckField: 4,
          lastAckCode: 0,
          error: null,
          op: confirmedOp('ack', 'EvenHub create page acknowledged'),
        },
      }));
      this.startEvenHubHeartbeat();
    });
  }

  private sendEvenHubShutdown(ctx: OpContext, operation: string): Promise<Outcome<AppInbound>> {
    return this.sendAckCommand(ctx, {
      operation,
      section: 'evenHub',
      confirmation: 'ack',
      serviceId: G2Sid.UI_EVENHUB,
      txLabel: 'HUB_SHUTDOWN',
      summary: 'EvenHub shutdown',
      set: this.evenHubWaiters,
      kind: 'evenhub',
      label: 'evenhub-shutdown',
      expectedCmd: EvenHubCmd.SHUTDOWN_ACK,
      expectedField: 12,
      timeoutMessage: 'Timed out waiting for EvenHub shutdown ACK',
      cancelMessage: 'EvenHub close cancelled',
      payload: (magic) => EvenHubProto.shutdown(magic, 0),
    });
  }

  /** The firmware ignores a page created over an open one, so the open page closes first. */
  private async closeOpenEvenHubPage(ctx: OpContext, operation: string): Promise<void> {
    const { evenHub, syncInfo } = this.getState();
    const mounted = syncInfo.foregroundAppId === G2Sid.UI_EVENHUB || syncInfo.backgroundAppId === G2Sid.UI_EVENHUB;
    if (!evenHub.pageOpen && !mounted) return;
    this.stopEvenHubHeartbeat();
    const outcome = await this.sendEvenHubShutdown(ctx, operation);
    if (outcome.ok) this.update((state) => ({ ...state, evenHub: { ...state.evenHub, pageOpen: false, menuOpen: false } }));
  }

  g2EvenHubClose(): Promise<void> {
    const operation = 'EvenHub close';
    this.stopEvenHubImageToken();
    this.stopEvenHubHeartbeat();
    const record = this.requireReady(operation, 'evenHub', 'ack');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'evenHub', 'ack', async (ctx) => {
      this.update((state) => ({
        ...state,
        evenHub: { ...state.evenHub, op: pendingOp('ack', operation) },
      }));
      const outcome = await this.sendEvenHubShutdown(ctx, operation);
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'evenHub', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'evenHub', 'ack', outcome);
        return;
      }
      this.update((state) => ({
        ...state,
        evenHub: {
          ...state.evenHub,
          pageOpen: false,
          menuOpen: false,
          imageStatus: 'Closed',
          lastAckField: 12,
          lastAckCode: 10,
          error: null,
          op: confirmedOp('ack', 'EvenHub shutdown acknowledged'),
        },
      }));
    });
  }

  g2EvenHubSetImu(enable: boolean, freqMs = 200): Promise<void> {
    const operation = `EvenHub IMU ${enable ? 'enable' : 'disable'}`;
    const frequency = Math.min(1000, Math.max(100, Math.trunc(freqMs)));
    const record = this.requireReady(operation, 'evenHub', 'ack');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'evenHub', 'ack', async (ctx) => {
      this.update((state) => ({
        ...state,
        evenHub: { ...state.evenHub, imageStatus: `Sending IMU ${enable ? 'enable' : 'disable'}`, op: pendingOp('ack', operation) },
      }));
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'evenHub',
        confirmation: 'ack',
        serviceId: G2Sid.UI_EVENHUB,
        txLabel: 'HUB_IMU',
        summary: `EvenHub IMU enable=${String(enable)} freq=${frequency}`,
        set: this.evenHubWaiters,
        kind: 'evenhub',
        label: 'evenhub-imu',
        expectedCmd: EvenHubCmd.IMU_ACK,
        expectedField: 23,
        timeoutMessage: 'Timed out waiting for EvenHub IMU ACK',
        cancelMessage: 'EvenHub IMU cancelled',
        payload: (magic) => EvenHubProto.imuCtrl(enable, frequency, magic),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'evenHub', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'evenHub', 'ack', outcome);
        return;
      }
      const packet = outcome.value.kind === 'evenhub' ? outcome.value.packet : null;
      this.update((state) => ({
        ...state,
        evenHub: {
          ...state.evenHub,
          imuEnabled: enable,
          lastAckField: 23,
          lastAckCode: packet?.imuEnabled ?? packet?.responseError ?? null,
          imageStatus: `IMU ${enable ? 'enabled' : 'disabled'} (${frequency}ms)`,
          error: null,
          op: confirmedOp('ack', `IMU ${enable ? 'enabled' : 'disabled'} acknowledged`),
        },
      }));
    });
  }

  private prepareEvenHubImage(input: RawImageInput, title: string): EvenHubImageState {
    let estimated: number;
    if (input.kind === 'argb') estimated = input.pixels.length * 4;
    else if (input.kind === 'rgba') estimated = input.rgba.length;
    else if (input.kind === 'evenhub-tile') estimated = input.tile.bmp.length;
    else estimated = input.bytes.length;
    if (estimated > this.options.maxImageBytes) {
      throw new RangeError(`image input ${estimated}B exceeds limit ${this.options.maxImageBytes}B`);
    }
    const scaled = scaleRawImageToFit(normalizeRawImage(input));
    const tiles = evenHubPageTilesForImage(scaled);
    const preview = argbPreviewPngDataUri(scaled.pixels, scaled.width, scaled.height);
    return {
      title: sanitizePersistableText(title.trim() || 'Image', 120),
      tiles,
      previewWidth: scaled.width,
      previewHeight: scaled.height,
      previewPng: preview.png,
      previewDataUri: preview.dataUri,
    };
  }

  private applyPreparedImage(image: EvenHubImageState): void {
    this.currentImage = image;
    this.update((state) => ({
      ...state,
      evenHub: {
        ...state.evenHub,
        imageTitle: image.title,
        imageTiles: image.tiles.length,
        imageFragments: 0,
        imageBytes: 0,
        imagePreviewPngDataUri: image.previewDataUri,
        imagePreviewWidth: image.previewWidth,
        imagePreviewHeight: image.previewHeight,
        lastAckField: null,
        lastAckCode: null,
      },
    }));
  }

  g2EvenHubShowSampleImage(): Promise<void> {
    const pixels = EvenHubImage.samplePixels(EvenHubImage.LENS_WIDTH, EvenHubImage.LENS_HEIGHT - 32);
    const image = this.prepareEvenHubImage(
      { kind: 'argb', width: EvenHubImage.LENS_WIDTH, height: EvenHubImage.LENS_HEIGHT - 32, pixels },
      'Test image',
    );
    return this.showPreparedEvenHubImage(image);
  }

  g2EvenHubShowBitmap(input: RawImageInput, title = 'Image'): Promise<void> {
    let image: EvenHubImageState;
    try {
      image = this.prepareEvenHubImage(input, title);
    } catch (error) {
      const message = errorMessageOfText(error);
      this.recordFailure('EvenHub image prepare', 'invalid_image', message, 'evenHub', 'ack');
      return Promise.resolve();
    }
    return this.showPreparedEvenHubImage(image);
  }

  private showPreparedEvenHubImage(image: EvenHubImageState): Promise<void> {
    this.applyPreparedImage(image);
    const operation = 'EvenHub image display';
    const record = this.requireReady(operation, 'evenHub', 'ack');
    if (record === null) return Promise.resolve();
    this.stopEvenHubImageToken();
    this.stopEvenHubHeartbeat();
    return this.enqueueWithToken(record, operation, 'evenHub', 'ack', async (ctx) => {
      await this.transferImage(ctx, operation, image, 'create');
    }, (token) => {
      this.imageToken = token;
    });
  }

  g2EvenHubRebuildImage(): Promise<void> {
    const image = this.currentImage;
    if (image === null) {
      this.recordFailure('EvenHub rebuild image', 'no_image', 'No image page to rebuild', 'evenHub', 'ack');
      return Promise.resolve();
    }
    if (!this.getState().evenHub.pageOpen) {
      this.recordFailure('EvenHub rebuild image', 'no_page', 'EvenHub page is not open', 'evenHub', 'ack');
      return Promise.resolve();
    }
    const operation = 'EvenHub rebuild image';
    const record = this.requireReady(operation, 'evenHub', 'ack');
    if (record === null) return Promise.resolve();
    // The page stays open through a rebuild, so its heartbeat keeps running, as in Kotlin.
    this.stopEvenHubImageToken();
    return this.enqueueWithToken(record, operation, 'evenHub', 'ack', async (ctx) => {
      await this.transferImage(ctx, operation, image, 'rebuild');
    }, (token) => {
      this.imageToken = token;
    });
  }

  private stopEvenHubImageToken(): void {
    this.imageToken?.cancel();
    this.imageToken = null;
  }

  private async transferImage(
    ctx: OpContext,
    operation: string,
    image: EvenHubImageState,
    mode: 'create' | 'rebuild',
  ): Promise<void> {
    const setProgress = (status: string, fragments: number, bytes: number): void => {
      this.update((state) => ({
        ...state,
        evenHub: {
          ...state.evenHub,
          imageStatus: status,
          imageTitle: image.title,
          imageTiles: image.tiles.length,
          imageFragments: fragments,
          imageBytes: bytes,
          imagePreviewPngDataUri: image.previewDataUri,
          imagePreviewWidth: image.previewWidth,
          imagePreviewHeight: image.previewHeight,
          op: pendingOp('ack', status),
        },
      }));
    };
    setProgress(mode === 'create' ? 'Creating page...' : 'Rebuilding page...', 0, 0);
    if (mode === 'create') {
      await this.closeOpenEvenHubPage(ctx, operation);
      const sessionId = ++this.imageSessionSeq;
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'evenHub',
        confirmation: 'ack',
        serviceId: G2Sid.UI_EVENHUB,
        txLabel: 'HUB_IMG_CREATE',
        summary: `EvenHub image page create titleLen=${image.title.length} tiles=${image.tiles.length}`,
        set: this.evenHubWaiters,
        kind: 'evenhub',
        label: 'evenhub-image-create',
        expectedCmd: EvenHubCmd.CREATE_PAGE_ACK,
        expectedField: 4,
        timeoutMessage: 'Timed out waiting for EvenHub image page create ACK',
        cancelMessage: 'EvenHub image transfer cancelled',
        payload: (magic) => evenHubImageCreatePacket({
          title: image.title,
          tiles: image.tiles,
          sessionId,
          nextMagic: () => magic,
        }),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'evenHub', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'evenHub', 'ack', outcome, 'Page creation failed');
        return;
      }
      this.update((state) => ({
        ...state,
        evenHub: {
          ...state.evenHub,
          pageOpen: true,
          menuOpen: false,
          lastAckField: 4,
          lastAckCode: 0,
        },
      }));
    } else {
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'evenHub',
        confirmation: 'ack',
        serviceId: G2Sid.UI_EVENHUB,
        txLabel: 'HUB_IMG_REBUILD',
        summary: `EvenHub image page rebuild tiles=${image.tiles.length}`,
        set: this.evenHubWaiters,
        kind: 'evenhub',
        label: 'evenhub-image-rebuild',
        expectedCmd: EvenHubCmd.REBUILD_PAGE_ACK,
        expectedField: 8,
        timeoutMessage: 'Timed out waiting for EvenHub image rebuild ACK',
        cancelMessage: 'EvenHub image rebuild cancelled',
        payload: (magic) => evenHubImageRebuildPacket({
          title: image.title,
          tiles: image.tiles,
          nextMagic: () => magic,
        }),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'evenHub', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'evenHub', 'ack', outcome);
        return;
      }
      this.update((state) => ({
        ...state,
        evenHub: { ...state.evenHub, lastAckField: 8, lastAckCode: 6 },
      }));
    }
    if (this.evenHubHeartbeat === null) this.startEvenHubHeartbeat();
    const totalEstimated = image.tiles.reduce(
      (sum, tile) => sum + EvenHubImage.planFragments(tile.id, tile.bmp, EvenHubImage.SAFE_FRAGMENT_SIZE).length,
      0,
    );
    let fragmentsSent = 0;
    let bytesSent = 0;
    for (const [tileIndex, tile] of image.tiles.entries()) {
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'evenHub', 'ack');
        return;
      }
      const sessionId = ++this.imageSessionSeq;
      const fragments = EvenHubImage.planFragments(tile.id, tile.bmp, EvenHubImage.SAFE_FRAGMENT_SIZE);
      for (const fragment of fragments) {
        if (!this.isCurrent(ctx)) {
          this.markCancelledWithinTask(operation, 'evenHub', 'ack');
          return;
        }
        const outcome = await this.sendAckCommand(ctx, {
          operation,
          section: 'evenHub',
          confirmation: 'ack',
          serviceId: G2Sid.UI_EVENHUB,
          txLabel: 'HUB_IMG',
          summary: `EvenHub image tile=${tileIndex} frag=${fragment.index}`,
          set: this.evenHubWaiters,
          kind: 'evenhub',
          label: 'evenhub-image-fragment',
          expectedCmd: EvenHubCmd.IMAGE_RAW_DATA_ACK,
          expectedField: 6,
          timeoutMessage: `Timed out waiting for EvenHub image ACK tile=${tileIndex} fragment=${fragment.index}`,
          cancelMessage: 'EvenHub image transfer cancelled',
          payload: (magic) => evenHubImageFragmentPacket({
            tileIndex,
            tileBmpSize: tile.bmp.length,
            sessionId,
            fragmentIndex: fragment.index,
            data: fragment.data,
            nextMagic: () => magic,
          }),
        });
        if (!this.isCurrent(ctx)) {
          this.markCancelledWithinTask(operation, 'evenHub', 'ack');
          return;
        }
        if (!outcome.ok) {
          this.failContext(
            ctx,
            operation,
            'evenHub',
            'ack',
            outcome,
            `Image send failed (container=${10 + tileIndex} frag=${fragment.index})`,
          );
          return;
        }
        fragmentsSent += 1;
        bytesSent += fragment.data.length;
        const packet = outcome.value.kind === 'evenhub' ? outcome.value.packet : null;
        this.update((state) => ({
          ...state,
          evenHub: {
            ...state.evenHub,
            imageStatus: `Sending image ${fragmentsSent}/${totalEstimated} fragments`,
            imageTiles: image.tiles.length,
            imageFragments: fragmentsSent,
            imageBytes: bytesSent,
            lastAckField: 6,
            lastAckCode: packet?.responseError ?? 4,
          },
        }));
        if (this.options.imageFragmentDelayMs > 0 && fragment !== fragments[fragments.length - 1]) {
          const keepGoing = await sleepMs(this.options.imageFragmentDelayMs, ctx.token);
          if (!keepGoing) {
            this.markCancelledWithinTask(operation, 'evenHub', 'ack');
            return;
          }
        }
      }
      if (this.options.imageFragmentDelayMs > 0 && tileIndex < image.tiles.length - 1) {
        const keepGoing = await sleepMs(this.options.imageFragmentDelayMs, ctx.token);
        if (!keepGoing) {
          this.markCancelledWithinTask(operation, 'evenHub', 'ack');
          return;
        }
      }
    }
    this.update((state) => ({
      ...state,
      evenHub: {
        ...state.evenHub,
        imageStatus: mode === 'rebuild'
          ? `Rebuild complete (${image.tiles.length} tiles)`
          : `Image displayed (${image.tiles.length} tiles)`,
        imageTiles: image.tiles.length,
        imageFragments: fragmentsSent,
        imageBytes: bytesSent,
        lastAckField: 6,
        lastAckCode: 4,
        error: null,
        op: confirmedOp('ack', mode === 'rebuild'
          ? `image rebuilt and ${fragmentsSent} fragments ACKed`
          : `image displayed with ${fragmentsSent} fragments ACKed`),
      },
    }));
    this.log('HUB_IMG', `EvenHub image ${mode} complete tiles=${image.tiles.length} fragments=${fragmentsSent} bytes=${bytesSent}`, { dir: 'SYS' });
  }

  g2EvenHubShowMenu(title: string, itemNames: readonly string[]): Promise<void> {
    const operation = 'EvenHub menu page';
    const names = itemNames.filter((name) => name.trim().length > 0).slice(0, 10);
    const safeTitle = sanitizePersistableText(title.trim() || 'Even Kotlin', 120).slice(0, 14);
    const record = this.requireReady(operation, 'evenHub', 'ack');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'evenHub', 'ack', async (ctx) => {
      this.update((state) => ({
        ...state,
        evenHub: { ...state.evenHub, imageStatus: 'Creating menu page', op: pendingOp('ack', operation) },
      }));
      await this.closeOpenEvenHubPage(ctx, operation);
      const sessionId = ++this.imageSessionSeq;
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'evenHub',
        confirmation: 'ack',
        serviceId: G2Sid.UI_EVENHUB,
        txLabel: 'HUB_MENU_CREATE',
        summary: `EvenHub menu create titleLen=${safeTitle.length} items=${names.length}`,
        set: this.evenHubWaiters,
        kind: 'evenhub',
        label: 'evenhub-menu-create',
        expectedCmd: EvenHubCmd.CREATE_PAGE_ACK,
        expectedField: 4,
        timeoutMessage: 'Timed out waiting for EvenHub menu page create ACK',
        cancelMessage: 'EvenHub menu creation cancelled',
        payload: (magic) => buildEvenHubMenuPacket({
          title: safeTitle,
          itemNames: names,
          sessionId,
          nextMagic: () => magic,
        }),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'evenHub', 'ack');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'evenHub', 'ack', outcome);
        return;
      }
      const menuNames = names.length === 0 ? ['Translate', 'Notes', 'Quicklist', 'Even AI'] : names;
      this.update((state) => ({
        ...state,
        evenHub: {
          ...state.evenHub,
          pageOpen: true,
          menuOpen: true,
          menuTitle: safeTitle,
          menuItems: menuNames,
          menuSubItem: 0,
          imageStatus: 'Menu page open',
          lastAckField: 4,
          lastAckCode: 0,
          error: null,
          op: confirmedOp('ack', 'EvenHub menu page acknowledged'),
        },
      }));
      this.startEvenHubHeartbeat();
    });
  }

  private startEvenHubHeartbeat(): void {
    this.stopEvenHubHeartbeat();
    const token = new OperationToken();
    this.evenHubHeartbeat = { token };
    let count = 0;
    void (async () => {
      while (!token.cancelled && !this.disposed) {
        const active = await sleepMs(this.options.evenHubHeartbeatMs, token);
        if (!active || token.cancelled || this.disposed) return;
        const state = this.getState();
        if (!state.evenHub.pageOpen) return;
        const record = this.host.activeLink('g2_r');
        if (record === undefined || !this.host.getSnapshot().g2.right.ready) return;
        count += 1;
        const outcome = await this.g2Link.writePayload(
          'g2_r',
          record.epoch,
          record.generation,
          record,
          G2Sid.UI_EVENHUB,
          EvenHubProto.heartbeat(count, this.fireAndForgetMagic()),
          { syncBoth: true, label: 'HUB_HB', summary: `EvenHub heartbeat cnt=${count}` },
        );
        if (!outcome.ok) return;
      }
    })();
  }

  private stopEvenHubHeartbeat(): void {
    this.evenHubHeartbeat?.token.cancel();
    this.evenHubHeartbeat = null;
  }

  // ---- Audio report / local simulation ----------------------------------

  g2AudioReportStart(prompt = ''): Promise<void> {
    const operation = 'AudioReport start';
    const record = this.requireReady(operation, 'audioReport', 'response');
    if (record === null) return Promise.resolve();
    const safePrompt = sanitizePersistableText(prompt.trim() || 'Recording Even feedback.', 500);
    return this.enqueueWithToken(record, operation, 'audioReport', 'response', async (ctx) => {
      this.update((state) => ({
        ...state,
        audioReport: {
          ...state.audioReport,
          active: false,
          status: 'Start recording request',
          error: null,
          op: pendingOp('response', operation),
        },
      }));
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'audioReport',
        confirmation: 'response',
        serviceId: G2Sid.UI_AUDIO_REPORT,
        txLabel: 'AUDIO_START',
        summary: `AudioReport start promptLen=${safePrompt.length}`,
        set: this.audioWaiters,
        kind: 'audio',
        label: 'audio-start',
        matches: replyTo('audio', (event) => event.packet.cmd === AudioReportProto.Cmd.COMM_RESP),
        timeoutMessage: 'Timed out waiting for AudioReport start response',
        cancelMessage: 'AudioReport start cancelled',
        payload: (magic) => buildAudioReportStartPacket(safePrompt, () => magic),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'audioReport', 'response');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'audioReport', 'response', outcome, 'Start rejected');
        return;
      }
      const packet = outcome.value.kind === 'audio' ? outcome.value.packet : null;
      const error = packet?.commError ?? null;
      if (error !== 0) {
        this.failContext(ctx, operation, 'audioReport', 'response', {
          ok: false,
          error: { code: 'audio_report_rejected', message: `AudioReport start rejected err=${error ?? '?'}`, retryable: false },
        });
        return;
      }
      this.update((state) => ({
        ...state,
        audioReport: {
          ...state.audioReport,
          active: true,
          status: 'Recording',
          error: null,
          op: confirmedOp('response', 'AudioReport start approved'),
        },
      }));
    });
  }

  g2AudioReportStop(): Promise<void> {
    const operation = 'AudioReport stop';
    const record = this.requireReady(operation, 'audioReport', 'response');
    if (record === null) return Promise.resolve();
    return this.enqueueWithToken(record, operation, 'audioReport', 'response', async (ctx) => {
      this.update((state) => ({
        ...state,
        audioReport: { ...state.audioReport, status: 'Stopping recording', op: pendingOp('response', operation) },
      }));
      const outcome = await this.sendAckCommand(ctx, {
        operation,
        section: 'audioReport',
        confirmation: 'response',
        serviceId: G2Sid.UI_AUDIO_REPORT,
        txLabel: 'AUDIO_STOP',
        summary: 'AudioReport stop',
        set: this.audioWaiters,
        kind: 'audio',
        label: 'audio-stop',
        matches: replyTo('audio', (event) => event.packet.cmd === AudioReportProto.Cmd.COMM_RESP),
        timeoutMessage: 'Timed out waiting for AudioReport stop response',
        cancelMessage: 'AudioReport stop cancelled',
        attempts: 1,
        payload: (magic) => buildAudioReportStopPacket(() => magic),
      });
      if (!this.isCurrent(ctx)) {
        this.markCancelledWithinTask(operation, 'audioReport', 'response');
        return;
      }
      if (!outcome.ok) {
        this.failContext(ctx, operation, 'audioReport', 'response', outcome);
        return;
      }
      const packet = outcome.value.kind === 'audio' ? outcome.value.packet : null;
      if ((packet?.commError ?? 0) !== 0) {
        this.failContext(ctx, operation, 'audioReport', 'response', {
          ok: false,
          error: { code: 'audio_report_rejected', message: `AudioReport stop rejected err=${packet?.commError ?? '?'}`, retryable: false },
        });
        return;
      }
      this.update((state) => ({
        ...state,
        audioReport: {
          ...state.audioReport,
          active: false,
          status: 'Stop recording approved',
          error: null,
          op: confirmedOp('response', 'AudioReport stop approved'),
        },
      }));
    });
  }

  g2SimulateAudioReportEnd(result: number): void {
    const label = result === AudioReportProto.Result.COMPLETED
      ? 'Complete'
      : result === AudioReportProto.Result.CANCELED
        ? 'Canceled'
        : 'failed';
    this.update((state) => ({
      ...state,
      audioReport: {
        ...state.audioReport,
        active: false,
        status: `Glasses ended (simulated): ${label}`,
        lastResult: result,
        error: result === AudioReportProto.Result.COMPLETED ? null : `AudioReport ${label}`,
        op: sentOp('local', `simulated result ${result}`),
      },
    }));
    this.log('AUDIO_SIM', `AudioReport end simulation result=${result}`, { dir: 'SYS' });
  }

  // ---- Inbound G2 message dispatch --------------------------------------

  handleG2Message(incoming: G2FeatureMessage): void {
    if (this.disposed) return;
    if (!incoming.message.crcOk) {
      this.log('G2_APPS_CRC', `Ignored G2 apps message with bad CRC service=0x${incoming.message.serviceId.toString(16)}`, {
        dir: 'RX',
        redacted: true,
      });
      return;
    }
    if (incoming.role !== 'g2_r') return;
    if (!this.host.isCurrentLink(
      incoming.role,
      incoming.epoch,
      incoming.generation,
      incoming.link.connection,
    )) {
      this.log('G2_APPS_STALE', `Ignored stale G2 apps message service=0x${incoming.message.serviceId.toString(16)}`, {
        dir: 'RX',
      });
      return;
    }
    const event = this.parseInbound(incoming.message);
    // Not an apps service; the session protocol already logged it.
    if (event === null) return;
    this.dispatchInbound(incoming, event);
  }

  /** The session delivers a frame whose outer resultCode is nonzero here instead of handleG2Message. */
  handleG2Rejected(incoming: G2FeatureMessage): void {
    if (this.disposed || incoming.role !== 'g2_r') return;
    if (!this.host.isCurrentLink(incoming.role, incoming.epoch, incoming.generation, incoming.link.connection)) return;
    const resultCode = incoming.message.resultCode;
    const serviceHex = incoming.message.serviceId.toString(16);
    let parsed: AppInbound | null;
    try {
      parsed = this.parseInbound(incoming.message);
    } catch {
      parsed = null;
    }
    this.log('G2_APPS_REJECTED', `G2 apps service 0x${serviceHex} resultCode=${resultCode}`, { dir: 'RX', redacted: true });
    if (parsed === null || parsed.kind === 'rejected') return;
    const rejected: AppInbound = { kind: 'rejected', target: parsed.kind, magic: parsed.magic, resultCode };
    const failure = failOutcome<AppInbound>('g2_result_code', `G2 service 0x${serviceHex} returned resultCode ${resultCode}`, false);
    for (const set of [this.appWaiters, this.evenHubWaiters, this.dashboardExtWaiters, this.audioWaiters]) {
      for (const entry of set.matching(incoming.role, incoming.epoch, incoming.generation, rejected)) {
        entry.settle(failure);
      }
    }
  }

  private parseInbound(message: G2Message): AppInbound | null {
    const payload = message.payload;
    switch (message.serviceId) {
      case G2Sid.UI_DASHBOARD: {
        const packet = DashboardProto.parse(payload);
        return { kind: 'dashboard', magic: packet.magic, packet };
      }
      case G2Sid.UI_MENU: {
        const packet = MenuProto.parse(payload);
        return { kind: 'menu', magic: packet.magic, packet };
      }
      case G2Sid.UI_NOTIFICATION: {
        const packet = NotificationProto.parsePacket(payload);
        return { kind: 'notification', magic: packet.magic, packet };
      }
      case G2Sid.UI_TRANSLATE: {
        const packet = TranslateProto.parse(payload);
        return { kind: 'translate', magic: packet.magic, packet };
      }
      case G2Sid.UI_TELEPROMPT: {
        const packet = TelepromptProto.parse(payload);
        return { kind: 'teleprompt', magic: packet.magic, packet };
      }
      case G2Sid.UI_NAVIGATION: {
        const packet = parseNavigationResponse(payload);
        return { kind: 'navigation', magic: packet.magic, packet };
      }
      case G2Sid.UI_TRANSCRIBE: {
        const packet = TranscribeProto.parse(payload);
        return { kind: 'transcribe', magic: packet.magic, packet };
      }
      case G2Sid.UI_CONVERSATE: {
        const packet = ConversateProto.parse(payload);
        return { kind: 'conversate', magic: packet.magic, packet };
      }
      case G2Sid.UI_QUICKLIST: {
        const packet = QuicklistProto.parse(payload);
        return { kind: 'quicklist', magic: packet.magic, packet };
      }
      case G2Sid.SERVICE_SYNC_INFO: {
        const ids = SyncInfoProto.parse(payload);
        return {
          kind: 'sync-info',
          magic: G2Package.magic(payload),
          cmd: G2Package.commandId(payload),
          ids,
        };
      }
      case G2Sid.UI_HEALTH: {
        const packet = HealthProto.parse(payload);
        return { kind: 'health', magic: packet.magic, packet };
      }
      case G2Sid.UI_ONBOARDING: {
        const packet = OnboardingProto.parse(payload);
        return { kind: 'onboarding', magic: packet.magic, packet };
      }
      case G2Sid.UI_NOTE: {
        const packet = NoteProto.parse(payload);
        return { kind: 'note', magic: packet.magic, packet };
      }
      case G2Sid.UI_AUDIO_REPORT: {
        const packet = AudioReportProto.parse(payload);
        return { kind: 'audio', magic: packet.magic, packet };
      }
      case G2Sid.SERVICE_MODULE_DASHBOARD_EXT: {
        const packet = DashboardExtProto.parse(payload);
        return { kind: 'dashboard-ext', magic: packet.magic, packet };
      }
      case G2Sid.SERVICE_MODULE_CONFIGURE: {
        const packet = ModuleConfigProto.parse(payload);
        return { kind: 'module-config', magic: packet.magic, packet };
      }
      case G2Sid.UI_TERMINAL: {
        const packet = TerminalProto.parse(payload);
        return { kind: 'terminal', magic: packet.magic, packet };
      }
      case G2Sid.UX_GLASSES_CASE: {
        const packet = GlassesCaseProto.parse(payload);
        if (packet === null) return null;
        return { kind: 'glasses-case', magic: 0, packet };
      }
      case G2Sid.UX_RING_DATA_RELAY: {
        const packet = RingRelayProto.parse(payload);
        return { kind: 'ring-relay', magic: packet.magic, packet };
      }
      case G2Sid.UI_EVENHUB: {
        const packet = EvenHubProto.parse(payload);
        return { kind: 'evenhub', magic: packet.magic, packet };
      }
      default:
        return null;
    }
  }

  private dispatchInbound(incoming: G2FeatureMessage, event: AppInbound): void {
    const role = incoming.role;
    const epoch = incoming.epoch;
    const generation = incoming.generation;
    const appEntries = this.appWaiters.matching(role, epoch, generation, event);
    const evenHubEntries = this.evenHubWaiters.matching(role, epoch, generation, event);
    const dashboardExtEntries = this.dashboardExtWaiters.matching(role, epoch, generation, event);
    const audioEntries = this.audioWaiters.matching(role, epoch, generation, event);
    switch (event.kind) {
      case 'translate':
        this.handleTranslateInbound(incoming, event, appEntries);
        break;
      case 'audio':
        this.handleAudioInbound(event, audioEntries);
        break;
      case 'note':
        this.handleNoteInbound(incoming, event, appEntries);
        break;
      case 'quicklist':
        this.handleQuicklistInbound(incoming, event, appEntries);
        break;
      case 'teleprompt':
        this.handleTelepromptInbound(incoming, event, appEntries);
        break;
      case 'transcribe':
        this.handleTranscribeInbound(event, appEntries);
        break;
      case 'conversate':
        this.handleConversateInbound(incoming, event, appEntries);
        break;
      case 'navigation':
        this.handleNavigationInbound(incoming, event);
        break;
      case 'terminal':
        this.handleTerminalInbound(incoming, event, appEntries);
        break;
      case 'dashboard':
        this.handleDashboardInbound(event);
        break;
      case 'evenhub':
        this.handleEvenHubInbound(incoming, event, evenHubEntries);
        break;
      case 'health':
        this.handleHealthInbound(event);
        break;
      case 'sync-info':
        this.handleSyncInfoInbound(incoming, event, appEntries);
        break;
      case 'module-config':
        this.handleModuleConfigInbound(event);
        break;
      case 'menu':
        this.handleMenuInbound(event);
        break;
      case 'onboarding':
        this.handleOnboardingInbound(event);
        break;
      case 'glasses-case':
        this.handleGlassesCaseInbound(event);
        break;
      case 'ring-relay':
        this.handleRingRelayInbound(event);
        break;
      case 'notification':
        this.handleNotificationInbound(event);
        break;
      case 'dashboard-ext':
        this.handleDashboardExtInbound(incoming, event, dashboardExtEntries);
        break;
    }
  }

  private logInbound(
    label: string,
    summary: string,
    payload: Uint8Array,
    redacted = false,
  ): void {
    this.log(label, summary, {
      dir: 'RX',
      hex: payload,
      redacted,
    });
  }

  private handleTranslateInbound(
    incoming: G2FeatureMessage,
    event: Extract<AppInbound, { kind: 'translate' }>,
    entries: readonly ResponseWaiterEntry<AppInbound, AppWaiterTag>[],
  ): void {
    const packet = event.packet;
    this.logInbound('TRANS_RX', `Translate cmd=${packet.cmd} magic=${packet.magic}`, new Uint8Array(0), true);
    for (const entry of entries) {
      if (packet.resp !== null) {
        if (packet.resp.errorCode !== 0) {
          entry.settle(failOutcome('translate_rejected', `Translate rejected (error ${packet.resp.errorCode})`, false));
        } else {
          entry.settle(okOutcome(event));
        }
      } else if (packet.notify !== null) {
        if (packet.notify.errorCode !== 0) {
          entry.settle(failOutcome('translate_rejected', `Translate notify error ${packet.notify.errorCode}`, false));
        } else {
          entry.settle(okOutcome(event));
        }
      }
    }
    const control = packet.control;
    const result = packet.result;
    const err = result?.errorCode ?? packet.notify?.errorCode ?? packet.resp?.errorCode ?? packet.langSwitchError ?? control?.errorCode ?? null;
    const ctrlCmd = control?.cmd ?? packet.notify?.cmd ?? null;
    const ok = err === 0 || err === null;
    const echoedPair = control?.languagePair != null && control.languagePair.length > 0 ? decodeUtf8(control.languagePair) : null;
    this.update((state) => {
      const current = state.translate;
      return {
        ...state,
        translate: {
          ...current,
          active: ctrlCmd === TranslateProto.Ctrl.CLOSE && ok
            ? false
            : (ctrlCmd === TranslateProto.Ctrl.OPEN && ok) || (result !== null && result.endFlag !== 0) || current.active,
          paused: (ctrlCmd === TranslateProto.Ctrl.PAUSE && ok)
            || (current.paused && !((ctrlCmd === TranslateProto.Ctrl.RESUME || ctrlCmd === TranslateProto.Ctrl.CLOSE) && ok)),
          status: !ok
            ? `Error ${err}`
            : result !== null
              ? (result.endFlag !== 0 ? 'Translation result received' : 'Streaming translation')
              : packet.notify !== null
                ? `Notification cmd=${packet.notify.cmd}`
                : control !== null
                  ? `Control cmd=${control.cmd}`
                  : packet.langSwitchKey !== null
                    ? `Language switch request: ${packet.langSwitchKey}`
                    : current.status,
          languagePair: packet.cmd === TranslateProto.Cmd.CTRL && echoedPair !== null ? echoedPair : current.languagePair,
          lastSrc: result !== null && result.srcText.length > 0 ? result.srcText : current.lastSrc,
          lastDst: result !== null && result.dstText.length > 0 ? result.dstText : current.lastDst,
          lastError: ok ? null : `Translate error ${err}`,
        },
      };
    });
    if (ctrlCmd === TranslateProto.Ctrl.CLOSE && ok) this.stopTranslateStream();
    // Glasses-initiated start: a NOTIFY carrying a successful OPEN control.
    if (packet.cmd === TranslateProto.Cmd.NOTIFY && control?.cmd === TranslateProto.Ctrl.OPEN && (control.errorCode ?? 0) === 0) {
      const pair = echoedPair ?? 'en-ja';
      const useAudio = (control.useAudio ?? 1) !== 0;
      this.update((state) => ({
        ...state,
        translate: { ...state.translate, active: true, paused: false, languagePair: pair, useAudio, status: 'Translation session active', lastError: null },
      }));
      this.startTranslateStream(incoming.link, pair);
    }
    if (packet.langSwitchKey !== null) {
      this.enqueueInboundResponse(incoming, 'TRANS_LANG_RSP', async (ctx) => {
        const sent = await this.writeInbound(
          ctx,
          G2Sid.UI_TRANSLATE,
          TranslateProto.langSwitchResponse(this.fireAndForgetMagic(), 0),
          'TRANS_LANG_RSP',
          'Translate language switch response',
        );
        if (!sent.ok && !ctx.token.cancelled) {
          this.recordFailure('Translate language switch response', sent.error.code, sent.error.message, 'translate', 'write');
        }
      });
    }
  }

  private handleAudioInbound(
    event: Extract<AppInbound, { kind: 'audio' }>,
    entries: readonly ResponseWaiterEntry<AppInbound, AppWaiterTag>[],
  ): void {
    const packet = event.packet;
    this.logInbound('AUDIO_RX', `AudioReport cmd=${packet.cmd} magic=${packet.magic} notify=${packet.notify?.result ?? '-'} err=${packet.commError ?? '-'}`, new Uint8Array(0));
    if (packet.notify !== null) {
      const result = packet.notify.result;
      const label = result === AudioReportProto.Result.COMPLETED
        ? 'Complete'
        : result === AudioReportProto.Result.CANCELED
          ? 'Canceled'
          : 'failed';
      this.update((state) => ({
        ...state,
        audioReport: {
          ...state.audioReport,
          active: false,
          lastResult: result,
          status: `Glasses ended: ${label}`,
          error: result === AudioReportProto.Result.COMPLETED ? null : `AudioReport ${label}`,
          op: confirmedOp('response', `glasses result ${result}`),
        },
      }));
    }
    for (const entry of entries) {
      if (packet.commError === null) {
        if (packet.cmd === AudioReportProto.Cmd.COMM_RESP) {
          entry.settle(failOutcome('malformed_ack', 'AudioReport response missing comm error code', false));
        }
        continue;
      }
      if (packet.commError !== 0) {
        entry.settle(failOutcome('audio_report_rejected', `AudioReport rejected err=${packet.commError}`, false));
      } else {
        entry.settle(okOutcome(event));
      }
    }
    if (packet.commError !== null && entries.length === 0) {
      this.update((state) => ({
        ...state,
        audioReport: {
          ...state.audioReport,
          status: packet.commError === 0 ? 'Device response OK' : `Rejected (error ${packet.commError})`,
          error: packet.commError === 0 ? null : `AudioReport error ${packet.commError}`,
        },
      }));
    }
  }

  private enqueueInboundResponse(
    incoming: G2FeatureMessage,
    label: string,
    task: (ctx: OpContext) => Promise<void>,
  ): void {
    const record = incoming.link;
    const ctx = this.makeContext(record);
    this.tokens.add(ctx.token);
    void this.host.enqueueRole(
      'g2_r',
      async () => {
        try {
          if (!this.isCurrent(ctx)) return;
          await task(ctx);
        } catch (error) {
          this.log(`${label}_ERROR`, `Inbound response failed: ${errorMessageOfText(error)}`, { redacted: true });
        } finally {
          this.tokens.delete(ctx.token);
        }
      },
      {
        onRejected: () => {
          this.tokens.delete(ctx.token);
          ctx.token.cancel();
          this.host.reportOperationBusy('g2_r', label);
        },
      },
    ).catch(() => {});
  }

  private writeInbound(
    ctx: OpContext,
    serviceId: number,
    payload: Uint8Array,
    txLabel: string,
    summary: string,
  ): Promise<Outcome<void>> {
    return this.writePayload(ctx, serviceId, payload, txLabel, summary);
  }

  private handleNoteInbound(
    incoming: G2FeatureMessage,
    event: Extract<AppInbound, { kind: 'note' }>,
    entries: readonly ResponseWaiterEntry<AppInbound, AppWaiterTag>[],
  ): void {
    const packet = event.packet;
    this.logInbound('NOTE_RX', `Note cmd=${packet.cmd} magic=${packet.magic}`, new Uint8Array(0), true);
    for (const entry of entries) {
      if (packet.commResp !== null) {
        if (packet.commResp.errorCode !== 0) {
          entry.settle(failOutcome('note_rejected', `Note rejected (error ${packet.commResp.errorCode})`, false));
        } else {
          entry.settle(okOutcome(event));
        }
      } else if (packet.statusNotify !== null) {
        if ((packet.statusNotify.errorCode ?? 0) !== 0) {
          entry.settle(failOutcome('note_rejected', `Note status error ${packet.statusNotify.errorCode ?? 0}`, false));
        } else {
          entry.settle(okOutcome(event));
        }
      }
    }
    let draftSaveNow: ReturnType<G2AppsLocalEngine['addNote']> = null;
    const updates = (): void => {
      if (packet.listReq !== null) {
        const request = { dir: packet.listReq.dir ?? 0, requestId: packet.listReq.requestId ?? 0 };
        this.update((state) => ({
          ...state,
          note: {
            ...state.note,
            active: true,
            status: `Glasses list request (dir=${request.dir}, req=${request.requestId})`,
            error: null,
          },
        }));
        this.enqueueInboundResponse(incoming, 'NOTE_LIST_RSP', async (ctx) => {
          await this.noteListResponseTask(ctx, request, 'NOTE_LIST');
          if (!ctx.token.cancelled) {
            this.update((state) => ({
              ...state,
              note: { ...state.note, items: this.engine.noteEntries(), status: 'Note list response sent', error: null },
            }));
          }
        });
      }
      if (packet.detailReq !== null) {
        const req = packet.detailReq;
        this.update((state) => ({
          ...state,
          note: {
            ...state.note,
            active: true,
            status: `Glasses detail request note=${bytesToHex(req.noteId)}`,
            selectedNoteId: bytesToHex(req.noteId),
            error: null,
          },
        }));
        this.enqueueInboundResponse(incoming, 'NOTE_META_RSP', async (ctx) => {
          const response = buildNoteDetailMetaPacket(
            this.engine,
            { noteId: req.noteId, requestId: req.requestId ?? 0 },
            this.fireAndForgetMagic,
          );
          const result = await this.writeInbound(ctx, G2Sid.UI_NOTE, response, 'NOTE_META', 'Note detail meta response');
          if (result.ok && !ctx.token.cancelled) {
            const note = this.engine.findNoteByWireId(req.noteId);
            this.update((state) => ({
              ...state,
              note: {
                ...state.note,
                active: true,
                selectedTitle: note?.title ?? state.note.selectedTitle,
                status: note === null ? 'Note detail meta error sent' : 'Note detail meta sent',
              },
            }));
          }
        });
      }
      if (packet.pageReq !== null) {
        const req = packet.pageReq;
        this.update((state) => ({
          ...state,
          note: {
            ...state.note,
            active: true,
            currentPage: req.pageId,
            status: `Glasses page request (page=${req.pageId})`,
            error: null,
          },
        }));
        this.enqueueInboundResponse(incoming, 'NOTE_PAGE_RSP', async (ctx) => {
          const built = buildNotePagePacket(
            this.engine,
            { noteId: req.noteId, pageId: req.pageId, requestId: req.requestId ?? 0 },
            this.fireAndForgetMagic,
          );
          const result = await this.writeInbound(ctx, G2Sid.UI_NOTE, built.packet, 'NOTE_PAGE', `Note page response page=${req.pageId}`);
          if (result.ok && !ctx.token.cancelled) {
            this.update((state) => ({
              ...state,
              note: {
                ...state.note,
                currentPage: built.page?.pageId ?? req.pageId,
                currentText: built.page?.text ?? '',
                status: built.page === null ? `Note page ${req.pageId} not found` : `Note page ${req.pageId} sent`,
                error: built.page === null ? `Note page ${req.pageId} not found` : null,
              },
            }));
          }
        });
      }
      if (packet.statusNotify !== null) {
        const status = packet.statusNotify;
        this.update((state) => {
          const closing = status.cmd === NoteProto.Ctrl.CLOSE;
          return {
            ...state,
            note: {
              ...state.note,
              active: !closing,
              status: status.cmd === NoteProto.Ctrl.CLOSE
                ? 'Note closed on glasses'
                : status.cmd === NoteProto.Ctrl.REFRESH
                  ? 'Glasses requested refresh'
                  : status.cmd === NoteProto.Ctrl.DETAIL_INVALID
                    ? 'Detail invalidated notification'
                    : `State notification cmd=${status.cmd} entry=${status.entry ?? 0}`,
              error: (status.errorCode ?? 0) !== 0 ? `Note error ${status.errorCode ?? 0}` : null,
            },
          };
        });
        if (status.cmd === NoteProto.Ctrl.REFRESH) {
          this.enqueueInboundResponse(incoming, 'NOTE_ACK', async (ctx) => {
            await this.writeInbound(
              ctx,
              G2Sid.UI_NOTE,
              buildNoteCommResp(NoteProto.OsCmd.STATUS_NOTIFY, this.fireAndForgetMagic),
              'NOTE_ACK',
              'Note refresh ack',
            );
          });
        }
      }
      if (packet.loadDone !== null) {
        const done = packet.loadDone;
        this.update((state) => ({
          ...state,
          note: { ...state.note, status: `Page render complete ${done.startPageId}..${done.endPageId}` },
        }));
      }
      if (packet.commResp !== null) {
        this.update((state) => ({
          ...state,
          note: {
            ...state.note,
            status: `Command response: acked=${packet.commResp?.ackedCommand ?? 0}, err=${packet.commResp?.errorCode ?? 0}`,
          },
        }));
      }
      if (packet.draftControl !== null) {
        const action = packet.draftControl.action;
        if (action === NoteProto.DraftAction.CREATE) {
          this.update((state) => ({
            ...state,
            note: { ...state.note, draft: '', status: 'New draft created', error: null },
          }));
        } else if (action === NoteProto.DraftAction.UNDO) {
          this.update((state) => ({
            ...state,
            note: {
              ...state.note,
              draft: state.note.draft.replace(/[^\n]*\n?$/, '').trimEnd(),
              status: 'Draft undo',
            },
          }));
        } else if (action === NoteProto.DraftAction.SAVE) {
          const draft = this.getState().note.draft;
          const added = this.mutateLocal('Note draft save', 'note', () => buildLocalNoteFromDraft(this.engine, draft, 'Voice note'));
          if (!added.ok) return;
          draftSaveNow = added.value;
          const saved = draftSaveNow;
          this.update((state) => ({
            ...state,
            note: {
              ...state.note,
              draft: saved === null ? state.note.draft : '',
              selectedTitle: saved?.title ?? state.note.selectedTitle,
              selectedNoteId: saved === null ? state.note.selectedNoteId : bytesToHex(noteIdBytes(saved.id)),
              status: saved === null ? 'Draft saved (empty)' : `Draft saved: ${saved.title}`,
            },
          }));
        } else if (action === NoteProto.DraftAction.DISCARD) {
          this.update((state) => ({
            ...state,
            note: { ...state.note, draft: '', status: 'Draft discarded' },
          }));
        } else {
          this.update((state) => ({
            ...state,
            note: { ...state.note, status: `Draft control action=${action}` },
          }));
        }
        this.enqueueInboundResponse(incoming, 'NOTE_DRAFT_ACK', async (ctx) => {
          const result = await this.writeInbound(
            ctx,
            G2Sid.UI_NOTE,
            buildNoteCommResp(NoteProto.OsCmd.DRAFT_CONTROL, this.fireAndForgetMagic),
            'NOTE_ACK',
            `Note draft control ack action=${action}`,
          );
          if (result.ok && draftSaveNow !== null && !ctx.token.cancelled) {
            await this.writeInbound(
              ctx,
              G2Sid.UI_NOTE,
              buildNoteModifiedListPacket(this.engine, this.fireAndForgetMagic),
              'NOTE_LIST_MOD',
              'Note list modified after draft save',
            );
            this.update((state) => ({
              ...state,
              note: { ...state.note, items: this.engine.noteEntries() },
            }));
          }
        });
      }
      if (packet.draftVoice !== null) {
        const action = packet.draftVoice.action;
        if (action === NoteProto.DraftVoiceAction.START) {
          this.update((state) => ({
            ...state,
            note: { ...state.note, status: 'Draft dictation started' },
          }));
          this.enqueueInboundResponse(incoming, 'NOTE_VOICE_STREAM', async (ctx) => {
            const ack = await this.writeInbound(
              ctx,
              G2Sid.UI_NOTE,
              buildNoteCommResp(NoteProto.OsCmd.DRAFT_VOICE_CONTROL, this.fireAndForgetMagic),
              'NOTE_ACK',
              'Note draft voice ack',
            );
            if (!ack.ok) return;
            let accumulated = '';
            for (const chunk of this.engine.draftVoiceChunks()) {
              const replaceFrom = accumulated.length;
              accumulated += chunk;
              const isFinal = accumulated.length >= this.engine.draftVoiceChunks().join('').length;
              const payload = buildNoteDraftAsrPacket(replaceFrom, accumulated, isFinal, this.fireAndForgetMagic);
              const outcome = await this.writeInbound(
                ctx,
                G2Sid.UI_NOTE,
                payload,
                'NOTE_ASR',
                `Note draft ASR chunk replaceFrom=${replaceFrom}`,
              );
              if (!outcome.ok) return;
              this.update((state) => ({
                ...state,
                note: {
                  ...state.note,
                  draft: accumulated,
                  status: isFinal ? 'Draft dictation complete' : 'Receiving draft dictation',
                },
              }));
            }
          });
        } else {
          this.update((state) => ({
            ...state,
            note: { ...state.note, status: 'Draft dictation stopped' },
          }));
          this.enqueueInboundResponse(incoming, 'NOTE_VOICE_ACK', async (ctx) => {
            await this.writeInbound(
              ctx,
              G2Sid.UI_NOTE,
              buildNoteCommResp(NoteProto.OsCmd.DRAFT_VOICE_CONTROL, this.fireAndForgetMagic),
              'NOTE_ACK',
              'Note draft voice stop ack',
            );
          });
        }
      }
      if (packet.networkDisconnected !== null) {
        this.update((state) => ({
          ...state,
          note: { ...state.note, error: packet.networkDisconnected ? 'Note network disconnected' : null },
        }));
      }
      if (packet.detailMeta !== null) {
        const meta = packet.detailMeta;
        this.update((state) => ({
          ...state,
          note: {
            ...state.note,
            active: true,
            selectedTitle: meta.title,
            selectedNoteId: bytesToHex(meta.noteId),
            totalPages: meta.totalPages,
            totalLines: meta.totalLines,
            error: (meta.errorCode ?? 0) !== 0 ? `Note error ${meta.errorCode}` : null,
          },
        }));
      }
      if (packet.detailPage !== null) {
        const page = packet.detailPage;
        this.update((state) => ({
          ...state,
          note: {
            ...state.note,
            currentText: page.pageText,
            currentPage: page.pageId,
            error: (page.errorCode ?? 0) !== 0 ? `Note error ${page.errorCode}` : null,
          },
        }));
      }
      if (packet.draftAsr !== null) {
        this.update((state) => ({
          ...state,
          note: { ...state.note, draft: packet.draftAsr?.text ?? state.note.draft },
        }));
      }
    };
    updates();
  }

  private applyQuicklistResponseWrite(ctx: OpContext, sent: Outcome<void>, sentStatus: string): void {
    if (ctx.token.cancelled) return;
    if (sent.ok) {
      this.update((state) => ({ ...state, quicklist: { ...state.quicklist, status: sentStatus, error: null } }));
      return;
    }
    this.update((state) => ({
      ...state,
      quicklist: { ...state.quicklist, status: 'Quicklist response write failed', error: sent.error.message },
    }));
    this.host.reportFailure('g2_r', sent.error.code, this.host.clean(sent.error.message), 'G2_APPS_FAILED');
  }

  private handleQuicklistInbound(
    incoming: G2FeatureMessage,
    event: Extract<AppInbound, { kind: 'quicklist' }>,
    entries: readonly ResponseWaiterEntry<AppInbound, AppWaiterTag>[],
  ): void {
    const packet = event.packet;
    this.logInbound('QUICK_RX', `Quicklist cmd=${packet.cmd} magic=${packet.magic}`, new Uint8Array(0), true);
    const errorCode = packet.commRespError ?? packet.multItems?.errorCode ?? 0;
    for (const entry of entries) {
      entry.settle(errorCode === 0
        ? okOutcome(event)
        : failOutcome('quicklist_rejected', `Quicklist rejected (error ${errorCode})`, false));
    }
    // The G2 answers a write with the same command and magic: a count without its items, or an
    // item without its title. That confirms the write and says nothing about the list.
    if (entries.length > 0) return;
    if (packet.multItems !== null && packet.multItems.items.length >= packet.multItems.totalCount) {
      const items = packet.multItems.items.map((item) => ({
        id: Number(BigInt.asUintN(32, BigInt(item.uid))),
        text: sanitizePersistableText(item.title, 200),
        done: item.isCompleted,
      }));
      if (!this.mutateLocal('Quicklist inbound list', 'quicklist', () => this.engine.replaceQuicklist(items)).ok) return;
      this.update((state) => ({
        ...state,
        quicklist: {
          ...state.quicklist,
          active: true,
          status: `List ${packet.multItems?.items.length ?? 0} items (type=${packet.multItems?.dataType ?? 0}, err=${packet.multItems?.errorCode ?? 0})`,
          error: (packet.multItems?.errorCode ?? 0) !== 0 ? `Quicklist error ${packet.multItems?.errorCode}` : null,
        },
      }));
    }
    if (packet.item !== null && packet.item.title !== '') {
      const wire = packet.item;
      const id = Number(BigInt.asUintN(32, BigInt(wire.uid)));
      const existing = this.engine.allQuicklist().find((item) => quicklistWireUid(item.id) === id);
      const upsert = { id: existing?.id ?? id, text: wire.title, done: wire.isCompleted };
      if (!this.mutateLocal('Quicklist inbound item', 'quicklist', () => this.engine.quicklistUpsert(upsert)).ok) return;
      this.update((state) => ({
        ...state,
        quicklist: {
          ...state.quicklist,
          active: true,
          status: `Item uid=${wire.uid} '${wire.title}'`,
        },
      }));
    }
    if (packet.event !== null) {
      const wire = packet.event;
      const id = Number(BigInt.asUintN(32, BigInt(wire.uid)));
      const target = this.engine.allQuicklist().find((item) => quicklistWireUid(item.id) === id);
      if (wire.event === QuicklistProto.EventType.UPDATE_DATA_DOWN) {
        this.update((state) => ({
          ...state,
          quicklist: {
            ...state.quicklist,
            active: true,
            lastEvent: `UPDATE_DATA_DOWN (uid=${wire.uid})`,
            status: 'Sending UPDATE_DATA_DOWN response',
            error: (wire.errorCode ?? 0) !== 0 ? `Quicklist error ${wire.errorCode}` : null,
          },
        }));
        this.enqueueInboundResponse(incoming, 'QUICK_ACK', async (ctx) => {
          const sent = await this.writeInbound(
            ctx,
            G2Sid.UI_QUICKLIST,
            buildQuicklistCommResp(wire.event, this.fireAndForgetMagic),
            'QUICK_ACK',
            'Quicklist update down ack',
          );
          this.applyQuicklistResponseWrite(ctx, sent, 'UPDATE_DATA_DOWN response (commResp) sent');
        });
      } else if (wire.event === QuicklistProto.EventType.UPDATE_DATA_UP && target !== undefined) {
        const toggled = this.engine.quicklistToggle(target.id);
        const index = this.engine.allQuicklist().findIndex((item) => quicklistWireUid(item.id) === id);
        this.update((state) => ({
          ...state,
          quicklist: {
            ...state.quicklist,
            active: true,
            lastEvent: `UPDATE_DATA_UP (uid=${wire.uid})`,
            status: 'Toggle item then reply',
            error: (wire.errorCode ?? 0) !== 0 ? `Quicklist error ${wire.errorCode}` : null,
          },
        }));
        if (toggled !== null && index >= 0) {
          this.enqueueInboundResponse(incoming, 'QUICK_EVENT_RSP', async (ctx) => {
            const sent = await this.writeSequence(ctx, [
              {
                serviceId: G2Sid.UI_QUICKLIST,
                payload: buildQuicklistItemPacket(this.engine, toggled, index, this.fireAndForgetMagic),
                txLabel: 'QUICK_ITEM',
                summary: `Quicklist toggled uid=${wire.uid} done=${String(toggled.done)}`,
              },
              {
                serviceId: G2Sid.UI_QUICKLIST,
                payload: buildQuicklistCommResp(wire.event, this.fireAndForgetMagic),
                txLabel: 'QUICK_ACK',
                summary: 'Quicklist event ack',
              },
            ]);
            this.applyQuicklistResponseWrite(
              ctx,
              sent,
              `Glasses event response: ITEM(uid=${wire.uid}, done=${String(toggled.done)}) + commResp`,
            );
          });
        }
      } else {
        this.update((state) => ({
          ...state,
          quicklist: {
            ...state.quicklist,
            active: true,
            lastEvent: `EVENT_${wire.event} (uid=${wire.uid})`,
            status: 'Event waiting to reply',
            error: (wire.errorCode ?? 0) !== 0 ? `Quicklist error ${wire.errorCode}` : null,
          },
        }));
      }
    }
    if (packet.foregroundResult !== null) {
      const res = packet.foregroundResult;
      this.update((state) => ({
        ...state,
        quicklist: {
          ...state.quicklist,
          active: true,
          resultText: res.resultText.length > 0 ? res.resultText : state.quicklist.resultText,
          status: `Foreground result created=${res.createdCount} outcome=${res.outcome}`,
          error: (res.errorCode ?? 0) !== 0 ? `Quicklist error ${res.errorCode}` : null,
        },
      }));
    }
    if (packet.foregroundAsr !== null) {
      const asr = packet.foregroundAsr;
      this.update((state) => ({
        ...state,
        quicklist: {
          ...state.quicklist,
          active: true,
          asrText: asr.text,
          status: `Foreground ASR ${asr.isFinal ? 'Complete' : 'Receiving'}`,
        },
      }));
    }
    if (packet.commRespAcked !== null) {
      this.update((state) => ({
        ...state,
        quicklist: {
          ...state.quicklist,
          status: `Command response acked=${packet.commRespAcked} err=${packet.commRespError ?? 0}`,
        },
      }));
    }
  }

  private handleTelepromptInbound(
    incoming: G2FeatureMessage,
    event: Extract<AppInbound, { kind: 'teleprompt' }>,
    entries: readonly ResponseWaiterEntry<AppInbound, AppWaiterTag>[],
  ): void {
    const packet = event.packet;
    this.logInbound('TP_RX', `Teleprompt cmd=${packet.cmdId} magic=${packet.magic}`, new Uint8Array(0), true);
    for (const entry of entries) {
      const err = packet.statusNotify?.errCode ?? packet.commErr ?? packet.modeSwitchRspErr;
      if (err !== undefined && err !== null) {
        if (err !== 0) {
          entry.settle(failOutcome('teleprompt_rejected', `Teleprompt rejected (error ${err})`, false));
        } else {
          entry.settle(okOutcome(event));
        }
      }
    }
    if (packet.statusNotify !== null) {
      const status = packet.statusNotify;
      this.update((state) => ({
        ...state,
        teleprompt: {
          ...state.teleprompt,
          active: status.cmd !== TelepromptProto.Ctrl.CLOSE && status.cmd !== 0,
          playing: status.cmd === TelepromptProto.Ctrl.START
            || status.cmd === TelepromptProto.Ctrl.RESUME
            || (state.teleprompt.playing && status.cmd === 0),
          status: status.cmd === TelepromptProto.Ctrl.START
            ? 'Started from glasses'
            : status.cmd === TelepromptProto.Ctrl.PAUSE
              ? 'Paused'
              : status.cmd === TelepromptProto.Ctrl.RESUME
                ? 'Resumed'
                : status.cmd === TelepromptProto.Ctrl.CLOSE
                  ? 'Ended'
                  : `State notification cmd=${status.cmd}`,
          error: status.errCode !== 0 ? `Teleprompt error ${status.errCode}` : null,
        },
      }));
      if (status.cmd === TelepromptProto.Ctrl.CLOSE) this.stopTelepromptSession();
    }
    if (packet.scrollSync !== null) {
      const sync = packet.scrollSync;
      this.update((state) => ({
        ...state,
        teleprompt: {
          ...state.teleprompt,
          page: sync.pageId,
          status: `Scroll sync page=${sync.pageId} line=${sync.lineId}`,
        },
      }));
    }
    if (packet.fileSelect !== null) {
      const fileId = packet.fileSelect;
      const script = this.engine.telepromptScripts().find((candidate) => candidate.id === fileId);
      this.update((state) => ({
        ...state,
        teleprompt: {
          ...state.teleprompt,
          status: `File selected: ${fileId}`,
          title: script?.title ?? fileId,
          text: script?.body ?? state.teleprompt.text,
        },
      }));
      this.enqueueInboundResponse(incoming, 'TP_SELECT', async (ctx) => {
        const packets = buildTelepromptStartPackets(this.engine, fileId, this.fireAndForgetMagic);
        const result = await this.writeSequence(ctx, [
          { serviceId: G2Sid.UI_TELEPROMPT, payload: packets.start, txLabel: 'TP_START', summary: 'Teleprompt start selected' },
          { serviceId: G2Sid.UI_TELEPROMPT, payload: packets.firstPage, txLabel: 'TP_PAGE', summary: 'Teleprompt page 0' },
        ]);
        if (!result.ok || ctx.token.cancelled) return;
        this.update((state) => ({
          ...state,
          teleprompt: {
            ...state.teleprompt,
            active: true,
            playing: true,
            title: script?.title ?? state.teleprompt.title,
            text: script?.body ?? state.teleprompt.text,
            page: 0,
            totalPages: packets.settings.totalPages,
            files: this.engine.telepromptScripts().map((item) => [item.id, item.title] as const),
            status: `Start: ${script?.title ?? fileId} (${packets.settings.totalPages} pages)`,
            error: null,
          },
        }));
        this.startTelepromptSession(fileId, script?.title ?? fileId);
      });
    }
    if (packet.fileListReq) {
      this.enqueueInboundResponse(incoming, 'TP_FILE_LIST_RSP', async (ctx) => {
        const built = buildTelepromptFileListPacket(this.engine, this.fireAndForgetMagic);
        const result = await this.writeInbound(
          ctx,
          G2Sid.UI_TELEPROMPT,
          built.packet,
          'TP_FILE_LIST',
          `Teleprompt file list files=${built.files.length}`,
        );
        if (result.ok && !ctx.token.cancelled) {
          this.update((state) => ({
            ...state,
            teleprompt: {
              ...state.teleprompt,
              active: true,
              files: built.files.map((file) => [file.fileId, file.filename] as const),
              status: `File list sent (${built.files.length})`,
            },
          }));
        }
      });
    }
    if (packet.pageDataReq !== null) {
      const pageId = packet.pageDataReq.pageId;
      this.enqueueInboundResponse(incoming, 'TP_PAGE_RSP', async (ctx) => {
        const currentFileId = this.telepromptSession?.fileId
          ?? this.engine.telepromptScripts()[0]?.id
          ?? 'custom';
        const built = buildTelepromptPagePacket(this.engine, currentFileId, pageId, this.fireAndForgetMagic);
        const result = await this.writeInbound(
          ctx,
          G2Sid.UI_TELEPROMPT,
          built.packet,
          'TP_PAGE',
          `Teleprompt page response page=${pageId}`,
        );
        if (result.ok && !ctx.token.cancelled) {
          this.update((state) => ({
            ...state,
            teleprompt: {
              ...state.teleprompt,
              page: built.page?.pageId ?? pageId,
              status: `Page ${pageId} sent`,
            },
          }));
        }
      });
    }
    if (packet.modeSwitchReq !== null) {
      this.enqueueInboundResponse(incoming, 'TP_MODE_RSP', async (ctx) => {
        await this.writeInbound(
          ctx,
          G2Sid.UI_TELEPROMPT,
          TelepromptProto.modeSwitchResponse(this.fireAndForgetMagic(), 0),
          'TP_MODE_RSP',
          'Teleprompt mode switch response',
        );
        if (!ctx.token.cancelled) {
          this.update((state) => ({
            ...state,
            teleprompt: {
              ...state.teleprompt,
              scrollMode: packet.modeSwitchReq ?? state.teleprompt.scrollMode,
              status: `Mode switch ${packet.modeSwitchReq ?? 0}`,
            },
          }));
        }
      });
    }
    if (packet.loadDoneStart !== null) {
      this.update((state) => ({
        ...state,
        teleprompt: {
          ...state.teleprompt,
          status: `Page load complete ${packet.loadDoneStart ?? 0}..${packet.loadDoneEnd ?? packet.loadDoneStart ?? 0}`,
        },
      }));
    }
    if (packet.commErr !== null) {
      this.update((state) => ({
        ...state,
        teleprompt: {
          ...state.teleprompt,
          error: packet.commErr !== 0 ? `Teleprompt error ${packet.commErr}` : null,
        },
      }));
    }
    if (packet.modeSwitchReq !== null) {
      this.update((state) => ({
        ...state,
        teleprompt: { ...state.teleprompt, scrollMode: packet.modeSwitchReq ?? state.teleprompt.scrollMode },
      }));
    }
    if (packet.endSessionReq) {
      this.stopTelepromptSession();
      this.update((state) => ({
        ...state,
        teleprompt: { ...state.teleprompt, active: false, playing: false, status: 'Session close requested' },
      }));
    }
  }

  private handleTranscribeInbound(
    event: Extract<AppInbound, { kind: 'transcribe' }>,
    entries: readonly ResponseWaiterEntry<AppInbound, AppWaiterTag>[],
  ): void {
    const packet = event.packet;
    this.logInbound('TR_RX', `Transcribe cmd=${packet.cmdId} magic=${packet.magic}`, new Uint8Array(0), true);
    for (const entry of entries) {
      const err = packet.respErr ?? packet.notify?.[1] ?? packet.ctrlErr;
      if (err !== undefined && err !== null) {
        if (err !== 0) entry.settle(failOutcome('transcribe_rejected', `Transcribe rejected (error ${err})`, false));
        else entry.settle(okOutcome(event));
      }
    }
    this.update((state) => {
      let next = state.transcribe;
      if (packet.ctrlCmd !== null) {
        next = {
          ...next,
          active: packet.ctrlCmd === TranscribeProto.Ctrl.START || packet.ctrlCmd === TranscribeProto.Ctrl.RESUME,
          status: `Control cmd=${packet.ctrlCmd}`,
        };
      }
      if (packet.resultText !== null) {
        next = {
          ...next,
          active: (packet.endFlag ?? 0) === 0,
          text: packet.resultText,
          status: (packet.endFlag ?? 0) !== 0 ? 'Dictation complete' : 'Receiving dictation',
        };
      }
      if (packet.notify !== null) {
        const [cmd, err] = packet.notify;
        next = {
          ...next,
          active: cmd !== TranscribeProto.Ctrl.CLOSE && err === 0,
          status: `Glasses notification cmd=${cmd} err=${err}`,
        };
      }
      if (packet.respErr !== null) {
        next = { ...next, error: packet.respErr !== 0 ? `Transcribe error ${packet.respErr}` : null };
      }
      return { ...state, transcribe: next };
    });
  }

  private handleConversateInbound(
    incoming: G2FeatureMessage,
    event: Extract<AppInbound, { kind: 'conversate' }>,
    entries: readonly ResponseWaiterEntry<AppInbound, AppWaiterTag>[],
  ): void {
    const packet = event.packet;
    this.logInbound('CONV_RX', `Conversate cmd=${packet.cmdId} magic=${packet.magic}`, new Uint8Array(0), true);
    for (const entry of entries) {
      const err = packet.commErr ?? packet.statusNotify?.[1] ?? packet.errCode;
      if (err !== undefined && err !== null) {
        if (err !== 0) entry.settle(failOutcome('conversate_rejected', `Conversate rejected (error ${err})`, false));
        else entry.settle(okOutcome(event));
      }
    }
    this.update((state) => {
      let next = state.conversate;
      if (packet.statusNotify !== null) {
        const [cmd, err] = packet.statusNotify;
        next = {
          ...next,
          active: cmd !== ConversateProto.Ctrl.CLOSE && err === 0,
          paused: cmd === ConversateProto.Ctrl.PAUSE,
          status: `Glasses notification cmd=${cmd} err=${err}`,
        };
      }
      if (packet.transcribeData !== null) {
        const td = packet.transcribeData;
        const turns = td.text.trim().length > 0
          ? [...state.conversate.turns, { speaker: 'Speaker', text: td.text }].slice(-30)
          : next.turns;
        next = {
          ...next,
          active: td.endFlag === 0,
          paused: next.paused,
          turns,
          status: td.endFlag !== 0 ? 'Conversation transcription complete' : 'Receiving conversation transcription',
        };
      }
      if (packet.tagData !== null) {
        next = {
          ...next,
          paused: next.paused,
          tags: [...state.conversate.tags, packet.tagData.tagText].slice(-20),
          status: `Tag: ${packet.tagData.tagText}`,
        };
      }
      if (packet.ctrlCmd !== null) {
        next = {
          ...next,
          active: packet.ctrlCmd !== ConversateProto.Ctrl.CLOSE,
          paused: packet.ctrlCmd === ConversateProto.Ctrl.PAUSE,
          status: `Control cmd=${packet.ctrlCmd}`,
        };
      }
      if (packet.commErr !== null) {
        next = { ...next, error: packet.commErr !== 0 ? `Conversate error ${packet.commErr}` : null };
      }
      if (packet.endSessionReq) {
        next = { ...next, active: false, paused: false, status: 'Conversation session ended' };
      }
      return { ...state, conversate: next };
    });
    if (packet.endSessionReq) {
      // no timer in this deterministic slice
    }
    if (packet.prepNoteListReq) {
      this.enqueueInboundResponse(incoming, 'CONV_NOTE_LIST', async (ctx) => {
        await this.writeInbound(
          ctx,
          G2Sid.UI_CONVERSATE,
          buildConversatePrepNoteListPacket(this.engine, this.fireAndForgetMagic),
          'CONV_NOTE_LIST',
          'Conversate prep note list',
        );
      });
    }
    if (packet.prepNoteSelect !== null) {
      const selection = packet.prepNoteSelect;
      if (selection[0] === 0) {
        this.enqueueInboundResponse(incoming, 'CONV_PREP_PKTS', async (ctx) => {
          const payloads = buildConversatePrepNotePackets(this.engine, selection[1], this.fireAndForgetMagic);
          for (const payload of payloads) {
            const result = await this.writeInbound(
              ctx,
              G2Sid.UI_CONVERSATE,
              payload,
              'CONV_PREP_PKT',
              'Conversate prep note packet',
            );
            if (!result.ok) return;
          }
        });
      }
    }
    if (packet.ifaceReq !== null) {
      const req = packet.ifaceReq;
      this.enqueueInboundResponse(incoming, 'CONV_IFACE_RSP', async (ctx) => {
        await this.writeInbound(
          ctx,
          G2Sid.UI_CONVERSATE,
          ConversateProto.interfaceSwitchResponse(this.fireAndForgetMagic(), 0, req.transcribe, req.aiCue),
          'CONV_IFACE_RSP',
          'Conversate interface switch response',
        );
      });
    }
    if (packet.langSwitchKey !== null) {
      this.enqueueInboundResponse(incoming, 'CONV_LANG_RSP', async (ctx) => {
        await this.writeInbound(
          ctx,
          G2Sid.UI_CONVERSATE,
          ConversateProto.langSwitchResponse(this.fireAndForgetMagic(), 0),
          'CONV_LANG_RSP',
          'Conversate language switch response',
        );
      });
    }
  }

  private handleNavigationInbound(incoming: G2FeatureMessage, event: Extract<AppInbound, { kind: 'navigation' }>): void {
    const packet = event.packet;
    this.logInbound('NAV_RX', `Navigation cmd=${packet.cmd} magic=${packet.magic}`, new Uint8Array(0));
    if (packet.compassDegrees !== null) {
      this.update((state) => ({ ...state, navigation: { ...state.navigation, compass: packet.compassDegrees } }));
    }
    if (packet.errorCode !== null && packet.errorCode !== 0) {
      const error = `Navigation error ${packet.errorCode}`;
      this.update((state) => ({ ...state, navigation: { ...state.navigation, status: error, error } }));
    }
    if (packet.cmd === NavigationProto.Cmd.DEVICE_EXIT && this.arrivalPage?.cancelled === false) {
      // The arrival page closed, not the navigation that waits for it.
      this.arrivalPage.cancel();
    } else if (packet.cmd === NavigationProto.Cmd.DEVICE_EXIT && this.getState().navigation.active) {
      this.navigationSession?.token.cancel();
      this.navigationSession = null;
      this.update((state) => ({
        ...state,
        navigation: { ...state.navigation, active: false, status: 'Navigation closed on the glasses' },
      }));
    }
    const method = packet.transportRequest;
    if (method !== null) {
      this.update((state) => ({ ...state, navigation: { ...state.navigation, transportMode: method } }));
      this.enqueueInboundResponse(incoming, 'NAV_TRANSPORT_RSP', async (ctx) => {
        await this.writeInbound(
          ctx,
          G2Sid.UI_NAVIGATION,
          NavigationProto.switchTransportResponse(this.fireAndForgetMagic(), 1),
          'NAV_TRANSPORT_RSP',
          'Navigation transport switch response',
        );
      });
    }
  }

  private handleTerminalInbound(
    incoming: G2FeatureMessage,
    event: Extract<AppInbound, { kind: 'terminal' }>,
    entries: readonly ResponseWaiterEntry<AppInbound, AppWaiterTag>[],
  ): void {
    const packet = event.packet;
    this.logInbound('TERM_RX', `Terminal cmd=${packet.cmdId} magic=${packet.magic}`, new Uint8Array(0), true);
    for (const entry of entries) {
      if (packet.commErr !== null) {
        if (packet.commErr !== 0) entry.settle(failOutcome('terminal_rejected', `Terminal error ${packet.commErr}`, false));
        else entry.settle(okOutcome(event));
      }
    }
    if (packet.startRequest) {
      this.update((state) => ({
        ...state,
        terminal: { ...state.terminal, open: true, status: 'Glasses start request' },
      }));
      this.enqueueInboundResponse(incoming, 'TERM_OPEN_RSP', async (ctx) => {
        const agents = ['Even AI Demo', 'G2 Assistant'];
        await this.writeInbound(
          ctx,
          G2Sid.UI_TERMINAL,
          buildTerminalOpenPacket(agents, this.terminalSessionId !== 0 ? this.terminalSessionId : null, this.fireAndForgetMagic),
          'TERM_OPEN',
          'Terminal open response to glasses',
        );
        this.startTerminalHeartbeat();
      });
    }
    if (packet.newSessionReq !== null) {
      const newId = ++this.terminalSeq;
      this.terminalSessionId = newId;
      this.update((state) => ({
        ...state,
        terminal: {
          ...state.terminal,
          open: true,
          sessionId: newId,
          lines: [],
          status: `New session start agent=${packet.newSessionReq ?? 1}`,
        },
      }));
      this.enqueueInboundResponse(incoming, 'TERM_NEW_SESSION', async (ctx) => {
        const answer = this.engine.aiAnswer('What is on my schedule today?');
        const accepted = await this.writeSequence(ctx, [
          { serviceId: G2Sid.UI_TERMINAL, payload: TerminalProto.operationResult(this.fireAndForgetMagic(), TerminalProto.Cmd.NEW_SESSION_RESULT, 1), txLabel: 'TERM_NEW_RES', summary: 'Terminal new session result' },
        ]);
        const result = accepted.ok ? await this.writeTerminalAnswer(ctx, 'What is on my schedule today?', newId, answer) : accepted;
        if (result.ok && !ctx.token.cancelled) {
          this.update((state) => ({
            ...state,
            terminal: {
              ...state.terminal,
              open: true,
              sessionId: newId,
              lines: [
                ...state.terminal.lines,
                { kind: 'user' as const, text: 'What is on my schedule today?', time: this.engine.nowText() },
                { kind: 'assistant' as const, text: answer, time: this.engine.nowText() },
              ].slice(-30),
              status: 'Response complete',
            },
          }));
        }
      });
    }
    if (packet.switchReq !== null) {
      const [sessionId] = packet.switchReq;
      this.terminalSessionId = sessionId;
      this.update((state) => ({
        ...state,
        terminal: { ...state.terminal, sessionId, status: `Session changed ${sessionId}` },
      }));
      this.enqueueInboundResponse(incoming, 'TERM_SWITCH_RSP', async (ctx) => {
        const { lines } = this.getState().terminal;
        const turned = await this.turnToTerminalSession(ctx, sessionId, [
          { serviceId: G2Sid.UI_TERMINAL, payload: TerminalProto.operationResult(this.fireAndForgetMagic(), TerminalProto.Cmd.SESSION_SWITCH_RESULT, 1), txLabel: 'TERM_SWITCH_RES', summary: 'Terminal session switch result' },
        ]);
        if (!turned.ok) return;
        await this.writeSequence(ctx, lines.map((line) => ({
          serviceId: G2Sid.UI_TERMINAL,
          payload: TerminalProto.contentUpsert(
            this.fireAndForgetMagic(),
            sessionId,
            this.terminalContentId++,
            line.kind === 'user' ? TerminalProto.ContentKind.USER_INPUT : TerminalProto.ContentKind.AGENT_RESULT,
            line.text,
          ),
          txLabel: 'TERM_CONTENT',
          summary: 'Terminal session line',
        })));
      });
    } else if (packet.queryReply !== null) {
      const [queryId, optionId] = packet.queryReply;
      this.update((state) => ({
        ...state,
        terminal: { ...state.terminal, status: `Question response query=${queryId} option=${optionId}` },
      }));
    } else if (packet.agentInterrupt !== null) {
      const sessionId = packet.agentInterrupt;
      this.update((state) => ({
        ...state,
        terminal: { ...state.terminal, status: `Agent interrupt session=${sessionId}` },
      }));
      this.enqueueInboundResponse(incoming, 'TERM_INTERRUPT', async (ctx) => {
        await this.writeInbound(
          ctx,
          G2Sid.UI_TERMINAL,
          TerminalProto.sessionState(this.fireAndForgetMagic(), sessionId, TerminalProto.SessionState.IDLE),
          'TERM_STATE',
          'Terminal interrupt state idle',
        );
      });
    } else if (packet.voiceCmd === 2) {
      const sessionId = this.terminalSessionId !== 0 ? this.terminalSessionId : ++this.terminalSeq;
      this.terminalSessionId = sessionId;
      this.enqueueInboundResponse(incoming, 'TERM_VOICE', async (ctx) => {
        const answer = this.engine.aiAnswer('Voice input question');
        await this.writeTerminalAnswer(ctx, 'Voice input question', sessionId, answer);
      });
    } else if (packet.exitNotify) {
      this.stopTerminalHeartbeat();
      this.update((state) => ({
        ...state,
        terminal: { ...state.terminal, open: false, status: 'Terminal closed' },
      }));
    }
    if (packet.commErr !== null) {
      this.update((state) => ({
        ...state,
        terminal: { ...state.terminal, error: packet.commErr !== 0 ? `Terminal error ${packet.commErr}` : null },
      }));
    }
    if (packet.asrText !== null) {
      this.update((state) => ({
        ...state,
        terminal: { ...state.terminal, status: `Glasses ASR: ${packet.asrText?.slice(0, 30) ?? ''}` },
      }));
    }
    if (packet.displayState !== null) {
      this.terminalShown.sessionId = packet.displayStateSession;
      for (const waiting of this.terminalShown.waiting) waiting.cancel();
      this.update((state) => ({
        ...state,
        terminal: { ...state.terminal, displayState: packet.displayState },
      }));
    }
  }

  private handleDashboardInbound(event: Extract<AppInbound, { kind: 'dashboard' }>): void {
    const packet = event.packet;
    this.logInbound('DASH_RX', `Dashboard cmd=${packet.cmdId} magic=${packet.magic}`, new Uint8Array(0));
    const parts: string[] = [];
    if (packet.status !== null) {
      parts.push(`Notifications ${packet.status.unreadCount ?? '-'} · power L=${packet.status.powerLeft ?? '-'} R=${packet.status.powerRight ?? '-'}`);
    }
    if (packet.pageState !== null) {
      parts.push(`Page type=${packet.pageState.currentPageType ?? '-'} widget=${packet.pageState.activeWidgetType ?? '-'}`);
    }
    this.update((state) => ({
      ...state,
      dashboard: {
        ...state.dashboard,
        active: true,
        status: 'Glasses status received',
        deviceState: parts.join(' · ') || state.dashboard.deviceState,
        lastSync: this.engine.nowText(),
      },
    }));
  }

  private handleEvenHubInbound(
    incoming: G2FeatureMessage,
    event: Extract<AppInbound, { kind: 'evenhub' }>,
    entries: readonly ResponseWaiterEntry<AppInbound, AppWaiterTag>[],
  ): void {
    const packet = event.packet;
    this.logInbound('HUB_RX', `EvenHub cmd=${packet.cmd} magic=${packet.magic} field=${packet.responseField ?? '-'} code=${packet.responseError ?? '-'}`, new Uint8Array(0), true);
    if (packet.responseField === null) {
      this.handleEvenHubDeviceEvent(event);
      return;
    }
    for (const entry of entries) {
      const tag = entry.tag;
      if (packet.responseField !== tag.expectedField || packet.cmd !== tag.expectedCmd) {
        entry.settle(failOutcome(
          'malformed_ack',
          `Unexpected EvenHub ACK cmd=${packet.cmd} field=${packet.responseField} for ${tag.label} (expected cmd=${tag.expectedCmd ?? '-'} field=${tag.expectedField ?? '-'})`,
          false,
        ));
        continue;
      }
      if (!packet.isSuccess) {
        entry.settle(failOutcome(
          'evenhub_rejected',
          `EvenHub rejected ${tag.label} (cmd=${packet.cmd}, field=${packet.responseField}, code=${packet.responseError ?? 'missing'})`,
          false,
        ));
        continue;
      }
      entry.settle(okOutcome(event));
    }
    if (entries.length === 0 && packet.cmd === EvenHubCmd.MENU_STARTUP_NOTIFY) {
      // handled below via device event/notify path
    }
    if (packet.responseField === 23) {
      this.update((state) => ({
        ...state,
        evenHub: { ...state.evenHub, imuEnabled: packet.imuEnabled !== null ? packet.imuEnabled !== 0 : state.evenHub.imuEnabled },
      }));
    }
    const fieldLabel = packet.responseField === 6 ? 'image fragment' : packet.responseField === 4 ? 'page create' : packet.responseField === 8 ? 'page rebuild' : packet.responseField === 10 ? 'text update' : packet.responseField === 12 ? 'shutdown' : packet.responseField === 15 ? 'heartbeat' : packet.responseField === 19 ? 'audio control' : packet.responseField === 20 ? 'menu startup notify' : packet.responseField === 21 ? 'menu startup response' : packet.responseField === 23 ? 'IMU' : packet.responseField === 24 ? 'menu item click' : packet.responseField === 25 ? 'subitem switch request' : packet.responseField === 26 ? 'subitem switch response' : `field ${packet.responseField}`;
    this.update((state) => ({
      ...state,
      evenHub: {
        ...state.evenHub,
        lastAckField: packet.responseField,
        lastAckCode: packet.responseError,
        lastEvent: `EvenHub ACK ${fieldLabel} code=${packet.responseError ?? '-'}`,
      },
    }));
    if (packet.responseField === 20) {
      this.enqueueInboundResponse(incoming, 'HUB_MENU_START', async (ctx) => {
        const response = EvenHubProto.menuStartupResponse(packet.magic, 0, '');
        await this.writeInbound(ctx, G2Sid.UI_EVENHUB, response, 'HUB_MENU_RESP', 'EvenHub menu startup response');
      });
    }
    if (packet.responseField === 24 && packet.menuClickItemId !== null) {
      this.update((state) => ({
        ...state,
        evenHub: {
          ...state.evenHub,
          lastEvent: `Menu item clicked itemId=${packet.menuClickItemId ?? 0}`,
        },
      }));
    }
    if (packet.responseField === 25 && packet.menuSubParentId !== null && packet.menuSubItemId !== null) {
      const parent = packet.menuSubParentId;
      const sub = packet.menuSubItemId;
      this.update((state) => ({
        ...state,
        evenHub: {
          ...state.evenHub,
          menuSubItem: sub,
          lastEvent: `Menu subitem switch request parent=${parent} sub=${sub}`,
        },
      }));
      this.enqueueInboundResponse(incoming, 'HUB_MENU_SUB', async (ctx) => {
        const response = EvenHubProto.menuSubItemSwitchResponse(parent, sub, 0, packet.magic);
        await this.writeInbound(ctx, G2Sid.UI_EVENHUB, response, 'HUB_MENU_SUB_RSP', 'EvenHub menu subitem response');
      });
    }
  }

  private handleEvenHubDeviceEvent(event: Extract<AppInbound, { kind: 'evenhub' }>): void {
    const packet = event.packet;
    const description = EvenHubProto.describeEvent(packet);
    let lastImu: string | null = null;
    let lastImuAt: string | null = null;
    let exitStatus: string | null = null;
    if (packet.sysEvent !== null) {
      const sys = packet.sysEvent;
      if (sys.eventType === 8 && sys.imuX !== null && sys.imuY !== null && sys.imuZ !== null) {
        lastImu = `${sys.imuX.toFixed(3)}, ${sys.imuY.toFixed(3)}, ${sys.imuZ.toFixed(3)}`;
        lastImuAt = this.engine.nowText();
      }
      if (sys.eventType === 6 || sys.eventType === 7) {
        exitStatus = sys.eventType === 6 ? 'Glasses page abnormal exit' : 'Glasses page system exit';
        this.stopEvenHubHeartbeat();
      }
    }
    this.update((state) => ({
      ...state,
      evenHub: {
        ...state.evenHub,
        lastEvent: description ?? state.evenHub.lastEvent,
        lastImu: lastImu ?? state.evenHub.lastImu,
        lastImuAt: lastImuAt ?? state.evenHub.lastImuAt,
        pageOpen: exitStatus !== null ? false : state.evenHub.pageOpen,
        menuOpen: exitStatus !== null ? false : state.evenHub.menuOpen,
        imageStatus: exitStatus ?? state.evenHub.imageStatus,
      },
    }));
    if (packet.cmd === EvenHubCmd.DEVICE_EVENT) {
      const input = packet.listEvent !== null ? 'list' : packet.textEvent !== null ? 'text' : packet.sysEvent !== null ? `sys type=${packet.sysEvent.eventType}` : 'unknown';
      this.log('HUB_EVENT', `EvenHub input ${input}`, { dir: 'RX' });
    }
  }

  private handleHealthInbound(event: Extract<AppInbound, { kind: 'health' }>): void {
    const packet = event.packet;
    this.logInbound('HEALTH_RX', `Health cmd=${packet.cmd} magic=${packet.magic} single=${packet.single !== null} mult=${packet.mult !== null} sleep=${packet.sleep !== null}`, new Uint8Array(0), true);
    this.update((state) => {
      let next = state.health;
      if (packet.single !== null) {
        next = { ...next, single: buildHealthMetricUi(packet.single), lastSummary: `single ${HealthProto.dataTypeLabel(packet.single.dataType)}` };
      }
      if (packet.mult !== null) {
        const mult = packet.mult;
        next = {
          ...next,
          multi: mult.dataSet.map((metric) => buildHealthMetricUi(metric, mult.historyState, mult.updatedAt)),
          lastSummary: `mult ${HealthProto.dataTypeLabel(mult.dataType)} sets=${mult.dataSet.length}`,
        };
      }
      if (packet.singleHighlight !== null) {
        next = { ...next, highlight: `${HealthProto.dataTypeLabel(packet.singleHighlight.dataType)}: ${packet.singleHighlight.text}` };
      }
      if (packet.multHighlight !== null) {
        const text = packet.multHighlight.highlights
          .map((highlight) => `${HealthProto.dataTypeLabel(highlight.dataType)}: ${highlight.text}`)
          .join(' / ');
        next = { ...next, highlight: text.length > 0 ? text : next.highlight };
      }
      if (packet.sleep !== null) {
        const sleep = packet.sleep;
        next = {
          ...next,
          sleepGrade: sleep.gradeText,
          sleepStart: sleep.startAt,
          sleepEnd: sleep.endAt,
          sleepSegments: sleep.segments.map((segment) => ({
            state: segment.state,
            label: HealthProto.sleepStateLabel(segment.state),
            durationSec: segment.durationSec,
          })),
          lastSummary: `sleep grade='${sleep.gradeText}' segments=${sleep.segments.length}`,
        };
      }
      return {
        ...state,
        health: { ...next, lastUpdated: this.engine.nowText(), lastSummary: next.lastSummary },
      };
    });
  }

  private handleSyncInfoInbound(
    incoming: G2FeatureMessage,
    event: Extract<AppInbound, { kind: 'sync-info' }>,
    entries: readonly ResponseWaiterEntry<AppInbound, AppWaiterTag>[],
  ): void {
    this.logInbound('SYNC_RX', `SyncInfo cmd=${event.cmd} bg=${event.ids?.backgroundAppId ?? '-'} fg=${event.ids?.foregroundAppId ?? '-'}`, new Uint8Array(0));
    if (event.cmd !== SyncInfoProto.Cmd.OS_NOTIFY) return;
    for (const entry of entries) {
      if (event.ids === null) {
        entry.settle(failOutcome('malformed_ack', 'SyncInfo notify missing app ids', false));
      } else {
        entry.settle(okOutcome(event));
      }
    }
    if (event.ids === null) return;
    const ids = event.ids;
    for (const appId of [ids.backgroundAppId, ids.foregroundAppId]) {
      for (const opened of this.glassesAppWaiters.get(appId) ?? []) opened();
    }
    this.update((state) => ({
      ...state,
      syncInfo: {
        ...state.syncInfo,
        backgroundAppId: ids.backgroundAppId,
        foregroundAppId: ids.foregroundAppId,
        status: `SyncInfo bg=${ids.backgroundAppId} fg=${ids.foregroundAppId}`,
      },
    }));
    if (ids.foregroundAppId === 0x0c) {
      this.enqueueInboundResponse(incoming, 'SYNC_QUICKLIST', async (ctx) => {
        await this.writeInbound(
          ctx,
          G2Sid.UI_QUICKLIST,
          buildQuicklistFullSyncPacket(this.engine, QuicklistProto.DataType.FULL_UPDATE, this.fireAndForgetMagic),
          'QUICK_FULL',
          'Quicklist full sync on foreground quicklist',
        );
      });
    } else if (ids.foregroundAppId === 0x03) {
      this.enqueueInboundResponse(incoming, 'SYNC_MENU', async (ctx) => {
        await this.writeInbound(
          ctx,
          G2Sid.UI_MENU,
          buildMenuInfoPacket(this.engine, this.fireAndForgetMagic),
          'MENU_INFO',
          'Menu info on foreground menu',
        );
      });
    }
  }

  private handleModuleConfigInbound(event: Extract<AppInbound, { kind: 'module-config' }>): void {
    const packet = event.packet;
    this.logInbound('CFG_RX', `ModuleConfig cmd=${packet.cmd} magic=${packet.magic} lang=${packet.languageIndex ?? '-'} autoClose=${packet.autoCloseValue ?? '-'}`, new Uint8Array(0));
    this.update((state) => ({
      ...state,
      syncInfo: {
        ...state.syncInfo,
        languageIndex: packet.languageIndex ?? state.syncInfo.languageIndex,
        dashboardAutoClose: packet.autoCloseValue ?? state.syncInfo.dashboardAutoClose,
      },
    }));
  }

  private handleMenuInbound(event: Extract<AppInbound, { kind: 'menu' }>): void {
    const packet = event.packet;
    this.logInbound('MENU_RX', `Menu cmd=${packet.cmd} magic=${packet.magic} resp=${packet.res?.respValue ?? '-'}`, new Uint8Array(0));
    this.update((state) => ({
      ...state,
      menu: {
        ...state.menu,
        lastResp: packet.res?.respValue ?? state.menu.lastResp,
        status: packet.res !== null
          ? `Glasses menu response value=${packet.res.respValue}`
          : state.menu.status,
      },
    }));
  }

  private handleOnboardingInbound(event: Extract<AppInbound, { kind: 'onboarding' }>): void {
    const packet = event.packet;
    this.logInbound('ONB_RX', `Onboarding cmd=${packet.cmdId} magic=${packet.magic} process=${packet.processId ?? '-'} event=${packet.event ?? '-'}`, new Uint8Array(0));
    this.update((state) => ({
      ...state,
      onboarding: {
        ...state.onboarding,
        processId: packet.processId ?? state.onboarding.processId,
        subProcessId: packet.subProcessId ?? state.onboarding.subProcessId,
        event: packet.event ?? state.onboarding.event,
        eventParam: packet.eventParam ?? state.onboarding.eventParam,
        status: packet.event !== null
          ? `Event ${packet.event} param=${packet.eventParam ?? 0}`
          : packet.processId !== null
            ? `Process ${packet.processId}`
            : state.onboarding.status,
        error: packet.errCode !== null && packet.errCode !== 0 ? `Onboarding error ${packet.errCode}` : null,
      },
    }));
  }

  private handleGlassesCaseInbound(event: Extract<AppInbound, { kind: 'glasses-case' }>): void {
    const packet = event.packet;
    if (packet === null) return;
    this.logInbound('CASE_RX', `GlassesCase soc=${packet.soc ?? '-'} charge=${packet.chargeStatus ?? '-'}`, new Uint8Array(0));
    this.update((state) => ({
      ...state,
      glassesCase: {
        ...state.glassesCase,
        soc: packet.soc,
        chargeStatus: packet.chargeStatus,
        lidStatus: packet.lidStatus,
        inCase: packet.inCase,
        errorCode: packet.errorCode,
        lastAt: this.engine.nowText(),
        op: confirmedOp('response', 'glasses case info received'),
      },
    }));
  }

  private handleRingRelayInbound(event: Extract<AppInbound, { kind: 'ring-relay' }>): void {
    const packet = event.packet;
    const summary = packet.raw !== null
      ? `battery=${packet.raw.battery ?? '-'} hr=${packet.raw.hr ?? '-'} spo2=${packet.raw.spo2 ?? '-'} hrv=${packet.raw.hrv ?? '-'} steps=${packet.raw.steps ?? '-'}`
      : packet.event !== null
        ? `event=${packet.event.eventId} param=${packet.event.eventParam}`
        : 'empty relay';
    this.logInbound('RING_RELAY_RX', `G2 ring relay ${summary}`, new Uint8Array(0));
    this.update((state) => ({
      ...state,
      health: {
        ...state.health,
        lastRingRelay: summary,
        lastUpdated: this.engine.nowText(),
      },
    }));
  }

  private handleNotificationInbound(event: Extract<AppInbound, { kind: 'notification' }>): void {
    const packet = event.packet;
    this.logInbound('NOTI_RX', `Notification cmd=${packet.cmd} magic=${packet.magic}`, new Uint8Array(0));
    if (packet.whitelistCheck === null && packet.whitelistCtrlDisable === null) return;
    this.update((state) => ({
      ...state,
      fileService: {
        ...state.fileService,
        whitelistCrc: packet.whitelistCheck?.crc ?? state.fileService.whitelistCrc,
        whitelistStatus: packet.whitelistCheck?.status ?? state.fileService.whitelistStatus,
        whitelistDisabled: packet.whitelistCtrlDisable !== null
          ? packet.whitelistCtrlDisable !== 0
          : state.fileService.whitelistDisabled,
        error: (packet.whitelistCheck?.errorCode ?? packet.whitelistCtrlError ?? 0) !== 0
          ? `Notification error ${packet.whitelistCheck?.errorCode ?? packet.whitelistCtrlError ?? 0}`
          : null,
      },
    }));
  }

  private handleDashboardExtInbound(
    incoming: G2FeatureMessage,
    event: Extract<AppInbound, { kind: 'dashboard-ext' }>,
    entries: readonly ResponseWaiterEntry<AppInbound, AppWaiterTag>[],
  ): void {
    const packet = event.packet;
    this.logInbound('DEXT_RX', `DashboardExt cmd=${packet.cmdId} magic=${packet.magic}`, new Uint8Array(0));
    const upload = this.dashboardExtUpload;
    if (entries.length === 0 && upload !== null && incoming.generation === upload.generation) {
      const timely =
        (packet.cmdId === DashboardExtLayout.CMD_NOTIFY_TRANSMIT_START && upload.phase === 'awaiting-start')
        || (packet.cmdId === DashboardExtLayout.CMD_NOTIFY_UPDATE_SUCCESS && upload.phase === 'awaiting-success');
      if (timely) upload.early.set(packet.cmdId, packet);
    }
    for (const entry of entries) {
      const tag = entry.tag;
      if (tag.expectedCmd !== undefined && packet.cmdId !== tag.expectedCmd) {
        entry.settle(failOutcome('malformed_ack', `Unexpected DashboardExt response cmd=${packet.cmdId} expected=${tag.expectedCmd}`, false));
        continue;
      }
      if (packet.cmdId === DashboardExtLayout.CMD_RESPONSE_INFO) {
        if (packet.pbInfo === null) {
          entry.settle(failOutcome('malformed_ack', 'DashboardExt info response missing pbInfo', false));
        } else {
          entry.settle(okOutcome(event));
        }
      } else if (packet.cmdId === DashboardExtLayout.CMD_RESPONSE_UPGRADE) {
        if (packet.upgradeStatus === null) {
          entry.settle(failOutcome('malformed_ack', 'DashboardExt upgrade response missing status', false));
        } else if (packet.upgradeStatus !== 0) {
          entry.settle(failOutcome('dashboard_ext_upgrade_rejected', `DashboardExt upgrade rejected status=${packet.upgradeStatus}`, true));
        } else {
          entry.settle(okOutcome(event));
        }
      } else if (packet.cmdId === DashboardExtLayout.CMD_NOTIFY_TRANSMIT_START) {
        if (packet.transmitStartCmd === null) {
          entry.settle(failOutcome('malformed_ack', 'DashboardExt transmit start missing cmd', false));
        } else {
          entry.settle(okOutcome(event));
        }
      } else if (packet.cmdId === DashboardExtLayout.CMD_RESPONSE_PB_FILE_DATA) {
        if (packet.resFile === null) {
          entry.settle(failOutcome('malformed_ack', 'DashboardExt fragment response missing file data', false));
          continue;
        }
        const file = packet.resFile;
        if (
          (tag.expectedSessionId !== undefined && file.sessionId !== tag.expectedSessionId)
          || (tag.expectedFragmentIndex !== undefined && file.fragmentIndex !== tag.expectedFragmentIndex)
          || (tag.expectedTotalSize !== undefined && file.totalSize !== tag.expectedTotalSize)
        ) {
          entry.settle(failOutcome(
            'malformed_ack',
            `DashboardExt fragment ACK mismatch session=${file.sessionId} index=${file.fragmentIndex} total=${file.totalSize}`,
            false,
          ));
          continue;
        }
        if (file.osStatus !== 0) {
          entry.settle(failOutcome('dashboard_ext_fragment_rejected', `DashboardExt fragment rejected osStatus=${file.osStatus}`, true));
        } else {
          entry.settle(okOutcome(event));
        }
      } else if (packet.cmdId === DashboardExtLayout.CMD_NOTIFY_UPDATE_SUCCESS) {
        if (packet.updateNotify === null) {
          entry.settle(failOutcome('malformed_ack', 'DashboardExt update notification missing code', false));
        } else if (packet.updateNotify !== 0) {
          entry.settle(failOutcome('dashboard_ext_update_failed', `DashboardExt update failed cmd=${packet.updateNotify}`, false));
        } else {
          entry.settle(okOutcome(event));
        }
      } else {
        entry.settle(failOutcome('malformed_ack', `Unexpected DashboardExt cmd=${packet.cmdId}`, false));
      }
    }
    if (packet.cmdId === DashboardExtLayout.CMD_RESPONSE_INFO && packet.pbInfo !== null) {
      const info = packet.pbInfo;
      this.update((state) => ({
        ...state,
        dashboard: {
          ...state.dashboard,
          extInfoStatus: `File info received: exists=${String(info.exists !== 0)} version=${info.version} hash=${info.hash}`,
          extFileExists: info.exists !== 0,
          extVersion: info.version,
          extHash: info.hash,
          status: 'DashboardExt file info received',
          lastSync: this.engine.nowText(),
        },
      }));
    } else if (packet.cmdId === DashboardExtLayout.CMD_RESPONSE_UPGRADE) {
      this.update((state) => ({
        ...state,
        dashboard: {
          ...state.dashboard,
          extUploadStatus: `Upgrade response status=${packet.upgradeStatus ?? '-'}`,
        },
      }));
    } else if (packet.cmdId === DashboardExtLayout.CMD_NOTIFY_TRANSMIT_START) {
      this.update((state) => ({
        ...state,
        dashboard: {
          ...state.dashboard,
          extUploadStatus: `Transmit start notification received (cmd=${packet.transmitStartCmd ?? 0})`,
        },
      }));
    } else if (packet.cmdId === DashboardExtLayout.CMD_NOTIFY_UPDATE_SUCCESS) {
      const code = packet.updateNotify ?? 0;
      this.update((state) => ({
        ...state,
        dashboard: {
          ...state.dashboard,
          extUploadStatus: code === 0 ? 'Update success notification received' : `Update failure notification cmd=${code}`,
        },
      }));
    } else if (packet.cmdId === DashboardExtLayout.CMD_WIDGET_CTX_RESPONSE && packet.widgetCtx !== null) {
      const widget = packet.widgetCtx;
      this.update((state) => ({
        ...state,
        dashboard: {
          ...state.dashboard,
          extUploadStatus: `Widget context response sub=${widget.subCmd} status=${widget.status} pos=${widget.widgetPositionIndex} userExt=${widget.userExtIndex}`,
        },
      }));
    } else if (packet.cmdId === DashboardExtLayout.CMD_WIDGET_CTX_UPDATE && packet.widgetCtxUpdate !== null) {
      const update = packet.widgetCtxUpdate;
      if (update.imageRawDataSize > 0) {
        this.enqueueInboundResponse(incoming, 'DEXT_WIDGET_IMG_ACK', async (ctx) => {
          await this.writeInbound(
            ctx,
            G2Sid.SERVICE_MODULE_DASHBOARD_EXT,
            buildDashboardExtWidgetCtxResponse({
              widgetPositionIndex: update.imageWidgetPosition ?? 0,
              userExtIndex: update.imageUserExtIndex ?? 0,
              mapSessionId: update.imageSessionId ?? 0,
              mapFragmentIndex: update.imageFragmentIndex ?? 0,
              nextMagic: this.fireAndForgetMagic,
            }),
            'DEXT_WIDGET_IMG_ACK',
            'DashboardExt widget context image ack',
          );
        });
      }
    }
  }

  // ---- Exposed read-only helpers for tests/tooling ----------------------

  currentImageTilesForTest(): readonly EvenHubImageTile[] {
    return this.currentImage?.tiles ?? [];
  }

  imagePreviewPngForTest(): Uint8Array | null {
    return this.currentImage?.previewPng ?? null;
  }

  currentImageForTest(): EvenHubImageState | null {
    return this.currentImage;
  }
}
