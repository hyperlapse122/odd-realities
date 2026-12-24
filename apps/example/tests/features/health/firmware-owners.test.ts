import { afterEach, describe, expect, it } from 'vitest';
import {
  EvenOta,
  R1DfuProto,
  RingProtocol,
  decodeUtf8,
} from '@hyperlapse122/odd-realities-protocol';

import {
  createHealthFirmwareFeature,
  type HealthFirmwareFeature,
} from '../../../src/features/health';
import {
  DEFAULT_G2_OTA_TIMING,
  type G2OtaTiming,
} from '../../../src/features/health/firmware/g2-ota';
import {
  DEFAULT_R1_DFU_TIMING,
  type R1DfuTiming,
} from '../../../src/features/health/firmware/r1-dfu';
import {
  createVerifiedFirmwareCache,
  type FirmwareCachePort,
} from '../../../src/features/health/firmware/cache';
import { createHealthFirmwarePresenter } from '../../../src/features/health/presenters';
import { MemoryTextFileStorage } from '../../../src/features/health/raw-storage';
import { healthFirmwareStateOf } from '../../../src/features/health/state';
import { FirmwareError } from '../../../src/firmware/errors';
import {
  CompanionSession,
  type ActiveRole,
} from '@hyperlapse122/odd-realities-react-native/session';
import { FakeTransport } from '../../session/fake-transport';
import type { ScannedDevice } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  FakeFeatureHost,
  FakeFirmwareConnection,
  FakeFirmwareTransport,
  FakeG2OtaDevice,
  FakeR1DfuDevice,
  R1TestConnection,
  TEST_CAPABILITIES,
  TEST_DEVICES,
  createR1LinkFor,
  createR1Responder,
  fail,
  flushMicrotasks,
  ok,
  type FakeG2OtaOptions,
  type FakeR1DfuOptions,
  type R1ResponderOptions,
} from './fakes';
import {
  FakeFirmwareCache,
  buildTestFirmwareFixture,
  type TestFirmwareFixture,
} from './fixtures';
import { waitFor } from '../../support/wait';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const FAST_G2: Partial<G2OtaTiming> = {
  ...DEFAULT_G2_OTA_TIMING,
  settleMs: 1,
  heartbeatIntervalMs: 100_000,
  beginTimeoutMs: 50,
  controlTimeoutMs: 50,
  blockTimeoutMs: 30,
  rebootWaitMs: 5,
  nakRetryDelayMs: 1,
  ackTimeoutMs: 50,
};

const FAST_R1: Partial<R1DfuTiming> = {
  ...DEFAULT_R1_DFU_TIMING,
  firstDataObjectSettleMs: 1,
  objectRetrySettleMs: 1,
  objectAttempts: 3,
  responseTimeoutMs: 60,
  prnTimeoutMs: 60,
  buttonlessDisconnectTimeoutMs: 30,
  buttonlessDelayMs: 1,
  bootloaderProbeDelayMs: 1,
  pollIntervalMs: 2,
  packetProgressEvery: 64,
};

const R1_DEVICE = TEST_DEVICES[2]!;

function createFleetTransport(
  g2Right: FakeG2OtaDevice,
  g2Left: FakeG2OtaDevice,
  r1Dfu: FakeR1DfuDevice,
): FakeFirmwareTransport {
  const transport = new FakeFirmwareTransport();
  transport.connectHandler = (device: ScannedDevice, generation: number) => {
    if (device.role === 'r1') {
      const connection = new FakeFirmwareConnection({
        role: 'r1',
        generation,
        capabilities: TEST_CAPABILITIES,
        mtu: 23,
      });
      r1Dfu.attach(connection);
      return ok(connection);
    }
    if (device.role === 'g2_r' || device.role === 'g2_l') {
      const connection = new FakeFirmwareConnection({
        role: device.role,
        generation,
        capabilities: TEST_CAPABILITIES,
        mtu: 247,
      });
      (device.role === 'g2_r' ? g2Right : g2Left).attach(connection);
      return ok(connection);
    }
    return fail('unknown_role', `No fake connection for role ${device.role}`);
  };
  return transport;
}

async function setup(options: {
  readonly fixture?: TestFirmwareFixture;
  readonly fixtureOptions?: { readonly r1Bin?: Uint8Array };
  readonly devices?: readonly ScannedDevice[];
  readonly responder?: R1ResponderOptions;
  readonly g2Right?: FakeG2OtaOptions;
  readonly g2Left?: FakeG2OtaOptions;
  readonly r1Dfu?: FakeR1DfuOptions;
  readonly g2Timing?: Partial<G2OtaTiming>;
  readonly r1Timing?: Partial<R1DfuTiming>;
  readonly attach?: boolean;
  readonly corruptG2Cache?: boolean;
  readonly corruptR1Cache?: boolean;
  readonly releaseFailure?: Error;
  readonly releaseGate?: Promise<void>;
  readonly cache?: FirmwareCachePort;
} = {}) {
  const fixture = options.fixture
    ?? buildTestFirmwareFixture(options.fixtureOptions ?? {});
  const cache = new FakeFirmwareCache(fixture);
  if (options.corruptG2Cache === true) {
    const corrupt = fixture.g2.bytes.slice();
    corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 0xff;
    cache.g2Bytes = corrupt;
  }
  if (options.corruptR1Cache === true) {
    const corrupt = fixture.r1.bin.slice();
    corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 0xff;
    cache.r1Bin = corrupt;
  }
  const host = new FakeFeatureHost({
    ...(options.devices !== undefined ? { devices: options.devices } : {}),
  });
  const connection = new R1TestConnection({ generation: 1 });
  createR1Responder(connection, options.responder ?? { algoStatus: 1, algoUuid: 'ring-uuid-001' });
  const link = createR1LinkFor(host);
  const storage = new MemoryTextFileStorage();
  const g2Right = new FakeG2OtaDevice(options.g2Right ?? {});
  const g2Left = new FakeG2OtaDevice(options.g2Left ?? {});
  const r1Dfu = new FakeR1DfuDevice(options.r1Dfu ?? {});
  const transport = createFleetTransport(g2Right, g2Left, r1Dfu);
  const delegate = { retry: 0, sync: 0 };
  const released: Array<{ readonly role: ActiveRole; readonly connectsBefore: number }> = [];
  const feature: HealthFirmwareFeature = createHealthFirmwareFeature(host, link, {
    storage,
    r1Delegate: {
      retryPair: async () => {
        delegate.retry += 1;
      },
      syncTime: async () => {
        delegate.sync += 1;
      },
    },
    firmware: {
      releaseSessionRole: async (role) => {
        released.push({ role, connectsBefore: transport.connectCalls.length });
        await options.releaseGate;
        if (options.releaseFailure !== undefined) throw options.releaseFailure;
      },
      transport,
      cache: options.cache ?? cache,
      pins: fixture.pins,
      g2Timing: { ...FAST_G2, ...options.g2Timing },
      r1Timing: { ...FAST_R1, ...options.r1Timing },
    },
  });
  cleanups.push(() => feature.dispose());
  if (options.attach !== false) {
    const record = host.attachLink('r1', connection, R1_DEVICE);
    connection.onNotification((notification) => {
      const packet = link.decodeNotification(notification);
      if (packet === null) return;
      feature.health.handleR1Message({
        epoch: record.epoch,
        generation: record.generation,
        link: record,
        packet,
      });
    });
  }
  await feature.health.whenInitialized();
  return {
    fixture,
    cache,
    host,
    connection,
    link,
    storage,
    g2Right,
    g2Left,
    r1Dfu,
    transport,
    feature,
    delegate,
    released,
  };
}

function slot(host: FakeFeatureHost) {
  const state = healthFirmwareStateOf(host.getSnapshot());
  if (state === null) throw new Error('health-firmware slot missing');
  return state;
}

function hrPointPayload(bpm: number): Uint8Array {
  const payload = new Uint8Array(8);
  const view = new DataView(payload.buffer);
  view.setInt16(0, 540, true);
  view.setInt32(2, 1_700_000_000, true);
  payload[6] = 1;
  payload[7] = bpm & 0xff;
  return payload;
}

describe('createHealthFirmwareFeature integration', () => {
  it('wires health and firmware owners into the shared feature slot and exposes actions', async () => {
    const { feature, host, connection, g2Right, g2Left, r1Dfu, fixture } = await setup({
      r1Dfu: { expectedFirmwareSize: 100 },
    });
    await feature.actions.readR1Config();
    await feature.actions.requestGoMoreStatus();
    let state = slot(host);
    expect(state.health.operations['config1']?.status).toBe('ok');
    expect(state.health.key.applied).toBe(true);
    expect(state.health.key.localActive).toBe(true);
    const rawBefore = state.health.rawCount;

    connection.emitPacket({
      moduleWire: 2,
      cmdWire: 1,
      subWire: 2,
      seq: 0,
      status: 0,
      payload: hrPointPayload(70),
    });
    await waitFor(() => slot(host).health.rawCount === rawBefore + 1);

    await feature.actions.startG2Ota('RIGHT');
    await feature.actions.startR1Dfu();
    state = slot(host);
    expect(state.firmware.g2Ota.status).toBe('completed');
    expect(state.firmware.g2Ota.progress).toBe(100);
    expect(state.firmware.g2Ota.version).toBe(fixture.g2.bundle.version);
    expect(state.firmware.r1Dfu.status).toBe('completed');
    expect(state.firmware.r1Dfu.progress).toBe(100);
    expect(state.firmware.r1Dfu.bytesSent).toBe(100);
    expect(state.health.rawCount).toBe(rawBefore + 1);
    expect(state.health.localHealth?.latestHr).toBe(70);
    expect(g2Right.events.some((event) => event.type === 'begin')).toBe(true);
    expect(g2Left.events).toHaveLength(0);
    expect(r1Dfu.completed).toBe(true);
    const logs = host.getSnapshot().logs;
    expect(logs.some((entry) => entry.tag === 'OTA' && entry.label === 'G2_OTA_COMPLETE')).toBe(true);
    expect(logs.some((entry) => entry.tag === 'DFU' && entry.label === 'R1_DFU_COMPLETE')).toBe(true);
    expect(logs.some((entry) => entry.tag === 'GOMORE' && entry.label === 'R1_GOMORE_SET')).toBe(false);

    const presenter = createHealthFirmwarePresenter(state, host.getSnapshot());
    expect(presenter.firmware.g2Ota.statusText).toContain('accepted');
    expect(presenter.firmware.g2Ota.completed).toBe(false);
    expect(presenter.firmware.g2Ota.progress).toBe(100);
    expect(presenter.firmware.g2Ota.versionText).toContain(EvenOta.VERSION);
    expect(presenter.firmware.g2Ota.versionText).toContain(fixture.g2.bundle.version);
    expect(presenter.firmware.r1Dfu.statusText).toContain('completed');
    expect(presenter.firmware.r1Dfu.progressText).toBe('100%');
    expect(presenter.firmware.r1Dfu.versionText).toContain(R1DfuProto.VERSION);
    expect(presenter.firmware.r1Dfu.bytesText).toBe('100/100 bytes');
    expect(presenter.firmware.g2PinText).toContain(EvenOta.BUNDLE_SHA256);
    expect(presenter.firmware.r1PinText).toContain(R1DfuProto.ARCHIVE_SHA256);
    expect(presenter.firmware.unsupportedNote).toContain('Background completion and suspended JavaScript are unsupported');
    expect(presenter.firmware.canStartG2Right).toBe(true);
    expect(presenter.firmware.canStartG2Left).toBe(true);
    expect(presenter.firmware.canStartR1Dfu).toBe(true);
    expect(presenter.firmware.g2TargetRightText).toContain(TEST_DEVICES[0]!.name);
    expect(presenter.firmware.r1TargetText).toContain(R1_DEVICE.name);
    expect(presenter.goMore.vitalsText).toContain('HR 70 bpm');
    expect(presenter.r1.linkText).toContain('ready');

    const idlePresenter = createHealthFirmwarePresenter(null, host.getSnapshot());
    expect(idlePresenter.firmware.g2Ota.statusText).toContain('idle');
    expect(idlePresenter.firmware.r1Dfu.progress).toBe(0);

    await feature.actions.cancelG2Ota();
    await feature.actions.cancelR1Dfu();
    await feature.actions.disposeHealthFirmware();
    // dispose is idempotent for the owner wrappers.
    await feature.dispose();
  });

  it('keeps R1 health, G2 OTA and R1 DFU independent while running concurrently', async () => {
    const bin = Uint8Array.from({ length: 310 }, (_, index) => (index * 13 + 7) & 0xff);
    const { feature, host, connection, g2Right, g2Left, r1Dfu, fixture } = await setup({
      fixtureOptions: { r1Bin: bin },
      g2Right: { blockReplies: ['drop', 0] },
      g2Timing: { blockTimeoutMs: 35 },
      r1Dfu: { expectedFirmwareSize: bin.length },
    });
    const g2Run = feature.actions.startG2Ota('RIGHT');
    await waitFor(() => g2Right.events.some((event) => event.type === 'block'));
    const dfuRun = feature.actions.startR1Dfu();
    connection.emitPacket({
      moduleWire: 2,
      cmdWire: 1,
      subWire: 2,
      seq: 0,
      status: 0,
      payload: hrPointPayload(88),
    });
    await waitFor(() => slot(host).health.rawCount === 1);
    await dfuRun;
    expect(slot(host).firmware.r1Dfu.status).toBe('completed');
    await g2Run;
    const state = slot(host);
    expect(state.firmware.g2Ota.status).toBe('completed');
    expect(state.firmware.g2Ota.progress).toBe(100);
    expect(state.firmware.r1Dfu.status).toBe('completed');
    expect(state.firmware.r1Dfu.bytesSent).toBe(310);
    expect(state.health.rawCount).toBe(1);
    expect(state.health.localHealth?.latestHr).toBe(88);
    expect(g2Right.events.filter((event) => event.type === 'begin')).toHaveLength(1);
    expect(g2Left.events).toHaveLength(0);
    expect(r1Dfu.committedFirmware).toEqual(bin);
    expect(r1Dfu.completed).toBe(true);
    expect(host.getSnapshot().errorState).toBeNull();
    expect(fixture.r1.bin.length).toBe(310);

    await feature.actions.startG2Ota('LEFT');
    expect(slot(host).firmware.g2Ota.side).toBe('LEFT');
    expect(slot(host).firmware.g2Ota.status).toBe('completed');
    expect(g2Left.events.some((event) => event.type === 'begin')).toBe(true);
    const rightBegins = g2Right.events.filter((event) => event.type === 'begin').length;
    expect(rightBegins).toBe(1);
  });
});

describe('firmware owners guards, cancellation, and failure surfaces', () => {
  it('keeps the hardware link when only the previous R1 package is available', async () => {
    const { host, feature, released, transport } = await setup();
    host.mutate((snapshot) => ({ ...snapshot, backend: 'hardware' }));
    await feature.actions.startR1Dfu();
    expect(host.getSnapshot().errorState?.code).toBe('r1_image_unavailable');
    expect(released).toHaveLength(0);
    expect(transport.connectCalls).toHaveLength(0);
  });

  it('reports missing targets, disposed sessions, bond failures, and busy transfers without connecting', async () => {
    const g2Missing = await setup({ devices: [R1_DEVICE] });
    await g2Missing.feature.firmware.g2Owner.start('RIGHT');
    let state = slot(g2Missing.host);
    expect(state.firmware.g2Ota.status).toBe('failed');
    expect(state.firmware.g2Ota.error?.code).toBe('device_not_found');
    expect(g2Missing.host.getSnapshot().errorState?.code).toBe('device_not_found');
    expect(g2Missing.transport.connectCalls).toHaveLength(0);
    expect(g2Missing.host.getSnapshot().logs.some((entry) => entry.label === 'G2_OTA_REJECTED')).toBe(true);

    const r1Missing = await setup({ devices: [], attach: false });
    await r1Missing.feature.firmware.r1Owner.start();
    state = slot(r1Missing.host);
    expect(state.firmware.r1Dfu.status).toBe('failed');
    expect(state.firmware.r1Dfu.error?.code).toBe('device_not_found');
    expect(r1Missing.transport.connectCalls).toHaveLength(0);
    expect(r1Missing.host.getSnapshot().logs.some((entry) => entry.label === 'R1_DFU_REJECTED')).toBe(true);

    const bondFailed = await setup();
    bondFailed.host.mutate((current) => ({
      ...current,
      r1: {
        ...current.r1,
        osBond: { status: 'failed', supported: true, detail: 'OS bond rejected' },
      },
    }));
    await bondFailed.feature.firmware.r1Owner.start();
    state = slot(bondFailed.host);
    expect(state.firmware.r1Dfu.status).toBe('failed');
    expect(state.firmware.r1Dfu.error?.code).toBe('r1_dfu_bond_failed');
    expect(state.firmware.r1Dfu.error?.message).toContain('OS bond rejected');
    expect(bondFailed.transport.connectCalls).toHaveLength(0);
    expect(bondFailed.host.getSnapshot().errorState?.code).toBe('r1_dfu_bond_failed');

    const disposed = await setup();
    disposed.host.mutate((current) => ({ ...current, disposed: true }));
    await disposed.feature.firmware.g2Owner.start('RIGHT');
    expect(disposed.host.getSnapshot().errorState?.code).toBe('session_disposed');
    await disposed.feature.firmware.r1Owner.start();
    expect(disposed.host.getSnapshot().errorState?.code).toBe('session_disposed');
    expect(disposed.transport.connectCalls).toHaveLength(0);

    const busyG2 = await setup({
      g2Right: { blockReplies: ['drop', 'drop', 'drop'] },
      g2Timing: { blockTimeoutMs: 100 },
      r1Dfu: { hangOps: [R1DfuProto.Op.SELECT] },
      r1Timing: { responseTimeoutMs: 1_000 },
    });
    const g2Run = busyG2.feature.firmware.g2Owner.start('RIGHT');
    await waitFor(() => busyG2.g2Right.events.some((event) => event.type === 'block'));
    await busyG2.feature.firmware.g2Owner.start('RIGHT');
    expect(busyG2.host.getSnapshot().errorState?.code).toBe('g2_ota_busy');
    expect(busyG2.transport.connectCalls).toHaveLength(1);
    await busyG2.feature.firmware.g2Owner.cancel();
    await g2Run;

    const r1Run = busyG2.feature.firmware.r1Owner.start();
    await waitFor(() => busyG2.r1Dfu.controlWrites.length > 0);
    await busyG2.feature.firmware.r1Owner.start();
    expect(busyG2.host.getSnapshot().errorState?.code).toBe('r1_dfu_busy');
    await busyG2.feature.firmware.r1Owner.cancel();
    await r1Run;
    expect(slot(busyG2.host).firmware.g2Ota.status).toBe('cancelled');
    expect(slot(busyG2.host).firmware.r1Dfu.status).toBe('cancelled');
  });

  it('keeps transfers running through session role cancellation; only explicit cancel stops them', async () => {
    const g2 = await setup({
      g2Right: { blockReplies: ['drop', 'drop', 'drop'] },
      g2Timing: { blockTimeoutMs: 1_000 },
    });
    const g2Promise = g2.feature.firmware.g2Owner.start('RIGHT');
    await waitFor(() => g2.g2Right.events.some((event) => event.type === 'block'));
    g2.feature.firmware.g2Owner.cancelWaitersForRole('g2_l', 'disconnected', 'G2 left disconnected');
    g2.feature.firmware.g2Owner.cancelWaitersForRole('g2_r', 'disconnected', 'G2 right disconnected');
    await flushMicrotasks();
    expect(slot(g2.host).firmware.g2Ota.status).toBe('transferring');
    await g2.feature.firmware.g2Owner.cancel();
    await g2Promise;
    expect(slot(g2.host).firmware.g2Ota.status).toBe('cancelled');

    const r1 = await setup({
      r1Dfu: { hangOps: [R1DfuProto.Op.SELECT] },
      r1Timing: { responseTimeoutMs: 1_000 },
    });
    const r1Promise = r1.feature.firmware.r1Owner.start();
    await waitFor(() => r1.r1Dfu.controlWrites.length > 0);
    r1.feature.firmware.r1Owner.cancelWaitersForRole('r1', 'disconnected', 'R1 disconnected');
    await flushMicrotasks();
    expect(slot(r1.host).firmware.r1Dfu.status).toBe('transferring');
    r1.feature.firmware.r1Owner.cancelAllWaiters('disposed', 'Session was disposed');
    await r1Promise;
    expect(slot(r1.host).firmware.r1Dfu.status).toBe('cancelled');
  });

  it('releases the session link before connecting, like Kotlin disconnectG2/disconnectRing', async () => {
    const g2 = await setup();
    await g2.feature.firmware.g2Owner.start('RIGHT');
    expect(g2.released).toEqual([
      { role: 'g2_r', connectsBefore: 0 },
      { role: 'g2_l', connectsBefore: 0 },
    ]);
    expect(slot(g2.host).firmware.g2Ota.status).toBe('completed');

    const r1 = await setup({ r1Dfu: { expectedFirmwareSize: 100 } });
    await r1.feature.firmware.r1Owner.start();
    expect(r1.released).toEqual([{ role: 'r1', connectsBefore: 0 }]);
    expect(slot(r1.host).firmware.r1Dfu.status).toBe('completed');
  });

  it('stops a start that is cancelled or disposed while the session link is being released', async () => {
    for (const stop of ['cancel', 'dispose'] as const) {
      let openGate!: () => void;
      const g2 = await setup({ releaseGate: new Promise<void>((resolve) => { openGate = resolve; }) });
      const g2Run = g2.feature.firmware.g2Owner.start('RIGHT');
      await waitFor(() => g2.released.length > 0);
      await (stop === 'cancel' ? g2.feature.firmware.cancelG2Ota() : g2.feature.dispose());
      openGate();
      await g2Run;
      expect(g2.transport.connectCalls).toHaveLength(0);
      expect(slot(g2.host).firmware.g2Ota.status).toBe('cancelled');

      const r1 = await setup({ releaseGate: new Promise<void>((resolve) => { openGate = resolve; }) });
      const r1Run = r1.feature.firmware.r1Owner.start();
      await waitFor(() => r1.released.length > 0);
      await (stop === 'cancel' ? r1.feature.firmware.cancelR1Dfu() : r1.feature.dispose());
      openGate();
      await r1Run;
      expect(r1.transport.connectCalls).toHaveLength(0);
      expect(slot(r1.host).firmware.r1Dfu.status).toBe('cancelled');
    }
  });

  it('rejects a second start while the first is still releasing the session link', async () => {
    let openGate!: () => void;
    const g2 = await setup({ releaseGate: new Promise<void>((resolve) => { openGate = resolve; }) });
    const g2Run = g2.feature.firmware.g2Owner.start('RIGHT');
    await g2.feature.firmware.g2Owner.start('RIGHT');
    expect(g2.host.getSnapshot().errorState?.code).toBe('g2_ota_busy');
    openGate();
    await g2Run;
    expect(g2.released.map((entry) => entry.role)).toEqual(['g2_r', 'g2_l']);
    expect(slot(g2.host).firmware.g2Ota.status).toBe('completed');

    const r1 = await setup({
      releaseGate: new Promise<void>((resolve) => { openGate = resolve; }),
      r1Dfu: { expectedFirmwareSize: 100 },
    });
    const r1Run = r1.feature.firmware.r1Owner.start();
    await r1.feature.firmware.r1Owner.start();
    expect(r1.host.getSnapshot().errorState?.code).toBe('r1_dfu_busy');
    openGate();
    await r1Run;
    expect(r1.released.map((entry) => entry.role)).toEqual(['r1']);
    expect(slot(r1.host).firmware.r1Dfu.status).toBe('completed');
  });

  it('aborts a stalled firmware download when the transfer is cancelled', async () => {
    const ensured: Array<{ readonly device: string; readonly signal: AbortSignal | undefined }> = [];
    const stalledCache = createVerifiedFirmwareCache(
      {
        ensure: (device, options) => new Promise((resolve) => {
          ensured.push({ device, signal: options?.signal });
          options?.signal?.addEventListener('abort', () => {
            resolve({ ok: false, error: new FirmwareError('aborted', 'firmware download aborted', { retryable: true }) });
          });
        }),
      },
      async () => new Uint8Array(),
    );
    const env = await setup({ cache: stalledCache });

    const g2Run = env.feature.firmware.g2Owner.start('RIGHT');
    await waitFor(() => ensured.length === 1);
    await env.feature.firmware.cancelG2Ota();
    await g2Run;
    expect(ensured[0]?.signal?.aborted).toBe(true);
    expect(slot(env.host).firmware.g2Ota.status).toBe('cancelled');

    const r1Run = env.feature.firmware.r1Owner.start();
    await waitFor(() => ensured.length === 2);
    await env.feature.firmware.cancelR1Dfu();
    await r1Run;
    expect(ensured.map((entry) => entry.device)).toEqual(['g2', 'r1']);
    expect(ensured[1]?.signal?.aborted).toBe(true);
    expect(slot(env.host).firmware.r1Dfu.status).toBe('cancelled');
    expect(env.transport.connectCalls).toHaveLength(0);
  });

  it('fails without connecting when the session link cannot be released', async () => {
    const g2 = await setup({ releaseFailure: new Error('link busy') });
    await g2.feature.firmware.g2Owner.start('RIGHT');
    expect(slot(g2.host).firmware.g2Ota.error?.code).toBe('session_release_failed');
    expect(g2.host.getSnapshot().errorState?.code).toBe('session_release_failed');
    expect(g2.transport.connectCalls).toHaveLength(0);

    const r1 = await setup({ releaseFailure: new Error('link busy') });
    await r1.feature.firmware.r1Owner.start();
    expect(slot(r1.host).firmware.r1Dfu.error?.code).toBe('session_release_failed');
    expect(r1.transport.connectCalls).toHaveLength(0);
  });

  it('surfaces transfer failures in both the feature slot and host error state', async () => {
    const g2 = await setup({ corruptG2Cache: true });
    await g2.feature.firmware.g2Owner.start('RIGHT');
    let state = slot(g2.host);
    expect(state.firmware.g2Ota.status).toBe('failed');
    expect(state.firmware.g2Ota.error?.code).toBe('invalid_g2_bundle');
    expect(g2.host.getSnapshot().errorState?.code).toBe('invalid_g2_bundle');
    expect(g2.host.getSnapshot().errorState?.source).toBe('g2_r');
    expect(g2.transport.connectCalls).toHaveLength(0);
    expect(g2.host.getSnapshot().logs.some((entry) => entry.tag === 'OTA' && entry.label === 'G2_OTA_FAILED')).toBe(true);

    const r1 = await setup({ corruptR1Cache: true });
    await r1.feature.firmware.r1Owner.start();
    state = slot(r1.host);
    expect(state.firmware.r1Dfu.status).toBe('failed');
    expect(state.firmware.r1Dfu.error?.code).toBe('r1_pin_mismatch');
    expect(r1.host.getSnapshot().errorState?.code).toBe('r1_pin_mismatch');
    expect(r1.host.getSnapshot().errorState?.source).toBe('r1');
    expect(r1.transport.connectCalls).toHaveLength(0);
    expect(r1.host.getSnapshot().logs.some((entry) => entry.tag === 'DFU' && entry.label === 'R1_DFU_FAILED')).toBe(true);
  });
});

describe('firmware targets typed on the Apps Firmware section', () => {
  const [RIGHT_LENS, LEFT_LENS] = TEST_DEVICES;

  it('flashes the device a typed address names, matching case-insensitively', async () => {
    const { feature, host, transport } = await setup();
    await feature.actions.startG2Ota('LEFT', ` ${LEFT_LENS!.address!.toLowerCase()} `);
    expect(transport.connectCalls.map((device) => device.address)).toEqual([LEFT_LENS!.address]);
    expect(slot(host).firmware.g2Ota.status).toBe('completed');
  });

  it('refuses an address no scanned or connected device has, without connecting anywhere', async () => {
    const { feature, host, transport } = await setup();
    await feature.actions.startG2Ota('RIGHT', 'AA:BB:CC:DD:EE:FF');
    await feature.actions.startR1Dfu('AA:BB:CC:DD:EE:01');
    const { g2Ota, r1Dfu } = slot(host).firmware;
    expect([g2Ota.status, g2Ota.error?.code]).toEqual(['failed', 'device_not_found']);
    expect(g2Ota.error?.message).toContain('AA:BB:CC:DD:EE:FF');
    expect([r1Dfu.status, r1Dfu.error?.code]).toEqual(['failed', 'device_not_found']);
    expect(transport.connectCalls).toHaveLength(0);
  });

  it('refuses an address that names the other lens instead of flashing it', async () => {
    const { feature, host, transport } = await setup();
    await feature.actions.startG2Ota('LEFT', RIGHT_LENS!.address!);
    const { g2Ota } = slot(host).firmware;
    expect([g2Ota.status, g2Ota.error?.code]).toEqual(['failed', 'wrong_device_role']);
    expect(g2Ota.error?.message).toBe(`${RIGHT_LENS!.address} is the G2 right lens, not the G2 left lens`);
    expect(transport.connectCalls).toHaveLength(0);
  });

  it('uses the scanned lens for the chosen side when the address is blank', async () => {
    const { feature, transport } = await setup();
    await feature.actions.startG2Ota('LEFT', '');
    expect(transport.connectCalls.map((device) => device.role)).toEqual(['g2_l']);
  });
});

describe('Reset state', () => {
  it('cancels running transfers and returns both to idle', async () => {
    const { feature, host, g2Right, r1Dfu } = await setup({
      g2Right: { blockReplies: ['drop', 'drop', 'drop'] },
      g2Timing: { blockTimeoutMs: 1_000 },
      r1Dfu: { hangOps: [R1DfuProto.Op.SELECT] },
      r1Timing: { responseTimeoutMs: 1_000 },
    });
    const g2Run = feature.actions.startG2Ota('RIGHT');
    const r1Run = feature.actions.startR1Dfu();
    await waitFor(() => g2Right.events.some((event) => event.type === 'block') && r1Dfu.controlWrites.length > 0);
    await feature.actions.resetFirmwareState();
    await Promise.all([g2Run, r1Run]);
    const { g2Ota, r1Dfu: dfu } = slot(host).firmware;
    expect([g2Ota.status, g2Ota.error, g2Ota.target]).toEqual(['idle', null, null]);
    expect([dfu.status, dfu.error, dfu.target]).toEqual(['idle', null, null]);
  });

  it('keeps the state of a transfer started while reset was still settling', async () => {
    const { feature, host } = await setup({ r1Dfu: { expectedFirmwareSize: 100 } });
    const resetting = feature.firmware.g2Owner.reset();
    const r1Resetting = feature.firmware.r1Owner.reset();
    const g2Run = feature.firmware.g2Owner.start('RIGHT');
    const r1Run = feature.firmware.r1Owner.start();
    await Promise.all([resetting, r1Resetting, g2Run, r1Run]);
    const { g2Ota, r1Dfu } = slot(host).firmware;
    expect([g2Ota.status, r1Dfu.status]).toEqual(['completed', 'completed']);
  });

  it('returns from reset without waiting for a transfer started while it settled', async () => {
    let openGate!: () => void;
    const { feature, released } = await setup({
      releaseGate: new Promise<void>((resolve) => { openGate = resolve; }),
      r1Dfu: { expectedFirmwareSize: 100 },
    });
    const resetting = Promise.all([feature.firmware.g2Owner.reset(), feature.firmware.r1Owner.reset()]);
    const runs = Promise.all([feature.firmware.g2Owner.start('RIGHT'), feature.firmware.r1Owner.start()]);
    await waitFor(() => released.length >= 2);
    await resetting;
    openGate();
    await runs;
  });

  it('clears a failed transfer back to idle', async () => {
    const { feature, host } = await setup();
    await feature.actions.startR1Dfu('AA:BB:CC:DD:EE:01');
    expect(slot(host).firmware.r1Dfu.status).toBe('failed');
    await feature.actions.resetFirmwareState();
    expect(slot(host).firmware.r1Dfu.status).toBe('idle');
  });
});

describe('Resend G2 ring binding', () => {
  it('logs that R1 is not connected and sends nothing while R1 is not ready', async () => {
    const { feature, host, transport } = await setup({ attach: false });
    let ringInfoSent = 0;
    await feature.actions.retryG2RingBind(async () => {
      ringInfoSent += 1;
    });
    expect(ringInfoSent).toBe(0);
    expect(host.getSnapshot().logs.find((entry) => entry.tag === 'R1')?.summary).toBe('R1 is not connected');
    expect(slot(host).health.operations['bindG2ToR1']).toBeUndefined();
    expect(transport.connectCalls).toHaveLength(0);
  });
});

it.each(['LEFT', 'RIGHT'] as const)('verifies the %s OTA using fresh G2Setting readback after reconnect', async (side) => {
  const fixture = buildTestFirmwareFixture();
  const transport = new FakeTransport({ devices: TEST_DEVICES });
  const session = new CompanionSession<{ health: HealthFirmwareFeature }>({
    transport,
    features: {
      health: ({ host, r1Link, releaseRole }) => createHealthFirmwareFeature(host, r1Link, {
        storage: new MemoryTextFileStorage(),
        firmware: {
          transport: createFleetTransport(new FakeG2OtaDevice(), new FakeG2OtaDevice(), new FakeR1DfuDevice()),
          cache: new FakeFirmwareCache(fixture),
          pins: fixture.pins,
          g2Timing: FAST_G2,
          releaseSessionRole: releaseRole,
        },
      }),
    },
  });
  cleanups.push(() => session.dispose());
  const left = TEST_DEVICES.find((device) => device.role === 'g2_l')!;
  const rightDevice = TEST_DEVICES.find((device) => device.role === 'g2_r')!;
  const right = { ...rightDevice, name: rightDevice.name.toLowerCase() };
  const ota = () => healthFirmwareStateOf(session.getSnapshot())!.firmware.g2Ota;
  let reported: string | null = fixture.g2.bundle.version;
  transport.connectionMutator = (connection) => {
    connection.firmwareVersions = side === 'LEFT' ? [reported, 'other'] : ['other', reported];
  };

  await session.connectToDevice('g2_l', left);
  await session.connectToDevice('g2_r', right);
  await session.featureOwners.health.actions.startG2Ota(side);
  expect(ota().verification).toEqual({ status: 'accepted' });
  expect(session.getSnapshot().g2.right.connected).toBe(false);

  if (side === 'LEFT') await session.connectToDevice('g2_l', left);
  await session.connectToDevice('g2_r', { ...right, id: 'other-right', name: 'Even G2_S21_R_9999' });
  expect(ota().verification).toEqual({ status: 'accepted' });

  reported = null;
  await session.connectToDevice('g2_r', right);
  expect(ota().verification).toEqual({ status: 'unavailable' });

  reported = '2.4.1.4';
  await session.connectToDevice('g2_r', right);
  expect(ota().verification).toEqual({ status: 'mismatch', observedVersion: reported });

  reported = fixture.g2.bundle.version;
  await session.connectToDevice('g2_r', right);
  expect(ota().verification).toEqual({ status: 'confirmed', observedVersion: reported });
});


it('keeps a version readback received during the final reboot wait', async () => {
  const fixture = buildTestFirmwareFixture();
  const transport = new FakeTransport({ devices: TEST_DEVICES });
  const session = new CompanionSession<{ health: HealthFirmwareFeature }>({
    transport,
    features: { health: ({ host, r1Link, releaseRole }) => createHealthFirmwareFeature(host, r1Link, {
      storage: new MemoryTextFileStorage(),
      firmware: {
        transport: createFleetTransport(new FakeG2OtaDevice({ endStatuses: [0, 0, 0, 0, 0, 9] }), new FakeG2OtaDevice(), new FakeR1DfuDevice()),
        cache: new FakeFirmwareCache(fixture), pins: fixture.pins,
        g2Timing: { ...FAST_G2, rebootWaitMs: 300 }, releaseSessionRole: releaseRole,
      },
    }) },
  });
  cleanups.push(() => session.dispose());
  const right = TEST_DEVICES.find((device) => device.role === 'g2_r')!;
  transport.connectionMutator = (connection) => { connection.firmwareVersions = ['other', fixture.g2.bundle.version]; };
  await session.connectToDevice('g2_r', right);
  const transfer = session.featureOwners.health.actions.startG2Ota('RIGHT');
  await waitFor(() => healthFirmwareStateOf(session.getSnapshot())!.firmware.g2Ota.status === 'restarting');
  await session.connectToDevice('g2_r', right);
  await transfer;
  expect(healthFirmwareStateOf(session.getSnapshot())!.firmware.g2Ota.verification).toEqual({ status: 'confirmed', observedVersion: fixture.g2.bundle.version });
});
