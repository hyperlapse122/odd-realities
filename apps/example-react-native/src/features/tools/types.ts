import { MockBackend, NotificationFileJson, type WhitelistApp } from '@hyperlapse122/odd-realities-protocol';

import type { CompanionSnapshot, G2SettingAck, G2SettingsState } from '@hyperlapse122/odd-realities-react-native/session';

export const TOOLS_SETTINGS_SLOT = 'tools-settings' as const;

export type FeedbackArea = 'notifications' | 'settings' | 'tools' | 'console' | 'pairing';

export interface ToolsFeedback {
  readonly area: FeedbackArea;
  readonly ok: boolean;
  readonly message: string;
}

export interface NotificationPrefs {
  readonly enabled: boolean;
  readonly autoDisplay: boolean;
  readonly durationSec: number;
  readonly avoidDisturb: boolean;
  readonly forwardIncoming: boolean;
}

export interface RecentNotification {
  readonly id: number;
  readonly appName: string;
  readonly title: string;
  readonly message: string;
  readonly at: string;
  readonly timeMs: number;
}

export interface FileServiceState {
  readonly status: string;
  readonly lastFileType: number | null;
  readonly lastFileName: string | null;
  readonly lastSize: number | null;
  readonly lastRsp: number | null;
  readonly whitelistCrc: number | null;
  readonly whitelistStatus: number | null;
  readonly whitelistDisabled: boolean;
  readonly uploadProgress: number;
  readonly lastError: string | null;
}

export interface NotificationQueueState {
  readonly pending: number;
  readonly processed: number;
  readonly dropped: number;
  readonly lastCapture: string | null;
}

export interface NotificationAccessState {
  readonly supported: boolean;
  readonly available: boolean;
  readonly accessGranted: boolean;
  readonly permissionGranted: boolean;
  readonly reason: string | null;
}

export interface G2ExtendedSettings {
  readonly brightness: number | null;
  readonly autoBrightness: boolean | null;
  readonly xCoordinate: number | null;
  readonly yCoordinate: number | null;
  readonly headUpSwitch: boolean | null;
  readonly headUpAngle: number | null;
  readonly headUpCalibrationSwitch: boolean | null;
  readonly headUpCalibration: number | null;
  readonly wearDetection: boolean | null;
  readonly silentMode: boolean | null;
  readonly appPage: number | null;
  readonly leftCalibration: number | null;
  readonly rightCalibration: number | null;
  readonly unreadMessages: number | null;
  readonly shortcutGlassesApp: number | null;
  readonly shortcutRingApp: number | null;
  readonly shortcutRingDisplayOff: boolean | null;
  readonly dominantHand: number | null;
  readonly unitFormat: number | null;
  readonly distanceUnit: number | null;
  readonly timeFormat: number | null;
  readonly dateFormat: number | null;
  readonly temperatureUnit: number | null;
  readonly languageIndex: number | null;
  readonly dashboardAutoClose: number | null;
  readonly battery: number | null;
  readonly charging: boolean | null;
  readonly chargingStatus: number | null;
  readonly firmwareLeft: string | null;
  readonly firmwareRight: string | null;
  readonly lastAck: G2SettingAck | null;
}

/** Settings the core G2 protocol owns in `snapshot.g2.settings`; Tools never keeps a copy. */
export type G2CoreSettingKey = Exclude<keyof G2SettingsState, 'pending'>;

/** Settings only the Tools feature reads and writes. */
export type G2FeatureSettings = Omit<G2ExtendedSettings, G2CoreSettingKey>;

export const G2_CORE_SETTING_KEYS: readonly G2CoreSettingKey[] = [
  'brightness',
  'autoBrightness',
  'silentMode',
  'wearDetection',
  'battery',
  'firmwareLeft',
  'firmwareRight',
  'lastAck',
];

export interface NoteRecord {
  readonly id: number;
  readonly title: string;
  readonly body: string;
}

export interface QuickItemRecord {
  readonly id: number;
  readonly text: string;
  readonly done: boolean;
}

export interface WeatherState {
  readonly city: string;
  readonly tempC: number;
  readonly condition: string;
  readonly icon: number;
}

export interface CalendarEventState {
  readonly title: string;
  readonly time: string;
  readonly location: string;
}

export interface TranslationResult {
  readonly input: string;
  readonly output: string;
  readonly target: string;
}

export interface OfflinePairingState {
  readonly active: boolean;
  readonly status: string;
  readonly step: string;
  readonly g2Ready: boolean;
  readonly r1Ready: boolean;
  readonly r1Bonded: boolean;
}

export interface OwnershipState {
  readonly pairedRingAddress: string | null;
  readonly pairedRingName: string | null;
  readonly lastDeviceName: string | null;
  readonly lastDeviceAddress: string | null;
  readonly lastDeviceFamily: string | null;
  readonly linkedToGlasses: boolean;
}

export interface EvenHubState {
  readonly pageOpen: boolean;
  readonly lastError: string | null;
  readonly lastAckField: number | null;
  readonly lastAckCode: number | null;
  readonly imageStatus: string;
  readonly imageTiles: number;
  readonly imageBytes: number;
  readonly imageFragments: number;
  readonly imageTitle: string | null;
}

export interface RawConsoleState {
  readonly lastInputError: string | null;
  readonly lastTxKind: 'g2' | 'r1' | null;
  readonly lastTxBytes: number | null;
  readonly status: string | null;
}

export type StorageStatus = 'memory' | 'missing' | 'loaded' | 'corrupt' | 'error';

export const DEFAULT_BLE_BRIDGE_PORT = 8765;

/** Last state the native ADB BLE bridge socket reported. */
export interface BleBridgeState {
  readonly running: boolean;
  readonly port: number;
  readonly clients: number;
  readonly error: string | null;
}

export interface ToolsSettingsState {
  readonly storageStatus: StorageStatus;
  readonly storageError: string | null;
  readonly notificationPrefs: NotificationPrefs;
  readonly whitelistApps: readonly WhitelistApp[];
  readonly fileService: FileServiceState;
  readonly recentNotifications: readonly RecentNotification[];
  readonly notificationQueue: NotificationQueueState;
  readonly notificationAccess: NotificationAccessState;
  readonly dndFilter: number | null;
  readonly settings: G2FeatureSettings;
  readonly settingsPending: boolean;
  readonly notes: readonly NoteRecord[];
  readonly quicklist: readonly QuickItemRecord[];
  readonly weather: WeatherState;
  readonly events: readonly CalendarEventState[];
  readonly lastTranslation: TranslationResult | null;
  readonly offlinePairing: OfflinePairingState;
  readonly ownership: OwnershipState;
  readonly evenHub: EvenHubState;
  readonly rawConsole: RawConsoleState;
  readonly bleBridge: BleBridgeState;
  readonly feedback: ToolsFeedback | null;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  enabled: true,
  autoDisplay: true,
  durationSec: 8,
  avoidDisturb: false,
  forwardIncoming: false,
};

export function idleFeatureSettings(): G2FeatureSettings {
  return {
    xCoordinate: null,
    yCoordinate: null,
    headUpSwitch: null,
    headUpAngle: null,
    headUpCalibrationSwitch: null,
    headUpCalibration: null,
    appPage: null,
    leftCalibration: null,
    rightCalibration: null,
    unreadMessages: null,
    shortcutGlassesApp: null,
    shortcutRingApp: null,
    shortcutRingDisplayOff: null,
    dominantHand: null,
    unitFormat: null,
    distanceUnit: null,
    timeFormat: null,
    dateFormat: null,
    temperatureUnit: null,
    languageIndex: null,
    dashboardAutoClose: null,
    charging: null,
    chargingStatus: null,
  };
}

/** The one settings view every reader uses: core-owned fields from the session, the rest from Tools. */
export function effectiveSettings(
  snapshot: CompanionSnapshot,
  settings: G2FeatureSettings,
): G2ExtendedSettings {
  const { pending: _pending, ...core } = snapshot.g2.settings;
  return { ...settings, ...core };
}

export function idleFileService(): FileServiceState {
  return {
    status: 'Idle',
    lastFileType: null,
    lastFileName: null,
    lastSize: null,
    lastRsp: null,
    whitelistCrc: null,
    whitelistStatus: null,
    whitelistDisabled: false,
    uploadProgress: 0,
    lastError: null,
  };
}

export function idleEvenHub(): EvenHubState {
  return {
    pageOpen: false,
    lastError: null,
    lastAckField: null,
    lastAckCode: null,
    imageStatus: 'Idle',
    imageTiles: 0,
    imageBytes: 0,
    imageFragments: 0,
    imageTitle: null,
  };
}

export function idleOfflinePairing(): OfflinePairingState {
  return {
    active: false,
    status: 'Idle',
    step: '',
    g2Ready: false,
    r1Ready: false,
    r1Bonded: false,
  };
}

export function idleOwnership(): OwnershipState {
  return {
    pairedRingAddress: null,
    pairedRingName: null,
    lastDeviceName: null,
    lastDeviceAddress: null,
    lastDeviceFamily: null,
    linkedToGlasses: false,
  };
}

export function idleNotificationAccess(): NotificationAccessState {
  return {
    supported: false,
    available: false,
    accessGranted: false,
    permissionGranted: false,
    reason: null,
  };
}

export function createInitialToolsSettingsState(): ToolsSettingsState {
  return {
    storageStatus: 'memory',
    storageError: null,
    notificationPrefs: DEFAULT_NOTIFICATION_PREFS,
    whitelistApps: NotificationFileJson.defaultApps().map((app) => ({ ...app })),
    fileService: {
      ...idleFileService(),
      whitelistDisabled: false,
    },
    recentNotifications: [],
    notificationQueue: { pending: 0, processed: 0, dropped: 0, lastCapture: null },
    notificationAccess: idleNotificationAccess(),
    dndFilter: null,
    settings: idleFeatureSettings(),
    settingsPending: false,
    notes: [],
    quicklist: [],
    weather: MockBackend.weather(),
    events: [],
    lastTranslation: null,
    offlinePairing: idleOfflinePairing(),
    ownership: idleOwnership(),
    evenHub: idleEvenHub(),
    rawConsole: { lastInputError: null, lastTxKind: null, lastTxBytes: null, status: null },
    bleBridge: { running: false, port: DEFAULT_BLE_BRIDGE_PORT, clients: 0, error: null },
    feedback: null,
  };
}

export function clampDuration(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_NOTIFICATION_PREFS.durationSec;
  return Math.min(30, Math.max(3, Math.trunc(value)));
}
