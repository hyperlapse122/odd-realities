import { evaluateG2Binding } from './binding.js';
import type { TransportCapabilities } from '../transport.js';
import type {
  ActiveRole,
  CompanionSnapshot,
  G2SettingsState,
  LinkSnapshot,
  OperationState,
  R1BindingState,
  R1TimeSyncState,
} from './types.js';

export function roleDisplayName(role: ActiveRole): string {
  if (role === 'g2_r') return 'G2 right';
  if (role === 'g2_l') return 'G2 left';
  return 'Ring R1';
}

export function backendText(snapshot: CompanionSnapshot): string {
  return `Backend: ${snapshot.backend ?? 'unavailable'}`;
}

export function executesFirmwareText(snapshot: CompanionSnapshot): string {
  if (snapshot.executesFirmware === null) return 'Executes firmware: unknown';
  return `Executes firmware: ${snapshot.executesFirmware ? 'true' : 'false'}`;
}

export function capabilitiesText(snapshot: CompanionSnapshot): string {
  const capabilities = snapshot.capabilities;
  if (capabilities === null) return 'Bond control: unavailable · MAC addresses: unavailable';
  const addresses = capabilities.modeledRingBinding ? 'synthetic' : capabilities.macAddress ? 'yes' : 'no';
  return `Bond control: ${capabilities.bondControl ? 'yes' : 'no'} · MAC addresses: ${addresses}`;
}

export function deviceCapabilitiesText(snapshot: CompanionSnapshot): string {
  const capabilities = snapshot.capabilities;
  if (capabilities === null) return 'Device features: unavailable';
  return [
    `G2 left microphone: ${capabilities.g2LeftMic ? 'yes' : 'no'}`,
    `G2 firmware update: ${capabilities.g2Ota ? 'yes' : 'no'}`,
    `R1 firmware update: ${capabilities.r1Dfu ? 'yes' : 'no'}`,
  ].join(' · ');
}

export function scanStatusText(snapshot: CompanionSnapshot): string {
  if (snapshot.scan.status === 'scanning') {
    return `Scan: scanning (${snapshot.scan.devices.length} found)`;
  }
  if (snapshot.scan.status === 'error') {
    return `Scan: error (${snapshot.scan.error ?? 'unknown'})`;
  }
  return `Scan: idle (${snapshot.scan.devices.length} found)`;
}

export function linkStateText(link: LinkSnapshot): string {
  const name = roleDisplayName(link.role);
  const parts: string[] = [link.phase];
  if (link.generation !== null) parts.push(`gen ${link.generation}`);
  if (link.mtu !== null) parts.push(`MTU ${link.mtu}`);
  const base = `${name}: ${parts.join(' · ')}`;
  if (link.error !== null) return `${base} (${link.error})`;
  return base;
}

export function operationText(prefix: string, state: OperationState, okWord: string): string {
  if (state.status === 'ok') return `${prefix}: ${okWord}`;
  if (state.status === 'pending') return `${prefix}: pending`;
  if (state.status === 'failed') return `${prefix}: failed (${state.error ?? 'unknown error'})`;
  return `${prefix}: idle`;
}

export function g2AuthText(snapshot: CompanionSnapshot): string {
  return operationText('G2 auth', snapshot.g2.auth, 'authenticated');
}

export function g2TimeSyncText(snapshot: CompanionSnapshot): string {
  const state = snapshot.g2.timeSync;
  const base = operationText('G2 time sync', state, 'synced');
  return appendTimeDetails(base, state.status, state.unixSec, state.timezoneQuarterHours, 'qh');
}

export function g2PipeRoleText(snapshot: CompanionSnapshot): string {
  return operationText('G2 pipe role', snapshot.g2.pipeRole, 'set');
}

function appendTimeDetails(
  base: string,
  status: OperationState['status'],
  unixSec: number | null,
  timezone: number | null,
  unit: string,
): string {
  if (status !== 'ok' || unixSec === null) return base;
  const zone = timezone === null ? '?' : formatTimezone(timezone, unit);
  return `${base} (unix ${unixSec}, tz ${zone})`;
}

function formatTimezone(value: number, unit: string): string {
  const sign = value >= 0 ? '+' : '';
  return `${sign}${value} ${unit}`;
}

function booleanText(value: boolean | null): string {
  if (value === null) return '-';
  return value ? 'on' : 'off';
}

export function g2SettingsText(settings: G2SettingsState): string {
  const brightness = settings.brightness === null ? '-' : String(settings.brightness);
  const base = `Brightness: ${brightness} · Silent: ${booleanText(settings.silentMode)} · Wear: ${booleanText(settings.wearDetection)}`;
  return settings.pending ? `${base} · awaiting ack` : base;
}

export function r1PairText(snapshot: CompanionSnapshot): string {
  return operationText('R1 pair', snapshot.r1.pair, 'paired');
}

export function r1TimeSyncText(snapshot: CompanionSnapshot): string {
  const state: R1TimeSyncState = snapshot.r1.timeSync;
  const base = operationText('R1 time sync', state, 'synced');
  return appendTimeDetails(base, state.status, state.unixSec, state.timezoneHours, 'h');
}

export function r1OsBondText(snapshot: CompanionSnapshot): string {
  const bond = snapshot.r1.osBond;
  if (bond.status === 'bonded') return `R1 OS bond: bonded (${bond.detail})`;
  if (bond.status === 'failed') return `R1 OS bond: failed (${bond.detail})`;
  if (bond.status === 'pending') return 'R1 OS bond: pending';
  if (bond.status === 'skipped') return `R1 OS bond: not used (${bond.detail})`;
  return 'R1 OS bond: not attempted';
}

export function r1BindingText(snapshot: CompanionSnapshot): string {
  const binding = snapshot.capabilities?.modeledRingBinding
    ? evaluateG2Binding(snapshot) : snapshot.r1.g2Binding;
  if (binding.available) return `R1 to G2 binding: available (${binding.detail})`;
  return `R1 to G2 binding: unavailable (${binding.detail})`;
}

export function errorStateText(snapshot: CompanionSnapshot): string {
  const error = snapshot.errorState;
  if (error === null) return 'Error state: none';
  return `Error state: ${error.code} (${error.source}) - ${error.message}`;
}

export function lastLogText(snapshot: CompanionSnapshot): string {
  const entry = snapshot.logs[0];
  if (entry === undefined) return 'Last log: none';
  return `Last log: ${entry.label} · ${entry.summary}`;
}

export function logEntryText(entry: CompanionSnapshot['logs'][number]): string {
  const hex = entry.hex === null ? '' : ` · ${entry.hex}`;
  return `${entry.dir}/${entry.tag} ${entry.label} · ${entry.summary}${hex}`;
}

/**
 * Real G2 binding requires OS-level bonding plus MAC addresses for both lenses.
 * CoreBluetooth IDs are per-app UUIDs and must never be forwarded as MACs.
 */
export function g2BindingState(capabilities: TransportCapabilities | null): R1BindingState {
  if (capabilities === null) {
    return { available: false, detail: 'no transport capabilities' };
  }
  if (capabilities.backend === 'hardware' && !capabilities.macAddress) {
    return { available: false, detail: 'iOS exposes CoreBluetooth UUIDs, not MAC addresses' };
  }
  if (capabilities.backend === 'hardware' && !capabilities.bondControl) {
    return { available: false, detail: 'OS bonding is unavailable on this Android device' };
  }
  if (capabilities.modeledRingBinding) {
    return { available: false, detail: 'needs modeled R1 pairing and both synthetic G2 lens addresses' };
  }
  if (capabilities.backend !== 'hardware') {
    return { available: false, detail: `${capabilities.backend} backend has no real hardware MAC/bond binding` };
  }
  return { available: false, detail: 'needs the R1 OS bond and both G2 MAC addresses' };
}

export function canSendG2Commands(snapshot: CompanionSnapshot): boolean {
  return (
    snapshot.g2.right.ready
    && snapshot.g2.right.connected
    && snapshot.g2.auth.status === 'ok'
  );
}

export function canSendG2SettingCommands(snapshot: CompanionSnapshot): boolean {
  return canSendG2Commands(snapshot) && !snapshot.g2.settings.pending;
}

export function canSyncRingTime(snapshot: CompanionSnapshot): boolean {
  return snapshot.r1.link.connected && snapshot.r1.pair.status === 'ok';
}

export function canRetryG2Auth(snapshot: CompanionSnapshot): boolean {
  return snapshot.g2.right.connected;
}

export function hasActiveG2Link(snapshot: CompanionSnapshot): boolean {
  return snapshot.g2.right.connected || snapshot.g2.left.connected
    || snapshot.g2.right.phase === 'connecting' || snapshot.g2.left.phase === 'connecting';
}

export function hasActiveR1Link(snapshot: CompanionSnapshot): boolean {
  return snapshot.r1.link.connected || snapshot.r1.link.phase === 'connecting';
}
