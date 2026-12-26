import { createEvenAudio, type EvenAudioNativeModule } from './shared/modules/even-audio/src/even-audio';
import { createEvenLc3, type EvenLc3NativeModule } from './shared/modules/even-lc3/src/even-lc3';

type Host = { call(method: string, args: string, callback: (result: string) => void): void };
export function createAudioPorts(os: 'android' | 'ios') {
  const host = NativeModules.ExampleAudio as Host | undefined;
  const call = (method: string, ...args: unknown[]) => new Promise<unknown>((resolve, reject) => {
    if (!host) return reject(new Error('Audio module unavailable'));
    host.call(method, JSON.stringify(args), value => {
      try { resolve(JSON.parse(value)); } catch (error) { reject(error); }
    });
  });
  const listeners = new Set<(value: { type: string; value: unknown }) => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  const poll = async () => {
    if (polling || !listeners.size) return;
    polling = true;
    try {
      const events = await call('poll') as Array<{type: string; value: unknown}>;
      for (const event of events) for (const listener of listeners) listener(event);
    } finally {
      polling = false;
      if (listeners.size) timer = setTimeout(() => { void poll().catch(() => {}); }, 32);
    }
  };
  const nativeAudio: EvenAudioNativeModule = {
    getPermission: () => call('getPermission'), requestPermission: () => call('requestPermission'),
    start: () => call('start'), stop: () => call('stop'),
    addListener(name, listener) {
      const forward = (event: {type: string; value: unknown}) => { if (event.type === name) listener(event.value); };
      listeners.add(forward);
      void poll().catch(() => {});
      return { remove() { listeners.delete(forward); if (!listeners.size) clearTimeout(timer); } };
    },
  };
  const nativeLc3: EvenLc3NativeModule = {
    open: (...args) => call('open', ...args), reset: (...args) => call('reset', ...args),
    close: (...args) => call('close', ...args), decodePacket: (...args) => call('decodePacket', ...args),
  };
  return { audio: createEvenAudio(host ? nativeAudio : null, os), lc3: createEvenLc3(host ? nativeLc3 : null, os) };
}
