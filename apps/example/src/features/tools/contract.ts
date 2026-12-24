import type { WhitelistApp } from '@hyperlapse122/odd-realities-protocol';

import type { TabSpec } from '../../tabs';
import type {
  CalendarEventState,
  EvenHubState,
  FileServiceState,
  G2ExtendedSettings,
  NoteRecord,
  NotificationPrefs,
  OfflinePairingState,
  QuickItemRecord,
  RecentNotification,
  ToolsFeedback,
  TranslationResult,
  WeatherState,
} from './types';

export interface LogFilter {
  readonly query: string;
  readonly format: 'hex' | 'utf8';
  readonly direction: 'ALL' | 'TX' | 'RX' | 'SYS';
}

export interface ConsoleLogLine {
  readonly id: number;
  readonly time: string;
  readonly dir: string;
  readonly tag: string;
  readonly label: string;
  readonly summary: string;
  readonly payload: string | null;
  readonly redacted: boolean;
}

export interface ToolsPresenter {
  readonly g2Ready: boolean;
  readonly g2Connected: boolean;
  readonly hasG2: boolean;
  readonly r1Ready: boolean;
  readonly r1Connected: boolean;
  readonly r1Bound: boolean;
  readonly bindingAvailable: boolean;
  readonly bindingDetail: string;
  readonly pairingStatusText: string;
  readonly listenerText: string;
  readonly listenerTone: 'ok' | 'warn' | 'muted';
  readonly notificationPermissionText: string;
  readonly dndText: string;
  readonly notificationPrefs: NotificationPrefs;
  readonly whitelistApps: readonly WhitelistApp[];
  readonly whitelistDisabled: boolean;
  readonly whitelistLabel: string;
  readonly fileStatusText: string;
  readonly whitelistCrcText: string;
  readonly recentNotifications: readonly RecentNotification[];
  readonly notificationQueueText: string;
  readonly notes: readonly NoteRecord[];
  readonly quicklist: readonly QuickItemRecord[];
  readonly weather: WeatherState;
  readonly events: readonly CalendarEventState[];
  readonly lastTranslation: TranslationResult | null;
  readonly offlinePairing: OfflinePairingState;
  readonly evenHubCloseEnabled: boolean;
  readonly bridgeText: string;
  readonly bridgeSharedText: string;
  readonly feedback: ToolsFeedback | null;
  readonly storageText: string;
  readonly imageStatusText: string;
  readonly imageTitle: string | null;
  readonly errors: readonly string[];
}

/** What each Settings switch shows; a press sends the opposite. Unknown values use the Android defaults. */
export interface SettingsToggles {
  readonly autoBrightness: boolean;
  readonly silentMode: boolean;
  readonly wearDetection: boolean;
  readonly headUp: boolean;
  readonly headUpCalibration: boolean;
  readonly shortcutRingDisplayOff: boolean;
}

export interface SettingsPresenter {
  readonly hasG2: boolean;
  readonly g2Ready: boolean;
  readonly deviceName: string | null;
  readonly pending: boolean;
  readonly settings: G2ExtendedSettings;
  readonly toggles: SettingsToggles;
  readonly batteryText: string;
  readonly chargingText: string;
  readonly firmwareText: string;
  readonly lastAckText: string;
  readonly lastAckTone: 'ok' | 'warn' | 'muted';
  readonly shortcutOptions: readonly (readonly [number, string])[];
  readonly feedback: ToolsFeedback | null;
  readonly errors: readonly string[];
}

export interface ConsolePresenter {
  readonly hasG2: boolean;
  readonly hasR1: boolean;
  readonly g2Ready: boolean;
  readonly r1Ready: boolean;
  readonly pageOpen: boolean;
  readonly evenHubError: string | null;
  readonly imageStatusText: string;
  readonly imageTitle: string | null;
  readonly rawError: string | null;
  readonly rawStatus: string | null;
  readonly bindingAvailable: boolean;
  readonly bindingDetail: string;
  readonly totalLogs: number;
  readonly feedback: ToolsFeedback | null;
  readonly errors: readonly string[];
  formatLogs(filter: LogFilter): readonly ConsoleLogLine[];
}

export interface ToolsScreenActions {
  refreshNotificationAccess(): Promise<void>;
  openNotificationAccessSettings(): Promise<void>;
  requestNotificationPermission(): Promise<void>;
  updateNotificationPrefs(patch: Partial<NotificationPrefs>): Promise<void>;
  sendSampleNotification(appName: string, title: string, subtitle: string, message: string): Promise<void>;
  dismissNotification(id: number): Promise<void>;
  clearRecentNotifications(): Promise<void>;
  g2WhitelistApps(): readonly WhitelistApp[];
  g2AddWhitelistApp(appId: string, appName: string): Promise<void>;
  g2RemoveWhitelistApp(appId: string): Promise<void>;
  g2ResetWhitelistApps(): Promise<void>;
  g2SetWhitelistDisabled(disabled: boolean): Promise<void>;
  g2PushNotificationSettings(forceWhitelist: boolean): Promise<void>;
  isNotificationListenerEnabled(): boolean;
  mockTranslate(input: string, target: string): Promise<void>;
  mockAddNote(title: string, body: string): Promise<void>;
  mockDeleteNote(id: number): Promise<void>;
  mockShowNote(id: number): Promise<void>;
  mockAddQuickItem(text: string): Promise<void>;
  mockToggleQuickItem(id: number): Promise<void>;
  mockShowQuicklist(): Promise<void>;
  mockRefreshBriefing(): Promise<void>;
  mockShowBriefing(): Promise<void>;
  setWeather(weather: WeatherState): Promise<void>;
  addCalendarEvent(event: CalendarEventState): Promise<void>;
  removeCalendarEvent(index: number): Promise<void>;
  sendTextToGlasses(title: string, body: string): Promise<void>;
  startBleBridge(): Promise<void>;
  stopBleBridge(): Promise<void>;
  startOfflinePairing(): Promise<void>;
  cancelOfflinePairing(): Promise<void>;
  g2SendRingInfo(): Promise<void>;
  g2UnpairRing(): Promise<void>;
  ringUnpair(): Promise<void>;
  g2RestoreFactory(): Promise<void>;
  g2UnpairGlasses(): Promise<void>;
  g2QuickRestart(): Promise<void>;
  g2RetryAuth(): Promise<void>;
  disconnectG2(): Promise<void>;
  disconnectR1(): Promise<void>;
  g2RefreshConfig(): Promise<void>;
  ringBindToGlasses(): Promise<void>;
  g2EvenHubClose(): Promise<void>;
  showSampleImage(): Promise<void>;
  rebuildImage(): Promise<void>;
}

export interface SettingsScreenActions {
  g2SetBrightness(level: number, auto?: boolean | null): Promise<void>;
  g2SetAutoBrightness(auto: boolean): Promise<void>;
  g2SetSilentMode(on: boolean): Promise<void>;
  g2SetWearDetection(on: boolean): Promise<void>;
  g2SetHeadUp(switchValue: boolean | null, angle: number | null): Promise<void>;
  g2SetHeadUpCalibration(switchValue: boolean | null, calibration?: number | null): Promise<void>;
  g2SetXCoordinate(level: number): Promise<void>;
  g2SetYCoordinate(level: number): Promise<void>;
  g2SetAppPage(page: number): Promise<void>;
  g2SetShortcutGlasses(application: number): Promise<void>;
  g2SetShortcutRing(application: number, displayOffEnable?: boolean | null): Promise<void>;
  g2SetDominantHand(hand: number): Promise<void>;
  g2SetUniverse(
    unitFormat: number,
    distanceUnit: number,
    timeFormat: number,
    dateFormat: number,
    temperatureUnit: number,
  ): Promise<void>;
  g2SetLanguageIndex(index: number): Promise<void>;
  g2SetDashboardAutoClose(value: number): Promise<void>;
  g2SetDashboardAutoClose(value: number): Promise<void>;
  g2QuickRestart(): Promise<void>;
  g2RestoreFactory(): Promise<void>;
  g2UnpairGlasses(): Promise<void>;
  g2RefreshConfig(): Promise<void>;
  g2SendRingInfo(): Promise<void>;
  ringUnpair(): Promise<void>;
}

export interface ConsoleScreenActions {
  g2EvenHubShow(title: string, body: string): Promise<void>;
  g2EvenHubUpdate(body: string): Promise<void>;
  g2EvenHubClose(): Promise<void>;
  g2SendRaw(hexText: string): Promise<void>;
  ringSendRaw(hexText: string): Promise<void>;
  refreshConsoleConfig(): Promise<void>;
  g2SendHeartbeatNow(): Promise<void>;
  ringTimeSync(): Promise<void>;
  ringReadConfig(): Promise<void>;
  ringStartHrv(): Promise<void>;
  ringBindToGlasses(): Promise<void>;
  clearLogs(): void;
  showSampleImage(): Promise<void>;
  rebuildImage(): Promise<void>;
}

export interface ToolsSettingsActions extends
  ToolsScreenActions,
  SettingsScreenActions,
  ConsoleScreenActions {}

export interface ToolsScreenProps {
  readonly tab: TabSpec;
  readonly presenter: ToolsPresenter;
  readonly actions: ToolsScreenActions;
}

export interface SettingsScreenProps {
  readonly tab: TabSpec;
  readonly presenter: SettingsPresenter;
  readonly actions: SettingsScreenActions;
}

export interface ConsoleScreenProps {
  readonly tab: TabSpec;
  readonly presenter: ConsolePresenter;
  readonly actions: ConsoleScreenActions;
}

export interface ToolsSettingsPresenters {
  readonly tools: ToolsPresenter;
  readonly settings: SettingsPresenter;
  readonly console: ConsolePresenter;
}

export type { EvenHubState, FileServiceState };
