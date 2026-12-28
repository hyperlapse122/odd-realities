import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EvenAiCmd,
  EvenAiProto,
  G2FrameCodec,
  G2Reassembler,
  G2Sid,
  NotificationProto,
  ProtoReader,
  RingProtocol,
  TranslateProto,
  type G2Message,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import { createEvenAudio } from '../../modules/even-audio/src/even-audio';
import { createEvenLc3 } from '@hyperlapse122/odd-realities-lc3/pure';
import { createAppFeatureFactories, type AppFeatureOwners } from '../../src/features/app-features';
import { createDocumentStorage } from '../../src/storage/document-storage';
import { FakeDocumentFileSystem } from '../storage/fake-document-file-system';
import {
  type G2FeatureMessage,
  type G2FeatureRawNotification,
  type R1FeatureMessage,
  type SessionFeatureOwner,
  createFixedClock,
  CompanionSession,
  type SessionFeatureFactories,
  type SessionFeatureOwners,
  type ActiveRole,
} from '@hyperlapse122/odd-realities-react-native/session';
import { EvenAiOwner } from '../../src/features/even-ai/owner';
import { G2AppsOwner } from '../../src/features/g2-apps/owner';
import { healthFirmwareStateOf, type FirmwareCachePort } from '../../src/features/health';
import { ToolsSettingsFeature } from '../../src/features/tools/feature';
import { createCompanionSession } from '../../src/session/runtime-core';
import type { ScannedDevice } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  DEFAULT_DEVICES,
  FakeConnection,
  FakeTransport,
  flushMicrotasks,
} from './fake-transport';
import { waitFor } from '../support/wait';

const FIXED_EPOCH_MS = Date.UTC(2026, 11, 18, 3, 4, 5);
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

class RecordingOwner implements SessionFeatureOwner {
  readonly g2: G2FeatureMessage[] = [];
  readonly rejected: G2FeatureMessage[] = [];
  readonly r1: R1FeatureMessage[] = [];
  readonly mic: G2FeatureRawNotification[] = [];
  readonly cancelledRoles: ActiveRole[] = [];
  g2Ready = 0;
  r1Ready = 0;
  cancelAll = 0;
  disposed = 0;
  throwOnG2 = false;

  handleG2Message(message: G2FeatureMessage): void {
    if (this.throwOnG2) throw new Error('owner exploded');
    this.g2.push(message);
  }

  handleG2Rejected(message: G2FeatureMessage): void {
    this.rejected.push(message);
  }

  handleR1Message(message: R1FeatureMessage): void {
    this.r1.push(message);
  }

  handleG2RawNotification(message: G2FeatureRawNotification): void {
    this.mic.push(message);
  }

  onG2Ready(): void {
    this.g2Ready += 1;
  }

  onR1Ready(): void {
    this.r1Ready += 1;
  }

  cancelWaitersForRole(role: ActiveRole): void {
    this.cancelledRoles.push(role);
  }

  cancelAllWaiters(): void {
    this.cancelAll += 1;
  }

  dispose(): void {
    this.disposed += 1;
  }
}

interface TwoOwners {
  readonly first: RecordingOwner;
  readonly second: RecordingOwner;
}

function track<T extends SessionFeatureOwners<T>>(session: CompanionSession<T>, transport: FakeTransport): CompanionSession<T> {
  cleanups.push(() => session.dispose(), () => transport.dispose());
  return session;
}

function createSession<T extends SessionFeatureOwners<T>>(
  transport: FakeTransport,
  features: SessionFeatureFactories<T>,
  notificationTimeoutMs = 50,
): CompanionSession<T> {
  return track(new CompanionSession({
    transport,
    clock: createFixedClock(FIXED_EPOCH_MS, 0),
    notificationTimeoutMs,
    features,
  }), transport);
}

function createTwoOwnerSession(transport: FakeTransport): CompanionSession<TwoOwners> {
  return createSession(transport, {
    first: () => new RecordingOwner(),
    second: () => new RecordingOwner(),
  });
}

function deviceFor(role: ActiveRole): ScannedDevice {
  const device = DEFAULT_DEVICES.find((candidate) => candidate.role === role);
  if (device === undefined) throw new Error(`missing fake device ${role}`);
  return device;
}

function connectionFor(transport: FakeTransport, role: ActiveRole): FakeConnection {
  const connection = transport.connections.filter((candidate) => candidate.role === role).at(-1);
  if (connection === undefined) throw new Error(`missing ${role} connection`);
  return connection;
}

function emitG2(connection: FakeConnection, serviceId: number, payload: Uint8Array, resultCode = 0): void {
  for (const frame of G2FrameCodec.encode(serviceId, payload, 200, true, 2, 1, 247, true, resultCode)) {
    connection.emit(GATT_UUIDS.G2_CONTROL_NOTIFY, frame);
  }
}

function labels(session: CompanionSession<object>): string[] {
  return session.getSnapshot().logs.map((entry) => entry.label);
}

describe('session feature registration', () => {
  it('fans one validated G2 frame and R1 packet out to every owner with its own payload copy', async () => {
    const transport = new FakeTransport();
    const session = createTwoOwnerSession(transport);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    await session.connectToDevice('r1', deviceFor('r1'));
    const { first, second } = session.featureOwners;
    first.g2.length = 0;
    second.g2.length = 0;

    const payload = Uint8Array.from({ length: 600 }, (_, index) => index & 0xff);
    emitG2(connectionFor(transport, 'g2_r'), G2Sid.UI_EVEN_AI, payload);
    connectionFor(transport, 'r1').emit(
      GATT_UUIDS.R1_MAIN_NOTIFY,
      RingProtocol.encodeV2(55, 0, 0, 9, Uint8Array.of(4), 0),
    );

    expect(first.g2).toHaveLength(1);
    expect(second.g2).toHaveLength(1);
    expect(first.g2[0]?.message.payload).toEqual(payload);
    expect(first.g2[0]?.message.payload).not.toBe(second.g2[0]?.message.payload);
    expect(first.r1.at(-1)?.packet.subOrdinal).toBe(9);
    expect(second.r1.at(-1)?.packet.subOrdinal).toBe(9);
  });

  it('isolates an owner that throws so later owners still receive the frame', async () => {
    const transport = new FakeTransport();
    const session = createTwoOwnerSession(transport);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const { first, second } = session.featureOwners;
    first.throwOnG2 = true;
    second.g2.length = 0;

    emitG2(connectionFor(transport, 'g2_r'), G2Sid.UI_EVEN_AI, Uint8Array.of(1, 2, 3));

    expect(second.g2).toHaveLength(1);
    const failure = session.getSnapshot().logs.find((entry) => entry.label === 'FEATURE_MESSAGE_FAILED');
    expect(failure?.summary).toContain('first feature callback failed: owner exploded');
  });

  it('drops notifications from a replaced generation', async () => {
    const transport = new FakeTransport();
    const session = createTwoOwnerSession(transport);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const oldConnection = connectionFor(transport, 'g2_r');
    const oldListener = oldConnection.unsubscribedListeners[0];
    if (oldListener === undefined) throw new Error('missing original listener');
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const { first } = session.featureOwners;
    const before = first.g2.length;

    for (const frame of G2FrameCodec.encode(G2Sid.UI_EVEN_AI, Uint8Array.of(9), 201, true, 2, 1, 247, true)) {
      oldConnection.emitToListener(oldListener, frame);
    }

    expect(first.g2).toHaveLength(before);
    expect(session.getSnapshot().g2.right.ignoredNotifications).toBe(1);
  });

  it('routes a nonzero outer result code to handleG2Rejected, never to handleG2Message', async () => {
    const transport = new FakeTransport();
    const session = createTwoOwnerSession(transport);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const { first, second } = session.featureOwners;
    first.g2.length = 0;

    emitG2(connectionFor(transport, 'g2_r'), G2Sid.UI_EVEN_AI, Uint8Array.of(1, 2, 3), 9);

    expect(first.g2).toHaveLength(0);
    expect(first.rejected).toHaveLength(1);
    expect(second.rejected).toHaveLength(1);
    expect(first.rejected[0]?.message).toMatchObject({ serviceId: G2Sid.UI_EVEN_AI, resultCode: 9 });
    expect(first.rejected[0]?.message.payload).toEqual(Uint8Array.of(1, 2, 3));
    expect(first.rejected[0]?.message.payload).not.toBe(second.rejected[0]?.message.payload);
    expect(labels(session)).toContain('G2_RESULT_REJECTED');
    expect(session.getSnapshot().errorState).toMatchObject({ code: 'g2_result_code' });
  });

  it('fails a waiting core request when its response carries a nonzero result code', async () => {
    const transport = new FakeTransport();
    transport.connectionMutator = (connection) => {
      if (connection.role === 'g2_r') connection.g2ResultCode = 9;
    };
    const session = createTwoOwnerSession(transport);

    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    await flushMicrotasks();

    expect(session.getSnapshot().g2.auth.status).toBe('failed');
    expect(session.getSnapshot().g2.auth.error).toContain('result code 9');
    expect(session.featureOwners.first.g2Ready).toBe(0);
    expect(labels(session)).toContain('G2_RESULT_REJECTED');
  });

  it('routes left-lens microphone notifications to the mic path without G2 frame parsing', async () => {
    const transport = new FakeTransport();
    const session = createTwoOwnerSession(transport);
    await session.connectToDevice('g2_l', deviceFor('g2_l'));
    const micPacket = Uint8Array.from({ length: 205 }, (_, index) => (index * 7) & 0xff);

    connectionFor(transport, 'g2_l').emit(GATT_UUIDS.G2_RENDER_NOTIFY, micPacket);

    const { first, second } = session.featureOwners;
    expect(first.mic).toHaveLength(1);
    expect(second.mic).toHaveLength(1);
    expect(first.mic[0]?.notification.data).toEqual(micPacket);
    expect(first.g2).toHaveLength(0);
    expect(labels(session)).not.toContain('G2_FRAME_UNPARSEABLE');
    expect(session.getSnapshot().errorState).toBeNull();
  });

  it('runs ready hooks after setup, but not for a generation replaced before they fire', async () => {
    const queued: Array<() => void> = [];
    vi.stubGlobal('queueMicrotask', (callback: () => void) => {
      queued.push(callback);
    });
    const transport = new FakeTransport();
    const session = createTwoOwnerSession(transport);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const staleReady = queued.splice(0);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const currentReady = queued.splice(0);
    vi.unstubAllGlobals();
    expect(staleReady.length).toBeGreaterThan(0);

    for (const callback of staleReady) callback();
    expect(session.featureOwners.first.g2Ready).toBe(0);
    for (const callback of currentReady) callback();
    expect(session.featureOwners.first.g2Ready).toBe(1);
    expect(session.featureOwners.second.g2Ready).toBe(1);
  });

  it('does not run ready hooks when G2 auth or R1 pairing fails', async () => {
    const transport = new FakeTransport();
    transport.connectionMutator = (connection) => {
      if (connection.role === 'g2_r') connection.authResult = 1;
      if (connection.role === 'r1') connection.pairAckStatus = 7;
    };
    const session = createTwoOwnerSession(transport);

    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    await session.connectToDevice('r1', deviceFor('r1'));
    await flushMicrotasks();

    expect(session.featureOwners.first.g2Ready).toBe(0);
    expect(session.featureOwners.first.r1Ready).toBe(0);
  });

  it('drops a rejected frame from a replaced generation', async () => {
    const transport = new FakeTransport();
    const session = createTwoOwnerSession(transport);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const stale = connectionFor(transport, 'g2_r');
    await session.connectToDevice('g2_r', deviceFor('g2_r'));

    emitG2(stale, G2Sid.UI_EVEN_AI, Uint8Array.of(1), 9);

    expect(session.featureOwners.first.rejected).toHaveLength(0);
  });

  it('runs ready hooks once a G2 auth retry or R1 pair retry succeeds', async () => {
    const transport = new FakeTransport();
    transport.connectionMutator = (connection) => {
      if (connection.role === 'g2_r') connection.authResult = 1;
      if (connection.role === 'r1') connection.pairAckStatus = 7;
    };
    const session = createTwoOwnerSession(transport);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    await session.connectToDevice('r1', deviceFor('r1'));
    await flushMicrotasks();
    for (const connection of transport.connections) {
      connection.authResult = 0;
      connection.pairAckStatus = 3;
    }

    await session.retryG2Auth();
    await session.retryR1Pair();
    await flushMicrotasks();

    expect(session.getSnapshot().g2.auth.status).toBe('ok');
    expect(session.getSnapshot().r1.pair.status).toBe('ok');
    const { first, second } = session.featureOwners;
    expect([first.g2Ready, first.r1Ready, second.g2Ready, second.r1Ready]).toEqual([1, 1, 1, 1]);
  });

  it('runs no ready hooks after a retry that still fails', async () => {
    const transport = new FakeTransport();
    transport.connectionMutator = (connection) => {
      if (connection.role === 'r1') connection.pairAckStatus = 7;
    };
    const session = createTwoOwnerSession(transport);
    await session.connectToDevice('r1', deviceFor('r1'));

    await session.retryR1Pair();
    await flushMicrotasks();

    expect(session.featureOwners.first.r1Ready).toBe(0);
  });

  it('requires feature factories whenever the session hosts features', () => {
    const typeChecks = (): void => {
      // @ts-expect-error a session with features needs their factories
      void new CompanionSession<TwoOwners>({});
      // @ts-expect-error the runtime boundary needs them too
      void createCompanionSession<TwoOwners>({ kind: 'hardware' }, {
        createHardwareTransport: () => new FakeTransport(),
        createEmulatorTransport: () => {
          throw new Error('unused');
        },
      });
      void new CompanionSession({});
    };
    expect(typeChecks).toBeTypeOf('function');
  });

  it('cancels each owner per role on disconnect and disposes every owner exactly once', async () => {
    const transport = new FakeTransport();
    const session = createTwoOwnerSession(transport);
    await session.connectToDevice('r1', deviceFor('r1'));
    const { first, second } = session.featureOwners;
    first.cancelledRoles.length = 0;

    await session.disconnect('r1');
    expect(first.cancelledRoles).toEqual(['r1']);

    const disposal = session.dispose();
    expect(session.dispose()).toBe(disposal);
    await disposal;
    await session.dispose();
    expect([first.disposed, second.disposed]).toEqual([1, 1]);
    expect([first.cancelAll, second.cancelAll]).toEqual([1, 1]);
  });
});

describe('production app feature registration', () => {
  const missingFirmware: FirmwareCachePort = {
    readG2Bundle: async () => ({ status: 'miss' }),
    readR1Package: async () => ({ status: 'miss' }),
  };

  function appFeatures(): SessionFeatureFactories<AppFeatureOwners> {
    return createAppFeatureFactories({
      lc3: createEvenLc3(null, 'other'),
      audio: createEvenAudio(null, 'other'),
      firmwareCache: missingFirmware,
      storage: createDocumentStorage(new FakeDocumentFileSystem()),
    });
  }

  function createAppSession(transport: FakeTransport): CompanionSession<AppFeatureOwners> {
    return track(createCompanionSession({ kind: 'hardware' }, {
      createHardwareTransport: () => transport,
      createEmulatorTransport: () => {
        throw new Error('emulator is not expected');
      },
      clock: createFixedClock(FIXED_EPOCH_MS, 0),
      features: appFeatures(),
    }), transport);
  }

  it('constructs every feature owner on the shared links, even for a config-error session', () => {
    const transport = new FakeTransport();
    const session = createAppSession(transport);
    expect(session.featureOwners.ai).toBeInstanceOf(EvenAiOwner);
    expect(session.featureOwners.apps).toBeInstanceOf(G2AppsOwner);
    expect(session.featureOwners.tools).toBeInstanceOf(ToolsSettingsFeature);
    expect(session.featureOwners.health.health).toBeDefined();

    const broken = track(createCompanionSession({ kind: 'invalid', message: 'extra.evenEmulator must be an object.' }, {
      createHardwareTransport: () => transport,
      createEmulatorTransport: () => {
        throw new Error('emulator is not expected');
      },
      features: appFeatures(),
    }), new FakeTransport());
    expect(broken.getSnapshot().configError).not.toBeNull();
    expect(broken.featureOwners.ai).toBeInstanceOf(EvenAiOwner);
  });

  it('shows reconnect guidance after a timed out console write and sends again after reconnect', async () => {
    const transport = new FakeTransport();
    const session = createAppSession(transport);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const first = connectionFor(transport, 'g2_r');
    const timeout = { code: 'request_timeout', message: 'Write timed out', retryable: true };
    vi.spyOn(first, 'write').mockImplementationOnce(async () => {
      await first.dropLink(timeout);
      return { ok: false, error: timeout };
    });
    await session.featureOwners.tools.actions.g2SendRaw('0102');
    expect(session.featureOwners.tools.presentConsole().errors.join(' ')).toContain('Reconnect the device before trying again.');
    expect(session.featureOwners.tools.presentConsole().g2Ready).toBe(false);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const reconnected = connectionFor(transport, 'g2_r');
    const writesBefore = reconnected.writes.length;
    await session.featureOwners.tools.actions.g2SendRaw('0304');
    expect(reconnected.writes.slice(writesBefore).map((write) => Array.from(write.data))).toContainEqual([3, 4]);
    expect(session.featureOwners.tools.presentConsole().errors.join(' ')).not.toContain('Reconnect the device before trying again.');
  });

  it('keeps all mic packets without publishing a screen update for every packet', async () => {
    const transport = new FakeTransport();
    const session = createAppSession(transport);
    await session.connectToDevice('g2_l', deviceFor('g2_l'));
    const left = connectionFor(transport, 'g2_l');
    let updates = 0;
    const unsubscribe = session.subscribe(() => { updates += 1; });
    for (let i = 0; i < 50; i++) left.emit(GATT_UUIDS.G2_RENDER_NOTIFY, new Uint8Array(205));
    unsubscribe();
    await session.featureOwners.ai.whenMicIdle();
    expect(session.featureOwners.ai.getMicStreamSnapshot().stats.packets).toBe(50);
    expect(labels(session).filter((label) => label === 'G2L_RENDER_RX')).toHaveLength(50);
    expect(updates).toBeLessThan(5);
  });

  it('feeds left-lens mic packets into the Even AI microphone stream', async () => {
    const transport = new FakeTransport();
    const session = createAppSession(transport);
    await session.connectToDevice('g2_l', deviceFor('g2_l'));

    connectionFor(transport, 'g2_l').emit(GATT_UUIDS.G2_RENDER_NOTIFY, new Uint8Array(205));
    await session.featureOwners.ai.whenMicIdle();

    expect(session.featureOwners.ai.getMicStreamSnapshot().stats.packets).toBe(1);
    expect(labels(session)).not.toContain('G2_FRAME_UNPARSEABLE');
  });

  it('releases the session R1 link through the session before an R1 DFU', async () => {
    const transport = new FakeTransport();
    const session = createAppSession(transport);
    await session.connectToDevice('r1', deviceFor('r1'));
    const connects = transport.connections.length;

    await session.featureOwners.health.actions.startR1Dfu();

    expect(session.getSnapshot().r1.link.connected).toBe(false);
    expect(session.getSnapshot().logs.map((entry) => entry.summary)).toContain('Released for firmware update (r1)');
    expect(healthFirmwareStateOf(session.getSnapshot())?.firmware.r1Dfu.error?.code).toBe('cache_miss');
    expect(transport.connections).toHaveLength(connects);
  });

  it('allocates unique request magics across core, AI, Apps, and Tools writes', async () => {
    const transport = new FakeTransport();
    const session = createSession(transport, appFeatures());
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const right = connectionFor(transport, 'g2_r');
    const { ai, apps, tools } = session.featureOwners;
    await waitFor(() => labels(session).includes('EVENAI_CONFIG'));

    void apps.g2RequestSyncInfo();
    void tools.actions.sendTextToGlasses('Title', 'Body');
    void ai.sendEvent(1);
    const reassembler = new G2Reassembler();
    const requests: { serviceId: number; magic: number }[] = [];
    await waitFor(() => {
      for (const write of right.writes.splice(0)) {
        const message = reassembler.feed(write.data);
        if (message === null) continue;
        requests.push({ serviceId: message.serviceId, magic: new ProtoReader(message.payload).int(2) ?? 0 });
      }
      const services = new Set(requests.map((request) => request.serviceId));
      return [G2Sid.UX_DEVICE_SETTINGS, G2Sid.UI_EVEN_AI, G2Sid.UI_EVENHUB].every((sid) => services.has(sid))
        && services.size >= 4;
    });

    const magics = requests.map((request) => request.magic);
    expect(new Set(magics).size).toBe(magics.length);
  });
  describe('a reply with a nonzero outer result code', () => {
    const LONG_TIMEOUT_MS = 60_000;

    async function readyAppSession() {
      const transport = new FakeTransport();
      const session = createSession(transport, appFeatures(), LONG_TIMEOUT_MS);
      await session.connectToDevice('g2_r', deviceFor('g2_r'));
      await waitFor(() => labels(session).includes('EVENAI_CONFIG'));
      const right = connectionFor(transport, 'g2_r');
      const reassembler = new G2Reassembler();
      const sent: G2Message[] = [];
      right.writes.splice(0);
      const request = async (matches: (message: G2Message) => boolean): Promise<G2Message> => {
        let found: G2Message | undefined;
        await waitFor(() => {
          for (const write of right.writes.splice(0)) {
            const message = reassembler.feed(write.data);
            if (message !== null) sent.push(message);
          }
          found = sent.find(matches);
          return found !== undefined;
        });
        return found!;
      };
      return { session, right, request };
    }

    function failureLog(session: CompanionSession<object>, label: string) {
      return session.getSnapshot().logs.find((entry) => entry.label === label)?.summary;
    }

    it('fails the in-flight AI agent switch at once with g2_result_code', async () => {
      const { session, right, request } = await readyAppSession();
      const started = Date.now();
      const pending = session.featureOwners.ai.selectAgent(2, 'Muse');
      const sent = EvenAiProto.parse((await request((message) =>
        message.serviceId === G2Sid.UI_EVEN_AI
        && EvenAiProto.parse(message.payload).commandId === EvenAiCmd.AGENT_SWITCH_REQUEST)).payload);

      emitG2(right, G2Sid.UI_EVEN_AI, EvenAiProto.agentSwitchResponse(1, sent.sessionId, {
        requestId: sent.agentSwitchReq?.requestId ?? 0,
        result: 0,
        revision: 1,
        currentAgentId: 2,
      }), 9);
      await pending;

      expect(Date.now() - started).toBeLessThan(1_000);
      expect(failureLog(session, 'EVENAI_AGENT_SWITCH_FAILED')).toContain('g2_result_code');
    });

    it('fails the in-flight Apps request at once with g2_result_code', async () => {
      const { session, right, request } = await readyAppSession();
      const started = Date.now();
      const pending = session.featureOwners.apps.g2TranslateControl(TranslateProto.Ctrl.OPEN);
      const sent = await request((message) => message.serviceId === G2Sid.UI_TRANSLATE);

      emitG2(right, G2Sid.UI_TRANSLATE, TranslateProto.response(TranslateProto.parse(sent.payload).magic, 0), 9);
      await pending;

      expect(Date.now() - started).toBeLessThan(1_000);
      expect(session.featureOwners.apps.getState().translate.op.status).toBe('failed');
      expect(failureLog(session, 'G2_APPS_FAILED')).toContain('g2_result_code');
    });

    it('fails the in-flight Tools notification command at once with g2_result_code', async () => {
      const { session, right, request } = await readyAppSession();
      const started = Date.now();
      const pending = session.featureOwners.tools.actions.g2SetWhitelistDisabled(true);
      const sent = await request((message) => message.serviceId === G2Sid.UI_NOTIFICATION);

      emitG2(right, G2Sid.UI_NOTIFICATION, sent.payload, 9);
      await pending;

      expect(Date.now() - started).toBeLessThan(1_000);
      expect(failureLog(session, 'WHITELIST_CTRL_FAILED')).toContain('g2_result_code');
    });
  });
});
