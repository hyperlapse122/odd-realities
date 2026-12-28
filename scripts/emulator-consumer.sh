#!/usr/bin/env bash
set -euo pipefail
docs="$(cd "$(dirname "$0")/.." && pwd)/apps/emulator/docs/consumer.md"
project=$(mktemp -d)
trap 'rm -rf "$project"' EXIT
cd "$project"
cache=${EVEN_FIRMWARE_CACHE:-$HOME/.cache/odd-realities/firmware}/r1/2.5.0.0005
export R1_APP=${R1_APP:-$cache/application.bin}
export R1_DAT=${R1_DAT:-$cache/application.dat}
for file in "$R1_APP" "$R1_DAT"; do
  [[ -r "$file" ]] || { echo "Missing R1 firmware: $file" >&2; exit 1; }
done
printf '%s\n' '{"private":true,"type":"module"}' > package.json
sed -n '/^```ini$/,/^```$/p' "$docs" | sed '1d;$d' > .npmrc
mkdir unavailable
for tool in cargo rustc rustup; do
  printf '%s\n' '#!/bin/sh' 'echo "Rust tool invoked: $0" >&2' 'exit 1' > "unavailable/$tool"
  chmod +x "unavailable/$tool"
done
export PATH="$project/unavailable:$PATH"
npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund -D \
  "${1:-@hyperlapse122/odd-realities-emulator@next}" \
  "${2:-@hyperlapse122/odd-realities-protocol@next}" \
  "${3:-@hyperlapse122/odd-realities-react-native@next}" vitest vite ws
unset NODE_AUTH_TOKEN
npm ls --depth=0
sed -n '/^```js$/,/^```$/p' "$docs" | sed '1d;$d' > r1.test.mjs
node_modules/.bin/vitest run r1.test.mjs
sed "1s/'vitest'/'bun:test'/" r1.test.mjs > ring.test.mjs
bun test ring.test.mjs
