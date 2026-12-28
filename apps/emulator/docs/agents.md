# Using the emulator from an agent

## Start a headless session

The devices run the original firmware on Renode. Supply firmware paths, or let the emulator use the firmware cache.

```bash
apps/emulator/bin/even-emu serve --headless --port 8765
```

The process prints one JSON line with the URL, then serves the same API as headed mode without the web UI. Commands are `POST /api/command` with `{"method": "...", "params": {...}}`, or the typed endpoints in the README.

## Stdio mode

```bash
apps/emulator/bin/even-emu stdio
```

Send one JSON request per line:

```json
{"id": 1, "method": "status", "params": {}}
{"id": 2, "method": "advance", "params": {"ms": 1000}}
{"id": 3, "method": "g2_message", "params": {"sid": "0x80", "message": "DevCfgDataPackage", "fields": {"commandId": 4, "magicRandom": 1, "authMgr": {"secAuth": true, "phoneType": 4}}}}
{"id": 4, "method": "inject", "params": {"device": "g2", "kind": "gesture", "payload": {"action": "click"}}}
{"id": 5, "method": "r1_send", "params": {"module": "system", "cmd": 0, "sub": "deviceStatus", "status": 0, "serial": 4660}}
{"id": 6, "method": "events", "params": {"since": 0, "limit": 100}}
```

Each line gets one JSON response with the same `id`. End with `{"id": 9, "method": "shutdown"}`.

## Common methods

| Method | Params | Result |
|---|---|---|
| `status` | – | backend, time, device availability, config |
| `snapshot` | – | full G2/R1 state (display, settings, health, DFU, protocol state) |
| `capabilities` | – | firmware executor feature flags |
| `features` | – | feature catalog for G2/R1 hardware and services |
| `advance` | `ms` | deterministic virtual time step |
| `reset` | `device` optional | reset G2/L/R1 or all |
| `events` | `since`, `device`, `limit` | protocol tx/rx, logs, state events |
| `inject` | `device`, `kind`, `payload` | physical/hardware input |
| `send_wire` | `device`, `channel`, `data` hex | raw wire write to GATT/UART boundary |
| `g2_send` | `sid`, `payload` hex, `flags`, `sync_id`, `mtu` | build AA frame(s), send, return outgoing |
| `g2_message` | `message`, `fields`, optional `sid`, `flags` | encode schema protobuf, frame, send |
| `g2_service` | `sid`, `fields`, optional `flags`, `sync_id`, `mtu` | encode using the message registered for a SID |
| `r1_send` | `module`, `cmd`, `sub`, `payload` hex, `status`, `serial`, `variant` | build v2 frame, send, return outgoing |
| `schema_messages` | – | available protobuf message names |
| `schema_message` | `message` | fields, tags, types, enum values |
| `scenario_run` | `file` or `scenario` | deterministic scenario execution; a scenario whose steps have an `id` must be a valid [test scenario](../README.md#scenario-tests), and its checks are not judged here |
| `scenarios` | – | bundled scenario catalog |
| `files`, `file_get`, `file_put`, `file_delete` | path/hex/base64 | G2 storage; the firmware executor rejects `file_put` and `file_delete` |
| `frame_canvas` | device optional | PNG/4bpp hex for custom clients |

## Node.js test SDK

For Vitest/Bun/Node suites use `@hyperlapse122/odd-realities-emulator` (see
[`node-sdk.md`](node-sdk.md)). `openEmulator()` creates one session on the cached
firmware or on the paths you pass; `g2`/`r1` facades
wrap the same methods as the table, and `createEmulatorTestFixture` handles per-test
lifecycle. The native addon and the CLI share the same Rust core and JSON shapes.

## HTTP extras

Besides the typed endpoints in the README, agents can use `POST /api/g2/service`,
`/api/g2/raw`, `/api/r1/cmd`, `/api/r1/raw`, `/api/input`, `/api/command/batch`,
`GET /api/scenarios`, `GET|PUT|POST|DELETE /api/files/<path>` and the SSE endpoint
`GET /api/stream` (events since `since`, plus keepalive comments).

## Firmware paths

Name the images to run other firmware than the cache holds:

```bash
apps/emulator/bin/even-emu \
  --g2-bundle /local/path/bundle.bin \
  --r1-app /local/path/application.bin --r1-dat /local/path/application.dat \
  serve --headless
```

`status.backend` is `renode` and `executes_firmware` is `true`. Without Renode or firmware the session fails with `BackendUnavailable` or `FirmwareUnavailable`.

## Suggested agent loop

1. `doctor` or `GET /api/status` to confirm backend and capabilities.
2. `snapshot` to read current device state and active display/health state.
3. Drive the device with `g2_message`/`g2_send`/`r1_send` or `inject`.
4. `advance` deterministic time or call `events` after each step.
5. Read `snapshot`/`events` and optionally `frame.png`/`frame.4bpp` to assert behavior.
