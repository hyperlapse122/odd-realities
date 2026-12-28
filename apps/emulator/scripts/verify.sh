#!/usr/bin/env bash
# Full emulator verification: Rust tests, CLI smoke, Node bindings in Vitest and Bun,
# GPUI workbench build, and firmware inspection. The steps that start devices run the shipped
# firmware, so they need Renode and are skipped without it.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$ROOT"
EMU="$ROOT/apps/emulator/bin/even-emu"
FIRMWARE_CACHE="${EVEN_FIRMWARE_CACHE:-${EVEN_FIRMWARE_DIR:-$HOME/.cache/odd-realities/firmware}}"
case "$FIRMWARE_CACHE" in
  "~/"*) FIRMWARE_CACHE="$HOME/${FIRMWARE_CACHE#~/}" ;;
esac
export EVEN_FIRMWARE_CACHE="$FIRMWARE_CACHE"
G2_BUNDLE="$FIRMWARE_CACHE/g2/2.5.0.14/bundle.bin"
R1_VERSION="${EVEN_TEST_R1_VERSION:-2.5.0.0005}"
case "$R1_VERSION" in
  2.5.0.0005) R1_SIZE=619252 ;;
  2.5.1.0007) R1_SIZE=624852 ;;
  *) echo "Unsupported R1 version" >&2; exit 1 ;;
esac
R1_APP="$FIRMWARE_CACHE/r1/$R1_VERSION/application.bin"
R1_DAT="$FIRMWARE_CACHE/r1/$R1_VERSION/application.dat"
# ODD_EMULATOR_WIRE_SCHEMA selects the expanded external schema and so also requires the Rust
# tests that need it. Without it the bundled schema is loaded and cargo reports them as ignored.
if [ -n "${ODD_EMULATOR_WIRE_SCHEMA+set}" ]; then
  # The Rust tests do not run from the repository root, so a relative path would not resolve.
  case "$ODD_EMULATOR_WIRE_SCHEMA" in
    /* | "") ;;
    *) export ODD_EMULATOR_WIRE_SCHEMA="$PWD/$ODD_EMULATOR_WIRE_SCHEMA" ;;
  esac
  SCHEMA_MESSAGES=362
  SCHEMA_FEATURES="--features full-schema-tests"
else
  SCHEMA_MESSAGES=16
  SCHEMA_FEATURES=""
fi

echo "== rust workspace tests =="
# Required Renode verification ensures the external cache before running tests. Without
# Renode no firmware is fetched and the firmware tests skip.
have_renode=0
if command -v renode >/dev/null 2>&1; then have_renode=1; fi
for candidate in "${RENODE:-}" "${EVEN_RENODE:-}" ".renode/renode" "apps/emulator/.renode/renode" "$HOME/.cache/even-renode.app/Contents/MacOS/renode"; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then have_renode=1; fi
done
require_renode=0
if [ -n "${EVEN_REQUIRE_RENODE:-}" ]; then require_renode=1; fi
if [ "$have_renode" = "1" ]; then require_renode=1; fi
if [ "$require_renode" = "1" ]; then
  if [ "$have_renode" != "1" ]; then
    echo "EVEN_REQUIRE_RENODE is set but Renode was not found" >&2
    exit 1
  fi
  echo "Renode available: ensuring firmware cache at $FIRMWARE_CACHE"
  python3 knowledge/tools/update/fetch_firmware.py ensure --device all --cache-dir "$FIRMWARE_CACHE"
  # `all` is each device's default release. The R1 DFU and health tests also read this one.
  python3 knowledge/tools/update/fetch_firmware.py ensure --device r1 --version 2.5.1.0007 --cache-dir "$FIRMWARE_CACHE"
  if [ ! -f "$FIRMWARE_CACHE/g2/2.4.1.4/bundle.bin" ]; then
    echo "The G2 OTA tests need $FIRMWARE_CACHE/g2/2.4.1.4/bundle.bin." >&2
    echo "See 'Booting the previous release' in apps/emulator/docs/renode-g2.md." >&2
    exit 1
  fi
  export EVEN_REQUIRE_RENODE=1
  echo "Renode + verified firmware cache present: requiring Renode tests"
else
  echo "Renode unavailable: firmware tests and device smoke steps will skip"
fi
bash apps/emulator/scripts/with-linux-deps.sh cargo test --workspace $SCHEMA_FEATURES -- --test-threads=1
unset EVEN_REQUIRE_RENODE

echo "== cli doctor / scenarios =="
"$EMU" doctor >/tmp/even-doctor.json
node -e "const d=require('/tmp/even-doctor.json'); console.log('schema ok:', d.schema.ok, 'messages:', d.schema.messages, '(expected $SCHEMA_MESSAGES)', 'scenarios:', d.scenarios.length); if(!d.schema.ok||d.schema.messages!==$SCHEMA_MESSAGES||d.scenarios.length!==6) process.exit(1);"
"$EMU" scenarios >/tmp/even-scenarios.json

if [ "$require_renode" = "1" ]; then
  echo "== cli features =="
  "$EMU" features >/tmp/even-features.json

  echo "== scenario smoke =="
  OUT="$(mktemp -d)"
  "$EMU" run --scenario-name g2_evenhub_page --out "$OUT" >/dev/null
  test -s "$OUT/frame.png"
  test -s "$OUT/result.json"
  test -s "$OUT/snapshot.json"
  test -s "$OUT/frame.4bpp"
  test -s "$OUT/events.json"
  rm -rf "$OUT"

  echo "== auth vector smoke =="
  "$EMU" send --message DevCfgDataPackage --sid 0x80 --fields '{"commandId":4,"magicRandom":101,"authMgr":{"secAuth":true,"phoneType":4}}' >/tmp/even-send.json
  node -e "const d=require('/tmp/even-send.json'); if(d.result.payload_hex!=='080410651a0408011004') process.exit(1); console.log('auth payload ok');"
fi

echo "== node bindings build + vitest + bun =="
# The emulator imports the workspace SDK packages by their built output.
pnpm build
pnpm --dir apps/emulator build:native
pnpm --dir apps/emulator build:ts
pnpm --dir apps/emulator typecheck
if [ "$require_renode" = "1" ]; then
  EVEN_REQUIRE_RENODE=1 pnpm --dir apps/emulator test
else
  pnpm --dir apps/emulator test
fi
pnpm --dir apps/emulator test:bun

if [ "$require_renode" = "1" ]; then
  echo "== package self-import under Node and Bun =="
  (cd apps/emulator && node --input-type=module -e "import { openEmulator } from '@hyperlapse122/odd-realities-emulator'; const e = openEmulator(); if (e.status().backend !== 'renode') process.exit(1); e.close(); console.log('node package import ok');")
  (cd apps/emulator && bun -e "import { openEmulator } from '@hyperlapse122/odd-realities-emulator'; const e = openEmulator(); if (e.status().backend !== 'renode') process.exit(1); e.close(); console.log('bun package import ok');")
fi

echo "== gpui workbench build =="
bash apps/emulator/scripts/with-linux-deps.sh cargo build -p even-emulator-gpui --features driver

echo "== gpui headed capture =="
if [ "$require_renode" != "1" ]; then
  echo "Renode unavailable; skipping headed GPUI capture"
elif [ "$(uname -s)" = "Darwin" ] || [ -n "${DISPLAY:-}" ]; then
  (
    set -euo pipefail
    GPUI_OUT="$(mktemp -d)"
    trap 'rm -rf "$GPUI_OUT"' EXIT
    EVEN_GPUI_CAPTURE_SKIP_BUILD=1 bash apps/emulator/scripts/gpui-capture.sh --out "$GPUI_OUT" >/tmp/even-gpui-capture.log
    node -e "const fs=require('fs'); const files=fs.readdirSync('$GPUI_OUT').filter(f=>f.endsWith('.png')); if(files.length<7) process.exit(1); for(const f of files){ if(fs.statSync('$GPUI_OUT/'+f).size<1000) process.exit(1);} console.log('gpui screenshots:', files.length);"
  )
else
  echo "DISPLAY not set; skipping headed GPUI capture"
fi

echo "== shipped firmware inspection =="
if [ -f "$G2_BUNDLE" ]; then
  "$EMU" firmware inspect "$G2_BUNDLE" >/tmp/even-fw-g2.json
  node -e "const d=require('/tmp/even-fw-g2.json'); if(d.kind!=='EVENOTA'||d.bundle.version!=='2.5.0.14'||d.bundle.components.length!==6) process.exit(1); console.log('G2 bundle inspect ok');"
else
  echo "G2 firmware cache absent at $G2_BUNDLE; skipping G2 bundle inspect"
fi
if [ -f "$R1_APP" ] && [ -f "$R1_DAT" ]; then
  "$EMU" firmware inspect "$R1_DAT" >/tmp/even-fw-r1.json
  node -e "const d=require('/tmp/even-fw-r1.json'); if(d.kind!=='NordicDFUInitPacket'||d.init.firmware_size!==$R1_SIZE) process.exit(1); console.log('R1 init packet inspect ok');"
else
  echo "R1 firmware cache absent at $FIRMWARE_CACHE/r1/$R1_VERSION; skipping R1 init packet inspect"
fi

echo "== verify ok =="
