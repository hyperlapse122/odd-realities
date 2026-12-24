# Renode board-model assets

Board models, platform descriptions and licenses used by the Rust
`even-emulator-core` Renode backend:

- `g2/` — Apollo510B/EM9305/Nema board model for Even G2 2.5.0.14.
- `r1/` — nRF52840-class board and SoftDevice/GATT shim for Even R1 2.5.0.0005.
- `licenses/` — g2emu and Renode MIT notices.

No firmware images are stored here. Firmware binaries are not committed or redistributed
in this repository. Download them on demand from pinned official URLs after hash
verification with `python3 knowledge/tools/update/fetch_firmware.py ensure --device all`;
tests read `$HOME/.cache/odd-realities/firmware` (`EVEN_FIRMWARE_CACHE` or
`EVEN_FIRMWARE_DIR` overrides). Runtime paths are also supplied through the CLI,
environment variables, or `EmulatorConfig`; the Rust backend generates runtime images
such as the NOR/ROM backing files in per-run temporary directories.

See `apps/emulator/docs/renode-g2.md` and `apps/emulator/docs/renode-r1.md` for verified
checkpoints, evidence and remaining blockers.
