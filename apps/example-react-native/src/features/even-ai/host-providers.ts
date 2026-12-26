import { encodeBase64 } from '@hyperlapse122/odd-realities-react-native/transport';
import { HostAppleModelUnavailable, type ExampleProviders } from '../local-providers';

const HOST = 'http://127.0.0.1:17865';

type HostResponse = Pick<Response, 'ok' | 'status' | 'json'>;
type HostRequest = (url: string, init: RequestInit) => Promise<HostResponse>;

export function createHostProviders(enabled: boolean, post: HostRequest = (url, init) => fetch(url, init)): ExampleProviders {
  if (!enabled) return { mode: 'mock' };

  async function request(path: string, body: object, signal: AbortSignal): Promise<string> {
    let response: HostResponse;
    try {
      response = await post(HOST + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error('Could not reach the local inference bridge on port 17865.');
    }
    if (path === '/generate' && response.status === 503) {
      const result = await response.json().catch(() => null);
      if (result?.code === 'ERR_MODEL_UNAVAILABLE') {
        throw new HostAppleModelUnavailable('The Mac Apple Intelligence model is unavailable.');
      }
    }
    if (!response.ok) throw new Error(`Local inference failed (HTTP ${response.status}).`);
    const result: { text?: unknown } = await response.json();
    if (typeof result.text !== 'string' || result.text.trim() === '') {
      throw new Error('Local inference returned no text.');
    }
    return result.text.trim();
  }

  const generate = (instruction: string, text: string, signal: AbortSignal) =>
    request('/generate', { instruction, text }, signal);

  return {
    mode: 'local',
    ai: {
      answer: (text, signal) => generate('Answer the question concisely.', text, signal),
      translate: (text, language, signal) =>
        generate(`Translate into ${language}. Return only the translation.`, text, signal),
      summarize: (turns, signal) =>
        generate('Summarize this conversation concisely.', turns.join('\n'), signal),
    },
    asr: {
      transcribe: (input, signal) => request('/transcribe', {
        pcm: encodeBase64(input.pcm),
        language: input.language,
      }, signal),
    },
  };
}
