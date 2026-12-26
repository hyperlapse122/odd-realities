import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { G2OtaProto, R1DfuProto } from '@hyperlapse122/odd-realities-protocol';
import { EmulatorGattTransport } from '../../../example-react-native/src/transport/emulator-gatt-transport.ts';
import { deviceClock } from '@hyperlapse122/odd-realities-react-native/session';
import type { ScannedDevice } from '@hyperlapse122/odd-realities-react-native/transport';
import { G2OtaTransfer, type G2OtaLogEvent } from '../../../example-react-native/src/features/health/firmware/g2-ota.ts';
import { R1DfuTransfer, type R1DfuLogEvent } from '../../../example-react-native/src/features/health/firmware/r1-dfu.ts';
import type {
  FirmwareConnection,
  FirmwareTransportPort,
} from '../../../example-react-native/src/features/health/firmware/transport.ts';
import {
  buildTestFirmwareFixture,
  createTestProvisioner,
  type TestFirmwareFixture,
} from '../../../example-react-native/tests/features/health/fixtures.ts';
import {
  startEmulatorBridgeFixture,
  type EmulatorBridgeFixture,
} from '../../../example-react-native/scripts/emulator-bridge-fixture.mjs';
import { FirmwareProvisioner } from '../../../example-react-native/src/features/health/firmware/cache.ts';
import {
  DEFAULT_FIRMWARE_PINS,
  PREVIOUS_R1_FIRMWARE_PINS,
  PinnedFirmwareVerifier,
} from '../../../example-react-native/src/features/health/firmware/verify.ts';
import { R1_APPLICATION, R1_INIT_PACKET } from './renode.ts';

// The app's real G2OtaTransfer and R1DfuTransfer, over the app's raw-GATT
// transport, against a spawned emulator bridge running the original firmware.
// The G2 update is a small synthetic bundle that the lens firmware receives; the
// ring takes the official application image, which its bootloader model checks.

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const G2_TIMING = {
  settleMs: 0,
  heartbeatIntervalMs: 10_000,
  beginTimeoutMs: 60_000,
  controlTimeoutMs: 60_000,
  blockTimeoutMs: 60_000,
  ackTimeoutMs: 60_000,
  rebootWaitMs: 0,
  nakRetryDelayMs: 0,
};

const R1_TIMING = {
  firstDataObjectSettleMs: 0,
  objectRetrySettleMs: 0,
  responseTimeoutMs: 60_000,
  prnTimeoutMs: 60_000,
  buttonlessDelayMs: 0,
  bootloaderProbeDelayMs: 0,
};

interface Rig {
  readonly bridge: EmulatorBridgeFixture;
  readonly transport: EmulatorGattTransport;
  readonly devices: ReadonlyMap<ScannedDevice['role'], ScannedDevice>;
}

async function openRig(env: Record<string, string> = {}): Promise<Rig> {
  const bridge = await startEmulatorBridgeFixture({
    seed: 7,
    env,
    startupTimeoutMs: 1_800_000,
    evidenceEndpointsOnly: true,
  });
  cleanups.push(() => bridge.stop());
  const transport = new EmulatorGattTransport({
    url: bridge.url,
    token: bridge.token,
    clock: deviceClock,
  });
  cleanups.push(() => transport.close());
  const devices = new Map<ScannedDevice['role'], ScannedDevice>();
  const scan = new AbortController();
  for await (const device of transport.scan(scan.signal)) {
    devices.set(device.role, device);
    if (devices.size === 3) scan.abort();
  }
  return { bridge, transport, devices };
}

function device(rig: Rig, role: ScannedDevice['role']): ScannedDevice {
  const found = rig.devices.get(role);
  if (found === undefined) throw new Error(`bridge did not advertise ${role}`);
  return found;
}

/** A link that flips one byte of the writes `corrupt` picks, as a noisy radio would. */
function corruptingPort(
  inner: FirmwareTransportPort,
  corrupt: (characteristic: string, data: Uint8Array) => number | null,
): FirmwareTransportPort {
  return {
    async connectFirmware(target, profile, signal) {
      const outcome = await inner.connectFirmware(target, profile, signal);
      if (!outcome.ok) return outcome;
      const link = outcome.value;
      const noisy: FirmwareConnection = {
        get role() { return link.role; },
        get generation() { return link.generation; },
        get mtu() { return link.mtu; },
        get connected() { return link.connected; },
        get capabilities() { return link.capabilities; },
        write(characteristic, data, withResponse) {
          const index = corrupt(characteristic, data);
          if (index === null) return link.write(characteristic, data, withResponse);
          const flipped = data.slice();
          flipped[index] = flipped[index]! ^ 0x40;
          return link.write(characteristic, flipped, withResponse);
        },
        subscribe: (characteristic) => link.subscribe(characteristic),
        requestMtu: (bytes) => link.requestMtu(bytes),
        onNotification: (listener) => link.onNotification(listener),
        disconnect: () => link.disconnect(),
      };
      return { ok: true, value: noisy };
    },
  };
}

/** First payload byte of the first fragment of OTA block messages (sid 0xC1). */
function corruptG2Blocks(count: number): (characteristic: string, data: Uint8Array) => number | null {
  let corrupted = 0;
  return (characteristic, data) => {
    const firstBlockFragment = characteristic === G2OtaProto.DATA_WRITE
      && data[6] === G2OtaProto.SID_BLOCK
      && data[5] === 1;
    if (!firstBlockFragment || corrupted >= count) return null;
    corrupted += 1;
    return 8;
  };
}

/** One byte of the `nth` DFU data packet, `count` times. */
function corruptR1Packets(nth: number, count: number): (characteristic: string, data: Uint8Array) => number | null {
  let packets = 0;
  let corrupted = 0;
  return (characteristic) => {
    if (characteristic !== R1DfuProto.DFU_PACKET) return null;
    packets += 1;
    if (packets < nth || corrupted >= count) return null;
    corrupted += 1;
    return 0;
  };
}

function g2Transfer(port: FirmwareTransportPort, fixture: TestFirmwareFixture, logs: G2OtaLogEvent[]): G2OtaTransfer {
  return new G2OtaTransfer({
    transport: port,
    provisioner: createTestProvisioner(fixture).provisioner,
    timing: G2_TIMING,
    onLog: (event) => logs.push(event),
  });
}

/** The official application package the bootloader accepts, from the firmware cache. */
async function officialR1(): Promise<{ readonly dat: Uint8Array; readonly bin: Uint8Array }> {
  return {
    dat: new Uint8Array(await readFile(R1_INIT_PACKET)),
    bin: new Uint8Array(await readFile(R1_APPLICATION)),
  };
}

function r1Transfer(
  port: FirmwareTransportPort,
  image: { readonly dat: Uint8Array; readonly bin: Uint8Array },
  logs: R1DfuLogEvent[],
): R1DfuTransfer {
  return new R1DfuTransfer({
    transport: port,
    provisioner: new FirmwareProvisioner({
      verifier: new PinnedFirmwareVerifier({ ...DEFAULT_FIRMWARE_PINS, r1: PREVIOUS_R1_FIRMWARE_PINS }),
      cache: {
        async readG2Bundle() { return { status: 'miss' }; },
        async readR1Package() { return { status: 'hit', value: image }; },
      },
    }),
    timing: R1_TIMING,
    onLog: (event) => logs.push(event),
  });
}

interface FirmwareEvidence {
  readonly snapshot: {
    readonly r1: {
      readonly dfu: {
        completed: boolean;
        mode: string;
        target: { firmware_offset: number; firmware_crc32: number };
      };
    };
  };
  readonly events: ReadonlyArray<{ kind: string; data: { service?: string; characteristic?: string } }>;
}

/** Stops the bridge so its final evidence file holds the emulator's end state. */
async function finalEvidence(rig: Rig): Promise<FirmwareEvidence> {
  await rig.transport.close();
  await rig.bridge.stop();
  return rig.bridge.readEvidence() as unknown as FirmwareEvidence;
}

const G2_COMPONENTS = [
  'firmware/codec.bin',
  'firmware/ble_em9305.bin',
  'firmware/touch.bin',
  'firmware/box.bin',
  'ota/s200_bootloader.bin',
  'ota/s200_firmware_ota.bin',
];

/** The components the lens firmware accepted: the app logs one only after its END ack. */
function accepted(logs: readonly G2OtaLogEvent[]): string[] {
  return logs.filter((event) => event.label === 'G2_OTA_COMPONENT').map((event) => event.summary.split(' ')[1]!);
}

/** Both lenses, with the OTA services the bridge only offers when a transfer can reboot the lens. */
const G2_OTA_ENV = { EVEN_G2_DUAL_FIRMWARE: '1', EVEN_G2_OTA_REBOOT: '1' };

describe('G2 OTA over the raw GATT bridge', () => {
  it('the lens firmware accepts every component over the OTA data service', async () => {
    const fixture = buildTestFirmwareFixture({
      codecPayload: Uint8Array.from({ length: 9_000 }, (_, index) => (index * 13) & 0xff),
    });
    const rig = await openRig(G2_OTA_ENV);
    const logs: G2OtaLogEvent[] = [];
    const transfer = g2Transfer(rig.transport, fixture, logs);

    await transfer.start('RIGHT', device(rig, 'g2_r'));

    expect(transfer.currentState.status).toBe('completed');
    expect(accepted(logs)).toEqual(G2_COMPONENTS);
    const evidence = await finalEvidence(rig);
    const otaAcks = evidence.events.filter((event) =>
      event.kind === 'wire_out' && event.data.service === '1001' && event.data.characteristic === '0002');
    expect(otaAcks.length).toBeGreaterThanOrEqual(1 + 3 * G2_COMPONENTS.length);
  });

  it('resends a block the glasses NAK with CRC_ERR and completes', async () => {
    const fixture = buildTestFirmwareFixture();
    const rig = await openRig(G2_OTA_ENV);
    const logs: G2OtaLogEvent[] = [];
    const transfer = g2Transfer(corruptingPort(rig.transport, corruptG2Blocks(1)), fixture, logs);

    await transfer.start('LEFT', device(rig, 'g2_l'));

    expect(transfer.currentState.status).toBe('completed');
    const naks = logs.filter((event) => event.label === 'G2_OTA_BLOCK_NAK');
    expect(naks).toHaveLength(1);
    expect(naks[0]!.summary).toContain('CRC_ERR');
    expect(accepted(logs)).toEqual(G2_COMPONENTS);
  });

  it('fails with CRC_ERR when every block arrives corrupted and no component is accepted', async () => {
    const fixture = buildTestFirmwareFixture();
    const rig = await openRig(G2_OTA_ENV);
    const logs: G2OtaLogEvent[] = [];
    const transfer = g2Transfer(
      corruptingPort(rig.transport, corruptG2Blocks(Number.POSITIVE_INFINITY)),
      fixture,
      logs,
    );

    await transfer.start('RIGHT', device(rig, 'g2_r'));

    expect(transfer.currentState.status).toBe('failed');
    expect(transfer.currentState.error?.code).toBe('component_failed');
    expect(transfer.currentState.error?.message).toContain('CRC_ERR');
    expect(accepted(logs)).toEqual([]);
  });
});

const R1_DFU_ENV = { EVEN_R1_APP: R1_APPLICATION, EVEN_R1_DAT: R1_INIT_PACKET };

describe('R1 DFU over the raw GATT bridge', () => {
  it('enters the bootloader through buttonless, reconnects to it, and installs the image', async () => {
    const rig = await openRig(R1_DFU_ENV);
    const image = await officialR1();
    const logs: R1DfuLogEvent[] = [];
    const transfer = r1Transfer(rig.transport, image, logs);

    await transfer.start(device(rig, 'r1'));

    expect(transfer.currentState.status).toBe('completed');
    expect(transfer.currentState.bytesSent).toBe(image.bin.length);
    expect(logs.map((event) => event.label)).toContain('R1_DFU_BUTTONLESS');
    const evidence = await finalEvidence(rig);
    const dfu = evidence.snapshot.r1.dfu;
    expect(dfu.completed).toBe(true);
    expect(dfu.mode).toBe('app');
    expect(dfu.target.firmware_offset).toBe(image.bin.length);
    expect(dfu.target.firmware_crc32).toBe(R1DfuProto.crc32(image.bin));
  });

  it('finds a ring that is already in its bootloader without the buttonless service', async () => {
    const rig = await openRig(R1_DFU_ENV);
    const ring = device(rig, 'r1');
    const probe = await rig.transport.connectFirmware(ring, 'r1_dfu_buttonless', new AbortController().signal);
    if (!probe.ok) throw new Error(probe.error.message);
    expect((await probe.value.subscribe(R1DfuProto.DFU_BUTTONLESS)).ok).toBe(true);
    expect((await probe.value.write(R1DfuProto.DFU_BUTTONLESS, R1DfuProto.enterBootloaderPayload(), true)).ok)
      .toBe(true);
    await expect.poll(() => probe.value.connected).toBe(false);
    const reprobe = await rig.transport.connectFirmware(ring, 'r1_dfu_buttonless', new AbortController().signal);
    expect(reprobe.ok).toBe(false);
    if (!reprobe.ok) expect(reprobe.error.code).toBe('characteristic_not_found');

    const image = await officialR1();
    const logs: R1DfuLogEvent[] = [];
    const transfer = r1Transfer(rig.transport, image, logs);
    await transfer.start(ring);

    expect(transfer.currentState.status).toBe('completed');
    const labels = logs.map((event) => event.label);
    expect(labels).toContain('R1_DFU_BOOTLOADER_MODE');
    expect(labels).not.toContain('R1_DFU_BUTTONLESS');
    const evidence = await finalEvidence(rig);
    expect(evidence.snapshot.r1.dfu.target.firmware_crc32).toBe(R1DfuProto.crc32(image.bin));
  });

  it('retries a data object whose PRN CRC exposes a corrupted packet', async () => {
    const rig = await openRig(R1_DFU_ENV);
    const image = await officialR1();
    const logs: R1DfuLogEvent[] = [];
    // Packet 40 is inside the first data object (the init object takes the first few).
    const transfer = r1Transfer(corruptingPort(rig.transport, corruptR1Packets(40, 1)), image, logs);

    await transfer.start(device(rig, 'r1'));

    expect(transfer.currentState.status).toBe('completed');
    const retries = logs.filter((event) => event.label === 'R1_DFU_OBJECT_RETRY');
    expect(retries).toHaveLength(1);
    expect(retries[0]!.summary).toContain('CRC mismatch');
    const evidence = await finalEvidence(rig);
    expect(evidence.snapshot.r1.dfu.target.firmware_crc32).toBe(R1DfuProto.crc32(image.bin));
  });

  it('fails with a CRC mismatch when the packet keeps arriving corrupted and commits nothing', async () => {
    const rig = await openRig(R1_DFU_ENV);
    const image = await officialR1();
    const logs: R1DfuLogEvent[] = [];
    const transfer = r1Transfer(
      corruptingPort(rig.transport, corruptR1Packets(40, Number.POSITIVE_INFINITY)),
      image,
      logs,
    );

    await transfer.start(device(rig, 'r1'));

    expect(transfer.currentState.status).toBe('failed');
    expect(transfer.currentState.error?.code).toBe('r1_dfu_crc_mismatch');
    const evidence = await finalEvidence(rig);
    const dfu = evidence.snapshot.r1.dfu;
    expect(dfu.completed).toBe(false);
    expect(dfu.target.firmware_offset).toBe(0);
  });
});
