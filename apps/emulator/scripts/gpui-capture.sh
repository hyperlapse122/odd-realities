#!/usr/bin/env bash
# Drive the GPUI device workbench through the gpui-kit driver and save a screenshot of the device
# window and of each inspection window. On Linux, capture real windows on a private Xvfb display.
#
# Usage: apps/emulator/scripts/gpui-capture.sh [--out DIR] [--binary PATH]
# Env: EVEN_GPUI_CAPTURE_SKIP_BUILD=1 to reuse an already-built driver binary.
# Linux requires Xvfb, xdotool and ImageMagick import, or nix-shell to provide them.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"

OUT_DIR="/tmp/even-gpui-capture"
BINARY=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --out) OUT_DIR="$2"; shift 2 ;;
    --binary) BINARY="$2"; shift 2 ;;
    -h|--help)
      sed -n '2,7p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [ "$(uname -s)" = Linux ] && {
  ! command -v Xvfb >/dev/null || ! command -v xdotool >/dev/null || ! command -v import >/dev/null
}; then
  if ! command -v nix-shell >/dev/null; then
    echo "gpui-capture: Linux capture requires Xvfb, xdotool and ImageMagick import" >&2
    exit 1
  fi
  printf -v command '%q ' bash "$SCRIPT_DIR/gpui-capture.sh" --out "$OUT_DIR"
  if [ -n "$BINARY" ]; then
    printf -v binary_arg '%q ' --binary "$BINARY"
    command+="$binary_arg"
  fi
  exec nix-shell -p xorg-server xdotool imagemagick --run "$command"
fi

cd "$REPO_ROOT"
if [ -z "$BINARY" ]; then
  if [ "${EVEN_GPUI_CAPTURE_SKIP_BUILD:-0}" != "1" ]; then
    bash apps/emulator/scripts/with-linux-deps.sh cargo build -p even-emulator-gpui --features driver
  fi
  BINARY="$REPO_ROOT/target/debug/even-emu-gpui"
fi
if [ ! -x "$BINARY" ]; then
  echo "gpui-capture: binary not found or not executable: $BINARY" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
SHOTS=(device device-zoom2 events protocol-console logs inspector scenarios)
for name in "${SHOTS[@]}"; do
  rm -f "$OUT_DIR/${name}.png"
done

# One driver command per line; the app quits when the input ends.
script() {
  cat <<EOF
wait 90000
screenshot $OUT_DIR/device.png
click id:touch-double
click id:ring-tap
click id:zoom-2
wait 300
screenshot $OUT_DIR/device-zoom2.png
click id:zoom-1
key secondary-1
target Events
wait 300
screenshot $OUT_DIR/events.png
target "Even G2"
key secondary-2
target "Protocol Console"
wait 300
screenshot $OUT_DIR/protocol-console.png
target "Even G2"
key secondary-3
target Logs
wait 300
screenshot $OUT_DIR/logs.png
target "Even G2"
key secondary-4
target Inspector
wait 600
screenshot $OUT_DIR/inspector.png
target "Even G2"
key secondary-5
target Scenarios
wait 300
screenshot $OUT_DIR/scenarios.png
EOF
}

capture_linux() (
  display_dir="$(mktemp -d)"
  Xvfb -displayfd 3 -screen 0 2560x1600x24 -nolisten tcp \
    3>"$display_dir/display" >"$OUT_DIR/xvfb.log" 2>&1 &
  xvfb_pid=$!
  trap 'kill "${app_pid:-$xvfb_pid}" "$xvfb_pid" 2>/dev/null || true; rm -rf "$display_dir"' EXIT
  for ((attempt = 0; attempt < 100; attempt++)); do
    [ ! -s "$display_dir/display" ] || break
    sleep 0.05
  done
  if ! read -r display_number <"$display_dir/display"; then
    echo "gpui-capture: Xvfb did not start; see $OUT_DIR/xvfb.log" >&2
    exit 1
  fi
  export DISPLAY=":$display_number"
  unset WAYLAND_DISPLAY WAYLAND_SOCKET

  coproc APP {
    exec env GPUI_KIT_DRIVER=stdin bash apps/emulator/scripts/with-linux-deps.sh \
      "$BINARY" --bridge off 2>"$OUT_DIR/app.err"
  }
  app_pid=$!
  exec {app_input}>&"${APP[1]}" {app_output}<&"${APP[0]}"
  : >"$OUT_DIR/driver.out"

  local reply
  driver() {
    if ! printf '%s\n' "$1" >&"$app_input" ||
      ! IFS= read -r -t 45 -u "$app_output" reply; then
      echo "gpui-capture: no driver reply for $1; see $OUT_DIR/app.err" >&2
      exit 1
    fi
    printf '%s\n' "$reply" >>"$OUT_DIR/driver.out"
    if [[ "$reply" != *'"ok":true'* ]]; then
      echo "gpui-capture: driver command failed: $1; see $OUT_DIR/driver.out" >&2
      exit 1
    fi
  }

  capture() {
    local window
    if ! window="$(timeout 10 xdotool search --sync --onlyvisible --limit 1 --name "^$1$")"; then
      echo "gpui-capture: window '$1' was not found on the capture display" >&2
      exit 1
    fi
    driver 'wait 300'
    import -window "$window" "$OUT_DIR/$2.png"
  }

  driver 'wait 1500'
  deadline=$((SECONDS + 120))
  while true; do
    driver 'find id:touch-double'
    if [[ "$reply" == *'"count":1,'* && "$reply" != *'"disabled":true'* ]]; then break; fi
    if (( SECONDS >= deadline )); then
      echo "gpui-capture: touch controls stayed disabled" >&2
      exit 1
    fi
    driver 'wait 500'
  done
  capture 'Even G2' device
  driver 'click id:touch-double'
  driver 'click id:ring-tap'
  driver 'click id:zoom-2'
  capture 'Even G2' device-zoom2
  driver 'click id:zoom-1'
  driver 'key secondary-1'
  capture Events events
  driver 'key secondary-2'
  capture 'Protocol Console' protocol-console
  driver 'key secondary-3'
  capture Logs logs
  driver 'key secondary-4'
  capture Inspector inspector
  driver 'key secondary-5'
  capture Scenarios scenarios
)

if [ "$(uname -s)" = Linux ]; then
  capture_linux
else
  script | GPUI_KIT_DRIVER=stdin bash apps/emulator/scripts/with-linux-deps.sh \
    "$BINARY" --bridge off >"$OUT_DIR/driver.out" 2>"$OUT_DIR/app.err" || {
    echo "gpui-capture: a driver command failed; replies in $OUT_DIR/driver.out" >&2
    exit 1
  }
fi

for name in "${SHOTS[@]}"; do
  size="$(wc -c <"$OUT_DIR/${name}.png" 2>/dev/null || echo 0)"
  if [ "$size" -lt 1000 ]; then
    echo "gpui-capture: screenshot ${name}.png missing or too small ($size bytes)" >&2
    exit 1
  fi
done
echo "gpui-capture: wrote ${#SHOTS[@]} screenshots to $OUT_DIR"
