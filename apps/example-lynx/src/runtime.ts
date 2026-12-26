import { hostInference } from './shared/inference';
import { createHostProviders } from './shared/src/features/even-ai/host-providers';
import { createLynxTransport } from '@hyperlapse122/odd-realities-lynx';
import { EmulatorGattTransport } from '@hyperlapse122/odd-realities-lynx/emulator';
import { deviceClock } from '@hyperlapse122/odd-realities-lynx/session';
import { createAppCompanionSession } from './shared/src/app-session';
import { encodeUserTarget, loadConnectionSelection, type SessionTarget } from './shared/src/connection/target';
import { probeEmulatorBridge } from './shared/src/connection/probe';
import type { ConnectionServices } from './shared/src/connection/services';
import { createPorts } from './ports';
import { createAudioPorts } from './audio';
import { makeDiscovery } from './discovery';
import { emulatorSocket } from './emulator-socket';
import { setPlatform } from './primitives';
import { createAdbBridge } from './adb';
import { createNotifications } from './notifications';

export async function createRuntime() {
  const ports = await createPorts();
  const os = NativeModules.ExampleSocket.settings ? 'ios' : 'android';
  setPlatform(os);
  let props = lynx.__globalProps as { emulatorUrl?: string; emulatorToken?: string };
  if (os === 'ios') {
    props = JSON.parse(await new Promise<string>(resolve => NativeModules.ExampleSocket.settings(resolve)));
  }
  const extra = props?.emulatorUrl || props?.emulatorToken
    ? { evenEmulator: { url: props.emulatorUrl, token: props.emulatorToken } } : null;
  const services: ConnectionServices = {
    load: () => loadConnectionSelection(extra, () => ports.storage.connection.read()),
    save: target => ports.storage.connection.write(encodeUserTarget(target)),
    discovery: makeDiscovery(),
    probe: (url, token, signal) => probeEmulatorBridge(url, token, { signal, webSocketFactory: emulatorSocket }),
  };
  async function open(target: SessionTarget) {
    const hardware = target.kind === 'hardware' ? await createLynxTransport(NativeModules.OddBle) : null;
    return createAppCompanionSession(target, {
      ...ports, ...createAudioPorts(os),
      providers: createHostProviders(hostInference, (url, init) => new Promise((resolve, reject) => {
        const abort = () => reject(new Error('Local inference cancelled'));
        if (init.signal?.aborted) return abort();
        init.signal?.addEventListener('abort', abort, { once: true });
        NativeModules.ExampleSocket.infer(new URL(url).pathname, init.body, (response: string) => {
          const status = Number(response.slice(0, 3));
          const text = response.slice(3);
          init.signal?.removeEventListener('abort', abort);
          if (!status) return reject(new Error('Local inference unavailable'));
          resolve({ status, ok: status >= 200 && status < 300, json: async () => JSON.parse(text) });
        });
      })),
      notifications: createNotifications(os),
      adbBridge: createAdbBridge(os),
      unbond: hardware && os === 'android' ? async address => {
        const result = await hardware.unbond({ address, id: address, role: 'r1', name: '', rssi: null });
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      } : null,
      createHardwareTransport() {
        if (!hardware) throw new Error('Bluetooth transport was not initialized.');
        return hardware;
      },
      createEmulatorTransport: config => ({
        transport: new EmulatorGattTransport({ ...config, clock: deviceClock, webSocketFactory: emulatorSocket }),
        secrets: [config.token],
      }),
    });
  }
  return { services, open };
}
