# Example app

`apps/example-react-native` is the Expo integration harness for the Odd Realities SDK. The session layer owns stable scan, per-device connect, G2 right/left links, G2 authentication with TypeScript DevCfg/G2FrameCodec frames, R1 pairAuth, and G2/R1 time sync from explicit device-local clock/timezone providers. The `tools-settings` feature owner adds Tools, remaining G2 Settings, and Console/raw logging with explicit presenter/action contracts and a portable local storage port. The [AI](src/features/even-ai/README.md) and [Apps](src/features/g2-apps/README.md) tabs prefer on-device Apple Foundation Models on native iOS and default to deterministic demo responses on other platforms. Use [local AI and speech on an emulator](#local-ai-and-speech-on-an-emulator) to opt in to host inference. Callers can also pass `providers: { mode: 'local', ai, asr }` to `createAppCompanionSession`.

- Application ID: `com.oddrealities.example` on iOS and Android.
- The native tabs are Home, Talk, Library and Gear. Gear contains Devices, Status, Settings, Tools, Console and Info.
- Native dependencies: `react-native-ble-plx` 3.5.1, EvenAudio, `@hyperlapse122/odd-realities-lc3` (EvenLc3), SDK bindings EvenBond and EvenDiscovery, and the Android-only local EvenNotifications module are linked with Expo config. Hardware BLE is the default transport.
- The emulator bridge supplies synthetic lens addresses for R1-to-G2 binding. R1 pairAuth establishes a modeled bond, and the stock R1 firmware must acknowledge binding. The app reports OS bonding as skipped throughout this flow.
- OS R1 bonding uses EvenBond on Android hardware only. iOS exposes CoreBluetooth UUIDs, not MAC addresses, so OS bonding and real R1-to-G2 binding stay unavailable there; ring binding reports that restriction explicitly.
- Session state resets on restart. Feature data survives a restart as files in the app Document directory (`src/storage/document-storage.ts`): Tools settings in `tools_settings.json` (notification preferences/whitelist, notes, quicklist, weather/calendar edits, last translation, ring ownership), G2 Apps notes and quicklist in `g2_apps_data.json`, and GoMore data in transport-scoped `go_more_raw.hardware.tsv`, `go_more_raw.renode.tsv` or `go_more_raw.unknown.tsv`, transport-scoped `go_more_raw_export.<backend>.tsv`, `health_ready.json`, and `gomore_pkey.txt`. Each write goes to a temporary file that then replaces the old one, and read or write failures appear as the feature's storage error. An Android OS bond is OS-owned state that can also survive. Signal and console logs are bounded and redact auth payloads, keys, and tokens.
- Firmware: Info states that firmware is not bundled and is fetched on demand from the official pinned URLs. Nothing is downloaded at launch. The Firmware panel shows the connected versions separately from the G2 2.5.1.12 and R1 2.5.1.0007 packages. Hardware R1 DFU remains unavailable because signer authenticity and physical transfer have not been verified. The Terminal demo uses BLE. For remote access use the [official pairing flow](../../knowledge/docs/analysis/release-251.md).
- Not used: EAS, `expo-updates`, Expo Go, Appium, Maestro, Detox, or any production mock connection.

On Android 17 or later, allow local network access when connecting to a bridge.

## Navigation

Expo Router loads [the root stack](src/app/_layout.tsx). Home opens common tasks and the connection selector. Talk hosts the Even AI session. Library organizes the twelve glasses and ring workflows by what you want to do. Each opens on its own stack screen. Gear holds device discovery and offline pairing, link status, device settings, notification and maintenance utilities, the console, and app information. The session stays mounted while navigating or resizing the window.

Gear → Tools opens twelve tasks. Gear → Settings opens seven. Each opens a separate page at `/more/[area]/[task]`, so notification composition and device configuration do not share a scrolling form. Use the parent button to return to the task list.

System appearance follows the OS. SwiftUI and Jetpack Compose controls live in [nativeControls.native.tsx](src/screens/nativeControls.native.tsx). Feature screens supply labels and actions. The Node test renderer uses [App.tsx](App.tsx) and a separate control adapter.

## Setup

Run from the repository root:

```sh
pnpm install
pnpm build
pnpm --filter @odd-realities/example typecheck
pnpm --filter @odd-realities/example test
pnpm --filter @hyperlapse122/odd-realities-emulator build
pnpm --filter @hyperlapse122/odd-realities-emulator typecheck
pnpm --filter @hyperlapse122/odd-realities-emulator test
```

The Node integration tests for the shared companion session live in `apps/emulator/tests/vitest/companion-session.test.ts` and drive `EmulatorGattTransport` against the real Node addon running the original firmware on Renode, so build the emulator native addon first and fetch the firmware. Unit tests for the session, redaction, config boundary, snapshots, and state injection live in `apps/example-react-native/tests/session/`.

Required host tools for native evidence: Node, pnpm, Xcode, CocoaPods, `xcodegen`, Android SDK/platform-tools, `adb`, Python 3, and a booted iOS Simulator plus Android emulator. `python3` is used only with the standard library; the Android driver runs only `adb` and Python stdlib.

## Session boundaries

`sessionDiagnostics(session.getSnapshot())` produces a read-only report from the current SDK snapshot. It includes the backend, observed connection phases, MTUs, G2 firmware version strings, setup operation states and GATT service and characteristic UUIDs already discovered by the native BLE transport. Transports that do not expose the inventory report it as unavailable. It does not initiate BLE discovery or writes. Device IDs, error text, logs, packet data and feature payloads are excluded. R1 firmware is not included because it is owned by the Example's health feature rather than the SDK session snapshot. Treat the report as a snapshot, not evidence that a command or a physical device was tested.

```ts
import { sessionDiagnostics } from '@hyperlapse122/odd-realities-react-native/session';

const report = sessionDiagnostics(session.getSnapshot());
```

`CompanionSession` owns transport selection, scan, per-role link lifecycle and epochs, bounded per-role operation queues, and immutable snapshot publication. Protocol owners use the narrow `SessionHost` and `ProtocolOwner` interfaces in `packages/react-native/src/session/session-host.ts` for logging, redaction, error state, clock/timeout, current-link fencing, active-link lookup, admission, and bond-capable transport access.

- `packages/react-native/src/session/g2-protocol.ts`: G2 DevCfg/G2Setting magic sequencing, response correlation, auth/pipe/time/config session sequence, brightness/silent/wear actions, and left/right G2 notification state. `packages/react-native/src/session/g2-link.ts` is the shared per-session G2 message and encoded-write capability (fragmented raw frames, sync id, reassembly/CRC, TX/RX logs, stale-link fencing).
- `packages/react-native/src/session/r1-protocol.ts`: R1 OS bonding, pair/time sequence, retry/time actions, and correlated ACK waiters. `packages/react-native/src/session/r1-link.ts` is the shared per-session R1 message and encoded-write capability (sequence id, raw writes, decode/logging, stale-link fencing).
- `packages/react-native/src/session/response-waiters.ts` and `packages/react-native/src/session/operation-queue.ts`: generation/epoch-scoped response waiters with timeout/cancellation and the bounded per-role FIFO admission queue.
- `packages/react-native/src/session/device-clock.ts`: the timers for everything a device does. They run on phone time, and on the emulator bridge's device time while an emulator socket is attached.
- `packages/react-native/src/session/types.ts`: immutable snapshot shapes, idle states, and pure state patch helpers shared by the coordinator and protocol owners.

Feature owners consume the existing `G2Link`/`R1Link` instances, `ResponseWaiterSet`, and `SessionHost` without adding protocol state or waiters to `CompanionSession`.

## Tools, Settings, and Console feature boundaries

- `src/features/tools/feature.ts` exports `ToolsSettingsFeature` (and `createToolsSettingsFeature`). It implements the G2/R1 feature-owner contracts from `packages/react-native/src/session/base.ts`, consumes `SessionHost`, `G2Link`, `R1Link`, an optional `ToolsSettingsStorage`, an optional `NotificationCapabilityPort`, and optional `ToolsSessionControl`, and exposes `actions`, `presenters`, `load`, `reset`, and `dispose`. `handleG2Message` routes G2 right-lens messages for `UI_SETTING`, `SERVICE_MODULE_CONFIGURE`, `UI_NOTIFICATION`, `UX_EVEN_FILE_CMD`/`RAW`/`EXPORT`, and `UI_EVENHUB`.
- `src/features/tools/settings-controller.ts` encodes remaining G2 settings with `InfoFromAppBuilder`/`G2SettingProto` (brightness/auto, silent, wear, head-up/calibration, display X/Y/app page, shortcuts, dominant hand, units/format) plus `ModuleConfigProto` language index and dashboard auto-close, correlated with device acknowledgements and reports. Battery/charging/firmware flow through snapshots.
- `src/features/tools/notifications-controller.ts` owns product notification state, DND filtering, duplicates/updates, dismissed notification clearing, whitelist management, notification JSON, and the EFS start/header/data/result-check lifecycle; `NotificationProto` control/whitelist/check bytes are pinned by tests.
- `src/features/tools/tools-controller.ts` owns local mock translation/notes/quicklist/weather/calendar editing, text display, pairing/offline-pairing requests, RING_INFO, unpair ownership cleanup, and explicit unsupported states.
- `src/features/tools/adb-bridge.ts` and `adb-bridge-controller.ts` own the ADB BLE bridge protocol (the Kotlin `AdbBleBridge` command set, replies, error codes, and `traffic` events) and run its commands against the session's live links.
- `src/features/tools/console-controller.ts` owns real raw G2/R1 frame writes with strict even-length hex validation, send-text/EvenHub page commands, sample text-picture image display/rebuild, quick G2/R1 commands, binding, and log clearing. Raw logging filters are pure functions in `presenter.ts`/`hex.ts`.
- `src/screens/ToolsScreen.tsx`, `SettingsScreen.tsx`, and `ConsoleScreen.tsx` render from an injected `presenter` and `actions` only, use `ui.tsx` components, keep stable parity `action-tools-*`/`action-settings-*`/`action-console-*` testIDs, and show ordered errors/state. No screen reads session internals directly.
- Every testID in `parity/actions.json` renders on the control for that Kotlin action. `tests/app/app-integration.test.tsx` ("renders every parity action testID") walks each tab and Apps section and fails when one is missing. Its `STATE_DEPENDENT` table names the state a control needs, such as a running scan or a row in a list; add an entry there when a new parity control renders only in some state.
- `modules/even-notifications` owns only Android notification-listener binding, permission/access status, interruption filter, and bounded raw captured events. Product state, duplicates, whitelist JSON, and the G2 file protocol stay in TypeScript. It makes no background-service delivery promise after the JS runtime is suspended or the process ends, and iOS reports the public API unavailable.
- `modules/even-adb-bridge` owns only the Android localhost socket and the adb broadcast receiver for the ADB BLE bridge. See its README for usage.

## App configuration and emulator extra

`app.json` stays free of emulator defaults. `app.config.cjs` wraps it and maps two explicit build-time variables into Expo Constants `extra.evenEmulator`:

- `EVEN_EMULATOR_WS_URL` (`ws://` or `wss://` loopback bridge URL)
- `EVEN_EMULATOR_TOKEN` (per-run bridge token)

The app accepts only a bridge that runs the original firmware on Renode. It refuses a connection whose metadata does not say backend `renode` and `executesFirmware: true`, and shows why.

No emulator transport is created when both are unset: the app uses hardware BLE. When any variable is present but the emulator config is partial or invalid, the app shows a visible config error and creates no transport; it never falls back to hardware. Release builds embed the resolved `app.config` through `expo-constants` at native build time.

## Native outputs

`ios/` and `android/` are generated by `expo prebuild --clean` and ignored by `apps/example-react-native/.gitignore`. Do not edit or commit generated native files. `app.json` and `app.config.cjs` are the sources for bundle ID, BLE permissions, dark UI style, iOS ATS local networking, Android cleartext traffic, and the emulator extra.

`react-native-ble-plx` adds the iOS Bluetooth usage description and Android BLE permissions through its config plugin. Android cleartext traffic is set only through `expo-build-properties` in `app.json`.

## Repeatable native evidence

The native evidence orchestrator starts an emulator bridge fixture per platform. It needs Renode and the G2 and R1 images in the firmware cache. The fixture launches `apps/emulator/native/even-emu bridge`, reads one startup JSON line, writes a read-only emulator snapshot/event evidence file, configures `adb reverse tcp:<port> tcp:<port>` for Android from the startup port, and always stops the bridge server. The fixture URL and token are passed to prebuild and the native Release build so they are embedded in `app.config`; the evidence validator confirms the embedded config matches the fixture and never logs the token.

Evidence commands build Release artifacts with embedded JavaScript and no runtime Metro dependency, install and launch the app, and run the real G2/R1 vertical flow: scan devices, connect G2 right, assert authenticated plus time-synced G2 state, connect G2 left, connect Ring R1, assert paired and time-synced R1 state, then send G2 time, brightness 80, silent toggle, wear toggle, and ring time sync from Status. Drivers capture screenshots and UI trees/logs at each flow step, then traverse and assert all eight tabs in order. The orchestrator validates the raw emulator evidence file (snapshot and `wire_in` events decoded by an independent raw G2/R1 frame parser) in addition to UI artifacts.

iOS default device UDID is `98415AB3-603D-4E3D-82B1-5D5D2C8A3926`; override with `IOS_SIM_UDID`.

```sh
pnpm --filter @odd-realities/example smoke:ios
# equivalent: node apps/example-react-native/scripts/native-evidence.mjs ios
```

Android default serial is `emulator-5554`; override with `ANDROID_SERIAL`. The Gradle script uses the stock React Native NDK by default. If a host only has a different installed NDK, pass it through the script's property forwarding:

```sh
ANDROID_NDK_VERSION=28.2.13676358 pnpm --filter @odd-realities/example smoke:android
# equivalent: ANDROID_NDK_VERSION=28.2.13676358 node apps/example-react-native/scripts/native-evidence.mjs android
```

Run both platforms sequentially:

```sh
pnpm --filter @odd-realities/example verify:native
```

Evidence is written under `apps/example-react-native/artifacts/` by default; override with `EVIDENCE_DIR`.

- iOS: `artifacts/ios/` contains the Release `.app`, embedded JS bundle, `info-plist.json`, `artifact.json`, `emulator-evidence.json`, `emulator-evidence-summary.json`, `simctl-install.log`, `simctl-launch.log`, `xcodebuild-release.log`, `xcodebuild-ui.log`, `results.xcresult`, exported `attachments/` with per-step and per-tab screenshots/UI trees, `xcresult-summary.json`, and `device.log`.
- Android: `artifacts/android/` contains `prebuild.log`, `gradle.log`, `artifact.json`, `emulator-evidence.json`, `emulator-evidence-summary.json`, `smoke.log`, and `device/` with `step-*.xml`/`step-*.png`, per-tab XML trees/screenshots, `flow.log`, `device.log`, and `summary.json`.

Artifact validation checks the embedded JS bundle, fixed bundle/application ID, ATS/cleartext config, BLE plugin permissions/Pod/dex native classes, embedded emulator config matching the fixture, per-step UI states, semantic raw log labels, all eight tab trees/screenshots and PNG signatures, firmware note text, emulator snapshot/event evidence with raw G2 DevCfg/G2Setting and R1 frame assertions, and the xcresult pass result. Evidence builds assert backend `renode` and `executes_firmware: true` in both the UI and emulator evidence.

### Planted failure control

`PLANT_FAILURE=1` adds a deliberately absent sentinel assertion after the normal flow and tab traversal and must return nonzero on both platforms:

```sh
PLANT_FAILURE=1 node apps/example-react-native/scripts/native-evidence.mjs ios
PLANT_FAILURE=1 ANDROID_NDK_VERSION=28.2.13676358 node apps/example-react-native/scripts/native-evidence.mjs android
```

On iOS the sentinel is compiled into the XCUITest with `SWIFT_ACTIVE_COMPILATION_CONDITIONS`; on Android the Python smoke driver asserts the missing sentinel after the normal flow and 8-tab walk. The control writes evidence under `artifacts/ios-planted/` and `artifacts/android-planted/` and exits nonzero when the control triggers; if it exits zero, the control is broken. Normal runs must exit 0 with all assertions passing.

## Native action matrix

The action matrix runs every parity action (`parity/actions.json`) on the Release app and checks each one on raw bridge evidence. The table is `e2e/action-matrix.mjs`, with one entry per action, in run order. Each entry gives the precondition steps, the testID to tap, and what must hold after the tap:

- G2 control messages the app wrote, decoded from `wire_in`: service id, protobuf command id, payload field, and, where the input is typed, a nested field value (brightness 37 must reach the wire as 37).
- R1 app frames by module/cmd/sub, raw writes on a characteristic (exact bytes, or any bytes for firmware streams), or bridge commands such as `scan_start` and `disconnect`.
- Emulator device state from the snapshot.
- For phone-local actions, `quiet`: no write and no bridge command other than the listed heartbeat streams.
- What the app shows. A UI proof is never enough on its own for a pass; a phone-local action passes on `quiet` plus what it shows. A UI check reads the current text, so text left by an earlier action can satisfy it; the raw expectation is what ties a pass to the tap.

An action that cannot work on the emulator or on a platform is marked `unsupported_by_emulator` or `unavailable_on_platform`, with a reason, and the entry asserts the app shows that reason. Such an entry is `passed` when the app shows the reason. `tests/matrix/action-matrix.test.ts` fails when the table drifts from the parity list or breaks these rules.

The firmware entries run last. The Release app downloads the pinned bundles and runs real R1 Secure DFU and G2 EVENOTA against the emulated devices, which takes minutes, so each entry proves the data phase is running (DFU packet writes, OTA frames on the left lens, the emulator transfer state) and `clear-ota-state` then cancels both. A started DFU leaves the emulated ring in its bootloader, so no ring action can follow it.

Precondition steps can restore a link (`ensure`) or drop one (`drop`). `pickPhoto` picks the newest photo in the system photo picker: before the run the host adds `e2e/fixtures/gallery-pick.png` (480x120) to the simulator library (`simctl addmedia`) or the emulator's `Pictures` (`adb push` and a media scan), and the show-bitmap entry checks that this image reaches the glasses. The Node driver gets the same file from a stubbed picker.

### Device time

A verdict must not depend on how busy the host is, so the matrix measures no wait against the host's clock:

- The host drives the devices' clock (`driveClock`, [Device time](../emulator/docs/gatt-bridge.md#device-time)). `timeoutMs` in the table and every settle time are device time.
- The devices stand still while the host looks: it reads the app, the event log, the snapshot and the lens, and taps or types, with the devices stopped. It then lets them run a little and looks again.
- The app follows the same clock. `packages/react-native/src/session/device-clock.ts` holds the timers for everything a device answers or does (ACK deadlines, heartbeats, reconnect delays). On a phone with real devices these are ordinary timers.
- The limits left on host time only catch a hang: `HOST_STALL_MS` in the harness, `HANG_SECONDS` in the Android driver and `HANG_MS` in `tests/support/wait.ts`. They are minutes long, and reaching one is a failure of the run, not a verdict on an action. A driver waits for its next command without a limit.

On Android the driver scrolls without a fling and waits for the soft keyboard's state, so a slow emulator gets the same taps.

### Drivers

The host owns the bridge and every assertion. A platform driver pulls one UI command at a time (tap, type, read, screenshot) over local HTTP: `e2e/ios/UITests/ActionMatrixUITests.swift` on iOS, `e2e/android/matrix_driver.py` on Android, and `tests/matrix/node-driver.test.tsx` (the App under react-test-renderer on the real bridge) for fast iteration on Node.

```sh
pnpm --dir apps/emulator build:native
node apps/example-react-native/scripts/action-matrix.mjs ios            # or android, node
# Use a dedicated simulator. Installation replaces the example app and its local data.
IOS_SIM_UDID="$TEST_UDID" node apps/example-react-native/scripts/action-matrix.mjs ios --capture-all
ANDROID_SERIAL="$TEST_SERIAL" node apps/example-react-native/scripts/action-matrix.mjs android --capture-all
node apps/example-react-native/scripts/action-matrix.mjs ios --reuse-build --only 'settings'
node apps/example-react-native/scripts/action-matrix.mjs ios --reuse-build --plant-failure
node apps/example-react-native/scripts/action-matrix.mjs node --only '^action-devices-start-scan$'
```

A standalone Android emulator reaches the host bridge directly via `10.0.2.2`. The port is 47811 for emulator-5554 and increases by the console port offset (47815 for emulator-5558). Set `MATRIX_BRIDGE_PORT` to a free port if the default is occupied. The URL is part of the Release build fingerprint. Restarting ADB can interrupt UI automation, but it no longer drops this WebSocket. Physical Android targets and the parallel runner use per-device `adb reverse` mappings so one APK can reach different host ports. To use that route explicitly, set `MATRIX_ANDROID_REVERSE=1`.

Android and iOS action runs build and launch the GPUI workbench. The app connects to its embedded bridge. Every action saves the phone screen, the live GPUI device window (`*-gpui.png`), the G2 lens framebuffer (`*-lens.png`) and the same session’s G2/R1 snapshot (`*-state.json`). Missing GPUI captures fail the run. The old `--capture-all` flag is accepted for compatibility. Linux needs Xvfb, xdotool and ImageMagick or nix-shell. macOS uses the GPUI driver to capture the window. Android keeps phone screenshots and UI dumps in `device/`.

The matrix runs the original firmware. It needs Renode installed and both the G2 bundle and R1 application in the firmware cache. Fetch the pinned images with `python3 knowledge/tools/update/fetch_firmware.py ensure --device all`. The emulator reads `EVEN_FIRMWARE_CACHE` or defaults to `~/.cache/odd-realities/firmware`. Missing Renode or firmware fails startup. The existing assertions report differences in firmware behavior as failures. `--only` uses a JavaScript regular expression to select matching rows and runs their prerequisite UI steps before the action evidence marker. Filtering stops with an error if the expression does not finish within two seconds.

The first run builds the Release app with the bridge URL and a fresh token embedded. `--reuse-build` keeps that build while the sources it was built from (the app outside `tests/`, `packages/protocol` and `pnpm-lock.yaml`, uncommitted edits included) are unchanged, and rebuilds once they change. `--plant-failure` expects brightness 38 where the app sends 37, and exits 1 with that action failed; an undetected plant fails it too, and the filter must select the action.

### Results

Results go to `$MATRIX_OUT/<platform>/` on the default device (`<platform>-planted/` for a planted run; default `artifacts/action-matrix/`), and to `$MATRIX_OUT/<platform>-<device>/` on any other device, such as `android-emulator-5556/` or `ios-1a2b3c4d/`, so runs on two devices never share a directory. `report.json` shares its format with the [emulator test harness](../emulator/README.md#scenario-tests), except for the fields about lens references and saved files: one step per selected entry (`passed`, `failed` or `not_run`), the verdict and exit code computed from them, the version and SHA-256 of the firmware that booted, and a `repro` command. What only the matrix knows is under `matrix`: the platform, and per entry the plan and its reason, the phase that failed, and evidence pointers such as `g2_r/5401#812 g2 sid=0x09 cmd=1`. Each pointer's `#seq` is an emulator event sequence number in `events.json`, next to `bridge-commands.json` and `snapshot.json`.

The report is written as `unfinished` before anything starts and again after every entry, so a killed run leaves what it knew. Once a driver is gone, the entry it was on fails and the rest stay `not_run`.

| Exit code | Meaning |
|---|---|
| 0 | every selected entry passed |
| 1 | an entry failed |
| 2 | could not run: bad arguments, a held device lock, missing Renode, firmware or device, a failed build, or a driver that never connected |
| 3 | incomplete: an entry has no result and none failed |
| 130, 143 | interrupted by SIGINT, SIGTERM before the result was decided; a second signal exits at once, and the report may stay `unfinished` |

### Android faults and soak runs

```sh
node apps/example-react-native/scripts/action-matrix.mjs android --reuse-build --soak 5
node apps/example-react-native/scripts/action-matrix.mjs android --reuse-build --drop-every 10 --delay-ms 100 --disconnect-after 30 --battery 5
```

The fault relay counts bridge-to-phone GATT notifications from the start of each run. It drops every Nth notification, delays the remaining notifications by the requested milliseconds, and cuts the WebSocket once at the requested notification count. The phone can reconnect through the same relay. `--battery` starts the emulated G2 lenses at the given percentage. Matrix expectations still apply under faults, so an unmet expectation produces a failing result.

Each soak iteration starts a fresh app install and emulator and writes into its own numbered directory under `$MATRIX_OUT/soak-<id>/`. Subsequent iterations reuse the build and continue after failed actions; an iteration that could not run ends the soak. The command exits with the worst iteration's code: an interrupt, then 1, 2, 3 and 0. Fault evidence goes to `faults.jsonl`. Android failure bundles include a screenshot, recent logcat, the last UI dump when available, emulator packet events, and emulator status and state. Run-level evidence remains in the iteration directory.

### Parallel runs

`ios`, `android`, and the smoke commands can run at the same time on one machine, one device per run. The simulator and the emulator cannot run in a Linux container (iOS needs macOS, the emulator needs the host's hypervisor), so isolation is one throwaway device per run instead.

```sh
pnpm --filter @odd-realities/example matrix:parallel                      # 1 simulator + 1 emulator
pnpm --filter @odd-realities/example matrix:parallel --android 2 --ios 0  # 2 emulators, each running the whole matrix
pnpm --filter @odd-realities/example devices create android               # one device by hand
pnpm --filter @odd-realities/example devices delete android odd-par-<id>-android1
```

`matrix:parallel` creates the devices (`scripts/devices.mjs`; templates are copied from `IOS_SIM_TEMPLATE_UDID` and `ANDROID_AVD_TEMPLATE`, defaulting to the harness's simulator and the first AVD), runs one `action-matrix.mjs` per device, deletes the devices, and writes `summary.json` under `$MATRIX_OUT` (default `artifacts/matrix-parallel/<run id>/`); the Release builds stay in `artifacts/action-matrix/build-<platform>` (`MATRIX_BUILD_DIR`), so each run reuses them. The matrix cannot be split across devices, because its entries rely on the links that earlier entries connect, so `--android 2` runs it twice, which shows whether a result depends on the device. It exits with the worst run's code, and 1 for a run that dies without a finished report. Only `odd-par-*` devices are ever created or deleted by `devices.mjs`.

What a run owns, so two runs do not meet:

- A run id (`MATRIX_RUN_ID`, else random). On-device files carry it, such as `/sdcard/odd-realities-<id>-window.xml`.
- Its output directory, named by device (above).
- Its bridge port. For parallel runs the bridge picks a free port unless `MATRIX_BRIDGE_PORT` is set. A shared Android build bakes port 47811 and each parallel run runs `adb reverse tcp:47811 tcp:<its port>`, which is per device. An iOS run installs its own copy of the app with the bridge URL in the embedded `app.config` rewritten, so one build serves every simulator.

What stays shared is serialized by locks under `~/.cache/odd-realities-native/locks` (`MATRIX_LOCK_DIR` overrides), the same for every shell of the user:

- The generated `ios/` and `android/` trees and `apps/emulator/dist`: a build lock per checkout. A run that finds it held prints the holder and waits. Hold it from `expo prebuild` to the last read of the tree.
- Each device: a lock that fails at once with `device-... is in use by pid <pid> (<command>)`. Two runs on `emulator-5554` therefore never share its UI dump or `uiautomator`.

A device is the run's alone while the run lasts, beyond what the lock covers. The Android driver keeps one UiAutomation connection open for the whole run (`e2e/android/UiDumpServer.java`), and Android allows one at a time, so `uiautomator dump`, Appium, agent-device and other UI automation fail on that emulator until the run ends. Stopping the run stops only its own server.

A lock whose holder is gone, or whose pid now belongs to another process, is taken over, so a killed run does not block the next one.

## Drivers and harness scripts

- `e2e/ios/project.yml` and `e2e/ios/UITests/ExampleShellUITests.swift`: standalone XCUITest target generated by `xcodegen`; it launches `com.oddrealities.example` by bundle ID and drives the vertical flow before the 8-tab traversal.
- `e2e/android/smoke.py`: `adb` + Python stdlib driver using UI dumps, taps, swipes, and `screencap`. Dumps go to `e2e/android/UiDumpServer.java`, which keeps one UiAutomation connection for the run and, unlike `uiautomator dump`, also dumps a screen that redraws live data such as the mic card. The driver compiles it with the JDK and the newest installed Android platform and build-tools.
- `scripts/native-evidence.mjs`: host orchestration, emulator bridge fixture lifecycle, build/install/launch, evidence export, artifact validation, and planted failure control.
- `scripts/devices.mjs`, `scripts/matrix-parallel.mjs`, `scripts/run-context.mjs`, `scripts/locks.mjs`: throwaway devices, the parallel runner, per-run identity, and the lock files (see Parallel runs).
- `scripts/emulator-bridge-fixture.mjs`: spawns the raw-GATT bridge CLI, reads the startup JSON line, writes read-only evidence, runs config-driven adb reverse, and always tears the server down.
- `scripts/emulator-evidence.mjs`: independent raw G2 DevCfg/G2Setting and R1 app-frame parser used by the harness to verify `wire_in` events against emulator snapshot state.

## Scope and limitations

- Physical Even G2/R1 hardware BLE has not been verified on this host; hardware transport code is covered by unit tests with fake BLE managers only.
- Native evidence and the action matrix run the original firmware only. See [emulator features](../emulator/docs/features.md) for what the board models support. The bridge offers G2 OTA only when both lens firmware and OTA reboot are on.
- The ADB BLE bridge is Android-only; iOS reports `unsupported_platform`. [EvenAudio](modules/even-audio/README.md) captures 16 kHz mono PCM on Android and iOS with microphone permission. Phone capture has its own buffer, separate from glasses LC3 audio. The Talk tab can submit it to the local speech provider.
- Every tab mounts its feature screen on the shared session (`src/screen-content.tsx`). `tests/app/app-integration.test.tsx` mounts the real App on the fake transport, opens each tab, and presses actions through to raw GATT writes or owner state. The Release scan smoke test passed on an Android emulator and an iOS simulator. It does not exercise Android notification-access dialogs or physical G2/R1 hardware.
- The session listens for remote disconnects from BLE PLX and the emulator bridge. A disconnect on the current link cancels pending work without waiting for another write.
- The tools-settings feature uses an injected portable storage port and deterministic missing/corrupt/error tests; `src/app-session.ts` wires it, the notification module, and the session's connect/disconnect/auth controls into Tools and starts `load()` when the session is created.

### Apple Foundation Models on macOS

For a simulator running on a supported Mac, select `EXPO_PUBLIC_EVEN_INFERENCE=host`
and follow the [macOS helper instructions](scripts/apple-foundation-host.md).
Generation runs on the Mac. When its Apple Intelligence model is unavailable, Example uses a labeled mock result and tries the Mac model again on the next request. The iOS option below runs directly in the app.

### Apple Foundation Models on iOS

The native iOS Example app automatically tries Apple Foundation Models for Even AI answers,
Translate, and Conversate summaries. Use Xcode with the iOS 26 SDK or later and an Apple
Intelligence-capable device with the model ready. Rebuild after updating the native module.
When the model is unavailable, the operation uses the existing mock and the app labels
the result accordingly. Each operation checks availability again, so the app can use Apple
once the model is ready. Other generation failures are surfaced by the initiating feature.
Ending the operation or losing the G2 session cancels generation.

Apple Speech is the default voice provider on the iOS Apple path. It requests Speech
Recognition permission on first use and requires an on-device recognizer for the requested
language or device locale. Speech errors are surfaced and audio stays on the device.
Set `EXPO_PUBLIC_EVEN_SPEECH=off` to disable transcription or `EXPO_PUBLIC_EVEN_SPEECH=host`
to explicitly send audio to the host speech bridge.

In a dual-Renode session, press **Hey Even** and wait for **Listening** in the Talk tab.
Use **Send mic fixture** when a fixture is configured, or record a short question
with the Mac microphone and press **Stop & send**. After half a second of decoded
silence the app submits the question automatically. The **Question** row shows
the host transcript. If background noise prevents silence detection, tap
**Ask from glasses microphone** to submit recent audio manually. Enable `EXPO_PUBLIC_EVEN_SPEECH=host` in Apple inference
mode and start the bridge with a multilingual Whisper model. Pass
`--whisper-language ko` to set Korean as the default, or omit it for automatic
language detection.

Set `EXPO_PUBLIC_EVEN_INFERENCE=host` for the Mac helper or
`EXPO_PUBLIC_EVEN_INFERENCE=mock` to force demo behavior. The previous
`EXPO_PUBLIC_EVEN_LOCAL_INFERENCE=1` switch still selects host inference when inference mode
is unset. Other platforms default to mock.

### Local AI and speech on an emulator

To opt in to llama.cpp inference and Whisper speech recognition on the development
host, install `llama-server` from llama.cpp and `whisper-cli` from whisper.cpp.
Supply local, openly licensed weights, such as the Apache-2.0
[SmolLM2-135M-Instruct GGUF](https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF)
and the MIT [Whisper tiny weights](https://github.com/openai/whisper) converted
to whisper.cpp format. The app and bridge ship without weights.

From the repository root, start these in separate terminals:

```sh
llama-server --host 127.0.0.1 --port 17866 -m /path/to/instruct.gguf
python3 apps/example-react-native/scripts/local-inference.py --whisper-model /path/to/ggml-tiny.bin
```

An iOS simulator reaches host loopback directly. For an Android emulator, run
`adb reverse tcp:17865 tcp:17865`. Start Metro from `apps/example-react-native` with
`EXPO_PUBLIC_EVEN_LOCAL_INFERENCE=1 pnpm start` and reload the app. Use the
existing emulator connection and wait for G2 authentication. Send a typed
question in the Talk tab, or start and stop phone mic capture and tap **Ask from
phone recording**. The phone action uses the most recent roughly eight seconds.
G2 speech events still transcribe their own decoded capture. The shared local
provider also handles translation and conversation summaries.

Inference runs on the development host. Prompts and audio cross loopback only
and the bridge does not write request logs. The separately started llama-server
controls its own logging. Whisper uses temporary files for
audio and text and removes them after each request. Stopping or superseding a
turn discards its result in the app. The host can continue an abandoned request
until it finishes or times out. The bridge allows two concurrent inference
requests. Unset the environment variable and reload to
return to mock mode.

The native action matrix uses demo inference by default so that speech actions can run on an isolated simulator without an installed recognizer. Set `EXPO_PUBLIC_EVEN_INFERENCE=apple` for a separate Apple-provider run. The provider is part of the build fingerprint. Demo results verify the protocol and UI only.

### Android action verification

Follow the [mounted Android test guide](../example-react-native/e2e/mounted/README.md)
to exercise the 154 shared cases in both Android runtimes and compare their
reports. The test entry invokes mounted handlers and checks firmware effects
and expected limitations. It bypasses production navigation and touch hit
testing. Use the regular app for manual gesture and layout checks.
