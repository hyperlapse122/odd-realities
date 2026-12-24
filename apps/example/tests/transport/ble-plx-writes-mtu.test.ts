import { afterEach, describe, expect, it } from 'vitest';

import {
  BlePlxTransport,
  isMacAddress,
  BLE_PLX_UUIDS,
  encodeBase64,
  type GattConnection,
} from '@hyperlapse122/odd-realities-react-native/transport';
import {
  FakeBleManager,
  FakePlatform,
  createDeferred,
  flushAsync,
  g2Device,
  g2LeftDevice,
  g2Services,
  r1Device,
  r1Services,
} from './fakes';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) await cleanup();
  }
});

function setup(config?: ConstructorParameters<typeof BlePlxTransport>[0]['config']): {
  manager: FakeBleManager;
  transport: BlePlxTransport;
} {
  const manager = new FakeBleManager();
  const transport = new BlePlxTransport({
    manager,
    platform: new FakePlatform(),
    config,
  });
  cleanups.push(async () => {
    await transport.dispose();
  });
  return { manager, transport };
}

async function connectG2(
  manager: FakeBleManager,
  transport: BlePlxTransport,
  options: { left?: boolean } = {},
): Promise<GattConnection> {
  const device = options.left === true ? g2LeftDevice() : g2Device();
  manager.setDevice(device.id, g2Services());
  const outcome = await transport.connect(device, new AbortController().signal);
  if (!outcome.ok) throw new Error(`connect failed: ${outcome.error.code}`);
  return outcome.value;
}

describe('serialized bounded per-link writes', () => {
  it('serializes writes in order and rejects overflow with write_backpressure', async () => {
    const { manager, transport } = setup({ writeQueueLimit: 2 });
    const connection = await connectG2(manager, transport);
    const deferredWrites: Array<ReturnType<typeof createDeferred<unknown>>> = [];
    manager.writeHandler = () => {
      const deferred = createDeferred<unknown>();
      deferredWrites.push(deferred);
      return deferred.promise;
    };

    const first = connection.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(1));
    await flushAsync();
    const second = connection.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(2));
    const third = connection.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(3));
    const fourth = await connection.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(4));
    expect(fourth.ok).toBe(false);
    if (!fourth.ok) {
      expect(fourth.error.code).toBe('write_backpressure');
      expect(fourth.error.retryable).toBe(true);
    }
    expect(manager.writeCalls).toHaveLength(1);
    expect(deferredWrites).toHaveLength(1);
    expect(manager.writeCalls[0]?.base64).toBe(encodeBase64(Uint8Array.of(1)));

    deferredWrites[0]?.resolve(undefined);
    await flushAsync();
    expect(manager.writeCalls).toHaveLength(2);
    expect(manager.writeCalls[1]?.base64).toBe(encodeBase64(Uint8Array.of(2)));
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(third).toBeDefined();

    deferredWrites[1]?.resolve(undefined);
    await flushAsync();
    expect(manager.writeCalls).toHaveLength(3);
    expect(manager.writeCalls[2]?.base64).toBe(encodeBase64(Uint8Array.of(3)));
    deferredWrites[2]?.resolve(undefined);
    expect(await first).toEqual({ ok: true, value: undefined });
    expect(await second).toEqual({ ok: true, value: undefined });
    expect(await third).toEqual({ ok: true, value: undefined });

    manager.writeHandler = undefined;
    const withResponse = await connection.write(
      BLE_PLX_UUIDS.g2Write,
      Uint8Array.of(7),
      true,
    );
    expect(withResponse.ok).toBe(true);
    expect(manager.writeCalls[3]?.withResponse).toBe(true);
    await connection.disconnect();
  });

  it('rejects writes larger than the negotiated ATT payload with write_too_large', async () => {
    const { manager, transport } = setup();
    const connection = await connectG2(manager, transport);
    expect(connection.mtu).toBe(247);
    const tooLarge = await connection.write(
      BLE_PLX_UUIDS.g2Write,
      new Uint8Array(245),
    );
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.error.code).toBe('write_too_large');
    const maxPayload = await connection.write(
      BLE_PLX_UUIDS.g2Write,
      new Uint8Array(244),
    );
    expect(maxPayload.ok).toBe(true);
    await connection.disconnect();
  });

  it('fails a timed-out write, disconnects the link, rejects queued writes, and cleans up monitors', async () => {
    const { manager, transport } = setup({ writeTimeoutMs: 20 });
    const connection = await connectG2(manager, transport, { left: true });
    const notifications: unknown[] = [];
    connection.onNotification((notification) => notifications.push(notification));
    const hanging = createDeferred<unknown>();
    manager.writeHandler = () => hanging.promise;
    const first = connection.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(1));
    const second = connection.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(2));
    const firstOutcome = await first;
    expect(firstOutcome.ok).toBe(false);
    if (!firstOutcome.ok) {
      expect(firstOutcome.error.code).toBe('write_timeout');
      expect(firstOutcome.error.retryable).toBe(true);
    }
    expect(connection.connected).toBe(false);
    expect(manager.cancelCalls).toEqual([g2LeftDevice().id]);
    expect(manager.monitorRecords.every((record) => record.subscription.removed === 1)).toBe(
      true,
    );
    expect(manager.disconnectRecords[0]?.subscription.removed).toBe(1);
    expect(manager.cancelTransactionCalls).toHaveLength(1);
    const secondOutcome = await second;
    expect(secondOutcome.ok).toBe(false);
    if (!secondOutcome.ok) expect(secondOutcome.error.code).toBe('write_timeout');

    hanging.resolve(undefined);
    await flushAsync();
    const record = manager.monitorRecords[0];
    record?.listener(null, {
      uuid: BLE_PLX_UUIDS.g2Notify,
      serviceUUID: BLE_PLX_UUIDS.g2Service,
      value: encodeBase64(Uint8Array.of(1)),
    });
    expect(notifications).toEqual([]);
  });

  it('reports write errors and continues with the next queued write', async () => {
    const { manager, transport } = setup();
    const connection = await connectG2(manager, transport);
    let callCount = 0;
    manager.writeHandler = async () => {
      callCount += 1;
      if (callCount === 1) throw new Error('transient write failure');
      return undefined;
    };
    const failed = await connection.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(1));
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe('write_failed');
    const succeeded = await connection.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(2));
    expect(succeeded.ok).toBe(true);
    expect(manager.writeCalls).toHaveLength(2);
    await connection.disconnect();
  });

  it('rejects writes and reads for unknown or abbreviated characteristics', async () => {
    const { manager, transport } = setup();
    const connection = await connectG2(manager, transport);
    const write = await connection.write('5401', Uint8Array.of(1));
    expect(write.ok).toBe(false);
    if (!write.ok) expect(write.error.code).toBe('unknown_characteristic');
    const read = await connection.read('5402');
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe('unknown_characteristic');
    expect(manager.writeCalls).toEqual([]);
    expect(manager.readCalls).toEqual([]);
    await connection.disconnect();
  });
});

describe('MTU request, timeout, and fallback', () => {
  it('uses the negotiated MTU and lets requestMtu update it', async () => {
    const { manager, transport } = setup();
    manager.mtuHandler = async ({ deviceId, mtu }) => ({ id: deviceId, mtu: mtu === 247 ? 185 : 300 });
    const connection = await connectG2(manager, transport);
    expect(connection.mtu).toBe(185);
    const updated = await connection.requestMtu(300);
    expect(updated).toEqual({ ok: true, value: 300 });
    expect(connection.mtu).toBe(300);
    const invalid = await connection.requestMtu(20);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.code).toBe('invalid_mtu');
    const fractional = await connection.requestMtu(100.5);
    expect(fractional.ok).toBe(false);
    if (!fractional.ok) expect(fractional.error.code).toBe('invalid_mtu');
    await connection.disconnect();
  });

  it('falls back to MTU 23 when negotiation times out and cancels the transaction', async () => {
    const { manager, transport } = setup({ mtuTimeoutMs: 20 });
    manager.mtuHandler = () => new Promise(() => {});
    const connection = await connectG2(manager, transport);
    expect(connection.mtu).toBe(23);
    expect(manager.cancelTransactionCalls).toHaveLength(1);
    expect(manager.mtuCalls[0]?.mtu).toBe(247);
    const payloadTooLarge = await connection.write(
      BLE_PLX_UUIDS.g2Write,
      new Uint8Array(21),
    );
    expect(payloadTooLarge.ok).toBe(false);
    if (!payloadTooLarge.ok) expect(payloadTooLarge.error.code).toBe('write_too_large');
    const maxPayload = await connection.write(
      BLE_PLX_UUIDS.g2Write,
      new Uint8Array(20),
    );
    expect(maxPayload.ok).toBe(true);
    await connection.disconnect();
  });

  it('falls back to MTU 23 when negotiation rejects', async () => {
    const { manager, transport } = setup();
    manager.mtuHandler = async () => {
      throw new Error('mtu rejected');
    };
    const connection = await connectG2(manager, transport);
    expect(connection.mtu).toBe(23);
    expect(connection.connected).toBe(true);
    await connection.disconnect();
  });

  it('returns mtu_timeout for a later requestMtu timeout while keeping the old MTU', async () => {
    const { manager, transport } = setup({ mtuTimeoutMs: 20 });
    const connection = await connectG2(manager, transport);
    expect(connection.mtu).toBe(247);
    manager.mtuHandler = () => new Promise(() => {});
    const outcome = await connection.requestMtu(300);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe('mtu_timeout');
      expect(outcome.error.retryable).toBe(true);
    }
    expect(connection.mtu).toBe(247);
    const cancelCount = manager.cancelTransactionCalls.length;
    expect(cancelCount).toBeGreaterThanOrEqual(1);
    await connection.disconnect();
  });
});

describe('read timeout and cleanup', () => {
  it('decodes read values, rejects malformed base64, and times out pending reads', async () => {
    const { manager, transport } = setup({ readTimeoutMs: 20 });
    const connection = await connectG2(manager, transport);
    manager.readHandler = async ({ serviceUuid, characteristicUuid }) => ({
      uuid: characteristicUuid,
      serviceUUID: serviceUuid,
      value: encodeBase64(Uint8Array.of(0xde, 0xad, 0xbe, 0xef)),
    });
    const valued = await connection.read(BLE_PLX_UUIDS.g2Write);
    expect(valued.ok).toBe(true);
    if (valued.ok) expect(Array.from(valued.value)).toEqual([0xde, 0xad, 0xbe, 0xef]);

    manager.readHandler = async ({ serviceUuid, characteristicUuid }) => ({
      uuid: characteristicUuid,
      serviceUUID: serviceUuid,
      value: '***',
    });
    const malformed = await connection.read(BLE_PLX_UUIDS.g2Write);
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.error.code).toBe('read_failed');

    manager.readHandler = () => new Promise(() => {});
    const timedOut = await connection.read(BLE_PLX_UUIDS.g2Write);
    expect(timedOut.ok).toBe(false);
    if (!timedOut.ok) {
      expect(timedOut.error.code).toBe('read_timeout');
      expect(timedOut.error.retryable).toBe(true);
    }
    expect(manager.cancelTransactionCalls.length).toBeGreaterThanOrEqual(1);
    await connection.disconnect();
  });
});

describe('UUID and addressing helpers', () => {
  it('uses full protocol service UUIDs and validates MAC addresses', () => {
    expect(BLE_PLX_UUIDS.g2Service).toBe('00002760-08c2-11e1-9073-0e8ac72e5450');
    expect(BLE_PLX_UUIDS.g2Write).toBe('00002760-08c2-11e1-9073-0e8ac72e5401');
    expect(BLE_PLX_UUIDS.g2Notify).toBe('00002760-08c2-11e1-9073-0e8ac72e5402');
    expect(BLE_PLX_UUIDS.g2RawService).toBe('00002760-08c2-11e1-9073-0e8ac72e6450');
    expect(BLE_PLX_UUIDS.g2RawNotify).toBe('00002760-08c2-11e1-9073-0e8ac72e6402');
    expect(BLE_PLX_UUIDS.ringService).toBe('bae80001-4f05-4503-8e65-3af1f7329d1f');
    expect(BLE_PLX_UUIDS.ringWrite).toBe('bae80012-4f05-4503-8e65-3af1f7329d1f');
    expect(BLE_PLX_UUIDS.ringNotify).toBe('bae80013-4f05-4503-8e65-3af1f7329d1f');
    expect(isMacAddress('AA:BB:CC:DD:EE:FF')).toBe(true);
    expect(isMacAddress('aa:bb:cc:dd:ee:ff')).toBe(true);
    expect(isMacAddress('6F1A2B3C-4D5E-4F60-9A8B-0C1D2E3F4A5B')).toBe(false);
  });

  it('keeps independent R1 and G2 links usable with per-link write state', async () => {
    const { manager, transport } = setup();
    const g2 = g2Device();
    const r1 = r1Device();
    manager.setDevice(g2.id, g2Services());
    manager.setDevice(r1.id, r1Services());
    const g2Outcome = await transport.connect(g2, new AbortController().signal);
    const r1Outcome = await transport.connect(r1, new AbortController().signal);
    expect(g2Outcome.ok).toBe(true);
    expect(r1Outcome.ok).toBe(true);
    if (!g2Outcome.ok || !r1Outcome.ok) return;
    expect(g2Outcome.value.generation).not.toBe(r1Outcome.value.generation);
    const g2Read = await g2Outcome.value.read(BLE_PLX_UUIDS.g2Write);
    const r1Read = await r1Outcome.value.read(BLE_PLX_UUIDS.ringWrite);
    expect(g2Read.ok).toBe(true);
    expect(r1Read.ok).toBe(true);
    expect(manager.readCalls.map((call) => call.deviceId)).toEqual([g2.id, r1.id]);
    expect(manager.readCalls.map((call) => call.serviceUuid)).toEqual([
      BLE_PLX_UUIDS.g2Service,
      BLE_PLX_UUIDS.ringService,
    ]);
    await g2Outcome.value.disconnect();
    expect(r1Outcome.value.connected).toBe(true);
    await r1Outcome.value.disconnect();
  });
});
