import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { EmulatorGattTransport } from '../../../example-react-native/src/transport/emulator-gatt-transport.ts';
import {
  deviceClock,
  CompanionSession,
  createFixedClock,
  type CompanionSnapshot,
} from '@hyperlapse122/odd-realities-react-native/session';
import { openEmulator, type Emulator } from '../../src/index.ts';
import { startGattBridge, type GattBridgeServer } from '../../src/gatt-bridge.ts';
import { verifyEmulatorEvidence } from '../../../example-react-native/scripts/emulator-evidence.mjs';
import { DUAL, G2_251_BUNDLE, R1_251, R1_ONLY } from './renode.ts';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

const FIXED_EPOCH_MS = Date.UTC(2026, 11, 18, 3, 4, 5);
const FIXED_UNIX_SEC = Math.floor(FIXED_EPOCH_MS / 1000);
const INDIA_OFFSET_MINUTES = 330;

async function waitFor(predicate: () => boolean, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

interface Harness {
  readonly emulator: Emulator;
  readonly bridge: GattBridgeServer;
  readonly transport: EmulatorGattTransport;
  readonly session: CompanionSession;
  readonly token: string;
}

async function createHarness(sockets: WebSocket[] | undefined, g2Bundle: string, ring: typeof R1_251): Promise<Harness> {
  const emulator = openEmulator({ ...DUAL, ...ring, g2Bundle });
  const bridge = await startGattBridge({ emulator, pumpStepMs: 25 });
  cleanups.push(() => bridge.close());
  const startup = bridge.startup();
  const transport = new EmulatorGattTransport({
    url: startup.url,
    ...(sockets && { webSocketFactory: (url: string) => {
      const socket = new WebSocket(url);
      sockets.push(socket);
      return socket;
    } }),
    token: startup.token,
    clock: deviceClock,
  });
  cleanups.push(() => transport.close());
  const session = new CompanionSession({
    transport,
    clock: createFixedClock(FIXED_EPOCH_MS, INDIA_OFFSET_MINUTES),
    secrets: [startup.token],
  });
  cleanups.push(() => session.dispose());
  return { emulator, bridge, transport, session, token: startup.token };
}

async function scanAndStop(session: CompanionSession): Promise<void> {
  session.startScan();
  await waitFor(() => session.getSnapshot().scan.devices.length === 3);
  session.stopScan();
  await waitFor(() => session.getSnapshot().scan.status === 'idle');
  expect(session.getSnapshot().scan.devices.map((device) => device.role)).toEqual([
    'g2_r',
    'g2_l',
    'r1',
  ]);
}

function labels(snapshot: CompanionSnapshot): string[] {
  return snapshot.logs.map((entry) => entry.label);
}

const extended = process.env.EVEN_FIRMWARE_TEST === '1';
const releases = [
  { version: '2.5.0.14', bundle: DUAL.g2Bundle },
  ...(extended ? [{ version: '2.5.1.12', bundle: G2_251_BUNDLE }] : []),
].flatMap((g2) => [
  { ...g2, ringVersion: '2.5.0.0005', ring: R1_ONLY },
  ...(extended ? [{ ...g2, ringVersion: '2.5.1.0007', ring: R1_251 }] : []),
]);

describe('companion session over raw GATT bridge + original firmware', () => {
  it.each(releases)('restores ready roles on a fresh shared socket after an unexpected close on $version + $ringVersion', async ({ version, bundle, ring, ringVersion }) => {
    const sockets: WebSocket[] = [];
    const { session } = await createHarness(sockets, bundle, ring);
    await scanAndStop(session);
    await Promise.all([session.connectToDevice('g2_r'), session.connectToDevice('g2_l'), session.connectToDevice('r1')]);
    const before = session.getSnapshot();
    expect(before.g2.right.ready && before.g2.left.ready && before.r1.link.ready).toBe(true);
    expect(sockets).toHaveLength(1);
    const started = performance.now();
    sockets[0]!.terminate();
    await waitFor(() => {
      const { g2, r1 } = session.getSnapshot();
      return sockets.length > 1 && g2.right.ready && g2.left.ready && r1.link.ready;
    });
    console.info('Renode reconnect', version, ringVersion, Math.round(performance.now() - started), 'ms');
    expect(sockets).toHaveLength(2);
    const { g2, r1 } = session.getSnapshot();
    expect(g2.auth.status).toBe('ok');
    expect(r1.pair.status).toBe('ok');
    expect(g2.right.generation).not.toBe(before.g2.right.generation);
    await session.sendG2Brightness(42);
    expect(session.getSnapshot().g2.settings.brightness).toBe(42);
  });

  it.each(releases)('performs the G2 auth/config/settings and R1 pair/time sync vertical flow on $version + $ringVersion', async ({ version, bundle, ring, ringVersion }) => {
    const { bridge, emulator, session, token } = await createHarness(undefined, bundle, ring);
    await scanAndStop(session);

    await Promise.all([
      session.connectToDevice('g2_r'),
      session.connectToDevice('g2_l'),
      session.connectToDevice('r1'),
    ]);

    let snapshot = session.getSnapshot();
    expect(snapshot.backend).toBe('renode');
    expect(snapshot.executesFirmware).toBe(true);
    expect(snapshot.capabilities?.bondControl).toBe(false);
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.g2.right.generation).toBe(1);
    expect(snapshot.g2.right.mtu).toBe(247);
    expect(snapshot.g2.left.phase).toBe('ready');
    expect(snapshot.g2.left.generation).toBe(1);
    expect(snapshot.g2.auth.status).toBe('ok');
    expect(snapshot.g2.pipeRole.status).toBe('ok');
    expect(snapshot.g2.timeSync.status).toBe('ok');
    // The firmware acknowledges TIME_SYNC with an empty body; the evidence check below reads the sent time.
    expect(snapshot.g2.timeSync.result).toBe(0);
    expect(snapshot.g2.settings.brightness).toBe(50);
    // A freshly booted lens reports neither switch.
    expect(snapshot.g2.settings.silentMode).toBeNull();
    expect(snapshot.g2.settings.wearDetection).toBeNull();
    expect(emulator.r1.snapshot()).toMatchObject({ firmware: { version: ringVersion } });
    expect(snapshot.g2.settings.firmwareLeft).toBe(version);
    expect(snapshot.g2.settings.firmwareRight).toBe(version);
    expect(snapshot.g2.configRequested).toBe(true);
    expect(snapshot.r1.link.phase).toBe('ready');
    expect(snapshot.r1.link.generation).toBe(1);
    expect(snapshot.r1.pair.status).toBe('ok');
    expect(snapshot.r1.timeSync.status).toBe('ok');
    expect(snapshot.r1.timeSync.unixSec).toBe(FIXED_UNIX_SEC);
    expect(snapshot.r1.timeSync.timezoneHours).toBe(Math.trunc(INDIA_OFFSET_MINUTES / 60));
    expect(snapshot.r1.osBond.status).toBe('skipped');
    expect(snapshot.r1.g2Binding.available).toBe(false);
    expect(snapshot.errorState).toBeNull();
    expect(labels(snapshot)).toEqual(expect.arrayContaining([
      'G2_AUTH_TX',
      'G2_AUTH_RX',
      'G2_PIPE_ROLE_TX',
      'G2_PIPE_ROLE_RX',
      'G2_TIME_SYNC_TX',
      'G2_TIME_SYNC_RX',
      'G2_CFG_REQUEST_TX',
      'G2_CFG_REPORT_RX',
      'R1_PAIR_AUTH_TX',
      'R1_PAIR_AUTH_RX',
      'R1_TIME_SYNC_TX',
      'R1_TIME_SYNC_RX',
    ]));
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain(token);
    expect(snapshot.logs.find((entry) => entry.label === 'G2_AUTH_TX')?.hex).toBe('[redacted]');
    expect(snapshot.logs.find((entry) => entry.label === 'R1_PAIR_AUTH_TX')?.hex).toBe('[redacted]');

    expect(emulator.snapshot().g2?.auth).toBe(true);

    await session.sendG2Brightness(80);
    await session.toggleG2SilentMode();
    await session.toggleG2WearDetection();
    expect(session.getSnapshot().g2.settings.wearDetection).toBe(true);
    await session.toggleG2WearDetection();
    await session.sendG2TimeSync();
    await session.syncR1Time();

    snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.brightness).toBe(80);
    expect(snapshot.g2.settings.silentMode).toBe(true);
    expect(snapshot.g2.settings.wearDetection).toBe(false);
    expect(snapshot.g2.settings.lastAck?.ok).toBe(true);
    expect(snapshot.g2.timeSync.status).toBe('ok');
    expect(snapshot.r1.timeSync.status).toBe('ok');
    expect(snapshot.errorState).toBeNull();
    expect(labels(snapshot)).toEqual(expect.arrayContaining([
      'G2_BRIGHTNESS_TX',
      'G2_SILENT_TX',
      'G2_WEAR_TX',
      // Original firmware echoes the applied field instead of sending a package-id ACK.
      'G2_SETTING_INFO_RX',
    ]));

    // Raw writes checked against the replies of both firmwares.
    verifyEmulatorEvidence(bridge.evidence(20_000), {
      expectedBrightness: 80,
      expectedSilentMode: true,
      expectedWearDetection: false,
      expectedUnixSec: FIXED_UNIX_SEC,
    });
  });

  it.each(releases)('serializes simultaneous per-role operations, increments generations and fences disconnect/reconnect on $version + $ringVersion', async ({ bundle, ring }) => {
    const { emulator, session } = await createHarness(undefined, bundle, ring);
    await scanAndStop(session);

    await Promise.all([
      session.connectToDevice('g2_r'),
      session.connectToDevice('r1'),
    ]);
    expect(session.getSnapshot().g2.right.phase).toBe('ready');
    expect(session.getSnapshot().r1.link.phase).toBe('ready');
    expect(session.getSnapshot().g2.right.generation).toBe(1);
    expect(session.getSnapshot().r1.link.generation).toBe(1);

    await session.toggleG2WearDetection();
    expect(session.getSnapshot().g2.settings.wearDetection).toBe(true);

    await Promise.all([
      session.sendG2Brightness(81),
      session.toggleG2SilentMode(),
      session.toggleG2WearDetection(),
      session.syncR1Time(),
    ]);
    let snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.brightness).toBe(81);
    expect(snapshot.g2.settings.silentMode).toBe(true);
    expect(snapshot.g2.settings.wearDetection).toBe(false);
    expect(snapshot.errorState).toBeNull();

    await session.disconnect('g2_r');
    snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('disconnected');
    expect(snapshot.r1.link.phase).toBe('ready');

    await session.connectToDevice('g2_r');
    snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.g2.right.generation).toBe(2);
    expect(snapshot.g2.auth.status).toBe('ok');
    expect(snapshot.errorState).toBeNull();

    // Abort an in-flight connect by disconnecting immediately; the late result is ignored.
    const connecting = session.connectToDevice('g2_l');
    await session.disconnect('g2_l');
    await connecting;
    await sleep(60);
    snapshot = session.getSnapshot();
    expect(snapshot.g2.left.phase).toBe('disconnected');
    expect(snapshot.g2.left.connected).toBe(false);
    expect(snapshot.errorState).toBeNull();

    await session.connectToDevice('g2_l');
    snapshot = session.getSnapshot();
    expect(snapshot.g2.left.phase).toBe('ready');
    const firstG2LeftGeneration = snapshot.g2.left.generation;
    expect(firstG2LeftGeneration).toBeGreaterThanOrEqual(1);
    await session.disconnect('g2_l');
    await session.connectToDevice('g2_l');
    snapshot = session.getSnapshot();
    expect(snapshot.g2.left.phase).toBe('ready');
    expect(snapshot.g2.left.generation).toBe((firstG2LeftGeneration ?? 0) + 1);
    expect(emulator.snapshot().g2?.auth).toBe(true);
  });
});
