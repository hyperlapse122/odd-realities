# Testing and verification

For SDK checks, see the [contributor guide](../../../CONTRIBUTING.md). For the example app's build, tests and emulator runs, see the [example README](../../../apps/example-react-native/README.md). This guide covers the repository tools, the test suites, and the checklist for items that can only be verified on physical hardware. Passing tests verifies logic, not hardware.

## 1. Repository and asset verification

```bash
python3 knowledge/tools/update/verify_assets.py
```

The default run checks repository documentation and firmware metadata without external research inputs. To also check the historical extracted snapshots, set `RESEARCH_DIR` to an external directory with the recorded `knowledge/specs/` layout and run `python3 knowledge/tools/update/verify_assets.py --research-dir "$RESEARCH_DIR"`. That optional run adds the following snapshot checks.

Verification items:

- JSON validity and baseline counts for `$RESEARCH_DIR/knowledge/specs/proto/proto_schema_raw.json` (362 messages / 1,320 fields) and `proto_enums.json` (135 enums / 891 values), plus the tag-extraction regression checks for repeated enum `pc()`, `aInt64`, and `pPS` (including `DashboardExtLayoutConfigureFile.widgetSeq=6`)
- Counts of 229 paths / 9 categories and SHA-256 match for `$RESEARCH_DIR/knowledge/specs/app/cloud-endpoints.json`
- `$RESEARCH_DIR/knowledge/specs/app/cloud-methods.json` 195/229 path method hints and SHA-256, and `$RESEARCH_DIR/knowledge/specs/app/cloud-api.openapi.json` OpenAPI 3.1.0 with 229 paths / 200 operations / 30 unknown, unique operationIds, present responses, and SHA-256 match
- Pinned provenance, source URLs, sizes, and SHA-256 values for `knowledge/specs/firmware/*.metadata.json` without requiring binary presence or network access
- `$RESEARCH_DIR/knowledge/specs/firmware/g2-hey-even.json` SHA-256 and keyword values (`hey_even` 567/100/1, `hi_even` 460/101/1), component hashes, and marker presence match
- Match between the metadata hashes and the hash table in `knowledge/specs/firmware/README.md`, and that firmware binaries are not tracked in git
- Optional cached-binary verification with `python3 knowledge/tools/update/fetch_firmware.py check --device all`
- Presence of required documentation and tool files
- Non-zero exit (exit 1) on failure, `OK ...` output on success

## 2. Protocol and app test suites

```bash
pnpm --dir packages/protocol test
pnpm --dir packages/react-native test
pnpm --dir packages/lc3 test
pnpm --dir apps/example-react-native test
```

Every expected byte string is written in the test itself. Protocol suites, in `packages/protocol/tests`:

| File | Verification |
|---|---|
| `crc16`, `crc32` | CRC-16/CCITT-FALSE, IEEE CRC-32 and custom CRC-32C vectors |
| `g2-frame` | AA header, fragmentation (231B → [2,229]), reassembly, CRC errors |
| `g2-proto` | protobuf negative varint, DevCfg Auth/TimeSync/Heartbeat, RingInfo/Unpair explicit 0, G2Setting Info/Report/Respond/echo |
| `even-hub` | Cmd 0..23, create/text/shutdown/heartbeat, image and menu page bytes, input events, success codes, Audio/IMU/Menu fields |
| `even-hub-image` | 4bpp BMP header/palette/tiles/fragments/page layout |
| `even-ai-proto` | CTRL/ASK/ANALYSE/REPLY/EVENT/HEARTBEAT/CONFIG, code-point splitting, VAD/HOME/HISTORY/SKILL/agents |
| `even-services-proto`, `even-protocols` | Note direction, Quicklist, Health, Teleprompt/Terminal/Dashboard/Menu, Translate/AudioReport/Notification/RingRelay |
| `dashboard-ext-layout` | layout protobuf (`widgetSeq` field 6)/hash/fragments/firmware limits |
| `efs-transmit-proto` | efs START 93B with the firmware's type, size and CRC, chunks/responses, notification and whitelist JSON/UTC |
| `even-ota` | custom CRC-32C vectors, tamper rejection, full EVENOTA verification from the external cache (opt-in) |
| `g2-ota-proto`, `r1-dfu-proto` | OTA golden frame, 232B fragmentation, ACK; DFU payload/response/SELECT parsing, 20B fragmentation |
| `ring-protocol` | legacy capture vectors, v2 CRC/encoding/decoding/per-module cmdWire, GoMore 64B pkey, health push/firmware/serial/reversed MAC |
| `gomore-local`, `gomore-demo` | local pkey determinism/priority, observed and demo health data, RAW merge/ACK exclusion/epoch ordering, complete ready JSON, RAW save/export/reset |
| `mock-backend` | translation/weather/schedule/note/quicklist/AI/dictation/conversation summary local mocks |
| `device-classifier` | G2/R1 name/side/pair key, G1 is UNKNOWN |
| `g2-mic-codec` | microphone packet splitting |
| `mini-json` | ADB BLE bridge JSON parsing/serialization/errors |

The app suites cover the feature owners, the OTA and DFU runners, bridge commands and every screen action. LC3 decoding is tested in `packages/lc3`.

## 3. ADB BLE bridge smoke test

Open the example app on a device or emulator, then run:

```bash
python3 knowledge/tools/adb_ble_bridge.py start
python3 knowledge/tools/adb_ble_bridge.py ping
python3 knowledge/tools/adb_ble_bridge.py status
python3 knowledge/tools/adb_ble_bridge.py connections
python3 knowledge/tools/adb_ble_bridge.py logs --limit 10
python3 knowledge/tools/adb_ble_bridge.py send g2 aa...   # Check error codes such as not_connected/unknown_role
python3 knowledge/tools/adb_ble_bridge.py stop
```

## 4. Physical device checklist (not yet performed)

This environment has no BLE adapter, so everything below requires a physical device. Each item maps to an HW/R1/G2 ID in [open-questions.md](../reference/open-questions.md).

### G2 + R1 connection

- [ ] Grant Android permissions (12+: `BLUETOOTH_SCAN`/`BLUETOOTH_CONNECT`; 11 and below: `ACCESS_FINE_LOCATION`), Bluetooth ON.
- [ ] Scan/classify G2 R/L and R1, connection to the G2 L auxiliary GATT (`6450/6402`).
- [ ] **Start G2+R1 offline pairing**: G2 DevCfg AUTH(cmd4/field3) → PIPE(5/4) → TIME(128/128) → CFG(2) ready.
- [ ] Accept the R1 SMP bonding dialog → bonding completes → v2 pairAuth(system subWire 8, `01`) → settings status(subWire 14/15) → timeSync(subWire 5 SET) → hrv(subWire 4) → G2 RING_INFO + linkToGlasses(subWire 10) ×2.
- [ ] G2 15-second DevCfg heartbeat, EvenHub 5-second heartbeat (`syncBoth=false` G2 heartbeat), L microphone standby.
- [ ] Disconnect/unpair/factory reset does not break the other connection.

### Protocol features

- [ ] G2Setting write/read ack, explicit 0/false fields applied (brightness/silent/wear/head-up/shortcut/units).
- [ ] EvenHub create/rebuild/text/image 4 tiles/IMU/menu/input events/shutdown.
- [ ] Even AI: Hey Even wake, ASK→ANALYSE→REPLY chunks, agent menu switching, HISTORY/SKILL, heartbeat/exit.
- [ ] Record per-keyword Hey Even invocations (`hey_even`/`hi_even`), misses/false triggers across accent and pronunciation variants, the `word` value in `codec wakeup`, manual invocation (long-press on the glasses temple TouchPad, on R1 the 2.3.2+ `Wake Even AI` gesture assignment and conditions with Dashboard/screen off/feature running, menu), Silent Mode, continuous listening, and 200 ms trimming behavior.
- [ ] G2 microphone: 205/204B packet reception after `AudioCtrCmd`, liblc3 PCM length/voice quality, stop.
- [ ] Notifications: NotificationListenerService → efs_transmit JSON upload → whitelist check → display/auto-dismiss/removal.
- [ ] Translate/Note/Quicklist/Teleprompt/Transcribe/Conversate/Navigation/Terminal/Dashboard/Menu/Health/Tracepoint/Logger/Onboarding/DashboardExt flows.
- [ ] DashboardExt layout upload cmd 0→1→2→3→4→5→6→7, timeout/response checks.
- [ ] R1 health/sport v2 commands and responses, RAW save/merge, sleep/sport/time-series display.
- [ ] GoMore `getAlgoKeyStatus`/`setAlgoKey` ack, RAW/local data still working when the local pkey is accepted or rejected, `health_ready.json`/RAW export/clear.
- [ ] G2 OTA 2.5.0.14 (6 components, CRC, block retries, final END reboot) / R1 DFU 2.5.0.0005 (init/data object, PRN 12, resume).
- [ ] ADB BLE bridge: real G2/R1 shared connection, `monitor` TX/RX, `logs`, `send` raw write, list removal on disconnect.
- [ ] On failure: save app logs (`logs --limit 300`) and bridge `traffic` hex, and feed them into test vectors/documents.

## 5. Known verification limitations

- No physical-device verification of BLE/OTA/DFU/LC3/DashboardExt/GoMore responses.
