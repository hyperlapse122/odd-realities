#!/usr/bin/env bash
set -euo pipefail
root=$(pwd)
dest=$(mktemp -d)
echo "Consumer directory $dest"
python3 scripts/sdk_release.py | node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const { protocol, lc3, "react-native": reactNative } = JSON.parse(readFileSync(0, "utf8"));
  console.log(JSON.stringify({ protocol, lc3, "react-native": reactNative }));
' >"$dest/packages.json"
if [[ ${FROM_REGISTRY:-0} != 1 ]]; then
  while read -r directory; do
    pnpm --dir "$directory" pack --pack-destination "$dest"
  done < <(node -p "Object.values(require(process.argv[1])).map(p => p.directory).join('\n')" "$dest/packages.json")
  python3 "$root/scripts/check-pack.py" "$dest"/*.tgz
fi
cd "$dest"
cat >package.json <<'JSON'
{
  "name": "odd-consumer",
  "private": true,
  "version": "1.0.0",
  "main": "index.ts",
  "dependencies": {
    "expo": "59.0.7",
    "expo-modules-core": "59.0.6",
    "react": "19.3.1",
    "react-native": "0.89.1",
    "react-native-ble-plx": "3.5.1",
    "@types/react": "~19.3.0",
    "typescript": "~7.1.2"
  }
}
JSON
node <<'JS'
const fs = require('node:fs');
const consumer = require('./package.json');
for (const {name, version, archive} of Object.values(require('./packages.json'))) {
  consumer.dependencies[name] = process.env.FROM_REGISTRY === '1' ? version : `file:${archive}`;
}
fs.writeFileSync('package.json', JSON.stringify(consumer, null, 2) + '\n');
JS
if [[ ${FROM_REGISTRY:-0} == 1 ]]; then
  cp "$root/.npmrc" .
fi
cat >app.json <<'JSON'
{"expo":{"name":"OddConsumer","slug":"odd-consumer","android":{"package":"org.example.oddconsumer"},"ios":{"bundleIdentifier":"org.example.oddconsumer"},"plugins":["react-native-ble-plx"]}}
JSON
cat >index.ts <<'TS'
import {evenDiscovery, evenBond} from '@hyperlapse122/odd-realities-react-native';
import {DeviceClassifier} from '@hyperlapse122/odd-realities-protocol';
import {evenLc3} from '@hyperlapse122/odd-realities-lc3';
export const bindings = {evenLc3, evenDiscovery, evenBond, DeviceClassifier};
TS
sed -n '/^```ts$/,/^```$/{ /^```/d; p; }' "$root/README.md" >>index.ts
cat "$root/scripts/consumer-native.ts" >>index.ts
if [[ ${FROM_REGISTRY:-0} == 1 ]]; then
  XDG_CACHE_HOME="$dest/cache" pnpm install --store-dir "$dest/store"
  node <<'JS'
const assert = require('node:assert/strict');
const lockfile = require('node:fs').readFileSync('pnpm-lock.yaml', 'utf8');
for (const {name, version} of Object.values(require('./packages.json'))) {
  const url = `https://npm.pkg.github.com/download/${name}/${version}/`;
  assert.ok(lockfile.includes(url), `Missing registry download for ${name}@${version}`);
}
JS
else
  pnpm install
fi
node --input-type=module -e "import {encodeBase64, decodeBase64} from '@hyperlapse122/odd-realities-react-native/transport'; import assert from 'node:assert/strict'; const frame = Uint8Array.of(0, 1, 255); assert.deepEqual(decodeBase64(encodeBase64(frame)), frame)"
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { CompanionSession } from '@hyperlapse122/odd-realities-react-native/session';
const session = new CompanionSession({configError: 'offline'});
assert.equal(session.getSnapshot().configError, 'offline');
await session.dispose();
assert.equal(session.getSnapshot().disposed, true);
JS
pnpm exec tsc --noEmit --strict --skipLibCheck --module preserve --target es2022 index.ts
for platform in android ios; do
  pnpm exec expo export --platform "$platform" --output-dir "bundle-$platform" --no-bytecode
done
pnpm exec expo-modules-autolinking resolve --platform apple --json >apple.json
pnpm exec expo-modules-autolinking resolve --platform android --json >android.json
grep -q EvenDiscoveryModule apple.json
grep -q EvenDiscoveryModule android.json
grep -q EvenBondModule android.json
grep -q EvenLc3Module apple.json
grep -q EvenLc3Module android.json
if [[ ${BUILD_ANDROID:-0} == 1 ]]; then
  CI=1 pnpm exec expo prebuild --no-install --platform android
  (cd android && ./gradlew --build-cache :app:assembleDebug :app:assembleRelease -PreactNativeArchitectures=x86_64 --max-workers=4)
fi
if [[ ${BUILD_IOS:-0} == 1 ]]; then
  CI=1 pnpm exec expo prebuild --no-install --platform ios
  (cd ios && pod install && for config in Debug Release; do xcodebuild -workspace OddConsumer.xcworkspace -scheme OddConsumer \
    -configuration "$config" -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build || exit 1; done)
fi
