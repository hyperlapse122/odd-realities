import {
  G2FrameCodec,
  G2Reassembler,
  type G2Message,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import {
  G2Link,
  RoleOperationQueue,
  createFixedClock,
  SessionStore,
  freezeSnapshot,
  type ActiveLink,
  type LogDraft,
  type SessionHost,
  createInitialSnapshot,
  patchG2,
  patchLink,
  type ActiveRole,
  type CompanionSnapshot,
  type LogEntry,
  type G2FeatureMessage,
} from '@hyperlapse122/odd-realities-react-native/session';
import { G2AppsOwner, type G2AppsOwnerOptions } from '../../../src/features/g2-apps/owner';
import type { GattNotification } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  FakeConnection,
  EMULATOR_CAPABILITIES,
} from '../../session/fake-transport';

const DEVICE = {
  id: 'g2_r',
  role: 'g2_r' as const,
  name: 'Even G2_S21_R_0201',
  address: '02:45:76:00:02:01',
  rssi: -40,
};

const FIXED_EPOCH_MS = Date.UTC(2026, 11, 18, 3, 4, 5);

export class TestAppsHost implements SessionHost {
  readonly clock = createFixedClock(FIXED_EPOCH_MS, 540);
  readonly notificationTimeoutMs: number;
  connection: FakeConnection;
  readonly link: G2Link;
  readonly owner: G2AppsOwner;
  readonly store: SessionStore<CompanionSnapshot>;
  readonly queues: Record<ActiveRole, RoleOperationQueue> = {
    g2_r: new RoleOperationQueue(),
    g2_l: new RoleOperationQueue(),
    r1: new RoleOperationQueue(),
  };
  readonly active: Partial<Record<ActiveRole, ActiveLink>> = {};
  private epochs: Record<ActiveRole, number> = { g2_r: 1, g2_l: 1, r1: 1 };
  private responder: ((serviceId: number, payload: Uint8Array) => void) | null = null;
  private logCounter = 0;
  private static readonly LOG_LIMIT = 300;

  constructor(options: {
    readonly timeoutMs?: number;
    readonly owner?: Omit<G2AppsOwnerOptions, 'engine'>;
  } = {}) {
    this.notificationTimeoutMs = options.timeoutMs ?? 400;
    const initial = createInitialSnapshot();
    const ready = patchLink(
      patchG2(initial, {
        auth: { status: 'ok', result: 0, error: null },
      }),
      'g2_r',
      {
        device: DEVICE,
        phase: 'ready',
        connected: true,
        ready: true,
        generation: 1,
        mtu: 247,
      },
    );
    this.store = new SessionStore(freezeSnapshot(ready));
    this.connection = new FakeConnection({
      role: 'g2_r',
      generation: 1,
      capabilities: EMULATOR_CAPABILITIES,
    });
    this.connection.mtu = 247;
    const record: ActiveLink = {
      role: 'g2_r',
      epoch: 1,
      generation: 1,
      device: DEVICE,
      connection: this.connection,
      unsubscribe: () => {},
    };
    this.active.g2_r = record;
    this.wrapConnection(this.connection);
    this.link = new G2Link(this);
    const timeoutMs = options.timeoutMs ?? 400;
    this.owner = new G2AppsOwner(this, this.link, {
      appTimeoutMs: timeoutMs,
      evenHubTimeoutMs: timeoutMs,
      dashboardExtTimeoutMs: timeoutMs,
      audioReportTimeoutMs: timeoutMs,
      retryAttempts: 1,
      imageFragmentDelayMs: 0,
      evenHubHeartbeatMs: 60_000,
      navigationTickMs: 10,
      telepromptHeartbeatMs: 60_000,
      streamTimeScale: 0.01,
      ...options.owner,
    });
  }

  private wrapConnection(connection: FakeConnection): void {
    const original = connection.write.bind(connection);
    const reassembler = new G2Reassembler();
    connection.write = async (characteristic, data, withResponse = false) => {
      const outcome = await original(characteristic, data, withResponse);
      if (
        outcome.ok
        && this.responder !== null
        && characteristic.toLowerCase() === GATT_UUIDS.G2_CONTROL_WRITE.toLowerCase()
      ) {
        if (G2FrameCodec.decode(data) !== null) {
          const message = reassembler.feed(data);
          if (message !== null && message.crcOk) {
            this.responder(message.serviceId, message.payload);
          }
        }
      }
      return outcome;
    };
  }

  installResponder(handler: ((serviceId: number, payload: Uint8Array) => void) | null): void {
    this.responder = handler;
  }

  reconnect(): void {
    const previousEpoch = this.epochs.g2_r;
    const nextEpoch = previousEpoch + 1;
    const nextGeneration = 2;
    this.epochs.g2_r = nextEpoch;
    const connection = new FakeConnection({
      role: 'g2_r',
      generation: nextGeneration,
      capabilities: EMULATOR_CAPABILITIES,
    });
    connection.mtu = 247;
    this.wrapConnection(connection);
    this.connection = connection;
    this.active.g2_r = {
      role: 'g2_r',
      epoch: nextEpoch,
      generation: nextGeneration,
      device: DEVICE,
      connection,
      unsubscribe: () => {},
    };
    this.apply((current) =>
      patchLink(current, 'g2_r', {
        phase: 'ready',
        connected: true,
        ready: true,
        generation: nextGeneration,
        mtu: 247,
      }),
    );
  }

  getSnapshot = (): CompanionSnapshot => this.store.getSnapshot();

  apply = (updater: (current: CompanionSnapshot) => CompanionSnapshot): void => {
    const current = this.store.getSnapshot();
    const next = updater(current);
    if (next !== current) this.store.publish(freezeSnapshot(next));
  };

  private cleanText(text: string): string {
    return text;
  }

  private createLog(draft: LogDraft): LogEntry {
    this.logCounter += 1;
    const redacted = draft.redacted === true;
    return {
      id: this.logCounter,
      timeMs: this.clock.date.now().getTime(),
      dir: draft.dir,
      tag: draft.tag,
      label: this.cleanText(draft.label),
      summary: this.cleanText(draft.summary),
      hex: draft.hex === undefined || draft.hex === null
        ? null
        : redacted
          ? '[redacted]'
          : this.cleanText(draft.hex),
      redacted,
    };
  }

  appendLog = (draft: LogDraft): void => {
    this.apply((current) => this.withLog(current, draft));
  };

  withLog = (current: CompanionSnapshot, draft: LogDraft): CompanionSnapshot => {
    return {
      ...current,
      logs: [this.createLog(draft), ...current.logs].slice(0, TestAppsHost.LOG_LIMIT),
    };
  };

  withError = (
    current: CompanionSnapshot,
    source: string,
    code: string,
    message: string,
  ): CompanionSnapshot => ({
    ...current,
    errorState: {
      code,
      message: this.cleanText(message),
      source,
      at: this.clock.date.now().getTime(),
    },
  });

  reportFailure = (role: ActiveRole, code: string, message: string, label: string): void => {
    this.apply((current) => {
      const logged = this.withLog(current, {
        dir: 'SYS',
        tag: role,
        label,
        summary: `${code}: ${message}`,
      });
      return this.withError(logged, role, code, message);
    });
  };

  reportOperationBusy = (role: ActiveRole, action: string): void => {
    this.reportFailure(
      role,
      'operation_busy',
      `${action} rejected: operation queue is full (3 pending)`,
      'OPERATION_BUSY',
    );
  };

  clean = (text: string): string => this.cleanText(text);

  activeLink = (role: ActiveRole): ActiveLink | undefined => this.active[role];

  isCurrentEpoch = (role: ActiveRole, epoch: number): boolean => this.epochs[role] === epoch;

  isCurrentLink = (
    role: ActiveRole,
    epoch: number,
    generation: number,
    connection: FakeConnection,
  ): boolean => {
    const record = this.active[role];
    return (
      record !== undefined
      && this.epochs[role] === epoch
      && record.epoch === epoch
      && record.generation === generation
      && record.connection === connection
      && connection.connected
    );
  };

  enqueueRole = (
    role: ActiveRole,
    task: () => Promise<void>,
    options?: Parameters<RoleOperationQueue['enqueue']>[1],
  ): Promise<void> => this.queues[role].enqueue(task, options);

  bondCapableTransport = () => null;

  makeMessage(serviceId: number, payload: Uint8Array): G2FeatureMessage {
    const record = this.active.g2_r;
    if (record === undefined) throw new Error('no active g2_r link');
    const message: G2Message = {
      serviceId,
      syncId: 1,
      notify: true,
      resultCode: 0,
      sourceId: 1,
      destinationId: 2,
      payload: payload.slice(),
      crcOk: true,
      packetCount: 1,
    };
    return {
      role: 'g2_r',
      epoch: record.epoch,
      generation: record.generation,
      link: record,
      message,
    };
  }

  feed(serviceId: number, payload: Uint8Array): void {
    this.owner.handleG2Message(this.makeMessage(serviceId, payload));
  }

  feedNotification(notification: GattNotification): void {
    const record = this.active.g2_r;
    if (record === undefined) return;
    const message = this.link.readNotification(
      'g2_r',
      record.epoch,
      record.generation,
      record,
      notification,
    );
    if (message === null) return;
    this.owner.handleG2Message({
      role: 'g2_r',
      epoch: record.epoch,
      generation: record.generation,
      link: record,
      message,
    });
  }

  /** Decodes every raw G2 write into reassembled (serviceId,payload) messages. */
  writtenMessages(): Array<{ readonly serviceId: number; readonly payload: Uint8Array }> {
    const reassembler = new G2Reassembler();
    const messages: Array<{ readonly serviceId: number; readonly payload: Uint8Array }> = [];
    for (const write of this.connection.writes) {
      if (write.characteristic.toLowerCase() !== GATT_UUIDS.G2_CONTROL_WRITE.toLowerCase()) continue;
      const packet = G2FrameCodec.decode(write.data);
      if (packet === null) continue;
      const message = reassembler.feed(write.data);
      if (message !== null) {
        messages.push({ serviceId: message.serviceId, payload: message.payload });
      }
    }
    return messages;
  }

  disconnectLink(): void {
    this.epochs.g2_r += 1;
    const record = this.active.g2_r;
    if (record !== undefined) {
      if (record.connection instanceof FakeConnection) record.connection.connected = false;
      delete this.active.g2_r;
    }
    this.apply((current) =>
      patchLink(current, 'g2_r', {
        phase: 'disconnected',
        connected: false,
        ready: false,
      }),
    );
  }

  disposeOwner(): void {
    this.owner.dispose();
    this.connection.connected = false;
  }
}
