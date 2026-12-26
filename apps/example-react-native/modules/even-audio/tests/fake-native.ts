import type { EvenAudioNativeModule, PhoneMicPermission } from '../src/even-audio';

type EventName = 'onPcm' | 'onEnded';

/** In-memory stand-in for the EvenAudio native module, honouring its one-capture contract. */
export class FakeAudioNative implements EvenAudioNativeModule {
  permission: PhoneMicPermission = 'granted';
  permissionOnRequest: PhoneMicPermission = 'granted';
  startFailure: { code: string; message: string } | null = null;
  running = false;
  readonly calls: string[] = [];
  private startGate: Promise<void> | null = null;
  private readonly listeners = new Map<EventName, Set<(event: unknown) => void>>();

  /** Holds the next start() until the returned release function is called. */
  holdStart(): () => void {
    let release = (): void => undefined;
    this.startGate = new Promise((resolve) => {
      release = resolve;
    });
    return release;
  }

  async getPermission(): Promise<unknown> {
    this.calls.push('getPermission');
    return { ok: true, permission: this.permission };
  }

  async requestPermission(): Promise<unknown> {
    this.calls.push('requestPermission');
    this.permission = this.permissionOnRequest;
    return { ok: true, permission: this.permission };
  }

  async start(): Promise<unknown> {
    this.calls.push('start');
    const gate = this.startGate;
    this.startGate = null;
    if (gate !== null) await gate;
    if (this.running) return { ok: false, code: 'already_running', message: 'already running' };
    if (this.startFailure !== null) return { ok: false, ...this.startFailure };
    this.running = true;
    return { ok: true };
  }

  async stop(): Promise<unknown> {
    this.calls.push('stop');
    const wasRunning = this.running;
    this.running = false;
    return { wasRunning };
  }

  addListener(eventName: EventName, listener: (event: unknown) => void): { remove(): void } {
    const set = this.listeners.get(eventName) ?? new Set();
    set.add(listener);
    this.listeners.set(eventName, set);
    return { remove: () => set.delete(listener) };
  }

  emit(eventName: EventName, payload: unknown): void {
    for (const listener of this.listeners.get(eventName) ?? []) listener(payload);
  }

  /** Mirrors native end-of-capture: release first, then report. */
  end(code: string, message: string): void {
    this.running = false;
    this.emit('onEnded', { code, message });
  }

  listenerCount(): number {
    let count = 0;
    for (const set of this.listeners.values()) count += set.size;
    return count;
  }
}

export function pcmBase64(bytes: readonly number[]): string {
  return Buffer.from(bytes).toString('base64');
}
