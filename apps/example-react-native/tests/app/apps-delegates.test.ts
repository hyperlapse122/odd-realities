import { describe, expect, it } from 'vitest';

import type { AppFeatureOwners } from '../../src/features/app-features';
import { createAppsDelegatedActions } from '../../src/features/apps-delegates';
import type { G2AppsExternalActions } from '../../src/features/g2-apps/presenter';

/** Owners whose every action records `<owner>.<method>(args)` and calls any callback argument. */
function recordingOwners(calls: string[]): AppFeatureOwners {
  const recorder = (owner: string) => new Proxy({}, {
    get: (_target, method) => async (...args: unknown[]) => {
      calls.push(`${owner}.${String(method)}(${args.map((arg) => typeof arg === 'function' ? 'fn' : JSON.stringify(arg)).join(', ')})`);
      for (const arg of args) if (typeof arg === 'function') await arg();
    },
  });
  return { health: { actions: recorder('health') }, tools: { actions: recorder('tools') } } as unknown as AppFeatureOwners;
}

const EXPECTED: Readonly<Record<keyof G2AppsExternalActions, readonly [readonly unknown[], readonly string[]]>> = {
  ringTimeSync: [[], ['tools.ringTimeSync()']],
  ringReadConfig: [[], ['tools.ringReadConfig()']],
  ringStartHrv: [[], ['tools.ringStartHrv()']],
  ringSendOfflineAlgoKey: [[], ['health.activateLocalGoMore()']],
  g2RetryRingBind: [[], ['health.retryG2RingBind(fn)', 'tools.g2SendRingInfo()']],
  goMoreReadyExport: [[], ['health.exportReadyJson()']],
  r1HealthRequestDaily: [[], ['health.requestDailyHealth()']],
  r1HealthAnalyzeRaw: [[], ['health.analyzeRawHealth()']],
  r1HealthHeartRateTest: [[], ['health.startHeartRateTest()']],
  r1HealthHeartRateStop: [[], ['health.stopHeartRateTest()']],
  r1HealthSpo2Test: [[], ['health.startSpo2Test()']],
  r1HealthHrvTest: [[], ['health.startHrvTest()']],
  r1HealthVivoTest: [[], ['health.startVivoTest()']],
  r1HealthForceAwakeSleep: [[], ['health.forceAwakeSleep()']],
  r1HealthSportStart: [[], ['health.startSport()']],
  r1HealthSportStop: [[], ['health.stopSport()']],
  ringActivateGoMoreLocal: [[], ['health.activateLocalGoMore()']],
  ringRequestGoMoreStatus: [[], ['health.requestGoMoreStatus()']],
  goMoreRawExport: [[], ['health.exportRawTsv()']],
  goMoreRawClear: [[], ['health.clearRawTsv()']],
  ringSetGoMorePkey: [['k'.repeat(64)], [`health.setManualGoMorePkey("${'k'.repeat(64)}")`]],
  g2PushNotificationSettings: [[], ['tools.g2PushNotificationSettings(true)']],
  g2SetWhitelistDisabled: [[true], ['tools.g2SetWhitelistDisabled(true)']],
  g2FirmwareUpdateLatest: [['LEFT', 'aa:bb'], ['health.startG2Ota("LEFT", "aa:bb")']],
  r1FirmwareUpdateLatest: [[' '], ['health.startR1Dfu(" ")']],
  clearOtaState: [[], ['health.resetFirmwareState()']],
};

describe('Apps delegated actions', () => {
  it('binds all 26 delegated Apps actions to the owner action the Kotlin controller ran', async () => {
    const calls: string[] = [];
    const external = createAppsDelegatedActions(recordingOwners(calls));
    expect(Object.keys(external).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const [name, [args, expected]] of Object.entries(EXPECTED)) {
      calls.length = 0;
      const handler = external[name as keyof G2AppsExternalActions] as (...values: unknown[]) => Promise<void>;
      await handler(...args);
      expect(calls, name).toEqual(expected);
    }
    expect(Object.keys(EXPECTED)).toHaveLength(26);
  });
});
