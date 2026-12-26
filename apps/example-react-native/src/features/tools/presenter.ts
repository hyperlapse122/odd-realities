import {
  evaluateG2Binding,
  featureState,
  type CompanionSnapshot,
  type LogEntry,
} from '@hyperlapse122/odd-realities-react-native/session';
import { ShortcutApp } from '@hyperlapse122/odd-realities-protocol';

import type {
  ConsoleLogLine,
  ConsolePresenter,
  LogFilter,
  SettingsPresenter,
  ToolsPresenter,
  ToolsSettingsPresenters,
} from './contract';
import {
  logPayloadAsHex,
  logPayloadAsUtf8,
} from './hex';
import {
  createInitialToolsSettingsState,
  effectiveSettings,
  TOOLS_SETTINGS_SLOT,
  type BleBridgeState,
  type G2ExtendedSettings,
  type ToolsSettingsState,
} from './types';

function readState(snapshot: CompanionSnapshot): ToolsSettingsState {
  return featureState<ToolsSettingsState>(snapshot, TOOLS_SETTINGS_SLOT)
    ?? createInitialToolsSettingsState();
}

function g2Ready(snapshot: CompanionSnapshot): boolean {
  return (
    snapshot.g2.right.ready
    && snapshot.g2.right.connected
    && snapshot.g2.auth.status === 'ok'
  );
}

function r1Ready(snapshot: CompanionSnapshot): boolean {
  return snapshot.r1.link.ready && snapshot.r1.link.connected && snapshot.r1.pair.status === 'ok';
}

function bindingAvailability(snapshot: CompanionSnapshot): { available: boolean; detail: string } {
  const capabilities = snapshot.capabilities;
  if (capabilities === null) return { available: false, detail: 'no transport capabilities' };
  if (capabilities.backend === 'hardware' && !capabilities.macAddress) {
    return { available: false, detail: 'iOS exposes CoreBluetooth UUIDs, not MAC addresses' };
  }
  if (capabilities.backend === 'hardware' && !capabilities.bondControl) {
    return { available: false, detail: 'OS bonding is unavailable on this Android device' };
  }
  if (capabilities.backend !== 'hardware') {
    return r1Ready(snapshot) ? evaluateG2Binding(snapshot) : { available: false, detail: 'ring R1 is not connected' };
  }
  if (!snapshot.g2.right.device?.address || !snapshot.g2.left.device?.address) {
    return { available: false, detail: 'both G2 right and left MAC addresses are required' };
  }
  if (!r1Ready(snapshot)) return { available: false, detail: 'ring R1 is not connected' };
  return { available: true, detail: 'Android hardware binding ready' };
}

function globalErrors(snapshot: CompanionSnapshot, state: ToolsSettingsState): string[] {
  const errors: string[] = [];
  if (snapshot.configError !== null) errors.push(`Config error: ${snapshot.configError}`);
  if (snapshot.errorState !== null && snapshot.errorState.code !== 'g2_setting_rejected'
      && snapshot.errorState.code !== 'g2_apps_error' && snapshot.errorState.source !== 'ai') {
    errors.push(`Session error: ${snapshot.errorState.code} (${snapshot.errorState.source}) - ${snapshot.errorState.message}`);
  }
  if (state.storageError !== null) errors.push(`Storage: ${state.storageError}`);
  return errors;
}

function feedbackError(state: ToolsSettingsState, area: 'tools' | 'settings' | 'console' | 'notifications'): string[] {
  const feedback = state.feedback;
  if (feedback === null || feedback.ok) return [];
  if (feedback.area === area) return [feedback.message];
  if (area === 'tools' && feedback.area === 'pairing') return [feedback.message];
  return [];
}

function bridgeText(bridge: BleBridgeState): string {
  const base = `${bridge.running ? 'Running' : 'Stopped'} · 127.0.0.1:${bridge.port} · ${bridge.clients} connected`;
  return bridge.error === null ? base : `${base} · Error: ${bridge.error}`;
}

function bridgeSharedText(snapshot: CompanionSnapshot): string {
  const shared = [
    ...(snapshot.g2.right.ready ? ['G2 R'] : []),
    ...(snapshot.g2.left.connected ? ['G2 L'] : []),
    ...(snapshot.r1.link.ready ? ['R1'] : []),
  ];
  return `Shared connections: ${shared.length === 0 ? 'None (connect from the app first)' : shared.join(' · ')}`;
}

function storageText(state: ToolsSettingsState): string {
  switch (state.storageStatus) {
    case 'memory':
      return 'Local data: memory only (no storage connected)';
    case 'missing':
      return 'Local data: no saved record yet (defaults)';
    case 'loaded':
      return 'Local data: loaded from storage';
    case 'corrupt':
      return 'Local data: stored record corrupt, defaults restored';
    case 'error':
      return `Local data: storage error (${state.storageError ?? 'unknown'})`;
  }
}

function listenerPresentation(state: ToolsSettingsState): {
  text: string;
  tone: 'ok' | 'warn' | 'muted';
} {
  const access = state.notificationAccess;
  if (!access.supported) {
    return {
      text: `Notification access: unavailable (${access.reason ?? 'unsupported'})`,
      tone: 'muted',
    };
  }
  if (!access.available) {
    return {
      text: `Notification access: unavailable (${access.reason ?? 'native module unavailable'})`,
      tone: 'warn',
    };
  }
  return {
    text: access.accessGranted ? 'Notification access: Allowed' : 'Notification access: Not allowed',
    tone: access.accessGranted ? 'ok' : 'warn',
  };
}

function dndText(state: ToolsSettingsState): string {
  const filter = state.dndFilter;
  if (filter === null) return 'Do not disturb filter: unavailable on this platform';
  const label =
    filter === 1
      ? 'All'
      : filter === 2
        ? 'Priority only'
        : filter === 3
          ? 'None'
          : filter === 4
            ? 'Alarms only'
            : filter === 0
              ? 'Unknown'
              : `Filter ${filter}`;
  return `Do not disturb filter: ${label}`;
}

function pairingStatusText(snapshot: CompanionSnapshot, state: ToolsSettingsState): string {
  const offline = state.offlinePairing;
  if (offline.active) return `Offline pairing: ${offline.status} · ${offline.step}`;
  if (offline.status !== 'Idle' && !offline.status.startsWith('Complete')) return `Offline pairing: ${offline.status}`;
  if (snapshot.g2.right.ready && r1Ready(snapshot)) {
    return state.ownership.linkedToGlasses
      ? 'Pairing: G2 and R1 ready, ring bound to G2'
      : 'Pairing: G2 and R1 ready, ring not bound';
  }
  if (snapshot.g2.right.ready) return 'Pairing: G2 ready, R1 disconnected';
  if (r1Ready(snapshot)) return 'Pairing: R1 ready, G2 disconnected';
  return 'Pairing: no ready devices';
}

function presentTools(snapshot: CompanionSnapshot, state: ToolsSettingsState): ToolsPresenter {
  const listener = listenerPresentation(state);
  const binding = bindingAvailability(snapshot);
  const tools: ToolsPresenter = {
    g2Ready: g2Ready(snapshot),
    g2Connected: snapshot.g2.right.connected,
    hasG2: snapshot.g2.right.device !== null || snapshot.g2.right.connected,
    r1Ready: r1Ready(snapshot),
    r1Connected: snapshot.r1.link.connected,
    r1Bound: state.ownership.linkedToGlasses,
    bindingAvailable: binding.available,
    bindingDetail: binding.detail,
    pairingStatusText: pairingStatusText(snapshot, state),
    listenerText: listener.text,
    listenerTone: listener.tone,
    notificationPermissionText:
      state.notificationAccess.supported
        ? `Notification posting permission: ${state.notificationAccess.permissionGranted ? 'granted' : 'not granted'}`
        : 'Notification posting permission: unavailable',
    dndText: dndText(state),
    notificationPrefs: state.notificationPrefs,
    whitelistApps: state.whitelistApps,
    whitelistDisabled: state.fileService.whitelistDisabled,
    whitelistLabel: state.fileService.whitelistDisabled ? 'Disabled' : 'Enabled',
    fileStatusText: state.fileService.lastError === null
      ? state.fileService.status
      : `${state.fileService.status} (${state.fileService.lastError})`,
    whitelistCrcText: state.fileService.whitelistCrc === null
      ? '-'
      : `0x${(state.fileService.whitelistCrc >>> 0).toString(16)}`,
    recentNotifications: state.recentNotifications,
    notificationQueueText: `Capture queue: ${state.notificationQueue.pending} pending · ${state.notificationQueue.processed} processed · ${state.notificationQueue.dropped} dropped`,
    notes: state.notes,
    quicklist: state.quicklist,
    weather: state.weather,
    events: state.events,
    lastTranslation: state.lastTranslation,
    offlinePairing: state.offlinePairing,
    evenHubCloseEnabled: g2Ready(snapshot),
    bridgeText: bridgeText(state.bleBridge),
    bridgeSharedText: bridgeSharedText(snapshot),
    feedback: state.feedback,
    storageText: storageText(state),
    imageStatusText: state.evenHub.imageStatus,
    imageTitle: state.evenHub.imageTitle,
    errors: [
      ...globalErrors(snapshot, state),
      ...feedbackError(state, 'notifications'),
      ...feedbackError(state, 'tools'),
    ],
  };
  return tools;
}

function lastAckPresentation(settings: G2ExtendedSettings, pending: boolean): {
  text: string;
  tone: 'ok' | 'warn' | 'muted';
} {
  if (pending) return { text: 'Settings: awaiting device acknowledgement', tone: 'muted' };
  const ack = settings.lastAck;
  if (ack === null) return { text: 'Settings: no acknowledgement yet', tone: 'muted' };
  if (ack.ok) return { text: `Settings: ${ack.label} saved`, tone: 'ok' };
  return {
    text: `Settings: ${ack.label} failed (${ack.error ?? `receiveFlag ${ack.receiveFlag ?? '-'}`})`,
    tone: 'warn',
  };
}

function batteryPresentation(settings: G2ExtendedSettings): string {
  if (settings.battery === null) return 'Battery: -';
  return `Battery: ${settings.battery}%`;
}

function chargingPresentation(settings: G2ExtendedSettings): string {
  if (settings.charging === null) {
    return settings.chargingStatus === null
      ? 'Charging: -'
      : `Charging: status ${settings.chargingStatus}`;
  }
  return settings.charging ? 'Charging: yes' : 'Charging: no';
}

function firmwarePresentation(settings: G2ExtendedSettings): string {
  const left = settings.firmwareLeft ?? '-';
  const right = settings.firmwareRight ?? '-';
  return `Firmware L ${left} · R ${right}`;
}

function presentSettings(snapshot: CompanionSnapshot, state: ToolsSettingsState): SettingsPresenter {
  const settings = effectiveSettings(snapshot, state.settings);
  const pending = state.settingsPending || snapshot.g2.settings.pending;
  const ack = lastAckPresentation(settings, pending);
  const settingsPresenter: SettingsPresenter = {
    hasG2: snapshot.g2.right.device !== null || snapshot.g2.right.connected,
    g2Ready: g2Ready(snapshot),
    deviceName: snapshot.g2.right.device?.name ?? null,
    pending,
    settings,
    toggles: {
      autoBrightness: settings.autoBrightness ?? false,
      silentMode: settings.silentMode ?? false,
      wearDetection: settings.wearDetection ?? true,
      headUp: settings.headUpSwitch ?? false,
      headUpCalibration: settings.headUpCalibrationSwitch ?? false,
      shortcutRingDisplayOff: settings.shortcutRingDisplayOff ?? false,
    },
    batteryText: batteryPresentation(settings),
    chargingText: chargingPresentation(settings),
    firmwareText: firmwarePresentation(settings),
    lastAckText: ack.text,
    lastAckTone: ack.tone,
    shortcutOptions: ShortcutApp.labels,
    feedback: state.feedback,
    errors: [
      ...globalErrors(snapshot, state),
      ...feedbackError(state, 'settings'),
    ],
  };
  return settingsPresenter;
}

export function formatLogTime(timeMs: number): string {
  const date = new Date(timeMs);
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

export function formatConsoleLogs(
  entries: readonly LogEntry[],
  filter: LogFilter,
  limit = 120,
): readonly ConsoleLogLine[] {
  const query = filter.query.trim().toLowerCase();
  const lines: ConsoleLogLine[] = [];
  for (const entry of entries) {
    if (filter.direction !== 'ALL' && entry.dir !== filter.direction) continue;
    const payload = filter.format === 'hex'
      ? logPayloadAsHex(entry.hex)
      : logPayloadAsUtf8(entry.hex);
    if (query.length > 0) {
      const searchable = [
        entry.label,
        entry.tag,
        entry.summary,
        entry.hex ?? '',
        logPayloadAsUtf8(entry.hex) ?? '',
        payload ?? '',
      ].join('\n').toLowerCase();
      if (!searchable.includes(query)) continue;
    }
    lines.push({
      id: entry.id,
      time: formatLogTime(entry.timeMs),
      dir: entry.dir,
      tag: entry.tag,
      label: entry.label,
      summary: entry.summary,
      payload,
      redacted: entry.redacted,
    });
    if (lines.length >= limit) break;
  }
  return lines;
}

function presentConsole(snapshot: CompanionSnapshot, state: ToolsSettingsState): ConsolePresenter {
  const binding = bindingAvailability(snapshot);
  const logs = snapshot.logs;
  const consolePresenter: ConsolePresenter = {
    hasG2: snapshot.g2.right.device !== null || snapshot.g2.right.connected,
    hasR1: snapshot.r1.link.device !== null || snapshot.r1.link.connected,
    g2Ready: g2Ready(snapshot),
    r1Ready: r1Ready(snapshot),
    pageOpen: state.evenHub.pageOpen,
    evenHubError: state.evenHub.lastError,
    imageStatusText: state.evenHub.imageStatus,
    imageTitle: state.evenHub.imageTitle,
    rawError: state.rawConsole.lastInputError,
    rawStatus: state.rawConsole.status,
    bindingAvailable: binding.available,
    bindingDetail: binding.detail,
    totalLogs: logs.length,
    feedback: state.feedback,
    errors: [
      ...globalErrors(snapshot, state),
      ...(snapshot.g2.right.phase === 'error' && snapshot.g2.right.error !== null
        ? [snapshot.g2.right.error] : []),
      ...feedbackError(state, 'console'),
    ],
    formatLogs: (filter: LogFilter) => formatConsoleLogs(logs, filter),
  };
  return consolePresenter;
}

export function createToolsSettingsPresenter(snapshot: CompanionSnapshot): ToolsSettingsPresenters {
  const state = readState(snapshot);
  return {
    tools: presentTools(snapshot, state),
    settings: presentSettings(snapshot, state),
    console: presentConsole(snapshot, state),
  };
}

export function presentToolsScreen(snapshot: CompanionSnapshot): ToolsPresenter {
  return createToolsSettingsPresenter(snapshot).tools;
}

export function presentSettingsScreen(snapshot: CompanionSnapshot): SettingsPresenter {
  return createToolsSettingsPresenter(snapshot).settings;
}

export function presentConsoleScreen(snapshot: CompanionSnapshot): ConsolePresenter {
  return createToolsSettingsPresenter(snapshot).console;
}
