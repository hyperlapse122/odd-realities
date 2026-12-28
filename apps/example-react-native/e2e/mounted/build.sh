#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
output="$PWD/artifacts/mounted"
mkdir -p "$output"
node e2e/mounted/prepare.mjs
cd android
NODE_ENV=production ./gradlew -I ../e2e/mounted/entry.gradle :app:assembleRelease -PreactNativeArchitectures=x86_64 --max-workers=4
cp app/build/outputs/apk/release/app-release.apk "$output/rn.apk"
