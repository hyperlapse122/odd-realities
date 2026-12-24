/** A resolved DNS-SD service instance, as the native browser reports it. */
export interface DiscoveredService {
  /** The instance name, unique per service type on the local network. */
  readonly id: string;
  readonly host: string;
  readonly port: number;
  readonly txt: Readonly<Record<string, string>>;
}

export type DiscoveryEvent =
  | { readonly type: 'found'; readonly service: DiscoveredService }
  | { readonly type: 'lost'; readonly id: string }
  | { readonly type: 'ready' }
  | { readonly type: 'error'; readonly message: string };

export interface EvenDiscoverySubscription {
  remove(): void;
}

export type EvenDiscoveryEventName = 'onFound' | 'onLost' | 'onReady' | 'onError';

export interface EvenDiscoveryNativeModule {
  start(serviceType: string): Promise<void>;
  stop(): Promise<void>;
  addListener(eventName: EvenDiscoveryEventName, listener: (event: unknown) => void): EvenDiscoverySubscription;
}

export interface EvenDiscoveryApi {
  /** Browses one service type until the returned stop runs. One browse runs at a time. */
  browse(serviceType: string, listener: (event: DiscoveryEvent) => void): () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTxt(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  const txt: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') txt[key.toLowerCase()] = entry;
  }
  return txt;
}

export function parseFoundEvent(value: unknown): DiscoveredService | null {
  if (!isRecord(value)) return null;
  const { id, host, port } = value;
  const txt = parseTxt(value.txt);
  if (typeof id !== 'string' || id.length === 0 || typeof host !== 'string' || host.length === 0) return null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 || txt === null) return null;
  return { id, host, port, txt };
}

function readString(value: unknown, key: string): string | null {
  return isRecord(value) && typeof value[key] === 'string' ? value[key] : null;
}

export function createEvenDiscovery(native: EvenDiscoveryNativeModule | null): EvenDiscoveryApi {
  function browse(serviceType: string, listener: (event: DiscoveryEvent) => void): () => void {
    if (native === null) {
      listener({ type: 'error', message: 'Discovery is not available in this build' });
      return () => {};
    }
    let stopped = false;
    const emit = (event: DiscoveryEvent): void => {
      if (!stopped) listener(event);
    };
    const subscriptions = [
      native.addListener('onFound', (raw) => {
        const service = parseFoundEvent(raw);
        if (service !== null) emit({ type: 'found', service });
      }),
      native.addListener('onLost', (raw) => {
        const id = readString(raw, 'id');
        if (id !== null) emit({ type: 'lost', id });
      }),
      native.addListener('onReady', () => emit({ type: 'ready' })),
      native.addListener('onError', (raw) => {
        emit({ type: 'error', message: readString(raw, 'message') ?? 'Discovery failed' });
      }),
    ];
    native.start(serviceType).catch((error: unknown) => {
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    });
    return () => {
      if (stopped) return;
      stopped = true;
      for (const subscription of subscriptions) subscription.remove();
      void native.stop().catch(() => {});
    };
  }
  return { browse };
}
