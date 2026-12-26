import {
  EvenOta,
  R1DfuProto,
  doubleToInt,
  formatDay,
  formatFixedDecimal,
  formatMonthDayTime,
  type ObservedHealth,
  type ObservedSportSession,
  type R1SeriesPointUi,
  type R1SleepNightUi,
} from '@hyperlapse122/odd-realities-protocol';

import {
  errorStateText,
  r1BindingText,
  r1OsBondText,
  r1PairText,
  r1TimeSyncText,
  linkStateText,
  type CompanionSnapshot,
  evaluateG2Binding,
} from '@hyperlapse122/odd-realities-react-native/session';
import type { ScannedDevice } from '@hyperlapse122/odd-realities-react-native/transport';
import { READY_JSON_FILE } from './raw-storage';
import { idleFirmwareState, isFirmwareStatusActive } from './firmware/types';
import { idleHealthState } from './state';
import type {
  FirmwarePresenter,
  FirmwareTransferPresenter,
  GoMorePresenter,
  HealthFirmwareFeatureState,
  HealthFirmwarePresenter,
  R1HealthPresenter,
} from './types';

const NO_DATA = 'No data';

function formatUtcTime(epochMs: number): string {
  const day = formatDay(epochMs, 0);
  const monthDayTime = formatMonthDayTime(epochMs, 0);
  const hourMinute = monthDayTime.slice(6);
  const seconds = Math.floor((((epochMs % 60_000) + 60_000) % 60_000) / 1000);
  return `${day} ${hourMinute}:${String(seconds).padStart(2, '0')}`;
}

function formatSeries(points: readonly R1SeriesPointUi[], format: (value: number) => string, unit: string): string {
  if (points.length === 0) return NO_DATA;
  const joined = points.map((point) => format(point.value)).join(' ');
  const clipped = joined.length > 120 ? `${joined.slice(0, 117)}…` : joined;
  return `${clipped} ${unit}`;
}

function formatSleepNight(night: R1SleepNightUi): string {
  return `${night.date} · score ${doubleToInt(night.score)} · total ${doubleToInt(night.totalMin)}min `
    + `(deep ${doubleToInt(night.deepMin)}/rem ${doubleToInt(night.remMin)}/light ${doubleToInt(night.lightMin)}/wake ${doubleToInt(night.wakeMin)}) · `
    + `HR ${doubleToInt(night.hrAvg)} · HRV ${doubleToInt(night.hrvAvg)} · skin temp ${formatFixedDecimal(night.tempAvg, 1)}°C`;
}

function formatSportSession(session: ObservedSportSession): string {
  return `${session.startedAt} ${session.type} · ${doubleToInt(session.durationSec)}s · ${doubleToInt(session.distanceM)}m · `
    + `${session.calories === null ? 'unknown' : doubleToInt(session.calories)}kcal · avg HR ${session.avgHr === null ? 'unknown' : doubleToInt(session.avgHr)}`;
}

function formatVitals(local: ObservedHealth | null): string {
  if (local === null) return 'R1 health data not initialized';
  const format = (value: number | null) => value === null ? 'unknown' : String(doubleToInt(value));
  const temperature = local.latestTempRaw === null ? 'unknown' : formatFixedDecimal(local.latestTempRaw / 100, 2);
  return `HR ${format(local.latestHr)} bpm · HRV ${format(local.latestHrv)} ms · SpO2 ${format(local.latestSpo2)}% · `
    + `skin temp ${temperature}°C · steps ${format(local.latestSteps)}`;
}

function lastFailedOperation(
  operations: Readonly<Record<string, import('./types').HealthOperationState>>,
): string {
  const entries = Object.entries(operations).sort(([left], [right]) => left.localeCompare(right));
  const failed = entries.filter(([, state]) => state.status === 'failed');
  if (failed.length > 0) {
    const [id, state] = failed[failed.length - 1]!;
    return `${id} failed: ${state.error ?? 'unknown error'}`;
  }
  const pending = entries.filter(([, state]) => state.status === 'pending');
  if (pending.length > 0) return `${pending.map(([id]) => id).join(', ')} pending`;
  const ok = entries.filter(([, state]) => state.status === 'ok');
  if (ok.length > 0) return `${ok[ok.length - 1]![0]} ok`;
  return 'No health feature operation yet';
}

function createR1HealthPresenter(
  snapshot: CompanionSnapshot,
  health: import('./types').HealthState,
): R1HealthPresenter {
  const binding = evaluateG2Binding(snapshot);
  const config = health.config;
  const healthSettingsText = config.healthEnable === null
    ? 'Health settings: not read'
    : `health_enable=${config.healthEnable ? '1' : '0'} settings_time=${config.healthSettingsTime ?? 0}`;
  const systemSettingsText = config.swType === null
    ? 'System settings: not read'
    : `sw_type=${config.swType} sw_status=${config.swStatus ?? 0}`;
  return {
    linkText: linkStateText(snapshot.r1.link),
    pairText: r1PairText(snapshot),
    timeText: r1TimeSyncText(snapshot),
    bondText: r1OsBondText(snapshot),
    bindingText: health.binding.status === 'idle'
      ? r1BindingText(snapshot)
      : `R1 to G2 binding: ${health.binding.status} (${health.binding.detail})`,
    config1Text: config.config1Text ?? 'Config 1 (healthSettingsStatus): not read',
    config2Text: config.config2Text ?? 'Config 2 (systemSettingsStatus): not read',
    healthSettingsText,
    systemSettingsText,
    canRetryPair: snapshot.r1.link.connected && !snapshot.disposed,
    canSyncTime: snapshot.r1.link.connected && snapshot.r1.pair.status === 'ok' && !snapshot.disposed,
    canSendCommands: snapshot.r1.link.ready
      && snapshot.r1.link.connected
      && snapshot.r1.pair.status === 'ok'
      && !snapshot.disposed,
    canBindG2: binding.available && !snapshot.disposed,
    bindG2Detail: binding.detail,
    lastOperationText: lastFailedOperation(health.operations),
  };
}

function createGoMorePresenter(health: import('./types').HealthState): GoMorePresenter {
  const local = health.localHealth;
  const latestNight = local?.sleepNights.at(-1);
  const latestSport = local?.sportSessions.at(-1);
  return {
    stateText: health.key.stateText,
    keyStatusText: health.key.status === null
      ? 'getAlgoKeyStatus: not received'
      : `getAlgoKeyStatus: status=${health.key.status} prefix=0x${(health.key.prefixByte ?? 0).toString(16)}`,
    pkeyAppliedText: health.key.applied === true
      ? 'pkey applied: ack confirmed'
      : health.key.applied === false
        ? 'pkey applied: failed'
        : 'pkey applied: idle/unconfirmed',
    pkeySourceText: health.key.source === 'local'
      ? 'Built-in local pkey (no GoMore API/server)'
      : health.key.source === 'manual'
        ? 'Manual pkey input (local)'
        : health.key.source === 'ring'
          ? 'Already set on ring'
          : '-',
    localActiveText: health.key.localActive
      ? 'R1 ack confirmed (locally active)'
      : 'Unconfirmed / not active',
    uuidText: health.key.uuid ?? 'not received',
    rawCountText: `${health.rawCount} frames`,
    rawStatsText: local === null
      ? `RAW frames ${health.rawCount}`
      : `RAW frames ${health.rawCount} · applied ${doubleToInt(local.rawApplied)} of ${doubleToInt(local.rawFrameCount)}`,
    rawExportText: health.rawExportReady
      ? 'RAW export ready (transport-scoped file)'
      : 'RAW not exported',
    readyJsonText: health.readyJsonReady
      ? `Ready-to-use JSON ready (${READY_JSON_FILE})`
      : 'Ready-to-use JSON not exported',
    lastUpdatedText: health.lastUpdatedMs === null ? '-' : formatUtcTime(health.lastUpdatedMs),
    healthSyncText: health.healthSyncText,
    vitalsText: formatVitals(local),
    latestSleepText: latestNight === undefined ? '-' : formatSleepNight(latestNight),
    latestSportText: latestSport === undefined ? '-' : formatSportSession(latestSport),
    sleepLines: local?.sleepNights.map(formatSleepNight) ?? [],
    sportLines: local?.sportSessions.map(formatSportSession) ?? [],
    hrSeriesText: formatSeries(local?.hrSeries ?? [], (value) => String(doubleToInt(value)), 'bpm'),
    hrvSeriesText: formatSeries(local?.hrvSeries ?? [], (value) => String(doubleToInt(value)), 'ms'),
    spo2SeriesText: formatSeries(local?.spo2Series ?? [], (value) => formatFixedDecimal(value, 1), '%'),
    skinTempSeriesText: formatSeries(local?.skinTempSeries ?? [], (value) => formatFixedDecimal(value, 1), '°C'),
    rawFrameLines: health.healthFrames.slice(-5).reverse().map((frame) =>
      `${frame.time} ${frame.metric} [m${frame.moduleWire}/c${frame.cmdWire}/s${frame.subWire} st=0x${frame.status.toString(16)}] ${frame.summary} ${frame.hex}`,
    ),
    dataSourceText: (local?.rawFrameCount ?? 0) > 0
      ? `Local built-in instant data + R1 RAW ${local?.rawFrameCount ?? 0} merged (no GoMore API)`
      : 'Local built-in instant data (no GoMore API)',
  };
}

function transferBase(
  state: import('./firmware/types').FirmwareTransferState,
  kind: string,
): FirmwareTransferPresenter {
  return {
    statusText: `${kind}: ${state.status} (${state.phase})`,
    progressText: `${state.progress}%`,
    progress: state.progress,
    label: state.label,
    errorText: state.error === null ? null : `${state.error.code}: ${state.error.message}`,
    targetText: state.target === null
      ? 'No target device selected'
      : `${state.target.name} (${state.target.deviceId})`,
    running: isFirmwareStatusActive(state.status),
    completed: state.status === 'completed',
  };
}

function findDevice(snapshot: CompanionSnapshot, role: 'g2_l' | 'g2_r' | 'r1'): ScannedDevice | undefined {
  if (role === 'g2_l') return snapshot.g2.left.device ?? snapshot.scan.devices.find((device) => device.role === 'g2_l');
  if (role === 'g2_r') return snapshot.g2.right.device ?? snapshot.scan.devices.find((device) => device.role === 'g2_r');
  return snapshot.r1.link.device ?? snapshot.scan.devices.find((device) => device.role === 'r1');
}

function targetText(device: ScannedDevice | undefined): string {
  if (device === undefined) return 'No device available';
  return `${device.name} (${device.id}${device.address === null ? '' : ` · ${device.address}`})`;
}

function createFirmwarePresenter(
  snapshot: CompanionSnapshot,
  state: import('./firmware/types').FirmwareState,
): FirmwarePresenter {
  const g2 = state.g2Ota;
  const r1 = state.r1Dfu;
  const deviceLeft = findDevice(snapshot, 'g2_l');
  const deviceRight = findDevice(snapshot, 'g2_r');
  const deviceR1 = findDevice(snapshot, 'r1');
  const capabilities = snapshot.capabilities;
  const g2Supported = capabilities !== null && capabilities.g2Ota !== false;
  const r1Supported = capabilities !== null && capabilities.r1Dfu !== false;
  const g2Base = transferBase(g2, 'G2 OTA');
  const r1Base = transferBase(r1, 'R1 DFU');
  return {
    g2Ota: {
      ...g2Base,
      statusText: g2.verification === null ? g2Base.statusText : `G2 OTA: ${g2.verification.status}`,
      completed: g2.verification?.status === 'confirmed',
      label: g2.verification?.status === 'accepted' && g2.side === 'LEFT'
        ? 'G2 OTA accepted. Reconnect the left lens, then the right lens to verify the installed version.'
        : g2.label,
      versionText: `Pinned ${EvenOta.VERSION}${g2.version === null ? '' : ` · transfer ${g2.version}`}`,
      componentText: g2.componentCount > 0
        ? `Component ${g2.componentIndex}/${g2.componentCount} · block ${g2.blockIndex}/${g2.blockCount} · attempt ${g2.attempt}`
        : 'No component active',
    },
    r1Dfu: {
      ...r1Base,
      versionText: `Pinned ${R1DfuProto.VERSION}${r1.version === null ? '' : ` · transfer ${r1.version}`}`,
      bytesText: `${r1.bytesSent}/${r1.bytesTotal} bytes`,
    },
    g2PinText: `G2 ${EvenOta.VERSION} · EVENOTA 6 components · SHA-256 ${EvenOta.BUNDLE_SHA256}`,
    r1PinText: `R1 ${R1DfuProto.VERSION} · Nordic Secure DFU · SHA-256 ${R1DfuProto.ARCHIVE_SHA256}`,
    unsupportedNote: 'Background completion and suspended JavaScript are unsupported. Keep the app foregrounded until the transfer finishes; do not background or force-quit the app.',
    canStartG2Left: g2Supported && deviceLeft !== undefined && !g2Base.running && !snapshot.disposed,
    canStartG2Right: g2Supported && deviceRight !== undefined && !g2Base.running && !snapshot.disposed,
    canStartR1Dfu: r1Supported && deviceR1 !== undefined && !r1Base.running && !snapshot.disposed,
    g2TargetLeftText: targetText(deviceLeft),
    g2TargetRightText: targetText(deviceRight),
    r1TargetText: targetText(deviceR1),
  };
}

export function createHealthFirmwarePresenter(
  state: HealthFirmwareFeatureState | null,
  snapshot: CompanionSnapshot,
): HealthFirmwarePresenter {
  const health = state?.health ?? idleHealthState();
  const firmware = state?.firmware ?? idleFirmwareState();
  return {
    r1: createR1HealthPresenter(snapshot, health),
    goMore: createGoMorePresenter(health),
    firmware: createFirmwarePresenter(snapshot, firmware),
    globalErrorText: errorStateText(snapshot),
  };
}
