import type {
  EvenAudioApi,
  PhoneMicErrorCode,
  PhoneMicEvent,
  PhoneMicFailure,
  PhoneMicPermission,
} from '../../../modules/even-audio/src/even-audio';

const PHONE_PCM_RING_BYTES = 256 * 1024;

export type PhoneMicStatus = 'idle' | 'starting' | 'running';

export interface EvenAiPhoneMicState {
  readonly supported: boolean;
  readonly status: PhoneMicStatus;
  readonly permission: PhoneMicPermission | null;
  readonly error: { readonly code: PhoneMicErrorCode; readonly message: string } | null;
  /** Counters for the current or last capture; a new start resets them. */
  readonly chunks: number;
  readonly pcmBytes: number;
  readonly sequenceGaps: number;
}

export function idlePhoneMicState(supported: boolean): EvenAiPhoneMicState {
  return { supported, status: 'idle', permission: null, error: null, chunks: 0, pcmBytes: 0, sequenceGaps: 0 };
}

/**
 * Phone microphone PCM (16 kHz mono S16LE), kept apart from the glasses LC3 stream.
 * Every start is fenced by a generation so a stop during permission or native start
 * still releases the recorder once the start lands.
 */
export class PhoneMicCapture {
  private state: EvenAiPhoneMicState;
  private generation = 0;
  private starting = false;
  private stopping = false;
  private unsubscribe: (() => void) | null = null;
  private nextSequence = 0;
  private ring: Uint8Array[] = [];
  private ringBytes = 0;

  constructor(
    private readonly audio: EvenAudioApi,
    private readonly publish: (state: EvenAiPhoneMicState) => void,
  ) {
    this.state = idlePhoneMicState(audio.isSupported());
  }

  async start(): Promise<void> {
    if (this.starting || this.stopping || this.state.status !== 'idle') {
      this.set({ error: { code: 'already_running', message: 'Phone microphone capture is already running' } });
      return;
    }
    this.starting = true;
    try {
      await this.startCapture(++this.generation);
    } finally {
      this.starting = false;
    }
  }

  private async startCapture(generation: number): Promise<void> {
    this.ring = [];
    this.ringBytes = 0;
    this.nextSequence = 0;
    this.set({ ...idlePhoneMicState(this.state.supported), status: 'starting' });

    let permission = await this.audio.getPermission();
    if (generation !== this.generation) return;
    if (permission.ok && permission.permission === 'undetermined') permission = await this.audio.requestPermission();
    if (generation !== this.generation) return;
    if (!permission.ok) return this.failToIdle(permission);
    this.set({ permission: permission.permission });
    if (permission.permission !== 'granted') {
      return this.failToIdle({ ok: false, code: 'permission_denied', message: 'Microphone permission was not granted' });
    }

    this.unsubscribe = this.audio.subscribe((event) => this.onEvent(generation, event));
    const started = await this.audio.start();
    if (generation !== this.generation) {
      if (started.ok) await this.audio.stop();
      return;
    }
    if (!started.ok) {
      this.detach();
      return this.failToIdle(started);
    }
    this.set({ status: 'running' });
  }

  async stop(): Promise<void> {
    if (this.state.status === 'idle') return;
    this.generation += 1;
    this.detach();
    this.stopping = true;
    this.set({ status: 'idle' });
    try {
      await this.audio.stop();
    } finally {
      this.stopping = false;
    }
  }

  /** The retained phone PCM, oldest first, at most 256 KiB. */
  pcm(): Uint8Array {
    const out = new Uint8Array(this.ringBytes);
    let offset = 0;
    for (const chunk of this.ring) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  private onEvent(generation: number, event: PhoneMicEvent): void {
    if (generation !== this.generation) return;
    if (event.type === 'ended') {
      this.generation += 1;
      this.detach();
      this.set({ status: 'idle', error: { code: event.code, message: event.message } });
      // Native already released on a real end; a malformed event ends here, so release regardless.
      void this.audio.stop();
      return;
    }
    const gap = event.sequence !== this.nextSequence;
    this.nextSequence = event.sequence + 1;
    this.ring.push(event.pcm);
    this.ringBytes += event.pcm.length;
    while (this.ringBytes > PHONE_PCM_RING_BYTES) this.ringBytes -= this.ring.shift()?.length ?? 0;
    this.set({
      chunks: this.state.chunks + 1,
      pcmBytes: this.state.pcmBytes + event.pcm.length,
      sequenceGaps: this.state.sequenceGaps + (gap ? 1 : 0),
    });
  }

  private failToIdle(failure: PhoneMicFailure): void {
    this.set({ status: 'idle', error: { code: failure.code, message: failure.message } });
  }

  private detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private set(patch: Partial<EvenAiPhoneMicState>): void {
    this.state = { ...this.state, ...patch };
    this.publish(this.state);
  }
}
