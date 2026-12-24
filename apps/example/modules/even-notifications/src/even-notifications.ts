export type NotificationOs = 'android' | 'ios' | 'other';

export type NotificationUnavailableReason =
  | 'unsupported_platform'
  | 'module_unavailable'
  | 'context_unavailable'
  | 'no_activity'
  | 'launch_failed'
  | 'request_failed'
  | 'native_error'
  | null;

export interface NotificationAccessStatus {
  readonly supported: boolean;
  readonly available: boolean;
  readonly accessGranted: boolean;
  readonly permissionGranted: boolean;
  readonly reason: NotificationUnavailableReason;
}

export interface CapturedNotificationEvent {
  readonly type: 'posted' | 'removed';
  readonly sequence: number;
  readonly key: string;
  readonly packageName: string;
  readonly appName: string;
  readonly title: string;
  readonly subtitle: string;
  readonly message: string;
  readonly timeMs: number;
}

export interface OpenNotificationAccessResult {
  readonly ok: boolean;
  readonly reason: string | null;
}

export interface EvenNotificationsSubscription {
  remove(): void;
}

export interface EvenNotificationsNativeModule {
  getStatus(): Promise<unknown>;
  openAccessSettings(): Promise<unknown>;
  requestPermission(): Promise<unknown>;
  getInterruptionFilter(): Promise<unknown>;
  drainEvents(): Promise<unknown>;
  ackEvents?(throughSequence: number): Promise<unknown>;
  setCaptureEnabled?(enabled: boolean): Promise<unknown>;
  addListener?(
    eventName: 'onCapturedEvent',
    listener: (event: unknown) => void,
  ): EvenNotificationsSubscription | void;
}

export interface EvenNotificationsApi {
  isSupported(): boolean;
  getStatus(): Promise<NotificationAccessStatus>;
  openAccessSettings(): Promise<OpenNotificationAccessResult>;
  requestPermission(): Promise<NotificationAccessStatus>;
  getInterruptionFilter(): Promise<number | null>;
  drainEvents(): Promise<CapturedNotificationEvent[]>;
  /** Drops queued captures through `throughSequence`; a capture emitted live stays queued until acked. */
  ackEvents(throughSequence: number): Promise<void>;
  subscribe(listener: (event: CapturedNotificationEvent) => void): () => void;
  setCaptureEnabled(enabled: boolean): Promise<void>;
}

const ACCESS_REASONS = new Set<NotificationUnavailableReason>([
  null,
  'unsupported_platform',
  'module_unavailable',
  'context_unavailable',
  'no_activity',
  'launch_failed',
  'request_failed',
  'native_error',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function unavailableStatus(
  os: NotificationOs,
  native: EvenNotificationsNativeModule | null,
  reason?: NotificationUnavailableReason,
): NotificationAccessStatus {
  const resolved =
    reason ?? (os === 'ios' ? 'unsupported_platform' : native === null ? 'module_unavailable' : 'native_error');
  return {
    supported: false,
    available: false,
    accessGranted: false,
    permissionGranted: false,
    reason: resolved,
  };
}

function normalizeStatus(
  os: NotificationOs,
  native: EvenNotificationsNativeModule | null,
  value: unknown,
): NotificationAccessStatus {
  if (!isRecord(value)) return unavailableStatus(os, native, 'native_error');
  const { supported, available, accessGranted, permissionGranted, reason } = value;
  if (
    typeof supported !== 'boolean'
    || typeof available !== 'boolean'
    || typeof accessGranted !== 'boolean'
    || typeof permissionGranted !== 'boolean'
    || !ACCESS_REASONS.has(reason as NotificationUnavailableReason)
  ) {
    return unavailableStatus(os, native, 'native_error');
  }
  if (!supported || !available) {
    return unavailableStatus(os, native, reason as NotificationUnavailableReason ?? null);
  }
  return {
    supported,
    available,
    accessGranted,
    permissionGranted,
    reason: reason as NotificationUnavailableReason,
  };
}

function normalizeEvent(value: unknown): CapturedNotificationEvent | null {
  if (!isRecord(value)) return null;
  const { type, sequence, key, packageName, appName, title, subtitle, message, timeMs } = value;
  if (type !== 'posted' && type !== 'removed') return null;
  if (typeof sequence !== 'number' || !Number.isFinite(sequence)) return null;
  if (
    typeof key !== 'string'
    || typeof packageName !== 'string'
    || typeof appName !== 'string'
    || typeof title !== 'string'
    || typeof subtitle !== 'string'
    || typeof message !== 'string'
  ) {
    return null;
  }
  if (typeof timeMs !== 'number' || !Number.isFinite(timeMs)) return null;
  return {
    type,
    sequence,
    key,
    packageName,
    appName,
    title,
    subtitle,
    message,
    timeMs,
  };
}

/**
 * Portable wrapper around the Android-only notification capability module.
 *
 * On iOS there is no public notification-listener API, so every call returns
 * an explicit unsupported result and never reports notification access. The
 * wrapper owns only OS capability calls; product state and the G2 file
 * protocol stay in TypeScript.
 */
export function createEvenNotifications(
  native: EvenNotificationsNativeModule | null,
  os: NotificationOs,
): EvenNotificationsApi {
  const supported = os === 'android' && native !== null;

  async function getStatus(): Promise<NotificationAccessStatus> {
    if (!supported || native === null) return unavailableStatus(os, native);
    try {
      return normalizeStatus(os, native, await native.getStatus());
    } catch {
      return unavailableStatus(os, native, 'native_error');
    }
  }

  async function openAccessSettings(): Promise<OpenNotificationAccessResult> {
    if (!supported || native === null) {
      return {
        ok: false,
        reason: os === 'ios' ? 'unsupported_platform' : 'module_unavailable',
      };
    }
    try {
      const result: unknown = await native.openAccessSettings();
      if (!isRecord(result)) return { ok: false, reason: 'native_error' };
      const ok = result.ok === true;
      const reason = typeof result.reason === 'string' ? result.reason : null;
      return { ok, reason: ok ? null : reason ?? 'native_error' };
    } catch {
      return { ok: false, reason: 'native_error' };
    }
  }

  async function requestPermission(): Promise<NotificationAccessStatus> {
    if (!supported || native === null) return unavailableStatus(os, native);
    try {
      return normalizeStatus(os, native, await native.requestPermission());
    } catch {
      return unavailableStatus(os, native, 'native_error');
    }
  }

  async function getInterruptionFilter(): Promise<number | null> {
    if (!supported || native === null) return null;
    try {
      const value: unknown = await native.getInterruptionFilter();
      if (typeof value !== 'number' || !Number.isInteger(value)) return null;
      return value;
    } catch {
      return null;
    }
  }

  async function drainEvents(): Promise<CapturedNotificationEvent[]> {
    if (!supported || native === null) return [];
    try {
      const value: unknown = await native.drainEvents();
      if (!Array.isArray(value)) return [];
      const events: CapturedNotificationEvent[] = [];
      for (const raw of value) {
        const event = normalizeEvent(raw);
        if (event !== null) events.push(event);
      }
      return events.sort((left, right) => left.sequence - right.sequence);
    } catch {
      return [];
    }
  }

  function subscribe(listener: (event: CapturedNotificationEvent) => void): () => void {
    if (!supported || native === null || typeof native.addListener !== 'function') {
      return () => {};
    }
    try {
      const subscription = native.addListener('onCapturedEvent', (raw) => {
        const event = normalizeEvent(raw);
        if (event !== null) listener(event);
      });
      return () => {
        try {
          subscription?.remove();
        } catch {
          // ignore native teardown errors
        }
      };
    } catch {
      return () => {};
    }
  }

  async function ackEvents(throughSequence: number): Promise<void> {
    if (!supported || native === null || typeof native.ackEvents !== 'function') return;
    try {
      await native.ackEvents(throughSequence);
    } catch {
      // A failed ack only lets the next drain repeat captures the owner's cursor skips.
    }
  }

  async function setCaptureEnabled(enabled: boolean): Promise<void> {
    if (!supported || native === null || typeof native.setCaptureEnabled !== 'function') return;
    try {
      await native.setCaptureEnabled(enabled);
    } catch {
      // Capture gating is best effort; JS still filters product state.
    }
  }

  return {
    isSupported: () => supported,
    getStatus,
    openAccessSettings,
    requestPermission,
    getInterruptionFilter,
    drainEvents,
    ackEvents,
    subscribe,
    setCaptureEnabled,
  };
}
