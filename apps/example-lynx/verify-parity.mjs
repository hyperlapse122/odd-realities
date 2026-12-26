import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url));
const { actions } = JSON.parse(read('../example-react-native/parity/actions.json'));
const bundle = read('./dist/main.lynx.bundle');
assert.ok(actions.length > 0);
const missing = actions.filter(({ testID }) => !testID || !bundle.includes(testID));
assert.deepEqual(missing.map(({ id }) => id), [], 'Missing RN actions in the Lynx bundle');
console.log(`Lynx bundle contains all ${actions.length} RN action test IDs`);
