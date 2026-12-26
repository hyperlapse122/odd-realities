import type { UnbondResult } from '@hyperlapse122/odd-realities-react-native/transport';
import { createAppFeatureFactories, type AppFeatureDeps, type AppFeatureOwners } from './features/app-features';
import type { ToolsSessionControl } from './features/tools/core';
import type { CompanionSession } from '@hyperlapse122/odd-realities-react-native/session';
import type { SessionTarget } from './connection/target';
import { createCompanionSession, type CompanionRuntimeDeps } from './session/runtime-core';

export type AppSessionDeps =
  & Omit<CompanionRuntimeDeps<AppFeatureOwners>, 'features'>
  & Omit<AppFeatureDeps, 'sessionControl'>
  & { readonly unbond: ((address: string) => Promise<UnbondResult>) | null };

/**
 * Builds the app session with every feature owner, hands Tools the session's own
 * connect/disconnect/auth controls, and starts loading Tools state.
 */
export function createAppCompanionSession(target: SessionTarget, deps: AppSessionDeps): CompanionSession<AppFeatureOwners> {
  let session: CompanionSession<AppFeatureOwners> | null = null;
  const current = (): CompanionSession<AppFeatureOwners> => {
    if (session === null) throw new Error('Session controls were used while the session was being built');
    return session;
  };
  const sessionControl: ToolsSessionControl = {
    disconnect: (role) => current().disconnect(role),
    startScan: () => current().startScan(),
    stopScan: () => current().stopScan(),
    connect: (role, device) => current().connectToDevice(role, device),
    retryG2Auth: () => current().retryG2Auth(),
    observeTraffic: (listener) => current().observeTraffic(listener),
    ...(deps.unbond !== null ? { unbond: deps.unbond } : {}),
  };
  session = createCompanionSession(target, {
    createHardwareTransport: deps.createHardwareTransport,
    createEmulatorTransport: deps.createEmulatorTransport,
    clock: deps.clock,
    features: createAppFeatureFactories({
      lc3: deps.lc3,
      audio: deps.audio,
      providers: deps.providers ?? { mode: 'mock' },
      firmwareCache: deps.firmwareCache,
      storage: deps.storage,
      notifications: deps.notifications ?? null,
      adbBridge: deps.adbBridge ?? null,
      sessionControl,
    }),
  });
  void session.featureOwners.tools.load();
  return session;
}
