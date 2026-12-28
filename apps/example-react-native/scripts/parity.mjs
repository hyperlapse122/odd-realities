#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const EXPECTED_ACTIONS = 154;
const { actions } = JSON.parse(readFileSync(new URL('../parity/actions.json', import.meta.url), 'utf8'));

if (process.argv[2] !== 'check') throw new Error('usage: node apps/example-react-native/scripts/parity.mjs check');
if (actions.length !== EXPECTED_ACTIONS) throw new Error(`action count ${actions.length} != ${EXPECTED_ACTIONS}`);
for (const key of ['id', 'testID', 'handler']) {
  const seen = new Set();
  for (const action of actions) {
    if (!action[key]) throw new Error(`${action.id} has no ${key}`);
    if (seen.has(action[key])) throw new Error(`duplicate ${key}: ${action[key]}`);
    seen.add(action[key]);
  }
}
console.log(`PASS: ${actions.length} actions`);
