import {
  type G2FeatureMessage,
  type R1FeatureMessage,
  type SessionFeatureOwner,
  type R1Link,
  type SessionHost,
} from '@hyperlapse122/odd-realities-react-native/session';
import {
  GoMoreRawRepository,
  type TextFileStorage,
} from './raw-storage';
import { R1HealthOwner } from './health-owner';
import type {
  HealthFirmwareActions,
  R1CentralDelegate,
} from './types';
import {
  createFirmwareFeature,
  type FirmwareFeature,
  type FirmwareFeatureDeps,
} from './firmware/owners';

export interface HealthFirmwareFeatureOptions {
  readonly storage: TextFileStorage;
  readonly repository?: GoMoreRawRepository;
  readonly r1Delegate?: R1CentralDelegate;
  readonly deviceSeed?: {
    readonly serial?: string | null;
  };
  readonly firmware: FirmwareFeatureDeps;
}

/** Health plus firmware as one session feature: R1 input goes to health and DFU, G2 input to OTA. */
export interface HealthFirmwareFeature extends SessionFeatureOwner {
  readonly health: R1HealthOwner;
  readonly firmware: FirmwareFeature;
  readonly actions: HealthFirmwareActions;
  handleG2Message(message: G2FeatureMessage): void;
  handleR1Message(message: R1FeatureMessage): void;
  onR1Ready(): Promise<void>;
  dispose(): Promise<void>;
}

export function createHealthFirmwareFeature(
  host: SessionHost,
  r1Link: R1Link,
  options: HealthFirmwareFeatureOptions,
): HealthFirmwareFeature {
  const health = new R1HealthOwner(host, {
    r1Link,
    storage: options.storage,
    ...(options.repository !== undefined ? { repository: options.repository } : {}),
    ...(options.r1Delegate !== undefined ? { r1Delegate: options.r1Delegate } : {}),
    ...(options.deviceSeed !== undefined ? { deviceSeed: options.deviceSeed } : {}),
  });
  const firmware = createFirmwareFeature(host, options.firmware);

  const actions: HealthFirmwareActions = {
    retryR1Pair: () => health.retryPair(),
    syncR1Time: () => health.syncTime(),
    readR1Config: () => health.readR1Config(),
    requestGoMoreStatus: () => health.requestGoMoreStatus(),
    activateLocalGoMore: () => health.activateLocalGoMore(),
    setManualGoMorePkey: (pkey: string) => health.setManualGoMorePkey(pkey),
    bindG2ToR1: () => health.bindG2ToR1(),
    retryG2RingBind: (sendRingInfo) => health.retryG2RingBind(sendRingInfo),
    requestDailyHealth: () => health.requestDailyHealth(),
    requestModuleHistory: () => health.requestModuleHistory(),
    startHeartRateTest: () => health.startHeartRateTest(),
    stopHeartRateTest: () => health.stopHeartRateTest(),
    startHrvTest: () => health.startHrvTest(),
    startSpo2Test: () => health.startSpo2Test(),
    startVivoTest: () => health.startVivoTest(),
    forceAwakeSleep: () => health.forceAwakeSleep(),
    startSport: () => health.startSport(),
    stopSport: () => health.stopSport(),
    analyzeRawHealth: () => health.analyzeRawHealth(),
    exportReadyJson: () => health.exportReadyJson(),
    exportRawTsv: () => health.exportRawTsv(),
    clearRawTsv: () => health.clearRawTsv(),
    refreshLocalHealth: () => health.refreshLocalHealth(),
    startG2Ota: (side, address) => firmware.startG2Ota(side, address),
    cancelG2Ota: () => firmware.cancelG2Ota(),
    startR1Dfu: (address) => firmware.startR1Dfu(address),
    cancelR1Dfu: () => firmware.cancelR1Dfu(),
    resetFirmwareState: () => firmware.resetFirmwareState(),
    disposeHealthFirmware: async () => {
      health.cancelAllWaiters('disposed', 'Health firmware feature disposed');
      await Promise.all([health.dispose(), firmware.dispose()]);
    },
  };

  const owners = [health, firmware.r1Owner, firmware.g2Owner];
  return {
    health,
    firmware,
    actions,
    handleG2Message: (message) => firmware.g2Owner.handleG2Message(message),
    handleR1Message: (message) => {
      health.handleR1Message(message);
      firmware.r1Owner.handleR1Message(message);
    },
    onG2VersionReadback: (device, left, right) => firmware.g2Owner.onG2VersionReadback(device, left, right),
    onR1Ready: () => health.onR1Connected(),
    cancelWaitersForRole: (role, code, message) => {
      for (const owner of owners) owner.cancelWaitersForRole(role, code, message);
    },
    cancelAllWaiters: (code, message) => {
      for (const owner of owners) owner.cancelAllWaiters(code, message);
    },
    dispose: async () => {
      health.cancelAllWaiters('disposed', 'Health firmware feature disposed');
      await Promise.all([health.dispose(), firmware.dispose()]);
    },
  };
}

export * from './types';
export * from './state';
export * from './raw-storage';
export * from './frame-parser';
export * from '@hyperlapse122/odd-realities-react-native/session';
export * from './health-owner';
export * from './presenters';
export * from './firmware/types';
export * from './firmware/transport';
export * from './firmware/r1-init-packet';
export * from './firmware/verify';
export * from './firmware/cache';
export * from './firmware/g2-ota';
export * from './firmware/r1-dfu';
export * from './firmware/owners';
