import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const observations = [];
for (const adapter of ['react-native', 'lynx']) {
  const { EmulatorGattTransport } = await import(`../packages/${adapter}/dist/emulator/index.js`);
  const child = spawn(process.argv[2] ?? 'target/debug/even-emu', ['bridge', '--seed', '7'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const signal = AbortSignal.timeout(90000);
  const lines = createInterface({ input: child.stdout });
  try {
    const [ready] = await once(lines, 'line', { signal });
    const { url, token } = JSON.parse(ready);
    const transport = new EmulatorGattTransport({ url, token });
    try {
      const devices = [];
      for await (const device of transport.scan(signal)) {
        devices.push(device);
        if (devices.length === 3) break;
      }
      assert.deepEqual(devices.map(d => d.role).sort(), ['g2_l', 'g2_r', 'r1']);
      const result = [];
      for (const device of devices) {
        const connection = await transport.connect(device, signal);
        assert.ok(connection.ok, JSON.stringify(connection.error));
        const link = connection.value;
        result.push([link.role, link.mtu, link.discoveredGatt]);
        await link.disconnect();
      }
      observations.push(result.sort());
      console.log(adapter, 'connected and disconnected', devices.map(d => d.role));
    } finally {
      await transport.dispose();
    }
  } finally {
    lines.close();
    child.kill();
  }
}
assert.deepEqual(...observations);
