import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import {
  type AppError,
  type DeviceRole,
  type GattConnection,
  type GattNotification,
  type GattTransport,
  type ScannedDevice,
} from '../transport.js';
import { createDeviceClock, type SessionClock } from './clock.js';
import {
  SessionFeatures,
  type NoSessionFeatures,
  type SessionFeatureOwners,
  type SessionFeaturesOption,
} from './feature-registration.js';
import { G2Link } from './g2-link.js';
import { G2Protocol, G2_BRIGHTNESS_DEFAULT } from './g2-protocol.js';
import { RoleOperationQueue, MAX_PENDING_ROLE_OPERATIONS } from './operation-queue.js';
import { R1Link } from './r1-link.js';
import { R1Protocol } from './r1-protocol.js';
import {
  createSecretScrubber,
  boundHex,
  bytesToHex,
  redactText,
  type SecretScrubber,
} from './redaction.js';
import { g2BindingState } from './selectors.js';
import type {
  ActiveLink,
  LogDraft,
  ProtocolOwner,
  SessionHost,
} from './session-host.js';
import { errorCodeOf, errorMessageOf, roleTag } from './session-utils.js';
import { SessionStore, freezeSnapshot } from './store.js';
import {
  ACTIVE_ROLES,
  clearError,
  createInitialSnapshot,
  idleG2TimeSync,
  idleLink,
  idleOperation,
  idleR1TimeSync,
  linkFor,
  patchG2,
  patchLink,
  patchR1,
  patchSettings,
  type ActiveRole,
  type CompanionSnapshot,
  type GattTraffic,
  type LogEntry,
} from './types.js';
import {
  disposeTransport,
  isBondCapableTransport,
} from './transport-utils.js';
import { deviceClock } from './device-clock.js';

const LOG_LIMIT = 300;
const NOTIFICATION_TIMEOUT_MS = 3_000;
const G2_MTU = 247;
const RECONNECT_DELAYS_MS = [0, 1_000, 3_000, 8_000];
const G2_CONTROL_NOTIFY = GATT_UUIDS.G2_CONTROL_NOTIFY;
const G2_RENDER_NOTIFY = GATT_UUIDS.G2_RENDER_NOTIFY;
const G2_FILE_NOTIFY = GATT_UUIDS.G2_FILE_NOTIFY;
const R1_MAIN_NOTIFY = GATT_UUIDS.R1_MAIN_NOTIFY;

interface CompanionSessionBaseOptions {
  readonly transport?: GattTransport;
  readonly configError?: string;
  readonly clock?: SessionClock;
  readonly secrets?: readonly (string | null | undefined)[];
  readonly logLimit?: number;
  readonly notificationTimeoutMs?: number;
}

export type CompanionSessionOptions<T extends SessionFeatureOwners<T> = NoSessionFeatures> =
  CompanionSessionBaseOptions & SessionFeaturesOption<T>;

function sortDevices(devices: readonly ScannedDevice[]): ScannedDevice[] {
  const order: Readonly<Record<DeviceRole, number>> = {
    g2_r: 0,
    g2_l: 1,
    r1: 2,
    unknown: 3,
  };
  return [...devices].sort((left, right) => {
    const roleDelta = order[left.role] - order[right.role];
    if (roleDelta !== 0) return roleDelta;
    return left.name.localeCompare(right.name);
  });
}

export class CompanionSession<T extends SessionFeatureOwners<T> = NoSessionFeatures> {
  private readonly transport: GattTransport | null;
  private readonly clock: SessionClock;
  private readonly scrubber: SecretScrubber;
  private readonly notificationTimeoutMs: number;
  private readonly logLimit: number;
  private readonly store = new SessionStore<CompanionSnapshot>(
    freezeSnapshot(createInitialSnapshot()),
  );
  private readonly epochs: Record<ActiveRole, number> = { g2_r: 0, g2_l: 0, r1: 0 };
  /** The reconnect a role is in; the user's own connect or disconnect replaces it. */
  private readonly reconnects: Partial<Record<ActiveRole, object>> = {};
  private readonly controllers: Partial<Record<ActiveRole, AbortController>> = {};
  private readonly active: Partial<Record<ActiveRole, ActiveLink>> = {};
  private readonly pendingDisconnect: Partial<Record<ActiveRole, Promise<void>>> = {};
  private readonly queues: Record<ActiveRole, RoleOperationQueue> = {
    g2_r: new RoleOperationQueue(),
    g2_l: new RoleOperationQueue(),
    r1: new RoleOperationQueue(),
  };
  private readonly g2: G2Protocol;
  private readonly r1: R1Protocol;
  private readonly owners: readonly ProtocolOwner[];
  private readonly features: SessionFeatures<T>;
  readonly featureOwners: Readonly<T>;
  private readonly trafficListeners = new Set<(traffic: GattTraffic) => void>();
  private readonly failedTrafficListeners = new WeakSet<(traffic: GattTraffic) => void>();
  private scanController: AbortController | null = null;
  private disposal: Promise<void> | null = null;
  private logCounter = 0;
  private readonly micLogs: LogEntry[] = [];
  private micLogTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: CompanionSessionOptions<T>) {
    const requestedError = options.configError;
    const transport = requestedError === undefined ? options.transport ?? null : null;
    const configError =
      requestedError ?? (transport === null ? 'No Bluetooth transport is configured' : null);
    this.transport = transport;
    this.clock = options.clock ?? createDeviceClock();
    this.notificationTimeoutMs = options.notificationTimeoutMs ?? NOTIFICATION_TIMEOUT_MS;
    this.scrubber = createSecretScrubber(options.secrets ?? []);
    this.logLimit = options.logLimit ?? LOG_LIMIT;
    const displayConfigError = configError === null ? null : this.clean(configError);
    if (transport !== null && configError === null) {
      const capabilities = transport.capabilities;
      this.apply((current) => ({
        ...current,
        backend: capabilities.backend,
        executesFirmware: capabilities.executesFirmware,
        capabilities,
        r1: { ...current.r1, g2Binding: g2BindingState(capabilities) },
        logs: this.prependLogs(current, [
          {
            dir: 'SYS',
            tag: 'SESSION',
            label: 'TRANSPORT_READY',
            summary: `Backend ${capabilities.backend}; executesFirmware=${String(capabilities.executesFirmware)}`,
          },
        ]),
      }));
    } else if (displayConfigError !== null) {
      this.apply((current) => ({
        ...current,
        configError: displayConfigError,
        logs: this.prependLogs(current, [
          {
            dir: 'SYS',
            tag: 'SESSION',
            label: 'CONFIG_ERROR',
            summary: displayConfigError,
          },
        ]),
      }));
    }
    const host: SessionHost = {
      clock: this.clock,
      notificationTimeoutMs: this.notificationTimeoutMs,
      getSnapshot: () => this.store.getSnapshot(),
      apply: (updater) => this.apply(updater),
      appendLog: (draft) => this.appendLog(draft),
      withLog: (current, draft) => this.withLog(current, draft),
      withError: (current, source, code, message) =>
        this.withError(current, source, code, message),
      reportFailure: (role, code, message, label) =>
        this.reportFailure(role, code, message, label),
      reportOperationBusy: (role, action) => this.reportOperationBusy(role, action),
      clean: (text) => this.clean(text),
      activeLink: (role) => this.active[role],
      isCurrentEpoch: (role, epoch) => this.isCurrentEpoch(role, epoch),
      isCurrentLink: (role, epoch, generation, connection) =>
        this.isCurrentLink(role, epoch, generation, connection),
      enqueueRole: (role, task, options) => this.queues[role].enqueue(task, options),
      bondCapableTransport: () =>
        isBondCapableTransport(this.transport) ? this.transport : null,
    };
    const g2Link = new G2Link(host, transport?.capabilities.backend === 'renode');
    const r1Link = new R1Link(host);
    this.g2 = new G2Protocol(host, g2Link, (record, report) => {
      this.features.dispatchG2VersionReadback(
        record,
        report?.leftSoftwareVersion ?? null,
        report?.rightSoftwareVersion ?? null,
      );
    });
    this.r1 = new R1Protocol(host, r1Link);
    this.owners = [this.g2, this.r1];
    this.features = new SessionFeatures<T>(options.features, {
      host,
      g2Link,
      r1Link,
      transport,
      releaseRole: (role) => this.disconnectRoleInternal(role, 'Released for firmware update'),
    });
    this.featureOwners = this.features.owners;
  }

  getSnapshot = (): CompanionSnapshot => this.store.getSnapshot();

  subscribe = (listener: () => void): (() => void) => this.store.subscribe(listener);

  private apply(updater: (current: CompanionSnapshot) => CompanionSnapshot): void {
    const current = this.store.getSnapshot();
    let snapshot = current;
    if (this.micLogTimer !== undefined) {
      clearTimeout(this.micLogTimer);
      this.micLogTimer = undefined;
      const logs = [...this.micLogs.reverse(), ...current.logs].slice(0, this.logLimit);
      this.micLogs.length = 0;
      snapshot = { ...current, logs: Object.freeze(logs) };
    }
    const next = updater(snapshot);
    if (next !== current) this.store.publish(freezeSnapshot(next));
  }

  private createLogEntry(draft: LogDraft): LogEntry {
    this.logCounter += 1;
    const redacted = draft.redacted === true;
    const rawHex = draft.hex ?? null;
    const hex = rawHex === null ? null : redacted ? '[redacted]' : boundHex(redactText(rawHex, this.scrubber), false);
    return {
      id: this.logCounter,
      timeMs: this.clock.date.now().getTime(),
      dir: draft.dir,
      tag: draft.tag,
      label: redactText(draft.label, this.scrubber),
      summary: redactText(draft.summary, this.scrubber),
      hex,
      redacted,
    };
  }

  private prependLogs(current: CompanionSnapshot, drafts: readonly LogDraft[]): readonly LogEntry[] {
    if (drafts.length === 0) return current.logs;
    const entries = drafts.map((draft) => this.createLogEntry(draft)).reverse();
    const merged = [...entries, ...current.logs];
    return Object.freeze(merged.slice(0, this.logLimit));
  }

  private withLog(current: CompanionSnapshot, draft: LogDraft): CompanionSnapshot {
    return { ...current, logs: this.prependLogs(current, [draft]) };
  }

  private appendLog(draft: LogDraft): void {
    this.apply((current) => this.withLog(current, draft));
  }

  private withError(
    current: CompanionSnapshot,
    source: string,
    code: string,
    message: string,
  ): CompanionSnapshot {
    return {
      ...current,
      errorState: {
        code,
        message: redactText(message, this.scrubber),
        source,
        at: this.clock.date.now().getTime(),
      },
    };
  }

  private clean(text: string): string {
    return redactText(text, this.scrubber);
  }

  private reportFailure(role: ActiveRole, code: string, message: string, label: string): void {
    this.apply((current) => {
      const logged = this.withLog(current, {
        dir: 'SYS',
        tag: roleTag(role),
        label,
        summary: `${code}: ${message}`,
      });
      return this.withError(logged, role, code, message);
    });
  }

  private isCurrentEpoch(role: ActiveRole, epoch: number): boolean {
    return this.epochs[role] === epoch;
  }

  private isCurrentLink(
    role: ActiveRole,
    epoch: number,
    generation: number,
    connection: GattConnection,
  ): boolean {
    const record = this.active[role];
    return (
      record !== undefined
      && this.epochs[role] === epoch
      && record.epoch === epoch
      && record.generation === generation
      && record.connection === connection
      && connection.connected
    );
  }

  private cancelWaitersForRole(role: ActiveRole, code: string, message: string): void {
    for (const owner of this.owners) {
      owner.cancelWaitersForRole(role, code, message);
    }
    this.features.cancelWaitersForRole(role, code, message);
  }

  private cancelAllWaiters(code: string, message: string): void {
    for (const owner of this.owners) {
      owner.cancelAllWaiters(code, message);
    }
    this.features.cancelAllWaiters(code, message);
  }

  private reportOperationBusy(role: ActiveRole, action: string): void {
    const message = `${action} rejected: operation queue is full (${MAX_PENDING_ROLE_OPERATIONS} pending)`;
    this.reportFailure(role, 'operation_busy', message, 'OPERATION_BUSY');
  }

  // ---- Bluetooth access ---------------------------------------------------

  /** Requests Bluetooth permission if needed and records whether scanning can start, like Kotlin refreshSystemState. */
  async refreshBluetoothAccess(): Promise<void> {
    const transport = this.transport;
    if (this.getSnapshot().disposed || transport === null) return;
    this.apply((current) => ({ ...current, bluetooth: { status: 'checking' } }));
    const outcome = transport.checkAccess === undefined
      ? { ok: true as const, value: undefined }
      : await transport.checkAccess(new AbortController().signal);
    if (this.getSnapshot().disposed) return;
    this.apply((current) => this.withLog(
      {
        ...current,
        bluetooth: outcome.ok
          ? { status: 'ready' }
          : { status: 'blocked', code: outcome.error.code, message: outcome.error.message },
      },
      {
        dir: 'SYS',
        tag: 'BLE',
        label: outcome.ok ? 'BLUETOOTH_READY' : 'BLUETOOTH_BLOCKED',
        summary: outcome.ok ? 'Bluetooth permission granted and adapter on' : `${outcome.error.code}: ${outcome.error.message}`,
      },
    ));
  }

  // ---- scan -------------------------------------------------------------

  startScan(): void {
    if (this.getSnapshot().disposed) return;
    const transport = this.transport;
    if (transport === null) {
      this.reportFailure('g2_r', 'config_error', this.getSnapshot().configError ?? 'Transport unavailable', 'SCAN_REJECTED');
      return;
    }
    if (this.scanController !== null) return;
    const controller = new AbortController();
    this.scanController = controller;
    this.apply((current) => {
      const cleared = clearError(current, 'scan');
      return {
        ...cleared,
        scan: { status: 'scanning', devices: [], error: null },
        logs: this.prependLogs(cleared, [
          { dir: 'SYS', tag: 'SCAN', label: 'SCAN_START', summary: 'BLE scan started' },
        ]),
      };
    });
    void this.runScan(transport, controller);
  }

  private async runScan(transport: GattTransport, controller: AbortController): Promise<void> {
    try {
      for await (const device of transport.scan(controller.signal)) {
        if (controller.signal.aborted) break;
        this.recordScannedDevice(device);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const code = errorCodeOf(error, 'scan_failed');
        const message = this.clean(errorMessageOf(error));
        this.apply((current) => {
          const updated: CompanionSnapshot = {
            ...current,
            scan: { ...current.scan, status: 'error', error: message },
            logs: this.prependLogs(current, [
              { dir: 'SYS', tag: 'SCAN', label: 'SCAN_ERROR', summary: `${code}: ${message}` },
            ]),
          };
          return this.withError(updated, 'scan', code, message);
        });
        return;
      }
    } finally {
      if (this.scanController === controller) {
        this.scanController = null;
        this.apply((current) => {
          if (current.scan.status !== 'scanning') return current;
          return { ...current, scan: { ...current.scan, status: 'idle' } };
        });
      }
    }
  }

  private recordScannedDevice(device: ScannedDevice): void {
    this.apply((current) => {
      if (current.scan.status !== 'scanning') return current;
      const copy = Object.freeze({
        id: device.id,
        role: device.role,
        name: device.name,
        address: device.address,
        rssi: device.rssi,
      });
      const others = current.scan.devices.filter((existing) => existing.id !== copy.id);
      const devices = sortDevices([...others, copy]);
      return {
        ...current,
        scan: { ...current.scan, devices },
        logs: this.prependLogs(current, [
          {
            dir: 'SYS',
            tag: 'SCAN',
            label: 'SCAN_DEVICE',
            summary: `${copy.name} (${copy.role}) id=${copy.id}`,
          },
        ]),
      };
    });
  }

  stopScan(): void {
    const controller = this.scanController;
    if (controller === null) return;
    this.scanController = null;
    controller.abort();
    this.apply((current) => ({
      ...current,
      scan: { ...current.scan, status: current.scan.status === 'error' ? 'error' : 'idle' },
      logs: this.prependLogs(current, [
        { dir: 'SYS', tag: 'SCAN', label: 'SCAN_STOP', summary: 'BLE scan stopped' },
      ]),
    }));
  }

  toggleScan(): void {
    if (this.getSnapshot().scan.status === 'scanning') this.stopScan();
    else this.startScan();
  }

  // ---- connection lifecycle --------------------------------------------

  private scanDeviceFor(role: ActiveRole): ScannedDevice | undefined {
    return this.getSnapshot().scan.devices.find((device) => device.role === role);
  }

  /** Every successful write and every current notification on session links, until unsubscribed. */
  observeTraffic(listener: (traffic: GattTraffic) => void): () => void {
    this.trafficListeners.add(listener);
    return () => {
      this.trafficListeners.delete(listener);
    };
  }

  private emitTraffic(traffic: GattTraffic): void {
    for (const listener of this.trafficListeners) {
      try {
        listener(traffic);
      } catch (error) {
        if (this.failedTrafficListeners.has(listener)) continue;
        this.failedTrafficListeners.add(listener);
        this.appendLog({
          dir: 'SYS',
          tag: 'SESSION',
          label: 'TRAFFIC_OBSERVER_ERROR',
          summary: `Traffic observer failed: ${this.clean(errorMessageOf(error))}`,
        });
      }
    }
  }

  private withWriteTraffic(connection: GattConnection, role: ActiveRole, address: string | null): GattConnection {
    const emitTraffic = (traffic: GattTraffic): void => this.emitTraffic(traffic);
    return {
      role: connection.role,
      generation: connection.generation,
      capabilities: connection.capabilities,
      get mtu() {
        return connection.mtu;
      },
      get connected() {
        return connection.connected;
      },
      get discoveredGatt() {
        return connection.discoveredGatt ?? null;
      },
      async write(characteristic, data, withResponse) {
        const outcome = await connection.write(characteristic, data, withResponse);
        if (outcome.ok) emitTraffic({ direction: 'tx', role, address, characteristic, data });
        return outcome;
      },
      read: (characteristic) => connection.read(characteristic),
      subscribe: (characteristic) => connection.subscribe(characteristic),
      requestMtu: (bytes) => connection.requestMtu(bytes),
      onNotification: (listener) => connection.onNotification(listener),
      disconnect: () => connection.disconnect(),
    };
  }

  connectToDevice(role: ActiveRole, explicitDevice?: ScannedDevice): Promise<void> {
    delete this.reconnects[role];
    return this.openLink(role, explicitDevice);
  }

  private openLink(role: ActiveRole, explicitDevice?: ScannedDevice): Promise<void> {
    const device = explicitDevice ?? this.scanDeviceFor(role);
    const snapshot = this.getSnapshot();
    if (snapshot.disposed) return Promise.resolve();
    if (snapshot.configError !== null || this.transport === null) {
      this.reportFailure(role, 'config_error', snapshot.configError ?? 'Transport unavailable', 'CONNECT_REJECTED');
      return Promise.resolve();
    }
    if (device === undefined) {
      this.reportFailure(role, 'device_not_found', `No scanned device for ${role}`, 'CONNECT_REJECTED');
      return Promise.resolve();
    }
    const transport = this.transport;
    const epoch = this.epochs[role] + 1;
    this.epochs[role] = epoch;
    if (role === 'g2_r') this.g2.resetSettingPending(epoch);
    const previousController = this.controllers[role];
    previousController?.abort();
    const controller = new AbortController();
    this.controllers[role] = controller;
    this.cancelWaitersForRole(role, 'replaced', 'Connection generation was replaced');
    const previous = this.active[role];
    if (previous !== undefined) {
      delete this.active[role];
      previous.unsubscribe();
      const cleanup = previous.connection.disconnect().catch(() => {});
      this.pendingDisconnect[role] = cleanup;
    }
    const deviceCopy = Object.freeze({
      id: device.id,
      role: device.role,
      name: device.name,
      address: device.address,
      rssi: device.rssi,
    });
    this.apply((current) => {
      const cleared = clearError(current, role);
      const linked = patchLink(cleared, role, {
        device: deviceCopy,
        phase: 'connecting',
        connected: false,
        ready: false,
        generation: null,
        mtu: null,
        discoveredGatt: null,
        error: null,
      });
      const patched = role === 'g2_r' ? patchSettings(linked, { pending: false, firmwareLeft: null, firmwareRight: null }) : linked;
      return this.withLog(patched, {
        dir: 'SYS',
        tag: roleTag(role),
        label: 'CONNECT_START',
        summary: `Connecting ${deviceCopy.name} (${deviceCopy.id}) as ${role}`,
      });
    });

    let readyLink: ActiveLink | null = null;
    return this.queues[role].enqueue(async () => {
      const pending = this.pendingDisconnect[role];
      if (pending !== undefined) {
        delete this.pendingDisconnect[role];
        await pending;
      }
      if (!this.isCurrentEpoch(role, epoch)) return;
      const outcome = await transport.connect(deviceCopy, controller.signal);
      if (!this.isCurrentEpoch(role, epoch)) {
        if (outcome.ok) {
          void outcome.value.disconnect().catch(() => {});
          this.appendLog({
            dir: 'SYS',
            tag: roleTag(role),
            label: 'LATE_RESULT_IGNORED',
            summary: `Ignored late connect result for ${role} (superseded)`,
          });
        }
        return;
      }
      if (!outcome.ok) {
        this.failConnect(role, epoch, deviceCopy, outcome.error);
        return;
      }
      const connection = this.withWriteTraffic(outcome.value, role, deviceCopy.address);
      if (connection.role !== role) {
        void connection.disconnect().catch(() => {});
        this.failConnect(role, epoch, deviceCopy, {
          code: 'role_mismatch',
          message: `Transport connected role ${connection.role} for requested role ${role}`,
          retryable: false,
        });
        return;
      }
      let unsubscribe = (): void => {};
      let unsubscribeDisconnect = (): void => {};
      const record: ActiveLink = {
        role,
        epoch,
        generation: connection.generation,
        device: deviceCopy,
        connection,
        unsubscribe: () => {
          unsubscribe();
          unsubscribeDisconnect();
        },
      };
      this.active[role] = record;
      unsubscribe = connection.onNotification((notification) => {
        this.handleNotification(role, epoch, connection.generation, connection, notification);
      });
      this.apply((current) => {
        const capabilities = connection.capabilities;
        const withCaps: CompanionSnapshot = {
          ...current,
          backend: capabilities.backend,
          executesFirmware: capabilities.executesFirmware,
          capabilities,
          r1: { ...current.r1, g2Binding: g2BindingState(capabilities) },
        };
        const patched = patchLink(withCaps, role, {
          phase: 'subscribing',
          connected: true,
          ready: false,
          generation: connection.generation,
          mtu: connection.mtu,
          discoveredGatt: connection.discoveredGatt?.map((service) => ({
            uuid: service.uuid,
            characteristics: [...service.characteristics],
          })) ?? null,
          error: null,
        });
        return this.withLog(patched, {
          dir: 'SYS',
          tag: roleTag(role),
          label: 'CONNECTED',
          summary: `Connected ${role} generation ${connection.generation} mtu=${connection.mtu}`,
        });
      });

      unsubscribeDisconnect = outcome.value.onDisconnected?.((error) => {
        if (!this.isCurrentEpoch(role, epoch) || this.active[role] !== record) return;
        const recover = error.code === 'socket_closed' && error.retryable
          && linkFor(this.getSnapshot(), role).ready;
        const reconnect = {};
        if (recover) this.reconnects[role] = reconnect;
        void this.disconnectRoleInternal(role, 'Connection lost', error).then(() => {
          if (recover) return this.reconnect(role, deviceCopy, reconnect);
        });
      }) ?? unsubscribeDisconnect;
      if (!this.isCurrentEpoch(role, epoch)) {
        unsubscribeDisconnect();
        return;
      }

      const notifyCharacteristics = this.notifyCharacteristicsFor(role);
      for (const characteristic of notifyCharacteristics) {
        const subscribed = await connection.subscribe(characteristic);
        if (!this.isCurrentEpoch(role, epoch)) {
          await this.dropUncurrentConnection(record);
          return;
        }
        if (!subscribed.ok) {
          // Only file replies use this service, so glasses without it still connect.
          if (characteristic === G2_FILE_NOTIFY && connection.connected) {
            this.appendLog({
              dir: 'SYS',
              tag: roleTag(role),
              label: 'FILE_SERVICE_MISSING',
              summary: `File replies unavailable: ${subscribed.error.message}`,
            });
            continue;
          }
          await this.failActiveSetup(role, epoch, record, 'SUBSCRIBE_FAILED', subscribed.error);
          return;
        }
        this.apply((current) => {
          const patched = patchLink(current, role, {});
          return this.withLog(patched, {
            dir: 'SYS',
            tag: roleTag(role),
            label: 'CCCD_SUBSCRIBED',
            summary: `CCCD enabled for ${characteristic}`,
          });
        });
      }

      this.apply((current) =>
        patchLink(current, role, { phase: 'negotiating-mtu' }),
      );
      const mtuOutcome = await connection.requestMtu(G2_MTU);
      if (!this.isCurrentEpoch(role, epoch)) {
        await this.dropUncurrentConnection(record);
        return;
      }
      if (!mtuOutcome.ok) {
        await this.failActiveSetup(role, epoch, record, 'MTU_FAILED', mtuOutcome.error);
        return;
      }
      this.apply((current) =>
        patchLink(current, role, { mtu: mtuOutcome.value }),
      );

      if (role === 'g2_r') {
        await this.g2.runSession(epoch, record);
        readyLink = record;
        return;
      }
      if (role === 'g2_l') {
        this.apply((current) => {
          const cleared = clearError(current, 'g2_l');
          const patched = patchLink(cleared, 'g2_l', {
            phase: 'ready',
            connected: true,
            ready: true,
            error: null,
          });
          return this.withLog(patched, {
            dir: 'SYS',
            tag: 'G2L',
            label: 'G2L_READY',
            summary: `Left lens ready at MTU ${mtuOutcome.value}`,
          });
        });
        return;
      }
      await this.r1.runSession(epoch, record);
      readyLink = record;
    }, { bypassLimit: true }).then(() => {
      if (readyLink !== null) this.features.scheduleReady(readyLink);
    }, async (error: unknown) => {
      if (!this.isCurrentEpoch(role, epoch)) return;
      const failure = {
        code: errorCodeOf(error, 'connect_failed'),
        message: errorMessageOf(error),
        retryable: true,
      };
      const record = this.active[role];
      if (record !== undefined) {
        await this.failActiveSetup(role, epoch, record, 'CONNECT_FAILED', failure);
      } else {
        this.failConnect(role, epoch, deviceCopy, failure);
      }
    });
  }

  /** Tries again until the link is ready, the delays run out, or the user takes over the role. */
  private async reconnect(role: ActiveRole, device: ScannedDevice, current: object): Promise<void> {
    for (const delay of RECONNECT_DELAYS_MS) {
      if (delay > 0) await new Promise<void>((resolve) => { deviceClock.setTimeout(resolve, delay); });
      if (this.reconnects[role] !== current || this.getSnapshot().disposed) return;
      await this.openLink(role, device);
      if (linkFor(this.getSnapshot(), role).ready) return;
    }
  }

  private notifyCharacteristicsFor(role: ActiveRole): readonly string[] {
    if (role === 'g2_r') return [G2_CONTROL_NOTIFY, G2_FILE_NOTIFY];
    if (role === 'g2_l') return [G2_CONTROL_NOTIFY, G2_RENDER_NOTIFY];
    return [R1_MAIN_NOTIFY];
  }

  private async dropUncurrentConnection(record: ActiveLink): Promise<void> {
    record.unsubscribe();
    await record.connection.disconnect().catch(() => {});
    this.appendLog({
      dir: 'SYS',
      tag: roleTag(record.role),
      label: 'LATE_RESULT_IGNORED',
      summary: `Ignored late setup result for ${record.role} generation ${record.generation}`,
    });
  }

  private failConnect(
    role: ActiveRole,
    epoch: number,
    device: ScannedDevice,
    error: AppError,
  ): void {
    if (!this.isCurrentEpoch(role, epoch)) return;
    delete this.controllers[role];
    this.apply((current) => {
      const cleared = clearError(current, role);
      const patched = patchLink(cleared, role, {
        device,
        phase: 'error',
        connected: false,
        ready: false,
        mtu: null,
        discoveredGatt: null,
        error: this.clean(error.message),
      });
      const logged = this.withLog(patched, {
        dir: 'SYS',
        tag: roleTag(role),
        label: 'CONNECT_FAILED',
        summary: `${error.code}: ${error.message}`,
      });
      return this.withError(logged, role, error.code, error.message);
    });
  }

  private async failActiveSetup(
    role: ActiveRole,
    epoch: number,
    record: ActiveLink,
    label: 'SUBSCRIBE_FAILED' | 'MTU_FAILED' | 'CONNECT_FAILED',
    error: AppError,
  ): Promise<void> {
    if (!this.isCurrentEpoch(role, epoch) || this.active[role] !== record) {
      await this.dropUncurrentConnection(record);
      return;
    }
    delete this.active[role];
    record.unsubscribe();
    this.cancelWaitersForRole(role, 'disconnected', `${role} setup failed`);
    this.apply((current) => {
      const patched = patchLink(current, role, {
        phase: 'error',
        connected: false,
        ready: false,
        generation: null,
        mtu: null,
        discoveredGatt: null,
        error: this.clean(error.message),
      });
      const logged = this.withLog(patched, {
        dir: 'SYS',
        tag: roleTag(role),
        label,
        summary: `${error.code}: ${error.message}`,
      });
      return this.withError(logged, role, error.code, error.message);
    });
    if (this.isCurrentEpoch(role, epoch)) delete this.controllers[role];
    await record.connection.disconnect().catch(() => {});
  }

  private async disconnectRoleInternal(role: ActiveRole, reason: string, loss?: AppError): Promise<void> {
    if (loss === undefined) delete this.reconnects[role];
    this.epochs[role] += 1;
    if (role === 'g2_r') this.g2.resetSettingPending(this.epochs.g2_r);
    const controller = this.controllers[role];
    controller?.abort();
    delete this.controllers[role];
    const record = this.active[role];
    delete this.active[role];
    this.cancelWaitersForRole(role, 'disconnected', `${role} disconnected`);
    record?.unsubscribe();
    this.apply((current) => {
      const cleared = clearError(current, role);
      const reset = this.resetRoleState(cleared, role);
      const patched = patchLink(reset, role, {
        ...idleLink(role),
        ignoredNotifications: linkFor(cleared, role).ignoredNotifications,
        device: linkFor(current, role).device,
        ...(loss === undefined ? {} : {
          phase: 'error',
          error: this.clean(loss.code === 'request_timeout'
            ? `${loss.message} Reconnect the device before trying again.`
            : loss.message),
        }),
      });
      const logged = this.withLog(patched, {
        dir: 'SYS',
        tag: roleTag(role),
        label: loss === undefined ? 'DISCONNECTED' : 'CONNECTION_LOST',
        summary: `${reason} (${role})`,
      });
      return loss === undefined ? logged : this.withError(logged, role, loss.code, loss.message);
    });
    if (record !== undefined && loss === undefined) {
      await record.connection.disconnect().catch(() => {});
    }
  }

  private resetRoleState(current: CompanionSnapshot, role: ActiveRole): CompanionSnapshot {
    if (role === 'r1') {
      return patchR1(current, {
        pair: idleOperation(),
        timeSync: idleR1TimeSync(),
        osBond: { status: 'idle', supported: false, detail: 'Not attempted' },
      });
    }
    if (role === 'g2_r') {
      const reset = patchG2(current, {
        auth: idleOperation(),
        pipeRole: idleOperation(),
        timeSync: idleG2TimeSync(),
        configRequested: false,
      });
      return patchSettings(reset, { pending: false, firmwareLeft: null, firmwareRight: null });
    }
    return current;
  }

  disconnect(role: ActiveRole): Promise<void> {
    return this.disconnectRoleInternal(role, 'Disconnected by user');
  }

  disconnectG2(): Promise<void> {
    return Promise.all([this.disconnect('g2_r'), this.disconnect('g2_l')]).then(() => {});
  }

  disconnectR1(): Promise<void> {
    return this.disconnect('r1');
  }

  retry(role: ActiveRole): Promise<void> {
    const device = this.active[role]?.device ?? linkFor(this.getSnapshot(), role).device ?? undefined;
    if (device === undefined) {
      const scanned = this.scanDeviceFor(role);
      if (scanned === undefined) {
        this.reportFailure(role, 'device_not_found', `No device available for ${role}`, 'RETRY_REJECTED');
        return Promise.resolve();
      }
      return this.connectToDevice(role, scanned);
    }
    return this.connectToDevice(role, device);
  }

  dispose(): Promise<void> {
    if (this.disposal !== null) return this.disposal;
    this.scanController?.abort();
    this.scanController = null;
    for (const role of ACTIVE_ROLES) {
      delete this.reconnects[role];
      this.epochs[role] += 1;
      this.controllers[role]?.abort();
      delete this.controllers[role];
      this.active[role]?.unsubscribe();
      delete this.active[role];
    }
    this.g2.resetSettingPending(this.epochs.g2_r);
    this.cancelAllWaiters('disposed', 'Session was disposed');
    const featureDisposal = this.features.dispose();
    this.apply((current) => {
      let next = current;
      for (const role of ACTIVE_ROLES) {
        next = this.resetRoleState(next, role);
        next = patchLink(next, role, { ...idleLink(role), device: linkFor(current, role).device });
      }
      return {
        ...next,
        scan: { status: 'idle', devices: current.scan.devices, error: null },
        disposed: true,
        logs: this.prependLogs(next, [
          { dir: 'SYS', tag: 'SESSION', label: 'DISPOSED', summary: 'Session disposed' },
        ]),
      };
    });
    this.disposal = Promise.all([featureDisposal, disposeTransport(this.transport)]).then(() => {});
    return this.disposal;
  }

  // ---- public feature facade -------------------------------------------

  retryG2Auth(): Promise<void> {
    return this.retryThenReady('g2_r', () => this.g2.retryAuth());
  }

  sendG2TimeSync(): Promise<void> {
    return this.g2.sendTimeSync();
  }

  sendG2Brightness(level: number = G2_BRIGHTNESS_DEFAULT): Promise<void> {
    return this.g2.sendBrightness(level);
  }

  toggleG2SilentMode(): Promise<void> {
    return this.g2.toggleSilentMode();
  }

  toggleG2WearDetection(): Promise<void> {
    return this.g2.toggleWearDetection();
  }

  retryR1Pair(): Promise<void> {
    return this.retryThenReady('r1', () => this.r1.retryPair());
  }

  private async retryThenReady(role: 'g2_r' | 'r1', retry: () => Promise<void>): Promise<void> {
    const record = this.active[role];
    await retry();
    if (record !== undefined) this.features.scheduleReady(record);
  }

  syncR1Time(): Promise<void> {
    return this.r1.syncTime();
  }

  // ---- notifications ----------------------------------------------------

  private recordIgnoredNotification(role: ActiveRole, staleGeneration: number): void {
    this.apply((current) => {
      const link = linkFor(current, role);
      const activeGeneration = this.active[role]?.generation ?? null;
      const patched = patchLink(current, role, {
        ignoredNotifications: link.ignoredNotifications + 1,
      });
      return this.withLog(patched, {
        dir: 'RX',
        tag: roleTag(role),
        label: 'LATE_NOTIFICATION_IGNORED',
        summary: `Ignored notification from generation ${staleGeneration} for ${role} (active generation ${activeGeneration ?? 'none'})`,
      });
    });
  }

  private handleNotification(
    role: ActiveRole,
    epoch: number,
    generation: number,
    connection: GattConnection,
    notification: GattNotification,
  ): void {
    if (!this.isCurrentLink(role, epoch, generation, connection)) {
      this.recordIgnoredNotification(role, generation);
      return;
    }
    const record = this.active[role];
    if (record === undefined) {
      this.recordIgnoredNotification(role, generation);
      return;
    }
    this.emitTraffic({
      direction: 'rx',
      role,
      address: record.device.address,
      characteristic: notification.characteristic,
      data: notification.data,
    });
    if (role === 'g2_l' && notification.characteristic.toLowerCase() === G2_RENDER_NOTIFY.toLowerCase()) {
      this.micLogs.push(this.createLogEntry({
        dir: 'RX',
        tag: 'G2L',
        label: 'G2L_RENDER_RX',
        summary: `Left render notification ${notification.data.length}B`,
        hex: bytesToHex(notification.data),
      }));
      if (this.micLogs.length > this.logLimit) this.micLogs.shift();
      this.micLogTimer ??= setTimeout(() => this.apply((current) => current), 200);
      this.features.dispatchG2Mic(record, notification);
      return;
    }
    if (role === 'r1') {
      const packet = this.r1.handleNotification(record, notification);
      if (packet !== null) this.features.dispatchR1(record, packet);
      return;
    }
    const inbound = this.g2.handleNotification(record, notification);
    if (inbound === null) return;
    if (inbound.accepted) this.features.dispatchG2(record, inbound.message);
    else this.features.dispatchG2Rejected(record, inbound.message);
  }
}
