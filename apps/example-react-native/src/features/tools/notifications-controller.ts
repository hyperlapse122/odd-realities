import {
  EfsTransmitProto,
  G2Sid,
  NotificationFileJson,
  NotificationProto,
  encodeUtf8,
  type FileResponse,
  type NotificationPacket,
  type WhitelistApp,
} from '@hyperlapse122/odd-realities-protocol';

import type { Outcome } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  ResponseWaiterSet,
  type ActiveLink,
  bytesToHex,
  failOutcome,
  okOutcome,
  type DeviceTimer,
} from '@hyperlapse122/odd-realities-react-native/session';
import type { FeatureCore } from './core';
import type { ConsoleController } from './console-controller';
import {
  DEFAULT_IGNORED_PACKAGES,
  MAX_WHITELIST_APPS,
  defaultWhitelistApps,
  dndBlocks,
  formatNotificationClock,
  normalizeNotificationText,
  notificationJsonInput,
  notificationSignature,
  shouldForwardPackage,
  whitelistJsonFromApps,
  type CapturedNotificationInput,
} from './notifications';
import {
  idleNotificationAccess,
  type NotificationAccessState,
  type NotificationPrefs,
  type RecentNotification,
} from './types';

interface QueueItem {
  readonly event: CapturedNotificationInput;
  readonly resolve: () => void;
}

interface NotificationDispatchInput {
  readonly externalKey: string | null;
  readonly appId: string;
  readonly appName: string;
  readonly title: string;
  readonly subtitle: string;
  readonly message: string;
  readonly timeMs: number;
}

type FileStepResult = 'ok' | 'failed' | 'cancelled';

/** One EFS upload's data phase; C5 errors count only for it, on the link that sent them. */
interface RawTransfer {
  readonly epoch: number;
  readonly generation: number;
  failure: string | null;
}

const MAX_NOTIFICATION_QUEUE = 64;

function notificationSummary(packet: NotificationPacket): string {
  const parts: string[] = [`Notification cmd=${packet.cmd} magic=${packet.magic}`];
  if (packet.ctrl !== null) {
    const ctrl = packet.ctrl;
    parts.push(
      `ctrl(en=${ctrl.enabled ?? '-'}, auto=${ctrl.autoDisp ?? '-'}, time=${ctrl.dispTime ?? '-'}, avoid=${ctrl.avoidDisturb ?? '-'}, err=${ctrl.errorCode ?? '-'})`,
    );
  }
  if (packet.commRespCmd !== null) {
    parts.push(`resp(cmd=${packet.commRespCmd}, err=${packet.commRespError ?? '-'})`);
  }
  if (packet.whitelistCtrlDisable !== null) {
    parts.push(`wlCtrl(disable=${packet.whitelistCtrlDisable}, err=${packet.whitelistCtrlError ?? '-'})`);
  }
  if (packet.whitelistCheck !== null) {
    const check = packet.whitelistCheck;
    parts.push(
      `wlChk(crc=${check.crc ?? '-'}, status=${check.status ?? '-'}, err=${check.errorCode ?? '-'})`,
    );
  }
  return parts.join(' ');
}

function notificationErrorCode(packet: NotificationPacket): number | null {
  const codes = [
    packet.commRespError,
    packet.ctrl?.errorCode ?? null,
    packet.whitelistCtrlError,
    packet.whitelistCheck?.errorCode ?? null,
  ];
  return codes.find((code) => code !== null && code !== 0) ?? null;
}

export class NotificationsController {
  private readonly notificationWaiters: ResponseWaiterSet<NotificationPacket, number>;
  private readonly fileWaiters: ResponseWaiterSet<FileResponse, number>;
  private readonly fileDataWaiters: ResponseWaiterSet<FileResponse, null>;
  private readonly ignoredPackages: ReadonlySet<string>;
  private readonly forwardedMsgIds = new Map<string, number>();
  private readonly forwardedLast = new Map<string, string>();
  private readonly queue: QueueItem[] = [];
  private queueRunning = false;
  private queueProcessed = 0;
  private queueDropped = 0;
  private msgIdSeq = 0;
  private whitelistUploadedJson: string | null = null;
  private rawTransfer: RawTransfer | null = null;
  private lastOverlayNotificationId: number | null = null;
  private overlayTimer: DeviceTimer | null = null;
  private notificationPushToken = 0;
  private notificationPushChain: Promise<void> = Promise.resolve();
  private unsubscribeNotifications: (() => void) | null = null;
  /** Highest native capture sequence handed to the queue. */
  private captureCursor = 0;
  /** Live events that arrive while `load` drains the native queue; null when not draining. */
  private liveDuringDrain: CapturedNotificationInput[] | null = null;

  constructor(
    private readonly core: FeatureCore,
    private readonly console: ConsoleController,
  ) {
    this.notificationWaiters = new ResponseWaiterSet(core.notificationTimeoutMs);
    this.fileWaiters = new ResponseWaiterSet(core.fileTimeoutMs);
    this.fileDataWaiters = new ResponseWaiterSet(core.fileTimeoutMs);
    this.ignoredPackages = new Set([
      ...DEFAULT_IGNORED_PACKAGES,
      ...core.ignoredPackages,
    ]);
    core.registerHooks({
      cancelRole: (role, code, message) => {
        this.notificationWaiters.cancelRole(role, code, message);
        this.fileWaiters.cancelRole(role, code, message);
        this.fileDataWaiters.cancelRole(role, code, message);
        if (role === 'g2_r') this.cancelG2BackgroundWork();
      },
      cancelAll: (code, message) => {
        this.notificationWaiters.cancelAll(code, message);
        this.fileWaiters.cancelAll(code, message);
        this.fileDataWaiters.cancelAll(code, message);
        this.cancelG2BackgroundWork();
      },
      onDispose: () => {
        this.notificationWaiters.cancelAll('disposed', 'Feature was disposed');
        this.fileWaiters.cancelAll('disposed', 'Feature was disposed');
        this.fileDataWaiters.cancelAll('disposed', 'Feature was disposed');
        this.cancelG2BackgroundWork();
        this.unsubscribeNotifications?.();
        this.unsubscribeNotifications = null;
      },
      onReset: () => {
        this.notificationWaiters.cancelAll('reset', 'Feature was reset');
        this.fileWaiters.cancelAll('reset', 'Feature was reset');
        this.fileDataWaiters.cancelAll('reset', 'Feature was reset');
        this.cancelG2BackgroundWork();
      },
    });
    if (core.notifications !== null) {
      // Buffer live captures until the first drain, so a live event cannot move the cursor past queued ones.
      this.liveDuringDrain = [];
      this.unsubscribeNotifications = core.notifications.subscribe((event) => {
        if (this.liveDuringDrain !== null) this.liveDuringDrain.push(event);
        else this.deliverCaptured([event]);
      });
    }
  }

  private cancelG2BackgroundWork(): void {
    this.overlayTimer = this.core.cancelTimer(this.overlayTimer);
    this.lastOverlayNotificationId = null;
    this.notificationPushToken += 1;
    this.whitelistUploadedJson = null;
    this.rawTransfer = null;
    this.notificationWaiters.cancelRole('g2_r', 'replaced', 'G2 notification operation replaced');
    this.fileWaiters.cancelRole('g2_r', 'replaced', 'G2 file operation replaced');
    this.fileDataWaiters.cancelRole('g2_r', 'replaced', 'G2 file operation replaced');
    this.drainQueueWithoutSending();
  }

  private drainQueueWithoutSending(): void {
    for (const item of this.queue.splice(0)) item.resolve();
    this.queueRunning = false;
    this.core.update((state) => ({
      ...state,
      notificationQueue: {
        ...state.notificationQueue,
        pending: 0,
      },
    }));
  }

  private nextMsgId(): number {
    this.msgIdSeq = (this.msgIdSeq + 1) & 0xffffffff;
    if (this.msgIdSeq === 0) this.msgIdSeq = 1;
    return this.msgIdSeq;
  }

  private syncCaptureEnabled(): void {
    const capability = this.core.notifications;
    if (capability === null) return;
    const prefs = this.core.state.notificationPrefs;
    void capability.setCaptureEnabled(prefs.enabled && prefs.forwardIncoming).catch(() => {});
  }

  async load(): Promise<void> {
    await this.refreshNotificationAccess();
    const capability = this.core.notifications;
    if (capability !== null) {
      this.liveDuringDrain ??= [];
      let drained: readonly CapturedNotificationInput[] = [];
      try {
        drained = await capability.drainEvents();
      } catch {
        // Native capture queue is best effort.
      }
      const live = this.liveDuringDrain;
      this.liveDuringDrain = null;
      this.deliverCaptured([...drained, ...live]);
    }
    if (this.core.disposed) return;
    this.syncCaptureEnabled();
  }

  /**
   * The native module both emits each capture live and keeps it for `drain`,
   * so one capture can arrive twice and out of order. Deliver in sequence
   * order and only past the cursor, then ack so the native queue drops what
   * was delivered and a later owner's drain does not deliver it again.
   */
  private deliverCaptured(events: readonly CapturedNotificationInput[]): void {
    const ordered = [...events].sort((left, right) => left.sequence - right.sequence);
    for (const event of ordered) {
      if (event.sequence <= this.captureCursor) continue;
      this.captureCursor = event.sequence;
      void this.enqueueCapturedEvent(event);
    }
    if (ordered.length > 0) void this.core.notifications?.ackEvents(this.captureCursor).catch(() => {});
  }

  async refreshNotificationAccess(): Promise<void> {
    const capability = this.core.notifications;
    if (capability === null) {
      this.core.update((state) => ({
        ...state,
        notificationAccess: {
          ...idleNotificationAccess(),
          reason: 'module_unavailable',
        },
        dndFilter: null,
      }));
      return;
    }
    try {
      const [status, filter] = await Promise.all([
        capability.getStatus(),
        capability.getInterruptionFilter(),
      ]);
      if (this.core.disposed) return;
      const normalized: NotificationAccessState = {
        supported: status.supported,
        available: status.available,
        accessGranted: status.accessGranted,
        permissionGranted: status.permissionGranted,
        reason: status.reason,
      };
      this.core.update((state) => ({
        ...state,
        notificationAccess: normalized,
        dndFilter: filter,
      }));
    } catch {
      this.core.update((state) => ({
        ...state,
        notificationAccess: {
          ...idleNotificationAccess(),
          reason: 'native_error',
        },
        dndFilter: null,
      }));
    }
  }

  isNotificationListenerEnabled(): boolean {
    return this.core.state.notificationAccess.accessGranted;
  }

  async openNotificationAccessSettings(): Promise<void> {
    const capability = this.core.notifications;
    if (capability === null) {
      this.core.rejectLocal(
        'notifications',
        'notification_capability_unavailable',
        'Notification access settings are unavailable on this platform',
        'NOTIFICATION_ACCESS_UNAVAILABLE',
      );
      return;
    }
    try {
      const result = await capability.openAccessSettings();
      await this.refreshNotificationAccess();
      if (!result.ok) {
        this.core.rejectLocal(
          'notifications',
          'notification_settings_unavailable',
          `Unable to open notification access settings (${result.reason ?? 'unknown'})`,
          'NOTIFICATION_ACCESS_FAILED',
        );
        return;
      }
      this.core.setFeedback('notifications', true, 'Opened notification access settings');
    } catch {
      this.core.rejectLocal(
        'notifications',
        'notification_settings_unavailable',
        'Unable to open notification access settings',
        'NOTIFICATION_ACCESS_FAILED',
      );
    }
  }

  async requestNotificationPermission(): Promise<void> {
    const capability = this.core.notifications;
    if (capability === null) {
      this.core.rejectLocal(
        'notifications',
        'notification_capability_unavailable',
        'Notification permission request is unavailable on this platform',
        'NOTIFICATION_PERMISSION_UNAVAILABLE',
      );
      return;
    }
    try {
      const status = await capability.requestPermission();
      await this.refreshNotificationAccess();
      if (!status.supported) {
        this.core.rejectLocal(
          'notifications',
          'notification_capability_unavailable',
          `Notification permission request is unavailable (${status.reason ?? 'unsupported'})`,
          'NOTIFICATION_PERMISSION_UNAVAILABLE',
        );
        return;
      }
      this.core.setFeedback(
        'notifications',
        status.permissionGranted,
        status.permissionGranted
          ? 'Notification posting permission granted'
          : 'Notification posting permission not granted yet',
      );
    } catch {
      this.core.rejectLocal(
        'notifications',
        'notification_permission_failed',
        'Notification permission request failed',
        'NOTIFICATION_PERMISSION_FAILED',
      );
    }
  }

  async updateNotificationPrefs(patch: Partial<NotificationPrefs>): Promise<void> {
    const next = this.core.notificationPrefsWith(patch);
    this.core.update((state) => ({ ...state, notificationPrefs: next }));
    this.core.persist();
    this.syncCaptureEnabled();
    this.core.logSys(
      'NOTI',
      'NOTIFICATION_PREFS_SAVED',
      `Notification settings saved: enabled=${next.enabled}, autoDisplay=${next.autoDisplay}, ${next.durationSec}s, avoidDisturb=${next.avoidDisturb}, forwardAndroid=${next.forwardIncoming}`,
    );
    this.core.setFeedback('notifications', true, 'Notification settings saved');
    if (this.core.g2Ready()) void this.pushNotificationSettings(false);
  }

  async sendSampleNotification(
    appName: string,
    title: string,
    subtitle: string,
    message: string,
  ): Promise<void> {
    if (title.trim().length === 0 && message.trim().length === 0) {
      this.core.logSys('NOTI', 'NOTIFICATION_EMPTY', 'Sample notification: enter a title and message');
      this.core.setFeedback('notifications', false, 'Sample notification: enter a title and message');
      return;
    }
    let timeMs: number;
    try {
      timeMs = this.core.nowMs();
    } catch (error) {
      this.core.rejectLocal(
        'notifications',
        'invalid_clock',
        error instanceof Error ? error.message : 'Session clock returned an invalid date',
        'NOTIFICATION_CLOCK_INVALID',
      );
      return;
    }
    const msgId = await this.dispatchNotification({
      externalKey: null,
      appId: 'com.oddrealities.example.sample',
      appName: appName.trim().length > 0 ? appName : 'Message',
      title,
      subtitle,
      message,
      timeMs,
    });
    if (msgId !== null) this.core.setFeedback('notifications', true, 'Notification sent');
  }

  forwardAndroidNotification(
    key: string,
    appId: string,
    appName: string,
    title: string,
    subtitle: string,
    message: string,
    timeMs: number,
  ): Promise<void> {
    return this.enqueueCapturedEvent({
      type: 'posted',
      sequence: 0,
      key,
      packageName: appId,
      appName,
      title,
      subtitle,
      message,
      timeMs,
    });
  }

  dismissForwardedNotification(key: string): Promise<void> {
    let timeMs = 0;
    try {
      timeMs = this.core.nowMs();
    } catch {
      return Promise.resolve();
    }
    return this.enqueueCapturedEvent({
      type: 'removed',
      sequence: 0,
      key,
      packageName: '',
      appName: '',
      title: '',
      subtitle: '',
      message: '',
      timeMs,
    });
  }

  enqueueCapturedEvent(event: CapturedNotificationInput): Promise<void> {
    if (this.core.disposed) return Promise.resolve();
    let resolvePromise: () => void = () => {};
    const completion = new Promise<void>((resolve) => {
      resolvePromise = resolve;
    });
    if (this.queue.length >= MAX_NOTIFICATION_QUEUE) {
      const dropped = this.queue.shift();
      if (dropped !== undefined) {
        dropped.resolve();
        this.queueDropped += 1;
      }
    }
    this.queue.push({ event: { ...event }, resolve: resolvePromise });
    this.publishQueueState(0);
    void this.runQueue();
    return completion;
  }

  private publishQueueState(pendingDelta: number, lastCapture?: string): void {
    this.core.update((state) => ({
      ...state,
      notificationQueue: {
        pending: Math.max(0, this.queue.length + pendingDelta),
        processed: this.queueProcessed,
        dropped: this.queueDropped,
        lastCapture: lastCapture ?? state.notificationQueue.lastCapture,
      },
    }));
  }

  private async runQueue(): Promise<void> {
    if (this.queueRunning) return;
    this.queueRunning = true;
    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift();
        if (item === undefined) break;
        this.publishQueueState(0);
        try {
          if (this.core.disposed) continue;
          if (item.event.type === 'removed') {
            await this.processRemovedKey(item.event.key);
          } else {
            await this.processCapturedPosted(item.event);
          }
          this.queueProcessed += 1;
          this.publishQueueState(0, `${item.event.type}:${item.event.key}`);
        } catch {
          this.core.setFeedback('notifications', false, 'Captured notification failed to process');
        } finally {
          item.resolve();
        }
      }
    } finally {
      this.queueRunning = false;
      this.publishQueueState(0);
    }
  }

  private async processCapturedPosted(event: CapturedNotificationInput): Promise<void> {
    const prefs = this.core.state.notificationPrefs;
    if (!prefs.enabled || !prefs.forwardIncoming) return;
    if (!shouldForwardPackage(event.packageName, this.core.ownPackageId, this.ignoredPackages)) return;
    if (event.title.trim().length === 0 && event.message.trim().length === 0) return;
    await this.dispatchNotification({
      externalKey: event.key,
      appId: event.packageName,
      appName: event.appName,
      title: event.title,
      subtitle: event.subtitle,
      message: event.message,
      timeMs: event.timeMs,
    });
  }

  private async processRemovedKey(key: string): Promise<void> {
    const id = this.forwardedMsgIds.get(key);
    if (id === undefined) return;
    this.forwardedMsgIds.delete(key);
    this.forwardedLast.delete(key);
    await this.dismissById(id);
  }

  private async dismissById(id: number): Promise<void> {
    for (const [key, value] of [...this.forwardedMsgIds.entries()]) {
      if (value === id) this.forwardedMsgIds.delete(key);
    }
    for (const key of [...this.forwardedLast.keys()]) {
      if (!this.forwardedMsgIds.has(key)) this.forwardedLast.delete(key);
    }
    this.core.update((state) => ({
      ...state,
      recentNotifications: state.recentNotifications.filter((entry) => entry.id !== id),
    }));
    if (this.lastOverlayNotificationId === id) this.closeOverlay();
    this.core.logSys('NOTI', 'NOTIFICATION_CLOSED', `Notification closed: msgId=${id}`);
  }

  async dismissNotification(id: number): Promise<void> {
    await this.dismissById(id);
  }

  clearRecentNotifications(): Promise<void> {
    this.forwardedMsgIds.clear();
    this.forwardedLast.clear();
    if (this.lastOverlayNotificationId !== null) this.closeOverlay();
    this.core.update((state) => ({ ...state, recentNotifications: [] }));
    this.core.setFeedback('notifications', true, 'Recent notifications cleared');
    return Promise.resolve();
  }

  private closeOverlay(): void {
    this.overlayTimer = this.core.cancelTimer(this.overlayTimer);
    this.lastOverlayNotificationId = null;
    if (this.console.evenHubPageOpen() && !this.core.isEvenAiActive()) {
      void this.console.g2EvenHubClose();
    }
  }

  private async showOverlay(
    msgId: number,
    appName: string,
    title: string,
    message: string,
    durationSec: number,
  ): Promise<boolean | null> {
    this.overlayTimer = this.core.cancelTimer(this.overlayTimer);
    this.lastOverlayNotificationId = msgId;
    const body = `${title.length > 0 ? `${title}\n` : ''}${message}`;
    const sent = await this.console.showTextPage(`Notifications · ${appName.slice(0, 18)}`, body.slice(0, 420));
    if (this.lastOverlayNotificationId !== msgId) {
      if (sent && this.lastOverlayNotificationId === null) this.closeOverlay();
      return null;
    }
    if (!sent) {
      this.closeOverlay();
      return false;
    }
    this.overlayTimer = this.core.schedule(() => {
      this.overlayTimer = null;
      if (this.lastOverlayNotificationId !== msgId) return;
      this.lastOverlayNotificationId = null;
      if (this.console.evenHubPageOpen() && !this.core.isEvenAiActive()) {
        void this.console.g2EvenHubClose();
      }
    }, durationSec * 1000);
    return true;
  }

  private async dispatchNotification(input: NotificationDispatchInput): Promise<number | null> {
    const prefs = this.core.state.notificationPrefs;
    if (!prefs.enabled) {
      this.core.setFeedback('notifications', false, 'Notifications are off');
      this.core.logSys('NOTI', 'NOTIFICATION_SENDING_OFF', 'Notification sending is off; ignoring');
      return null;
    }
    if (prefs.avoidDisturb) {
      let filter = this.core.state.dndFilter;
      const capability = this.core.notifications;
      if (capability !== null) {
        try {
          filter = await capability.getInterruptionFilter();
        } catch {
          filter = null;
        }
        this.core.update((state) => ({ ...state, dndFilter: filter }));
      }
      if (dndBlocks(prefs.avoidDisturb, filter)) {
        this.core.setFeedback('notifications', false, 'Do not disturb blocked this notification');
        this.core.logSys(
          'NOTI',
          'NOTIFICATION_DND_SKIP',
          `Skipping notification due to do-not-disturb/silent filter (filter=${filter ?? 'unavailable'})`,
        );
        return null;
      }
    }
    const key = input.externalKey ?? `sample-${this.nextMsgId()}`;
    const signature = notificationSignature(input.title, input.message);
    const existingId = this.forwardedMsgIds.get(key);
    if (input.externalKey !== null && existingId !== undefined && this.forwardedLast.get(key) === signature) {
      return existingId;
    }
    if (existingId !== undefined) {
      this.forwardedMsgIds.delete(key);
      this.forwardedLast.delete(key);
      this.core.update((state) => ({
        ...state,
        recentNotifications: state.recentNotifications.filter((entry) => entry.id !== existingId),
      }));
      if (this.lastOverlayNotificationId === existingId) this.closeOverlay();
    }
    const msgId = this.nextMsgId();
    this.forwardedMsgIds.set(key, msgId);
    const cleanTitle = normalizeNotificationText(input.title, 100);
    const cleanMessage = normalizeNotificationText(input.message, 600);
    const cleanApp = normalizeNotificationText(input.appName, 40) || input.appId.slice(0, 40);
    const at = formatNotificationClock(input.timeMs);
    const recent: RecentNotification = {
      id: msgId,
      appName: cleanApp,
      title: cleanTitle,
      message: cleanMessage,
      at,
      timeMs: input.timeMs,
    };
    this.core.update((state) => ({
      ...state,
      recentNotifications: [recent, ...state.recentNotifications.filter((entry) => entry.id !== msgId)].slice(0, 12),
    }));
    this.core.logSys('NOTI', 'NOTIFICATION_RECORDED', `Notification recorded (msgId=${msgId})`);
    const skipped = !prefs.autoDisplay ? 'Auto-display is off'
      : !this.core.g2Ready() ? 'G2 is not ready'
      : this.core.isEvenAiActive() ? 'Even AI is active' : null;
    if (skipped !== null) {
      if (!prefs.autoDisplay) this.forwardedLast.set(key, signature);
      this.core.setFeedback('notifications', false, `Saved locally. ${skipped}`);
      return null;
    }
    // Renode does not surface Android notification files as lens banners.
    let sent = false;
    if (this.core.getSnapshot().capabilities?.backend !== 'renode') {
      const cleanSubtitle = normalizeNotificationText(input.subtitle, 100);
      const payload = notificationJsonInput({
        msgId,
        appId: input.appId,
        appName: cleanApp,
        title: cleanTitle,
        subtitle: cleanSubtitle,
        message: cleanMessage,
        timeMs: input.timeMs,
      });
      const json = NotificationFileJson.notificationJson(payload);
      const outcome = await this.core.enqueueG2(
        'Notification file send',
        'notifications',
        async (record) => {
          const ok = await this.sendNotificationFileLocked(
            record,
            input.appId,
            cleanApp,
            json,
            () => this.core.disposed || !this.core.isCurrent(record),
          );
          return okOutcome(ok);
        },
        { internal: true, silentPrecheck: true },
      );
      sent = outcome.ok && outcome.value === true;
      if (sent) {
        this.core.logSys(
          'NOTI',
          'NOTIFICATION_FILE_SENT',
          `Official file notification sent: [${cleanApp}] ${cleanTitle} (msgId=${msgId})`,
        );
      } else if (this.core.g2Ready() && !this.core.isEvenAiActive()) {
        this.core.logSys(
          'NOTI',
          'NOTIFICATION_FILE_FALLBACK',
          'Official notification file send failed → falling back to EvenHub overlay',
        );
      }
    }
    if (!sent && this.core.g2Ready() && !this.core.isEvenAiActive()) {
      const shown = await this.showOverlay(msgId, cleanApp, cleanTitle, cleanMessage, prefs.durationSec);
      if (shown === null) return null;
      sent = shown;
    }
    if (!sent) {
      this.core.setFeedback('notifications', false, 'Notification was not sent to G2');
      return null;
    }
    if (this.forwardedMsgIds.get(key) === msgId) this.forwardedLast.set(key, signature);
    this.core.logSys('NOTI', 'NOTIFICATION_SENT', `Notification sent (msgId=${msgId})`);
    return msgId;
  }

  g2WhitelistApps(): readonly WhitelistApp[] {
    return this.core.state.whitelistApps;
  }

  async g2AddWhitelistApp(appId: string, appName: string): Promise<void> {
    const id = appId.trim();
    if (id.length === 0) {
      this.core.setFeedback('notifications', false, 'Enter an app ID');
      return;
    }
    const apps = this.core.state.whitelistApps;
    if (apps.some((app) => app.id === id)) return;
    if (apps.length >= MAX_WHITELIST_APPS) {
      this.core.setFeedback('notifications', false, 'Whitelist limit of 60 reached');
      this.core.logSys('WHITELIST', 'WHITELIST_LIMIT', `Whitelist limit of 60 reached: ${id}`);
      return;
    }
    const updated = [...apps, { id, name: appName.trim().length > 0 ? appName.trim() : id }];
    this.core.update((state) => ({ ...state, whitelistApps: updated }));
    this.core.persist();
    this.core.logSys('WHITELIST', 'WHITELIST_APP_ADDED', `Whitelist app added: ${id}`);
    this.core.setFeedback('notifications', true, `Whitelist app added: ${id}`);
    if (this.core.g2Ready()) void this.pushNotificationSettings(true);
  }

  async g2RemoveWhitelistApp(appId: string): Promise<void> {
    const updated = this.core.state.whitelistApps.filter((app) => app.id !== appId);
    this.core.update((state) => ({ ...state, whitelistApps: updated }));
    this.core.persist();
    this.core.logSys('WHITELIST', 'WHITELIST_APP_REMOVED', `Whitelist app removed: ${appId}`);
    this.core.setFeedback('notifications', true, `Whitelist app removed: ${appId}`);
    if (this.core.g2Ready()) void this.pushNotificationSettings(true);
  }

  async g2ResetWhitelistApps(): Promise<void> {
    this.core.update((state) => ({ ...state, whitelistApps: defaultWhitelistApps() }));
    this.core.persist();
    this.core.logSys('WHITELIST', 'WHITELIST_RESET', 'Whitelist app list reset to defaults');
    this.core.setFeedback('notifications', true, 'Whitelist reset to defaults');
    if (this.core.g2Ready()) void this.pushNotificationSettings(true);
  }

  async g2SetWhitelistDisabled(disable: boolean): Promise<void> {
    this.core.update((state) => ({
      ...state,
      fileService: { ...state.fileService, whitelistDisabled: disable },
    }));
    this.core.persist();
    this.core.logSys('WHITELIST', 'WHITELIST_DISABLED', `Whitelist control: disable=${disable}`);
    if (!this.core.g2Ready()) return;
    await this.core.enqueueG2('Whitelist control', 'notifications', async (record) => {
      const outcome = await this.sendNotificationCommand(
        record,
        (magic) => NotificationProto.whitelistCtrl(magic, disable),
        'G2_WHITELIST_CTRL_TX',
        `WhitelistCtrl disable=${disable}`,
      );
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.logSys('WHITELIST', 'WHITELIST_CTRL_FAILED', `Whitelist control failed: ${outcome.error.code}: ${outcome.error.message}`);
        this.core.setFeedback('notifications', false, outcome.error.message);
        return okOutcome(undefined);
      }
      this.core.logSys(
        'WHITELIST',
        'WHITELIST_CTRL_SENT',
        `Whitelist control sent (cmd3): disable=${disable} resp=${outcome.value.whitelistCtrlError ?? 'none'}`,
      );
      this.core.setFeedback('notifications', true, 'Whitelist control sent');
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  g2PushNotificationSettings(forceWhitelist = true): Promise<void> {
    return this.pushNotificationSettings(forceWhitelist);
  }

  pushNotificationSettings(forceWhitelist = true): Promise<void> {
    if (this.core.disposed) return Promise.resolve();
    if (!this.core.g2Ready()) {
      this.core.rejectUnavailable('notifications', 'Notification settings push', 'g2_r');
      return Promise.resolve();
    }
    const token = ++this.notificationPushToken;
    this.notificationWaiters.cancelRole('g2_r', 'replaced', 'Notification settings push replaced');
    const run = this.notificationPushChain.then(async () => {
      if (this.core.disposed || token !== this.notificationPushToken) return;
      await this.core.enqueueG2(
        'Notification settings push',
        'notifications',
        async (record) => {
          await this.runPushNotificationSettings(record, forceWhitelist, token);
          return okOutcome(undefined);
        },
        { internal: true, silentPrecheck: true },
      );
    });
    this.notificationPushChain = run.catch(() => {});
    return run;
  }

  private validPush(record: ActiveLink, token: number): boolean {
    return (
      !this.core.disposed
      && token === this.notificationPushToken
      && this.core.isCurrent(record)
    );
  }

  private async runPushNotificationSettings(
    record: ActiveLink,
    forceWhitelist: boolean,
    token: number,
  ): Promise<void> {
    if (!this.validPush(record, token)) return;
    const prefs = this.core.state.notificationPrefs;
    const ctrlOutcome = await this.sendNotificationCommand(
      record,
      (magic) => NotificationProto.control(
        magic,
        prefs.enabled,
        prefs.autoDisplay,
        prefs.avoidDisturb,
        prefs.durationSec,
      ),
      'G2_NOTIFICATION_CTRL_TX',
      `NotificationControl en=${prefs.enabled} auto=${prefs.autoDisplay} time=${prefs.durationSec} avoid=${prefs.avoidDisturb}`,
    );
    if (!this.validPush(record, token)) return;
    if (ctrlOutcome.ok) {
      this.core.logSys(
        'NOTI',
        'NOTIFICATION_CTRL_SENT',
        `NotificationControl sent (cmd1): en=${prefs.enabled} auto=${prefs.autoDisplay} time=${prefs.durationSec} avoid=${prefs.avoidDisturb} resp=${ctrlOutcome.value.commRespError ?? 'none'}`,
      );
    } else {
      this.core.logSys(
        'NOTI',
        'NOTIFICATION_CTRL_FAILED',
        `NotificationControl failed: ${ctrlOutcome.error.code}: ${ctrlOutcome.error.message}`,
      );
      this.core.setFeedback('notifications', false, ctrlOutcome.error.message);
    }
    if (!this.validPush(record, token)) return;
    const disabled = this.core.state.fileService.whitelistDisabled;
    const wlCtrlOutcome = await this.sendNotificationCommand(
      record,
      (magic) => NotificationProto.whitelistCtrl(magic, disabled),
      'G2_WHITELIST_CTRL_TX',
      `WhitelistCtrl disable=${disabled}`,
    );
    if (!this.validPush(record, token)) return;
    if (wlCtrlOutcome.ok) {
      this.core.logSys(
        'WHITELIST',
        'WHITELIST_CTRL_SENT',
        `Whitelist control sent (cmd3): disable=${disabled} resp=${wlCtrlOutcome.value.whitelistCtrlError ?? 'none'}`,
      );
    } else {
      this.core.logSys(
        'WHITELIST',
        'WHITELIST_CTRL_FAILED',
        `Whitelist control failed: ${wlCtrlOutcome.error.code}: ${wlCtrlOutcome.error.message}`,
      );
    }
    if (!this.validPush(record, token)) return;
    const json = whitelistJsonFromApps(this.core.state.whitelistApps);
    if (forceWhitelist || this.whitelistUploadedJson !== json) {
      const bytes = encodeUtf8(json);
      const ok = await this.uploadFileLocked(
        record,
        EfsTransmitProto.FileType.NOTIFICATION_JSON_WHITELIST,
        bytes,
        null,
        'WHITELIST',
        () => !this.validPush(record, token),
      );
      if (!this.validPush(record, token)) return;
      if (!ok) {
        this.core.logSys('WHITELIST', 'WHITELIST_TRANSFER_FAILED', 'Whitelist file transfer failed');
        this.core.setFeedback('notifications', false, 'Whitelist file transfer failed');
        return;
      }
      this.whitelistUploadedJson = json;
      const crc = EfsTransmitProto.crc(bytes) >>> 0;
      this.core.update((state) => ({
        ...state,
        fileService: { ...state.fileService, whitelistCrc: crc },
      }));
      const checkOutcome = await this.sendNotificationCommand(
        record,
        (magic) => NotificationProto.whitelistCheck(magic, crc | 0),
        'G2_WHITELIST_CHK_TX',
        `Whitelist CRC check crc=0x${crc.toString(16)}`,
      );
      if (!this.validPush(record, token)) return;
      const status = checkOutcome.ok ? checkOutcome.value.whitelistCheck?.status ?? null : null;
      this.core.logSys(
        'WHITELIST',
        'WHITELIST_CHECK_SENT',
        `Whitelist CRC check sent: crc=0x${crc.toString(16)} status=${status ?? 'no response'}`,
      );
      if (status !== null) {
        this.core.update((state) => ({
          ...state,
          fileService: { ...state.fileService, whitelistStatus: status },
        }));
      }
      if (status === NotificationProto.WhitelistCheck.FILE_INEXIST
        || status === NotificationProto.WhitelistCheck.FAIL) {
        this.core.logSys(
          'WHITELIST',
          'WHITELIST_MISMATCH',
          `Glasses whitelist mismatch (status=${status}) → resending 1 time`,
        );
        const resent = await this.uploadFileLocked(
          record,
          EfsTransmitProto.FileType.NOTIFICATION_JSON_WHITELIST,
          bytes,
          null,
          'WHITELIST_RETRY',
          () => !this.validPush(record, token),
        );
        if (this.validPush(record, token)) {
          this.core.logSys(
            'WHITELIST',
            'WHITELIST_RESEND',
            resent ? 'Whitelist resend complete' : 'Whitelist resend failed',
          );
          if (!resent) this.core.setFeedback('notifications', false, 'Whitelist resend failed');
        }
      }
    }
    if (this.validPush(record, token)) {
      this.core.setFeedback('notifications', true, 'Notification settings sent');
    }
  }

  /** The reply to a command echoes its magic, either as the same cmd or as a COMM_RSP naming it. */
  private waitForNotification(record: ActiveLink, cmd: number, magic: number, label: string) {
    return this.notificationWaiters.wait({
      role: record.role,
      epoch: record.epoch,
      generation: record.generation,
      tag: cmd,
      timeoutMessage: `Timed out waiting for ${label}`,
      cancelMessage: `${label} waiter cancelled`,
      matches: (packet) => packet.magic === magic && (
        packet.cmd === cmd
        || (packet.cmd === NotificationProto.Cmd.COMM_RSP && packet.commRespCmd === cmd)
      ),
    });
  }

  private async sendNotificationCommand(
    record: ActiveLink,
    payloadForMagic: (magic: number) => Uint8Array,
    label: string,
    summary: string,
  ): Promise<Outcome<NotificationPacket>> {
    if (!this.core.isCurrent(record)) {
      return failOutcome('stale_operation', 'Connection generation was replaced', true);
    }
    return this.core.g2Link.withMagic(async (magic) => {
      const payload = payloadForMagic(magic);
      const waiter = this.waitForNotification(record, NotificationProto.parsePacket(payload).cmd, magic, label);
      try {
        const write = await this.core.writeG2(record, G2Sid.UI_NOTIFICATION, payload, {
          syncBoth: true,
          label,
          summary: `${summary} magic=${magic}`,
        });
        if (!write.ok) return write;
        const outcome = await waiter.promise;
        if (!outcome.ok) return outcome;
        const errorCode = notificationErrorCode(outcome.value);
        if (errorCode !== null) {
          return failOutcome('g2_notification_rejected', `G2 rejected ${label} (error ${errorCode})`, false);
        }
        return outcome;
      } finally {
        waiter.cancel();
      }
    });
  }

  private waitForFile(record: ActiveLink, cid: number) {
    return this.fileWaiters.wait({
      role: record.role,
      epoch: record.epoch,
      generation: record.generation,
      tag: cid,
      timeoutMessage: `Timed out waiting for EFS response cid ${cid}`,
      cancelMessage: 'EFS waiter cancelled',
      matches: (response) => response.cid === cid,
    });
  }

  private async sendFileCmdAwait(
    record: ActiveLink,
    payload: Uint8Array,
    cid: number,
    tag: string,
    isCancelled: () => boolean,
  ): Promise<FileStepResult> {
    for (let attempt = 1; attempt <= this.core.fileRetries; attempt += 1) {
      if (isCancelled() || !this.core.isCurrent(record) || this.core.disposed) return 'cancelled';
      const waiter = this.waitForFile(record, cid);
      try {
        const write = await this.core.writeG2(record, G2Sid.UX_EVEN_FILE_CMD, payload, {
          // The firmware's file router drops frames that carry the sync flag.
          syncBoth: false,
          label: tag,
          summary: `${tag} cid=${cid} attempt ${attempt}/${this.core.fileRetries}`,
        });
        if (!write.ok) {
          if (write.error.code === 'stale_operation' || write.error.code === 'disposed') {
            return 'cancelled';
          }
          this.core.logSys(
            'FILE',
            'EFS_SEND_FAILED',
            `${tag} send failed (attempt ${attempt}/${this.core.fileRetries}): ${write.error.code}`,
          );
          await this.core.delay(this.core.retryDelayMs);
          continue;
        }
        const outcome = await waiter.promise;
        if (outcome.ok) {
          const response = outcome.value;
          if (response.ok) return 'ok';
          this.core.logSys(
            'FILE',
            'EFS_STEP_REJECTED',
            `${tag} failed: ${EfsTransmitProto.Rsp.label(response.rsp)} (attempt ${attempt}/${this.core.fileRetries})`,
          );
          await this.core.delay(this.core.retryDelayMs);
          continue;
        }
        if (outcome.error.code === 'cancelled' || outcome.error.code === 'disposed') return 'cancelled';
        this.core.logSys(
          'FILE',
          'EFS_STEP_FAILED',
          `${tag} failed: ${outcome.error.code === 'timeout' ? 'Response timeout' : outcome.error.message} (attempt ${attempt}/${this.core.fileRetries})`,
        );
        await this.core.delay(this.core.retryDelayMs);
      } finally {
        waiter.cancel();
      }
    }
    return 'failed';
  }

  async uploadFile(
    fileType: number,
    data: Uint8Array,
    path: string | null = null,
  ): Promise<boolean> {
    const outcome = await this.core.enqueueG2('File upload', 'console', async (record) => {
      const ok = await this.uploadFileLocked(record, fileType, data, path, 'FILE_RAW', () => false);
      return okOutcome(ok);
    });
    return outcome.ok && outcome.value === true;
  }

  private async uploadFileLocked(
    record: ActiveLink,
    fileType: number,
    data: Uint8Array,
    path: string | null,
    tag: string,
    isCancelled: () => boolean,
  ): Promise<boolean> {
    if (isCancelled() || !this.core.isCurrent(record)) return false;
    const transfer: RawTransfer = { epoch: record.epoch, generation: record.generation, failure: null };
    try {
      return await this.runUpload(record, transfer, fileType, data, path, tag, isCancelled);
    } finally {
      if (this.rawTransfer === transfer) this.rawTransfer = null;
    }
  }

  private dataFailed(transfer: RawTransfer, resolvedPath: string): boolean {
    if (transfer.failure === null) return false;
    this.core.logSys('FILE', 'EFS_DATA_FAILED', `File transfer aborted after C5 failure: ${resolvedPath}`);
    this.core.update((state) => ({
      ...state,
      fileService: {
        ...state.fileService,
        status: 'Data transfer failed',
        lastError: `File data response ${transfer.failure}`,
      },
    }));
    return true;
  }

  private async runUpload(
    record: ActiveLink,
    transfer: RawTransfer,
    fileType: number,
    data: Uint8Array,
    path: string | null,
    tag: string,
    isCancelled: () => boolean,
  ): Promise<boolean> {
    const resolvedPath = EfsTransmitProto.pathFor(fileType, path);
    const startPayload = EfsTransmitProto.buildStartPayload(fileType, data, resolvedPath);
    this.core.logSys(
      'FILE',
      'EFS_START',
      `File transfer start: type=${fileType} path=${resolvedPath} size=${data.length}B`,
    );
    this.core.update((state) => ({
      ...state,
      fileService: {
        ...state.fileService,
        status: `Started (${data.length}B)`,
        lastFileType: fileType,
        lastFileName: resolvedPath,
        lastSize: data.length,
        uploadProgress: 0,
        lastError: null,
        lastRsp: null,
      },
    }));
    const startResult = await this.sendFileCmdAwait(
      record,
      startPayload,
      EfsTransmitProto.SendCid.SEND_START,
      `${tag}_START`,
      isCancelled,
    );
    if (startResult !== 'ok') {
      if (startResult === 'cancelled' || isCancelled()) return false;
      this.core.logSys('FILE', 'EFS_START_FAILED', `File transfer aborted after START failure: ${resolvedPath}`);
      this.core.update((state) => ({
        ...state,
        fileService: { ...state.fileService, status: 'START failed', lastError: 'File START failed' },
      }));
      return false;
    }
    await this.core.delay(this.core.fileStepDelayMs);
    if (isCancelled() || !this.core.isCurrent(record)) return false;
    // The firmware never answers the DATA header; it answers each data chunk on C5.
    const header = await this.core.writeG2(record, G2Sid.UX_EVEN_FILE_CMD, EfsTransmitProto.buildSendDataHeader(), {
      syncBoth: false,
      label: `${tag}_DATA_HDR`,
      summary: `${tag}_DATA_HDR cid=${EfsTransmitProto.SendCid.SEND_DATA}`,
    });
    if (!header.ok) {
      if (header.error.code === 'stale_operation' || header.error.code === 'disposed' || isCancelled()) return false;
      this.core.logSys('FILE', 'EFS_HEADER_FAILED', 'File transfer aborted after SEND_DATA header failure');
      this.core.update((state) => ({
        ...state,
        fileService: { ...state.fileService, status: 'DATA header failed', lastError: 'File DATA header failed' },
      }));
      return false;
    }
    const chunks = EfsTransmitProto.chunks(data, EfsTransmitProto.SEND_CHUNK_SIZE);
    // C5 responses answer data chunks, so they count from the first chunk through RESULT_CHECK.
    this.rawTransfer = transfer;
    for (const [index, chunk] of chunks.entries()) {
      if (isCancelled() || !this.core.isCurrent(record)) return false;
      const waiter = this.fileDataWaiters.wait({
        role: record.role,
        epoch: record.epoch,
        generation: record.generation,
        tag: null,
        timeoutMessage: 'Timed out waiting for the C5 data response',
        cancelMessage: 'EFS data waiter cancelled',
        matches: () => true,
      });
      try {
        const write = await this.core.writeG2(record, G2Sid.UX_EVEN_FILE_RAW, chunk, {
          syncBoth: false,
          label: `${tag}_CHUNK`,
          summary: `C5 data chunk ${index + 1}/${chunks.length}`,
        });
        const answer = write.ok ? await waiter.promise : write;
        if (this.dataFailed(transfer, resolvedPath)) return false;
        if (!answer.ok) {
          if (['stale_operation', 'disposed', 'cancelled'].includes(answer.error.code)) return false;
          if (isCancelled() || !this.core.isCurrent(record)) return false;
          this.core.logSys(
            'FILE',
            'EFS_CHUNK_FAILED',
            `C5 data chunk ${index + 1}/${chunks.length} failed: ${answer.error.message}`,
          );
          this.core.update((state) => ({
            ...state,
            fileService: { ...state.fileService, status: 'Data transfer failed', lastError: 'C5 data transfer failed' },
          }));
          return false;
        }
      } finally {
        waiter.cancel();
      }
      const progress = Math.floor(((index + 1) * 90) / chunks.length);
      this.core.update((state) => ({
        ...state,
        fileService: {
          ...state.fileService,
          status: `Data transfer ${index + 1}/${chunks.length}`,
          uploadProgress: progress,
        },
      }));
      await this.core.delay(this.core.fileStepDelayMs);
    }
    if (this.dataFailed(transfer, resolvedPath)) return false;
    if (isCancelled() || !this.core.isCurrent(record)) return false;
    const checkResult = await this.sendFileCmdAwait(
      record,
      EfsTransmitProto.buildResultCheck(),
      EfsTransmitProto.SendCid.SEND_RESULT_CHECK,
      `${tag}_CHECK`,
      isCancelled,
    );
    if (checkResult !== 'ok') {
      if (checkResult === 'cancelled' || isCancelled()) return false;
      this.core.logSys('FILE', 'EFS_CHECK_FAILED', `RESULT_CHECK failed: ${resolvedPath}`);
      this.core.update((state) => ({
        ...state,
        fileService: { ...state.fileService, status: 'RESULT_CHECK failed', lastError: 'File result check failed' },
      }));
      return false;
    }
    // A C5 error can still arrive while RESULT_CHECK is in flight.
    if (this.dataFailed(transfer, resolvedPath)) return false;
    this.core.update((state) => ({
      ...state,
      fileService: {
        ...state.fileService,
        status: `Transfer complete (${resolvedPath})`,
        uploadProgress: 100,
        lastRsp: EfsTransmitProto.Rsp.SUCCESS,
        lastError: null,
      },
    }));
    this.core.logSys(
      'FILE',
      'EFS_COMPLETE',
      `File transfer complete: ${resolvedPath} (${data.length}B, ${chunks.length} chunks)`,
    );
    return true;
  }

  private async sendNotificationFileLocked(
    record: ActiveLink,
    appId: string,
    appName: string,
    notificationJson: string,
    isCancelled: () => boolean,
  ): Promise<boolean> {
    const apps = this.core.state.whitelistApps;
    if (!apps.some((app) => app.id === appId)) {
      if (apps.length < MAX_WHITELIST_APPS) {
        const updated = [...apps, { id: appId, name: appName.trim().length > 0 ? appName : appId }];
        this.core.update((state) => ({ ...state, whitelistApps: updated }));
        this.core.persist();
        const whitelistJson = whitelistJsonFromApps(updated);
        this.core.logSys(
          'WHITELIST',
          'WHITELIST_APP_AUTO_ADD',
          `Adding new app to whitelist: ${appId} → sending whitelist first`,
        );
        const ok = await this.uploadFileLocked(
          record,
          EfsTransmitProto.FileType.NOTIFICATION_JSON_WHITELIST,
          encodeUtf8(whitelistJson),
          null,
          'WHITELIST',
          isCancelled,
        );
        if (!ok) return false;
        this.whitelistUploadedJson = whitelistJson;
      } else {
        this.core.logSys(
          'WHITELIST',
          'WHITELIST_LIMIT',
          `Whitelist limit of 60 reached: notification for ${appId} marked failed`,
        );
        return false;
      }
    }
    return this.uploadFileLocked(
      record,
      EfsTransmitProto.FileType.ANDROID_MSG_JSON_NOTIFICATION,
      encodeUtf8(notificationJson),
      null,
      'NOTI_FILE',
      isCancelled,
    );
  }

  handleG2NotificationMessage(
    epoch: number,
    generation: number,
    payload: Uint8Array,
    current: boolean,
  ): void {
    if (!current) return;
    const packet = NotificationProto.parsePacket(payload);
    this.core.logRx('NOTI', 'G2_NOTIFICATION_RX', notificationSummary(packet), bytesToHex(payload));
    if (packet.whitelistCheck !== null) {
      const crc = packet.whitelistCheck.crc;
      const status = packet.whitelistCheck.status;
      this.core.update((state) => ({
        ...state,
        fileService: {
          ...state.fileService,
          ...(crc !== null ? { whitelistCrc: crc >>> 0 } : {}),
          ...(status !== null ? { whitelistStatus: status } : {}),
        },
      }));
    }
    const matched = this.notificationWaiters.matching('g2_r', epoch, generation, packet);
    for (const waiter of matched) waiter.settle(okOutcome(packet));
  }

  rejectG2Notification(epoch: number, generation: number, payload: Uint8Array, message: string): void {
    const packet = NotificationProto.parsePacket(payload);
    for (const waiter of this.notificationWaiters.matching('g2_r', epoch, generation, packet)) {
      waiter.settle(failOutcome('g2_result_code', message, false));
    }
  }

  rejectG2File(epoch: number, generation: number, payload: Uint8Array, message: string): void {
    const response = EfsTransmitProto.parseSendResponse(payload);
    if (response === null) return;
    for (const waiter of this.fileWaiters.matching('g2_r', epoch, generation, response)) {
      waiter.settle(failOutcome('g2_result_code', message, false));
    }
  }

  handleG2FileResponse(
    epoch: number,
    generation: number,
    exportKind: boolean,
    payload: Uint8Array,
    current: boolean,
  ): void {
    if (!current) return;
    const response = exportKind
      ? EfsTransmitProto.parseExportResponse(payload)
      : EfsTransmitProto.parseSendResponse(payload);
    const sidName = exportKind ? 'EXPORT' : 'SEND';
    if (response === null) {
      this.core.logRx(
        'FILE',
        'G2_FILE_RESPONSE_PARSE_FAILED',
        `${sidName} response parse failed (${payload.length}B)`,
        bytesToHex(payload),
      );
      return;
    }
    const label = EfsTransmitProto.Rsp.label(response.rsp);
    this.core.logRx(
      'FILE',
      'G2_FILE_RESPONSE_RX',
      `${sidName} cid=${response.cid} rsp=${label} extra=${response.extra.length}B`,
      bytesToHex(payload),
    );
    this.core.update((state) => ({
      ...state,
      fileService: {
        ...state.fileService,
        lastRsp: response.rsp,
        status: response.ok
          ? `Device response OK (cid=${response.cid})`
          : `Device response ${label} (cid=${response.cid})`,
        lastError: response.ok
          ? state.fileService.lastError
          : `File service response ${label}`,
      },
    }));
    if (!exportKind) {
      const matched = this.fileWaiters.matching('g2_r', epoch, generation, response);
      for (const waiter of matched) waiter.settle(okOutcome(response));
    }
  }

  handleG2FileRawResponse(epoch: number, generation: number, payload: Uint8Array, current: boolean): void {
    if (!current) return;
    const response = EfsTransmitProto.parseSendResponse(payload);
    const rspLabel = response === null ? '?' : EfsTransmitProto.Rsp.label(response.rsp);
    this.core.logRx(
      'FILE',
      'G2_FILE_RAW_RESPONSE_RX',
      `DATA response cid=${response?.cid ?? '?'} rsp=${rspLabel}`,
      bytesToHex(payload),
    );
    if (response === null) return;
    const transfer = this.rawTransfer;
    const active = transfer !== null && transfer.epoch === epoch && transfer.generation === generation;
    if (active && !response.ok) transfer.failure = rspLabel;
    for (const waiter of this.fileDataWaiters.matching('g2_r', epoch, generation, response)) {
      waiter.settle(okOutcome(response));
    }
    if (!active || response.ok) return;
    this.core.update((state) => ({
      ...state,
      fileService: {
        ...state.fileService,
        lastRsp: response.rsp,
        status: `Data response ${rspLabel}`,
        lastError: `File data response ${rspLabel}`,
      },
    }));
  }
}
