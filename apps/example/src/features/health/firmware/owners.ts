import { DeviceClassifier, Side } from '@hyperlapse122/odd-realities-protocol';
import {
  type G2FeatureMessage,
  type G2FeatureOwner,
  type R1FeatureMessage,
  type R1FeatureOwner,
  type SessionHost,
  type ActiveRole,
  type CompanionSnapshot,
} from '@hyperlapse122/odd-realities-react-native/session';
import type { ScannedDevice } from '@hyperlapse122/odd-realities-react-native/transport';
import { FirmwareProvisioner, type FirmwareCachePort } from './cache';
import {
  G2OtaTransfer,
  type G2OtaLogEvent,
  type G2OtaTiming,
} from './g2-ota';
import { R1DfuTransfer, type R1DfuLogEvent, type R1DfuTiming } from './r1-dfu';
import { patchFirmwareState } from '../state';
import type { G2OtaState, G2OtaVerification, R1DfuState } from './types';
import { firmwareTarget, idleG2OtaState, idleR1DfuState } from './types';
import type { FirmwareTransportPort } from './transport';
import type {
  FirmwarePins,
  FirmwareVerifierPort,
} from './verify';

/**
 * Disconnects the session's own link for a role, as Kotlin calls
 * disconnectG2()/disconnectRing() before OTA/DFU. Supplied by session wiring.
 */
export type ReleaseSessionRole = (role: ActiveRole) => Promise<void>;

const G2_SESSION_ROLES: readonly ActiveRole[] = ['g2_r', 'g2_l'];
const R1_SESSION_ROLES: readonly ActiveRole[] = ['r1'];

async function releaseSessionRoles(
  release: ReleaseSessionRole,
  roles: readonly ActiveRole[],
): Promise<string | null> {
  try {
    for (const role of roles) await release(role);
    return null;
  } catch (error) {
    return `Could not release the session ${roles.join('+')} link: ${
      error instanceof Error ? error.message : String(error)
    }`;
  }
}

export interface FirmwareFeatureDeps {
  readonly releaseSessionRole: ReleaseSessionRole;
  readonly transport?: FirmwareTransportPort;
  readonly cache?: FirmwareCachePort;
  readonly verifier?: FirmwareVerifierPort;
  readonly pins?: FirmwarePins;
  readonly g2Timing?: Partial<G2OtaTiming>;
  readonly r1Timing?: Partial<R1DfuTiming>;
  readonly now?: () => number;
  /** Optional fully built provisioner override (tests/integration). */
  readonly provisioner?: FirmwareProvisioner;
}

type FirmwareRole = 'g2_l' | 'g2_r' | 'r1';

const ROLE_NAMES: Readonly<Record<ScannedDevice['role'], string>> = {
  g2_l: 'the G2 left lens',
  g2_r: 'the G2 right lens',
  r1: 'the R1 ring',
  unknown: 'an unrecognized device',
};

/** Where a firmware start goes: the device the address names, or a reason it cannot go there. */
type TargetResolution =
  | { readonly kind: 'device'; readonly device: ScannedDevice }
  | { readonly kind: 'rejected'; readonly code: 'device_not_found' | 'wrong_device_role'; readonly message: string };

function linkedDevice(snapshot: CompanionSnapshot, role: FirmwareRole): ScannedDevice | null {
  if (role === 'r1') return snapshot.r1.link.device;
  return role === 'g2_l' ? snapshot.g2.left.device : snapshot.g2.right.device;
}

/**
 * A blank address means the linked device for the role, else the first scanned one.
 * A typed address must name a known device of that role; it never falls back to another device.
 */
function resolveTarget(snapshot: CompanionSnapshot, role: FirmwareRole, address: string | undefined): TargetResolution {
  const known = [linkedDevice(snapshot, 'g2_r'), linkedDevice(snapshot, 'g2_l'), linkedDevice(snapshot, 'r1'), ...snapshot.scan.devices]
    .filter((device): device is ScannedDevice => device !== null);
  const wanted = address?.trim().toUpperCase() ?? '';
  if (wanted.length === 0) {
    const device = linkedDevice(snapshot, role) ?? known.find((candidate) => candidate.role === role);
    return device === undefined
      ? { kind: 'rejected', code: 'device_not_found', message: `No device available for ${ROLE_NAMES[role]}` }
      : { kind: 'device', device };
  }
  const named = known.filter((device) => device.address?.toUpperCase() === wanted);
  const device = named.find((candidate) => candidate.role === role);
  if (device !== undefined) return { kind: 'device', device };
  if (named.length > 0) {
    return {
      kind: 'rejected',
      code: 'wrong_device_role',
      message: `${wanted} is ${ROLE_NAMES[named[0]!.role]}, not ${ROLE_NAMES[role]}`,
    };
  }
  return { kind: 'rejected', code: 'device_not_found', message: `${wanted} is not a scanned or connected device; scan first` };
}

function failedG2State(
  current: G2OtaState,
  target: ScannedDevice,
  side: 'LEFT' | 'RIGHT',
  code: string,
  message: string,
): G2OtaState {
  return {
    ...current,
    status: 'failed',
    verification: null,
    phase: 'failed',
    label: `G2 OTA failed: ${message}`,
    error: { code, message },
    target: firmwareTarget(target, side),
    side,
  };
}

function failedR1State(
  current: R1DfuState,
  target: ScannedDevice | null,
  code: string,
  message: string,
): R1DfuState {
  return {
    ...current,
    status: 'failed',
    phase: 'failed',
    label: `R1 DFU failed: ${message}`,
    error: { code, message },
    ...(target === null ? {} : { target: firmwareTarget(target, null) }),
  };
}

function cancelledG2State(current: G2OtaState, target: ScannedDevice, side: 'LEFT' | 'RIGHT'): G2OtaState {
  return {
    ...current,
    status: 'cancelled',
    verification: null,
    phase: 'cancelled',
    label: 'G2 OTA cancelled',
    error: null,
    target: firmwareTarget(target, side),
    side,
  };
}

function cancelledR1State(current: R1DfuState, target: ScannedDevice): R1DfuState {
  return {
    ...current,
    status: 'cancelled',
    phase: 'cancelled',
    label: 'R1 DFU cancelled',
    error: null,
    target: firmwareTarget(target, null),
  };
}

function resolveProvisioner(deps: FirmwareFeatureDeps): FirmwareProvisioner {
  if (deps.provisioner !== undefined) return deps.provisioner;
  if (deps.cache === undefined) {
    throw new Error('FirmwareFeature requires a FirmwareCachePort (or explicit provisioner)');
  }
  return new FirmwareProvisioner({
    cache: deps.cache,
    ...(deps.verifier !== undefined ? { verifier: deps.verifier } : {}),
    ...(deps.pins !== undefined ? { pins: deps.pins } : {}),
  });
}

export class G2OtaOwner implements G2FeatureOwner {
  private readonly host: SessionHost;
  private readonly transfer: G2OtaTransfer;
  private readonly releaseSessionRole: ReleaseSessionRole;
  /** Set from session release through transfer end, so cancel/dispose reach every phase. */
  private run: AbortController | null = null;
  private running: Promise<void> | null = null;
  /** Counts started runs, so reset can tell whether a new one began while it waited. */
  private runsStarted = 0;
  private pendingReadback: { device: ScannedDevice; left: string | null; right: string | null; generation: number | null } | null = null;
  private disposed = false;

  constructor(host: SessionHost, deps: FirmwareFeatureDeps) {
    this.host = host;
    this.releaseSessionRole = deps.releaseSessionRole;
    if (deps.transport === undefined) {
      throw new Error('G2OtaOwner requires FirmwareTransportPort');
    }
    const transport = deps.transport;
    this.transfer = new G2OtaTransfer({
      transport,
      provisioner: resolveProvisioner(deps),
      ...(deps.g2Timing !== undefined ? { timing: deps.g2Timing } : {}),
      ...(deps.now !== undefined ? { now: deps.now } : {}),
      onState: (state) => {
        patchFirmwareState(this.host, (firmware) => ({ ...firmware, g2Ota: state }));
      },
      onLog: (event) => this.log(event),
    });
    patchFirmwareState(this.host, (firmware) => ({
      ...firmware,
      g2Ota: this.transfer.currentState,
    }));
  }

  private log(event: G2OtaLogEvent): void {
    this.host.appendLog({
      dir: 'SYS',
      tag: 'OTA',
      label: event.label,
      summary: event.summary,
    });
  }

  private reportFailure(role: 'g2_r' | 'g2_l', code: string, message: string): void {
    this.host.reportFailure(role, code, message, 'G2_OTA_REJECTED');
  }

  async start(side: 'LEFT' | 'RIGHT', address?: string): Promise<void> {
    const role = side === 'LEFT' ? 'g2_l' : 'g2_r';
    const snapshot = this.host.getSnapshot();
    if (snapshot.disposed || this.disposed) {
      this.reportFailure(role, 'session_disposed', 'Session was disposed');
      return;
    }
    if (this.run !== null) {
      this.reportFailure(role, 'g2_ota_busy', 'A G2 OTA transfer is already running');
      return;
    }
    const target = resolveTarget(snapshot, role, address);
    if (target.kind === 'rejected') {
      const shown: ScannedDevice = { id: role, role, name: `G2 ${side}`, address: address?.trim() || null, rssi: null };
      patchFirmwareState(this.host, (firmware) => ({
        ...firmware,
        g2Ota: {
          ...failedG2State(firmware.g2Ota, shown, side, target.code, target.message),
          updatedAtMs: this.host.clock.date.now().getTime(),
        },
      }));
      this.reportFailure(role, target.code, target.message);
      return;
    }
    const run = new AbortController();
    this.pendingReadback = null;
    this.run = run;
    this.runsStarted += 1;
    const running = this.releaseAndTransfer(side, role, target.device, run.signal);
    this.running = running;
    try {
      await running;
    } finally {
      this.run = null;
      this.running = null;
      const pending = this.takePendingReadback();
      const link = this.host.getSnapshot().g2.right;
      if (pending && link.connected && link.ready && link.device?.id === pending.device.id && link.generation === pending.generation) {
        this.onG2VersionReadback(pending.device, pending.left, pending.right);
      }
    }
  }

  private takePendingReadback(): typeof this.pendingReadback {
    const pending = this.pendingReadback;
    this.pendingReadback = null;
    return pending;
  }

  private async releaseAndTransfer(
    side: 'LEFT' | 'RIGHT',
    role: 'g2_r' | 'g2_l',
    device: ScannedDevice,
    signal: AbortSignal,
  ): Promise<void> {
    this.log({ label: 'G2_OTA_RELEASE_SESSION', summary: `G2 ${side} update prep — disconnecting existing G2` });
    const releaseError = await releaseSessionRoles(this.releaseSessionRole, G2_SESSION_ROLES);
    if (signal.aborted) {
      patchFirmwareState(this.host, (firmware) => ({
        ...firmware,
        g2Ota: {
          ...cancelledG2State(firmware.g2Ota, device, side),
          updatedAtMs: this.host.clock.date.now().getTime(),
        },
      }));
      this.log({ label: 'G2_OTA_CANCELLED', summary: 'G2 OTA cancelled during session release' });
      return;
    }
    if (releaseError !== null) {
      patchFirmwareState(this.host, (firmware) => ({
        ...firmware,
        g2Ota: {
          ...failedG2State(firmware.g2Ota, device, side, 'session_release_failed', releaseError),
          updatedAtMs: this.host.clock.date.now().getTime(),
        },
      }));
      this.reportFailure(role, 'session_release_failed', releaseError);
      return;
    }
    try {
      await this.transfer.start(side, device);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'g2_ota_failed';
      this.reportFailure(role, code, message);
      return;
    }
    const result = this.transfer.currentState;
    if (result.status === 'failed' && result.error !== null) {
      this.host.apply((current) =>
        this.host.withError(current, role, result.error!.code, result.error!.message),
      );
    }
  }

  async cancel(): Promise<void> {
    this.run?.abort();
    await this.transfer.cancel();
  }

  /** Cancels any run and returns the OTA state to idle, like Kotlin clearOtaState. */
  async reset(): Promise<void> {
    const runsBefore = this.runsStarted;
    const running = this.running;
    await this.cancel();
    await running;
    if (this.runsStarted !== runsBefore) return;
    patchFirmwareState(this.host, (firmware) => ({
      ...firmware,
      g2Ota: { ...idleG2OtaState(), updatedAtMs: this.host.clock.date.now().getTime() },
    }));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.run?.abort();
    await this.transfer.dispose();
  }

  /** The transfer owns its FirmwareConnection, so session link loss never stops it. */
  cancelWaitersForRole(_role: ActiveRole, _code: string, _message: string): void {}

  cancelAllWaiters(_code: string, _message: string): void {
    void this.cancel();
  }

  onG2VersionReadback(device: ScannedDevice, left: string | null, right: string | null): void {
    if (this.disposed) return;
    if (this.run !== null) {
      if (this.transfer.currentState.status === 'restarting') {
        const link = this.host.getSnapshot().g2.right;
        if (link.connected && link.ready && link.device?.id === device.id) {
          this.pendingReadback = { device, left, right, generation: link.generation };
        }
      }
      return;
    }
    const leftLink = this.host.getSnapshot().g2.left;
    patchFirmwareState(this.host, (firmware) => {
      const ota = firmware.g2Ota;
      if (ota.verification === null || ota.verification.status === 'confirmed' || ota.target === null) {
        return firmware;
      }
      if (ota.side === 'LEFT') {
        const leftName = ota.target.name.trim().toUpperCase();
        const rightName = device.name.trim().toUpperCase();
        const matchesPair = DeviceClassifier.pairKey(leftName) === DeviceClassifier.pairKey(rightName)
          || DeviceClassifier.counterpartName(leftName, Side.LEFT) === rightName;
        if (!leftLink.ready || leftLink.device?.id !== ota.target.deviceId || !matchesPair) return firmware;
      } else if (ota.target.deviceId !== device.id) {
        return firmware;
      }

      const observedVersion = (ota.side === 'LEFT' ? left : right)?.trim();
      const verification: G2OtaVerification = !observedVersion
        ? { status: 'unavailable' }
        : { status: observedVersion === ota.version ? 'confirmed' : 'mismatch', observedVersion };
      const label = verification.status === 'unavailable'
        ? 'G2 OTA accepted. Installed version unavailable. Reconnect to try again.'
        : verification.status === 'confirmed'
          ? `G2 OTA confirmed. Installed version ${observedVersion}.`
          : `G2 OTA version mismatch. Expected ${ota.version}, reported ${observedVersion}.`;
      return {
        ...firmware,
        g2Ota: { ...ota, verification, label, updatedAtMs: this.host.clock.date.now().getTime() },
      };
    });
  }

  handleG2Message(_message: G2FeatureMessage): void {
    // G2 OTA uses the dedicated OTA DATA/CTRL GATT channels; normal app frames are out of scope.
  }
}

export class R1DfuOwner implements R1FeatureOwner {
  private readonly host: SessionHost;
  private readonly transfer: R1DfuTransfer;
  private readonly releaseSessionRole: ReleaseSessionRole;
  /** Set from session release through transfer end, so cancel/dispose reach every phase. */
  private run: AbortController | null = null;
  private running: Promise<void> | null = null;
  /** Counts started runs, so reset can tell whether a new one began while it waited. */
  private runsStarted = 0;
  private disposed = false;

  constructor(host: SessionHost, deps: FirmwareFeatureDeps) {
    this.host = host;
    this.releaseSessionRole = deps.releaseSessionRole;
    if (deps.transport === undefined) {
      throw new Error('R1DfuOwner requires FirmwareTransportPort');
    }
    const transport = deps.transport;
    this.transfer = new R1DfuTransfer({
      transport,
      provisioner: resolveProvisioner(deps),
      ...(deps.r1Timing !== undefined ? { timing: deps.r1Timing } : {}),
      ...(deps.now !== undefined ? { now: deps.now } : {}),
      onState: (state) => {
        patchFirmwareState(this.host, (firmware) => ({ ...firmware, r1Dfu: state }));
      },
      onLog: (event) => this.log(event),
    });
    patchFirmwareState(this.host, (firmware) => ({
      ...firmware,
      r1Dfu: this.transfer.currentState,
    }));
  }

  private log(event: R1DfuLogEvent): void {
    this.host.appendLog({
      dir: 'SYS',
      tag: 'DFU',
      label: event.label,
      summary: event.summary,
    });
  }

  private reportFailure(code: string, message: string): void {
    this.host.reportFailure('r1', code, message, 'R1_DFU_REJECTED');
  }

  async start(address?: string): Promise<void> {
    const snapshot = this.host.getSnapshot();
    if (snapshot.disposed || this.disposed) {
      this.reportFailure('session_disposed', 'Session was disposed');
      return;
    }
    if (this.run !== null) {
      this.reportFailure('r1_dfu_busy', 'An R1 DFU transfer is already running');
      return;
    }
    if (snapshot.backend !== 'renode') {
      this.reportFailure('r1_image_unavailable', 'R1 DFU is available only in Renode until hardware transfer and signer verification are established');
      return;
    }
    if (snapshot.r1.osBond.status === 'failed') {
      const message = `R1 DFU requires a confirmed OS bond/security: ${snapshot.r1.osBond.detail}`;
      patchFirmwareState(this.host, (firmware) => ({
        ...firmware,
        r1Dfu: {
          ...failedR1State(firmware.r1Dfu, linkedDevice(snapshot, 'r1'), 'r1_dfu_bond_failed', message),
          updatedAtMs: this.host.clock.date.now().getTime(),
        },
      }));
      this.reportFailure('r1_dfu_bond_failed', message);
      return;
    }
    const target = resolveTarget(snapshot, 'r1', address);
    if (target.kind === 'rejected') {
      patchFirmwareState(this.host, (firmware) => ({
        ...firmware,
        r1Dfu: {
          ...failedR1State(firmware.r1Dfu, null, target.code, target.message),
          updatedAtMs: this.host.clock.date.now().getTime(),
        },
      }));
      this.reportFailure(target.code, target.message);
      return;
    }
    const run = new AbortController();
    this.run = run;
    this.runsStarted += 1;
    const running = this.releaseAndTransfer(target.device, run.signal);
    this.running = running;
    try {
      await running;
    } finally {
      this.run = null;
      this.running = null;
    }
  }

  private async releaseAndTransfer(device: ScannedDevice, signal: AbortSignal): Promise<void> {
    this.log({ label: 'R1_DFU_RELEASE_SESSION', summary: 'R1 DFU prep — disconnecting existing R1' });
    const releaseError = await releaseSessionRoles(this.releaseSessionRole, R1_SESSION_ROLES);
    if (signal.aborted) {
      patchFirmwareState(this.host, (firmware) => ({
        ...firmware,
        r1Dfu: {
          ...cancelledR1State(firmware.r1Dfu, device),
          updatedAtMs: this.host.clock.date.now().getTime(),
        },
      }));
      this.log({ label: 'R1_DFU_CANCELLED', summary: 'R1 DFU cancelled during session release' });
      return;
    }
    if (releaseError !== null) {
      patchFirmwareState(this.host, (firmware) => ({
        ...firmware,
        r1Dfu: {
          ...failedR1State(firmware.r1Dfu, device, 'session_release_failed', releaseError),
          updatedAtMs: this.host.clock.date.now().getTime(),
        },
      }));
      this.reportFailure('session_release_failed', releaseError);
      return;
    }
    try {
      await this.transfer.start(device);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'r1_dfu_failed';
      this.reportFailure(code, message);
      return;
    }
    const result = this.transfer.currentState;
    if (result.status === 'failed' && result.error !== null) {
      this.host.apply((current) =>
        this.host.withError(current, 'r1', result.error!.code, result.error!.message),
      );
    }
  }

  async cancel(): Promise<void> {
    this.run?.abort();
    await this.transfer.cancel();
  }

  /** Cancels any run and returns the DFU state to idle, like Kotlin clearOtaState. */
  async reset(): Promise<void> {
    const runsBefore = this.runsStarted;
    const running = this.running;
    await this.cancel();
    await running;
    if (this.runsStarted !== runsBefore) return;
    patchFirmwareState(this.host, (firmware) => ({
      ...firmware,
      r1Dfu: { ...idleR1DfuState(), updatedAtMs: this.host.clock.date.now().getTime() },
    }));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.run?.abort();
    await this.transfer.dispose();
  }

  /** The transfer owns its FirmwareConnection, so session link loss never stops it. */
  cancelWaitersForRole(_role: ActiveRole, _code: string, _message: string): void {}

  cancelAllWaiters(_code: string, _message: string): void {
    void this.cancel();
  }

  handleR1Message(_message: R1FeatureMessage): void {
    // DFU runs on the FE59 control/packet channels, not R1 main notifications.
  }
}

export interface FirmwareFeature {
  readonly g2Owner: G2OtaOwner;
  readonly r1Owner: R1DfuOwner;
  startG2Ota(side: 'LEFT' | 'RIGHT', address?: string): Promise<void>;
  cancelG2Ota(): Promise<void>;
  startR1Dfu(address?: string): Promise<void>;
  cancelR1Dfu(): Promise<void>;
  resetFirmwareState(): Promise<void>;
  dispose(): Promise<void>;
}

export function createFirmwareFeature(host: SessionHost, deps: FirmwareFeatureDeps): FirmwareFeature {
  const provisioner = resolveProvisioner(deps);
  const sharedDeps: FirmwareFeatureDeps = { ...deps, provisioner };
  const g2Owner = new G2OtaOwner(host, sharedDeps);
  const r1Owner = new R1DfuOwner(host, sharedDeps);
  return {
    g2Owner,
    r1Owner,
    startG2Ota: (side, address) => g2Owner.start(side, address),
    cancelG2Ota: () => g2Owner.cancel(),
    startR1Dfu: (address) => r1Owner.start(address),
    cancelR1Dfu: () => r1Owner.cancel(),
    resetFirmwareState: async () => {
      await Promise.all([g2Owner.reset(), r1Owner.reset()]);
    },
    dispose: async () => {
      await Promise.all([g2Owner.dispose(), r1Owner.dispose()]);
    },
  };
}
