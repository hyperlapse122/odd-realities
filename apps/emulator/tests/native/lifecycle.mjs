import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { Emulator, GattBridge } = require('../../native/even_emulator_node.node');
const cache = process.env.EVEN_FIRMWARE_CACHE ?? join(homedir(), '.cache/odd-realities/firmware');
const config = {
  seed: 7,
  r1App: join(cache, 'r1/2.5.0.0005/application.bin'),
  r1Dat: join(cache, 'r1/2.5.0.0005/application.dat'),
};

assert.equal(typeof global.gc, 'function');
assert.throws(() => GattBridge.start({}), /Emulator|unwrap|recover/i);
async function collect(reference) {
  for (let attempt = 0; attempt < 100 && reference.deref() !== undefined; attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    global.gc();
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(reference.deref(), undefined, 'native wrapper should be garbage-collected');
}

const emulator = new Emulator(config);
for (let i = 0; i < 3; i += 1) {
  const bridge = GattBridge.start(emulator, { port: 0, clock: 'host' });
  assert.match(bridge.startup().url, /^ws:\/\/127\.0\.0\.1:\d+\/$/);
  assert.throws(() => GattBridge.start(bridge), /Emulator|unwrap|recover|type/i);
  assert.throws(() => GattBridge.prototype.service.call(emulator), /GattBridge|unwrap|recover|type/i);
  bridge.service();
  await Promise.all([bridge.close(), bridge.close()]);
  assert.deepEqual(bridge.commands(), []);
}
function abandonedBridge() {
  return new WeakRef(GattBridge.start(emulator, { port: 0, clock: 'host' }));
}
await collect(abandonedBridge());
assert.equal(typeof emulator.status(), 'object');
const bridge = GattBridge.start(emulator, { port: 0, clock: 'host' });
emulator.close();
emulator.close();
bridge.service();
await Promise.all([bridge.close(), bridge.close()]);

function createOrphanedBridge() {
  const owner = new Emulator(config);
  const bridge = GattBridge.start(owner, { port: 0, clock: 'host' });
  return { bridge, owner: new WeakRef(owner) };
}
const orphaned = createOrphanedBridge();
await collect(orphaned.owner);
orphaned.bridge.service();
await orphaned.bridge.close();
console.log('native lifecycle passed');
