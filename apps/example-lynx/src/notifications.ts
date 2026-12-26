import type { NotificationCapabilityPort } from './shared/src/features/tools/core';
import type { CapturedNotificationInput } from './shared/src/features/tools/notifications';

type Status = Awaited<ReturnType<NotificationCapabilityPort['getStatus']>>;
type NativeModule = { call(operation: string, input: string, callback: (result: string) => void): void };

export function createNotifications(os: 'android' | 'ios'): NotificationCapabilityPort | null {
  if (os !== 'android') return null;
  const native = NativeModules.ExampleNotifications as NativeModule | undefined;
  if (!native) return null;
  function call<T>(operation: string, ...args: unknown[]): Promise<T> {
    return new Promise((resolve, reject) => native!.call(operation, JSON.stringify(args), text => {
      try {
        const result = JSON.parse(text) as { value?: T; error?: string };
        if (result.error) reject(new Error(result.error));
        else resolve(result.value as T);
      } catch (error) { reject(error); }
    }));
  }
  const listeners = new Set<(event: CapturedNotificationInput) => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  let inFlight = false;
  async function poll() {
    if (!listeners.size || inFlight) return;
    inFlight = true;
    try {
      const events = await call<CapturedNotificationInput[]>('peek');
      for (const event of events) {
        if (event.sequence <= last) continue;
        last = event.sequence;
        for (const listener of [...listeners]) listener(event);
      }
    } catch { /* The next poll retries while listeners remain. */ }
    finally {
      inFlight = false;
      if (listeners.size) timer = setTimeout(poll, 500);
    }
  }
  return {
    getStatus: () => call<Status>('status'),
    openAccessSettings: () => call('open'),
    requestPermission: () => call<Status>('permission'),
    getInterruptionFilter: () => call('filter'),
    drainEvents: () => call('drain'),
    ackEvents: sequence => call('ack', sequence),
    setCaptureEnabled: enabled => call('enable', enabled),
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) void poll();
      return () => { listeners.delete(listener); if (!listeners.size) clearTimeout(timer); };
    },
  };
}
