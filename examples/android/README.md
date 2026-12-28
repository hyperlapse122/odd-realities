# Even Kotlin: example Android app

This is an independent reference implementation of a companion app for Even Realities G2 (glasses) + R1 (ring), for interoperability testing. It is not the official app (`com.even.sg`) and is not affiliated with or endorsed by Even Realities. It ports the analysis results for the official app `com.even.sg` 2.5.0 and G2 2.5.0.14 / R1 2.5.0.0005 firmware into pure Kotlin + Jetpack Compose. It contains 0 Java source files. **This historical native app is a protocol research and regression reference. The React Native example is in `apps/example-react-native` and the portable protocol package is in `packages/protocol`.** The protocol compatibility reference for the wire protocol is [knowledge/docs/protocols/communication.md](../../knowledge/docs/protocols/communication.md), [gomore.md](../../knowledge/docs/protocols/gomore.md), and [firmware-ota.md](../../knowledge/docs/protocols/firmware-ota.md), and the schema is in [knowledge/specs/proto/README.md](../../knowledge/specs/proto/README.md).

The main scenario is **simultaneous use of G2 (right R command channel + left L microphone) and R1**. G1 is not supported. There is no Even account, login, token, or session concept, and translation, weather, calendar, notes, quicklist, Even AI/ASR responses, and GoMore health data run through local test doubles or built-in engines in the app. BLE/GATT/frames/protobuf/file service/notifications/EvenHub image, IMU, and menu/OTA/DFU/authentication handshake use the same wire protocol as real devices. The app operates from initial pairing without the official app, an account, or an internet connection. Local mocks are test doubles for offline protocol testing. Use this app only with devices you own and in compliance with applicable laws and terms.

## Feature summary

### Connection and session

- BLE scan: G2 (`Even G2_…_L/R_…`), R1 (`EVEN R1_…`, `B210…`, `DfuTarg`), G1 is UNKNOWN
- G2: R command channel `5450/5401/5402` + L auxiliary channel (microphone `6450/6402`, raw 205 B LC3)
- G2 session: DevCfg AUTH (4/3, local offline) → PIPE_ROLE_CHANGE (5/4) → TIME_SYNC (128/128) → G2Setting CFG_REQ → 15-second heartbeat
- R1: BAE8 GATT, Android SMP bonding (`createBond`+`awaitBond`) + v2 pairAuth (system subWire 8, `01`) → health/system settings status (subWire 14/15) → timeSync (subWire 5, SET) → HRV (subWire 4) → G2 `RING_INFO`/`linkToGlasses` (system subWire 10) ×2 → `getAlgoKeyStatus` (subWire 11)
- Simultaneous G2/R1 connect, disconnect, reset, and unpair, plus fully offline pairing (`startOfflinePairing()`)

### Protocol implementation

- `protocol/G2Frame.kt`: AA frames (CRC-16/CCITT-FALSE, fragmentation/reassembly); `G2Proto.kt`: full DevCfg (0x80) + G2Setting (0x09)
- `EvenHubProto.kt` + `EvenHubImage.kt`: official 27-field EvenHub (0xE0) Cmd 0..23, 4bpp BMP (118 B header) 288x128 2x2 tiles, 4096 B fragment streaming/REBUILD, IMU, menu, audio control, 5-second heartbeat
- `EvenAiProto.kt`: Even AI (0x07) question → analysis → streaming response → heartbeat/end, agent menu/switch, HISTORY, SKILL UI model (responses are local)
- `EvenProtocols.kt`: Translate(0x05), Note(0x12), Quicklist(0x0C), Health(0x0E), SyncInfo(0x0D), ModuleConfig(0x20), Notification(0x04), AudioReport(0x13), RingRelay(0x91), GlassesCase(0x81)
- `EvenServicesProto.kt`: Teleprompt(0x06), Navigation(0x08), Transcribe(0x0A), Conversate(0x0B), Dashboard(0x01), Menu(0x03), Terminal(0x30), Onboarding(0x10), Logger(0x0F), Tracepoint(0x11), DashboardExt(0x1F)
- `EfsTransmitProto.kt` + `NotificationFileJson.kt`: efs_transmit (0xC4/0xC5/0xC6) file service, JSON notification/allowlist upload and CRC. Android notifications use the official file path first, with an EvenHub overlay fallback on failure
- `RingProtocol.kt`: R1 v2 (5 B outer CRC32 + 12 B model CRC16) and legacy 15 B decoder, commands/health push/firmware/serial/reversed MAC/GoMore algoKey
- `RingV2Codec.kt`, `R1HealthProtocol.kt`, `Lc3Decoder.kt`, `DashboardExtLayout.kt`: R1 v2 system/health, LC3→PCM JNI, DashboardExt layout protobuf
- `gomore/GoMoreLocal.kt`, `GoMoreRawStore.kt`: 64-character local pkey, immediately usable health data, persistent RAW TSV storage/merge/export, `health_ready.json` export
- `Proto.kt`: dependency-free protobuf wire codec (proto2 explicit zeros via `*Always`)

### Firmware, offline authentication, and OTA/DFU

- Legacy Kotlin offline verification pins with SHA-256: G2 2.5.1.12 EVENOTA 6 components 4.63 MB, R1 2.5.0.0005 `application.bin` 619 KB + `application.dat` 141 B. Firmware binaries remain Even Realities property and are not committed or bundled. Download them on demand from pinned official URLs after hash verification with `python3 knowledge/tools/update/fetch_firmware.py ensure --device all` and `python3 knowledge/tools/update/fetch_firmware.py ensure --device g2 --version 2.5.1.12`; the default cache is `$HOME/.cache/odd-realities/firmware` (`EVEN_FIRMWARE_CACHE` or `EVEN_FIRMWARE_DIR` overrides).
- `EvenOta.kt`: EVENOTA magic/TOC/trailer/128 B component header/custom CRC-32C (MSB-first poly `0x1EDC6F41`, init 0)/main preamble/bootloader/case verification
- `G2OtaProto.kt` + `FirmwareUpdater.kt`: separate OTA AA-0x21 envelope, 232 B fragments, 4096 B blocks, BEGIN/FILE_CHECK/BLOCK/END, MTU≥243, heartbeat 5401
- `R1DfuProto.kt` + `FirmwareUpdater.kt`: Nordic Secure DFU (FE59), buttonless 8EC90003, 20 B packets, PRN 12, `.dat/.bin` sent as-is, object retry/resume
- Details: [firmware-ota.md](../../knowledge/docs/protocols/firmware-ota.md), [gomore.md](../../knowledge/docs/protocols/gomore.md)

### UI: bottom 8 tabs

**Device · Status · AI · Apps · Tools · Settings · Console · Info**

- **Device**: permissions/scan, G2+R1 offline pairing, G2/R1 connection, device list
- **Status**: G2/R1 status, battery, health, microphone, and logs
- **AI**: Hey Even test double, session, question/response, agent menu/selection/home, HISTORY/SKILL, LC3→PCM decoding
- **Apps**: 12 sections (translate/notes/quicklist/teleprompt/dictation/conversation/navigation/terminal/dashboard and menu/image and HUB/health and device/firmware)
- **Tools**: sample notifications/presets/notification settings, Android notification access, allowlist send/disable/reset, ADB BLE bridge, test-double translation/weather and calendar/notes/quicklist, pairing management
- **Settings**: all G2 settings, R1 shortcuts, reset/unpair
- **Console**: raw frame send/screen text/communication log
- **Info**: protocol summary/limitations

### ADB BLE bridge (debug, shares the app connection)

A localhost JSON-lines TCP bridge that **shares** the G2 R/L and R1 GATT connections the app has already established, so packets can be monitored and injected. The host CLI is [`knowledge/tools/adb_ble_bridge.py`](../../knowledge/tools/adb_ble_bridge.py) at the repository root; see [adb-ble-bridge.md](../../knowledge/docs/protocols/adb-ble-bridge.md) for details.

## Native LC3 decoder

The Android build compiles `even_lc3_jni.c` and the repository's vendored
`google/liblc3` source using CMake 3.22.1 and Android NDK 27.1.12297006. It creates the
arm64-v8a and x86_64 libraries during the build. The liblc3 source and its
Apache-2.0 license are in `apps/example-react-native/modules/even-lc3/cpp/liblc3`. The build
needs that directory from the same checkout.

## Build and test

```bash
cd examples/android
export ANDROID_HOME="$HOME/.local/share/android-sdk"
export GRADLE_USER_HOME="$HOME/.gradle"
./gradlew --no-daemon testDebugUnitTest assembleDebug
# APK: app/build/outputs/apk/debug/app-debug.apk
```

- `EvenOtaTest` reads the G2 bundle from the external firmware cache. When the cache is absent, those two fixture tests skip with an explicit absent-cache message; run `python3 knowledge/tools/update/fetch_firmware.py ensure --device g2 --version 2.5.1.12` to populate and verify the cache.

- AGP 9.5.3 / Kotlin Compose plugin 2.5.0 / Compose BOM 2026.12.00 / Gradle 9.9.4 / compileSdk 37.2 / minSdk 28 / targetSdk 36
- Baseline result: **84 tests, 0 failures**, `assembleDebug` succeeds. Test scope is chapter 2 of [testing-and-verification.md](../../knowledge/docs/operations/testing-and-verification.md).
- Debug APK installed on an Android 16 (API 36) AVD `even_test`, and the 8 tabs and 12 app sections were confirmed to render. BLE and OTA/DFU on actual G2/R1 hardware are unverified because this environment has no adapter.
- Use the NDK commands in chapter 3 of [testing-and-verification.md](../../knowledge/docs/operations/testing-and-verification.md) only when the liblc3 JNI must be rebuilt.

## Known limitations and unconfirmed items

- Physical-device verification of G2/R1 BLE, pairing, OTA/DFU, LC3 stream, DashboardExt upload, and GoMore responses has not been performed. G2 2.5.0.14 is `hardwareValidated:false`.
- Firmware binaries are no longer bundled. `EvenOtaTest` reads the external cache, and the legacy G2 controller expects a verified copy at `cacheDir/firmware/g2/2.5.1.12/bundle.bin` on the device. The legacy Kotlin R1 DFU button remains disabled pending validation of physical transfer and signer authenticity.
- Real AI/ASR/translation/weather/calendar servers are replaced by local test doubles (no account or login). GoMore/health uses a local built-in engine and R1 RAW data, with no server or API.
- R1 health v2 daily/sleep/point/allDay layouts are documented in `knowledge/docs/protocols/r1-health.md`. Some example parsers are best-effort and always preserve the raw frame (raw hex).
- Some commandId values for Teleprompt/Transcribe/Conversate/Navigation/Onboarding/Logger/Tracepoint/DashboardExt are missing from the AOT and fall back to 0 by default, with field-based identification.
- Quicklist foreground is confirmed through the commandId/action/outcome enums, but the example keeps only the parser. pairDelete (v2 subWire 19) is documented only up to the firmware handler, and phoneStatus is not in the 2.5.0 v2 enum. The R1 pKey checksum is confirmed as CRC-32C; the reserved slot meaning, acceptance of the local pkey on a physical device, and ESDK are unconfirmed. R1 health/sleep/period layouts are documented in `knowledge/docs/protocols/r1-health.md`.
- Full list: [open-questions.md](../../knowledge/docs/reference/open-questions.md). Rebuild instructions: [rebuild-guide.md](../../knowledge/docs/implementation/rebuild-guide.md).

## Source layout

```
app/src/main/java/com/even/kotlin/
  protocol/   frames, protobuf, service builders/parsers, OTA/DFU, R1 v2/GoMore, LC3, DashboardExt
  ble/        BleGattClient, EvenBleController, FirmwareGatt, FirmwareUpdater
  gomore/     GoMoreLocal, GoMoreRawStore
  debug/      AdbBleBridge, MiniJson, BleBridgeControlReceiver
  model/      Models, DeviceClassifier
  data/       SettingsStore
  mock/       MockBackend
  notify/     NotificationForwardService
  ui/         AppRoot (8 tabs), screens, components, theme
app/src/main/cpp/                 even_lc3_jni.c (legacy JNI wrapper; liblc3 sources moved to apps/example-react-native/modules/even-lc3/cpp/liblc3/)
app/src/main/cpp/CMakeLists.txt  arm64-v8a and x86_64 source build
app/src/main/assets/              no firmware binaries; metadata lives in knowledge/specs/firmware/
app/src/test/java/com/even/kotlin/  unit tests 19 files/84 tests
```

## Third-party notices

- `liblc3`: Google, Apache-2.0. See `apps/example-react-native/modules/even-lc3/cpp/liblc3/` and [LICENSE](../../apps/example-react-native/modules/even-lc3/cpp/liblc3/LICENSE).
- Firmware binaries remain the property of Even Realities, are not committed or redistributed here, and are downloaded on demand from pinned official URLs after hash verification. Provenance and hashes are in [knowledge/specs/firmware/README.md](../../knowledge/specs/firmware/README.md).
- Public reference repositories are recorded in [external-repos.md](../../knowledge/docs/reference/external-repos.md).
