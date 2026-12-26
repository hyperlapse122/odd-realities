export type AdbBridgeOs = 'android' | 'ios' | 'other';

export type AdbBridgeUnavailableReason = 'unsupported_platform' | 'module_unavailable' | 'native_error';

export interface AdbBridgeState {
  readonly running: boolean;
  readonly port: number;
  readonly clients: number;
  readonly error: string | null;
}

export type AdbBridgeStartResult =
  | { readonly supported: true; readonly state: AdbBridgeState }
  | { readonly supported: false; readonly reason: AdbBridgeUnavailableReason };

export interface AdbBridgeListener {
  onRequest(clientId: number, line: string): void;
  onState(state: AdbBridgeState): void;
}

export interface EvenAdbBridgeSubscription {
  remove(): void;
}

export interface EvenAdbBridgeNativeModule {
  start(port: number): Promise<unknown>;
  stop(): Promise<unknown>;
  send(clientId: number, line: string): void;
  broadcast(line: string): void;
  addListener(eventName: 'onRequest' | 'onState', listener: (event: unknown) => void): EvenAdbBridgeSubscription;
}

export interface EvenAdbBridgeApi {
  start(port: number): Promise<AdbBridgeStartResult>;
  stop(): Promise<void>;
  send(clientId: number, line: string): void;
  broadcast(line: string): void;
  subscribe(listener: AdbBridgeListener): () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseState(value: unknown): AdbBridgeState | null {
  if (!isRecord(value)) return null;
  const { running, port, clients, error } = value;
  if (typeof running !== 'boolean') return null;
  if (typeof port !== 'number' || !Number.isInteger(port)) return null;
  if (typeof clients !== 'number' || !Number.isInteger(clients)) return null;
  if (error !== null && error !== undefined && typeof error !== 'string') return null;
  return { running, port, clients, error: error ?? null };
}

function parseRequest(value: unknown): { readonly clientId: number; readonly line: string } | null {
  if (!isRecord(value)) return null;
  const { clientId, line } = value;
  if (typeof clientId !== 'number' || !Number.isInteger(clientId) || typeof line !== 'string') return null;
  return { clientId, line };
}

/**
 * Portable wrapper around the Android-only ADB BLE bridge socket module.
 *
 * The native side only owns the localhost socket and the adb broadcast
 * receiver. Command parsing and execution stay in TypeScript. On iOS there is
 * no adb, so start reports `unsupported_platform` and nothing else runs.
 */
export function createEvenAdbBridge(
  native: EvenAdbBridgeNativeModule | null,
  os: AdbBridgeOs,
): EvenAdbBridgeApi {
  const unavailable: AdbBridgeUnavailableReason | null =
    os !== 'android' ? 'unsupported_platform' : native === null ? 'module_unavailable' : null;

  async function start(port: number): Promise<AdbBridgeStartResult> {
    if (unavailable !== null || native === null) {
      return { supported: false, reason: unavailable ?? 'module_unavailable' };
    }
    try {
      const state = parseState(await native.start(port));
      return state === null ? { supported: false, reason: 'native_error' } : { supported: true, state };
    } catch {
      return { supported: false, reason: 'native_error' };
    }
  }

  async function stop(): Promise<void> {
    if (unavailable !== null || native === null) return;
    await native.stop();
  }

  function subscribe(listener: AdbBridgeListener): () => void {
    if (unavailable !== null || native === null) return () => {};
    const subscriptions = [
      native.addListener('onRequest', (raw) => {
        const request = parseRequest(raw);
        if (request !== null) listener.onRequest(request.clientId, request.line);
      }),
      native.addListener('onState', (raw) => {
        const state = parseState(raw);
        if (state !== null) listener.onState(state);
      }),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }

  return {
    start,
    stop,
    send: (clientId, line) => {
      if (unavailable === null) native?.send(clientId, line);
    },
    broadcast: (line) => {
      if (unavailable === null) native?.broadcast(line);
    },
    subscribe,
  };
}
