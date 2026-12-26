import { afterEach, describe, expect, it } from 'vitest';
import { G2OtaProto } from '@hyperlapse122/odd-realities-protocol';

import {
  DEFAULT_G2_OTA_TIMING,
  G2OtaError,
  G2OtaTransfer,
  type G2OtaLogEvent,
  type G2OtaTiming,
} from '../../../src/features/health/firmware/g2-ota';
import type { G2OtaState } from '../../../src/features/health/firmware/types';
import type { AppError, ScannedDevice, TransportCapabilities } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  FakeG2OtaDevice,
  TEST_DEVICES,
  TEST_CAPABILITIES,
  createG2OtaTransport,
  type FakeG2OtaOptions,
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

const FAST_TIMING: G2OtaTiming = {
  ...DEFAULT_G2_OTA_TIMING,
  settleMs: 1,
  heartbeatIntervalMs: 100_000,
  beginTimeoutMs: 40,
  controlTimeoutMs: 40,
  blockTimeoutMs: 30,
  rebootWaitMs: 5,
  nakRetryDelayMs: 1,
  ackTimeoutMs: 40,
};

function setup(options: {
  readonly fixture?: TestFirmwareFixture;
  readonly device?: FakeG2OtaOptions;
  readonly timing?: Partial<G2OtaTiming>;
  readonly transport?: {
    readonly mtu?: number;
    readonly mtuLimit?: number;
    readonly capabilities?: TransportCapabilities;
    readonly connectionFailure?: AppError;
  };
  readonly corruptCache?: boolean;
  readonly side?: 'LEFT' | 'RIGHT';
  readonly deviceOverride?: ScannedDevice;
} = {}) {
  const fixture = options.fixture ?? buildTestFirmwareFixture();
  const cache = new FakeFirmwareCache(fixture);
  if (options.corruptCache === true) {
    const corrupt = fixture.g2.bytes.slice();
    corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 0xff;
    cache.g2Bytes = corrupt;
  }
  const verifier = new PinnedFirmwareVerifier(fixture.pins);
  const provisioner = new FirmwareProvisioner({ cache, verifier });
  const side = options.side ?? 'RIGHT';
  const device = new FakeG2OtaDevice(options.device ?? {});
  const transport = createG2OtaTransport(device, side, {
    ...(options.transport?.mtu !== undefined ? { mtu: options.transport.mtu } : {}),
    ...(options.transport?.mtuLimit !== undefined ? { mtuLimit: options.transport.mtuLimit } : {}),
    ...(options.transport?.capabilities !== undefined ? { capabilities: options.transport.capabilities } : {}),
    ...(options.transport?.connectionFailure !== undefined
      ? { connectionFailure: options.transport.connectionFailure }
      : {}),
  });
  const states: G2OtaState[] = [];
  const logs: G2OtaLogEvent[] = [];
  const transfer = new G2OtaTransfer({
    transport,
    provisioner,
    timing: { ...FAST_TIMING, ...options.timing },
    onState: (state) => states.push(state),
    onLog: (event) => logs.push(event),
  });
  cleanups.push(() => transfer.dispose());
  const target = options.deviceOverride
    ?? TEST_DEVICES.find((candidate) => candidate.role === (side === 'LEFT' ? 'g2_l' : 'g2_r'))!;
  return { fixture, cache, device, transport, transfer, states, logs, target, side };
}

describe('G2OtaTransfer protocol state machine', () => {
  it('uses an offered block batch while preserving control writes and ACK handling', async () => {
    const { transfer, transport, target, side } = setup();
    const original = transport.connectHandler;
    const batches: number[] = [];
    transport.connectHandler = async (device, generation, profile) => {
      const result = await original(device, generation, profile);
      if (result.ok) Object.assign(result.value, {
        writeOtaBlock: async (characteristic: string, frames: readonly Uint8Array[]) => {
          batches.push(frames.length);
          for (const frame of frames) {
            const outcome = await result.value.write(characteristic, frame, false);
            if (!outcome.ok) return outcome;
          }
          return { ok: true, value: undefined } as const;
        },
      });
      return result;
    };
    await transfer.start(side, target);
    expect(transfer.currentState.status).toBe('completed');
    expect(batches.length).toBeGreaterThan(0);
    expect(batches.every((count) => count >= 2)).toBe(true);
  });

  it('validates pins before BLE and transfers BEGIN/file_check/blocks/END in order', async () => {
    const { fixture, device, transport, transfer, states, logs, target, side } = setup();
    await transfer.start(side, target);
    const state = transfer.currentState;
    expect(state.status).toBe('completed');
    expect(state.progress).toBe(100);
    expect(state.error).toBeNull();
    expect(transport.connectProfiles).toEqual(['g2_ota']);
    const connection = transport.connections[0]!;
    expect(connection.subscribed).toEqual([G2OtaProto.DATA_NOTIFY, G2OtaProto.CTRL_NOTIFY]);
    expect(connection.mtu).toBe(247);
    expect(connection.writes.every((write) => write.withResponse === false)).toBe(true);
    expect(connection.writes.every((write) => write.characteristic === G2OtaProto.DATA_WRITE)).toBe(true);
    expect(device.events.some((event) => event.type === 'malformed')).toBe(false);
    expect(device.events.filter((event) => event.type === 'begin')).toHaveLength(1);
    const fileChecks = device.events.filter((event) => event.type === 'fileCheck');
    expect(fileChecks).toHaveLength(6);
    expect(fileChecks.map((event) => event.header)).toEqual(
      fixture.g2.bundle.components.map((component) => component.header),
    );
    const blocks = device.events.filter((event) => event.type === 'block');
    expect(blocks).toHaveLength(6);
    expect(blocks.map((event) => event.block)).toEqual(
      fixture.g2.bundle.components.map((component) => component.payload),
    );
    expect(device.events.filter((event) => event.type === 'blockMarker')).toHaveLength(6);
    expect(device.events.filter((event) => event.type === 'end')).toHaveLength(6);
    expect(states.some((entry) => entry.status === 'transferring')).toBe(true);
    expect(states.filter((entry) => entry.progress < 100).every((entry) => entry.progress <= 99)).toBe(true);
    expect(logs.some((event) => event.label === 'G2_OTA_COMPLETE')).toBe(true);
    expect(logs.some((event) => event.label === 'G2_OTA_FAILED')).toBe(false);
  });

  it('schedules rigid 232-byte fragments and splits payloads into 4096-byte blocks', async () => {
    const codecPayload = Uint8Array.from({ length: 5000 }, (_, index) => index & 0xff);
    const fixture = buildTestFirmwareFixture({ codecPayload });
    const { device, transport, transfer, target, side } = setup({ fixture });
    await transfer.start(side, target);
    expect(transfer.currentState.status).toBe('completed');
    const blocks = device.events.filter((event) => event.type === 'block');
    expect(blocks).toHaveLength(7); // 5000-byte codec -> 2 blocks, plus 5 components of 1 block
    expect(blocks[0]?.block?.length).toBe(4096);
    expect(blocks[1]?.block?.length).toBe(904);
    const firstSeq = blocks[0]?.seq;
    const connection = transport.connections[0]!;
    const dataFrames = connection.writes
      .filter((write) => write.characteristic === G2OtaProto.DATA_WRITE)
      .map((write) => write.data)
      .filter((frame) => frame[6] === G2OtaProto.SID_BLOCK && frame[2] === firstSeq);
    expect(dataFrames).toHaveLength(18);
    expect(dataFrames[0]?.[4]).toBe(18);
    expect(dataFrames[0]?.[5]).toBe(1);
    expect(dataFrames[0]?.[3]).toBe(232);
    expect(dataFrames[17]?.[5]).toBe(18);
    expect(dataFrames[17]?.[3]).toBe(154);
    expect(dataFrames.every((frame) => frame[0] === 0xaa && frame[1] === 0x21 && frame[7] === 0)).toBe(true);
  });

  it('retries BEGIN with a fresh connection and resets the sequence counter', async () => {
    const { device, transport, transfer, states, logs, target, side } = setup({
      device: { beginStatuses: [G2OtaProto.Status.FAIL, G2OtaProto.Status.SUCCESS] },
    });
    await transfer.start(side, target);
    expect(transfer.currentState.status).toBe('completed');
    expect(transport.connectCalls).toHaveLength(2);
    expect(transport.connections[0]?.connected).toBe(false);
    expect(transport.connections[1]?.connected).toBe(false);
    const begins = device.events.filter((event) => event.type === 'begin');
    expect(begins).toHaveLength(2);
    expect(begins[0]?.seq).toBe(1);
    expect(begins[1]?.seq).toBe(1);
    expect(logs.some((event) => event.label === 'G2_OTA_BEGIN_RETRY')).toBe(true);
    expect(states.some((entry) => entry.attempt === 2)).toBe(true);
  });

  it('starts again at BEGIN after the data link drops between components', async () => {
    const { device, transport, transfer, target, side } = setup({ timing: { settleMs: 20 } });
    const run = transfer.start(side, target);
    await waitFor(() => transport.connections.length > 0);
    const first = transport.connections[0]!;
    const write = first.write.bind(first);
    first.write = async (...args) => {
      if (device.events.some((event) => event.type === 'end')) {
        await first.disconnect();
      }
      return write(...args);
    };
    await run;

    expect(transfer.currentState.status).toBe('completed');
    expect(transport.connectProfiles).toEqual(['g2_ota', 'g2_ota']);
    expect(device.events.filter((event) => event.type === 'begin')).toHaveLength(2);
    expect(device.events.filter((event) => event.type === 'end')).toHaveLength(7);
  });

  it('resends a NAKed block with a fresh sequence without restarting the component', async () => {
    const { device, transfer, target, side, logs } = setup({
      device: {
        blockReplies: [G2OtaProto.Status.CRC_ERR, G2OtaProto.Status.SUCCESS],
      },
    });
    await transfer.start(side, target);
    expect(transfer.currentState.status).toBe('completed');
    expect(device.events.filter((event) => event.type === 'fileCheck')).toHaveLength(6);
    const blocks = device.events.filter((event) => event.type === 'block');
    expect(blocks).toHaveLength(7);
    expect(blocks[0]?.block).toEqual(blocks[1]?.block);
    expect(blocks[0]?.seq).not.toBe(blocks[1]?.seq);
    expect(logs.some((event) => event.label === 'G2_OTA_BLOCK_NAK')).toBe(true);
  });

  it('never resends a timed-out block and restarts the component from FILE_CHECK', async () => {
    const { device, transfer, target, side, logs } = setup({
      device: {
        blockReplies: ['drop', G2OtaProto.Status.SUCCESS],
      },
    });
    await transfer.start(side, target);
    expect(transfer.currentState.status).toBe('completed');
    const fileChecks = device.events.filter((event) => event.type === 'fileCheck');
    expect(fileChecks).toHaveLength(7);
    expect(fileChecks[0]?.header).toEqual(fileChecks[1]?.header);
    const blocks = device.events.filter((event) => event.type === 'block');
    expect(blocks).toHaveLength(7);
    const firstBlockIndex = device.events.findIndex((event) => event.type === 'block');
    const retryFileCheckIndex = device.events.findIndex(
      (event, index) => index > firstBlockIndex && event.type === 'fileCheck',
    );
    expect(retryFileCheckIndex).toBeGreaterThan(firstBlockIndex);
    expect(logs.some((event) => event.label === 'G2_OTA_COMPONENT_RETRY')).toBe(true);
  });

  it('fails after exhausting component attempts without reporting completion', async () => {
    const { device, transfer, target, side, logs } = setup({
      device: {
        blockReplies: ['drop', 'drop', 'drop'],
      },
    });
    await transfer.start(side, target);
    const state = transfer.currentState;
    expect(state.status).toBe('failed');
    expect(state.error?.code).toBe('component_failed');
    expect(state.error?.message).toContain('ACK timeout');
    expect(state.progress).toBeLessThan(100);
    expect(device.events.filter((event) => event.type === 'fileCheck')).toHaveLength(3);
    expect(device.events.filter((event) => event.type === 'end')).toHaveLength(0);
    expect(logs.some((event) => event.label === 'G2_OTA_FAILED')).toBe(true);
  });

  it('allows END processing to outlast the ordinary control timeout', async () => {
    const { device, transfer, target, side } = setup({
      device: { endDelayMs: 60 },
      timing: { controlTimeoutMs: 40, endTimeoutMs: 500 },
    });
    await transfer.start(side, target);
    expect(transfer.currentState.status).toBe('completed');
    expect(device.events.filter((event) => event.type === 'end')).toHaveLength(6);
  });

  it('does not retransmit a component when END acknowledgement is missing', async () => {
    const { device, transfer, target, side } = setup({
      device: { endDelayMs: 'drop' },
      timing: { endTimeoutMs: 30 },
    });
    await transfer.start(side, target);
    expect(transfer.currentState.error?.code).toBe('ack_timeout');
    expect(device.events.filter((event) => event.type === 'fileCheck')).toHaveLength(1);
    expect(device.events.filter((event) => event.type === 'end')).toHaveLength(1);
  });

  it('waits for reboot on final SYS_RESTART END and then reports completion', async () => {
    const { transfer, states, target, side } = setup({
      device: {
        endStatuses: [
          G2OtaProto.Status.SUCCESS,
          G2OtaProto.Status.SUCCESS,
          G2OtaProto.Status.SUCCESS,
          G2OtaProto.Status.SUCCESS,
          G2OtaProto.Status.SUCCESS,
          G2OtaProto.Status.SYS_RESTART,
        ],
      },
    });
    await transfer.start(side, target);
    expect(states.some((entry) => entry.status === 'restarting')).toBe(true);
    expect(transfer.currentState.status).toBe('completed');
    expect(transfer.currentState.progress).toBe(100);
  });

  it('completes when the device sends an extra block ACK with another sequence', async () => {
    const { device, transfer, target, side } = setup({
      device: { staleBlockAckEvery: true },
    });
    await transfer.start(side, target);
    expect(device.events.some((event) => event.type === 'malformed')).toBe(false);
    expect(transfer.currentState.status).toBe('completed');
  });

  it('matches ACKs by opcode like Kotlin, since the sequence echo is unverified on hardware', async () => {
    const { device, transfer, target, side } = setup({ device: { ackSeqOffset: 7 } });
    await transfer.start(side, target);
    expect(device.events.some((event) => event.type === 'malformed')).toBe(false);
    expect(transfer.currentState.status).toBe('completed');
  });
});

describe('G2OtaTransfer invalid input, limits, cancellation, and heartbeat', () => {
  it('rejects a corrupt cached bundle before opening BLE', async () => {
    const { transport, transfer, target, side, cache } = setup({ corruptCache: true });
    await transfer.start(side, target);
    expect(cache.g2Reads).toHaveLength(1);
    expect(transport.connectCalls).toHaveLength(0);
    expect(transfer.currentState.status).toBe('failed');
    expect(transfer.currentState.error?.code).toBe('invalid_g2_bundle');
  });

  it('rejects the wrong side, unverifiable side names, and unsupported transports before OTA writes', async () => {
    const wrongSide = setup();
    await wrongSide.transfer.start('RIGHT', TEST_DEVICES[1]!);
    expect(wrongSide.transport.connectCalls).toHaveLength(0);
    expect(wrongSide.transfer.currentState.error?.code).toBe('wrong_g2_side');

    const unknownName = setup({
      deviceOverride: { id: 'g2_x', role: 'g2_r', name: 'Mystery Device', address: null, rssi: null },
    });
    await unknownName.transfer.start('RIGHT', unknownName.target);
    expect(unknownName.transport.connectCalls).toHaveLength(0);
    expect(unknownName.transfer.currentState.error?.code).toBe('g2_side_unverified');

    const unsupported = setup({
      transport: { capabilities: { ...TEST_CAPABILITIES, g2Ota: false } },
    });
    await unsupported.transfer.start(unsupported.side, unsupported.target);
    expect(unsupported.transfer.currentState.error?.code).toBe('g2_ota_unsupported');
    expect(unsupported.transport.connections[0]?.writes).toHaveLength(0);
  });

  it('rejects an MTU below 243 before sending any OTA frame', async () => {
    const { transport, device, transfer, target, side } = setup({
      transport: { mtuLimit: 200 },
    });
    await transfer.start(side, target);
    expect(transfer.currentState.status).toBe('failed');
    expect(transfer.currentState.error?.code).toBe('g2_ota_mtu_low');
    expect(transport.connectCalls).toHaveLength(1);
    expect(device.events).toHaveLength(0);
    expect(transport.connections[0]?.writes).toHaveLength(0);
  });

  it('cancels an in-flight ACK wait, disconnects, and stops writing', async () => {
    const { transport, transfer, target, side, device } = setup({
      device: { blockReplies: ['drop', 'drop', 'drop'] },
      timing: { blockTimeoutMs: 1_000 },
    });
    const run = transfer.start(side, target);
    await waitFor(() => device.events.some((event) => event.type === 'block'));
    const connection = transport.connections[0]!;
    const writesAtCancel = connection.writes.length;
    await transfer.cancel();
    await run;
    expect(transfer.currentState.status).toBe('cancelled');
    expect(transfer.currentState.error).toBeNull();
    expect(connection.connected).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(connection.writes.length).toBe(writesAtCancel);
  });

  it('dispose cancels an active transfer and awaits cleanup', async () => {
    const { device, transport, transfer, target, side } = setup({
      device: { blockReplies: ['drop', 'drop', 'drop'] },
      timing: { blockTimeoutMs: 1_000 },
    });
    const run = transfer.start(side, target);
    await waitFor(() => device.events.some((event) => event.type === 'block'));
    await transfer.dispose();
    await run;
    expect(transfer.currentState.status).toBe('cancelled');
    expect(transport.connections[0]?.connected).toBe(false);
  });

  it('sends heartbeats on the control channel during transfer and clears the timer on completion', async () => {
    const { device, transport, transfer, target, side } = setup({
      device: { blockReplies: ['drop', 0] },
      timing: { heartbeatIntervalMs: 5, blockTimeoutMs: 20 },
    });
    await transfer.start(side, target);
    expect(transfer.currentState.status).toBe('completed');
    const connection = transport.connections[0]!;
    expect(device.events.some((event) => event.type === 'heartbeat')).toBe(true);
    expect(
      connection.writes
        .filter((write) => write.characteristic === G2OtaProto.CTRL_WRITE)
        .every((write) => write.withResponse === false),
    ).toBe(true);
    const heartbeatCount = device.events.filter((event) => event.type === 'heartbeat').length;
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(device.events.filter((event) => event.type === 'heartbeat').length).toBe(heartbeatCount);
  });

  it('reports busy when started twice concurrently', async () => {
    const { device, transfer, target, side } = setup({
      device: { blockReplies: ['drop', 0] },
      timing: { blockTimeoutMs: 20 },
    });
    const first = transfer.start(side, target);
    await waitFor(() => device.events.length > 0);
    await expect(transfer.start(side, target)).rejects.toBeInstanceOf(G2OtaError);
    await first;
    expect(transfer.currentState.status).toBe('completed');
  });

  it('fails cleanly on connection errors', async () => {
    const { transport, transfer, target, side } = setup({
      transport: {
        connectionFailure: { code: 'g2_ota_unavailable', message: 'G2 OTA service missing', retryable: false },
      },
      timing: { beginAttempts: 2 },
    });
    await transfer.start(side, target);
    expect(transfer.currentState.status).toBe('failed');
    expect(transfer.currentState.error?.message).toContain('G2 OTA service missing');
    expect(transport.connectCalls).toHaveLength(2);
  });
});
