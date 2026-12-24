import { afterEach, expect, it, vi } from 'vitest';

import { createHostProviders } from '../../../src/features/even-ai/host-providers';
import { runInference, transcribeG2Pcm } from '../../../src/features/local-providers';

afterEach(() => { vi.unstubAllGlobals(); });

it('keeps the host bridge opt-in', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect(createHostProviders(false)).toEqual({ mode: 'mock' });
  expect(fetch).not.toHaveBeenCalled();
});

it('passes the original PCM bytes and language to local speech recognition', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ text: '  hello  ' }));
  vi.stubGlobal('fetch', fetch);
  const providers = createHostProviders(true);
  if (providers.mode !== 'local') throw new Error('Local providers unavailable');
  const { signal } = new AbortController();
  const pcm = Uint8Array.of(0, 255, 128, 127);
  expect(await transcribeG2Pcm(providers.asr, pcm, signal, 'en')).toBe('hello');
  expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:17865/transcribe', expect.objectContaining({
    signal,
    method: 'POST',
    body: JSON.stringify({ pcm: 'AP+Afw==', language: 'en' }),
  }));
});

it('reports a busy bridge or empty answer without substituting a mock answer', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ text: '  ' }));
  vi.stubGlobal('fetch', fetch);
  const providers = createHostProviders(true);
  if (providers.mode !== 'local') throw new Error('Local providers unavailable');
  const { signal } = new AbortController();
  await expect(providers.ai.answer('hello', signal)).rejects.toThrow('503');
  await expect(providers.ai.answer('hello', signal)).rejects.toThrow('no text');
});

it('uses a labeled mock only for model unavailability and retries the Mac on the next turn', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ code: 'ERR_MODEL_UNAVAILABLE' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ text: 'Apple answer' }))
    .mockResolvedValueOnce(Response.json({ text: null }, { status: 503 })));
  const providers = createHostProviders(true);
  const { signal } = new AbortController();
  const mock = vi.fn(() => 'demo answer');
  const ask = () => runInference(providers, signal, (local) => local.ai.answer('hello', signal), mock);

  await expect(ask()).resolves.toEqual({
    value: 'demo answer',
    fallback: 'The Mac Apple Intelligence model is unavailable.',
  });
  await expect(ask()).resolves.toEqual({ value: 'Apple answer' });
  await expect(ask()).rejects.toThrow('503');
  expect(mock).toHaveBeenCalledTimes(1);
});

it('honors cancellation even if the host replies that the model is unavailable', async () => {
  const controller = new AbortController();
  vi.stubGlobal('fetch', vi.fn(async () => {
    controller.abort();
    return Response.json({ code: 'ERR_MODEL_UNAVAILABLE' }, { status: 503 });
  }));
  const mock = vi.fn();
  const { signal } = controller;
  await expect(runInference(
    createHostProviders(true), signal, (local) => local.ai.answer('hello', signal), mock,
  )).rejects.toMatchObject({ name: 'AbortError' });
  expect(mock).not.toHaveBeenCalled();
});
