export class HostAppleModelUnavailable extends Error {}

export interface LocalSpeechInput {
  readonly pcm: Uint8Array;
  readonly sampleRateHz: 16000;
  readonly channels: 1;
  readonly format: 's16le';
  readonly language?: string;
}

export interface LocalAsrProvider {
  transcribe(input: LocalSpeechInput, signal: AbortSignal): Promise<string>;
}

export interface LocalAiProvider {
  answer(question: string, signal: AbortSignal): Promise<string>;
  translate(text: string, targetLanguage: string, signal: AbortSignal): Promise<string>;
  summarize(turns: readonly string[], signal: AbortSignal): Promise<string>;
}

export type ExampleProviders =
  | { readonly mode: 'mock' }
  | {
    readonly mode: 'local';
    readonly ai: LocalAiProvider;
    readonly asr: LocalAsrProvider;
    readonly source?: 'apple';
    readonly speechDisabled?: boolean;
    readonly speechSource?: 'apple';
    readonly availability?: () => Promise<string>;
  };

export async function transcribeG2Pcm(
  provider: LocalAsrProvider,
  pcm: Uint8Array,
  signal: AbortSignal,
  language?: string,
): Promise<string> {
  if (pcm.length === 0) throw new Error('No decoded G2 microphone audio is available.');
  const text = (await provider.transcribe({
    pcm,
    sampleRateHz: 16000,
    channels: 1,
    format: 's16le',
    ...(language ? { language } : {}),
  }, signal)).trim();
  if (text.length === 0) throw new Error('The speech provider returned no transcript.');
  return text;
}

export async function inferenceAvailability(providers: ExampleProviders): Promise<string> {
  if (providers.mode !== 'local' || !providers.availability) return 'available';
  try {
    return await providers.availability();
  } catch {
    return 'Could not check Apple Foundation Models availability.';
  }
}

export async function runInference<T>(
  providers: ExampleProviders | undefined,
  signal: AbortSignal,
  generate: (providers: Extract<ExampleProviders, { mode: 'local' }>) => Promise<T>,
  mock: () => T,
): Promise<{ value: T; fallback?: string }> {
  const checkCancellation = () => {
    if (!signal.aborted) return;
    const error = new Error('Generation cancelled.');
    error.name = 'AbortError';
    throw error;
  };
  checkCancellation();
  if (providers?.mode !== 'local') return { value: mock() };

  const status = await inferenceAvailability(providers);
  checkCancellation();
  if (status !== 'available') return { value: mock(), fallback: status };

  try {
    const value = await generate(providers);
    checkCancellation();
    return { value };
  } catch (error) {
    checkCancellation();
    if (error instanceof HostAppleModelUnavailable
      || (providers.source === 'apple' && error instanceof Error
        && 'code' in error && error.code === 'ERR_MODEL_UNAVAILABLE')) {
      return { value: mock(), fallback: error.message };
    }
    throw error;
  }
}
