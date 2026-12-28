# Even 2.5.1 interoperability review

Checked on 2026-12-24 against the supplied release notice. No physical G2 or R1 was flashed. The [Android comparison](android-251.md) records both app bundles, split and signing checks, dates, extraction limitations and schema hashes. The [firmware inventory](../../specs/firmware/README.md) records source URLs, lengths, hashes and components. Firmware publication dates remain unknown. The R1 2.5.1.0007 CDN Last-Modified header is 2026-12-19 09:24:37 UTC, which is not proof of publication date.

## Release matrix

| App | G2 | R1 | Evidence and limits |
| --- | --- | --- | --- |
| 2.5.0 (250) | 2.5.0.14 | 2.5.0.0005 | Previous research baseline. All three packages checked offline. Exact rollout pairing unconfirmed. |
| 2.5.1 (251) | 2.5.1.12 | 2.5.1.0007 | Announced combination. Both lenses and the new ring passed SDK session checks in Renode. The app was inspected separately. R1 signer authenticity and physical-device behavior remain unverified. |
| Either | 2.5.1.12 | 2.5.0.0005 | Renode session passed with both lenses and the previous ring. No joint hardware session. |
| Either | 2.5.0.14 | 2.5.1.0007 | Renode session passed with both lenses and the new ring. No joint hardware session. |
| 2.5.1 with both older images, or 2.5.0 with both newer images | Varies | Varies | Cross-release device behavior unknown. Preserve optional fields and check each device independently. |

The SDK does not require the official phone app. Its version cannot establish peripheral capabilities. A G2 main and bootloader change does not identify which firmware routine implements a feature. The other four G2 components match byte for byte by digest. No new GATT UUID, BLE opcode, timeout, gesture debounce value or R1 measurement rule was established. Historical Renode observations concern 2.5.0.14. Select that bundle explicitly for those scenarios when both images are cached.

## Renode observations

The four-way run of `companion-session.test.ts` passed all 12 cases in 908.82 seconds. The following table records single host-clock samples under concurrent emulator load. The recovery measurement starts with socket loss and ends when roles are ready. It cannot estimate radio latency or a percentile.

| G2 | R1 | Authentication, configuration and time | Concurrent operations and generation fencing | Recovery |
| --- | --- | --- | --- | --- |
| 2.5.0.14 | 2.5.0.0005 | Pass | Pass | 10,167 ms |
| 2.5.0.14 | 2.5.1.0007 | Pass | Pass | 27,630 ms |
| 2.5.1.12 | 2.5.0.0005 | Pass | Pass | 21,763 ms |
| 2.5.1.12 | 2.5.1.0007 | Pass | Pass | 17,162 ms |


On 2026-12-24, the SDK connected to both G2 lenses and the ring in all four combinations of G2 2.5.0.14 or 2.5.1.12 with R1 2.5.0.0005 or 2.5.1.0007. All four passed authentication, role negotiation, settings, ring pairing, time synchronization and the brightness, silent-mode and wear-detection assertions in `companion-session.test.ts`. The 2.5.1.12 run reported both lens versions correctly. The emulator used the [external schema procedure](../../../docs/maintenance.md). To repeat this check after building the native addon, run:

```sh
ODD_EMULATOR_WIRE_SCHEMA="$RESEARCH_DIR/wire.json" EVEN_FIRMWARE_TEST=1 pnpm --filter @hyperlapse122/odd-realities-emulator exec vitest run tests/vitest/companion-session.test.ts --reporter=verbose
```

This tests the SDK against firmware images. It does not run the official mobile app, reproduce an RF environment or verify a physical update.

## Notice and implementation

| Item | Evidence | SDK or Example behavior | Remaining check |
| --- | --- | --- | --- |
| Remote Terminal | CLI README and supplied notice | Example labels the BLE demo and identifies the separate official pairing flow. No Cloud relay or trust storage in SDK. | Pair authorized devices across networks, test expiry, reconnect and revocation. |
| Translate and Conversate | Latency and accuracy claims only | Smaller MTU fragments fit ATT writes. This preserves payload bytes, including partial text. | Replay identical audio, compare first/final caption times, revisions and transcription errors on hardware. |
| App cache | Storage saving claimed | Existing Example cache verifies size and digest and replaces staged data. No evidence of the vendor eviction policy. | Measure retained bytes after identical actions. |
| Hub Discovery | Recommendations claimed | Existing Hub transport does not implement a recommendation service. | Compare account-specific results with official access. |
| R1 disconnect and gestures | Out-of-range alert and iPhone wake delay claims | No guessed debounce. The Firmware panel uses link state and reports ring version after a device-info response. | Trace loss, reconnect and double tap followed by a gesture on iPhone. |
| G2 notifications | Emoji scrolling and iPhone delivery claims | MTU, fragment overflow and Unicode byte round trips tested. The SDK cannot intercept other apps' iPhone notifications. | Observe rendered clusters, ordering and loss across reconnects. |
| Sleep | App schema adds signed offset tag 6 | Existing HealthProto handles absence, zero and negative offsets. Demo uses the session clock at onset as a modeling choice. The eight-hour demo now has eight hours of stages. | Verify offset semantics on travel and DST, reporting delay and brief awakenings against a device. |
| HRV, steps and calories | [R1 firmware logs and synthetic sensor trials](r1-251.md) cover reporting. Accuracy is unmeasured. | Preserve measured values. No inferred correction formula. | Compare raw and displayed values for identical recorded sessions. |
| Battery | Renode exercised injected battery and charger transitions on both ring releases. | Preserve reported charging and level data. No inferred smoothing. | Capture contact transitions, restarts and update cycles. |
| Other changes | Android registrations | TypeScript already accepts optional EvenAIConfig tag 7. Rust adds `evenai_config_with_wake_mask` and keeps `evenai_config` for an absent mask. The built-in emulator schema covers control, trigger and configuration fields used by the SDK. NavigationDeviceAction is app-local. No BLE mapping inferred. | Check wake behavior and persistence during active features. |

## Terminal distribution

The [official npm registry](https://registry.npmjs.org/@evenrealities%2feven-terminal) supplied these tarballs. Each matched its published SHA-512 integrity value. Dates are UTC. The immediate predecessor is a comparison point. No exact CLI pairing for app 2.5.0 was established.

| CLI | Published | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| 0.10.5 | 2026-09-24 | 79,178 | `181fa8bbef8198d4b4f951b1c52810a944a56bce19127e264ef79807f51fd2e0` |
| 0.20.1 | 2026-12-01 | 196,786 | `f8b19fdcd819e7c9e10ad198ffd529dc23f2f91ec6c57fe40df3632c7027ebe5` |
| 0.20.2 | 2026-12-21 | 468,891 | `8716628db808a2a626b0d053bcc0702d25e7fd7f21dc4d5f46170dce564cab3f` |

The 0.20.1 README already describes a local QR code. [0.20.2](https://www.npmjs.com/package/@evenrealities/even-terminal/v/0.20.2) adds Grok Build to the documented agents and describes `even-terminal --cloud`. Scan the single-use QR code within five minutes in a Cloud-enabled Even App 2.5.1. Paired devices can reconnect. Local HTTP remains available if Cloud fails. Restart with the flag for a fresh code. Trust is scoped to configuration and endpoint. Follow the vendor revocation procedure to remove trust. The Example does not collect QR data or credentials.

## Migration and verification

`EvenOta.assertPinnedLatest(bundle)` now requires G2 2.5.1.12. To validate a previous capture, call `EvenOta.assertPinned(bundle, '2.5.0.14')`. Select the expected version independently of the untrusted input. For raw BLE writes use `G2FrameCodec.encode` and send every fragment in order. Single-frame encoding rejects multi-frame data. A payload needing over 255 frames fails before the first write. React Native reports `invalid_g2_frame` for encoding range errors.

From the project root, provision the baseline and the new G2 separately. The first command retains the original research defaults.

```sh
python3 knowledge/tools/update/fetch_firmware.py ensure --device all
python3 knowledge/tools/update/fetch_firmware.py ensure --device g2 --version 2.5.1.12
python3 knowledge/tools/update/fetch_firmware.py ensure --device r1 --version 2.5.1.0007
pnpm --filter @hyperlapse122/odd-realities-protocol test:firmware
```

`R1DfuProto.VERSION` and the Example default pins now select R1 2.5.1.0007. Consumers that explicitly need 2.5.0.0005 can use `R1DfuProto.PREVIOUS` and configure the previous firmware spec and pins. The Python provisioner retains the previous version as its default and selects the new release with `--version 2.5.1.0007`. The Example restricts R1 DFU to Renode. The package has matching member digests and an embedded version, while signer authenticity, hardware identity and physical transfer remain unverified.

## Follow-up verification on 2026-12-24

The original G1/G2 schema counts describe one subset. See the [Android coverage audit](android-251.md) for 394 emitted messages across 38 generated files and 1,432 to 1,434 field registrations. There is no claim that all application behavior uses these types. [SDK measurements](sdk-codec-performance.md) cover synthetic codec inputs, including an identical-code control.

### R1 archive inspection

The [vendor procedure](https://support.evenrealities.com/hc/en-us/articles/13500538734991-Update-Even-R1-Firmware) requires the official app and a connected ring. [Reports 6](https://github.com/thibautrey/even-messages/issues/6) and [7](https://github.com/thibautrey/even-messages/issues/7) give installed versions. Neither establishes the distribution hash. The [public archive](https://github.com/AM-Guru/evenRealities-webflasher/tree/main/public/firmware-updates/r1) and the [second archive](https://github.com/AM-Guru/SybilSight-webflasher/tree/main/public/firmware-updates/source-files/r1) stopped at 2.5.0.0005 when checked. The initial local Linux and Mac search yielded no newer R1 archive. An authorized app update check with the ring selector supplied the 2.5.1.0007 URL. A separate download confirmed byte equality across the official CDN mirrors. See the [R1 comparison](r1-251.md).

Build the protocol package and inspect a local candidate without extracting files or invoking a device.

```sh
pnpm --filter @hyperlapse122/odd-realities-protocol build
python3 knowledge/tools/update/inspect_r1.py "$PRIVATE_ARCHIVE"
```

The inspector fingerprints the archive and components, checks application length and hash, and reports embedded version candidates. Other component types receive an inventory only. Do not promote an unknown package to a trusted pin based on those results. Verify provenance and the vendor's version mapping separately.

The 17 archived application packages from 2.0.3.0013 through 2.5.0.0005 all have hardware ID 52. Their DAT contains the SHA-256 digest of the application in reverse byte order. In the [Nordic schema](https://github.com/NordicSemiconductor/pc-nrfutil/blob/master/nordicsemi/dfu/dfu-cc.proto) the signed wrapper's field 2 identifies the signature algorithm (0 here), and init field 10 carries repeated boot validation records (type 1 here). The earlier parser mislabeled boot validation as the signature algorithm. Checking signature presence and length does not authenticate a signer. The public key and device bootloader were unavailable.

### Terminal verification

The official npm tarballs were installed in isolated directories. First-run setup requires a terminal. With temporary profiles and loopback-only listeners, both 0.20.1 and 0.20.2 returned HTTP 200 at the root. Version 0.20.2 with `--cloud` received a pairing QR from the service. The local root still returned HTTP 200 after 305 seconds and the CLI had displayed one Cloud QR. This does not test server rejection of an expired code. No token, QR, pairing file, device identity or session log is included. Testing pairing, trust revocation, reconnection across networks and expired-code rejection requires the authenticated app. Use the [vendor CLI](https://www.npmjs.com/package/@evenrealities/even-terminal/v/0.20.2) in an isolated project.

### Device-free verification

Use `sessionDiagnostics(session.getSnapshot())` or Gear → Diagnostics. The BLE transport reports service and characteristic UUIDs it already discovered. Other transports can omit the inventory. A missing inventory is distinct from an empty service list. The report excludes raw event bodies and device names. Activity logs on screen are separate.

The full-schema checks require a locally generated schema kept outside the repository. Provision both G2 images and both R1 applications first. The separate historical OTA tests also need G2 2.4.1.4. All commands below target simulated hardware.

```sh
cd apps/emulator
ODD_EMULATOR_WIRE_SCHEMA="$PRIVATE_SCHEMA" bash scripts/with-linux-deps.sh cargo test --workspace --locked --features full-schema-tests --no-fail-fast -- --test-threads=3
ODD_EMULATOR_WIRE_SCHEMA="$PRIVATE_SCHEMA" EVEN_REQUIRE_RENODE=1 bash scripts/with-linux-deps.sh cargo test --workspace --locked --features full-schema-tests --no-fail-fast -- --ignored
EVEN_FIRMWARE_TEST=1 pnpm exec vitest run tests/vitest/companion-session.test.ts --reporter=verbose
EVEN_REQUIRE_RENODE=1 EVEN_TEST_G2_TARGET=2.5.1.12 bash scripts/with-linux-deps.sh cargo test --locked --test renode_g2_ota upgrade_installs -- --ignored --nocapture
EMULATOR_NATIVE_PROFILE=release pnpm build:native
EMULATOR_NATIVE_PROFILE=release EVEN_REQUIRE_RENODE=1 EVEN_TEST_G2_TARGET=2.5.1.12 pnpm exec vitest run tests/vitest/renode-websocket-ota.test.ts
```

The dual-lens trace supplies a synchronized authentication request per sample. An idle UART need not emit data every second. The test still requires both counters to advance and the virtual clock to advance by exactly 1,000 ms per sample. Reconnect times include host scheduling and Renode. They are not radio latency. The G2 upgrade checks UART version after reboot, staged component bytes, installed bootloader and application bytes, the update flag and reconnection. The R1 bootloader remains a model.

### Health and diagnostics boundaries

In a synthetic HRV daily frame with one item and UTC offset −300, reading the first two bytes as a point gives 54,273. Those bytes hold item count and part of the UTC offset. The Example now requests `allowHeuristics: false` before layout decoding. Daily summary values remain distinct from point readings. This fixes an SDK consumer error and does not establish the cause of the vendor's HRV issue. No smoothing or correction factor was added.

The Android 16 emulator and iOS 27.3 simulator both showed disconnected left, right and ring links with unknown MTU in Gear → Diagnostics. The iOS simulator ran on macOS 27.4 arm64 with Xcode 27.3 and CocoaPods 1.17.0. After updating R1 pins and the health command profiles, Android API 37 Debug and iOS 27.3 Release also reached the home screen. These runs do not measure live Bluetooth timing. A local Node action-matrix driver separately connected the G2 and R1 roles using Renode.

### Health migration and schema coverage

Use `GoMoreLocal.buildObservedHealth` for received frames. Missing readings, calories and average heart rate remain null. The previous `buildOfflineHealth` method remains a Kotlin-compatible demo with generated sleep, workouts and fallback measurements. Its JSON preserves historical golden bytes. Do not use it to report observations.

The Example separates `go_more_raw.hardware.tsv`, `go_more_raw.renode.tsv` and `go_more_raw.unknown.tsv`. It leaves the legacy `go_more_raw.tsv` in place without importing it because the original transport is unknown. Keep that file private. The current history starts with frames received under the selected transport.

The embedded Rust schema now includes 16 message definitions. Role selection, ring information, clock synchronization and startup page text can run without an external schema. The bundled text path covers a subset of container fields. Inventory checks and other page operations still need the external schema. Run `pnpm exec vitest run tests/vitest/g2.test.ts` in the emulator workspace after building the native bridge with firmware assets provisioned.

The Android API 37 Pixel 9 Simlock run denied the nearby-device permission and opened Library → Health and updates. Both that run and the iOS 27.3 simulator reported the ring disconnected and all five unobserved measurements unknown. Both runs checked the source explanation. The final iPhone 18 Pro simulator Release build included point ordering and transport-specific export filenames. The same source passed 751 Example tests on macOS, with one driver-dependent test run separately on Linux.

A single dropped-socket recovery trial per G2 release with R1 2.5.0.0005 took 12,502 ms for G2 2.5.0.14 and 38,258 ms for G2 2.5.1.12 under concurrent Renode load. This is host time to restore the SDK roles in the test harness. The sample size and contention preclude a latency comparison. A separate microphone test hit the bridge's 45-second idle deadline during synchronous emulation. WebSocket pings around the blocking advance keep the connection active without changing the deadline.

### Additional R1 source checks, 2026-12-24

The [public catalog](https://am-guru.github.io/evenRealities-webflasher/firmware-updates/index.json), [source tree](https://github.com/AM-Guru/evenRealities-webflasher/tree/main/public/firmware-updates/r1), its public fork and [openCFW archive](https://github.com/kalanihelekunihi/evenRealities-openCFW/tree/main/r1/blobs/official) did not supply 2.5.1.0007. The latter stops at 2.3.2.0007, which has the same last four digits. The [download client notes](https://github.com/rayriffy/even-g2-thai/blob/main/docs/firmware-download.md) describe authenticated lookup with an R1 serial. Their G2 result does not identify a ring package.

A signature scan across 592 local research and cache files in the 300 KB to 8 MB range found 23 ZIP containers. The 18 with Nordic manifests and DAT files represented 17 known packages and a second copy of 2.5.0.0005. The 2.5.1 base and ARM64 split APKs had no nested ZIP among members from 250 KB to 8 MB. All three B210 DFU asset placeholders in the base APK were empty. These bounds leave other formats and sizes untested. That initial scan did not recover the 2.5.1.0007 image. A subsequent search found and verified the archive as recorded in the [R1 comparison](r1-251.md).

The Rust upgrade pair from 2.5.0.14 to 2.5.1.12 passed on both lenses on 2026-12-24 (two tests in 3,764.15 seconds combined wall time). Each run checked the original application in staging, the pending flag, the installed bootloader digest, application digest and cleared flag. A fresh Renode process loaded the captured storage and installed bootloader and reported V2.5.1.12 both at startup and after a reset. This covers the emulated board with its ROM and peripheral models. It does not establish physical recovery or authorize a hardware update.

The eight separately selected Rust tests passed across focused runs. They cover WebSocket routing, dual-lens clock advancement, previous-release startup, main and auxiliary transfers, both historical upgrades (2.4.1.4 to 2.5.0.14), and the recovery benchmark. For the benchmark, each sample started two G2 sessions, advanced each by 500 ms and reset it. Host wall seconds for the pair, rounded to three decimals:

| Sample | Serial | Parallel |
| --- | ---: | ---: |
| 1 | 28.611 | 15.489 |
| 2 | 31.465 | 15.875 |
| 3 | 34.389 | 19.819 |
| 4 | 32.159 | 18.920 |
| 5 | 29.579 | 18.009 |
| Median | 31.465 | 18.009 |

The bridge fixture uses `--evidence-endpoints-only` for long WebSocket transfers to avoid serializing a rolling history every 250 ms. The initial status and shutdown captures remain enabled. Assertions read the UART, storage and connection directly. The default bridge still writes periodic snapshots.

The independent WebSocket transfers of all six components to G2 2.5.1.12 passed on LEFT (2,146.96 seconds) and RIGHT (2,355.43 seconds), including installed-storage verification. These are concurrent host test durations, unsuitable for predicting a physical update time.
