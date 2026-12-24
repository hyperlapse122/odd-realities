import type {
  ScannedDevice,
  DiscoveredGattService,
  TransportBackend,
  TransportCapabilities,
} from '../transport.js';

export type ActiveRole = 'g2_r' | 'g2_l' | 'r1';
export type SessionRole = ActiveRole;

export const ACTIVE_ROLES = ['g2_r', 'g2_l', 'r1'] as const satisfies readonly ActiveRole[];

/** One GATT write or notification on a session link, for debug observers such as the ADB BLE bridge. */
export interface GattTraffic {
  readonly direction: 'tx' | 'rx';
  readonly role: ActiveRole;
  readonly address: string | null;
  readonly characteristic: string;
  readonly data: Uint8Array;
}

export type LogDirection = 'TX' | 'RX' | 'SYS';

export interface LogEntry {
  readonly id: number;
  readonly timeMs: number;
  readonly dir: LogDirection;
  readonly tag: string;
  readonly label: string;
  readonly summary: string;
  readonly hex: string | null;
  readonly redacted: boolean;
}

export type LinkPhase =
  | 'disconnected'
  | 'connecting'
  | 'subscribing'
  | 'negotiating-mtu'
  | 'authenticating'
  | 'configuring'
  | 'pairing'
  | 'syncing-time'
  | 'ready'
  | 'error';

export interface LinkSnapshot {
  readonly role: ActiveRole;
  readonly device: ScannedDevice | null;
  readonly phase: LinkPhase;
  readonly connected: boolean;
  readonly ready: boolean;
  readonly generation: number | null;
  readonly mtu: number | null;
  readonly error: string | null;
  readonly ignoredNotifications: number;
  readonly discoveredGatt?: readonly DiscoveredGattService[] | null;
}

export type OperationStatus = 'idle' | 'pending' | 'ok' | 'failed';

export interface OperationState {
  readonly status: OperationStatus;
  readonly result: number | null;
  readonly error: string | null;
}

export interface G2TimeSyncState extends OperationState {
  readonly unixSec: number | null;
  readonly timezoneQuarterHours: number | null;
}

export interface R1TimeSyncState extends OperationState {
  readonly unixSec: number | null;
  readonly timezoneHours: number | null;
}

export interface G2SettingAck {
  readonly label: string;
  readonly ok: boolean;
  readonly receiveFlag: number | null;
  readonly error: string | null;
}

export interface G2SettingsState {
  readonly brightness: number | null;
  readonly autoBrightness: boolean | null;
  readonly silentMode: boolean | null;
  readonly wearDetection: boolean | null;
  readonly battery: number | null;
  readonly firmwareLeft: string | null;
  readonly firmwareRight: string | null;
  readonly lastAck: G2SettingAck | null;
  readonly pending: boolean;
}

export interface G2Snapshot {
  readonly right: LinkSnapshot;
  readonly left: LinkSnapshot;
  readonly auth: OperationState;
  readonly pipeRole: OperationState;
  readonly timeSync: G2TimeSyncState;
  readonly settings: G2SettingsState;
  readonly configRequested: boolean;
}

export type OsBondStatus = 'idle' | 'pending' | 'bonded' | 'skipped' | 'failed';

export interface R1OsBondState {
  readonly status: OsBondStatus;
  readonly supported: boolean;
  readonly detail: string;
}

export interface R1BindingState {
  readonly available: boolean;
  readonly detail: string;
}

export interface R1Snapshot {
  readonly link: LinkSnapshot;
  readonly pair: OperationState;
  readonly timeSync: R1TimeSyncState;
  readonly osBond: R1OsBondState;
  readonly g2Binding: R1BindingState;
}

export type FeatureSnapshotKey = 'ai' | 'g2-apps' | 'tools-settings' | 'health-firmware';

export interface ScanSnapshot {
  readonly status: 'idle' | 'scanning' | 'error';
  readonly devices: readonly ScannedDevice[];
  readonly error: string | null;
}

export interface ErrorState {
  readonly code: string;
  readonly message: string;
  readonly source: string;
  readonly at: number;
}

/** Bluetooth permission and adapter state, as the last access check found it. */
export type BluetoothAccess =
  | { readonly status: 'unchecked' | 'checking' | 'ready' }
  | { readonly status: 'blocked'; readonly code: string; readonly message: string };

export interface CompanionSnapshot {
  readonly backend: TransportBackend | null;
  readonly executesFirmware: boolean | null;
  readonly capabilities: TransportCapabilities | null;
  readonly configError: string | null;
  readonly bluetooth: BluetoothAccess;
  readonly scan: ScanSnapshot;
  readonly g2: G2Snapshot;
  readonly r1: R1Snapshot;
  readonly logs: readonly LogEntry[];
  readonly features: Readonly<Partial<Record<FeatureSnapshotKey, unknown>>>;
  readonly errorState: ErrorState | null;
  readonly disposed: boolean;
}

export interface TransportSummary {
  readonly backend: TransportBackend | null;
  readonly executesFirmware: boolean | null;
  readonly capabilities: TransportCapabilities | null;
}

export function idleLink(role: ActiveRole): LinkSnapshot {
  return {
    role,
    device: null,
    phase: 'disconnected',
    connected: false,
    ready: false,
    generation: null,
    mtu: null,
    error: null,
    ignoredNotifications: 0,
    discoveredGatt: null,
  };
}

export function idleOperation(): OperationState {
  return { status: 'idle', result: null, error: null };
}

export function idleG2TimeSync(): G2TimeSyncState {
  return {
    ...idleOperation(),
    unixSec: null,
    timezoneQuarterHours: null,
  };
}

export function idleR1TimeSync(): R1TimeSyncState {
  return {
    ...idleOperation(),
    unixSec: null,
    timezoneHours: null,
  };
}

export function idleG2Settings(): G2SettingsState {
  return {
    brightness: null,
    autoBrightness: null,
    silentMode: null,
    wearDetection: null,
    battery: null,
    firmwareLeft: null,
    firmwareRight: null,
    lastAck: null,
    pending: false,
  };
}

export function idleG2Snapshot(): G2Snapshot {
  return {
    right: idleLink('g2_r'),
    left: idleLink('g2_l'),
    auth: idleOperation(),
    pipeRole: idleOperation(),
    timeSync: idleG2TimeSync(),
    settings: idleG2Settings(),
    configRequested: false,
  };
}

export function idleR1Snapshot(): R1Snapshot {
  return {
    link: idleLink('r1'),
    pair: idleOperation(),
    timeSync: idleR1TimeSync(),
    osBond: { status: 'idle', supported: false, detail: 'Not attempted' },
    g2Binding: { available: false, detail: 'Not available' },
  };
}

export function createInitialSnapshot(): CompanionSnapshot {
  return {
    backend: null,
    executesFirmware: null,
    capabilities: null,
    configError: null,
    bluetooth: { status: 'unchecked' },
    scan: { status: 'idle', devices: [], error: null },
    g2: idleG2Snapshot(),
    r1: idleR1Snapshot(),
    logs: [],
    features: {},
    errorState: null,
    disposed: false,
  };
}

export function linkFor(current: CompanionSnapshot, role: ActiveRole): LinkSnapshot {
  if (role === 'g2_r') return current.g2.right;
  if (role === 'g2_l') return current.g2.left;
  return current.r1.link;
}

export function patchLink(
  current: CompanionSnapshot,
  role: ActiveRole,
  patch: Partial<LinkSnapshot>,
): CompanionSnapshot {
  if (role === 'g2_r') {
    return { ...current, g2: { ...current.g2, right: { ...current.g2.right, ...patch } } };
  }
  if (role === 'g2_l') {
    return { ...current, g2: { ...current.g2, left: { ...current.g2.left, ...patch } } };
  }
  return { ...current, r1: { ...current.r1, link: { ...current.r1.link, ...patch } } };
}

export function patchG2(current: CompanionSnapshot, patch: Partial<G2Snapshot>): CompanionSnapshot {
  return { ...current, g2: { ...current.g2, ...patch } };
}

export function patchSettings(
  current: CompanionSnapshot,
  patch: Partial<G2SettingsState>,
): CompanionSnapshot {
  return {
    ...current,
    g2: { ...current.g2, settings: { ...current.g2.settings, ...patch } },
  };
}

export function patchR1(current: CompanionSnapshot, patch: Partial<R1Snapshot>): CompanionSnapshot {
  return { ...current, r1: { ...current.r1, ...patch } };
}

export function clearError(current: CompanionSnapshot, source: string): CompanionSnapshot {
  if (current.errorState === null || current.errorState.source !== source) return current;
  return { ...current, errorState: null };
}
