import { describe, expect, it } from 'vitest';

import { createEvenAudio, type PhoneMicEvent } from '../src/even-audio';
import { FakeAudioNative, pcmBase64 } from './fake-native';

describe('EvenAudio JS boundary', () => {
  it('reports unavailable instead of capturing when the native module is missing or the OS is unsupported', async () => {
    for (const audio of [createEvenAudio(null, 'ios'), createEvenAudio(new FakeAudioNative(), 'other')]) {
      expect(audio.isSupported()).toBe(false);
      expect(await audio.start()).toMatchObject({ ok: false, code: 'unavailable' });
      expect(await audio.getPermission()).toMatchObject({ ok: false, code: 'unavailable' });
      expect(await audio.stop()).toEqual({ wasRunning: false });
    }
  });

  it('passes typed permission and start results through', async () => {
    const native = new FakeAudioNative();
    native.permission = 'undetermined';
    native.permissionOnRequest = 'denied';
    const audio = createEvenAudio(native, 'android');
    expect(await audio.getPermission()).toEqual({ ok: true, permission: 'undetermined' });
    expect(await audio.requestPermission()).toEqual({ ok: true, permission: 'denied' });

    native.startFailure = { code: 'permission_denied', message: 'RECORD_AUDIO permission is not granted' };
    expect(await audio.start()).toEqual({
      ok: false,
      code: 'permission_denied',
      message: 'RECORD_AUDIO permission is not granted',
    });
    native.startFailure = null;
    expect(await audio.start()).toEqual({ ok: true });
    expect(await audio.start()).toMatchObject({ ok: false, code: 'already_running' });
    expect(await audio.stop()).toEqual({ wasRunning: true });
  });

  it('turns malformed or throwing native results into unavailable failures', async () => {
    const native = new FakeAudioNative();
    native.start = async () => ({ ok: false, code: 'exploded', message: 'x' });
    native.getPermission = async () => ({ ok: true, permission: 'maybe' });
    native.requestPermission = async () => {
      throw new Error('bridge down');
    };
    const audio = createEvenAudio(native, 'ios');
    expect(await audio.start()).toMatchObject({ ok: false, code: 'unavailable' });
    expect(await audio.getPermission()).toMatchObject({ ok: false, code: 'unavailable' });
    expect(await audio.requestPermission()).toEqual({
      ok: false,
      code: 'unavailable',
      message: 'EvenAudio native call failed: bridge down',
    });
  });

  it('delivers PCM and end events as a typed union and stops after unsubscribe', () => {
    const native = new FakeAudioNative();
    const audio = createEvenAudio(native, 'ios');
    const events: PhoneMicEvent[] = [];
    const unsubscribe = audio.subscribe((event) => events.push(event));

    native.emit('onPcm', { sequence: 0, pcmBase64: pcmBase64([1, 0, 255, 127]) });
    native.emit('onPcm', { sequence: 1, pcmBase64: pcmBase64([1, 2, 3]) });
    native.emit('onEnded', { code: 'interrupted', message: 'The audio session was interrupted' });
    unsubscribe();
    native.emit('onPcm', { sequence: 2, pcmBase64: pcmBase64([0, 0]) });

    expect(events).toEqual([
      { type: 'pcm', sequence: 0, pcm: new Uint8Array([1, 0, 255, 127]) },
      { type: 'ended', code: 'unavailable', message: 'EvenAudio sent a malformed PCM event' },
      { type: 'ended', code: 'interrupted', message: 'The audio session was interrupted' },
    ]);
    expect(native.listenerCount()).toBe(0);
  });
});
