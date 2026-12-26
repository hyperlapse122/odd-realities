#!/usr/bin/env bash
set -euo pipefail
dest=$(mktemp -d)
trap 'rm -rf "$dest"' EXIT
for pkg in protocol lynx; do
  pnpm --dir "packages/$pkg" pack --pack-destination "$dest" >"$dest/$pkg.log"
done
python3 scripts/check-pack.py "$dest"/*.tgz
cd "$dest"
printf '{"private":true,"type":"module"}\n' >package.json
npm install --offline --ignore-scripts --no-audit --no-fund ./*.tgz
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { createLynxTransport } from '@hyperlapse122/odd-realities-lynx';
import { CompanionSession } from '@hyperlapse122/odd-realities-lynx/session';
import { EmulatorGattTransport } from '@hyperlapse122/odd-realities-lynx/emulator';
import { encodeBase64 } from '@hyperlapse122/odd-realities-lynx/transport';
import { existsSync } from 'node:fs';
for (const name of ['react-native', 'react', 'expo', 'expo-modules-core', 'react-native-ble-plx']) {
  assert.equal(existsSync('node_modules/' + name), false);
}
assert.equal(encodeBase64(Uint8Array.of(0, 1, 255)), 'AAH/');
assert.equal(typeof createLynxTransport, 'function');
assert.equal(typeof EmulatorGattTransport, 'function');
const session = new CompanionSession({ configError: 'offline' });
await session.dispose();
assert.equal(session.getSnapshot().disposed, true);
console.log('Lynx archive imports and disposes a session without RN or Expo');
JS
