import {
  GoMoreLocal,
  R1HealthProtocol,
  RingProtocol,
  RingV2,
  encodeHex,
  type ObservedHealth,
  type R1HealthFrameUi,
  type RingGetAlgoKey,
  type RingPacket,
} from '@hyperlapse122/odd-realities-protocol';

import {
  type R1FeatureMessage,
  type R1FeatureOwner,
  type R1Link,
  type ActiveLink,
  type SessionHost,
  ResponseWaiterSet,
  type CompanionSnapshot,
  errorMessageOf,
  evaluateG2Binding,
} from '@hyperlapse122/odd-realities-react-native/session';
import { buildHealthFrame } from './frame-parser';
import {
  GOMORE_PKEY_FILE,
  GoMoreRawRepository,
  READY_JSON_FILE,
  type TextFileStorage,
} from './raw-storage';
import { patchHealthState, withOperation } from './state';
import type {
  GoMoreKeyState,
  HealthOperationState,
  HealthOperationStatus,
  HealthState,
  R1CentralDelegate,
  R1ConfigState,
} from './types';

export interface R1HealthOwnerDeps {
  readonly r1Link: R1Link;
  readonly storage: TextFileStorage;
  readonly repository?: GoMoreRawRepository;
  readonly r1Delegate?: R1CentralDelegate;
  readonly deviceSeed?: {
    readonly serial?: string | null;
  };
}

interface ExpectedWire {
  readonly moduleWire: number;
  readonly cmdWire: number;
  readonly subWire: number;
}

class R1ActionFailure extends Error {
  readonly code: string;
  readonly reportLabel: string;

  constructor(code: string, message: string, reportLabel: string) {
    super(message);
    this.name = 'R1ActionFailure';
    this.code = code;
    this.reportLabel = reportLabel;
  }
}

function matchesExactAck(packet: RingPacket, expected: ExpectedWire, seq: number): boolean {
  if (!packet.v2 || (packet.status & 0x01) === 0) return false;
  return (
    packet.seq === seq
    && packet.module === expected.moduleWire
    && packet.cmd === expected.cmdWire
    && packet.sub === expected.subWire
  );
}

function wireForCommand(
  moduleOrdinal: number,
  cmdOrdinal: number,
  subOrdinal: number,
): ExpectedWire {
  const subWire = RingV2.subWire(cmdOrdinal, subOrdinal);
  if (subWire === null) {
    throw new RangeError(`unknown R1 sub ordinal ${subOrdinal} for cmd ${cmdOrdinal}`);
  }
  return {
    moduleWire: RingV2.moduleWire(moduleOrdinal),
    cmdWire: RingV2.cmdWire(cmdOrdinal),
    subWire,
  };
}

const SYSTEM_WIRE = {
  algoKeyStatus: { moduleWire: 1, cmdWire: 0, subWire: 11 },
  algoKeySet: { moduleWire: 1, cmdWire: 0, subWire: 12 },
  config1: { moduleWire: 1, cmdWire: 0, subWire: 14 },
  config2: { moduleWire: 1, cmdWire: 0, subWire: 15 },
  linkToGlasses: { moduleWire: 1, cmdWire: 0, subWire: 10 },
} satisfies Record<string, ExpectedWire>;

interface HealthCommandSpec {
  readonly wire: ExpectedWire;
  readonly build: (seq: number, setMethod?: boolean) => Uint8Array;
  readonly logLabel: string;
  readonly summary: string;
}

const DAILY_SELECTOR = R1HealthProtocol.daySelectorPayload(0);

function healthSpec(
  wire: ExpectedWire,
  build: HealthCommandSpec['build'],
  logLabel: string,
  summary: string,
): HealthCommandSpec {
  return { wire, build, logLabel, summary };
}

const HEALTH_COMMANDS = {
  heartRateTest: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_HEART_RATE, RingV2.SUB_HEART_RATE_TEST_OPEN),
    (seq, setMethod) => R1HealthProtocol.heartRateTestOpen(seq, setMethod),
    'R1_HR_TEST',
    'Heart rate test start (cmd1/sub4)',
  ),
  heartRateStop: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_HEART_RATE, RingV2.SUB_HEART_RATE_TEST_CLOSE),
    (seq, setMethod) => R1HealthProtocol.heartRateTestClose(seq, setMethod),
    'R1_HR_STOP',
    'Heart rate test stop (cmd1/sub5)',
  ),
  hrvTest: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_HRV, RingV2.SUB_HRV_TEST_OPEN),
    (seq, setMethod) => R1HealthProtocol.hrvTestOpen(seq, setMethod),
    'R1_HRV_TEST',
    'HRV test start (cmd4/sub4)',
  ),
  spo2Test: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_SPO2, RingV2.SUB_SPO2_TEST_OPEN),
    (seq, setMethod) => R1HealthProtocol.spo2TestOpen(seq, setMethod),
    'R1_SPO2_TEST',
    'SpO2 test start (cmd2/sub4)',
  ),
  vivoTest: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_VIVO, RingV2.SUB_VIVO_TEST_OPEN),
    (seq, setMethod) => R1HealthProtocol.vivoTestOpen(seq, setMethod),
    'R1_VIVO_TEST',
    'Vivo test start (cmd9/sub2)',
  ),
  forceAwake: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_SLEEP, RingV2.SUB_FORCE_AWAKE),
    (seq, setMethod) => R1HealthProtocol.forceAwakeSleep(seq, setMethod),
    'R1_FORCE_AWAKE',
    'Force wake from sleep (cmd6/sub2)',
  ),
  sportStart: healthSpec(
    wireForCommand(RingV2.MOD_SPORT, RingV2.CMD_SPORT_RUN_CTRL, RingV2.SUB_SPORT_RUN_START),
    (seq) => R1HealthProtocol.sportRunStart(seq),
    'R1_SPORT_START',
    'Sport run start (cmd7/sub0)',
  ),
  sportStop: healthSpec(
    wireForCommand(RingV2.MOD_SPORT, RingV2.CMD_SPORT_RUN_CTRL, RingV2.SUB_SPORT_RUN_STOP),
    (seq) => R1HealthProtocol.sportRunStop(seq),
    'R1_SPORT_STOP',
    'Sport run stop (cmd7/sub1)',
  ),
  activityDaily: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_ACTIVITY, RingV2.SUB_DAILY),
    (seq) => R1HealthProtocol.activityDaily(seq, DAILY_SELECTOR),
    'R1_HEALTH_DAILY',
    'activityDaily(cmd5)',
  ),
  sleepDaily: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_SLEEP, RingV2.SUB_DAILY),
    (seq) => R1HealthProtocol.sleepDaily(seq, DAILY_SELECTOR),
    'R1_HEALTH_DAILY',
    'sleepDaily(cmd6)',
  ),
  temperatureDaily: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_TEMPERATURE, RingV2.SUB_DAILY),
    (seq) => R1HealthProtocol.temperatureDaily(seq, DAILY_SELECTOR),
    'R1_HEALTH_DAILY',
    'temperatureDaily(cmd3)',
  ),
  heartRateDaily: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_HEART_RATE, RingV2.SUB_DAILY),
    (seq) => RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_HEART_RATE,
      RingV2.SUB_DAILY,
      DAILY_SELECTOR,
    ),
    'R1_HEALTH_DAILY',
    'heartRateDaily(cmd1)',
  ),
  spo2Daily: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_SPO2, RingV2.SUB_DAILY),
    (seq) => RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_SPO2,
      RingV2.SUB_DAILY,
      DAILY_SELECTOR,
    ),
    'R1_HEALTH_DAILY',
    'spo2Daily(cmd2)',
  ),
  hrvDaily: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_HRV, RingV2.SUB_DAILY),
    (seq) => RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_HRV,
      RingV2.SUB_DAILY,
      DAILY_SELECTOR,
    ),
    'R1_HEALTH_DAILY',
    'hrvDaily(cmd4)',
  ),
  activityAllDay: healthSpec(
    wireForCommand(RingV2.MOD_HEALTH, RingV2.CMD_ACTIVITY, RingV2.SUB_ALL_DAY_ACTIVITY),
    (seq) => R1HealthProtocol.activityAllDay(seq, DAILY_SELECTOR),
    'R1_HEALTH_ALLDAY',
    'activityAllDay(cmd5/sub2)',
  ),
} as const;

const STOCK_R1_VERSION = '2.5.0.0005';
const R1_251_VERSION = '2.5.1.0007';
const lacksHealthAcknowledgment = (version: string) => version === STOCK_R1_VERSION || version === R1_251_VERSION;
const STOCK_SET_COMMANDS: readonly HealthCommandSpec[] = [
  HEALTH_COMMANDS.heartRateTest,
  HEALTH_COMMANDS.heartRateStop,
  HEALTH_COMMANDS.spo2Test,
  HEALTH_COMMANDS.hrvTest,
  HEALTH_COMMANDS.vivoTest,
  HEALTH_COMMANDS.forceAwake,
];

const DAILY_HEALTH_SPECS: readonly HealthCommandSpec[] = [
  HEALTH_COMMANDS.activityDaily,
  HEALTH_COMMANDS.sleepDaily,
  HEALTH_COMMANDS.temperatureDaily,
];

function maskPkey(key: string): string {
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

function parseConfig1(payload: Uint8Array): Partial<R1ConfigState> {
  const hex = encodeHex(payload);
  if (payload.length < 5) {
    return { config1Hex: hex, config1Text: `raw=${hex}` };
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const time = view.getUint32(0, true) | 0;
  const enable = payload[4] !== 0;
  return {
    config1Hex: hex,
    config1Text: RingProtocol.describeHealthSettingsStatus(hex),
    healthSettingsTime: time,
    healthEnable: enable,
  };
}

function parseConfig2(payload: Uint8Array): Partial<R1ConfigState> {
  const hex = encodeHex(payload);
  if (payload.length < 6) {
    return { config2Hex: hex, config2Text: `raw=${hex}` };
  }
  return {
    config2Hex: hex,
    config2Text: RingProtocol.describeSystemSettingsStatus(hex),
    swType: payload[4] ?? null,
    swStatus: payload[5] ?? null,
  };
}

export class R1HealthOwner implements R1FeatureOwner {
  readonly repository: GoMoreRawRepository;

  private readonly host: SessionHost;
  private readonly link: R1Link;
  private readonly waiters: ResponseWaiterSet<RingPacket, void>;
  private readonly r1Delegate: R1CentralDelegate | undefined;
  private readonly storage: TextFileStorage;
  private readonly firmwareVersions = new WeakMap<ActiveLink, string>();
  private recentFrames: R1HealthFrameUi[] = [];
  private ringUuid: string | null = null;
  private serial: string | null;
  /** Last pkey the ring acked, generated or manual; persisted in GOMORE_PKEY_FILE. */
  private storedKey: string | null = null;
  private autoKeyGeneration: number | null = null;
  private connectSetupKey: string | null = null;
  private readonly initPromise: Promise<void>;

  constructor(host: SessionHost, deps: R1HealthOwnerDeps) {
    this.host = host;
    this.link = deps.r1Link;
    this.r1Delegate = deps.r1Delegate;
    this.storage = deps.storage;
    this.serial = deps.deviceSeed?.serial ?? null;
    this.repository = deps.repository ?? new GoMoreRawRepository(deps.storage, undefined, host.getSnapshot().backend ?? 'unknown');
    this.waiters = new ResponseWaiterSet(host.notificationTimeoutMs);
    const local = this.buildLocalHealth([]);
    patchHealthState(host, (health) => ({
      ...health,
      localHealth: local,
      healthSyncText: local.summary,
      lastUpdatedMs: this.nowMs(),
    }));
    this.initPromise = this.initialize();
  }

  private nowMs(): number {
    return this.host.clock.date.now().getTime();
  }

  private offsetMinutes(): number {
    return this.host.clock.timeZone.offsetMinutesAt(this.nowMs());
  }

  private seed(): string | undefined {
    const uuid = this.ringUuid?.trim() ?? '';
    if (uuid.length > 0) return uuid;
    const serial = this.serial?.trim() ?? '';
    if (serial.length > 0) return serial;
    return undefined;
  }

  private buildLocalHealth(frames: readonly R1HealthFrameUi[]): ObservedHealth {
    const nowSec = Math.floor(this.nowMs() / 1000);
    const backend = this.host.getSnapshot().backend;
    const source = backend === 'hardware' ? 'R1 frames from hardware transport'
      : backend === 'renode' ? 'R1 frames from Renode emulator' : 'R1 observed frames';
    return GoMoreLocal.buildObservedHealth(nowSec, frames, this.offsetMinutes(), source);
  }

  private async initialize(): Promise<void> {
    await Promise.all([this.loadStoredKey(), this.loadRawFrames()]);
  }

  private reportStorageError(error: unknown): void {
    const message = this.host.clean(errorMessageOf(error));
    this.patchHealth((health) => ({ ...health, storageError: message }));
    this.host.appendLog({
      dir: 'SYS',
      tag: 'GOMORE',
      label: 'GOMORE_STORAGE_ERROR',
      summary: message,
    });
  }

  private async loadStoredKey(): Promise<void> {
    try {
      const stored = (await this.storage.read(GOMORE_PKEY_FILE))?.trim() ?? '';
      if (this.storedKey === null && RingProtocol.isValidGoMorePKey(stored)) {
        this.storedKey = stored;
      }
    } catch (error) {
      this.reportStorageError(error);
    }
  }

  private async loadRawFrames(): Promise<void> {
    try {
      await this.repository.initialize();
      this.recentFrames = this.repository.frames(200);
      const local = this.buildLocalHealth(this.recentFrames);
      patchHealthState(this.host, (health) => ({
        ...health,
        healthFrames: this.recentFrames,
        rawCount: this.repository.count(),
        localHealth: local,
        healthSyncText: local.summary,
        storageError: null,
        lastUpdatedMs: this.nowMs(),
      }));
    } catch (error) {
      this.reportStorageError(error);
    }
  }

  whenInitialized(): Promise<void> {
    return this.initPromise;
  }

  private patchHealth(updater: (health: HealthState) => HealthState): void {
    patchHealthState(this.host, updater);
  }

  private setOperation(
    id: string,
    status: HealthOperationStatus,
    error: string | null = null,
  ): void {
    this.patchHealth((health) => ({
      ...health,
      operations: withOperation(health.operations, id, status, error),
      lastUpdatedMs: this.nowMs(),
    }));
  }

  private updateKey(patch: Partial<GoMoreKeyState>): void {
    this.patchHealth((health) => ({
      ...health,
      key: { ...health.key, ...patch, lastUpdatedMs: this.nowMs() },
      lastUpdatedMs: this.nowMs(),
    }));
  }

  private recomputeLocalHealth(): ObservedHealth {
    const local = this.buildLocalHealth(this.recentFrames);
    this.patchHealth((health) => ({
      ...health,
      localHealth: local,
      healthFrames: this.recentFrames,
      healthSyncText: local.summary,
      lastUpdatedMs: this.nowMs(),
    }));
    return local;
  }

  private async publishFrame(packet: RingPacket): Promise<void> {
    const now = this.nowMs();
    const built = buildHealthFrame(packet, {
      epochMs: now,
      offsetMinutes: this.offsetMinutes(),
    });
    this.recentFrames = [...this.recentFrames, built.frame].slice(-200);
    const local = this.buildLocalHealth(this.recentFrames);
    this.patchHealth((health) => ({
      ...health,
      healthFrames: this.recentFrames,
      localHealth: local,
      healthSyncText: local.summary,
      lastUpdatedMs: now,
    }));
    try {
      const accepted = await this.repository.append(built.frame);
      if (accepted) {
        const count = this.repository.count();
        this.patchHealth((health) => ({
          ...health,
          rawCount: count,
          storageError: null,
        }));
      }
    } catch (error) {
      this.reportStorageError(error);
    }
  }

  private readyActiveLink(): ActiveLink | null {
    const snapshot = this.host.getSnapshot();
    if (snapshot.disposed) {
      this.host.reportFailure('r1', 'session_disposed', 'Session was disposed', 'R1_HEALTH_REJECTED');
      return null;
    }
    const active = this.host.activeLink('r1');
    if (
      active === undefined
      || !active.connection.connected
      || !snapshot.r1.link.ready
      || snapshot.r1.pair.status !== 'ok'
      || !this.host.isCurrentLink('r1', active.epoch, active.generation, active.connection)
    ) {
      this.host.reportFailure(
        'r1',
        'r1_not_ready',
        'Ring R1 is not paired and ready',
        'R1_HEALTH_REJECTED',
      );
      return null;
    }
    return active;
  }

  private async sendCommand(
    active: ActiveLink,
    options: {
      readonly expected: ExpectedWire;
      readonly build: (seq: number) => Uint8Array;
      readonly label: string;
      readonly summary: (seq: number) => string;
      readonly redacted?: boolean;
    },
  ): Promise<RingPacket> {
    const seq = this.link.nextSeq();
    const waiter = this.waiters.wait({
      role: 'r1',
      epoch: active.epoch,
      generation: active.generation,
      tag: undefined,
      timeoutMessage: `Timed out waiting for R1 ${options.label} ack seq ${seq}`,
      cancelMessage: 'R1 feature ack waiter cancelled',
      matches: (packet) => matchesExactAck(packet, options.expected, seq),
    });
    void waiter.promise.catch(() => undefined);
    try {
      const bytes = options.build(seq);
      const write = await this.link.write(
        'r1',
        active.epoch,
        active.generation,
        active,
        bytes,
        {
          label: options.label,
          summary: options.summary(seq),
          ...(options.redacted === true ? { redacted: true } : {}),
        },
      );
      if (!write.ok) {
        throw new R1ActionFailure(write.error.code, write.error.message, `${options.label}_FAILED`);
      }
      const outcome = await waiter.promise;
      if (!outcome.ok) {
        const code = outcome.error.code === 'timeout' ? 'r1_ack_timeout' : 'r1_ack_cancelled';
        throw new R1ActionFailure(code, outcome.error.message, `${options.label}_FAILED`);
      }
      if (!RingProtocol.isAckOk(outcome.value.status)) {
        const ackCode = (outcome.value.status >>> 2) & 0x03;
        throw new R1ActionFailure(
          'r1_ack_rejected',
          `${options.label} rejected status=0x${outcome.value.status.toString(16)} ackCode=${ackCode}`,
          `${options.label}_FAILED`,
        );
      }
      return outcome.value;
    } finally {
      waiter.cancel();
    }
  }

  private async runR1Action(
    actionId: string,
    label: string,
    task: (active: ActiveLink) => Promise<void>,
    reportFailure = true,
  ): Promise<void> {
    await this.host.enqueueRole(
      'r1',
      async () => {
        const active = this.readyActiveLink();
        if (active === null) {
          this.setOperation(actionId, 'failed', 'Ring R1 is not paired and ready');
          return;
        }
        this.setOperation(actionId, 'pending', null);
        try {
          await task(active);
          this.setOperation(actionId, 'ok', null);
        } catch (error) {
          const message = this.host.clean(errorMessageOf(error));
          const code = error instanceof R1ActionFailure ? error.code : 'r1_action_failed';
          const reportLabel = error instanceof R1ActionFailure ? error.reportLabel : `${actionId}_FAILED`;
          this.setOperation(actionId, 'failed', message);
          if (reportFailure) {
            this.host.reportFailure('r1', code, message, reportLabel);
          } else {
            this.host.appendLog({
              dir: 'SYS',
              tag: 'R1',
              label: reportLabel,
              summary: `${code}: ${message}`,
            });
          }
        }
      },
      {
        onRejected: () => this.host.reportOperationBusy('r1', label),
      },
    );
  }

  private async readFirmwareVersion(active: ActiveLink): Promise<string> {
    const cached = this.firmwareVersions.get(active);
    if (cached !== undefined) return cached;
    const packet = await this.sendCommand(active, {
      expected: wireForCommand(RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_DEVICE_INFO),
      build: (seq) => RingProtocol.buildCommand(
        seq, RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_DEVICE_INFO,
      ),
      label: 'R1_DEVICE_INFO',
      summary: (seq) => `deviceInfo seq=${seq}`,
    });
    const version = String.fromCharCode(...packet.payload.subarray(0, 16)).split('\0')[0]!.trim();
    if (this.host.isCurrentLink('r1', active.epoch, active.generation, active.connection)) {
      this.firmwareVersions.set(active, version);
      if (version) this.patchHealth((health) => ({ ...health, ringFirmware: { deviceId: active.device.id, generation: active.generation, version } }));
    }
    return version;
  }

  private async sendSpec(active: ActiveLink, spec: HealthCommandSpec): Promise<void> {
    const setCommand = STOCK_SET_COMMANDS.includes(spec);
    const unsupportedOnStock = spec === HEALTH_COMMANDS.temperatureDaily
      || spec === HEALTH_COMMANDS.sportStart || spec === HEALTH_COMMANDS.sportStop;
    const checksFirmware = setCommand || unsupportedOnStock || spec === HEALTH_COMMANDS.activityAllDay;
    const version = checksFirmware ? await this.readFirmwareVersion(active) : undefined;
    const stock = version === STOCK_R1_VERSION;
    const knownNoAck = version !== undefined && lacksHealthAcknowledgment(version);
    if (knownNoAck && unsupportedOnStock) {
      throw new R1ActionFailure(
        'r1_command_unsupported',
        `${spec.summary} is unsupported by the Example for R1 ${version}; no acknowledgment was observed in firmware emulation`,
        `${spec.logLabel}_FAILED`,
      );
    }
    if ((knownNoAck && spec === HEALTH_COMMANDS.forceAwake) || (stock && spec === HEALTH_COMMANDS.activityAllDay)) {
      const seq = this.link.nextSeq();
      const write = await this.link.write('r1', active.epoch, active.generation, active, spec.build(seq, setCommand), {
        label: spec.logLabel,
        summary: `${spec.summary} seq=${seq}`,
      });
      if (!write.ok) {
        throw new R1ActionFailure(write.error.code, write.error.message, `${spec.logLabel}_FAILED`);
      }
      return;
    }
    await this.sendCommand(active, {
      expected: spec.wire,
      build: (seq) => spec.build(seq, knownNoAck && setCommand),
      label: spec.logLabel,
      summary: (seq) => `${spec.summary} seq=${seq}`,
    });
    this.host.appendLog({
      dir: 'SYS',
      tag: 'R1_HEALTH',
      label: spec.logLabel,
      summary: `${spec.summary} ack ok`,
    });
  }

  private async sendHealthSpec(actionId: string, label: string, spec: HealthCommandSpec): Promise<void> {
    await this.runR1Action(actionId, label, async (active) => {
      await this.sendSpec(active, spec);
    });
  }

  private async sendConfigPacket(active: ActiveLink, which: 1 | 2): Promise<RingPacket> {
    if (which === 1) {
      return await this.sendCommand(active, {
        expected: SYSTEM_WIRE.config1,
        build: (seq) => RingProtocol.config1Get(seq),
        label: 'R1_CFG1',
        summary: (seq) => `healthSettingsStatus get seq=${seq}`,
      });
    }
    return await this.sendCommand(active, {
      expected: SYSTEM_WIRE.config2,
      build: (seq) => RingProtocol.config2Get(seq),
      label: 'R1_CFG2',
      summary: (seq) => `systemSettingsStatus get seq=${seq}`,
    });
  }

  private applyConfigPacket(which: 1 | 2, packet: RingPacket): void {
    const patch = which === 1 ? parseConfig1(packet.payload) : parseConfig2(packet.payload);
    this.patchHealth((health) => ({
      ...health,
      config: { ...health.config, ...patch },
      lastUpdatedMs: this.nowMs(),
    }));
    this.host.appendLog({
      dir: 'SYS',
      tag: 'R1',
      label: which === 1 ? 'R1_CFG1_RX' : 'R1_CFG2_RX',
      summary: which === 1
        ? (patch.config1Text ?? 'healthSettingsStatus')
        : (patch.config2Text ?? 'systemSettingsStatus'),
    });
  }

  readR1Config(): Promise<void> {
    return this.runR1Action('readConfig', 'R1 config read', async (active) => {
      this.setOperation('config1', 'pending', null);
      const first = await this.sendConfigPacket(active, 1);
      this.applyConfigPacket(1, first);
      this.setOperation('config1', 'ok', null);
      this.setOperation('config2', 'pending', null);
      const second = await this.sendConfigPacket(active, 2);
      this.applyConfigPacket(2, second);
      this.setOperation('config2', 'ok', null);
    });
  }

  /** The stored key, or one generated from the ring UUID or serial; a generated key is stored only once acked. */
  private localKey(): string {
    return this.storedKey ?? GoMoreLocal.localKeyForDevice(this.ringUuid, this.serial);
  }

  private async persistAckedKey(key: string): Promise<void> {
    this.storedKey = key;
    try {
      await this.storage.write(GOMORE_PKEY_FILE, key);
    } catch (error) {
      this.reportStorageError(error);
    }
  }

  /** Recomputes local health and requests the daily data. Best effort: it counts acks and does not fail. */
  private async refreshHealthAfterGoMore(active: ActiveLink): Promise<void> {
    this.refreshLocalHealth();
    let okCount = 0;
    for (const spec of DAILY_HEALTH_SPECS) {
      try {
        await this.sendSpec(active, spec);
        okCount += 1;
      } catch (error) {
        this.host.appendLog({
          dir: 'SYS',
          tag: 'R1_HEALTH',
          label: `${spec.logLabel}_FAILED`,
          summary: `${spec.summary}: ${this.host.clean(errorMessageOf(error))}`,
        });
      }
    }
    this.patchHealth((health) => ({
      ...health,
      healthSyncText: `${this.buildLocalHealth(this.recentFrames).source} · daily data request sent (${okCount}/${DAILY_HEALTH_SPECS.length}) — waiting for RAW response`,
      lastUpdatedMs: this.nowMs(),
    }));
  }

  private applyKeyStatus(parsed: RingGetAlgoKey, autoSource: 'local' | null): void {
    if (parsed.uuid.trim().length > 0) this.ringUuid = parsed.uuid.trim();
    let applied: boolean | null = null;
    let localActive = false;
    let source: GoMoreKeyState['source'] = null;
    let stateText = `GoMore key status=${parsed.status}`;
    if (parsed.status === 0) {
      applied = true;
      localActive = true;
      source = 'ring';
      stateText = 'Key set (status=0) — local GoMore available';
    } else if (parsed.status === 1) {
      source = autoSource;
      stateText = 'Key not set (status=1) — applying built-in local pkey';
    }
    this.updateKey({
      status: parsed.status,
      uuid: parsed.uuid.length > 0 ? parsed.uuid : null,
      prefixByte: parsed.prefixByte,
      applied,
      localActive,
      ...(source === null ? {} : { source }),
      stateText,
      lastUpdatedMs: this.nowMs(),
    });
    this.host.appendLog({
      dir: 'SYS',
      tag: 'GOMORE',
      label: 'R1_GOMORE_STATUS_RX',
      summary: `getAlgoKeyStatus status=${parsed.status} prefix=0x${parsed.prefixByte.toString(16)}`,
    });
  }

  private async sendSetAlgoKey(
    active: ActiveLink,
    key: string,
    source: 'local' | 'manual',
  ): Promise<void> {
    if (!RingProtocol.isValidGoMorePKey(key)) {
      const message = `GoMore pkey must be exactly 64 ASCII bytes (got ${key.length} chars)`;
      this.updateKey({
        source,
        preview: null,
        applied: false,
        localActive: false,
        stateText: message,
      });
      throw new R1ActionFailure('gomore_pkey_invalid', message, 'R1_GOMORE_KEY_REJECTED');
    }
    this.updateKey({
      source,
      preview: maskPkey(key),
      applied: null,
      localActive: false,
      stateText: source === 'local'
        ? 'Sending local pkey setAlgoKey (64B, no API)'
        : 'Sending manual pkey setAlgoKey (64B)',
    });
    this.host.appendLog({
      dir: 'SYS',
      tag: 'GOMORE',
      label: 'R1_GOMORE_SET_REQUEST',
      summary: `setAlgoKey len=64 bytes=64 source=${source} (redacted)`,
    });
    try {
      await this.sendCommand(active, {
        expected: SYSTEM_WIRE.algoKeySet,
        build: (seq) => RingProtocol.algoKeySet(seq, key),
        label: 'R1_GOMORE_SET',
        summary: (seq) => `setAlgoKey len=64 bytes=64 seq=${seq} [redacted]`,
        redacted: true,
      });
    } catch (error) {
      this.updateKey({
        applied: false,
        localActive: false,
        stateText: 'GoMore pkey apply failed — local data remains available',
      });
      throw error;
    }
    this.updateKey({
      applied: true,
      localActive: true,
      stateText: 'Local GoMore activation confirmed (ack ok, no API)',
    });
    this.host.appendLog({
      dir: 'SYS',
      tag: 'GOMORE',
      label: 'R1_GOMORE_KEY_APPLIED',
      summary: `setAlgoKey ack ok source=${source}; local health data refreshed`,
    });
    await this.persistAckedKey(key);
    await this.refreshHealthAfterGoMore(active);
  }

  requestGoMoreStatus(): Promise<void> {
    return this.runR1Action('goMoreStatus', 'GoMore key status', async (active) => {
      let packet: RingPacket;
      try {
        packet = await this.sendCommand(active, {
          expected: SYSTEM_WIRE.algoKeyStatus,
          build: (seq) => RingProtocol.algoKeyRequest(seq),
          label: 'R1_GOMORE_STATUS',
          summary: (seq) => `getAlgoKeyStatus seq=${seq}`,
        });
      } catch (error) {
        this.updateKey({
          applied: false,
          localActive: false,
          stateText: 'GoMore key status request failed',
        });
        throw error;
      }
      const parsed = RingProtocol.parseGetAlgoKey(packet);
      if (parsed === null) {
        throw new R1ActionFailure(
          'r1_algo_key_response_invalid',
          'getAlgoKeyStatus response missing payload',
          'R1_GOMORE_STATUS_FAILED',
        );
      }
      this.applyKeyStatus(parsed, 'local');
      if (parsed.status === 1) {
        await this.sendSetAlgoKey(active, this.localKey(), 'local');
      } else if (parsed.status === 0) {
        await this.refreshHealthAfterGoMore(active);
      }
    });
  }

  activateLocalGoMore(): Promise<void> {
    const key = this.localKey();
    const active = this.tryReadyActiveLink();
    if (active === null) {
      this.updateKey({
        source: 'local',
        preview: maskPkey(key),
        applied: null,
        localActive: false,
        stateText: 'Local key ready — connect and pair R1 to activate',
      });
      this.setOperation('activateLocalGoMore', 'idle', null);
      this.host.appendLog({
        dir: 'SYS',
        tag: 'GOMORE',
        label: 'R1_GOMORE_LOCAL_READY',
        summary: '64-char local pkey prepared (redacted); R1 not ready',
      });
      return Promise.resolve();
    }
    return this.runR1Action('activateLocalGoMore', 'Local GoMore activation', async (current) => {
      await this.sendSetAlgoKey(current, this.localKey(), 'local');
    });
  }

  private tryReadyActiveLink(): ActiveLink | null {
    const snapshot = this.host.getSnapshot();
    if (snapshot.disposed) return null;
    const active = this.host.activeLink('r1');
    if (
      active === undefined
      || !active.connection.connected
      || !snapshot.r1.link.ready
      || snapshot.r1.pair.status !== 'ok'
      || !this.host.isCurrentLink('r1', active.epoch, active.generation, active.connection)
    ) {
      return null;
    }
    return active;
  }

  setManualGoMorePkey(pkey: string): Promise<void> {
    const trimmed = pkey.trim();
    if (trimmed.length === 0 || !RingProtocol.isValidGoMorePKey(trimmed)) {
      const message = `Manual pkey must be exactly 64 ASCII bytes (got ${trimmed.length} chars)`;
      this.updateKey({
        source: null,
        preview: null,
        applied: false,
        localActive: false,
        stateText: `Manual pkey error: ${message}`,
      });
      this.setOperation('setManualGoMorePkey', 'failed', message);
      this.host.appendLog({
        dir: 'SYS',
        tag: 'GOMORE',
        label: 'R1_GOMORE_PKEY_INVALID',
        summary: message,
      });
      this.host.reportFailure('r1', 'gomore_pkey_invalid', message, 'R1_GOMORE_PKEY_INVALID');
      return Promise.resolve();
    }
    this.updateKey({
      source: 'manual',
      preview: maskPkey(trimmed),
      applied: null,
      localActive: false,
      stateText: 'Manual pkey ready — sending setAlgoKey',
    });
    this.host.appendLog({
      dir: 'SYS',
      tag: 'GOMORE',
      label: 'R1_GOMORE_MANUAL_READY',
      summary: '64-char manual pkey prepared (redacted)',
    });
    return this.runR1Action('setManualGoMorePkey', 'Manual GoMore pkey', async (active) => {
      await this.sendSetAlgoKey(active, trimmed, 'manual');
    });
  }

  /** Resends RING_INFO to the glasses, then links R1 to G2. */
  async retryG2RingBind(sendRingInfo: () => Promise<void>): Promise<void> {
    if (!this.host.getSnapshot().r1.link.ready) {
      this.host.appendLog({ dir: 'SYS', tag: 'R1', label: 'R1_NOT_CONNECTED', summary: 'R1 is not connected' });
      return;
    }
    await sendRingInfo();
    await this.bindG2ToR1();
  }

  bindG2ToR1(): Promise<void> {
    const snapshot = this.host.getSnapshot();
    const evaluation = evaluateG2Binding(snapshot);
    if (!evaluation.available) {
      const detail = evaluation.detail;
      this.patchHealth((health) => ({
        ...health,
        binding: {
          status: 'unavailable',
          detail,
          updatedAtMs: this.nowMs(),
        },
      }));
      this.setOperation('bindG2ToR1', 'failed', detail);
      this.host.appendLog({
        dir: 'SYS',
        tag: 'R1',
        label: 'R1_G2_BIND_UNAVAILABLE',
        summary: detail,
      });
      this.host.reportFailure(
        'r1',
        'binding_unavailable',
        `R1 to G2 binding unavailable: ${detail}`,
        'R1_G2_BIND_UNAVAILABLE',
      );
      return Promise.resolve();
    }
    return this.runR1Action('bindG2ToR1', 'R1 linkToGlasses binding', async (active) => {
      const latest = this.host.getSnapshot();
      const current = evaluateG2Binding(latest);
      if (!current.available) {
        throw new R1ActionFailure(
          'binding_unavailable',
          `R1 to G2 binding unavailable: ${current.detail}`,
          'R1_G2_BIND_UNAVAILABLE',
        );
      }
      const rightMac = latest.g2.right.device?.address ?? '';
      const leftMac = latest.g2.left.device?.address ?? '';
      try {
        await this.sendCommand(active, {
          expected: SYSTEM_WIRE.linkToGlasses,
          build: (seq) => RingProtocol.linkToGlasses(rightMac, leftMac, seq),
          label: 'R1_LINK_GLASSES',
          summary: (seq) => `linkToGlasses R+L 12B seq=${seq} (MACs omitted)`,
          redacted: true,
        });
        const confirmed = this.host.getSnapshot();
        if (latest.capabilities?.backend === 'renode' && (
          !evaluateG2Binding(confirmed).available
          || confirmed.g2.right.device?.address !== rightMac
          || confirmed.g2.left.device?.address !== leftMac
        )) {
          throw new R1ActionFailure(
            'binding_unavailable',
            'The lenses changed while R1 was confirming binding',
            'R1_G2_BIND_UNAVAILABLE',
          );
        }
      } catch (error) {
        const message = this.host.clean(errorMessageOf(error));
        this.patchHealth((health) => ({
          ...health,
          binding: { status: 'failed', detail: message, updatedAtMs: this.nowMs() },
        }));
        throw error;
      }
      this.patchHealth((health) => ({
        ...health,
        binding: {
          status: 'ok',
          detail: 'R1 accepted linkToGlasses (right + left MACs)',
          updatedAtMs: this.nowMs(),
        },
      }));
      this.host.appendLog({
        dir: 'SYS',
        tag: 'R1',
        label: 'R1_G2_BIND_ACK',
        summary: 'linkToGlasses ack ok (12B right+left MAC payload, omitted from log)',
      });
    });
  }

  requestDailyHealth(): Promise<void> {
    return this.runR1Action('requestDailyHealth', 'R1 daily health', async (active) => {
      for (const spec of DAILY_HEALTH_SPECS) {
        if (spec === HEALTH_COMMANDS.temperatureDaily
          && lacksHealthAcknowledgment(await this.readFirmwareVersion(active))) continue;
        await this.sendSpec(active, spec);
      }
    });
  }

  requestModuleHistory(): Promise<void> {
    return this.runR1Action('requestModuleHistory', 'R1 module history', async (active) => {
      const specs: readonly HealthCommandSpec[] = [
        HEALTH_COMMANDS.heartRateDaily,
        HEALTH_COMMANDS.spo2Daily,
        HEALTH_COMMANDS.hrvDaily,
        HEALTH_COMMANDS.activityDaily,
        HEALTH_COMMANDS.sleepDaily,
        HEALTH_COMMANDS.temperatureDaily,
        HEALTH_COMMANDS.activityAllDay,
      ];
      const failures: string[] = [];
      for (const spec of specs) {
        if (spec === HEALTH_COMMANDS.temperatureDaily
          && lacksHealthAcknowledgment(await this.readFirmwareVersion(active))) continue;
        try {
          await this.sendSpec(active, spec);
        } catch (error) {
          failures.push(`${spec.summary}: ${errorMessageOf(error)}`);
        }
      }
      if (failures.length > 0) {
        throw new R1ActionFailure(
          'r1_health_history_partial',
          failures.join('; '),
          'R1_HEALTH_HISTORY_FAILED',
        );
      }
    });
  }

  startHeartRateTest(): Promise<void> {
    return this.sendHealthSpec('startHeartRateTest', 'Heart rate test', HEALTH_COMMANDS.heartRateTest);
  }

  stopHeartRateTest(): Promise<void> {
    return this.sendHealthSpec('stopHeartRateTest', 'Heart rate stop', HEALTH_COMMANDS.heartRateStop);
  }

  startHrvTest(): Promise<void> {
    return this.sendHealthSpec('startHrvTest', 'HRV test', HEALTH_COMMANDS.hrvTest);
  }

  startSpo2Test(): Promise<void> {
    return this.sendHealthSpec('startSpo2Test', 'SpO2 test', HEALTH_COMMANDS.spo2Test);
  }

  startVivoTest(): Promise<void> {
    return this.sendHealthSpec('startVivoTest', 'Vivo test', HEALTH_COMMANDS.vivoTest);
  }

  forceAwakeSleep(): Promise<void> {
    return this.sendHealthSpec('forceAwakeSleep', 'Force awake', HEALTH_COMMANDS.forceAwake);
  }

  startSport(): Promise<void> {
    return this.sendHealthSpec('startSport', 'Sport start', HEALTH_COMMANDS.sportStart);
  }

  stopSport(): Promise<void> {
    return this.sendHealthSpec('stopSport', 'Sport stop', HEALTH_COMMANDS.sportStop);
  }

  retryPair(): Promise<void> {
    if (this.r1Delegate === undefined) {
      this.host.reportFailure(
        'r1',
        'r1_delegate_unavailable',
        'R1 pair retry requires the central R1Protocol delegate',
        'R1_PAIR_REJECTED',
      );
      return Promise.resolve();
    }
    return this.r1Delegate.retryPair();
  }

  syncTime(): Promise<void> {
    if (this.r1Delegate === undefined) {
      this.host.reportFailure(
        'r1',
        'r1_delegate_unavailable',
        'R1 time sync requires the central R1Protocol delegate',
        'R1_TIME_REJECTED',
      );
      return Promise.resolve();
    }
    return this.r1Delegate.syncTime();
  }

  refreshLocalHealth(): void {
    const local = this.recomputeLocalHealth();
    this.setOperation('analyzeRawHealth', 'ok', null);
    this.host.appendLog({
      dir: 'SYS',
      tag: 'GOMORE',
      label: 'R1_HEALTH_REFRESH',
      summary: `Local RAW analysis: ${local.summary}`,
    });
  }

  analyzeRawHealth(): Promise<void> {
    const local = this.buildLocalHealth(this.recentFrames);
    this.patchHealth((health) => ({
      ...health,
      localHealth: local,
      healthFrames: this.recentFrames,
      healthSyncText: local.summary,
      lastUpdatedMs: this.nowMs(),
    }));
    this.setOperation('analyzeRawHealth', 'ok', null);
    this.host.appendLog({
      dir: 'SYS',
      tag: 'GOMORE',
      label: 'R1_HEALTH_ANALYZE_RAW',
      summary: `Local RAW analysis complete: ${local.summary}`,
    });
    return Promise.resolve();
  }

  async exportReadyJson(): Promise<void> {
    try {
      const local = this.buildLocalHealth(this.recentFrames);
      const text = GoMoreLocal.readyJson(local, this.nowMs());
      await this.repository.writeReadyJson(text);
      this.patchHealth((health) => ({
        ...health,
        localHealth: local,
        readyJsonReady: true,
        readyJsonUpdatedAtMs: this.nowMs(),
        storageError: null,
        lastUpdatedMs: this.nowMs(),
      }));
      this.setOperation('exportReadyJson', 'ok', null);
      this.host.appendLog({
        dir: 'SYS',
        tag: 'GOMORE',
        label: 'GOMORE_READY_EXPORT',
        summary: `Ready-to-use health JSON written to ${READY_JSON_FILE} (${local.sleepNights.length} nights, ${local.sportSessions.length} sports)`,
      });
    } catch (error) {
      const message = this.host.clean(errorMessageOf(error));
      this.patchHealth((health) => ({ ...health, storageError: message }));
      this.setOperation('exportReadyJson', 'failed', message);
      this.host.reportFailure('r1', 'gomore_ready_export_failed', message, 'GOMORE_READY_EXPORT_FAILED');
    }
  }

  async exportRawTsv(): Promise<void> {
    try {
      const result = await this.repository.exportRaw();
      if (result === null) {
        const message = 'No saved RAW frames to export';
        this.patchHealth((health) => ({ ...health, rawExportReady: false }));
        this.setOperation('exportRawTsv', 'failed', message);
        this.host.reportFailure('r1', 'gomore_raw_export_empty', message, 'GOMORE_RAW_EXPORT_FAILED');
        return;
      }
      this.patchHealth((health) => ({
        ...health,
        rawExportReady: true,
        storageError: null,
        lastUpdatedMs: this.nowMs(),
      }));
      this.setOperation('exportRawTsv', 'ok', null);
      this.host.appendLog({
        dir: 'SYS',
        tag: 'GOMORE',
        label: 'GOMORE_RAW_EXPORT',
        summary: `RAW export complete: ${result.file} (${this.repository.count()} frames)`,
      });
    } catch (error) {
      const message = this.host.clean(errorMessageOf(error));
      this.patchHealth((health) => ({ ...health, storageError: message }));
      this.setOperation('exportRawTsv', 'failed', message);
      this.host.reportFailure('r1', 'gomore_raw_export_failed', message, 'GOMORE_RAW_EXPORT_FAILED');
    }
  }

  async clearRawTsv(): Promise<void> {
    try {
      await this.repository.clear();
      this.recentFrames = [];
      const local = this.buildLocalHealth([]);
      this.patchHealth((health) => ({
        ...health,
        healthFrames: [],
        rawCount: 0,
        rawExportReady: false,
        localHealth: local,
        healthSyncText: `${local.summary} (RAW cleared)`,
        storageError: null,
        lastUpdatedMs: this.nowMs(),
      }));
      this.setOperation('clearRawTsv', 'ok', null);
      this.host.appendLog({
        dir: 'SYS',
        tag: 'GOMORE',
        label: 'GOMORE_RAW_CLEARED',
        summary: 'Saved RAW health frames cleared; reverted to built-in local data',
      });
    } catch (error) {
      const message = this.host.clean(errorMessageOf(error));
      this.patchHealth((health) => ({ ...health, storageError: message }));
      this.setOperation('clearRawTsv', 'failed', message);
      this.host.reportFailure('r1', 'gomore_raw_clear_failed', message, 'GOMORE_RAW_CLEAR_FAILED');
    }
  }

  /**
   * Integration hook: parent calls this once R1Protocol marks the ring paired
   * and ready; config/status/key commands are then requested sequentially,
   * once per link epoch and generation.
   */
  onR1Connected(): Promise<void> {
    return this.host.enqueueRole(
      'r1',
      async () => {
        const active = this.readyActiveLink();
        if (active === null) return;
        const key = `${active.epoch}:${active.generation}`;
        if (this.connectSetupKey === key) return;
        this.connectSetupKey = key;
        this.setOperation('onConnect', 'pending', null);
        const failures: string[] = [];
        for (const which of [1, 2] as const) {
          const operationId = which === 1 ? 'config1' : 'config2';
          this.setOperation(operationId, 'pending', null);
          try {
            const packet = await this.sendConfigPacket(active, which);
            this.applyConfigPacket(which, packet);
            this.setOperation(operationId, 'ok', null);
          } catch (error) {
            const message = this.host.clean(errorMessageOf(error));
            this.setOperation(operationId, 'failed', message);
            failures.push(message);
          }
        }
        this.setOperation('goMoreStatus', 'pending', null);
        try {
          const packet = await this.sendCommand(active, {
            expected: SYSTEM_WIRE.algoKeyStatus,
            build: (seq) => RingProtocol.algoKeyRequest(seq),
            label: 'R1_GOMORE_STATUS',
            summary: (seq) => `getAlgoKeyStatus seq=${seq}`,
          });
          const parsed = RingProtocol.parseGetAlgoKey(packet);
          if (parsed === null) {
            throw new R1ActionFailure(
              'r1_algo_key_response_invalid',
              'getAlgoKeyStatus response missing payload',
              'R1_GOMORE_STATUS_FAILED',
            );
          }
          this.applyKeyStatus(parsed, 'local');
          if (
            parsed.status === 1
            && this.autoKeyGeneration !== active.generation
          ) {
            this.autoKeyGeneration = active.generation;
            await this.sendSetAlgoKey(active, this.localKey(), 'local');
          } else if (parsed.status === 0) {
            await this.refreshHealthAfterGoMore(active);
          }
          this.setOperation('goMoreStatus', 'ok', null);
        } catch (error) {
          const message = this.host.clean(errorMessageOf(error));
          this.setOperation('goMoreStatus', 'failed', message);
          failures.push(message);
        }
        if (failures.length === 0) {
          this.setOperation('onConnect', 'ok', null);
        } else {
          this.setOperation('onConnect', 'failed', failures.join('; '));
        }
      },
      {
        onRejected: () => this.host.reportOperationBusy('r1', 'R1 connect health setup'),
      },
    );
  }

  // ---- R1FeatureOwner contract -----------------------------------------

  cancelWaitersForRole(role: 'g2_r' | 'g2_l' | 'r1', code: string, message: string): void {
    if (role !== 'r1') return;
    this.waiters.cancelRole(role, code, message);
    this.clearRingFirmware();
  }

  cancelAllWaiters(code: string, message: string): void {
    this.waiters.cancelAll(code, message);
    this.clearRingFirmware();
  }

  private clearRingFirmware(): void {
    this.patchHealth(({ ringFirmware: _previous, ...health }) => health);
  }

  handleR1Message(message: R1FeatureMessage): void {
    const active = this.host.activeLink('r1');
    if (
      active === undefined
      || !this.host.isCurrentLink(
        'r1',
        message.epoch,
        message.generation,
        message.link.connection,
      )
    ) {
      return;
    }
    const packet = message.packet;
    const waiters = this.waiters.matching('r1', message.epoch, message.generation, packet);
    for (const waiter of waiters) waiter.settle({ ok: true, value: packet });
    if (waiters.length === 0 && packet.v2 && packet.module === 1 && packet.cmd === 0) {
      this.observeSystemPacket(packet);
    }
    if (packet.v2 && (packet.module === 2 || packet.module === 3)) {
      void this.publishFrame(packet);
    }
  }

  private observeSystemPacket(packet: RingPacket): void {
    if (packet.sub === SYSTEM_WIRE.config1.subWire) {
      this.applyConfigPacket(1, packet);
    } else if (packet.sub === SYSTEM_WIRE.config2.subWire) {
      this.applyConfigPacket(2, packet);
    } else if (packet.sub === SYSTEM_WIRE.algoKeyStatus.subWire) {
      const parsed = RingProtocol.parseGetAlgoKey(packet);
      if (parsed !== null) this.applyKeyStatus(parsed, 'local');
    }
  }

  async dispose(): Promise<void> {
    this.waiters.cancelAll('disposed', 'Health feature was disposed');
    await this.initPromise;
  }
}
