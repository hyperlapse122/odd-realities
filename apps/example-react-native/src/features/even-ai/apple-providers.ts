import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';

import { encodeBase64 } from '@hyperlapse122/odd-realities-react-native/transport';
import type { ExampleProviders, LocalAsrProvider } from '../local-providers';
import { createHostProviders } from './host-providers';

type Operation = 'answer' | 'translate' | 'summarize';

interface NativeModel {
  availability(): Promise<string>;
  generate(id: string, operation: Operation, text: string, language: string): Promise<string>;
  cancel(id: string): Promise<void>;
}

let nextRequestId = 0;

interface NativeSpeech {
  transcribe(id: string, audio: string, language: string): Promise<string>;
  cancel(id: string): Promise<void>;
}

function createAppleSpeech(): LocalAsrProvider {
  const native = Platform.OS === 'ios'
    ? requireOptionalNativeModule<NativeSpeech>('EvenAppleSpeech')
    : null;
  return {
    async transcribe(input, signal) {
      const cancelled = new Error('Transcription cancelled.');
      cancelled.name = 'AbortError';
      if (signal.aborted) throw cancelled;
      if (!native) throw new Error('Apple Speech requires a native iOS Example build.');
      const id = String(++nextRequestId);
      const cancel = () => { void native.cancel(id).catch(() => {}); };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const text = await native.transcribe(id, encodeBase64(input.pcm), input.language ?? '');
        if (signal.aborted) throw cancelled;
        return text;
      } catch (error) {
        if (signal.aborted) throw cancelled;
        throw error;
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
  };
}

export function createAppleProviders(speechMode?: string): ExampleProviders {
  const native = Platform.OS === 'ios'
    ? requireOptionalNativeModule<NativeModel>('EvenFoundationModels')
    : null;
  const useAppleSpeech = speechMode === 'apple';
  const speech = speechMode === 'host' ? createHostProviders(true) : null;
  const unavailable = Platform.OS === 'ios'
    ? 'Rebuild the iOS Example app to include Apple Foundation Models.'
    : 'Apple Foundation Models is available only on supported iOS devices.';

  async function generate(operation: Operation, text: string, signal: AbortSignal, language = '') {
    const cancelled = new Error('Generation cancelled.');
    cancelled.name = 'AbortError';
    if (signal.aborted) throw cancelled;
    if (!native) throw new Error(unavailable);
    const id = String(++nextRequestId);
    const cancel = () => { void native.cancel(id).catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const result = (await native.generate(id, operation, text, language)).trim();
      if (signal.aborted) throw cancelled;
      if (!result) throw new Error('Apple Foundation Models returned no text.');
      return result;
    } catch (error) {
      if (signal.aborted) throw cancelled;
      throw error;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  return {
    mode: 'local',
    source: 'apple',
    speechDisabled: speech === null && !useAppleSpeech,
    ...(useAppleSpeech ? { speechSource: 'apple' as const } : {}),
    availability: () => native?.availability() ?? Promise.resolve(unavailable),
    ai: {
      answer: (text, signal) => generate('answer', text, signal),
      translate: (text, language, signal) => generate('translate', text, signal, language),
      summarize: (turns, signal) => generate('summarize', turns.join('\n'), signal),
    },
    asr: useAppleSpeech ? createAppleSpeech() : speech?.mode === 'local' ? speech.asr : {
      async transcribe() {
        throw new Error('Voice transcription is off. Select Apple or host speech separately to use recordings.');
      },
    },
  };
}

export function createExampleProviders(
  inference?: string,
  legacyHost?: string,
  speech?: string,
): ExampleProviders {
  if (inference === 'host' || (inference === undefined && legacyHost === '1')) {
    return createHostProviders(true);
  }
  if (inference === 'apple' || (inference === undefined && Platform.OS === 'ios')) {
    return createAppleProviders(speech ?? 'apple');
  }
  return { mode: 'mock' };
}
