import type { CompanionSnapshot } from '@hyperlapse122/odd-realities-react-native/session';
import type { AppFeatureOwners } from './app-features';
import type { G2AppsExternalActions, G2AppsExternalState } from './g2-apps/presenter';
import {
  createHealthFirmwarePresenter,
  healthFirmwareStateOf,
  RAW_EXPORT_FILE,
  READY_JSON_FILE,
  type FirmwareTransferState,
} from './health';
import { presentToolsScreen } from './tools';

/**
 * The Apps tab actions that Health/Firmware and Tools own, bound to those owners.
 * Mirrors the Kotlin controller: the ring offline algorithm key is the local GoMore
 * activation, retrying the ring bind resends RING_INFO before linking R1 to G2, and
 * firmware updates pass the typed address for the owner to resolve.
 */
export function createAppsDelegatedActions(owners: AppFeatureOwners): G2AppsExternalActions {
  const health = owners.health.actions;
  const tools = owners.tools.actions;
  return {
    ringTimeSync: () => tools.ringTimeSync(),
    ringReadConfig: () => tools.ringReadConfig(),
    ringStartHrv: () => tools.ringStartHrv(),
    ringSendOfflineAlgoKey: () => health.activateLocalGoMore(),
    g2RetryRingBind: () => health.retryG2RingBind(() => tools.g2SendRingInfo()),
    goMoreReadyExport: () => health.exportReadyJson(),
    r1HealthRequestDaily: () => health.requestDailyHealth(),
    r1HealthAnalyzeRaw: () => health.analyzeRawHealth(),
    r1HealthHeartRateTest: () => health.startHeartRateTest(),
    r1HealthHeartRateStop: () => health.stopHeartRateTest(),
    r1HealthSpo2Test: () => health.startSpo2Test(),
    r1HealthHrvTest: () => health.startHrvTest(),
    r1HealthVivoTest: () => health.startVivoTest(),
    r1HealthForceAwakeSleep: () => health.forceAwakeSleep(),
    r1HealthSportStart: () => health.startSport(),
    r1HealthSportStop: () => health.stopSport(),
    ringActivateGoMoreLocal: () => health.activateLocalGoMore(),
    ringRequestGoMoreStatus: () => health.requestGoMoreStatus(),
    goMoreRawExport: () => health.exportRawTsv(),
    goMoreRawClear: () => health.clearRawTsv(),
    ringSetGoMorePkey: (pkey) => health.setManualGoMorePkey(pkey),
    g2PushNotificationSettings: () => tools.g2PushNotificationSettings(true),
    g2SetWhitelistDisabled: (disable) => tools.g2SetWhitelistDisabled(disable),
    g2FirmwareUpdateLatest: (side, address) => health.startG2Ota(side, address),
    r1FirmwareUpdateLatest: (address) => health.startR1Dfu(address),
    clearOtaState: () => health.resetFirmwareState(),
  };
}

function platformNotice(snapshot: CompanionSnapshot): string | undefined {
  const capabilities = snapshot.capabilities;
  if (capabilities === null || capabilities.backend !== 'hardware' || capabilities.macAddress) return undefined;
  return 'iOS exposes CoreBluetooth UUIDs, not MAC addresses, and has no API to read other apps\' notifications: '
    + 'R1-to-G2 binding and notification forwarding are unavailable on this platform.';
}

/** The transfer the Firmware section reports: the one in progress, else the latest one touched. */
function shownTransfer(g2: FirmwareTransferState, r1: FirmwareTransferState): 'g2' | 'r1' {
  if (g2.status !== 'idle' && r1.status === 'idle') return 'g2';
  if (r1.status !== 'idle' && g2.status === 'idle') return 'r1';
  return r1.updatedAtMs > g2.updatedAtMs ? 'r1' : 'g2';
}

/** The Health/Firmware and Tools state the Apps sections show, read from the session snapshot. */
export function appsDelegatedState(snapshot: CompanionSnapshot): G2AppsExternalState {
  const state = healthFirmwareStateOf(snapshot);
  const presenter = createHealthFirmwarePresenter(state, snapshot);
  const tools = presentToolsScreen(snapshot);
  const firmware = presenter.firmware;
  const notice = platformNotice(snapshot);
  const transfer = state === null ? 'g2' : shownTransfer(state.firmware.g2Ota, state.firmware.r1Dfu);
  const ota = transfer === 'g2' ? firmware.g2Ota : firmware.r1Dfu;
  return {
    otaStatus: transfer === 'g2' && state?.firmware.g2Ota.verification != null
      ? ota.label
      : ota.statusText,
    otaProgress: ota.progress,
    otaTarget: ota.targetText,
    otaVersion: ota.versionText,
    otaError: ota.errorText,
    r1Summary: snapshot.r1.link.ready
      ? `${presenter.r1.linkText} · ${presenter.goMore.vitalsText}`
      : `${presenter.r1.linkText} · Last recorded: ${presenter.goMore.vitalsText}`,
    sportErrors: [state?.health.operations.startSport?.error, state?.health.operations.stopSport?.error]
      .filter((error): error is string => Boolean(error)),
    ringBindingSummary: presenter.r1.bindingText,
    goMoreState: presenter.goMore.stateText,
    goMoreActive: state?.health.key.localActive ?? false,
    goMoreRawCount: state?.health.rawCount ?? 0,
    goMoreRawExportPath: state?.health.rawExportReady === true ? RAW_EXPORT_FILE : null,
    goMoreReadyExportPath: state?.health.readyJsonReady === true ? READY_JSON_FILE : null,
    goMorePkeyPreview: state?.health.key.preview ?? null,
    whitelistDisabled: tools.whitelistDisabled,
    ...(notice !== undefined ? { hardwareNotice: notice } : {}),
  };
}
