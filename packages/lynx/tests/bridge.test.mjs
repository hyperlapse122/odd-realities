import assert from 'node:assert/strict';
import test from 'node:test';
import { createLynxTransport, BLE_PLX_UUIDS as ids } from '../dist/index.js';

for (const os of ['ios', 'android']) {
  test(os + ' bridge scans, connects, delivers bytes and reconnects', { timeout: 5000 }, async t => {
    const device = { id: 'AA:BB:CC:DD:EE:FF', name: 'Even G2_DEMO_R', mtu: 247 };
    const events = [];
    const calls = [];
    const transport = await createLynxTransport({
      call(method, args, callback) {
        const params = JSON.parse(args);
        calls.push([method, ...params]);
        if (method === 'startDeviceScan') events.push({ type: 'scan', value: device });
        const values = {
          info: { os, androidApiLevel: os === 'ios' ? null : 35 },
          requestPermissions: true, state: 'PoweredOn',
          connectToDevice: device, discoverAllServicesAndCharacteristicsForDevice: device,
          requestMTUForDevice: device, servicesForDevice: [{ uuid: ids.g2Service }],
          characteristicsForDevice: [{ uuid: ids.g2Write }, { uuid: ids.g2Notify }],
          readCharacteristicForDevice: { uuid: ids.g2Notify, value: 'AAH/' },
        };
        callback(JSON.stringify({ value: method === 'poll' ? events.splice(0) : values[method] }));
      },
    });
    t.after(() => transport.dispose());
    const { signal } = new AbortController();
    const scan = transport.scan(signal)[Symbol.asyncIterator]();
    const { value } = await scan.next();
    assert.equal(value.role, 'g2_r');
    await scan.return();
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await transport.connect(value, signal);
      assert.ok(result.ok, JSON.stringify(result.error));
      const link = result.value;
      const bytes = Uint8Array.of(0, 1, 255);
      const notification = new Promise(resolve => link.onNotification(resolve));
      events.push({ type: 'notification', id: device.id, value: { uuid: ids.g2Notify, value: 'AAH/' } });
      assert.deepEqual((await notification).data, bytes);
      assert.ok((await link.write(ids.g2Write, bytes, true)).ok);
      assert.ok(calls.some(([method,,,, data]) => method === 'writeCharacteristicWithResponseForDevice' && data === 'AAH/'));
      assert.deepEqual((await link.read(ids.g2Notify)).value, bytes);
      await link.disconnect();
      assert.equal(link.connected, false);
    }
    await transport.dispose();
    assert.equal(calls.at(-1)[0], 'destroy');
  });
}

test('a missing native module and denied access fail explicitly', async () => {
  await assert.rejects(createLynxTransport(undefined), /Register OddBle/);
  const transport = await createLynxTransport({
    call(method, args, done) {
      done(JSON.stringify({ value: method === 'info' ? { os: 'android', androidApiLevel: 35 } : false }));
    },
  });
  const access = await transport.checkAccess(new AbortController().signal);
  assert.equal(access.error.code, 'permission_denied');
  await transport.dispose();
});
