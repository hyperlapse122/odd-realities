import type { ObservedHealth, R1HealthFrameUi } from '@hyperlapse122/odd-realities-protocol';

import type { CompanionSnapshot } from '@hyperlapse122/odd-realities-react-native/session';
import type { FirmwareState } from './firmware/types';

export type HealthOperationStatus = 'idle' | 'pending' | 'ok' | 'failed';

export interface HealthOperationState {
  readonly status: HealthOperationStatus;
  readonly error: string | null;
}

export interface GoMoreKeyState {
  readonly status: number | null;
  readonly uuid: string | null;
  readonly prefixByte: number | null;
  readonly source: 'local' | 'manual' | 'ring' | null;
  /** true = ACK confirmed, false = rejected/failed, null = unconfirmed/pending. */
  readonly applied: boolean | null;
  readonly localActive: boolean;
  readonly preview: string | null;
  readonly stateText: string;
  readonly lastUpdatedMs: number | null;
}

export interface R1ConfigState {
  readonly config1Hex: string | null;
  readonly config1Text: string | null;
  readonly config2Hex: string | null;
  readonly config2Text: string | null;
  readonly healthSettingsTime: number | null;
  readonly healthEnable: boolean | null;
  readonly swType: number | null;
  readonly swStatus: number | null;
}

export interface R1GlassesBindingState {
  readonly status: 'idle' | 'ok' | 'failed' | 'unavailable';
  readonly detail: string;
  readonly updatedAtMs: number | null;
}

export interface HealthState {
  readonly ringFirmware?: { readonly deviceId: string; readonly generation: number; readonly version: string };
  readonly key: GoMoreKeyState;
  readonly config: R1ConfigState;
  readonly binding: R1GlassesBindingState;
  readonly healthFrames: readonly R1HealthFrameUi[];
  readonly rawCount: number;
  readonly rawExportReady: boolean;
  readonly readyJsonReady: boolean;
  readonly readyJsonUpdatedAtMs: number | null;
  readonly localHealth: ObservedHealth | null;
  readonly healthSyncText: string;
  readonly lastUpdatedMs: number | null;
  readonly operations: Readonly<Record<string, HealthOperationState>>;
  readonly storageError: string | null;
}

export interface HealthFirmwareFeatureState {
  readonly health: HealthState;
  readonly firmware: FirmwareState;
}

export interface R1CentralDelegate {
  retryPair(): Promise<void>;
  syncTime(): Promise<void>;
}

export interface HealthStateSnapshot {
  readonly health: HealthState;
  readonly snapshot: CompanionSnapshot;
}

export interface HealthFirmwarePresenter {
  readonly r1: R1HealthPresenter;
  readonly goMore: GoMorePresenter;
  readonly firmware: FirmwarePresenter;
  readonly globalErrorText: string;
}

export interface R1HealthPresenter {
  readonly linkText: string;
  readonly pairText: string;
  readonly timeText: string;
  readonly bondText: string;
  readonly bindingText: string;
  readonly config1Text: string;
  readonly config2Text: string;
  readonly healthSettingsText: string;
  readonly systemSettingsText: string;
  readonly canRetryPair: boolean;
  readonly canSyncTime: boolean;
  readonly canSendCommands: boolean;
  readonly canBindG2: boolean;
  readonly bindG2Detail: string;
  readonly lastOperationText: string;
}

export interface GoMorePresenter {
  readonly stateText: string;
  readonly keyStatusText: string;
  readonly pkeyAppliedText: string;
  readonly pkeySourceText: string;
  readonly localActiveText: string;
  readonly uuidText: string;
  readonly rawCountText: string;
  readonly rawStatsText: string;
  readonly rawExportText: string;
  readonly readyJsonText: string;
  readonly lastUpdatedText: string;
  readonly healthSyncText: string;
  readonly vitalsText: string;
  readonly latestSleepText: string;
  readonly latestSportText: string;
  readonly sleepLines: readonly string[];
  readonly sportLines: readonly string[];
  readonly hrSeriesText: string;
  readonly hrvSeriesText: string;
  readonly spo2SeriesText: string;
  readonly skinTempSeriesText: string;
  readonly rawFrameLines: readonly string[];
  readonly dataSourceText: string;
}

export interface FirmwareTransferPresenter {
  readonly statusText: string;
  readonly progressText: string;
  readonly progress: number;
  readonly label: string;
  readonly errorText: string | null;
  readonly targetText: string;
  readonly running: boolean;
  readonly completed: boolean;
}

export interface FirmwarePresenter {
  readonly g2Ota: FirmwareTransferPresenter & {
    readonly statusText: string;
    readonly versionText: string;
    readonly componentText: string;
  };
  readonly r1Dfu: FirmwareTransferPresenter & {
    readonly versionText: string;
    readonly bytesText: string;
  };
  readonly g2PinText: string;
  readonly r1PinText: string;
  readonly unsupportedNote: string;
  readonly canStartG2Left: boolean;
  readonly canStartG2Right: boolean;
  readonly canStartR1Dfu: boolean;
  readonly g2TargetLeftText: string;
  readonly g2TargetRightText: string;
  readonly r1TargetText: string;
}

export interface HealthFirmwareActions {
  // R1 central protocol delegation (never reimplemented here).
  retryR1Pair(): Promise<void>;
  syncR1Time(): Promise<void>;
  // R1 system/config/GoMore.
  readR1Config(): Promise<void>;
  requestGoMoreStatus(): Promise<void>;
  activateLocalGoMore(): Promise<void>;
  setManualGoMorePkey(pkey: string): Promise<void>;
  bindG2ToR1(): Promise<void>;
  /** Resends RING_INFO through `sendRingInfo`, then binds; logs and sends nothing while R1 is not ready. */
  retryG2RingBind(sendRingInfo: () => Promise<void>): Promise<void>;
  // R1 health/sport commands.
  requestDailyHealth(): Promise<void>;
  requestModuleHistory(): Promise<void>;
  startHeartRateTest(): Promise<void>;
  stopHeartRateTest(): Promise<void>;
  startHrvTest(): Promise<void>;
  startSpo2Test(): Promise<void>;
  startVivoTest(): Promise<void>;
  forceAwakeSleep(): Promise<void>;
  startSport(): Promise<void>;
  stopSport(): Promise<void>;
  // Local GoMore/RAW/ready JSON.
  analyzeRawHealth(): Promise<void>;
  exportReadyJson(): Promise<void>;
  exportRawTsv(): Promise<void>;
  clearRawTsv(): Promise<void>;
  refreshLocalHealth(): void;
  // Firmware.
  /** `address` blank targets the linked or scanned device; a typed one must name a known device of that role. */
  startG2Ota(side: 'LEFT' | 'RIGHT', address?: string): Promise<void>;
  cancelG2Ota(): Promise<void>;
  startR1Dfu(address?: string): Promise<void>;
  cancelR1Dfu(): Promise<void>;
  /** Cancels both transfers and returns them to idle, like Kotlin clearOtaState. */
  resetFirmwareState(): Promise<void>;
  disposeHealthFirmware(): Promise<void>;
}
