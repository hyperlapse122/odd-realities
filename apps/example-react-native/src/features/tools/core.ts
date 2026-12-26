import { DevCfgProto, G2Sid } from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import type { EvenAdbBridgeApi } from '../../../modules/even-adb-bridge/src/even-adb-bridge';
import type { Outcome, ScannedDevice } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  type ActiveRole,
  type GattTraffic,
  type G2Link,
  type R1Link,
  type ActiveLink,
  type SessionHost,
  errorCodeOf,
  errorMessageOf,
  failOutcome,
  okOutcome,
  bytesToHex,
  publishFeatureState,
  deviceClock,
  type DeviceTimer,
} from '@hyperlapse122/odd-realities-react-native/session';
import type { ToolsSettingsStorage } from './storage';
import {
  applyPersistedToolsSettings,
  parsePersistedToolsSettings,
  serializeToolsSettings,
} from './storage';
import {
  createInitialToolsSettingsState,
  DEFAULT_NOTIFICATION_PREFS,
  TOOLS_SETTINGS_SLOT,
  type FeedbackArea,
  type NotificationAccessState,
  type NotificationPrefs,
  type ToolsSettingsState,
} from './types';
import type { CapturedNotificationInput } from './notifications';

const G2_CONTROL_WRITE = GATT_UUIDS.G2_CONTROL_WRITE;

export interface NotificationCapabilityPort {
  getStatus(): Promise<NotificationAccessState>;
  openAccessSettings(): Promise<{ ok: boolean; reason: string | null }>;
  requestPermission(): Promise<NotificationAccessState>;
  getInterruptionFilter(): Promise<number | null>;
  drainEvents(): Promise<readonly CapturedNotificationInput[]>;
  ackEvents(throughSequence: number): Promise<void>;
  subscribe(listener: (event: CapturedNotificationInput) => void): () => void;
  setCaptureEnabled(enabled: boolean): Promise<void>;
}

export interface ToolsSessionControl {
  disconnect?(role: ActiveRole): Promise<void>;
  startScan?(): void;
  stopScan?(): void;
  connect?(role: ActiveRole, device: ScannedDevice): Promise<void>;
  unbond?(address: string): Promise<{ removed?: boolean; supported?: boolean; reason?: string | null }>;
  retryG2Auth?(): Promise<void>;
  observeTraffic?(listener: (traffic: GattTraffic) => void): () => void;
}

export interface FeatureCoreOptions {
  readonly host: SessionHost;
  readonly g2Link: G2Link;
  readonly r1Link: R1Link;
  readonly storage?: ToolsSettingsStorage | null;
  readonly notifications?: NotificationCapabilityPort | null;
  readonly adbBridge?: EvenAdbBridgeApi | null;
  readonly sessionControl?: ToolsSessionControl | null;
  readonly ownPackageId?: string;
  readonly ignoredPackages?: readonly string[];
  readonly isEvenAiActive?: () => boolean;
  readonly fileTimeoutMs?: number;
  readonly notificationTimeoutMs?: number;
  readonly evenHubTimeoutMs?: number;
  readonly fileRetries?: number;
  readonly retryDelayMs?: number;
  readonly fileStepDelayMs?: number;
  readonly ringCommandDelayMs?: number;
  readonly fragmentDelayMs?: number;
  readonly offlinePairingPollMs?: number;
  readonly offlinePairingTimeoutMs?: number;
  readonly evenHubHeartbeatMs?: number;
}

export interface CancelHooks {
  cancelRole(role: ActiveRole, code: string, message: string): void;
  cancelAll(code: string, message: string): void;
  onDispose(): void;
  onReset(): void;
}

export class FeatureCore {
  readonly host: SessionHost;
  readonly g2Link: G2Link;
  readonly r1Link: R1Link;
  readonly storage: ToolsSettingsStorage | null;
  readonly notifications: NotificationCapabilityPort | null;
  readonly adbBridge: EvenAdbBridgeApi | null;
  readonly sessionControl: ToolsSessionControl | null;
  readonly ownPackageId: string;
  readonly ignoredPackages: ReadonlySet<string>;
  readonly isEvenAiActive: () => boolean;
  readonly fileTimeoutMs: number;
  readonly notificationTimeoutMs: number;
  readonly evenHubTimeoutMs: number;
  readonly fileRetries: number;
  readonly retryDelayMs: number;
  readonly fileStepDelayMs: number;
  readonly ringCommandDelayMs: number;
  readonly fragmentDelayMs: number;
  readonly offlinePairingPollMs: number;
  readonly offlinePairingTimeoutMs: number;
  readonly evenHubHeartbeatMs: number;
  readonly timers = new Set<DeviceTimer>();

  state: ToolsSettingsState;
  disposed = false;
  private persistChain: Promise<void> = Promise.resolve();
  private readonly hooks: CancelHooks[] = [];

  constructor(options: FeatureCoreOptions) {
    this.host = options.host;
    this.g2Link = options.g2Link;
    this.r1Link = options.r1Link;
    this.storage = options.storage ?? null;
    this.notifications = options.notifications ?? null;
    this.adbBridge = options.adbBridge ?? null;
    this.sessionControl = options.sessionControl ?? null;
    this.ownPackageId = options.ownPackageId ?? 'com.oddrealities.example';
    this.ignoredPackages = new Set(options.ignoredPackages ?? []);
    this.isEvenAiActive = options.isEvenAiActive ?? (() => false);
    this.fileTimeoutMs = options.fileTimeoutMs ?? 8_000;
    this.notificationTimeoutMs = options.notificationTimeoutMs ?? 1_800;
    this.evenHubTimeoutMs = options.evenHubTimeoutMs ?? 1_400;
    this.fileRetries = options.fileRetries ?? 3;
    this.retryDelayMs = options.retryDelayMs ?? 60;
    this.fileStepDelayMs = options.fileStepDelayMs ?? 10;
    this.ringCommandDelayMs = options.ringCommandDelayMs ?? 90;
    this.fragmentDelayMs = options.fragmentDelayMs ?? 160;
    this.offlinePairingPollMs = options.offlinePairingPollMs ?? 400;
    this.offlinePairingTimeoutMs = options.offlinePairingTimeoutMs ?? 45_000;
    this.evenHubHeartbeatMs = options.evenHubHeartbeatMs ?? 5_000;
    this.state = createInitialToolsSettingsState();
    this.publish();
  }

  registerHooks(hooks: CancelHooks): void {
    this.hooks.push(hooks);
  }

  getSnapshot() {
    return this.host.getSnapshot();
  }

  publish(): void {
    if (this.disposed) return;
    publishFeatureState(this.host, TOOLS_SETTINGS_SLOT, this.state);
  }

  update(updater: (state: ToolsSettingsState) => ToolsSettingsState): void {
    if (this.disposed) return;
    const next = updater(this.state);
    if (next === this.state) return;
    this.state = next;
    this.publish();
  }

  setFeedback(area: FeedbackArea, ok: boolean, message: string): void {
    this.update((state) => ({
      ...state,
      feedback: { area, ok, message: this.host.clean(message) },
    }));
  }

  nextR1Seq(): number {
    return this.r1Link.nextSeq();
  }

  nowMs(): number {
    const value = this.host.clock.date.now().getTime();
    if (!Number.isFinite(value)) throw new RangeError('Session clock returned an invalid date');
    return value;
  }

  g2Ready(): boolean {
    const snapshot = this.getSnapshot();
    return (
      snapshot.g2.right.ready
      && snapshot.g2.right.connected
      && snapshot.g2.auth.status === 'ok'
    );
  }

  r1Ready(): boolean {
    const snapshot = this.getSnapshot();
    return snapshot.r1.link.ready && snapshot.r1.link.connected && snapshot.r1.pair.status === 'ok';
  }

  currentG2Record(): ActiveLink | null {
    if (!this.g2Ready()) return null;
    const record = this.host.activeLink('g2_r');
    if (record === undefined || !record.connection.connected) return null;
    return record;
  }

  currentR1Record(): ActiveLink | null {
    if (!this.r1Ready()) return null;
    const record = this.host.activeLink('r1');
    if (record === undefined || !record.connection.connected) return null;
    return record;
  }

  isCurrent(record: ActiveLink): boolean {
    return this.host.isCurrentLink(
      record.role,
      record.epoch,
      record.generation,
      record.connection,
    );
  }

  logSys(tag: string, label: string, summary: string, hex?: string | null): void {
    this.host.appendLog({
      dir: 'SYS',
      tag,
      label,
      summary: this.host.clean(summary),
      ...(hex !== undefined ? { hex } : {}),
    });
  }

  logRx(tag: string, label: string, summary: string, hex: string, redacted = false): void {
    this.host.appendLog({
      dir: 'RX',
      tag,
      label,
      summary: this.host.clean(summary),
      hex,
      redacted,
    });
  }

  logTxRaw(tag: string, label: string, summary: string, bytes: Uint8Array): void {
    this.host.appendLog({
      dir: 'TX',
      tag,
      label,
      summary: this.host.clean(summary),
      hex: bytesToHex(bytes),
      redacted: false,
    });
  }

  rejectLocal(area: FeedbackArea, code: string, message: string, label = 'ACTION_REJECTED'): void {
    const clean = this.host.clean(message);
    this.setFeedback(area, false, clean);
    this.host.apply((current) => {
      const logged = this.host.withLog(current, {
        dir: 'SYS',
        tag: 'TOOLS',
        label,
        summary: `${code}: ${clean}`,
      });
      return this.host.withError(logged, TOOLS_SETTINGS_SLOT, code, clean);
    });
  }

  reportBusy(area: FeedbackArea, action: string): void {
    this.host.reportOperationBusy('g2_r', action);
    this.setFeedback(area, false, `${action} rejected: operation queue is full`);
  }

  rejectUnavailable(area: FeedbackArea, action: string, role: 'g2_r' | 'r1'): void {
    const message = role === 'g2_r'
      ? `${action} requires a ready authenticated G2 right lens`
      : `${action} requires a paired ready ring R1`;
    this.setFeedback(area, false, message);
    this.host.reportFailure(
      role,
      role === 'g2_r' ? 'g2_not_ready' : 'r1_not_ready',
      message,
      role === 'g2_r' ? 'G2_ACTION_REJECTED' : 'R1_ACTION_REJECTED',
    );
  }

  async writeG2(
    record: ActiveLink,
    serviceId: number,
    payload: Uint8Array,
    options: {
      readonly syncBoth: boolean;
      readonly label: string;
      readonly summary: string;
      readonly redacted?: boolean;
    },
  ): Promise<Outcome<void>> {
    return this.g2Link.writePayload(
      record.role,
      record.epoch,
      record.generation,
      record,
      serviceId,
      payload,
      options,
    );
  }

  async sendDevCfg(
    record: ActiveLink,
    commandId: number,
    payloadField: number | null,
    body: Uint8Array | null,
    syncBoth: boolean,
    label: string,
    summary: string,
  ): Promise<Outcome<void>> {
    const payload = DevCfgProto.packageWith(commandId, this.g2Link.fireAndForgetMagic(), payloadField, body);
    return this.writeG2(record, G2Sid.UX_DEVICE_SETTINGS, payload, {
      syncBoth,
      label,
      summary: `${summary} magic=${DevCfgProto.parse(payload).magic}`,
    });
  }

  async writeR1(
    record: ActiveLink,
    bytes: Uint8Array,
    options: { readonly label: string; readonly summary: string; readonly redacted?: boolean },
  ): Promise<Outcome<void>> {
    return this.r1Link.write(
      record.role,
      record.epoch,
      record.generation,
      record,
      bytes,
      options,
    );
  }

  async writeG2Raw(record: ActiveLink, bytes: Uint8Array): Promise<Outcome<void>> {
    this.logTxRaw('RAW', 'G2_RAW_TX', `Raw frame ${bytes.length}B`, bytes);
    const outcome = await record.connection.write(G2_CONTROL_WRITE, bytes, false);
    if (!this.isCurrent(record)) {
      return failOutcome('stale_operation', 'Connection generation was replaced during write', true);
    }
    if (!outcome.ok) {
      this.host.reportFailure('g2_r', outcome.error.code, outcome.error.message, 'G2_RAW_WRITE_FAILED');
      return outcome;
    }
    return okOutcome(undefined);
  }

  async enqueueG2<T>(
    action: string,
    area: FeedbackArea,
    task: (record: ActiveLink) => Promise<Outcome<T>>,
    options: { readonly internal?: boolean; readonly silentPrecheck?: boolean } = {},
  ): Promise<Outcome<T>> {
    if (this.disposed) return failOutcome('disposed', 'Feature was disposed');
    const precheck = this.currentG2Record();
    if (precheck === null) {
      if (options.silentPrecheck !== true) this.rejectUnavailable(area, action, 'g2_r');
      return failOutcome('g2_not_ready', `${action} requires a ready authenticated G2 right lens`);
    }
    const epoch = precheck.epoch;
    let result: Outcome<T> = failOutcome('operation_busy', `${action} was not admitted`, true);
    const run = this.host.enqueueRole('g2_r', async () => {
      const record = this.host.activeLink('g2_r');
      if (
        record === undefined
        || record.epoch !== epoch
        || !this.isCurrent(record)
        || !this.g2Ready()
      ) {
        result = failOutcome('stale_operation', 'Connection generation was replaced before operation', true);
        return;
      }
      try {
        result = await task(record);
      } catch (error) {
        // A task throws only on a fault such as g2_magic_exhausted; its callers drop the outcome.
        const message = errorMessageOf(error);
        result = failOutcome(errorCodeOf(error, 'g2_operation_failed'), message, true);
        if (options.internal !== true) this.setFeedback(area, false, `${action} failed: ${message}`);
      }
    }, {
      ...(options.internal === true ? { bypassLimit: true } : {}),
      ...(options.internal === true ? {} : { onRejected: () => this.reportBusy(area, action) }),
    });
    await run;
    return result;
  }

  async enqueueR1<T>(
    action: string,
    area: FeedbackArea,
    task: (record: ActiveLink) => Promise<Outcome<T>>,
    options: { readonly silentPrecheck?: boolean } = {},
  ): Promise<Outcome<T>> {
    if (this.disposed) return failOutcome('disposed', 'Feature was disposed');
    const precheck = this.currentR1Record();
    if (precheck === null) {
      if (options.silentPrecheck !== true) this.rejectUnavailable(area, action, 'r1');
      return failOutcome('r1_not_ready', `${action} requires a paired ready ring R1`);
    }
    const epoch = precheck.epoch;
    let result: Outcome<T> = failOutcome('operation_busy', `${action} was not admitted`, true);
    const run = this.host.enqueueRole('r1', async () => {
      const record = this.host.activeLink('r1');
      if (
        record === undefined
        || record.epoch !== epoch
        || !this.isCurrent(record)
        || !this.r1Ready()
      ) {
        result = failOutcome('stale_operation', 'Ring generation was replaced before operation', true);
        return;
      }
      try {
        result = await task(record);
      } catch (error) {
        result = failOutcome(errorCodeOf(error, 'r1_operation_failed'), errorMessageOf(error), true);
      }
    }, {
      onRejected: () => {
        this.host.reportOperationBusy('r1', action);
        this.setFeedback(area, false, `${action} rejected: operation queue is full`);
      },
    });
    await run;
    return result;
  }

  delay(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      deviceClock.setTimeout(resolve, ms);
    });
  }

  schedule(callback: () => void, ms: number): DeviceTimer {
    const handle = deviceClock.setTimeout(() => {
      this.timers.delete(handle);
      if (this.disposed) return;
      callback();
    }, ms);
    this.timers.add(handle);
    return handle;
  }

  cancelTimer(handle: DeviceTimer | null): null {
    if (handle !== null) {
      deviceClock.clearTimeout(handle);
      this.timers.delete(handle);
    }
    return null;
  }

  clearAllTimers(): void {
    for (const handle of this.timers) deviceClock.clearTimeout(handle);
    this.timers.clear();
  }

  persist(): void {
    const storage = this.storage;
    if (storage === null) return;
    const serialized = serializeToolsSettings(this.state);
    this.persistChain = this.persistChain.then(async () => {
      try {
        await storage.write(serialized);
      } catch (error) {
        this.update((state) => ({
          ...state,
          storageStatus: 'error',
          storageError: `Write failed: ${errorMessageOf(error)}`,
        }));
      }
    });
  }

  flushPersistence(): Promise<void> {
    return this.persistChain;
  }

  async loadStorage(): Promise<void> {
    const storage = this.storage;
    if (storage === null) {
      this.update((state) => ({ ...state, storageStatus: 'memory', storageError: null }));
      return;
    }
    try {
      const raw = await storage.read();
      if (this.disposed) return;
      if (raw === null) {
        this.update((state) => ({ ...state, storageStatus: 'missing', storageError: null }));
        return;
      }
      const parsed = parsePersistedToolsSettings(raw);
      if (!parsed.ok) {
        this.update((state) => ({
          ...state,
          storageStatus: 'corrupt',
          storageError: parsed.error,
        }));
        return;
      }
      this.update((state) => ({
        ...applyPersistedToolsSettings(state, parsed.data),
        storageStatus: 'loaded',
        storageError: null,
      }));
    } catch (error) {
      this.update((state) => ({
        ...state,
        storageStatus: 'error',
        storageError: `Read failed: ${errorMessageOf(error)}`,
      }));
    }
  }

  cancelRole(role: ActiveRole, code: string, message: string): void {
    for (const hooks of this.hooks) hooks.cancelRole(role, code, message);
  }

  cancelAll(code: string, message: string): void {
    for (const hooks of this.hooks) hooks.cancelAll(code, message);
  }

  reset(): void {
    this.clearAllTimers();
    for (const hooks of this.hooks) hooks.onReset();
  }

  async disposeAll(): Promise<void> {
    if (this.disposed) return;
    this.cancelAll('disposed', 'Feature was disposed');
    this.clearAllTimers();
    for (const hooks of this.hooks) hooks.onDispose();
    this.disposed = true;
    if (this.notifications !== null) {
      try {
        await this.notifications.setCaptureEnabled(false);
      } catch {
        // Capability teardown is best effort.
      }
    }
  }

  notificationPrefsWith(patch: Partial<NotificationPrefs>): NotificationPrefs {
    const current = this.state.notificationPrefs;
    const duration =
      patch.durationSec === undefined
        ? current.durationSec
        : Number.isFinite(patch.durationSec)
          ? Math.min(30, Math.max(3, Math.trunc(patch.durationSec)))
          : DEFAULT_NOTIFICATION_PREFS.durationSec;
    return {
      enabled: patch.enabled ?? current.enabled,
      autoDisplay: patch.autoDisplay ?? current.autoDisplay,
      durationSec: duration,
      avoidDisturb: patch.avoidDisturb ?? current.avoidDisturb,
      forwardIncoming: patch.forwardIncoming ?? current.forwardIncoming,
    };
  }

  activeG2DeviceAddress(): string | null {
    const snapshot = this.getSnapshot();
    return snapshot.g2.right.device?.address ?? this.state.ownership.lastDeviceAddress;
  }
}
