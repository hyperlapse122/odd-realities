export type BondOs = 'android' | 'ios';

export type BondState = 'none' | 'bonding' | 'bonded' | 'unknown' | 'unsupported';

export type BondReason =
  | 'unsupported_platform'
  | 'module_unavailable'
  | 'context_unavailable'
  | 'adapter_unavailable'
  | 'bluetooth_off'
  | 'permission_denied'
  | 'invalid_address'
  | 'invalid_timeout'
  | 'request_failed'
  | 'remove_failed'
  | 'receiver_error'
  | 'timeout'
  | 'busy'
  | 'native_error'
  | null;

export interface BondStatus {
  readonly supported: boolean;
  readonly available: boolean;
  readonly state: BondState;
  readonly reason: BondReason;
}

export interface EnsureBondResult extends BondStatus {
  readonly completed: boolean;
}

export interface UnbondResult extends BondStatus {
  readonly removed: boolean;
}

export interface EvenBondNativeModule {
  bondState(address: string): Promise<unknown>;
  ensureBond(address: string, timeoutMs: number): Promise<unknown>;
  unbond(address: string): Promise<unknown>;
}

export interface EvenBondApi {
  isSupported(): boolean;
  bondState(address: string): Promise<BondStatus>;
  ensureBond(address: string, timeoutMs?: number): Promise<EnsureBondResult>;
  unbond(address: string): Promise<UnbondResult>;
}

export const DEFAULT_BOND_TIMEOUT_MS = 25_000;

const MAC_ADDRESS = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;

function unsupportedStatus(os: BondOs): BondStatus {
  return {
    supported: false,
    available: false,
    state: 'unsupported',
    reason: os === 'ios' ? 'unsupported_platform' : 'module_unavailable',
  };
}

function errorStatus(os: BondOs, fallback: BondStatus): BondStatus {
  return {
    ...fallback,
    available: false,
    reason: os === 'ios' ? 'unsupported_platform' : 'native_error',
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isBondState(value: unknown): value is BondState {
  return (
    value === 'none' ||
    value === 'bonding' ||
    value === 'bonded' ||
    value === 'unknown' ||
    value === 'unsupported'
  );
}

function isBondReason(value: unknown): value is BondReason {
  switch (value) {
    case null:
    case 'unsupported_platform':
    case 'module_unavailable':
    case 'context_unavailable':
    case 'adapter_unavailable':
    case 'bluetooth_off':
    case 'permission_denied':
    case 'invalid_address':
    case 'invalid_timeout':
    case 'request_failed':
    case 'remove_failed':
    case 'receiver_error':
    case 'timeout':
    case 'busy':
    case 'native_error':
      return true;
    default:
      return false;
  }
}

function normalizeStatus(os: BondOs, value: unknown): BondStatus {
  if (!isRecord(value)) return errorStatus(os, unsupportedStatus(os));
  const { supported, available, state, reason } = value;
  if (
    typeof supported !== 'boolean' ||
    typeof available !== 'boolean' ||
    !isBondState(state) ||
    !isBondReason(reason)
  ) {
    return errorStatus(os, unsupportedStatus(os));
  }
  return { supported, available, state, reason };
}

function normalizeEnsureResult(os: BondOs, value: unknown): EnsureBondResult {
  const base = normalizeStatus(os, value);
  const completed = isRecord(value) && value.completed === true;
  return { ...base, completed: base.state === 'bonded' && completed };
}

function normalizeUnbondResult(os: BondOs, value: unknown): UnbondResult {
  const base = normalizeStatus(os, value);
  const removed = isRecord(value) && value.removed === true;
  return { ...base, removed };
}

/**
 * Portable wrapper around the local Android EvenBond module.
 *
 * On iOS there is no public OS bond API, and CoreBluetooth identifiers are
 * per-app UUIDs rather than MAC addresses. iOS therefore returns an explicit
 * unsupported result and never persists or forwards a peripheral UUID as a bond.
 * Android only forwards validated MAC addresses.
 */
export function createEvenBond(native: EvenBondNativeModule | null, os: BondOs): EvenBondApi {
  const supported = os === 'android' && native !== null;

  async function bondState(address: string): Promise<BondStatus> {
    if (!supported || native === null) return unsupportedStatus(os);
    if (!MAC_ADDRESS.test(address.trim())) {
      return {
        supported: true,
        available: true,
        state: 'unknown',
        reason: 'invalid_address',
      };
    }
    try {
      return normalizeStatus(os, await native.bondState(address.trim()));
    } catch {
      return errorStatus(os, {
        supported: true,
        available: false,
        state: 'unknown',
        reason: 'native_error',
      });
    }
  }

  async function ensureBond(
    address: string,
    timeoutMs: number = DEFAULT_BOND_TIMEOUT_MS,
  ): Promise<EnsureBondResult> {
    if (!supported || native === null) {
      return { ...unsupportedStatus(os), completed: false };
    }
    if (!MAC_ADDRESS.test(address.trim())) {
      return {
        supported: true,
        available: true,
        state: 'unknown',
        reason: 'invalid_address',
        completed: false,
      };
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return {
        supported: true,
        available: true,
        state: 'unknown',
        reason: 'invalid_timeout',
        completed: false,
      };
    }
    try {
      return normalizeEnsureResult(os, await native.ensureBond(address.trim(), Math.round(timeoutMs)));
    } catch {
      return {
        ...errorStatus(os, {
          supported: true,
          available: false,
          state: 'unknown',
          reason: 'native_error',
        }),
        completed: false,
      };
    }
  }

  async function unbond(address: string): Promise<UnbondResult> {
    if (!supported || native === null) {
      return { ...unsupportedStatus(os), removed: false };
    }
    if (!MAC_ADDRESS.test(address.trim())) {
      return {
        supported: true,
        available: true,
        state: 'unknown',
        reason: 'invalid_address',
        removed: false,
      };
    }
    try {
      return normalizeUnbondResult(os, await native.unbond(address.trim()));
    } catch {
      return {
        ...errorStatus(os, {
          supported: true,
          available: false,
          state: 'unknown',
          reason: 'native_error',
        }),
        removed: false,
      };
    }
  }

  return {
    isSupported: () => supported,
    bondState,
    ensureBond,
    unbond,
  };
}
