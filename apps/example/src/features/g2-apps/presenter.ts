import type { Int64 } from '@hyperlapse122/odd-realities-protocol';

import type { G2AppsOwner } from './owner';
import type { RawImageInput } from './png';

export interface G2AppsExternalState {
  readonly otaStatus?: string;
  readonly otaProgress?: number;
  readonly otaTarget?: string;
  readonly otaVersion?: string;
  readonly otaError?: string | null;
  readonly r1Summary?: string;
  readonly sportErrors?: readonly string[];
  readonly goMoreState?: string;
  readonly goMoreActive?: boolean;
  readonly goMoreRawCount?: number;
  readonly goMoreRawExportPath?: string | null;
  readonly goMoreReadyExportPath?: string | null;
  readonly goMorePkeyPreview?: string | null;
  readonly fileServiceStatus?: string;
  readonly whitelistCrc?: number | null;
  readonly whitelistStatus?: number | null;
  readonly whitelistDisabled?: boolean;
  readonly ringBindingSummary?: string;
  readonly hardwareNotice?: string;
}

/**
 * Actions owned by other feature groups or native/OS boundaries. AppsScreen renders the
 * corresponding parity testIDs and calls an injected handler when the parent wires one.
 * All fields are optional so a missing handler stays visibly delegated instead of faking success.
 */
export interface G2AppsExternalActions {
  readonly ringTimeSync?: () => void | Promise<void>;
  readonly ringReadConfig?: () => void | Promise<void>;
  readonly ringStartHrv?: () => void | Promise<void>;
  readonly ringSendOfflineAlgoKey?: () => void | Promise<void>;
  readonly g2RetryRingBind?: () => void | Promise<void>;
  readonly goMoreReadyExport?: () => void | Promise<void>;
  readonly r1HealthRequestDaily?: () => void | Promise<void>;
  readonly r1HealthAnalyzeRaw?: () => void | Promise<void>;
  readonly r1HealthHeartRateTest?: () => void | Promise<void>;
  readonly r1HealthHeartRateStop?: () => void | Promise<void>;
  readonly r1HealthSpo2Test?: () => void | Promise<void>;
  readonly r1HealthHrvTest?: () => void | Promise<void>;
  readonly r1HealthVivoTest?: () => void | Promise<void>;
  readonly r1HealthForceAwakeSleep?: () => void | Promise<void>;
  readonly r1HealthSportStart?: () => void | Promise<void>;
  readonly r1HealthSportStop?: () => void | Promise<void>;
  readonly ringActivateGoMoreLocal?: () => void | Promise<void>;
  readonly ringRequestGoMoreStatus?: () => void | Promise<void>;
  readonly goMoreRawExport?: () => void | Promise<void>;
  readonly goMoreRawClear?: () => void | Promise<void>;
  readonly ringSetGoMorePkey?: (pkey: string) => void | Promise<void>;
  readonly g2PushNotificationSettings?: () => void | Promise<void>;
  readonly g2SetWhitelistDisabled?: (disable: boolean) => void | Promise<void>;
  readonly g2FirmwareUpdateLatest?: (side: 'LEFT' | 'RIGHT', address?: string) => void | Promise<void>;
  readonly r1FirmwareUpdateLatest?: (address?: string) => void | Promise<void>;
  readonly clearOtaState?: () => void | Promise<void>;
}

/** Legacy-named action surface over the G2AppsOwner, used by AppsScreen section components. */
export interface G2AppsPresenterActions {
  readonly g2TranslateSetLanguagePair: (pair: string) => void;
  readonly g2TranslateControl: (cmd: number) => Promise<void> | void;
  readonly g2TranslateModeSwitch: (mode: number) => Promise<void> | void;
  readonly g2TranslateSendResult: (source: string, target?: string | null) => Promise<void> | void;
  readonly g2NoteSimulateListRequest: (dir?: number) => Promise<void> | void;
  readonly g2NoteSimulateDetailRequest: (noteId: Int64) => Promise<void> | void;
  readonly g2NoteSimulatePageRequest: (noteId: Int64, pageId: number) => Promise<void> | void;
  readonly g2NoteSimulateDraftSave: (draftText: string) => Promise<boolean>;
  readonly g2NoteClose: () => Promise<void> | void;
  readonly g2NoteRefresh: () => Promise<void> | void;
  readonly g2QuicklistSync: () => Promise<void> | void;
  readonly g2QuicklistAdd: (text: string, done?: boolean) => Promise<void> | void;
  readonly g2QuicklistToggle: (uid: number) => Promise<void> | void;
  readonly g2TelepromptPresent: (title: string, text: string) => Promise<void> | void;
  readonly g2TelepromptRequestFileList: () => Promise<void> | void;
  readonly g2TelepromptControl: (cmd: number) => Promise<void> | void;
  readonly g2TranscribeStart: (demo?: boolean) => Promise<void> | void;
  readonly g2TranscribeStop: () => Promise<void> | void;
  readonly g2TranscribeControl: (cmd: number) => Promise<void> | void;
  readonly g2ConversateStart: (input?: string, demo?: boolean) => Promise<void> | void;
  readonly g2ConversateControl: (cmd: number) => Promise<void> | void;
  readonly g2NavigationStart: (destination: string, instruction?: string, transportMode?: number) => Promise<void> | void;
  readonly g2NavigationRecalc: () => Promise<void> | void;
  readonly g2NavigationArrive: () => Promise<void> | void;
  readonly g2NavigationStop: () => Promise<void> | void;
  readonly g2NavigationSwitchTransport: (method: number) => Promise<void> | void;
  readonly g2TerminalOpenDemo: () => Promise<void> | void;
  readonly g2TerminalAsk: (prompt: string) => Promise<void> | void;
  readonly g2TerminalClose: () => Promise<void> | void;
  readonly g2PushDashboardDemo: () => Promise<void> | void;
  readonly g2PushHealthSnapshot: () => Promise<void> | void;
  readonly g2PushMenuInfo: () => Promise<void> | void;
  readonly g2RequestSyncInfo: () => Promise<void> | void;
  readonly g2SetLanguageIndex: (index: number) => Promise<void> | void;
  readonly g2SetDashboardAutoClose: (value: number) => Promise<void> | void;
  readonly g2SendOnboarding: (processId: number, subProcessId?: number | null) => Promise<void> | void;
  readonly g2RequestDashboardExtInfo: () => Promise<void> | void;
  readonly g2DashboardExtSetPos: (pos: number) => void;
  readonly g2DashboardExtToggleWidget: (seq: number) => void;
  readonly g2DashboardExtMoveWidget: (seq: number, forward: boolean) => void;
  readonly g2DashboardExtSetUserExt: (input: {
    readonly name: string;
    readonly mini: boolean;
    readonly layoutX: number;
    readonly layoutY: number;
    readonly layoutHeight: number;
    readonly layoutLength: number;
  }) => void;
  readonly g2PreviewDashboardExtLayout: () => void;
  readonly g2UploadDashboardExtLayout: () => Promise<void> | void;
  readonly g2EvenHubShowSampleImage: () => Promise<void> | void;
  readonly g2EvenHubShowBitmap: (input: RawImageInput, title?: string) => Promise<void> | void;
  readonly g2EvenHubRebuildImage: () => Promise<void> | void;
  readonly g2EvenHubSetImu: (enable: boolean, freqMs?: number) => Promise<void> | void;
  readonly g2EvenHubShowMenu: (title: string, itemNames: readonly string[]) => Promise<void> | void;
  readonly g2EvenHubShow: (title: string, body: string) => Promise<void> | void;
  readonly g2EvenHubClose: () => Promise<void> | void;
  readonly g2AudioReportStart: (prompt?: string) => Promise<void> | void;
  readonly g2AudioReportStop: () => Promise<void> | void;
  readonly g2SimulateAudioReportEnd: (result: number) => void;
}

export interface G2AppsPresenter {
  readonly usesAppleInference?: boolean;
  readonly actions: G2AppsPresenterActions;
  readonly external: G2AppsExternalActions;
  readonly externalState?: G2AppsExternalState;
  /** The shell's gallery picker; null when the user cancels. */
  readonly pickEvenHubImage: () => Promise<RawImageInput | null>;
}

export function createG2AppsPresenter(
  owner: G2AppsOwner,
  options: {
    readonly external?: G2AppsExternalActions;
    readonly externalState?: G2AppsExternalState;
    readonly pickEvenHubImage: () => Promise<RawImageInput | null>;
  },
): G2AppsPresenter {
  const actions: G2AppsPresenterActions = {
    g2TranslateSetLanguagePair: (pair) => owner.g2TranslateSetLanguagePair(pair),
    g2TranslateControl: (cmd) => owner.g2TranslateControl(cmd),
    g2TranslateModeSwitch: (mode) => owner.g2TranslateModeSwitch(mode),
    g2TranslateSendResult: (source, target) => owner.g2TranslateSendResult(source, target),
    g2NoteSimulateListRequest: (dir) => owner.g2NoteSimulateListRequest(dir),
    g2NoteSimulateDetailRequest: (noteId) => owner.g2NoteSimulateDetailRequest(noteId),
    g2NoteSimulatePageRequest: (noteId, pageId) => owner.g2NoteSimulatePageRequest(noteId, pageId),
    g2NoteSimulateDraftSave: (draft) => owner.g2NoteSimulateDraftSave(draft),
    g2NoteClose: () => owner.g2NoteClose(),
    g2NoteRefresh: () => owner.g2NoteRefresh(),
    g2QuicklistSync: () => owner.g2QuicklistSync(),
    g2QuicklistAdd: (text, done) => owner.g2QuicklistAdd(text, done),
    g2QuicklistToggle: (uid) => owner.g2QuicklistToggle(uid),
    g2TelepromptPresent: (title, text) => owner.g2TelepromptPresent(title, text),
    g2TelepromptRequestFileList: () => owner.g2TelepromptRequestFileList(),
    g2TelepromptControl: (cmd) => owner.g2TelepromptControl(cmd),
    g2TranscribeStart: (demo) => owner.g2TranscribeStart(demo),
    g2TranscribeStop: () => owner.g2TranscribeStop(),
    g2TranscribeControl: (cmd) => owner.g2TranscribeControl(cmd),
    g2ConversateStart: (input, demo) => owner.g2ConversateStart(input, demo),
    g2ConversateControl: (cmd) => owner.g2ConversateControl(cmd),
    g2NavigationStart: (destination, instruction, transportMode) =>
      owner.g2NavigationStart(destination, instruction, transportMode),
    g2NavigationRecalc: () => owner.g2NavigationRecalc(),
    g2NavigationArrive: () => owner.g2NavigationArrive(),
    g2NavigationStop: () => owner.g2NavigationStop(),
    g2NavigationSwitchTransport: (method) => owner.g2NavigationSwitchTransport(method),
    g2TerminalOpenDemo: () => owner.g2TerminalOpenDemo(),
    g2TerminalAsk: (prompt) => owner.g2TerminalAsk(prompt),
    g2TerminalClose: () => owner.g2TerminalClose(),
    g2PushDashboardDemo: () => owner.g2PushDashboardDemo(),
    g2PushHealthSnapshot: () => owner.g2PushHealthSnapshot(),
    g2PushMenuInfo: () => owner.g2PushMenuInfo(),
    g2RequestSyncInfo: () => owner.g2RequestSyncInfo(),
    g2SetLanguageIndex: (index) => owner.g2SetLanguageIndex(index),
    g2SetDashboardAutoClose: (value) => owner.g2SetDashboardAutoClose(value),
    g2SendOnboarding: (processId, subProcessId) => owner.g2SendOnboarding(processId, subProcessId),
    g2RequestDashboardExtInfo: () => owner.g2RequestDashboardExtInfo(),
    g2DashboardExtSetPos: (pos) => owner.g2DashboardExtSetPos(pos),
    g2DashboardExtToggleWidget: (seq) => owner.g2DashboardExtToggleWidget(seq),
    g2DashboardExtMoveWidget: (seq, forward) => owner.g2DashboardExtMoveWidget(seq, forward),
    g2DashboardExtSetUserExt: (input) => owner.g2DashboardExtSetUserExt(input),
    g2PreviewDashboardExtLayout: () => owner.g2PreviewDashboardExtLayout(),
    g2UploadDashboardExtLayout: () => owner.g2UploadDashboardExtLayout(),
    g2EvenHubShowSampleImage: () => owner.g2EvenHubShowSampleImage(),
    g2EvenHubShowBitmap: (input, title) => owner.g2EvenHubShowBitmap(input, title),
    g2EvenHubRebuildImage: () => owner.g2EvenHubRebuildImage(),
    g2EvenHubSetImu: (enable, freqMs) => owner.g2EvenHubSetImu(enable, freqMs),
    g2EvenHubShowMenu: (title, names) => owner.g2EvenHubShowMenu(title, names),
    g2EvenHubShow: (title, body) => owner.g2EvenHubShow(title, body),
    g2EvenHubClose: () => owner.g2EvenHubClose(),
    g2AudioReportStart: (prompt) => owner.g2AudioReportStart(prompt),
    g2AudioReportStop: () => owner.g2AudioReportStop(),
    g2SimulateAudioReportEnd: (result) => owner.g2SimulateAudioReportEnd(result),
  };
  return {
    usesAppleInference: owner.usesAppleInference,
    actions,
    external: options.external ?? {},
    ...(options.externalState !== undefined ? { externalState: options.externalState } : {}),
    pickEvenHubImage: options.pickEvenHubImage,
  };
}
