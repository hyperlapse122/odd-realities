#!/usr/bin/env bash
set -euo pipefail
if [[ $(uname -s) == Linux ]]; then
  if ! (command -v Xvfb && command -v xdotool && command -v import) >/dev/null; then
    [[ -z ${MATRIX_NIX_DISPLAY:-} ]] || exit 1
    printf -v launch '%q ' bash "$0" "$@"
    export MATRIX_NIX_DISPLAY=1
    exec nix-shell -p xorg-server xdotool imagemagick --run "$launch"
  fi
  # -terminate stops the server with its last client, so a crashed workbench leaves no display behind.
  Xvfb -terminate -displayfd 3 -screen 0 2560x1600x24 -nolisten tcp 3>"$GPUI_MATRIX_DIR/display" >&2 &
  for ((i=0;i<200;i++)); do
    [[ ! -s "$GPUI_MATRIX_DIR/display" ]] || break
    sleep .05
  done
  read -r display < "$GPUI_MATRIX_DIR/display"
  export DISPLAY=":$display"
  unset WAYLAND_DISPLAY WAYLAND_SOCKET
  printf '%s\n' "$PATH" >"$GPUI_MATRIX_DIR/path"
fi
export GPUI_KIT_DRIVER=stdin
exec bash apps/emulator/scripts/with-linux-deps.sh "$@"
