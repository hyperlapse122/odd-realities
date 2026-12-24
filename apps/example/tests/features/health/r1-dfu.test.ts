import { afterEach, describe, expect, it } from 'vitest';
import { R1DfuProto } from '@hyperlapse122/odd-realities-protocol';

import {
  DEFAULT_R1_DFU_TIMING,
  R1DfuError,
  R1DfuTransfer,
  type R1DfuLogEvent,
  type R1DfuTiming,
} from '../../../src/features/health/firmware/r1-dfu';
import type { R1DfuState } from '../../../src/features/health/firmware/types';
import type { AppError, TransportCapabilities } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  FakeFirmwareConnection,
  FakeR1DfuDevice,
  TEST_CAPABILITIES,
  TEST_DEVICES,
  createR1DfuTransport,
  fail,
  type FakeR1DfuOptions,
  type FakeR1DfuSeed,
} from './fakes';
import {
  FakeFirmwareCache,
  buildTestFirmwareFixture,
  type TestFirmwareFixture,
} from './fixtures';
import { FirmwareProvisioner } from '../../../src/features/health/firmware/cache';
import { PinnedFirmwareVerifier } from '../../../src/features/health/firmware/verify';
import { waitFor } from '../../support/wait';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const FAST_TIMING: R1DfuTiming = {
  ...DEFAULT_R1_DFU_TIMING,
  firstDataObjectSettleMs: 1,
  objectRetrySettleMs: 1,
  objectAttempts: 3,
  responseTimeoutMs: 50,
  prnTimeoutMs: 50,
  buttonlessDisconnectTimeoutMs: 30,
  buttonlessDelayMs: 1,
  bootloaderProbeDelayMs: 1,
  pollIntervalMs: 2,
  packetProgressEvery: 4,
};

const R1_DEVICE = TEST_DEVICES[2]!;

function bytes(length: number, seed = 5): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index * seed + 11) & 0xff);
}

function setup(options: {
  readonly fixture?: TestFirmwareFixture;
  readonly device?: FakeR1DfuOptions;
  readonly seed?: FakeR1DfuSeed;
  readonly timing?: Partial<R1DfuTiming>;
  readonly capabilities?: TransportCapabilities;
  readonly connectionFailure?: AppError | ((attempt: number) => AppError | null);
  readonly corruptCache?: boolean;
  readonly transportOverride?: (connection: FakeFirmwareConnection, attempt: number) => void;
} = {}) {
  const fixture = options.fixture ?? buildTestFirmwareFixture();
  const cache = new FakeFirmwareCache(fixture);
  if (options.corruptCache === true) {
    cache.r1Bin = fixture.r1.bin.slice();
    cache.r1Bin[cache.r1Bin.length - 1] = cache.r1Bin[cache.r1Bin.length - 1]! ^ 0xff;
  }
  const verifier = new PinnedFirmwareVerifier(fixture.pins);
  const provisioner = new FirmwareProvisioner({ cache, verifier });
  const device = new FakeR1DfuDevice(options.device ?? {});
  if (options.seed !== undefined) device.seed(options.seed);
  const transport = createR1DfuTransport(device, {
    ...(options.capabilities !== undefined ? { capabilities: options.capabilities } : {}),
    ...(options.connectionFailure !== undefined ? { connectionFailure: options.connectionFailure } : {}),
  });
  if (options.transportOverride !== undefined) {
    const base = transport.connectHandler;
    let attempts = 0;
    transport.connectHandler = async (scanned, generation, profile) => {
      attempts += 1;
      const outcome = await base(scanned, generation, profile);
      if (outcome.ok) options.transportOverride?.(outcome.value as FakeFirmwareConnection, attempts);
      return outcome;
    };
  }
  const states: R1DfuState[] = [];
  const logs: R1DfuLogEvent[] = [];
  const transfer = new R1DfuTransfer({
    transport,
    provisioner,
    timing: { ...FAST_TIMING, ...options.timing },
    onState: (state) => states.push(state),
    onLog: (event) => logs.push(event),
  });
  cleanups.push(() => transfer.dispose());
  return { fixture, cache, device, transport, transfer, states, logs };
}

function controlOps(device: FakeR1DfuDevice): number[] {
  return device.controlWrites.map((write) => write.payload[0]!);
}

function dataCreates(device: FakeR1DfuDevice): Array<{ readonly size: number }> {
  return device.controlWrites
    .filter((write) => write.payload[0] === R1DfuProto.Op.CREATE && write.payload[1] === 2)
    .map((write) => ({ size: new DataView(write.payload.buffer, write.payload.byteOffset + 2, 4).getUint32(0, true) }));
}

describe('R1DfuTransfer happy path and protocol details', () => {
  it('enters buttonless bootloader, transfers signed init and app objects, and completes', async () => {
    const { fixture, device, transport, transfer, states, logs } = setup({
      device: { expectedFirmwareSize: 100 },
    });
    expect(fixture.r1.bin.length).toBe(100);
    await transfer.start(R1_DEVICE);
    const state = transfer.currentState;
    expect(state.status).toBe('completed');
    expect(state.progress).toBe(100);
    expect(state.error).toBeNull();
    expect(state.version).toBe(R1DfuProto.VERSION);
    expect(state.bytesSent).toBe(100);
    expect(state.bytesTotal).toBe(100);
    expect(state.maxObjectSize).toBe(4096);

    expect(transport.connectCalls).toHaveLength(2);
    const [probe, dfu] = transport.connections;
    expect(probe?.connected).toBe(false);
    expect(probe?.subscribed).toContain(R1DfuProto.DFU_BUTTONLESS);
    expect(probe?.writes).toHaveLength(1);
    expect(probe?.writes[0]?.withResponse).toBe(true);
    expect(probe?.writes[0]?.characteristic).toBe(R1DfuProto.DFU_BUTTONLESS);
    expect(device.buttonlessWrites).toHaveLength(1);
    expect(device.buttonlessWrites[0]?.data).toEqual(R1DfuProto.enterBootloaderPayload());
    expect(dfu?.subscribed).toContain(R1DfuProto.DFU_CONTROL);
    expect(dfu?.mtu).toBe(23);
    expect(dfu?.connected).toBe(false);

    expect(device.initValidated).toBe(true);
    expect(device.committedInit).toEqual(fixture.r1.dat);
    expect(device.committedFirmware).toEqual(fixture.r1.bin);
    expect(device.completed).toBe(true);
    const ops = controlOps(device);
    expect(ops.slice(0, 7)).toEqual([
      R1DfuProto.Op.SET_PRN,
      R1DfuProto.Op.SELECT,
      R1DfuProto.Op.CREATE,
      R1DfuProto.Op.CALC_CRC,
      R1DfuProto.Op.EXECUTE,
      R1DfuProto.Op.SET_PRN,
      R1DfuProto.Op.SELECT,
    ]);
    expect(ops).toContain(R1DfuProto.Op.CREATE);
    expect(ops.filter((op) => op === R1DfuProto.Op.EXECUTE)).toHaveLength(2);
    expect(device.controlWrites.every((write) => write.withResponse)).toBe(true);
    expect(device.packetWrites.every((write) => !write.withResponse)).toBe(true);
    expect(device.packetWrites.every((write) => write.data.length <= 20)).toBe(true);
    const expectedPacketWrites = Math.ceil(fixture.r1.dat.length / 20) + Math.ceil(fixture.r1.bin.length / 20);
    expect(device.packetWrites).toHaveLength(expectedPacketWrites);
    expect(states.some((entry) => entry.status === 'connecting')).toBe(true);
    expect(states.some((entry) => entry.status === 'transferring')).toBe(true);
    expect(states.filter((entry) => entry.progress < 100).every((entry) => entry.progress <= 99)).toBe(true);
    expect(logs.some((event) => event.label === 'R1_DFU_BUTTONLESS')).toBe(true);
    expect(logs.some((event) => event.label === 'R1_DFU_COMPLETE')).toBe(true);
    expect(logs.some((event) => event.label === 'R1_DFU_FAILED')).toBe(false);
  });

  it('fragments a 310-byte app image into 20-byte packets and checks PRN receipts every 12 packets', async () => {
    const bin = bytes(310);
    const fixture = buildTestFirmwareFixture({ r1Bin: bin });
    const { device, transfer } = setup({
      fixture,
      device: { expectedFirmwareSize: bin.length },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('completed');
    expect(transfer.currentState.bytesSent).toBe(310);
    expect(device.completed).toBe(true);
    expect(device.committedFirmware).toEqual(bin);
    const appPackets = device.packetWrites.slice(Math.ceil(fixture.r1.dat.length / 20));
    expect(appPackets).toHaveLength(16);
    expect(appPackets.slice(0, 15).every((write) => write.data.length === 20)).toBe(true);
    expect(appPackets[15]?.data.length).toBe(10);
    expect(appPackets.every((write) => !write.withResponse)).toBe(true);
    const prnReceipts = device.responses.filter(
      (response) => response.op === R1DfuProto.Op.CALC_CRC && response.payload.length === 8,
    );
    expect(prnReceipts.length).toBeGreaterThanOrEqual(2); // at least one PRN receipt + final object CRC
    const setPrnWrites = device.controlWrites.filter((write) => write.payload[0] === R1DfuProto.Op.SET_PRN);
    expect(setPrnWrites.map((write) => write.payload[1]! | (write.payload[2]! << 8))).toEqual([0, 12]);
  });

  it('falls back to bootloader mode when buttonless characteristic is unavailable', async () => {
    const { device, transfer, transport, logs } = setup({
      device: { hasButtonless: false },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('completed');
    expect(transport.connectCalls).toHaveLength(2);
    expect(device.buttonlessWrites).toHaveLength(0);
    expect(logs.some((event) => event.label === 'R1_DFU_BOOTLOADER_MODE')).toBe(true);
    expect(device.completed).toBe(false); // expectedFirmwareSize was not set in this test
    expect(device.committedFirmware).toHaveLength(100);
  });

  it('treats a ring without the buttonless profile as already in its bootloader', async () => {
    const { device, transfer, transport, logs, fixture } = setup({
      device: { expectedFirmwareSize: 100 },
      connectionFailure: (attempt) => (
        attempt === 1
          ? { code: 'service_not_found', message: 'Required service not found: FE59', retryable: false }
          : null
      ),
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('completed');
    expect(transport.connectProfiles).toEqual(['r1_dfu_buttonless', 'r1_dfu_bootloader']);
    expect(device.buttonlessWrites).toHaveLength(0);
    expect(logs.some((event) => event.label === 'R1_DFU_BOOTLOADER_MODE')).toBe(true);
    expect(device.committedFirmware).toEqual(fixture.r1.bin);
  });

  it('enables buttonless indications before writing ENTER_BOOTLOADER', async () => {
    const { device, transfer, transport } = setup({ device: { expectedFirmwareSize: 100 } });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('completed');
    // The fake rejects a buttonless write without indications with ATT 0xFD, as hardware does.
    expect(transport.connections[0]?.subscribed).toEqual([R1DfuProto.DFU_BUTTONLESS]);
    expect(device.buttonlessWrites).toHaveLength(1);
  });

  it('fails at the probe when the ring cannot be reached instead of assuming its bootloader', async () => {
    const { device, transfer, transport, logs } = setup({
      connectionFailure: { code: 'connect_timeout', message: 'BLE connect timed out', retryable: true },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('failed');
    expect(transfer.currentState.error?.code).toBe('connect_timeout');
    expect(transport.connectProfiles).toEqual(['r1_dfu_buttonless']);
    expect(logs.some((event) => event.label === 'R1_DFU_BOOTLOADER_MODE')).toBe(false);
    expect(device.controlWrites).toHaveLength(0);
  });

  it('fails when buttonless indications cannot be enabled on a ring in application mode', async () => {
    const { device, transfer, transport } = setup({
      transportOverride: (connection, attempt) => {
        if (attempt === 1) connection.failedSubscribes.add(R1DfuProto.DFU_BUTTONLESS.toLowerCase());
      },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('failed');
    expect(transfer.currentState.error?.code).toBe('characteristic_not_available');
    expect(transport.connectProfiles).toEqual(['r1_dfu_buttonless']);
    expect(transport.connections[0]?.connected).toBe(false);
    expect(device.buttonlessWrites).toHaveLength(0);
  });

  it('proceeds after a buttonless disconnect timeout and disconnects the probe connection', async () => {
    const { device, transfer, transport, logs, fixture } = setup({
      device: { buttonlessDisconnect: false, expectedFirmwareSize: 100 },
      timing: { buttonlessDisconnectTimeoutMs: 15 },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('completed');
    expect(logs.some((event) => event.label === 'R1_DFU_BUTTONLESS_NO_DISCONNECT')).toBe(true);
    expect(transport.connections[0]?.connected).toBe(false);
    expect(device.committedFirmware).toEqual(fixture.r1.bin);
  });
});

describe('R1DfuTransfer resume and CRC validation', () => {
  it('resumes a partial init and partial app object, rewinding to the last object boundary on CRC mismatch', async () => {
    const bin = bytes(512);
    const fixture = buildTestFirmwareFixture({ r1Bin: bin });
    const corruptedPartial = bin.slice(256, 300);
    corruptedPartial[0] = corruptedPartial[0]! ^ 0xff;
    const { device, transfer, logs, transport } = setup({
      fixture,
      device: { maxSize: 256, expectedFirmwareSize: bin.length },
      seed: {
        committedInit: fixture.r1.dat,
        initValidated: true,
        committedFirmware: bin.slice(0, 256),
        objectType: 2,
        objectDeclaredSize: 256,
        objectData: corruptedPartial,
      },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.error).toBeNull();
    expect(transfer.currentState.status).toBe('completed');
    expect(device.committedFirmware).toEqual(bin);
    expect(device.completed).toBe(true);
    expect(logs.some((event) => event.label === 'R1_DFU_INIT_RESUME')).toBe(true);
    expect(logs.some((event) => event.label === 'R1_DFU_REWIND')).toBe(true);
    expect(dataCreates(device)).toEqual([{ size: 256 }]);
    // Init not rewritten; app restarted at object boundary 256 and sent 256..511 only.
    expect(device.packetWrites).toHaveLength(Math.ceil(256 / 20));
    expect(transport.connectCalls).toHaveLength(2);
  });

  it('resumes at an exact object boundary by re-executing and continuing with the next object', async () => {
    const bin = bytes(512);
    const fixture = buildTestFirmwareFixture({ r1Bin: bin });
    const { device, transfer, logs } = setup({
      fixture,
      device: { maxSize: 256, expectedFirmwareSize: bin.length },
      seed: {
        committedInit: fixture.r1.dat,
        initValidated: true,
        committedFirmware: bin.slice(0, 256),
      },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.error).toBeNull();
    expect(transfer.currentState.status).toBe('completed');
    expect(logs.some((event) => event.label === 'R1_DFU_RESUME')).toBe(true);
    expect(dataCreates(device)).toEqual([{ size: 256 }]);
    expect(device.packetWrites).toHaveLength(Math.ceil(256 / 20));
    expect(device.committedFirmware).toEqual(bin);
  });

  it('resumes a mid-object partial app object at the same boundary and commits it', async () => {
    const bin = bytes(100);
    const fixture = buildTestFirmwareFixture({ r1Bin: bin });
    const { device, transfer, logs } = setup({
      fixture,
      device: { maxSize: 4096, expectedFirmwareSize: bin.length },
      seed: {
        committedInit: fixture.r1.dat,
        initValidated: true,
        objectType: 2,
        objectDeclaredSize: 100,
        objectData: bin.slice(0, 40),
      },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.error).toBeNull();
    expect(transfer.currentState.status).toBe('completed');
    expect(logs.some((event) => event.label === 'R1_DFU_RESUME')).toBe(true);
    expect(dataCreates(device)).toEqual([]);
    expect(device.packetWrites).toHaveLength(3); // remaining 60 bytes = 3 packets
    expect(device.committedFirmware).toEqual(bin);
  });

  it('re-executes when the app image is already fully committed', async () => {
    const bin = bytes(256);
    const fixture = buildTestFirmwareFixture({ r1Bin: bin });
    const { device, transfer, logs } = setup({
      fixture,
      device: { maxSize: 256, expectedFirmwareSize: bin.length },
      seed: {
        committedInit: fixture.r1.dat,
        initValidated: true,
        committedFirmware: bin,
      },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('completed');
    expect(transfer.currentState.bytesSent).toBe(256);
    expect(logs.some((event) => event.label === 'R1_DFU_RESUME' && event.summary.includes('already complete'))).toBe(true);
    expect(device.packetWrites).toHaveLength(0);
    expect(dataCreates(device)).toHaveLength(0);
    expect(device.controlWrites.some((write) => write.payload[0] === R1DfuProto.Op.EXECUTE)).toBe(true);
  });

  it('rejects an init resume offset beyond the init packet length', async () => {
    const fixture = buildTestFirmwareFixture();
    const { device, transfer, logs } = setup({
      fixture,
      device: { maxSize: 4096 },
      seed: {
        committedInit: new Uint8Array(fixture.r1.dat.length + 5),
        initValidated: true,
      },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('failed');
    expect(transfer.currentState.error?.code).toBe('r1_dfu_offset_invalid');
    expect(device.packetWrites).toHaveLength(0);
    expect(logs.some((event) => event.label === 'R1_DFU_FAILED')).toBe(true);
  });

  it('retries an app object after a PRN receipt mismatch without committing it', async () => {
    const bin = bytes(310);
    const fixture = buildTestFirmwareFixture({ r1Bin: bin });
    const { device, transfer, logs } = setup({
      fixture,
      device: { prnFailures: 1, expectedFirmwareSize: bin.length },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('completed');
    expect(logs.some((event) => event.label === 'R1_DFU_OBJECT_RETRY')).toBe(true);
    expect(dataCreates(device)).toEqual([{ size: 310 }, { size: 310 }]);
    expect(device.committedFirmware).toEqual(bin);
  });

  it('retries an app object after CALC_CRC mismatch and succeeds on the second attempt', async () => {
    const bin = bytes(310);
    const fixture = buildTestFirmwareFixture({ r1Bin: bin });
    const { device, transfer, logs } = setup({
      fixture,
      device: { dataCrcFailures: 1, expectedFirmwareSize: bin.length },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('completed');
    expect(logs.some((event) => event.label === 'R1_DFU_OBJECT_RETRY')).toBe(true);
    expect(dataCreates(device)).toEqual([{ size: 310 }, { size: 310 }]);
    expect(device.committedFirmware).toEqual(bin);
  });

  it('fails on an init CRC mismatch without executing or committing the init object', async () => {
    const { device, transfer, logs } = setup({
      device: { crcFailures: 1 },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('failed');
    expect(transfer.currentState.error?.code).toBe('r1_dfu_crc_mismatch');
    expect(device.initValidated).toBe(false);
    expect(device.committedInit).toHaveLength(0);
    expect(device.committedFirmware).toHaveLength(0);
    expect(controlOps(device)).not.toContain(R1DfuProto.Op.EXECUTE);
    expect(logs.some((event) => event.label === 'R1_DFU_FAILED')).toBe(true);
  });

  it('exhausts object attempts on repeated PRN failures without reporting completion or flashing', async () => {
    const bin = bytes(310);
    const fixture = buildTestFirmwareFixture({ r1Bin: bin });
    const { device, transfer, logs } = setup({
      fixture,
      device: { prnFailures: 99, expectedFirmwareSize: bin.length },
    });
    await transfer.start(R1_DEVICE);
    const state = transfer.currentState;
    expect(state.status).toBe('failed');
    expect(state.error?.code).toBe('r1_dfu_crc_mismatch');
    expect(state.progress).toBeLessThan(100);
    expect(logs.filter((event) => event.label === 'R1_DFU_OBJECT_RETRY')).toHaveLength(3);
    expect(dataCreates(device)).toHaveLength(3);
    expect(device.committedFirmware).toHaveLength(0);
    expect(device.completed).toBe(false);
    expect(device.responses.filter((response) => response.op === R1DfuProto.Op.EXECUTE && response.status === 1))
      .toHaveLength(1); // only the init object was executed
  });
});

describe('R1DfuTransfer invalid input, security errors, timeout, and cancellation', () => {
  it('rejects corrupt cached packages before opening BLE', async () => {
    const { transport, transfer, cache } = setup({ corruptCache: true });
    await transfer.start(R1_DEVICE);
    expect(cache.r1Reads).toHaveLength(1);
    expect(transport.connectCalls).toHaveLength(0);
    expect(transfer.currentState.status).toBe('failed');
    expect(transfer.currentState.error?.code).toBe('r1_pin_mismatch');
  });

  it('rejects non-R1 targets and unsupported transport capabilities before DFU traffic', async () => {
    const wrong = setup();
    await wrong.transfer.start(TEST_DEVICES[0]!);
    expect(wrong.transport.connectCalls).toHaveLength(0);
    expect(wrong.transfer.currentState.error?.code).toBe('wrong_r1_device');

    const unsupported = setup({
      capabilities: { ...TEST_CAPABILITIES, r1Dfu: false },
    });
    await unsupported.transfer.start(R1_DEVICE);
    expect(unsupported.transfer.currentState.error?.code).toBe('r1_dfu_unsupported');
    expect(unsupported.device.controlWrites).toHaveLength(0);
    expect(unsupported.transport.connections[0]?.connected).toBe(false);

    const wrongRole = setup();
    wrongRole.transport.connectHandler = (_device, generation) => {
      const connection = new FakeFirmwareConnection({ role: 'g2_r', generation });
      wrongRole.transport.connections.push(connection);
      return { ok: true, value: connection };
    };
    await wrongRole.transfer.start(R1_DEVICE);
    expect(wrongRole.transfer.currentState.error?.code).toBe('wrong_r1_device');
    expect(wrongRole.transport.connections[0]?.connected).toBe(false);
  });

  it('falls back to 4096-byte data objects when SELECT(DATA) reports max size 0', async () => {
    const bin = bytes(5000);
    const fixture = buildTestFirmwareFixture({ r1Bin: bin });
    const { device, transfer } = setup({
      fixture,
      device: { dataSelectMaxSize: 0, expectedFirmwareSize: bin.length },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.error).toBeNull();
    expect(transfer.currentState.status).toBe('completed');
    expect(dataCreates(device)).toEqual([{ size: 4096 }, { size: 904 }]);
    expect(device.committedFirmware).toEqual(bin);
  });

  it('rejects a DFU max object size smaller than the init packet and invalid max size', async () => {
    const small = setup({ device: { maxSize: 4 } });
    await small.transfer.start(R1_DEVICE);
    expect(small.transfer.currentState.status).toBe('failed');
    expect(small.transfer.currentState.error?.code).toBe('r1_dfu_max_size');
    expect(small.device.packetWrites).toHaveLength(0);
    expect(small.device.initValidated).toBe(false);

    const zero = setup({ device: { maxSize: 0 } });
    await zero.transfer.start(R1_DEVICE);
    expect(zero.transfer.currentState.status).toBe('failed');
    expect(zero.transfer.currentState.error?.code).toBe('r1_dfu_max_size');
    expect(zero.device.initValidated).toBe(false);
  });

  it('surfaces OS bond/security failures with actionable pairing guidance', async () => {
    const connectSecurity = setup({
      connectionFailure: (attempt) => (
        attempt === 1
          ? { code: 'r1_bond_required', message: 'bond required for encrypted DFU', retryable: false }
          : null
      ),
    });
    await connectSecurity.transfer.start(R1_DEVICE);
    expect(connectSecurity.transfer.currentState.status).toBe('failed');
    expect(connectSecurity.transfer.currentState.error?.code).toBe('r1_bond_required');
    expect(connectSecurity.transfer.currentState.error?.message).toContain('OS-bonded/encrypted');

    const writeSecurity = setup({
      transportOverride: (connection, attempt) => {
        if (attempt === 1) {
          connection.writeFailure = {
            code: 'ble_auth_required',
            message: 'authentication required',
            retryable: false,
          };
        }
      },
    });
    await writeSecurity.transfer.start(R1_DEVICE);
    expect(writeSecurity.transfer.currentState.status).toBe('failed');
    expect(writeSecurity.transfer.currentState.error?.code).toBe('ble_auth_required');
    expect(writeSecurity.transfer.currentState.error?.message).toContain('Pair and bond R1');
    expect(writeSecurity.transport.connectCalls).toHaveLength(1);
    expect(writeSecurity.transport.connections[0]?.connected).toBe(false);
  });

  it('fails on a DFU response timeout and disconnects', async () => {
    const { transfer, device, transport, logs } = setup({
      device: { hangOps: [R1DfuProto.Op.SELECT] },
      timing: { responseTimeoutMs: 30 },
    });
    await transfer.start(R1_DEVICE);
    expect(transfer.currentState.status).toBe('failed');
    expect(transfer.currentState.error?.code).toBe('r1_dfu_timeout');
    expect(transfer.currentState.error?.message).toContain('response timeout');
    expect(device.initValidated).toBe(false);
    expect(transport.connections[1]?.connected).toBe(false);
    expect(logs.some((event) => event.label === 'R1_DFU_FAILED')).toBe(true);
  });

  it('cancels an in-flight DFU response wait, disconnects, and stops writing', async () => {
    const { transfer, device, transport } = setup({
      device: { hangOps: [R1DfuProto.Op.SELECT] },
      timing: { responseTimeoutMs: 1_000 },
    });
    const run = transfer.start(R1_DEVICE);
    await waitFor(() => device.controlWrites.length > 0);
    const connection = transport.connections[1]!;
    const writesAtCancel = connection.writes.length;
    await transfer.cancel();
    await run;
    expect(transfer.currentState.status).toBe('cancelled');
    expect(transfer.currentState.error).toBeNull();
    expect(connection.connected).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(connection.writes.length).toBe(writesAtCancel);
  });

  it('dispose cancels an active DFU transfer, reports busy concurrently, and fails connect errors', async () => {
    const active = setup({
      device: { hangOps: [R1DfuProto.Op.SELECT] },
      timing: { responseTimeoutMs: 1_000 },
    });
    const run = active.transfer.start(R1_DEVICE);
    await waitFor(() => active.device.controlWrites.length > 0);
    await expect(active.transfer.start(R1_DEVICE)).rejects.toBeInstanceOf(R1DfuError);
    await active.transfer.dispose();
    await run;
    expect(active.transfer.currentState.status).toBe('cancelled');
    expect(active.transport.connections[1]?.connected).toBe(false);

    const failedConnect = setup({
      connectionFailure: { code: 'service_not_found', message: 'DFU service missing', retryable: false },
    });
    await failedConnect.transfer.start(R1_DEVICE);
    expect(failedConnect.transfer.currentState.status).toBe('failed');
    expect(failedConnect.transfer.currentState.error?.message).toContain('DFU service missing');
    expect(failedConnect.transport.connectProfiles).toEqual(['r1_dfu_buttonless', 'r1_dfu_bootloader']);
  });
});
