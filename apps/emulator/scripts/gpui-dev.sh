#!/usr/bin/env bash
# Run the headed GPUI workbench. macOS runs cargo directly; Linux adds the native
# dependencies and runtime libraries GPUI needs.
# Extra arguments are forwarded to even-emu-gpui (e.g. --bridge off).
# Set GPUI_FEATURES=driver to enable the gpui-kit driver for scripted verification.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$ROOT"

CARGO_ARGS=(run -p even-emulator-gpui --bin even-emu-gpui)
if [ -n "${GPUI_FEATURES:-}" ]; then
  CARGO_ARGS+=(--features "${GPUI_FEATURES}")
fi
CARGO_ARGS+=(-- "$@")

if [ "$(uname -s)" = "Darwin" ]; then
  exec cargo "${CARGO_ARGS[@]}"
fi

if pkg-config --exists fontconfig 2>/dev/null && pkg-config --exists wayland-client 2>/dev/null && pkg-config --exists xkbcommon 2>/dev/null; then
  export LD_LIBRARY_PATH="$(pkg-config --variable=libdir wayland-client):$(pkg-config --variable=libdir vulkan):${LD_LIBRARY_PATH:-}"
  exec cargo "${CARGO_ARGS[@]}"
fi

if ! command -v nix-shell >/dev/null 2>&1; then
  exec cargo "${CARGO_ARGS[@]}"
fi

printf -v CARGO_CMD '%q ' "${CARGO_ARGS[@]}"
RUN_CMD="export LD_LIBRARY_PATH=\"\$(pkg-config --variable=libdir wayland-client):\$(pkg-config --variable=libdir vulkan):\${LD_LIBRARY_PATH:-}\" && cargo ${CARGO_CMD}"
exec nix-shell \
  -p pkg-config wayland libxkbcommon fontconfig freetype libxcb libx11 \
     libxcursor libxrandr libxi vulkan-loader alsa-lib openssl \
  --run "${RUN_CMD}"
