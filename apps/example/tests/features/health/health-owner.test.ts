import { afterEach, describe, expect, it } from 'vitest';
import {
  GoMoreLocal,
  R1HealthProtocol,
  RingProtocol,
  decodeUtf8,
  encodeUtf8,
} from '@hyperlapse122/odd-realities-protocol';

import { R1HealthOwner } from '../../../src/features/health/health-owner';
import {
  GOMORE_PKEY_FILE,
  MemoryTextFileStorage,
  READY_JSON_FILE,
  type TextFileStorage,
} from '../../../src/features/health/raw-storage';
import { healthFirmwareStateOf } from '../../../src/features/health/state';
import { createHealthFirmwarePresenter } from '../../../src/features/health/presenters';
import {
  FakeFeatureHost,
  R1TestConnection,
  TEST_CAPABILITIES,
  TEST_DEVICES,
  createR1LinkFor,
  createR1Responder,
  fail,
  type R1ResponderOptions,
} from './fakes';
import type { TransportCapabilities } from '@hyperlapse122/odd-realities-react-native/transport';
import { createDocumentStorage } from '../../../src/storage/document-storage';
import { FakeDocumentFileSystem } from '../../storage/fake-document-file-system';
import { waitFor } from '../../support/wait';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(options: {
  readonly responder?: R1ResponderOptions;
  readonly attach?: boolean;
  readonly capabilities?: TransportCapabilities;
  readonly storage?: TextFileStorage;
} = {}) {
  const host = new FakeFeatureHost({
    notificationTimeoutMs: 60,
    ...(options.capabilities !== undefined ? { capabilities: options.capabilities } : {}),
  });
  const connection = new R1TestConnection({ generation: 1 });
  createR1Responder(connection, options.responder ?? {});
  const link = createR1LinkFor(host);
  const storage = options.storage ?? new MemoryTextFileStorage();
  const delegate = { retry: 0, sync: 0 };
  const owner = new R1HealthOwner(host, {
    r1Link: link,
    storage,
    r1Delegate: {
      retryPair: async () => {
        delegate.retry += 1;
      },
      syncTime: async () => {
        delegate.sync += 1;
      },
    },
  });
  cleanups.push(() => owner.dispose());
  const attach = (): void => {
    const record = host.attachLink('r1', connection, TEST_DEVICES[2]!);
    connection.onNotification((notification) => {
      const packet = link.decodeNotification(notification);
      if (packet === null) return;
      owner.handleR1Message({
        epoch: record.epoch,
        generation: record.generation,
        link: record,
        packet,
      });
    });
  };
  if (options.attach !== false) attach();
  await owner.whenInitialized();
  return { host, connection, owner, storage, delegate, attach };
}

function currentHealth(host: FakeFeatureHost) {
  const state = healthFirmwareStateOf(host.getSnapshot());
  if (state === null) throw new Error('health-firmware state slot missing');
  return state.health;
}

function pointPayload(cmd: 'hr' | 'spo2' | 'hrv' | 'temp', value: number): Uint8Array {
  const wide = cmd !== 'hr' && cmd !== 'spo2';
  const payload = new Uint8Array(wide ? 10 : 8);
  const view = new DataView(payload.buffer);
  view.setInt16(0, 540, true);
  view.setInt32(2, 1_700_000_000, true);
  payload[6] = 1;
  if (wide) view.setInt16(7, value, true);
  else payload[7] = value & 0xff;
  return payload;
}

function sentPackets(connection: R1TestConnection) {
  return connection.writes
    .map((write) => RingProtocol.decode(write.data))
    .filter((packet): packet is NonNullable<typeof packet> => packet !== null);
}

function wireOf(bytes: Uint8Array): string {
  const packet = RingProtocol.decode(bytes);
  if (packet === null) throw new Error('undecodable packet');
  return `${packet.module}/${packet.cmd}/${packet.sub}`;
}

const SELECTOR = R1HealthProtocol.daySelectorPayload(0);
const DAILY_WIRES = [
  wireOf(R1HealthProtocol.activityDaily(1, SELECTOR)),
  wireOf(R1HealthProtocol.sleepDaily(1, SELECTOR)),
  wireOf(R1HealthProtocol.temperatureDaily(1, SELECTOR)),
];
const SET_ALGO_KEY_WIRE = '1/0/12';

function sentWires(connection: R1TestConnection): string[] {
  return sentPackets(connection).filter((p) => !(p.module === 1 && p.cmd === 0 && p.sub === 2)).map((packet) => `${packet.module}/${packet.cmd}/${packet.sub}`);
}

function sentAlgoKey(connection: R1TestConnection): string | undefined {
  const packet = sentPackets(connection).findLast(
    (candidate) => `${candidate.module}/${candidate.cmd}/${candidate.sub}` === SET_ALGO_KEY_WIRE,
  );
  return packet === undefined ? undefined : decodeUtf8(packet.payload.slice(1));
}

describe('R1HealthOwner local GoMore and offline data', () => {
  it('exports unknown values without inventing health data before R1 reports', async () => {
    const { host, owner, storage } = await setup({ attach: false });
    let health = currentHealth(host);
    expect(health.localHealth?.sleepNights).toHaveLength(0);
    expect(health.localHealth?.summary).toContain('R1 frames from Renode emulator');
    expect(health.rawCount).toBe(0);

    await owner.exportReadyJson();
    const text = await storage.read(READY_JSON_FILE);
    expect(text).not.toBeNull();
    const parsed = JSON.parse(text!) as {
      source: string;
      generatedAtMs: number;
      latest: { heartRateBpm: number; skinTempC: number; steps: number };
      sleepNights: unknown[];
      sportSessions: unknown[];
    };
    expect(parsed.source).toBe('R1 frames from Renode emulator');
    expect(parsed.generatedAtMs).toBe(Date.UTC(2026, 11, 18, 3, 4, 5));
    expect(parsed.latest.skinTempC).toBeNull();
    expect(parsed.latest.heartRateBpm).toBeNull();
    expect(parsed.latest.steps).toBeNull();
    expect(parsed.sleepNights).toHaveLength(0);
    expect(parsed.sportSessions).toHaveLength(0);
    expect(text).not.toContain('hex');

    await owner.activateLocalGoMore();
    health = currentHealth(host);
    expect(health.key.source).toBe('local');
    expect(health.key.applied).toBeNull();
    expect(health.key.localActive).toBe(false);
    expect(health.key.stateText).toContain('connect');
    const generated = GoMoreLocal.localKeyForDevice(null, null);
    expect(JSON.stringify(host.getSnapshot())).not.toContain(generated);
    expect(JSON.stringify(host.getSnapshot().logs)).not.toContain(generated);
    expect(health.operations['activateLocalGoMore']?.status).toBe('idle');
  });

  it('formats deterministic Kotlin-style values in the presenter', async () => {
    const { host, owner, connection } = await setup();
    host.apply((current) => current);
    connection.emitPacket({
      moduleWire: 2,
      cmdWire: 3,
      subWire: 2,
      seq: 0,
      status: 0,
      payload: pointPayload('temp', 3696),
    });
    connection.emitPacket({
      moduleWire: 2,
      cmdWire: 1,
      subWire: 2,
      seq: 0,
      status: 0,
      payload: pointPayload('hr', 72),
    });
    await waitFor(() => currentHealth(host).rawCount === 2);
    await owner.analyzeRawHealth();
    const state = healthFirmwareStateOf(host.getSnapshot());
    const presenter = createHealthFirmwarePresenter(state, host.getSnapshot());
    expect(presenter.goMore.vitalsText).toContain('HR 72 bpm');
    expect(presenter.goMore.vitalsText).toContain('skin temp 36.96°C');
    expect(presenter.goMore.rawStatsText).toContain('applied 2 of 2');
    expect(presenter.goMore.hrSeriesText).toContain('72 bpm');
    expect(presenter.goMore.skinTempSeriesText).toContain('37.0 °C');
    expect(presenter.goMore.dataSourceText).toContain('R1 RAW 2 merged');
    expect(presenter.goMore.rawFrameLines.some((line) => line.includes('temperature'))).toBe(true);
    expect(presenter.r1.pairText).toContain('paired');
    expect(presenter.r1.timeText).toContain('synced');
  });
});

describe('R1HealthOwner notification parsing and RAW persistence', () => {
  it('parses point/daily/sleep frames, persists TSV, exports, and clears', async () => {
    const { host, owner, connection, storage } = await setup();
    connection.emitPacket({
      moduleWire: 2,
      cmdWire: 1,
      subWire: 2,
      seq: 0,
      status: 0,
      payload: pointPayload('hr', 72),
    });
    await waitFor(() => currentHealth(host).rawCount === 1);
    let health = currentHealth(host);
    expect(health.healthFrames).toHaveLength(1);
    expect(health.healthFrames[0]?.values['bpm']).toBe(72);
    expect(health.healthFrames[0]?.hex.toUpperCase()).toContain('1C02');
    expect(health.localHealth?.latestHr).toBe(72);
    expect(await storage.read('go_more_raw.renode.tsv')).toContain('bpm=72');

    // Activity daily: 1 item, slot 3, steps 123, active 45, total 80 kcal.
    const activity = new Uint8Array(7 + 7);
    activity[0] = 1;
    activity[1] = 0x1c;
    activity[2] = 0x02;
    activity[3] = 0x00;
    activity[4] = 0x00;
    activity[5] = 0x00;
    activity[6] = 0x10;
    activity[7] = 3;
    new DataView(activity.buffer).setInt16(8, 123, true);
    new DataView(activity.buffer).setInt16(10, 45, true);
    new DataView(activity.buffer).setInt16(12, 80, true);
    connection.emitPacket({
      moduleWire: 2,
      cmdWire: 5,
      subWire: 1,
      seq: 0,
      status: 0,
      payload: activity,
    });
    await waitFor(() => currentHealth(host).rawCount === 2);
    health = currentHealth(host);
    expect(health.healthFrames[1]?.values).toMatchObject({
      steps: 123,
      actKcal: 45,
      allKcal: 80,
      itemCount: 1,
    });

    // Sleep payload minimum structure with one stage and trailing periods.
    const sleep = new Uint8Array(32 + 3 + 4 + 2 + 2);
    sleep[0] = 1;
    sleep[1] = 90;
    sleep[2] = 77;
    sleep[8] = 0x70;
    sleep[9] = 0x0e;
    const sleepView = new DataView(sleep.buffer);
    sleepView.setUint32(12, 1_700_000_000, true);
    sleepView.setUint32(16, 1_700_025_000, true);
    sleepView.setUint16(20, 420, true);
    sleepView.setUint16(30, 1, true);
    sleep[32] = 3;
    sleepView.setUint16(33, 80, true);
    // field_97 = 0, hr period count 0, hrv count 0, spo2 count 0
    connection.emitPacket({
      moduleWire: 2,
      cmdWire: 6,
      subWire: 1,
      seq: 0,
      status: 0,
      payload: sleep,
    });
    await waitFor(() => currentHealth(host).rawCount === 3);
    health = currentHealth(host);
    expect(health.healthFrames[2]?.values).toMatchObject({
      score: 77,
      efficiency: 90,
      totalTime: 420,
      stageDeepHalfMin: 80,
    });

    // ACK frames are stored RAW with empty values.
    connection.emitPacket({
      moduleWire: 2,
      cmdWire: 1,
      subWire: 4,
      seq: 7,
      status: 0x03,
      payload: new Uint8Array(0),
    });
    await waitFor(() => currentHealth(host).rawCount === 4);
    health = currentHealth(host);
    expect(health.healthFrames[3]?.summary.startsWith('ACK ')).toBe(true);
    expect(health.healthFrames[3]?.values).toEqual({});

    await owner.exportRawTsv();
    health = currentHealth(host);
    expect(health.rawExportReady).toBe(true);
    expect(await storage.read('go_more_raw_export.renode.tsv')).toContain('steps=123');

    await owner.clearRawTsv();
    health = currentHealth(host);
    expect(health.rawCount).toBe(0);
    expect(health.healthFrames).toEqual([]);
    expect(health.rawExportReady).toBe(false);
    expect(health.healthSyncText).toContain('RAW cleared');
    expect(await storage.read('go_more_raw.renode.tsv')).toBeNull();
    expect(await storage.read('go_more_raw_export.renode.tsv')).toBeNull();
  });
});

describe('R1HealthOwner R1 commands, ACK correlation, and key redaction', () => {
  it('reads Config 1/2, queries key status, auto-applies local pkey, and redacts key bytes', async () => {
    const { host, connection, owner } = await setup({
      responder: { algoStatus: 1, algoUuid: 'ring-uuid-001' },
    });
    await owner.onR1Connected();
    const health = currentHealth(host);
    expect(health.operations['config1']?.status).toBe('ok');
    expect(health.operations['config2']?.status).toBe('ok');
    expect(health.operations['goMoreStatus']?.status).toBe('ok');
    expect(health.config.healthEnable).toBe(true);
    expect(health.config.swType).toBe(1);
    expect(health.config.config1Text).toContain('health_enable=1');
    expect(health.config.config2Text).toContain('sw_type=1');
    expect(health.key.uuid).toBe('ring-uuid-001');
    expect(health.key.applied).toBe(true);
    expect(health.key.localActive).toBe(true);
    expect(health.key.source).toBe('local');

    const key = GoMoreLocal.localKeyForDevice('ring-uuid-001', null);
    expect(RingProtocol.isValidGoMorePKey(key)).toBe(true);
    const packets = sentPackets(connection);
    const setPacket = packets.find((packet) => packet.v2 && packet.module === 1 && packet.cmd === 0 && packet.sub === 12);
    if (setPacket === undefined) throw new Error('missing setAlgoKey packet');
    expect(setPacket.payload[0]).toBe(64);
    const sentKey = decodeUtf8(setPacket.payload.slice(1));
    expect(sentKey).toBe(key);
    expect(setPacket.status & 0x02).toBe(0x02);

    const logs = host.getSnapshot().logs;
    const txLog = logs.find((entry) => entry.label === 'R1_GOMORE_SET');
    expect(txLog?.hex).toBe('[redacted]');
    expect(txLog?.redacted).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(key);
    expect(JSON.stringify(host.getSnapshot())).not.toContain(key);
    expect(health.key.preview).not.toBeNull();
    expect(health.key.preview?.length).toBeLessThan(20);
  });

  it('accepts only an ACK matching module, cmd, sub, and seq', async () => {
    const { host, connection, owner } = await setup();
    connection.handler = (packet, conn) => {
      if (!packet.v2) return;
      if (packet.module === 1 && packet.sub === 2) {
        conn.emitPacket({ moduleWire: 1, cmdWire: 0, subWire: 2, seq: packet.seq, status: 0x03 });
        return;
      }
      const rejected = 0x07;
      conn.emitPacket({
        moduleWire: 1,
        cmdWire: packet.cmd,
        subWire: packet.sub,
        seq: packet.seq,
        status: rejected,
      });
      conn.emitPacket({
        moduleWire: packet.module,
        cmdWire: 2,
        subWire: packet.sub,
        seq: packet.seq,
        status: rejected,
      });
      conn.emitPacket({
        moduleWire: packet.module,
        cmdWire: packet.cmd,
        subWire: 5,
        seq: packet.seq,
        status: rejected,
      });
      conn.emitPacket({
        moduleWire: packet.module,
        cmdWire: packet.cmd,
        subWire: packet.sub,
        seq: (packet.seq + 1) & 0xff,
        status: rejected,
      });
      conn.emitPacket({
        moduleWire: packet.module,
        cmdWire: packet.cmd,
        subWire: packet.sub,
        seq: packet.seq,
        status: 0x03,
      });
    };
    await owner.startHeartRateTest();
    expect(currentHealth(host).operations['startHeartRateTest']?.status).toBe('ok');
    expect(host.getSnapshot().errorState).toBeNull();
  });

  it('matches ACKs by exact wire fields/seq and ignores stale ACKs', async () => {
    const { host, owner, connection } = await setup({
      responder: { staleAckOnce: () => true },
    });
    const before = connection.writes.length;
    await owner.startHeartRateTest();
    expect(currentHealth(host).operations['startHeartRateTest']?.status).toBe('ok');
    expect(connection.writes.length).toBe(before + 2);
    const packet = sentPackets(connection).at(-1);
    expect(packet?.v2).toBe(true);
    expect(packet?.module).toBe(2);
    expect(packet?.cmd).toBe(1);
    expect(packet?.sub).toBe(4);
    expect(packet?.seq).toBe(2);

    // Drop the next ACK: exact matching must time out instead of accepting anything.
    connection.handler = () => {};
    await owner.stopHeartRateTest();
    const health = currentHealth(host);
    expect(health.operations['stopHeartRateTest']?.status).toBe('failed');
    expect(health.operations['stopHeartRateTest']?.error).toContain('Timed out');
    expect(host.getSnapshot().errorState?.code).toBe('r1_ack_timeout');
  });

  it('surfaces ACK rejection and enforces key validation without logging pkey bytes', async () => {
    const { host, owner, connection } = await setup({
      responder: {
        ackStatus: (packet) => (packet.sub === 12 ? 0x07 : 0x03),
      },
    });
    const manualKey = 'A'.repeat(64);
    await owner.setManualGoMorePkey(manualKey);
    let health = currentHealth(host);
    expect(health.operations['setManualGoMorePkey']?.status).toBe('failed');
    expect(health.key.applied).toBe(false);
    expect(health.key.localActive).toBe(false);
    expect(host.getSnapshot().errorState?.code).toBe('r1_ack_rejected');
    expect(JSON.stringify(host.getSnapshot().logs)).not.toContain(manualKey);
    expect(JSON.stringify(host.getSnapshot())).not.toContain(manualKey);

    await owner.setManualGoMorePkey('short');
    health = currentHealth(host);
    expect(health.operations['setManualGoMorePkey']?.status).toBe('failed');
    expect(host.getSnapshot().errorState?.code).toBe('gomore_pkey_invalid');
    expect(JSON.stringify(host.getSnapshot().logs)).not.toContain('short');

    // Valid manual key with accepting ACK confirms activation.
    connection.handler = (packet, conn) => {
      conn.emitPacket({
        moduleWire: packet.module,
        cmdWire: packet.cmd,
        subWire: packet.sub,
        seq: packet.seq,
        status: 0x03,
        payload: new Uint8Array(0),
      });
    };
    await owner.setManualGoMorePkey(manualKey);
    health = currentHealth(host);
    expect(health.operations['setManualGoMorePkey']?.status).toBe('ok');
    expect(health.key.applied).toBe(true);
    expect(health.key.localActive).toBe(true);
    expect(health.key.source).toBe('manual');
    expect(JSON.stringify(host.getSnapshot().logs)).not.toContain(manualKey);
    expect(JSON.stringify(host.getSnapshot())).not.toContain(manualKey);
  });

  it('sends documented health/sport commands and module history with shared sequence ids', async () => {
    const { host, owner, connection } = await setup();
    await owner.requestDailyHealth();
    expect(currentHealth(host).operations['requestDailyHealth']?.status).toBe('ok');
    const healthPackets = () => sentPackets(connection).filter((p) => p.module !== 1);
    let packets = healthPackets();
    expect(packets.map((packet) => [packet.module, packet.cmd, packet.sub])).toEqual([
      [2, 5, 1],
      [2, 6, 1],
      [2, 3, 1],
    ]);
    expect(packets.every((packet) => packet.payload.length === 4)).toBe(true);
    expect(new Set(packets.map((packet) => packet.seq)).size).toBe(3);

    await owner.requestModuleHistory();
    expect(currentHealth(host).operations['requestModuleHistory']?.status).toBe('ok');
    packets = healthPackets();
    expect(packets.slice(3).map((packet) => [packet.module, packet.cmd, packet.sub])).toEqual([
      [2, 1, 1],
      [2, 2, 1],
      [2, 4, 1],
      [2, 5, 1],
      [2, 6, 1],
      [2, 3, 1],
      [2, 5, 2],
    ]);

    await owner.startHrvTest();
    await owner.startSpo2Test();
    await owner.startVivoTest();
    await owner.forceAwakeSleep();
    await owner.startSport();
    await owner.stopSport();
    packets = sentPackets(connection);
    const tail = packets.slice(-6).map((packet) => [packet.module, packet.cmd, packet.sub]);
    expect(tail).toEqual([
      [2, 4, 4],
      [2, 2, 4],
      [2, 8, 2],
      [2, 6, 2],
      [3, 7, 0],
      [3, 7, 1],
    ]);
    expect(currentHealth(host).operations['startSport']?.status).toBe('ok');
    expect(currentHealth(host).operations['stopSport']?.status).toBe('ok');
  });

  it('delegates pair retry and time sync to the central R1Protocol', async () => {
    const { host, owner, connection, delegate } = await setup();
    const writesBefore = connection.writes.length;
    await owner.retryPair();
    await owner.syncTime();
    expect(delegate).toEqual({ retry: 1, sync: 1 });
    expect(connection.writes.length).toBe(writesBefore);
    host.mutate((current) => ({
      ...current,
      r1: {
        ...current.r1,
        pair: { status: 'failed', result: 7, error: 'status 0x07' },
      },
    }));
    const state = healthFirmwareStateOf(host.getSnapshot());
    const presenter = createHealthFirmwarePresenter(state, host.getSnapshot());
    expect(presenter.r1.pairText).toBe('R1 pair: failed (status 0x07)');
    expect(presenter.r1.canSyncTime).toBe(false);
  });
});

describe('R1HealthOwner binding guard', () => {
  it('refuses linkToGlasses when synthetic lens addresses are missing', async () => {
    const { host, owner, connection } = await setup();
    const before = connection.writes.length;
    await owner.bindG2ToR1();
    const health = currentHealth(host);
    expect(health.binding.status).toBe('unavailable');
    expect(health.operations['bindG2ToR1']?.status).toBe('failed');
    expect(connection.writes.length).toBe(before);
    expect(host.getSnapshot().errorState?.code).toBe('binding_unavailable');
    expect(host.getSnapshot().logs.some((entry) => entry.label === 'R1_G2_BIND_UNAVAILABLE')).toBe(true);
  });

  it('sends reversed right/left MAC binding only on bonded hardware and redacts the payload log', async () => {
    const hardware: TransportCapabilities = {
      ...TEST_CAPABILITIES,
      backend: 'hardware',
      modeledRingBinding: false,
      bondControl: true,
      macAddress: true,
    };
    const { host, owner, connection } = await setup({ capabilities: hardware });
    host.mutate((current) => ({
      ...current,
      r1: {
        ...current.r1,
        osBond: { status: 'bonded', supported: true, detail: 'EvenBond bonded' },
      },
      g2: {
        ...current.g2,
        right: {
          ...current.g2.right,
          device: TEST_DEVICES[0]!,
        },
        left: {
          ...current.g2.left,
          device: TEST_DEVICES[1]!,
        },
      },
    }));
    await owner.bindG2ToR1();
    const health = currentHealth(host);
    expect(health.operations['bindG2ToR1']?.status).toBe('ok');
    expect(health.binding.status).toBe('ok');
    const packet = sentPackets(connection).at(-1);
    expect(packet?.module).toBe(1);
    expect(packet?.cmd).toBe(0);
    expect(packet?.sub).toBe(10);
    // payload is reversed right MAC bytes followed by reversed left MAC bytes
    expect(Array.from(packet!.payload)).toEqual([
      0x01, 0x02, 0x00, 0x76, 0x45, 0x02,
      0x02, 0x02, 0x00, 0x76, 0x45, 0x02,
    ]);
    const log = host.getSnapshot().logs.find((entry) => entry.label === 'R1_LINK_GLASSES');
    expect(log?.redacted).toBe(true);
    expect(log?.summary).not.toContain('02:45');
  });

  it('reports binding unavailable when the OS bond is not confirmed', async () => {
    const hardware: TransportCapabilities = {
      ...TEST_CAPABILITIES,
      backend: 'hardware',
      modeledRingBinding: false,
      bondControl: true,
      macAddress: true,
    };
    const { host, owner, connection } = await setup({ capabilities: hardware });
    host.mutate((current) => ({
      ...current,
      g2: {
        ...current.g2,
        right: { ...current.g2.right, device: TEST_DEVICES[0]! },
        left: { ...current.g2.left, device: TEST_DEVICES[1]! },
      },
    }));
    const before = connection.writes.length;
    await owner.bindG2ToR1();
    expect(currentHealth(host).binding.detail).toContain('OS bond');
    expect(connection.writes.length).toBe(before);
  });

  it('cancels pending waiters when the protocol owner role is cancelled', async () => {
    const host = new FakeFeatureHost({ notificationTimeoutMs: 500 });
    const connection = new R1TestConnection();
    createR1Responder(connection, { drop: () => true });
    const owner = new R1HealthOwner(host, {
      r1Link: createR1LinkFor(host),
      storage: new MemoryTextFileStorage(),
    });
    cleanups.push(() => owner.dispose());
    const record = host.attachLink('r1', connection, TEST_DEVICES[2]!);
    const link = createR1LinkFor(host);
    connection.onNotification((notification) => {
      const packet = link.decodeNotification(notification);
      if (packet === null) return;
      owner.handleR1Message({
        epoch: record.epoch,
        generation: record.generation,
        link: record,
        packet,
      });
    });
    await owner.whenInitialized();
    const pending = owner.startHeartRateTest();
    await flushAsync();
    owner.cancelWaitersForRole('r1', 'disconnected', 'R1 disconnected');
    await pending;
    expect(currentHealth(host).operations['startHeartRateTest']?.status).toBe('failed');
    expect(currentHealth(host).operations['startHeartRateTest']?.error).toContain('R1 disconnected');
  });
});

async function flushAsync(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

describe('R1HealthOwner GoMore key lifecycle', () => {
  it('requests daily activity, sleep, and temperature after the ring reports a key (status=0)', async () => {
    const { connection, owner } = await setup({ responder: { algoStatus: 0, algoUuid: 'ring-uuid-001' } });
    await owner.onR1Connected();
    expect(sentWires(connection).slice(-3)).toEqual(DAILY_WIRES);
  });

  it('runs the connect setup once per link even when the ready hook repeats', async () => {
    const { connection, owner } = await setup({ responder: { algoStatus: 0, algoUuid: 'ring-uuid-001' } });
    await owner.onR1Connected();
    const sent = sentWires(connection).length;
    await owner.onR1Connected();
    expect(sentWires(connection)).toHaveLength(sent);
  });

  it('requests daily health after setAlgoKey is acked', async () => {
    const { connection, owner } = await setup({ responder: { algoStatus: 1, algoUuid: 'ring-uuid-001' } });
    await owner.requestGoMoreStatus();
    const wires = sentWires(connection);
    expect(wires.slice(-4)).toEqual([SET_ALGO_KEY_WIRE, ...DAILY_WIRES]);
  });

  it('persists an acked manual pkey and prefers it over the generated key after restart', async () => {
    const storage = new MemoryTextFileStorage();
    const manualKey = 'M'.repeat(64);
    const first = await setup({ storage, responder: { algoStatus: 1, algoUuid: 'ring-uuid-001' } });
    await first.owner.setManualGoMorePkey(manualKey);
    expect(await storage.read(GOMORE_PKEY_FILE)).toBe(manualKey);

    const restarted = await setup({ storage, responder: { algoStatus: 1, algoUuid: 'ring-uuid-001' } });
    await restarted.owner.onR1Connected();
    expect(sentAlgoKey(restarted.connection)).toBe(manualKey);
  });

  it('persists an acked generated pkey and reuses it after restart', async () => {
    const storage = new MemoryTextFileStorage();
    const generated = GoMoreLocal.localKeyForDevice('ring-uuid-001', null);
    const first = await setup({ storage, responder: { algoStatus: 1, algoUuid: 'ring-uuid-001' } });
    await first.owner.requestGoMoreStatus();
    expect(await storage.read(GOMORE_PKEY_FILE)).toBe(generated);

    const restarted = await setup({ storage, responder: { algoStatus: 1, algoUuid: 'ring-uuid-002' } });
    await restarted.owner.onR1Connected();
    expect(sentAlgoKey(restarted.connection)).toBe(generated);
  });

  it('restores the manual pkey from document storage after restart', async () => {
    const fs = new FakeDocumentFileSystem();
    const manualKey = 'D'.repeat(64);
    const responder = { algoStatus: 1, algoUuid: 'ring-uuid-001' } as const;
    const first = await setup({ storage: createDocumentStorage(fs).health, responder });
    await first.owner.setManualGoMorePkey(manualKey);
    await first.owner.dispose();

    const restarted = await setup({ storage: createDocumentStorage(fs).health, responder });
    await restarted.owner.onR1Connected();
    expect(sentAlgoKey(restarted.connection)).toBe(manualKey);
  });

  it('does not persist a manual pkey the ring rejected', async () => {
    const storage = new MemoryTextFileStorage();
    const { owner, connection } = await setup({
      storage,
      responder: { ackStatus: (packet) => (packet.sub === 12 ? 0x07 : 0x03), algoStatus: 1, algoUuid: 'ring-uuid-001' },
    });
    await owner.setManualGoMorePkey('R'.repeat(64));
    expect(await storage.read(GOMORE_PKEY_FILE)).toBeNull();

    createR1Responder(connection, { algoStatus: 1, algoUuid: 'ring-uuid-001' });
    await owner.requestGoMoreStatus();
    expect(sentAlgoKey(connection)).toBe(GoMoreLocal.localKeyForDevice('ring-uuid-001', null));
  });

  it('derives the generated key from the ring UUID even after preparing it offline', async () => {
    const { connection, owner, attach, storage } = await setup({
      attach: false,
      responder: { algoStatus: 1, algoUuid: 'ring-uuid-001' },
    });
    await owner.activateLocalGoMore();
    expect(await storage.read(GOMORE_PKEY_FILE)).toBeNull();
    attach();
    await owner.onR1Connected();
    expect(sentAlgoKey(connection)).toBe(GoMoreLocal.localKeyForDevice('ring-uuid-001', null));
  });
});

it.each(['2.5.0.0005', '2.5.1.0007'])('handles confirmed R1 %s method bits and missing ACKs', async (version) => {
  const { host, owner, connection } = await setup({
    capabilities: TEST_CAPABILITIES,
    responder: {
      responsePayload: (packet) => packet.module === 1 && packet.sub === 2
        ? encodeUtf8(version)
        : undefined,
      drop: (packet) => packet.module === 2 && packet.cmd === 6 && packet.sub === 2,
    },
  });
  await owner.startHeartRateTest();
  await owner.stopHeartRateTest();
  await owner.startSpo2Test();
  await owner.startHrvTest();
  await owner.startVivoTest();
  await owner.forceAwakeSleep();
  await owner.startSport();
  expect(sentPackets(connection).map(({ module, cmd, sub, status }) => [module, cmd, sub, status])).toEqual([
    [1, 0, 2, 0],
    [2, 1, 4, 2],
    [2, 1, 5, 2],
    [2, 2, 4, 2],
    [2, 4, 4, 2],
    [2, 8, 2, 2],
    [2, 6, 2, 2],
  ]);
  expect(currentHealth(host).operations['startHeartRateTest']?.status).toBe('ok');
  expect(currentHealth(host).operations['forceAwakeSleep']?.status).toBe('ok');
  expect(currentHealth(host).operations['startSport']?.error).toContain('unsupported');
});


it.each(['2.5.0.0005', '2.5.1.0007'])('skips unacknowledged R1 %s daily temperature in history', async (version) => {
  const { host, owner, connection } = await setup({
    responder: { responsePayload: (packet) => packet.module === 1 && packet.sub === 2
      ? encodeUtf8(version) : undefined },
  });
  await owner.requestModuleHistory();
  expect(currentHealth(host).operations['requestModuleHistory']?.status).toBe('ok');
  const temperature = sentPackets(connection).filter((p) => p.module === 2 && p.cmd === 3 && p.sub === 1);
  expect(temperature).toHaveLength(0);
  expect(host.getSnapshot().logs.some((entry) => entry.label === 'R1_HEALTH_DAILY_FAILED')).toBe(false);
});
