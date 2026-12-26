import {
  type CompanionSnapshot,
  type SessionHost,
  featureState,
  withFeatureState,
} from '@hyperlapse122/odd-realities-react-native/session';
import {
  idleFirmwareState,
  type FirmwareState,
} from './firmware/types';
import type {
  HealthFirmwareFeatureState,
  HealthState,
} from './types';

export function idleHealthState(): HealthState {
  return {
    key: {
      status: null,
      uuid: null,
      prefixByte: null,
      source: null,
      applied: null,
      localActive: false,
      preview: null,
      stateText: 'Idle',
      lastUpdatedMs: null,
    },
    config: {
      config1Hex: null,
      config1Text: null,
      config2Hex: null,
      config2Text: null,
      healthSettingsTime: null,
      healthEnable: null,
      swType: null,
      swStatus: null,
    },
    binding: {
      status: 'idle',
      detail: 'Not requested',
      updatedAtMs: null,
    },
    healthFrames: [],
    rawCount: 0,
    rawExportReady: false,
    readyJsonReady: false,
    readyJsonUpdatedAtMs: null,
    localHealth: null,
    healthSyncText: 'Local health not initialized',
    lastUpdatedMs: null,
    operations: {},
    storageError: null,
  };
}

export function initialHealthFirmwareState(): HealthFirmwareFeatureState {
  return {
    health: idleHealthState(),
    firmware: idleFirmwareState(),
  };
}

export function healthFirmwareStateOf(snapshot: CompanionSnapshot): HealthFirmwareFeatureState | null {
  return featureState<HealthFirmwareFeatureState>(snapshot, 'health-firmware');
}

export function updateHealthFirmwareState(
  host: SessionHost,
  updater: (current: HealthFirmwareFeatureState) => HealthFirmwareFeatureState,
): void {
  host.apply((snapshot) => {
    const current = healthFirmwareStateOf(snapshot) ?? initialHealthFirmwareState();
    const next = updater(current);
    return withFeatureState(snapshot, 'health-firmware', next);
  });
}

export function patchHealthState(
  host: SessionHost,
  updater: (health: HealthState) => HealthState,
): void {
  updateHealthFirmwareState(host, (current) => ({
    ...current,
    health: updater(current.health),
  }));
}

export function patchFirmwareState(
  host: SessionHost,
  updater: (firmware: FirmwareState) => FirmwareState,
): void {
  updateHealthFirmwareState(host, (current) => ({
    ...current,
    firmware: updater(current.firmware),
  }));
}

export function withOperation(
  operations: Readonly<Record<string, import('./types').HealthOperationState>>,
  id: string,
  status: import('./types').HealthOperationStatus,
  error: string | null = null,
): Readonly<Record<string, import('./types').HealthOperationState>> {
  return { ...operations, [id]: { status, error } };
}
