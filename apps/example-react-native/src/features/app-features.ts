import type { ExampleProviders } from './local-providers';
import type { EvenAdbBridgeApi } from '../../modules/even-adb-bridge/src/even-adb-bridge';
import { createEvenAudio, type EvenAudioApi } from '../../modules/even-audio/src/even-audio';
import type { EvenLc3Api } from '@hyperlapse122/odd-realities-lc3/pure';
import {
  type SessionHost,
  type SessionFeatureFactories,
  failOutcome,
  featureState,
} from '@hyperlapse122/odd-realities-react-native/session';
import type { EvenAiState } from './even-ai/model';
import { EvenAiOwner } from './even-ai/owner';
import { G2AppsOwner } from './g2-apps/owner';
import type { AppStorage } from '../storage/document-storage';
import {
  createHealthFirmwareFeature,
  type FirmwareCachePort,
  type FirmwareTransportPort,
  type HealthFirmwareFeature,
} from './health';
import type { NotificationCapabilityPort, ToolsSessionControl } from './tools/core';
import { createToolsSettingsFeature, type ToolsSettingsFeature } from './tools/feature';

/** Every feature the app session hosts, reachable as `session.featureOwners.<name>`. */
export interface AppFeatureOwners {
  readonly ai: EvenAiOwner;
  readonly apps: G2AppsOwner;
  readonly tools: ToolsSettingsFeature;
  readonly health: HealthFirmwareFeature;
}

export interface AppFeatureDeps {
  readonly lc3: EvenLc3Api;
  readonly audio?: EvenAudioApi;
  readonly providers?: ExampleProviders;
  readonly firmwareCache: FirmwareCachePort;
  readonly storage: AppStorage;
  readonly notifications?: NotificationCapabilityPort | null;
  readonly adbBridge?: EvenAdbBridgeApi | null;
  readonly sessionControl?: ToolsSessionControl | null;
}

const UNAVAILABLE_FIRMWARE_TRANSPORT: FirmwareTransportPort = {
  connectFirmware: async () =>
    failOutcome('firmware_transport_unavailable', 'The session has no GATT transport for firmware updates'),
};

export function createAppFeatureFactories(deps: AppFeatureDeps): SessionFeatureFactories<AppFeatureOwners> {
  const providers = deps.providers ?? { mode: 'mock' };
  const aiByHost = new WeakMap<SessionHost, EvenAiOwner>();
  return {
    ai: ({ host, g2Link }) => {
      const ai = new EvenAiOwner(host, g2Link, { decoder: deps.lc3, audio: deps.audio ?? createEvenAudio(null, 'other'), providers });
      aiByHost.set(host, ai);
      return ai;
    },
    apps: ({ host, g2Link }) => new G2AppsOwner(host, g2Link, {
      store: deps.storage.g2Apps,
      providers,
      captureG2Pcm: (signal) => {
        const ai = aiByHost.get(host);
        if (ai === undefined) return Promise.reject(new Error('G2 microphone owner is unavailable.'));
        return ai.captureG2Pcm(signal);
      },
    }),
    tools: ({ host, g2Link, r1Link }) =>
      createToolsSettingsFeature({
        host,
        g2Link,
        r1Link,
        storage: deps.storage.tools,
        notifications: deps.notifications ?? null,
        adbBridge: deps.adbBridge ?? null,
        sessionControl: deps.sessionControl ?? null,
        isEvenAiActive: () => featureState<EvenAiState>(host.getSnapshot(), 'ai')?.active === true,
      }),
    health: ({ host, r1Link, transport, releaseRole }) =>
      createHealthFirmwareFeature(host, r1Link, {
        storage: deps.storage.health,
        firmware: {
          releaseSessionRole: releaseRole,
          transport: transport ?? UNAVAILABLE_FIRMWARE_TRANSPORT,
          cache: deps.firmwareCache,
        },
      }),
  };
}
