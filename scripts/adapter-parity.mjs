import assert from 'node:assert/strict';
import { G2FrameCodec } from '../packages/protocol/dist/index.js';
import { G2Link as NativeLink } from '../packages/react-native/dist/session/index.js';
import { G2Link as LynxLink } from '../packages/lynx/dist/session/index.js';

const payload = Uint8Array.from({ length: 257 }, (_, i) => i);
const frames = G2FrameCodec.encode(0x42, payload, 7, true, 1, 2, 64);
assert.ok(frames.length > 1);
function decode(Link) {
  const link = new Link({ appendLog() {} });
  const record = {};
  const messages = frames.map(data => link.readNotification('g2_r', 1, 1, record, { data }));
  const last = messages.pop();
  assert.ok(messages.every(message => message === null));
  assert.deepEqual(last.payload, payload);
  assert.equal(last.crcOk, true);
  return last;
}
assert.deepEqual(decode(NativeLink), decode(LynxLink));
console.log('RN and Lynx reassembled the same', frames.length, 'G2 frames and validated the CRC');
