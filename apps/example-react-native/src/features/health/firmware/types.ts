import type { ScannedDevice } from '@hyperlapse122/odd-realities-react-native/transport';

export type FirmwareTransferStatus =
  | 'idle'
  | 'preparing'
  | 'connecting'
  | 'transferring'
  | 'restarting'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface FirmwareTargetSummary {
  readonly deviceId: string;
  readonly name: string;
  readonly side: 'LEFT' | 'RIGHT' | null;
}

export interface FirmwareTransferError {
  readonly code: string;
  readonly message: string;
}

/**
 * Shared transfer shape for both G2 OTA and R1 DFU. Progress is an integer in
 * 0..100 and only reaches 100 after the protocol's own terminal ACK.
 */
export interface FirmwareTransferState {
  readonly status: FirmwareTransferStatus;
  readonly phase: string;
  readonly label: string;
  readonly progress: number;
  readonly error: FirmwareTransferError | null;
  readonly target: FirmwareTargetSummary | null;
  readonly updatedAtMs: number;
}

export type G2OtaVerification =
  | { readonly status: 'accepted' | 'unavailable' }
  | { readonly status: 'confirmed' | 'mismatch'; readonly observedVersion: string };

export interface G2OtaState extends FirmwareTransferState {
  readonly side: 'LEFT' | 'RIGHT' | null;
  readonly verification: G2OtaVerification | null;
  readonly version: string | null;
  readonly componentIndex: number;
  readonly componentCount: number;
  readonly blockIndex: number;
  readonly blockCount: number;
  readonly attempt: number;
}

export interface R1DfuState extends FirmwareTransferState {
  readonly version: string | null;
  readonly objectKind: 'init' | 'data' | null;
  readonly bytesSent: number;
  readonly bytesTotal: number;
  readonly maxObjectSize: number | null;
}

export interface FirmwareState {
  readonly g2Ota: G2OtaState;
  readonly r1Dfu: R1DfuState;
}

export function idleG2OtaState(): G2OtaState {
  return {
    status: 'idle',
    phase: 'idle',
    label: 'G2 OTA idle',
    progress: 0,
    error: null,
    target: null,
    updatedAtMs: 0,
    side: null,
    verification: null,
    version: null,
    componentIndex: 0,
    componentCount: 0,
    blockIndex: 0,
    blockCount: 0,
    attempt: 0,
  };
}

export function idleR1DfuState(): R1DfuState {
  return {
    status: 'idle',
    phase: 'idle',
    label: 'R1 DFU idle',
    progress: 0,
    error: null,
    target: null,
    updatedAtMs: 0,
    version: null,
    objectKind: null,
    bytesSent: 0,
    bytesTotal: 0,
    maxObjectSize: null,
  };
}

export function idleFirmwareState(): FirmwareState {
  return {
    g2Ota: idleG2OtaState(),
    r1Dfu: idleR1DfuState(),
  };
}

export function firmwareTarget(device: ScannedDevice, side: 'LEFT' | 'RIGHT' | null): FirmwareTargetSummary {
  return {
    deviceId: device.id,
    name: device.name,
    side,
  };
}

export function isFirmwareStatusActive(status: FirmwareTransferStatus): boolean {
  return status === 'preparing'
    || status === 'connecting'
    || status === 'transferring'
    || status === 'restarting';
}
