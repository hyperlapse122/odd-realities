import { PermissionsAndroid, Platform, type Permission } from 'react-native';
import Constants from 'expo-constants';

import { evenAdbBridge } from '../modules/even-adb-bridge';
import {
  evenBond,
  evenDiscovery,
  createBlePlxTransport,
} from '@hyperlapse122/odd-realities-react-native';
import { evenAudio } from '../modules/even-audio';
import { evenLc3 } from '@hyperlapse122/odd-realities-lc3';
import { evenNotifications } from '../modules/even-notifications';
import { createAppCompanionSession } from './app-session';
import { probeEmulatorBridge } from './connection/probe';
import type { ConnectionServices } from './connection/services';
import { encodeUserTarget, loadConnectionSelection, type SessionTarget } from './connection/target';
import { createExampleProviders } from './features/even-ai/apple-providers';
import type { AppFeatureOwners } from './features/app-features';
import { createVerifiedFirmwareCache } from './features/health';
import { firmwareCache, readFirmwareFile } from './firmware';
import { createDocumentStorage } from './storage/document-storage';
import { createExpoDocumentFileSystem } from './storage/expo-document-file-system';
import {
  deviceClock,
  type CompanionSession,
} from '@hyperlapse122/odd-realities-react-native/session';
import { EmulatorGattTransport } from './transport/emulator-gatt-transport';

// Shared by every session, so a remounted session's writes queue behind the previous session's on the same file.
const storage = createDocumentStorage(createExpoDocumentFileSystem());

async function allowBridgeAccess() {
  if (Platform.OS !== 'android' || Platform.Version < 37) return true;
  const permission = 'android.permission.ACCESS_LOCAL_NETWORK' as Permission;
  return await PermissionsAndroid.check(permission)
    || await PermissionsAndroid.request(permission) === PermissionsAndroid.RESULTS.GRANTED;
}

export const connectionServices: ConnectionServices = {
  async load() {
    const selection = await loadConnectionSelection(Constants.expoConfig?.extra ?? null, () => storage.connection.read());
    if (selection.target.kind === 'emulator' && !await allowBridgeAccess()) {
      if (selection.locked) return { locked: true, target: { kind: 'invalid', message: 'Local network access is required for the configured emulator.' } };
      return { locked: false, target: { kind: 'hardware' } };
    }
    return selection;
  },
  save: (target) => storage.connection.write(encodeUserTarget(target)),
  discovery: evenDiscovery,
  async probe(url, token, signal) {
    if (!await allowBridgeAccess()) return { ok: false, message: 'Allow local network access to connect to the emulator.' };
    return probeEmulatorBridge(url, token, { signal });
  },
};

export function createAppSession(target: SessionTarget): CompanionSession<AppFeatureOwners> {
  return createAppCompanionSession(target, {
    providers: createExampleProviders(
      process.env.EXPO_PUBLIC_EVEN_INFERENCE,
      process.env.EXPO_PUBLIC_EVEN_LOCAL_INFERENCE,
      process.env.EXPO_PUBLIC_EVEN_SPEECH,
    ),
    lc3: evenLc3,
    audio: evenAudio,
    firmwareCache: createVerifiedFirmwareCache(firmwareCache, readFirmwareFile),
    storage,
    notifications: evenNotifications,
    adbBridge: evenAdbBridge,
    unbond: (address) => evenBond.unbond(address),
    createHardwareTransport: () => createBlePlxTransport(),
    createEmulatorTransport: (config) => ({
      transport: new EmulatorGattTransport({
        url: config.url,
        token: config.token,
        clock: deviceClock,
      }),
      secrets: [config.token],
    }),
  });
}
