#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
target=${1:?Specify rn or lynx}
output="$PWD/artifacts/mounted"
mkdir -p "$output"
case "$target" in
  rn)
    node e2e/mounted/prepare.mjs rn
    cd android
    NODE_ENV=production ./gradlew -I ../e2e/mounted/entry.gradle :app:assembleRelease -PreactNativeArchitectures=x86_64 --max-workers=4
    cp app/build/outputs/apk/release/app-release.apk "$output/rn.apk"
    ;;
  lynx)
    cd ../example-lynx
    node prepare-shared.mjs
    trap 'node prepare-shared.mjs' EXIT
    node ../example-react-native/e2e/mounted/prepare.mjs lynx
    MATRIX_MOUNTED=lynx pnpm exec rspeedy build
    (cd android && ./gradlew :app:assembleDebug -PmountedMatrix --max-workers=3)
    cp android/app/build/outputs/apk/debug/app-debug.apk "$output/lynx.apk"
    ;;
  *) echo 'Expected rn or lynx' >&2; exit 2 ;;
esac
