# Even G2 + R1 firmware emulator

Rust implementation of the Even G2 and R1 emulator. It executes unmodified Even G2/R1
firmware on Renode-emulated boards. One session core powers:

- the `even-emu` CLI, local HTTP/SSE API, and stdio JSON-lines agent protocol;
- Node.js N-API bindings with a typed TypeScript SDK for Vitest and Bun Test;
- a headed native workbench built with `gpui` and `longbridge/gpui-kit`;
- the local browser workbench kept for headless/remote workflows.

[Install the npm package and test the SDK without hardware](docs/consumer.md).

The [firmware support table](docs/features.md#firmware-support) lists what the firmware covers for binding, audio and updates. Renode runs one G2 board with a modeled UART peer by default. Set `EVEN_G2_DUAL_FIRMWARE=1` to run [both lenses](docs/renode-g2.md#optional-dual-firmware) in separate processes linked over UART0. This exposes left-lens firmware microphone notifications at the wire boundary.

The emulator package itself stores, fetches, and bundles no firmware. Official Even
firmware binaries remain Even Realities property and are not committed or redistributed
here. Download them on demand from pinned official URLs after hash verification with
`python3 knowledge/tools/update/fetch_firmware.py ensure --device all`. The default cache
is `$HOME/.cache/odd-realities/firmware`; the test helper also honors
`EVEN_FIRMWARE_CACHE` and `EVEN_FIRMWARE_DIR`. Supply runtime paths through
`--firmware-dir`, `--g2-bundle`/`--g2-main`, `--r1-app`/`--r1-dat`, or the `EVEN_*`
environment variables. With none of them, every surface uses the newest cached firmware.
Missing firmware fails with an explicit `FirmwareUnavailable` error.
`--g2-boot` is accepted as experimental bootloader metadata for the recipe in
`renode_assets/g2/boot-bootloader.resc`; normal execution requires `--g2-bundle` or
`--g2-main`.

## Quick start

```bash
# check runtime, Renode discovery, schema and supplied firmware paths
apps/emulator/bin/even-emu doctor

# execute supplied original G2 and R1 firmware (Renode executor; no image edits)
apps/emulator/bin/even-emu \
  --g2-bundle /local/path/bundle.bin \
  --r1-app /local/path/application.bin --r1-dat /local/path/application.dat \
  run --seconds 2 --out /tmp/even-run

# headed native GPUI device workbench: runs the cached original firmware with no arguments
bash apps/emulator/scripts/gpui-dev.sh

# headed browser/API workbench on 127.0.0.1:8765
apps/emulator/bin/even-emu serve --open

# headless API for agents
apps/emulator/bin/even-emu serve --headless --port 8765

# bundled scenarios and the stdio protocol
apps/emulator/bin/even-emu run --scenario-name g2_evenhub_page --out /tmp/even-scenario
apps/emulator/bin/even-emu stdio
```

## Modes

| Mode | Command | Use |
|---|---|---|
| Headless one-shot | `run`, `send`, `inject`, `screenshot`, `export-log`, `firmware inspect` | Scripted tests, CI, agent tools |
| Headless server | `serve --headless` | HTTP JSON/SSE API for agents and external apps |
| Stdio agent | `stdio` | Line-delimited JSON request/response over stdin/stdout |
| Native headed workbench | `cargo run -p even-emulator-gpui` | GPUI + gpui-kit device window (live lens, touchpad, ring, LAN bridge for the Expo app) plus Events, Protocol Console, Logs, Inspector and Scenarios windows; see `docs/gpui.md` |
| Browser workbench | `serve --open` | Local static web UI plus the same HTTP API |

## Scenario tests

A scenario in `scenarios/` is one definition that both modes run and judge the same way.

```bash
pnpm emulator:test g2_boot_touch        # unattended: boots, runs, judges, cleans up
pnpm emulator:test --all                # every bundled scenario, one process each
pnpm emulator:attend g2_evenhub_page    # attended: a person gives the inputs and checks the lens
```

`even-emu test <scenario>|--all [--timeout S] [--out DIR] [--bless]` reads nothing from
stdin. `even-emu-gpui --attend <scenario> [--out DIR] [--timeout S]` shows a card with
what to do; the time limit does not run while it waits for you. `<scenario>` is a bundled
name or a path to a scenario file.

| Exit code | Meaning |
|---|---|
| 0 | every step passed |
| 1 | a step failed, or the time limit was reached |
| 2 | could not run: bad scenario, missing firmware or Renode |
| 3 | incomplete: a step was skipped or had nothing to compare with, or the window was closed |
| 130, 143 | interrupted by SIGINT, SIGTERM |

The result folder (default `target/even-test/<scenario>`) holds `report.json` with the
verdict, firmware versions, hashes and a repro command, plus `events.jsonl`,
`snapshot.json`, the Renode and firmware logs, and the last lens frame. Do not commit
rendered lens images. In the report, `evidence` says whether the events, the snapshot and
the lens frame are from the end of the run (`final`), from the start of the step that was
running (`step_start`), from an `earlier` step, or missing (`null`).

Each step has an `id` and an `op`. The `op` is a `scenario_run` command, except `sleep` and
`assert_time`, or one of three checks and inputs that the harness adds:

- `operate`: an `input` to give, with an `ask` that tells the person what to do.
- `expect`: a `state` path that `equals` a value, or an `event` since the latest command or
  input, within `within_ms` of device time. `contains` looks for a text in the event's data.
  Check something the firmware produced: an injection emits events of its own.
- `look`: the lens against a reference hash per G2 firmware version.

A scenario needs at least one `expect` or `look`. Unknown and duplicate keys are refused.

`--bless` records the lens hashes of a run that passed into the scenario file. The report
then has `bless: true`, and each recorded look has `recorded: true` because nothing was
compared. A look fails before the firmware has drawn, and a hash that cannot be written
ends in exit code 1.

## Rust workspace

| Crate | Role |
|---|---|
| `even-emulator-core` | CRC/schema protobuf, G2 frame/hub/OTA/services, R1 frame/DFU, framebuffer render, session, config, firmware inspector, Renode backend |
| `even-emulator-cli` | `even-emu` CLI, std-only HTTP/SSE server, static web workbench, stdio protocol |
| `even-emulator-node` | N-API addon exposing one thread-safe `Emulator` session |
| `even-emulator-gpui` | Headed GPUI 0.3 + gpui-kit 1.0 device workbench |

Install stable Rust. On NixOS hosts where
GPUI's Linux native dependencies are not in `pkg-config`, use
`apps/emulator/scripts/with-linux-deps.sh` (or `pnpm --dir apps/emulator test:rust`).

## Node.js SDK (Vitest and Bun Test)

```bash
pnpm --dir apps/emulator build
```

```ts
import { openEmulator } from '@hyperlapse122/odd-realities-emulator';

const emulator = openEmulator(); // cached firmware, or pass g2Bundle, r1App and r1Dat
emulator.g2.auth();
emulator.g2.createTextPage('Hello from the lens');
const png = emulator.g2.screenshotPng(2);
emulator.r1.pairAuth();
emulator.r1.wear(true);
emulator.r1.setHeartRate(78);
emulator.close();
```

`createEmulatorTestFixture` and `withEmulator` in `@hyperlapse122/odd-realities-emulator/testing`
provide Vitest/Bun lifecycle helpers. See [`docs/node-sdk.md`](docs/node-sdk.md) for the
full API, raw-wire escape hatches, and examples.

## Firmware execution

Every surface runs the supplied original firmware images on Renode-emulated hardware boards
(`apps/emulator/renode_assets/g2` and `r1` hold the Renode C#/repl board models; Rust drives
the monitor and lifecycle). There is no protocol model and no fallback: a session without
Renode or firmware fails. Image files stay untouched; hardware is modelled at
MMIO/UART/I2C/SPI/HCI/SVC boundaries. Verified firmware boundaries and remaining boundaries
are tracked in [`docs/renode-g2.md`](docs/renode-g2.md) and
[`docs/renode-r1.md`](docs/renode-r1.md). G2 verifies Nema rasterization into the real
framebuffer, MSPI0 CQ/DMA panel transfer, CY8C4046 touch, EM9305 HCI/GATT phone AA round
trips, GX8002 codec and I2S0/PDM0 mic capture, and IMU/ALS hooks. R1 verifies GATT
notifications, SMP completion, FE59 buttonless entry with modeled Secure DFU transport,
PPG/accel/PMIC/touch/temp/NFC devices, and vital injection through modeled sensor paths. The
shipped R1 package has no bootloader image, so post-shutdown bootloader execution is modeled
rather than run. Unmodeled hardware boundaries fail explicitly. A user-supplied
`--storage-dir` is locked exclusively per active session; a second concurrent session using
the same directory fails explicitly. Default run directories are private per-session temp
dirs.

Renode discovery order: `--renode`, `$RENODE`, `$EVEN_RENODE`,
`~/.cache/even-renode.app/Contents/MacOS/renode`, repo `.renode/renode` or `apps/emulator/.renode/renode`, `PATH`.

Board models and scripts load from `apps/emulator/renode_assets`, or from `$EVEN_RENODE_ASSETS`
when set; a relative `$EVEN_RENODE_ASSETS` resolves against the working directory. A start script that fails, such as a board model that does not compile, fails the
start with Renode's message; the CLI exits with it and the workbench shows it.

## Feature surface

G2: DevCfg (auth, role, ring connect/unpair, time sync, heartbeat, restart, factory
reset), G2Setting, Dashboard, DashboardExt, Menu, Notification/whitelist/EFS, Translate,
Teleprompt, EvenAI (wake/VAD/ask/analyse/reply/agents/history/skills), Navigation,
Transcribe, Conversate, Quicklist, SyncInfo, Health, Logger, Tracepoint, Note,
AudioReport, ModuleConfig, Terminal, GlassesCase, RingRelay, EvenHub (pages/text/list/
image/menu/audio/IMU/events), BLE OTA (EVENOTA 4096 B blocks), EFS file service,
microphone LC3 stream, Hey Even codec UART boundary, touch/IMU/ALS/battery/case/ring
inputs.

R1: v2 system (device status/info, wear, user, time, touch, pairAuth, advStart/
linkToGlasses, algoKey, settings, SN, power, pairDelete, deleteRingInfo, heartbeat),
health (HR/SpO2/HRV/temperature/activity/sleep/vivo/point/all-day/daily/test/forceAwake/
reportEnable), sportState, sensors and synthetic profiles, FAL/FDS storage, Nordic Secure
DFU.

The `features` command and `GET /api/features` report the capability set of the running
firmware. The bundled protobuf schema covers only a small independently documented
subset of 16 messages, including role, time, ring information, startup text and its acknowledgment.
Menu, list and image page builders require additional definitions.
`GET /api/schema/messages` and `/api/schema/message?message=...` list the
available definitions. Operations that require other definitions are unavailable
without an authorized external schema. Session APIs return an error when a message or field is unavailable. Legacy Rust
`g2::services` builders may return an empty payload when definitions are missing.
Use the fallible session or codec APIs and verify payloads before sending.
The workbench cannot decode EvenAI wake events or report full enum names without
the external schema.

For research with a separately obtained schema, set `ODD_EMULATOR_WIRE_SCHEMA` to
its absolute JSON file path before starting the process. The file uses the format
produced by `scripts/wire-table.py` and is read at startup. Do not distribute
third-party derived schemas without the necessary rights. See
[maintenance](../../docs/maintenance.md) for the opt-in validation procedure.

## HTTP API

All endpoints are local-only by default.

- `GET /api/status`, `/api/snapshot`, `/api/capabilities`, `/api/features`
- `GET /api/frame.png?device=g2&scale=2`, `/api/frame.4bpp?device=g2`
- `GET /api/events?since=SEQ&device=g2`, `GET /api/stream` (SSE)
- `POST /api/command` with `{"method": "...", "params": {...}}` and `/api/command/batch`
- `POST /api/g2/send`, `/api/g2/message`, `/api/g2/service`, `/api/g2/raw`
- `POST /api/r1/send`, `/api/r1/cmd`, `/api/r1/raw`
- `POST /api/inject` or `/api/input`, `/api/advance`, `/api/reset`
- `POST /api/scenario/run` (`file` or `scenario`), `GET /api/scenarios`
- `GET /api/files`, `GET|PUT|POST|DELETE /api/files/<path>`
- `GET /api/schema/messages`, `/api/schema/message?message=...`

Example:

```bash
curl -s http://127.0.0.1:8765/api/g2/message -H 'content-type: application/json' -d '{
  "sid": "0x80",
  "message": "DevCfgDataPackage",
  "fields": {"commandId": 4, "magicRandom": 1, "authMgr": {"secAuth": true, "phoneType": 4}}
}'
```

## Architecture and documentation

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — layers, protocols, devices, surfaces
- [`docs/agents.md`](docs/agents.md) — agent methods, HTTP/stdio conventions
- [`docs/features.md`](docs/features.md) — feature map per device
- [`docs/node-sdk.md`](docs/node-sdk.md) — Node/Vitest/Bun SDK
- [`docs/executor.md`](docs/executor.md), [`docs/renode-g2.md`](docs/renode-g2.md), [`docs/renode-r1.md`](docs/renode-r1.md) — Renode executor and board models
- [`docs/verification.md`](docs/verification.md) — verified commands and evidence

## Tests

```bash
# full verification (Rust, CLI, Node/Vitest, Bun, GPUI build)
apps/emulator/scripts/verify.sh

# individual layers
bash apps/emulator/scripts/with-linux-deps.sh cargo test --workspace
pnpm --dir apps/emulator build
pnpm --dir apps/emulator typecheck
pnpm --dir apps/emulator test
pnpm --dir apps/emulator test:bun
```

Tests that need local firmware or Renode skip with an explicit absent-cache message when
those inputs are absent. With `EVEN_REQUIRE_RENODE=1` (or when `verify.sh` finds Renode),
fixture discovery calls `knowledge/tools/update/fetch_firmware.py ensure` to populate and
verify the external cache and fails clearly on fetch or hash errors. Without Renode,
`verify.sh` fetches no firmware and skips every step that starts a device. Third-party notices are in
[`NOTICE.md`](NOTICE.md) and `apps/emulator/renode_assets/licenses/`.

### Hey Even audio input

Run the local HTTP server with `apps/emulator/bin/even-emu serve --headless --port 8765` and the required G2 firmware. The audio helper sends a detected keyword to that session's G2 codec wake hook. The firmware still decides whether to wake, based on its current state and voice settings.

Install `pocketsphinx` in a Python environment for offline detection. Host microphone input also requires `sounddevice`, PortAudio and OS microphone permission.

```sh
python apps/emulator/scripts/wake_input.py --file phrase.wav
python apps/emulator/scripts/wake_input.py --mic --seconds 4
python apps/emulator/scripts/wake_input.py --mock
```

Use a 16 kHz mono PCM16 WAV file up to 30 seconds long. The default keyword is `hey_even`. Use `--keyword hi_even` for the other codec keyword, or `--detect-only` to print the match without contacting the emulator. A miss sends no event. The host microphone is opened only with `--mic`, for one bounded clip. Audio stays in process memory. The keyword model uses PocketSphinx's English acoustic model and approximates the GX8002 detector. The explicit `--mock` option injects a codec event without audio or model dependencies.
