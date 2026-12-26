import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionStore, createSecretScrubber, redactText } from '@hyperlapse122/odd-realities-react-native/session';

test('the published session store notifies once per new snapshot and supports unsubscribe', () => {
  const initial = { connected: false };
  const connected = { connected: true };
  const store = new SessionStore(initial);
  const seen = [];
  const unsubscribe = store.subscribe(() => seen.push(store.getSnapshot()));
  store.publish(initial);
  store.publish(connected);
  store.publish(connected);
  unsubscribe();
  store.publish(initial);
  assert.deepEqual(seen, [connected]);
  assert.equal(store.getSnapshot(), initial);
});

test('the public session API removes credentials from diagnostics', () => {
  const output = redactText('ws://localhost/?token=example-value status demo-value',
    createSecretScrubber(['demo-value']));
  assert.equal(output, 'ws://localhost/?token=[redacted] status [redacted]');
});
