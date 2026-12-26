import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createAppleProviders, createExampleProviders } from '../../../src/features/even-ai/apple-providers';

import { runInference } from '../../../src/features/local-providers';

const { native, loadNative, platform } = vi.hoisted(() => ({
  native: {
    availability: vi.fn(),
    generate: vi.fn(),
    transcribe: vi.fn(),
    cancel: vi.fn(),
  },
  loadNative: vi.fn(),
  platform: { OS: 'ios' },
}));

vi.mock('expo-modules-core', () => ({ requireOptionalNativeModule: loadNative }));
vi.mock('react-native', () => ({ Platform: platform }));

function apple(speechMode?: string) {
  const providers = createAppleProviders(speechMode);
  if (providers.mode !== 'local') throw new Error('Expected local providers');
  return providers;
}

beforeEach(() => {
  vi.resetAllMocks();
  platform.OS = 'ios';
  loadNative.mockReturnValue(native);
  native.generate.mockResolvedValue(' result ');
  native.cancel.mockResolvedValue(undefined);
});

describe('Apple inference provider', () => {
  it('routes all generation operations to the native model', async () => {
    const providers = apple();
    const { signal } = new AbortController();

    await expect(providers.ai.answer('question', signal)).resolves.toBe('result');
    await providers.ai.translate('text', 'ja', signal);
    await providers.ai.summarize(['one', 'two'], signal);

    expect(native.generate.mock.calls.map(([, ...args]) => args)).toEqual([
      ['answer', 'question', ''],
      ['translate', 'text', 'ja'],
      ['summarize', 'one\ntwo', ''],
    ]);
  });

  it('cancels the corresponding native request and discards a late result', async () => {
    const providers = apple();
    const controller = new AbortController();
    const result = providers.ai.answer('question', controller.signal);
    controller.abort();

    await expect(result).rejects.toHaveProperty('name', 'AbortError');
    expect(native.cancel).toHaveBeenCalledWith(native.generate.mock.calls[0]?.[0]);
    await expect(providers.ai.answer('second', controller.signal)).rejects.toHaveProperty('name', 'AbortError');
    expect(native.generate).toHaveBeenCalledTimes(1);
  });

  it('reports a missing module and keeps speech off by default', async () => {
    loadNative.mockReturnValue(null);
    const providers = apple();
    const { signal } = new AbortController();

    await expect(providers.availability?.()).resolves.toMatch(/rebuild/i);
    await expect(providers.ai.answer('question', signal)).rejects.toThrow(/rebuild/i);
    await expect(providers.asr.transcribe({
      pcm: new Uint8Array([0, 0]),
      sampleRateHz: 16000,
      channels: 1,
      format: 's16le',
    }, signal)).rejects.toThrow(/transcription is off/i);
    expect(native.generate).not.toHaveBeenCalled();
    expect(apple('host').speechDisabled).toBe(false);
  });
});

describe('Apple Speech provider', () => {
  const input = {
    pcm: new Uint8Array([1, 2]),
    sampleRateHz: 16000,
    channels: 1,
    format: 's16le',
    language: 'en-US',
  } as const;

  it('passes PCM and locale to Apple Speech and surfaces recognition errors', async () => {
    const providers = apple('apple');
    const { signal } = new AbortController();
    native.transcribe.mockResolvedValueOnce('transcript').mockRejectedValueOnce(new Error('Permission denied'));

    expect(providers.speechDisabled).toBe(false);
    expect(providers.speechSource).toBe('apple');
    expect(loadNative).toHaveBeenCalledWith('EvenAppleSpeech');
    await expect(providers.asr.transcribe(input, signal)).resolves.toBe('transcript');
    expect(native.transcribe).toHaveBeenCalledWith(expect.any(String), 'AQI=', 'en-US');
    await expect(providers.asr.transcribe(input, signal)).rejects.toThrow('Permission denied');
  });

  it('cancels the native speech request and discards a late result', async () => {
    native.transcribe.mockResolvedValue('late transcript');
    const controller = new AbortController();
    const result = apple('apple').asr.transcribe(input, controller.signal);
    controller.abort();

    await expect(result).rejects.toHaveProperty('name', 'AbortError');
    expect(native.cancel).toHaveBeenCalledWith(native.transcribe.mock.calls[0]?.[0]);
  });
});

describe('Example provider routing', () => {
  it('defaults to Apple inference and speech on iOS and mock on Android', () => {
    expect(createExampleProviders()).toMatchObject({ source: 'apple', speechSource: 'apple' });
    platform.OS = 'android';
    expect(createExampleProviders()).toEqual({ mode: 'mock' });
  });

  it('honors explicit mock, host, and disabled speech settings', () => {
    expect(createExampleProviders('mock', '1')).toEqual({ mode: 'mock' });
    expect(createExampleProviders('host')).toMatchObject({ mode: 'local' });
    expect(createExampleProviders(undefined, '1')).toMatchObject({ mode: 'local' });
    expect(createExampleProviders('apple', '1', 'off')).toMatchObject({ source: 'apple', speechDisabled: true });
  });
});

describe('Apple model fallback', () => {
  const run = (signal = new AbortController().signal, mock = vi.fn(() => 'demo')) =>
    runInference(apple(), signal, (local) => local.ai.answer('question', signal), mock);

  it('uses the mock until the model becomes available', async () => {
    native.availability.mockResolvedValueOnce('Model preparing').mockResolvedValueOnce('available');
    await expect(run()).resolves.toEqual({ value: 'demo', fallback: 'Model preparing' });
    expect(native.generate).not.toHaveBeenCalled();
    await expect(run()).resolves.toEqual({ value: 'result' });
  });

  it('falls back when availability changes during generation', async () => {
    native.availability.mockResolvedValue('available');
    native.generate.mockRejectedValue(Object.assign(new Error('Model offline'), { code: 'ERR_MODEL_UNAVAILABLE' }));
    await expect(run()).resolves.toEqual({ value: 'demo', fallback: 'Model offline' });
  });

  it('propagates other generation failures', async () => {
    native.availability.mockResolvedValue('available');
    native.generate.mockRejectedValue(new Error('Generation failed'));
    await expect(run()).rejects.toThrow('Generation failed');
  });

  it('skips the fallback when cancelled during the availability check', async () => {
    native.availability.mockResolvedValue('Model offline');
    const controller = new AbortController();
    const mock = vi.fn(() => 'demo');
    const pending = run(controller.signal, mock);
    controller.abort();
    await expect(pending).rejects.toHaveProperty('name', 'AbortError');
    expect(mock).not.toHaveBeenCalled();
  });
});
