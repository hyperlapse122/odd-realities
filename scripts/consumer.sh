#!/usr/bin/env bash
set -euo pipefail
root=$(pwd)
dest=$(mktemp -d)
echo "Consumer directory $dest"
version=$(node -p "require('./packages/protocol/package.json').version")
if [[ ${FROM_REGISTRY:-0} != 1 ]]; then
  for pkg in protocol react-native; do
    pnpm --dir "packages/$pkg" pack --pack-destination "$dest" >"$dest/$pkg.log"
  done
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
    "@hyperlapse122/odd-realities-protocol": "file:hyperlapse122-odd-realities-protocol-VERSION.tgz",
    "@hyperlapse122/odd-realities-react-native": "file:hyperlapse122-odd-realities-react-native-VERSION.tgz",
    "expo": "58.1.4",
    "expo-modules-core": "58.2.3",
    "react": "19.3.0",
    "react-native": "0.88.2",
    "react-native-ble-plx": "3.5.1",
    "@types/react": "~19.3.0",
    "typescript": "~6.0.3"
  }
}
JSON
if [[ ${FROM_REGISTRY:-0} == 1 ]]; then
  cp "$root/.npmrc" .
  node -e 'const p=require("./package.json"); for (const k in p.dependencies) if(k.startsWith("@hyperlapse122/")) p.dependencies[k]=process.argv[1]; console.log(JSON.stringify(p))' "$version" > registry.json
  mv registry.json package.json
else
  node -e 'const fs=require("node:fs"); fs.writeFileSync("package.json",fs.readFileSync("package.json","utf8").replaceAll("VERSION.tgz",process.argv[1]+".tgz"))' "$version"
fi
cat >app.json <<'JSON'
{"expo":{"name":"OddConsumer","slug":"odd-consumer","android":{"package":"org.example.oddconsumer"},"ios":{"bundleIdentifier":"org.example.oddconsumer"},"plugins":["react-native-ble-plx"]}}
JSON
cat >index.ts <<'TS'
import {evenDiscovery, evenBond} from '@hyperlapse122/odd-realities-react-native';
import {DeviceClassifier} from '@hyperlapse122/odd-realities-protocol';
export const bindings = {evenDiscovery, evenBond, DeviceClassifier};
TS
sed -n '/^```ts$/,/^```$/{ /^```/d; p; }' "$root/README.md" >>index.ts
cat "$root/scripts/consumer-native.ts" >>index.ts
if [[ ${FROM_REGISTRY:-0} == 1 ]]; then
  XDG_CACHE_HOME="$dest/cache" pnpm install --store-dir "$dest/store"
  for pkg in protocol react-native; do
    grep -Fq "https://npm.pkg.github.com/download/@hyperlapse122/odd-realities-$pkg/$version/" pnpm-lock.yaml
  done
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
if [[ ${BUILD_ANDROID:-0} == 1 ]]; then
  CI=1 pnpm exec expo prebuild --no-install --platform android
  (cd android && ./gradlew :app:assembleDebug :app:assembleRelease -PreactNativeArchitectures=x86_64 --max-workers=4)
fi
if [[ ${BUILD_IOS:-0} == 1 ]]; then
  CI=1 pnpm exec expo prebuild --no-install --platform ios
  (cd ios && pod install && for config in Debug Release; do xcodebuild -workspace OddConsumer.xcworkspace -scheme OddConsumer \
    -configuration "$config" -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build || exit 1; done)
fi
