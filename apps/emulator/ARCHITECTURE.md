# Even G2/R1 firmware emulator architecture

## Goal and done predicate

Execute the unmodified official Even G2 (`bundle.bin`/extracted images, 2.5.0.14
baseline) and R1 (`application.bin`/`.dat`, 2.5.0.0005 baseline) firmware in a
Renode-based executor and expose every G2/R1 hardware feature to agents (headless), to
Node test suites (Vitest/Bun), and to a human with an agent (GPUI desktop workbench plus
local web workbench). The emulator executes original firmware; it does not imitate it.

Done means:

- Supplied G2/R1 firmware is loaded as-is into Renode boards with no image
  edits, boots as far as the modelled hardware allows, and every verified display/input/
  sensor/BLE/GATT/storage boundary is observable through the session API (unmodeled
  boundaries fail explicitly and are listed in `docs/renode-{g2,r1}.md`).
- The same session core works through a Rust API, JSON/CLI headless surface, Node
  SDK, GPUI workbench and local web workbench.
- Every G2 service SID 0x01..0xE0 and R1 system/health/sport/DFU command from
  `knowledge/docs/protocols/` is reachable through the host protocol API, including a
  raw schema-driven protobuf escape hatch.
- The emulator package stores and fetches no firmware at runtime. Firmware binaries
  remain Even Realities property and are not committed or redistributed here. Optional
  Renode tests read the external cache at `$HOME/.cache/odd-realities/firmware` (override
  with `EVEN_FIRMWARE_CACHE` or `EVEN_FIRMWARE_DIR`). Required Renode verification calls
  `knowledge/tools/update/fetch_firmware.py ensure` to download and verify pinned
  firmware. Runtime paths come from CLI/env/config.
- Verification: deterministic protocol vectors, end-to-end tests against the real firmware
  on Renode, and Node/Vitest/Bun tests.

## Design

### One session, multiple surfaces

`even-emulator-core::session::EmulatorSession` owns config, backend, event history and
scenario state behind a mutex. Every surface calls the same methods:

- `even-emulator-cli` — clap CLI, std-only HTTP/SSE server, static web files, stdio
  JSON-lines protocol.
- `even-emulator-node` — N-API addon (napi-rs v3) exposing `Emulator` with JSON values;
  `apps/emulator/src` provides typed `EvenG2`/`EvenR1` facades and runtime guards.
- `even-emulator-gpui` — GPUI 0.3 + gpui-kit 1.0 device workbench: a host thread owns the
  session and the LAN bridge; the device window streams the lens and sends touchpad and ring
  input; Events, Protocol Console, Logs, Inspector and Scenarios open as separate windows
  (`docs/gpui.md`).
- Browser workbench — static `apps/emulator/web` served by the Rust HTTP server.

### One backend behind the wire boundary

`Backend` owns physical/wire I/O only: start/stop/reset/advance, wire send, input
injection, event drain, status/snapshot, framebuffer PNG/4bpp, and file
get/list/put/delete.

`RenodeBackend` is the only implementation. It launches Renode headless, loads original
binaries untouched, and runs board profiles from `apps/emulator/renode_assets/{g2,r1}`.
Original firmware runs on Cortex-M55 (G2) and Cortex-M4F (R1). Peripheral models sit at
MMIO/UART/I2C/SPI/SVC/HCI/GATT boundaries. A Rust monitor client drives Renode's telnet
monitor and emulator-only injection registers/methods. G2 loads `main.bin` (extracted from
EVENOTA at runtime) at `0x438000`; R1 loads `application.bin` at `0x27000` with a
SoftDevice/bootloader SVC shim.

A session requires Renode and supplied firmware and fails without them. No surface has a
backend option.

### Protocol layer (pure Rust)

- `crc.rs`: CRC16 CCITT-FALSE / MODBUS, CRC32 IEEE, custom CRC-32C Castagnoli.
- `proto.rs`: schema-driven protobuf wire codec with an embedded independently
  documented subset and optional external schema. Unknown fields and explicit zeros
  are preserved. Decoded binary fields use JSON arrays of bytes;
  `_unknown` binary values use hex strings.
- `g2/frame.rs`: 0xAA frame build/parse/fragment/reassembly, flags/result codes, MTU
  rules.
- `g2/services.rs`: SID/message mapping and semantic builders/parsers for every G2
  service.
- `g2/ota.rs`: EVENOTA verification/extraction, 4096 B BLE OTA envelope, EFS file
  service, update flag semantics.
- `g2/hub.rs`: 4bpp BMP encoder/decoder, 4096 B fragments, EvenHub image helpers.
- `r1/frame.rs`: v2 5 B outer + 12 B model header, serial/status/module/cmd/sub
  encoding, legacy 15 B decode, command name resolution.
- `r1/dfu.rs`: Nordic Secure DFU init packet, buttonless/FE59 transfer codec and target.

### Renode board models

- G2: Apollo510B Cortex-M55, ITCM/DTCM/SRAM/MRAM/XIP, IAR init, CLKGEN/RTC, PWRCTRL,
  STIMER/CTIMER, NVIC, UART0-3, IOM I2C/SPI, MSPI0 CQ/DMA NOR and hongshi a6n-g panel,
  Nema GPU command-list rasterizer (576x288 4bpp framebuffer, L8 canvas, panel buffer),
  GPIO straps, CY8C4046 touch at IOM5/0x0C with GPIO27 IRQ56, GX8002 BUXX control
  responder, I2S0/PDM0 RX DMA audio capture, EM9305 HCI/GATT 5450 phone path, charging
  case UART. Verified checkpoints and remaining boundaries are listed in
  `docs/renode-g2.md`.
- R1: nRF52840 Cortex-M4F, FICR/UICR/calibration, flash NVMC + FAL/FDS backing file,
  SoftDevice/GATT SVC shim (event queue/IRQ22, value store/get, hvx notifications, SMP
  security replies, FE59 buttonless entry, Secure DFU transport via `DfuTarget`),
  UARTE/TWIM/SPIM/GPIOTE/SAADC/Timer/RTC/PWM/NFCT, bit-banged I2C devices (GXT310X temp,
  ST25DV NFC, GH3X2X PPG), YHM2710 PMIC, QMA6100 accelerometer, IQS7211E touch, and
  vital injection through modeled sensor paths. Verified firmware logs, notifications, and remaining
  boundaries are listed in `docs/renode-r1.md`.

### Headless and headed surfaces

- `even-emu` CLI: `doctor`, `info`, `features`, `scenarios`, `run`, `send`, `inject`,
  `screenshot`, `export-log`, `serve` (API/static workbench), `stdio`, `firmware
  inspect`.
- HTTP API: `/api/status`, `/api/snapshot`, `/api/capabilities`, `/api/features`,
  `/api/frame.png`, `/api/frame.4bpp`, `/api/events`, `/api/stream` (SSE), `/api/command`
  (+ batch), `/api/g2/send|message|service|raw`, `/api/r1/send|cmd|raw`, `/api/input`,
  `/api/scenario/*`, `/api/files/*`, `/api/schema/*`.
- Node SDK: `Emulator`, `EvenG2`, `EvenR1`, `openEmulator`, `createEmulatorTestFixture`,
  `withEmulator`; works in Node, Vitest and Bun Test.
- GPUI workbench: device window with the live 576x288 lens (1x/2x), touchpad and ring input,
  run/pause/step/restart and the bridge pairing code; inspection windows for events, the
  protocol console with schema pages, logs, device state and injections, and scenarios.
- Browser UI: static page with same API and live lens canvas.

### Boundaries and ownership

- Schema and bundled scenarios are embedded into the Rust binary at compile time; no
  runtime code reads `knowledge/*`.
- Each session uses its own temp run dir and storage backing files.
- Firmware paths are validated at boundary; missing images produce an explicit
  `FirmwareUnavailable`, never silent fake firmware.
- All servers bind to local-only default `127.0.0.1`; no network fetch of firmware.
- Native addon is built locally from the Rust crate; no prebuilt binary is committed.
