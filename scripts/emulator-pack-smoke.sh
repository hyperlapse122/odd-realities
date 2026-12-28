#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/tarballs" "$scratch/project" "$scratch/firmware"
dest="$scratch/tarballs"

pnpm --dir "$root/packages/protocol" pack --pack-destination "$dest"
pnpm --dir "$root/apps/emulator" pack --pack-destination "$dest"
cd "$scratch/project"
printf '%s\n' '{"private":true,"type":"module"}' >package.json
npm install --ignore-scripts --no-audit --no-fund "$dest"/*.tgz
export EVEN_FIRMWARE_DIR="$scratch/firmware"
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { openEmulator } from '@hyperlapse122/odd-realities-emulator';
import { startGattBridge } from '@hyperlapse122/odd-realities-emulator/bridge';
import { createEmulatorTestFixture } from '@hyperlapse122/odd-realities-emulator/testing';

const name = '@hyperlapse122/odd-realities-emulator';
const entry = new URL(import.meta.resolve(name));
assert.ok(existsSync(new URL('../renode_assets/r1/r1_nrf52840.repl', entry)));
assert.equal(typeof startGattBridge, 'function');
assert.throws(() => openEmulator(), /FirmwareUnavailable/);
const fixture = createEmulatorTestFixture();
assert.throws(() => fixture.setup(), /FirmwareUnavailable/);
JS
