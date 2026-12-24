export interface ProtoFieldEntry {
  readonly field: number;
  readonly wire: number;
  readonly varint?: bigint;
  readonly bytes?: Uint8Array;
}

export interface EmulatorEvidenceExpectations {
  readonly expectedBrightness?: number;
  readonly expectedSilentMode?: boolean;
  readonly expectedWearDetection?: boolean;
  readonly expectedUnixSec?: number;
}

export interface EmulatorEvidenceSummary {
  readonly backend: string;
  readonly executesFirmware: boolean;
  readonly wireInEvents: number;
  readonly g2AuthWrites: number;
  readonly g2PipeRoleWrites: number;
  readonly g2TimeSyncWrites: number;
  readonly g2BrightnessWrites: number;
  readonly g2SilentModeWrites: number;
  readonly g2WearDetectionWrites: number;
  readonly r1PairAuthWrites: number;
  readonly r1TimeSyncWrites: number;
  readonly g2TimeSync: { readonly timestamp: number; readonly timezone: number; readonly result: number } | null;
  readonly r1TimeSync: { readonly timezoneHours: number; readonly unixSec: number } | null;
  readonly g2AuthReplies: number;
  readonly g2TimeSyncReplies: number;
  readonly g2SettingReplies: number;
  readonly r1Replies: number;
}

export function parseProtoFields(bytes: Uint8Array): readonly ProtoFieldEntry[];
export function decodeEvidenceFrames(evidence: unknown): {
  readonly g2DevCfg: readonly Record<string, unknown>[];
  readonly g2Settings: readonly Record<string, unknown>[];
  readonly r1Frames: readonly Record<string, unknown>[];
  readonly wireInCount: number;
};
export function verifyEmulatorEvidence(
  evidence: unknown,
  expectations?: EmulatorEvidenceExpectations,
): EmulatorEvidenceSummary;
export function verifyEmulatorEvidenceFile(
  path: string,
  expectations?: EmulatorEvidenceExpectations,
): EmulatorEvidenceSummary;

export type DecodedWireIn = {
  readonly seq: number;
  readonly peer: string;
  readonly service: string;
  readonly characteristic: string;
  readonly hex: string;
} & (
  | { readonly kind: 'g2'; readonly serviceId: number; readonly commandId: number | null; readonly payload: Uint8Array }
  | { readonly kind: 'r1'; readonly module: number; readonly cmd: number; readonly sub: number; readonly payload: Uint8Array }
  | { readonly kind: 'raw' }
  | { readonly kind: 'undecoded'; readonly error: string }
);

export function decodeWireIn(events: readonly unknown[]): readonly DecodedWireIn[];
export function decodeWireOut(events: readonly unknown[]): readonly DecodedWireIn[];
