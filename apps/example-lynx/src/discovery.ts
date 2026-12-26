import { createEvenDiscovery, type EvenDiscoveryApi, type EvenDiscoveryEventName } from '@hyperlapse122/odd-realities-lynx/transport';

type Handler = (event: unknown) => void;
type NativeEvent = { name: EvenDiscoveryEventName; value: unknown };
interface DiscoveryModule { call(method: string, args: string, callback: (result: string) => void): void }

export function makeDiscovery(): EvenDiscoveryApi {
  const native: DiscoveryModule | undefined = NativeModules.ExampleDiscovery;
  if (!native) return createEvenDiscovery(null);
  const listeners = new Map<EvenDiscoveryEventName, Set<Handler>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const call = (method: string, ...args: unknown[]): Promise<unknown> => new Promise((resolve, reject) => {
    native.call(method, JSON.stringify(args), raw => {
      try {
        const result = JSON.parse(raw) as { value?: unknown; error?: string };
        if (result.error) reject(new Error(result.error)); else resolve(result.value);
      } catch (error) { reject(error); }
    });
  });
  return createEvenDiscovery({
    async start(type) {
      const current = ++generation;
      await call('start', type);
      const poll = async () => {
        if (generation !== current) return;
        try {
          const events = await call('poll') as NativeEvent[];
          if (generation !== current) return;
          for (const event of events) for (const listener of listeners.get(event.name) ?? []) listener(event.value);
        } catch (error) {
          if (generation === current) for (const listener of listeners.get('onError') ?? []) listener({ message: String(error) });
        }
        if (generation === current) timer = setTimeout(poll, 100);
      };
      void poll();
    },
    async stop() { generation++; clearTimeout(timer); await call('stop'); },
    addListener(name, listener) {
      let group = listeners.get(name);
      if (!group) { group = new Set(); listeners.set(name, group); }
      group.add(listener);
      return { remove() { group.delete(listener); } };
    },
  });
}
