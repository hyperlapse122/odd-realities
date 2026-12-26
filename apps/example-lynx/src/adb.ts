import { createEvenAdbBridge, type EvenAdbBridgeNativeModule } from './shared/modules/even-adb-bridge/src/even-adb-bridge';

type Host = { call(method: string, args: string, callback: (result: string) => void): void };
export function createAdbBridge(os: 'android' | 'ios') {
  const host = NativeModules.ExampleAdb as Host | undefined;
  const call = (method: string, ...args: unknown[]) => new Promise<unknown>((resolve, reject) => {
    if (!host) return reject(new Error('ADB bridge unavailable'));
    host.call(method, JSON.stringify(args), text => {
      try { resolve(JSON.parse(text)); } catch (error) { reject(error); }
    });
  });
  const listeners = new Set<(event: {type: string; value: unknown}) => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  const poll = async () => {
    if (!listeners.size || polling) return;
    polling = true;
    try {
      for (const event of await call('poll') as Array<{type: string; value: unknown}>) {
        for (const listener of listeners) listener(event);
      }
    } finally {
      polling = false;
      if (listeners.size) timer = setTimeout(() => { void poll().catch(() => {}); }, 32);
    }
  };
  const native: EvenAdbBridgeNativeModule = {
    start: port => call('start', port), stop: () => call('stop'),
    send: (id, line) => { void call('send', id, line).catch(() => {}); },
    broadcast: line => { void call('broadcast', line).catch(() => {}); },
    addListener(name, listener) {
      const forward = (event: {type: string; value: unknown}) => { if (event.type === name) listener(event.value); };
      listeners.add(forward); void poll().catch(() => {});
      return { remove() { listeners.delete(forward); if (!listeners.size) clearTimeout(timer); } };
    },
  };
  return createEvenAdbBridge(host ? native : null, os);
}
