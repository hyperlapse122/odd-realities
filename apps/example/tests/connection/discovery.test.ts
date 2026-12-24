import { describe, expect, it } from 'vitest';

import {
  createEvenDiscovery,
  type DiscoveryEvent,
  type EvenDiscoveryEventName,
  type EvenDiscoveryNativeModule,
} from '@hyperlapse122/odd-realities-react-native/transport';
import { EMULATOR_SERVICE_TYPE, INITIAL_DISCOVERY, reduceDiscovery, type DiscoveryState } from '../../src/connection/discovery';

class FakeDiscoveryModule implements EvenDiscoveryNativeModule {
  readonly listeners = new Map<EvenDiscoveryEventName, Set<(event: unknown) => void>>();
  readonly started: string[] = [];
  stops = 0;

  async start(serviceType: string): Promise<void> {
    this.started.push(serviceType);
  }

  async stop(): Promise<void> {
    this.stops += 1;
  }

  addListener(eventName: EvenDiscoveryEventName, listener: (event: unknown) => void) {
    const set = this.listeners.get(eventName) ?? new Set();
    set.add(listener);
    this.listeners.set(eventName, set);
    return { remove: () => set.delete(listener) };
  }

  emit(eventName: EvenDiscoveryEventName, payload: unknown): void {
    for (const listener of this.listeners.get(eventName) ?? []) listener(payload);
  }
}

const TXT = { v: '1', path: '/', backend: 'renode', fw: '1', peers: 'g2_r,g2_l,r1', auth: 'code' };

function browse(native: FakeDiscoveryModule) {
  let state: DiscoveryState = INITIAL_DISCOVERY;
  const stop = createEvenDiscovery(native).browse(EMULATOR_SERVICE_TYPE, (event: DiscoveryEvent) => {
    state = reduceDiscovery(state, event);
  });
  return { stop, state: () => state };
}

describe('emulator discovery', () => {
  it('lists a found bridge with its URL from TXT', () => {
    const native = new FakeDiscoveryModule();
    const run = browse(native);
    expect(native.started).toEqual(['_even-emu._tcp']);

    native.emit('onFound', { id: 'Even Emulator (studio)', host: '192.168.1.20', port: 47811, txt: TXT });
    expect(run.state().emulators).toEqual([
      {
        id: 'Even Emulator (studio)',
        url: 'ws://192.168.1.20:47811/',
      },
    ]);
  });

  it('replaces a re-resolved bridge in its row, drops a lost one, and brackets an IPv6 host with its zone', () => {
    const native = new FakeDiscoveryModule();
    const run = browse(native);
    native.emit('onFound', { id: 'a', host: '10.0.0.2', port: 1, txt: TXT });
    native.emit('onFound', { id: 'b', host: 'fe80::2%en0', port: 2, txt: TXT });
    native.emit('onFound', { id: 'a', host: '10.0.0.3', port: 1, txt: TXT });
    expect(run.state().emulators.map((emulator) => emulator.url)).toEqual(['ws://10.0.0.3:1/', 'ws://[fe80::2%25en0]:2/']);

    native.emit('onLost', { id: 'b' });
    expect(run.state().emulators.map((emulator) => emulator.id)).toEqual(['a']);
  });

  it('ignores services that do not follow TXT contract version 1 and malformed native payloads', () => {
    const native = new FakeDiscoveryModule();
    const run = browse(native);
    native.emit('onFound', { id: 'v2', host: 'h', port: 1, txt: { ...TXT, v: '2' } });
    native.emit('onFound', { id: 'qemu', host: 'h', port: 1, txt: { ...TXT, backend: 'qemu' } });
    native.emit('onFound', { id: 'nofw', host: 'h', port: 1, txt: { ...TXT, fw: 'yes' } });
    native.emit('onFound', { id: 'idle', host: 'h', port: 1, txt: { ...TXT, fw: '0' } });
    native.emit('onFound', { id: 'port', host: 'h', port: 0, txt: TXT });
    native.emit('onFound', { id: 'invalid', host: 'host@other', port: 1, txt: TXT });
    native.emit('onFound', { id: 'zones', host: 'fe80::2%en0%extra', port: 1, txt: TXT });
    native.emit('onFound', 'garbage');
    expect(run.state().emulators).toEqual([]);
  });

  it('clears a reported error once the browse runs or finds a bridge', () => {
    const native = new FakeDiscoveryModule();
    const run = browse(native);
    native.emit('onError', { message: 'waiting: NoAuth' });
    native.emit('onReady', {});
    expect(run.state().error).toBeNull();

    native.emit('onError', { message: 'waiting: NoAuth' });
    native.emit('onFound', { id: 'a', host: '10.0.0.2', port: 1, txt: TXT });
    expect(run.state()).toMatchObject({ error: null, emulators: [{ id: 'a' }] });
  });

  it('reports native errors and stops delivering events once stopped', () => {
    const native = new FakeDiscoveryModule();
    const run = browse(native);
    native.emit('onError', { message: 'NoAuth' });
    expect(run.state().error).toBe('NoAuth');

    run.stop();
    run.stop();
    expect(native.stops).toBe(1);
    native.emit('onFound', { id: 'late', host: 'h', port: 1, txt: TXT });
    expect(run.state().emulators).toEqual([]);
  });

  it('reports discovery as unavailable when the native module is missing', () => {
    const events: DiscoveryEvent[] = [];
    const discovery = createEvenDiscovery(null);
    discovery.browse(EMULATOR_SERVICE_TYPE, (event) => events.push(event));
    expect(events).toEqual([{ type: 'error', message: 'Discovery is not available in this build' }]);
  });
});
