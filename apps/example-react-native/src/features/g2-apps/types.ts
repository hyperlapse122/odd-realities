import type { Int64 } from '@hyperlapse122/odd-realities-protocol';

export const G2_APPS_SECTIONS = [
  { id: 'translate', label: 'Translate', legacyIndex: 0 },
  { id: 'note', label: 'Note', legacyIndex: 1 },
  { id: 'quicklist', label: 'Quicklist', legacyIndex: 2 },
  { id: 'teleprompt', label: 'Teleprompt', legacyIndex: 3 },
  { id: 'transcribe', label: 'Transcribe', legacyIndex: 4 },
  { id: 'conversate', label: 'Conversate', legacyIndex: 5 },
  { id: 'navigation', label: 'Navigation', legacyIndex: 6 },
  { id: 'terminal', label: 'Terminal', legacyIndex: 7 },
  { id: 'dashboard', label: 'Dashboard/Menu', legacyIndex: 8 },
  { id: 'image-hub', label: 'Image/HUB', legacyIndex: 9 },
  { id: 'health-device', label: 'Health/Device', legacyIndex: 10 },
  { id: 'firmware', label: 'Firmware', legacyIndex: 11 },
] as const;

export type G2AppsSectionId = (typeof G2_APPS_SECTIONS)[number]['id'];

export type AppsOpStatus = 'idle' | 'pending' | 'sent' | 'confirmed' | 'failed' | 'cancelled';
export type AppsConfirmation = 'local' | 'write' | 'ack' | 'response';

export interface AppsOpState {
  readonly status: AppsOpStatus;
  readonly detail: string;
  readonly error: string | null;
  readonly confirmation: AppsConfirmation;
  readonly attempts: number;
}

export function idleOp(confirmation: AppsConfirmation = 'local'): AppsOpState {
  return { status: 'idle', detail: '', error: null, confirmation, attempts: 0 };
}

export function pendingOp(
  confirmation: AppsConfirmation,
  detail: string,
  attempts = 1,
): AppsOpState {
  return { status: 'pending', detail, error: null, confirmation, attempts };
}

export function sentOp(confirmation: AppsConfirmation, detail: string, attempts = 1): AppsOpState {
  return { status: 'sent', detail, error: null, confirmation, attempts };
}

export function confirmedOp(
  confirmation: AppsConfirmation,
  detail: string,
  attempts = 1,
): AppsOpState {
  return { status: 'confirmed', detail, error: null, confirmation, attempts };
}

export function failedOp(
  confirmation: AppsConfirmation,
  detail: string,
  error: string,
  attempts = 1,
): AppsOpState {
  return { status: 'failed', detail, error, confirmation, attempts };
}

export function cancelledOp(
  confirmation: AppsConfirmation,
  detail: string,
  error: string,
  attempts = 1,
): AppsOpState {
  return { status: 'cancelled', detail, error, confirmation, attempts };
}

export interface TranslateAppState {
  readonly active: boolean;
  readonly paused: boolean;
  readonly status: string;
  readonly languagePair: string;
  readonly useAudio: boolean;
  readonly lastSrc: string | null;
  readonly lastDst: string | null;
  readonly lastError: string | null;
  readonly op: AppsOpState;
}

export interface NoteListEntry {
  readonly noteId: string;
  readonly title: string;
  readonly displayTime: string;
  readonly pinned: boolean;
  readonly summary: string;
}

export interface NoteAppState {
  readonly active: boolean;
  readonly status: string;
  readonly items: readonly NoteListEntry[];
  readonly selectedTitle: string | null;
  readonly selectedNoteId: string | null;
  readonly totalPages: number;
  readonly totalLines: number;
  readonly currentPage: number;
  readonly currentText: string;
  readonly draft: string;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface QuicklistAppState {
  readonly active: boolean;
  readonly status: string;
  readonly resultText: string | null;
  readonly asrText: string | null;
  readonly lastEvent: string | null;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface TelepromptAppState {
  readonly active: boolean;
  readonly playing: boolean;
  readonly status: string;
  readonly title: string;
  readonly text: string;
  readonly page: number;
  readonly totalPages: number;
  readonly scrollMode: number;
  readonly files: readonly (readonly [string, string])[];
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface TranscribeAppState {
  readonly active: boolean;
  readonly paused: boolean;
  readonly status: string;
  readonly text: string;
  readonly lastEvent: string | null;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface ConversateTurn {
  readonly speaker: string;
  readonly text: string;
}

export interface ConversateAppState {
  readonly active: boolean;
  readonly paused: boolean;
  readonly status: string;
  readonly turns: readonly ConversateTurn[];
  readonly tags: readonly string[];
  readonly summary: string | null;
  readonly mode: number | null;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface NavigationAppState {
  readonly active: boolean;
  readonly status: string;
  readonly destination: string | null;
  readonly instruction: string | null;
  readonly distance: string | null;
  readonly transportMode: number | null;
  readonly compass: number | null;
  readonly ticks: number;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface TerminalLine {
  readonly kind: 'user' | 'assistant' | 'system';
  readonly text: string;
  readonly time: string;
}

export interface TerminalAppState {
  readonly open: boolean;
  readonly status: string;
  readonly sessionId: number | null;
  readonly lines: readonly TerminalLine[];
  readonly agents: readonly string[];
  readonly query: string | null;
  readonly displayState: number | null;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface DashboardWidget {
  readonly kind: string;
  readonly title: string;
  readonly lines: readonly string[];
}

export interface DashboardAppState {
  readonly active: boolean;
  readonly status: string;
  readonly widgets: readonly DashboardWidget[];
  readonly lastSync: string | null;
  readonly deviceState: string | null;
  readonly error: string | null;
  readonly extInfoStatus: string | null;
  readonly extFileExists: boolean | null;
  readonly extVersion: string | null;
  readonly extHash: string | null;
  readonly extUploadStatus: string | null;
  readonly extUploadProgress: number;
  readonly extSessionId: number | null;
  readonly extFragments: number;
  readonly extLastFileSize: number;
  readonly extLayoutHash: string | null;
  readonly extPos: number;
  readonly extWidgets: readonly number[];
  readonly extUserExtName: string;
  readonly extMini: boolean;
  readonly extLayoutX: number;
  readonly extLayoutY: number;
  readonly extLayoutHeight: number;
  readonly extLayoutLength: number;
  readonly op: AppsOpState;
}

export interface EvenHubAppState {
  readonly pageOpen: boolean;
  readonly imageStatus: string;
  readonly imageTitle: string;
  readonly imageTiles: number;
  readonly imageFragments: number;
  readonly imageBytes: number;
  readonly imagePreviewPngDataUri: string | null;
  readonly imagePreviewWidth: number;
  readonly imagePreviewHeight: number;
  readonly lastAckField: number | null;
  readonly lastAckCode: number | null;
  readonly imuEnabled: boolean;
  readonly lastImu: string | null;
  readonly lastImuAt: string | null;
  readonly menuOpen: boolean;
  readonly menuTitle: string | null;
  readonly menuItems: readonly string[];
  readonly menuSubItem: number | null;
  readonly lastEvent: string | null;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface HealthMetricUi {
  readonly type: number;
  readonly label: string;
  readonly value: number;
  readonly goal: number | null;
  readonly avgValue: number | null;
  readonly duration: number | null;
  readonly trend: number | null;
  readonly minValue: number | null;
  readonly maxValue: number | null;
  readonly historyState: number | null;
  readonly updatedAt: number | null;
}

export interface SleepSegmentUi {
  readonly state: number;
  readonly label: string;
  readonly durationSec: number;
}

export interface G2HealthAppState {
  readonly lastUpdated: string | null;
  readonly single: HealthMetricUi | null;
  readonly multi: readonly HealthMetricUi[];
  readonly highlight: string | null;
  readonly sleepGrade: string | null;
  readonly sleepStart: Int64 | null;
  readonly sleepEnd: Int64 | null;
  readonly sleepSegments: readonly SleepSegmentUi[];
  readonly lastSummary: string | null;
  readonly lastSent: string | null;
  readonly lastRingRelay: string | null;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface AudioReportAppState {
  readonly active: boolean;
  readonly status: string;
  readonly lastResult: number | null;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface GlassesCaseAppState {
  readonly soc: number | null;
  readonly chargeStatus: number | null;
  readonly lidStatus: number | null;
  readonly inCase: number | null;
  readonly errorCode: number | null;
  readonly lastAt: string | null;
  readonly op: AppsOpState;
}

export interface SyncInfoAppState {
  readonly backgroundAppId: number | null;
  readonly foregroundAppId: number | null;
  readonly languageIndex: number | null;
  readonly dashboardAutoClose: number | null;
  readonly status: string;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface MenuEntryUi {
  readonly itemType: number;
  readonly iconNum: number;
  readonly name: string;
  readonly appId: number;
}

export interface MenuAppState {
  readonly items: readonly MenuEntryUi[];
  readonly lastResp: number | null;
  readonly status: string;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface OnboardingAppState {
  readonly processId: number | null;
  readonly subProcessId: number | null;
  readonly event: number | null;
  readonly eventParam: number | null;
  readonly status: string;
  readonly error: string | null;
  readonly op: AppsOpState;
}

export interface FileServiceAppState {
  readonly status: string;
  readonly lastFileName: string | null;
  readonly lastSize: number | null;
  readonly lastRsp: number | null;
  readonly whitelistCrc: number | null;
  readonly whitelistStatus: number | null;
  readonly whitelistDisabled: boolean;
  readonly lastError: string | null;
  readonly op: AppsOpState;
}

export interface LocalAppsData {
  readonly locale: string;
  readonly timezoneOffsetMinutes: number;
  readonly nowMs: number;
  readonly timeText: string;
  readonly notes: readonly LocalNote[];
  readonly quicklist: readonly LocalQuickItem[];
  readonly weather: {
    readonly city: string;
    readonly tempC: number;
    readonly condition: string;
    readonly icon: number;
  };
  readonly events: readonly {
    readonly title: string;
    readonly time: string;
    readonly location: string;
  }[];
}

export interface LocalNote {
  readonly id: Int64;
  readonly title: string;
  readonly body: string;
}

export interface LocalQuickItem {
  readonly id: Int64;
  readonly text: string;
  readonly done: boolean;
}

export interface AppsErrorState {
  readonly code: string;
  readonly message: string;
  readonly operation: string;
  readonly at: number;
}

export interface G2AppsState {
  readonly revision: number;
  readonly translate: TranslateAppState;
  readonly note: NoteAppState;
  readonly quicklist: QuicklistAppState;
  readonly teleprompt: TelepromptAppState;
  readonly transcribe: TranscribeAppState;
  readonly conversate: ConversateAppState;
  readonly navigation: NavigationAppState;
  readonly terminal: TerminalAppState;
  readonly dashboard: DashboardAppState;
  readonly evenHub: EvenHubAppState;
  readonly health: G2HealthAppState;
  readonly audioReport: AudioReportAppState;
  readonly glassesCase: GlassesCaseAppState;
  readonly syncInfo: SyncInfoAppState;
  readonly menu: MenuAppState;
  readonly onboarding: OnboardingAppState;
  readonly fileService: FileServiceAppState;
  readonly local: LocalAppsData;
  readonly lastError: AppsErrorState | null;
}

export const DEFAULT_DASHBOARD_EXT_WIDGETS = [0, 2, 3, 4, 6] as const;

export function createEmptyG2AppsState(local: LocalAppsData): G2AppsState {
  return {
    revision: 0,
    translate: {
      active: false,
      paused: false,
      status: 'Idle',
      languagePair: 'en-ja',
      useAudio: true,
      lastSrc: null,
      lastDst: null,
      lastError: null,
      op: idleOp('write'),
    },
    note: {
      active: false,
      status: 'Idle',
      items: [],
      selectedTitle: null,
      selectedNoteId: null,
      totalPages: 0,
      totalLines: 0,
      currentPage: 0,
      currentText: '',
      draft: '',
      error: null,
      op: idleOp('write'),
    },
    quicklist: {
      active: false,
      status: 'Idle',
      resultText: null,
      asrText: null,
      lastEvent: null,
      error: null,
      op: idleOp('write'),
    },
    teleprompt: {
      active: false,
      playing: false,
      status: 'Idle',
      title: '',
      text: '',
      page: 0,
      totalPages: 0,
      scrollMode: 0,
      files: [],
      error: null,
      op: idleOp('write'),
    },
    transcribe: {
      active: false,
      paused: false,
      status: 'Idle',
      text: '',
      lastEvent: null,
      error: null,
      op: idleOp('write'),
    },
    conversate: {
      active: false,
      paused: false,
      status: 'Idle',
      turns: [],
      tags: [],
      summary: null,
      mode: null,
      error: null,
      op: idleOp('write'),
    },
    navigation: {
      active: false,
      status: 'Idle',
      destination: null,
      instruction: null,
      distance: null,
      transportMode: null,
      compass: null,
      ticks: 0,
      error: null,
      op: idleOp('write'),
    },
    terminal: {
      open: false,
      status: 'Idle',
      sessionId: null,
      lines: [],
      agents: [],
      query: null,
      displayState: null,
      error: null,
      op: idleOp('write'),
    },
    dashboard: {
      active: false,
      status: 'Idle',
      widgets: [],
      lastSync: null,
      deviceState: null,
      error: null,
      extInfoStatus: null,
      extFileExists: null,
      extVersion: null,
      extHash: null,
      extUploadStatus: null,
      extUploadProgress: 0,
      extSessionId: null,
      extFragments: 0,
      extLastFileSize: 0,
      extLayoutHash: null,
      extPos: 0,
      extWidgets: [...DEFAULT_DASHBOARD_EXT_WIDGETS],
      extUserExtName: 'Custom widget',
      extMini: true,
      extLayoutX: 0,
      extLayoutY: 0,
      extLayoutHeight: 32,
      extLayoutLength: 144,
      op: idleOp('write'),
    },
    evenHub: {
      pageOpen: false,
      imageStatus: 'Idle',
      imageTitle: '',
      imageTiles: 0,
      imageFragments: 0,
      imageBytes: 0,
      imagePreviewPngDataUri: null,
      imagePreviewWidth: 0,
      imagePreviewHeight: 0,
      lastAckField: null,
      lastAckCode: null,
      imuEnabled: false,
      lastImu: null,
      lastImuAt: null,
      menuOpen: false,
      menuTitle: null,
      menuItems: [],
      menuSubItem: null,
      lastEvent: null,
      error: null,
      op: idleOp('ack'),
    },
    health: {
      lastUpdated: null,
      single: null,
      multi: [],
      highlight: null,
      sleepGrade: null,
      sleepStart: null,
      sleepEnd: null,
      sleepSegments: [],
      lastSummary: null,
      lastSent: null,
      lastRingRelay: null,
      error: null,
      op: idleOp('write'),
    },
    audioReport: {
      active: false,
      status: 'Idle',
      lastResult: null,
      error: null,
      op: idleOp('response'),
    },
    glassesCase: {
      soc: null,
      chargeStatus: null,
      lidStatus: null,
      inCase: null,
      errorCode: null,
      lastAt: null,
      op: idleOp('response'),
    },
    syncInfo: {
      backgroundAppId: null,
      foregroundAppId: null,
      languageIndex: null,
      dashboardAutoClose: null,
      status: 'Idle',
      error: null,
      op: idleOp('response'),
    },
    menu: {
      items: [],
      lastResp: null,
      status: 'Idle',
      error: null,
      op: idleOp('write'),
    },
    onboarding: {
      processId: null,
      subProcessId: null,
      event: null,
      eventParam: null,
      status: 'Idle',
      error: null,
      op: idleOp('write'),
    },
    fileService: {
      status: 'Idle',
      lastFileName: null,
      lastSize: null,
      lastRsp: null,
      whitelistCrc: null,
      whitelistStatus: null,
      whitelistDisabled: false,
      lastError: null,
      op: idleOp('response'),
    },
    local,
    lastError: null,
  };
}
