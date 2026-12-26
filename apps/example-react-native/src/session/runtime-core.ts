import type { GattTransport } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  type SessionClock,
  CompanionSession,
  type NoSessionFeatures,
  type SessionFeatureOwners,
  type SessionFeaturesOption,
} from '@hyperlapse122/odd-realities-react-native/session';
import type { SessionTarget } from '../connection/target';
import type { EmulatorConfig } from './emulator-config';

interface CompanionRuntimeTransports {
  readonly createHardwareTransport: () => GattTransport;
  readonly createEmulatorTransport: (config: EmulatorConfig) => {
    readonly transport: GattTransport;
    readonly secrets: readonly string[];
  };
  readonly clock?: SessionClock;
}

export type CompanionRuntimeDeps<T extends SessionFeatureOwners<T> = NoSessionFeatures> =
  CompanionRuntimeTransports & SessionFeaturesOption<T>;

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Opens a session on one target. An invalid build override yields a visible config error and never
 * falls back to hardware.
 */
export function createCompanionSession<T extends SessionFeatureOwners<T> = NoSessionFeatures>(
  target: SessionTarget,
  deps: CompanionRuntimeDeps<T>,
): CompanionSession<T> {
  const shared: SessionFeaturesOption<T> & { readonly clock?: SessionClock } = deps;
  if (target.kind === 'invalid') {
    return new CompanionSession({
      ...shared,
      configError: target.message,
    });
  }
  if (target.kind === 'hardware') {
    try {
      const transport = deps.createHardwareTransport();
      return new CompanionSession({
        transport,
        ...shared,
      });
    } catch (error) {
      return new CompanionSession({
        configError: `Bluetooth transport initialization failed: ${errorMessageOf(error)}`,
        ...shared,
      });
    }
  }
  try {
    const created = deps.createEmulatorTransport(target);
    return new CompanionSession({
      transport: created.transport,
      secrets: created.secrets,
      ...shared,
    });
  } catch (error) {
    return new CompanionSession({
      configError: `Emulator transport initialization failed: ${errorMessageOf(error)}`,
      ...shared,
    });
  }
}
