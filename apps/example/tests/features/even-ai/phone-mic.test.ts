import { afterEach, describe, expect, it } from 'vitest';

import { createEvenAudio } from '../../../modules/even-audio/src/even-audio';
import { FakeAudioNative, pcmBase64 } from '../../../modules/even-audio/tests/fake-native';
import { createAiScreenPresenter } from '../../../src/features/even-ai/presenter';
import { OwnerHarness } from './harness';
import { createStubActions } from './presenter-fixture';

const harnesses: OwnerHarness[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.cleanup();
});

function setup(): { native: FakeAudioNative; harness: OwnerHarness } {
  const native = new FakeAudioNative();
  const harness = new OwnerHarness({ audio: createEvenAudio(native, 'ios') });
  harnesses.push(harness);
  return { native, harness };
}

describe('Even AI phone microphone', () => {
  it('sends stopped phone audio through the local presenter action', async () => {
    const native = new FakeAudioNative();
    const recordings: Uint8Array[] = [];
    const harness = new OwnerHarness({
      audio: createEvenAudio(native, 'ios'),
      providers: {
        mode: 'local',
        asr: { transcribe: async ({ pcm }) => {
          recordings.push(pcm);
          return 'Phone question';
        } },
        ai: {
          answer: async (question) => 'Answer to ' + question,
          translate: async () => '',
          summarize: async () => '',
        },
      },
    });
    harnesses.push(harness);
    const presenter = createAiScreenPresenter({
      snapshot: harness.host.getSnapshot(),
      state: harness.state(),
      actions: harness.owner,
      decoderSupported: false,
    });
    expect(harness.state().inferenceMode).toBe('local');
    await presenter.actions.phoneMicStart();
    native.emit('onPcm', { sequence: 0, pcmBase64: pcmBase64([1, 0, 2, 0]) });
    await presenter.actions.askPhoneRecording();
    expect(recordings).toHaveLength(0);
    await presenter.actions.phoneMicStop();
    await presenter.actions.askPhoneRecording();
    expect(recordings).toEqual([Uint8Array.of(1, 0, 2, 0)]);
    expect(harness.state().lastAnswer).toBe('Answer to Phone question');
  });

  it('asks for permission once, captures phone PCM, and keeps it apart from the glasses LC3 stream', async () => {
    const { native, harness } = setup();
    native.permission = 'undetermined';

    await harness.owner.phoneMicStart();
    native.emit('onPcm', { sequence: 0, pcmBase64: pcmBase64([1, 0, 2, 0]) });
    native.emit('onPcm', { sequence: 2, pcmBase64: pcmBase64([3, 0]) });

    expect(native.calls).toEqual(['getPermission', 'requestPermission', 'start']);
    expect(harness.state().phoneMic).toMatchObject({
      status: 'running',
      permission: 'granted',
      error: null,
      chunks: 2,
      pcmBytes: 6,
      sequenceGaps: 1,
    });
    expect(harness.owner.getPhoneMicPcm()).toEqual(new Uint8Array([1, 0, 2, 0, 3, 0]));
    expect(harness.state().mic.pcmBytes).toBe(0);
    expect(harness.owner.getMicStreamSnapshot().pcm.length).toBe(0);

    await harness.owner.phoneMicStop();
    expect(native.running).toBe(false);
    expect(native.listenerCount()).toBe(0);
    expect(harness.state().phoneMic.status).toBe('idle');
  });

  it('reports permission_denied without starting the recorder', async () => {
    const { native, harness } = setup();
    native.permission = 'denied';

    await harness.owner.phoneMicStart();

    expect(native.calls).toEqual(['getPermission']);
    expect(harness.state().phoneMic).toMatchObject({
      status: 'idle',
      permission: 'denied',
      error: { code: 'permission_denied' },
    });
  });

  it('surfaces a native start failure and an interruption as typed errors', async () => {
    const { native, harness } = setup();
    native.startFailure = { code: 'unavailable', message: 'The microphone is held by another app' };
    await harness.owner.phoneMicStart();
    expect(harness.state().phoneMic).toMatchObject({
      status: 'idle',
      error: { code: 'unavailable', message: 'The microphone is held by another app' },
    });
    expect(native.listenerCount()).toBe(0);

    native.startFailure = null;
    await harness.owner.phoneMicStart();
    expect(harness.state().phoneMic.status).toBe('running');
    native.end('interrupted', 'The audio session was interrupted');
    expect(harness.state().phoneMic).toMatchObject({
      status: 'idle',
      error: { code: 'interrupted', message: 'The audio session was interrupted' },
    });
    expect(native.listenerCount()).toBe(0);
  });

  it('rejects a second start while one is running', async () => {
    const { native, harness } = setup();
    await harness.owner.phoneMicStart();
    await harness.owner.phoneMicStart();
    expect(native.calls.filter((call) => call === 'start')).toHaveLength(1);
    expect(harness.state().phoneMic).toMatchObject({ status: 'running', error: { code: 'already_running' } });
  });

  it('releases the recorder when stop lands while the native start is still pending', async () => {
    const { native, harness } = setup();
    const releaseStart = native.holdStart();
    const starting = harness.owner.phoneMicStart();
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.state().phoneMic.status).toBe('starting');

    await harness.owner.phoneMicStop();
    await harness.owner.phoneMicStart();
    expect(harness.state().phoneMic.error?.code).toBe('already_running');
    releaseStart();
    await starting;

    expect(native.running).toBe(false);
    expect(native.calls).toEqual(['getPermission', 'start', 'stop', 'stop']);
    expect(harness.state().phoneMic.status).toBe('idle');
  });

  it('stops capture on dispose and refuses to start afterwards', async () => {
    const { native, harness } = setup();
    await harness.owner.phoneMicStart();
    await harness.owner.dispose();
    expect(native.running).toBe(false);

    await harness.owner.phoneMicStart();
    expect(native.calls.filter((call) => call === 'start')).toHaveLength(1);
  });

  it('presents the phone microphone as available only when EvenAudio is linked', () => {
    const { harness } = setup();
    const linked = createAiScreenPresenter({
      snapshot: harness.host.getSnapshot(),
      state: harness.state(),
      actions: createStubActions(),
      decoderSupported: false,
    });
    expect(linked.capabilities.phoneMicrophone).toEqual({ available: true });
  });
});
