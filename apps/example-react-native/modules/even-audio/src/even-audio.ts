import { decodeBase64Strict } from '@hyperlapse122/odd-realities-lc3/pure';

export const PHONE_MIC_SAMPLE_RATE = 16_000;
export const PHONE_MIC_CHANNELS = 1;

export type EvenAudioOs = 'android' | 'ios' | 'other';

export type PhoneMicErrorCode = 'permission_denied' | 'unavailable' | 'already_running' | 'interrupted';
export type PhoneMicPermission = 'granted' | 'denied' | 'undetermined';

export interface PhoneMicFailure {
  readonly ok: false;
  readonly code: PhoneMicErrorCode;
  readonly message: string;
}

export type PhoneMicPermissionResult =
  | { readonly ok: true; readonly permission: PhoneMicPermission }
  | PhoneMicFailure;

export type PhoneMicStartResult = { readonly ok: true } | PhoneMicFailure;

export interface PhoneMicStopResult {
  readonly wasRunning: boolean;
}

/**
 * `pcm` carries 16 kHz mono S16LE samples. `ended` means the native side has already
 * stopped and released the recorder; no further `pcm` events follow for that capture.
 */
export type PhoneMicEvent =
  | { readonly type: 'pcm'; readonly sequence: number; readonly pcm: Uint8Array }
  | { readonly type: 'ended'; readonly code: 'interrupted' | 'unavailable'; readonly message: string };

export interface EvenAudioSubscription {
  remove(): void;
}

export interface EvenAudioNativeModule {
  getPermission(): Promise<unknown>;
  requestPermission(): Promise<unknown>;
  start(): Promise<unknown>;
  stop(): Promise<unknown>;
  addListener(eventName: 'onPcm' | 'onEnded', listener: (event: unknown) => void): EvenAudioSubscription;
}

export interface EvenAudioApi {
  isSupported(): boolean;
  getPermission(): Promise<PhoneMicPermissionResult>;
  requestPermission(): Promise<PhoneMicPermissionResult>;
  start(): Promise<PhoneMicStartResult>;
  stop(): Promise<PhoneMicStopResult>;
  subscribe(listener: (event: PhoneMicEvent) => void): () => void;
}

const ERROR_CODES: ReadonlySet<string> = new Set<PhoneMicErrorCode>([
  'permission_denied',
  'unavailable',
  'already_running',
  'interrupted',
]);
const PERMISSIONS: ReadonlySet<string> = new Set<PhoneMicPermission>(['granted', 'denied', 'undetermined']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function unavailable(message: string): PhoneMicFailure {
  return { ok: false, code: 'unavailable', message };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseFailure(value: Record<string, unknown>): PhoneMicFailure {
  const { code, message } = value;
  if (typeof code !== 'string' || !ERROR_CODES.has(code) || typeof message !== 'string') {
    return unavailable('EvenAudio returned a malformed failure');
  }
  return { ok: false, code: code as PhoneMicErrorCode, message };
}

function parsePermission(value: unknown): PhoneMicPermissionResult {
  if (!isRecord(value)) return unavailable('EvenAudio returned a malformed permission result');
  if (value.ok === false) return parseFailure(value);
  const { permission } = value;
  if (value.ok !== true || typeof permission !== 'string' || !PERMISSIONS.has(permission)) {
    return unavailable('EvenAudio returned a malformed permission result');
  }
  return { ok: true, permission: permission as PhoneMicPermission };
}

function parseStart(value: unknown): PhoneMicStartResult {
  if (!isRecord(value)) return unavailable('EvenAudio returned a malformed start result');
  if (value.ok === true) return { ok: true };
  if (value.ok === false) return parseFailure(value);
  return unavailable('EvenAudio returned a malformed start result');
}

function parseEvent(eventName: 'onPcm' | 'onEnded', value: unknown): PhoneMicEvent {
  if (!isRecord(value)) {
    return { type: 'ended', code: 'unavailable', message: `EvenAudio sent a malformed ${eventName} event` };
  }
  if (eventName === 'onPcm') {
    const { sequence, pcmBase64 } = value;
    const pcm = typeof pcmBase64 === 'string' ? decodeBase64Strict(pcmBase64) : null;
    if (typeof sequence !== 'number' || !Number.isInteger(sequence) || pcm === null || pcm.length % 2 !== 0) {
      return { type: 'ended', code: 'unavailable', message: 'EvenAudio sent a malformed PCM event' };
    }
    return { type: 'pcm', sequence, pcm };
  }
  const { code, message } = value;
  if ((code !== 'interrupted' && code !== 'unavailable') || typeof message !== 'string') {
    return { type: 'ended', code: 'unavailable', message: 'EvenAudio sent a malformed end event' };
  }
  return { type: 'ended', code, message };
}

export function createEvenAudio(native: EvenAudioNativeModule | null, os: EvenAudioOs): EvenAudioApi {
  const linked = os === 'other' ? null : native;
  const missing =
    os === 'other'
      ? 'Phone microphone capture needs iOS or Android'
      : 'EvenAudio native module is not linked in this build';

  async function call<T>(
    run: (module: EvenAudioNativeModule) => Promise<unknown>,
    parse: (value: unknown) => T,
  ): Promise<T | PhoneMicFailure> {
    if (linked === null) return unavailable(missing);
    try {
      return parse(await run(linked));
    } catch (error) {
      return unavailable(`EvenAudio native call failed: ${errorText(error)}`);
    }
  }

  return {
    isSupported: () => linked !== null,
    getPermission: () => call((module) => module.getPermission(), parsePermission),
    requestPermission: () => call((module) => module.requestPermission(), parsePermission),
    start: () => call((module) => module.start(), parseStart),
    async stop() {
      if (linked === null) return { wasRunning: false };
      const value = await linked.stop();
      if (!isRecord(value) || typeof value.wasRunning !== 'boolean') {
        throw new Error('EvenAudio returned a malformed stop result');
      }
      return { wasRunning: value.wasRunning };
    },
    subscribe(listener) {
      if (linked === null) return () => undefined;
      const subscriptions = (['onPcm', 'onEnded'] as const).map((eventName) =>
        linked.addListener(eventName, (raw) => listener(parseEvent(eventName, raw))),
      );
      return () => {
        for (const subscription of subscriptions) subscription.remove();
      };
    },
  };
}
