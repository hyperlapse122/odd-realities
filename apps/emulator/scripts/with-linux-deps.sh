#!/usr/bin/env bash
# Run a command with GPUI's Linux native dependencies available.
# macOS needs none of them and runs the command directly.
# On Linux hosts without them in pkg-config (for example minimal NixOS), fall back to nix-shell.
set -euo pipefail
if [ "$(uname -s)" = "Darwin" ]; then
  exec "$@"
fi
if [[ "${1:-}" == --even-linux-deps-ready ]] || pkg-config --exists fontconfig wayland-client xkbcommon 2>/dev/null; then
  if [[ "${1:-}" == --even-linux-deps-ready ]]; then shift; fi
  for library in wayland-client vulkan; do
    if dir="$(pkg-config --variable=libdir "$library")" && [[ -n "$dir" ]]; then
      export LD_LIBRARY_PATH="$dir${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
    fi
  done
  exec "$@"
fi
if ! command -v nix-shell >/dev/null 2>&1; then
  exec "$@"
fi
printf -v command '%q ' bash "$0" --even-linux-deps-ready "$@"
exec nix-shell -p pkg-config wayland libxkbcommon fontconfig freetype libxcb libx11 libxcursor libxrandr libxi vulkan-loader alsa-lib openssl --run "$command"
