import Constants from 'expo-constants';

import { evenAdbBridge } from '../modules/even-adb-bridge';
import {
  evenBond,
  evenDiscovery,
  createBlePlxTransport,
} from '@hyperlapse122/odd-realities-react-native';
import { evenAudio } from '../modules/even-audio';
import { evenLc3 } from '../modules/even-lc3';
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

export const connectionServices: ConnectionServices = {
  load: () => loadConnectionSelection(Constants.expoConfig?.extra ?? null, () => storage.connection.read()),
  save: (target) => storage.connection.write(encodeUserTarget(target)),
  discovery: evenDiscovery,
  probe: (url, token, signal) => probeEmulatorBridge(url, token, { signal }),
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
