# Testing and verification

For SDK checks, see the [contributor guide](../../../CONTRIBUTING.md). This historical guide covers the legacy Kotlin app (`examples/android`) and the repository tools, the emulator procedure, and the checklist for items that can only be verified on physical hardware. Passing tests verifies logic, not hardware.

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

## 2. Example app build and unit tests

```bash
cd examples/android
export ANDROID_HOME="$HOME/.local/share/android-sdk"
export GRADLE_USER_HOME="$HOME/.gradle"
./gradlew --no-daemon testDebugUnitTest assembleDebug
# APK: app/build/outputs/apk/debug/app-debug.apk
```

Baseline results (2026-12-16, 2.5.0 baseline):

- **84 tests, 0 failures**: 84 `@Test` methods across 19 test files. Gradle writes results to `app/build/test-results/testDebugUnitTest/*.xml`.
- `assembleDebug` BUILD SUCCESSFUL, debug APK about 34 MB.
- `./gradlew --no-daemon lintDebug` BUILD SUCCESSFUL: 0 errors, 33 warnings, 6 hints (baseline run).
- Build environment: AGP 8.13.1 / Kotlin 2.2.20 / Compose BOM 2025.10.01 / Gradle 8.13 / compileSdk·targetSdk 36 / minSdk 28 / buildTools 36.0.0.

Test files and verification scope:

| File | Verification |
|---|---|
| `Crc16Test` | CRC-16/CCITT-FALSE vectors |
| `G2FrameTest` | AA header, fragmentation (231B → [2,229]), reassembly, CRC errors |
| `G2ProtoTest` | protobuf negative varint, DevCfg Auth/TimeSync/Heartbeat, RingInfo/Unpair explicit 0, G2Setting Info/Report/Respond/echo |
| `EvenHubTest` | Cmd 0..23, create/text/shutdown/heartbeat, input events, success codes, Audio/IMU/Menu fields |
| `EvenHubImageTest` | 4bpp BMP header/palette/tiles/fragments/page layout |
| `EvenAiProtoTest` | CTRL/ASK/ANALYSE/REPLY/EVENT/HEARTBEAT/CONFIG, code-point splitting, VAD/HOME/HISTORY/SKILL/agents |
| `EvenServicesProtoTest` | Note direction, Quicklist, Health, Teleprompt/Terminal/Dashboard/Menu and other service packages |
| `EvenProtocols` suite/EfsTransmitProtoTest | Translate/AudioReport/Notification/RingRelay, efs START 93B/chunks/responses, notification and whitelist JSON/CRC/UTC |
| `EvenOtaTest` | custom CRC-32C vectors, full 2.5.0.14 EVENOTA verification from the external cache (skips with an absent-cache message), tamper rejection |
| `G2OtaProtoTest` | CRC16 golden frame, 232B fragmentation, ACK fixture |
| `R1DfuProtoTest` | DFU payload/response/SELECT parsing, 20B fragmentation |
| `RingProtocolTest` | legacy capture vectors, v2 CRC/encoding/decoding/per-module cmdWire, GoMore 64B pkey, health push/firmware/serial/reversed MAC |
| `GoMoreLocalTest` | local pkey determinism/priority, immediate health data, RAW merge/ACK exclusion/epoch ordering, ready JSON/control-character escaping, RAW save/export/reset |
| `GoMoreDemoTest` | service demo / R1 v2 health commands and parsers |
| `MockBackendTest` | translation/weather/schedule/note/quicklist/AI/dictation/conversation summary local mocks |
| `DeviceClassifierTest` | G2/R1 name/side/pair key, G1 is UNKNOWN |
| `G2MicCodecTest` | LC3 frame splitting/PCM state |
| `DashboardExtLayoutTest` | DashboardExt layout protobuf (`widgetSeq` field 6)/hash/fragments |
| `MiniJsonTest` | ADB BLE bridge JSON parsing/serialization/errors |

## 3. Legacy JNI build

The legacy Android example builds the JNI wrapper for arm64-v8a and x86_64
from the same liblc3 C sources as the Expo audio module. See the
[Android build guide](../../../examples/android/README.md) for the NDK
and CMake versions. Do not check generated libraries into Git.

## 4. Emulator smoke test

Because there is no BLE hardware, this verifies only UI, bridge, and state rendering. The baseline AVD name is `even_test` (API 36).

```bash
export ANDROID_HOME="$HOME/.local/share/android-sdk"
ADB="$ANDROID_HOME/platform-tools/adb"
setsid -f "$ANDROID_HOME/emulator/emulator" -avd even_test -no-window -no-audio \
  -no-boot-anim -gpu swiftshader_indirect -no-snapshot-save </dev/null >/tmp/even_emu.log 2>&1
# Wait for boot completion
until [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do sleep 2; done
"$ADB" install -r examples/android/app/build/outputs/apk/debug/app-debug.apk
"$ADB" shell am start -n com.even.kotlin/.MainActivity
# Bottom tabs at y≈2270 on a 1080x2400 screen: Device x≈77, Status 231, AI 385, Apps 540, Tools 694, Settings 848, Console 1002, Info 1156
"$ADB" shell input tap 540 2270   # Apps tab: verify 12 sections render
"$ADB" shell input tap 694 2270   # Tools tab: no account UI, ADB bridge/mock tools present
"$ADB" logcat -d | grep -E "FATAL EXCEPTION|AndroidRuntime" || true
"$ADB" emu kill
```

ADB BLE bridge protocol smoke test (shared BLE connections are empty on the emulator):

```bash
python3 knowledge/tools/adb_ble_bridge.py start
python3 knowledge/tools/adb_ble_bridge.py ping
python3 knowledge/tools/adb_ble_bridge.py status
python3 knowledge/tools/adb_ble_bridge.py connections
python3 knowledge/tools/adb_ble_bridge.py logs --limit 10
python3 knowledge/tools/adb_ble_bridge.py send g2 aa...   # Check error codes such as not_connected/unknown_role
python3 knowledge/tools/adb_ble_bridge.py stop
```

Baseline smoke checks: 8 tabs render, no FATAL, local data shown on the Health/Device tabs, no account card on the Tools tab, translation mock works, bridge ping/status/logs/error handling.

## 5. Physical device checklist (not yet performed)

This environment has no BLE adapter, so everything below requires a physical device. Each item maps to an HW/R1/G2 ID in [open-questions.md](../reference/open-questions.md).

### G2 + R1 connection

- [ ] Grant Android permissions (12+: `BLUETOOTH_SCAN`/`BLUETOOTH_CONNECT`; 11 and below: `ACCESS_FINE_LOCATION`), Bluetooth ON.
- [ ] Scan/classify G2 R/L and R1, automatic connection to the G2 L auxiliary GATT (`6450/6402`).
- [ ] **Start G2+R1 offline pairing**: G2 DevCfg AUTH(cmd4/field3) → PIPE(5/4) → TIME(128/128) → CFG(2) ready.
- [ ] Accept the R1 SMP bonding dialog → `awaitBond` succeeds → v2 pairAuth(system subWire 8, `01`) → settings status(subWire 14/15) → timeSync(subWire 5 SET) → hrv(subWire 4) → G2 RING_INFO + linkToGlasses(subWire 10) ×2.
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

## 6. Known verification limitations

- No physical-device verification of BLE/OTA/DFU/LC3/DashboardExt/GoMore responses.
- `lintDebug` passes but leaves 33 warnings / 6 hints. Clean them up if any item is promoted to an error.
- The emulator smoke test only shows UI crashes/rendering and the bridge JSON protocol. With no BLE radio, `connections` is empty.
