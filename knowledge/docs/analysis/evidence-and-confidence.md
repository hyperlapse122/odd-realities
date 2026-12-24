# Evidence, hashes, and confidence

This document traces the evidence behind each knowledge area's grade, such as **Confirmed**, **Implementation basis**, **Mock/substitute**, and **Unconfirmed**. When a claim changes in a new version, update this document and the corresponding protocol document together. The 2026-12-16 comparison of original firmware execution structure and handlers is in [knowledge/docs/firmware/](../firmware/README.md); facts that conflict with the app documentation are recorded separately as ISSUES.

For current hashes and version scope see the [2.5.1 review](release-251.md) and [Android comparison](android-251.md).

## 1. Baseline versions and hashes

| Subject | Version | File/identifier | Size | SHA-256 |
|---|---|---|---|---|
| [Settings and protobuf](../reference/g2-settings-codes.md) | `com.even.sg` 2.5.1 (251) | App bundle | 461,055,775 B | `62deae05186b5d5b04af645d131b284e6536b26b55990b60e4b5876d374b49ff` |
| Earlier app | `com.even.sg` 2.5.0 (250) | App bundle | 438,658,291 B | `50682e7b37d6b2a263dac5d9ba3e7e42ef2b7d3e9a5a8a34d8715df3d94d4b00` |
| G2 EVENOTA bundle | 2.5.0.14 | `bundle.bin` (original CDN `c012331b….bin`) | 4,591,169 B | `f6a55cd1826634830cf054897c9e8dbfa56705054db7e71bafaef1af608b652e` |
| G2 main component | 2.5.0.14 | `ota/s200_firmware_ota.bin` | 3,808,116 B | `9cdff7b287143c97ab47defa8f39a13b9aa5899c0b2847420770861d28ebffd9` |
| G2 codec component | 2.5.0.14 | `firmware/codec.bin` | 329,884 B | `e5991247f9119b3f18d79af71f38c7ec744b323adea8ae01853fe3debaa0d4eb` |
| G2 Hey Even extracted JSON | 2.5.0.14 analysis | `$RESEARCH_DIR/knowledge/specs/firmware/g2-hey-even.json` | 3,884 B | `28e06be628af8f72ed1011e4dde280544a4a76ad4ddd169f937a0a65c2c4fa32` |
| R1 application | 2.5.0.0005 | `application.bin` | 619,252 B | `2cb544e05413dec300f1b6e490af722c7e68c9b308ba085dc6353b1344a7bc1c` |
| R1 init packet | 2.5.0.0005 | `application.dat` | 141 B | `266029c48a43382f7ccbe3a6ee07683aed2164f3a198ceaa966d96fb0c26a0d1` |
| R1 distribution zip | 2.5.0.0005 | `r1-2.5.0.0005-7da23f235eed6782dc4ecb3fc0fbce11.zip` | 619,883 B | `8f54bee3ae7eea0b3a442dd59201eedf07262a17e54130fa4e018f4cad94a0e8` |
| Protocol schema JSON | 2.5.1 extraction | `$RESEARCH_DIR/knowledge/specs/proto/proto_schema_raw.json` | 241,799 B | `4cc8a866d1014e35c8405e20fd96992775c395e46afd6dfe7345922a1e4b0406` |
| enum JSON | 2.5.1 extraction (objs.txt) | `$RESEARCH_DIR/knowledge/specs/proto/proto_enums.json` | 30,321 B | `28135dd830d8673051fbfa98bb16efd07607dab82ca7cf598dfaee5c2e841995` |
| Cloud API path catalog | 2.5.0 extraction | `$RESEARCH_DIR/knowledge/specs/app/cloud-endpoints.json` | 32,168 B | `31b0bc1896aff4b1e92cbe671ef60b3d7146e721de98381eb7463ff2a2b6cdcc` |
| Cloud API method hints | 2.5.0 asm extraction | `$RESEARCH_DIR/knowledge/specs/app/cloud-methods.json` | 49,721 B | `2c1064c3801de5e194a3fdf04e7164b1c45cc91a5a53662a4a1165cd208c541d` |
| Cloud API OpenAPI 3.1 | 2.5.0 extraction | `$RESEARCH_DIR/knowledge/specs/app/cloud-api.openapi.json` | 237,396 B | `2d45be16c39d5a6f46b511f6c0411f42e6fee531075edc2906e32b33a1a9a1e7` |

- Original G2 URL: `https://cdn.evenreal.co/firmware/c012331bc3a6f6842c0a999cf7df27c5.bin`
- Original R1 URL: `https://cdn.evenreal.co/firmware/7da23f235eed6782dc4ecb3fc0fbce11.zip`
- G2 2.5.0.14 has `hardwareValidated: false` in the archive metadata. The only build in which all 6 components passed hardware validation over BLE is 2.2.6.10.
- Firmware metadata and component sha256 values are in `knowledge/specs/firmware/`. Firmware binaries remain Even Realities property, are not committed or redistributed here, and are downloaded on demand from pinned official URLs after hash verification into the external cache.

## 2. Tools and build baseline

| Item | Value |
|---|---|
| jadx | 1.5.2 |
| blutter | 3.11.5, Dart snapshot `78da37fed6bf1489361a312568249f3f` |
| Ghidra | 12.2 headless, OpenJDK 25 |
| llvm-objdump | LLVM 21.1.8 |
| Android SDK | compileSdk/targetSdk 36, minSdk 28, buildTools 36.0.0 |
| Gradle / AGP / Kotlin | Gradle 8.13 / AGP 8.13.1 / Kotlin 2.2.20 |
| Compose BOM | 2025.10.01 |
| NDK | 28.2.13676358 (liblc3 JNI build) |
| Example app baseline tests | 84 tests, 0 failures (19 test files, `testDebugUnitTest`), `lintDebug` 0 errors (33 warnings/6 hints) |

## 3. Confidence by area

| Area | Evidence | Level | Verification/limitations |
|---|---|---|---|
| G2 GATT UUID/name/MTU | Official app asm/jadx + public captures (G2CC/g2-kit) match | Confirmed | Official 2.x writes everything to 5401. Firmware 2.5.0.14 answers file writes on 7402 and OTA writes on 0002 |
| G2 AA frame/CRC-16 | Official asm + test vector `08 0c 10 4f 72 00`→`0xCC79` | Confirmed | Fragmentation rule 231B→[2,229] tested |
| DevCfg commands/fields | `DevCfgDataPackage` schema + `G2Proto.kt` + tests + all 22 values in objs.txt | Implementation basis | AUTH/PIPE/TIME not hardware-validated on a physical device |
| G2Setting Info/Report | `g2_setting_schema.txt` + asm + explicit-0 tests | Implementation basis | Some 0/false presence rules need confirmation on a physical device |
| EvenHub 27 fields/Cmd 0..23/ack codes | `EvenHub.pb.dart` asm + G2CC/g2-kit captures | Confirmed | External caveats such as image warmup and name limits are in [field-notes.md](../reference/field-notes.md) |
| EvenHub image 4bpp BMP/tile/fragment | Official app + tests (`EvenHubImageTest`) | Implementation basis | Rendering not validated on a physical device |
| Even AI protocol/agents/HISTORY/SKILL | `even_ai.pb.dart` (44 messages) + asm + tests | Implementation basis | Some enum values are missing from pp; server responses are mocks |
| G2 Hey Even call structure | `codec.bin` keyword table + main log strings + official app asm + NationalChip documentation | Confirmed (local GX8002 KWS, two keywords, hashes) / Unconfirmed (FRR/FAR on a physical device, interpretation of `word`) | [hey-even-wake-word.md](hey-even-wake-word.md), `$RESEARCH_DIR/knowledge/specs/firmware/g2-hey-even.json`; keyword table values verified identical from 2.0.1.14 to 2.5.0.14 |
| G2 microphone LC3→PCM | Left lens `6450/6402` + liblc3 JNI + tests | Implementation basis | Actual stream/audio quality not validated; ASR is a mock |
| G2 services 0x01..0x30 | Each `.pb.dart` asm + tests + firmware dispatch table `0x6b43dc`/per-SID RX handler | Implementation basis / Confirmed (handler addresses) | Some commandId enums are lost in AOT (0 fallback); full enum values for Quicklist/Notification/DevCfg/Conversate and others are Confirmed as of 2026-12-16 based on objs.txt (Appendix A.2); `0x0A` Transcribe/extra table ID is [Unconfirmed] |
| Official app cloud API surface | 229 path literals in `pp.txt` + asm method hints (199 paths/200 operations, 30 paths unknown) + auth/header asm strings | Confirmed (path existence, methods for 199 paths) / Unconfirmed (methods for 30 paths, schemas, signatures) | [cloud-api.md](../reference/cloud-api.md), cloud-api.openapi.json (external research input), `$RESEARCH_DIR/knowledge/specs/app/cloud-methods.json`; query/batch_query_window corrected to GET based on asm |
| Official app health architecture | Drift SQL, cache, Health Connect/Apple Health/Sleep score/CSV export strings in `pp.txt`/asm | Implementation basis (observation) | [gomore.md](../protocols/gomore.md) 3.1; the example app substitutes local mocks / ready JSON |
| Terminal PC/agent API | `ToPcService`, Hark/Muse direct client asm strings | Confirmed (paths) / some class attribution Unconfirmed / Unconfirmed (protocol) | `/api/*` 17 paths, ToPcService `/api/messages/history` misattribution corrected (2026-12-16), base URL/authentication depend on external implementations |
| efs_transmit(0xC4/C5/C6) notification | Official app asm + G2CC START 93B capture + tests + firmware `FUN_00459040`/custom CRC-32C `FUN_0048a310` | Implementation basis / Confirmed (framing, CRC) | Firmware uses custom CRC-32C while the example app uses IEEE CRC-32, a mismatch (ISSUES, `fileSize+2` difference) |
| G2 OTA envelope/procedure | Public webflasher (hardware-validated procedure) + firmware logs + Ghidra functions (`0x4475c4`, `0x448f88`, `0x449c60`, `0x42e1b0`, `0x42dfe8`) + golden tests | Implementation basis | 2.5.0.14 hardwareValidated=false; 1000B `pt_ota` confirmed as a separate production path |
| EVENOTA bundle/CRC-32C | Actual 2.5.0.14 bundle verification + `EvenOtaTest` | Confirmed (format) | Custom CRC vector `"123456789"`→`0xC052A8C8` |
| R1 GATT/SMP | Firmware Peer Manager logs + asm + public references | Implementation basis | Pairing not validated on a physical device |
| R1 v2 frame/CRC/cmdWire/subWire | blutter asm control flow + CRC vectors + round-trip tests + firmware `pb.tran` `FUN_0002eb48`/parser `FUN_00086c74` | Implementation basis (app) / Confirmed (firmware) | **ISSUES**: firmware outer is CRC-32C LE (`0x1EDC6F41`, init 0), while the app uses IEEE CRC-32 BE. Firmware parser does not verify CRC16/declared length. No comparison against real R1 captures |
| R1 v2 health/sport | asm `BleRing1*Health*` + `R1HealthProtocol` parsing + firmware tables `0x9EE74`(19)/`0x9EFF0`(1) | Implementation basis / Confirmed (handlers) | App layout in [r1-health.md](../protocols/r1-health.md), firmware handlers/gates in [r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md). No handler for temperature cmd3 or sport cmd7/8; test-open/force-awake require status `0x02` (app uses `0x00`); sleep builder fields/score writer/time unit differences are ISSUES |
| R1 legacy 15B commands/push | Past captures/public references + test vectors | Confirmed (past captures) | Current requests use v2; legacy is kept for decoder compatibility |
| GoMore 64B pkey rule | App asm + R1 firmware `FUN_00072dd0`/handler `0x87fd4`/`0x88a40` + tests | Confirmed (storage/CRC/handler) / Implementation basis | Stock `getAlgoKeyStatus` is a 25B zero stub, and `setAlgoKey` ACKs immediately then stores 64B asynchronously; the `previousData` slot path is dead; whether a physical device accepts a local pkey is not validated |
| R1 settings status/subWire 0xe·0xf | App `BleRing1*SettingsStatus` asm + firmware handlers `FUN_000880a4`/`FUN_00088a78` + 0x34B settings blob helpers | Confirmed (health/system GET 12B, SET/ACK/event/KV) | Physical device GET/SET responses not validated. health GET 12B `[u32 time][u8 enable][7 zero]`, system GET 12B `[u32 0][sw_type 0][sw_status][6 zero]`; app toBytes uses a 24B buffer |
| R1 linkToGlasses/advStart | App `BleRing1SystemHostMac` 12B (R+L reversed) + firmware handler 0x0a requires ≥12B | Confirmed (code comparison) | Physical device R1 acceptance/binding not validated. The body of `StringExt.macToBytes(isReserve:true)` is not present in asm |
| R1 `pKey.bin` storage structure | Ghidra decompilation + llvm-objdump + strings + FAL table `0xB4520` | Confirmed (partition/header/CRC/stub) | CRC-32C Castagnoli (poly `0x1EDC6F41`, init 0), `pKey.bin@device_flash+0xA000/0x1000`, header `{0x40,CRC}+64B@+8`, `01PE` magic = partition name prefix, existence probe reads the offset+4 checksum word quirk. Meaning of the reserved slot and stock-stub behavior on a physical device are Unconfirmed |
| R1 Nordic DFU | Public webflasher + firmware metadata + tests + firmware handler `0x87fb0`/`0x887cc`/DFU logs | Implementation basis / Confirmed (app handler) / Blocked (bootloader) | Public package has no MBR/SoftDevice/bootloader; `otaStart` ACK+2000ms+event4, `pairDelete` ACK+100ms+event `0x8000`; physical device update/signature verification not validated |
| G2/R1 firmware execution structure | Ghidra/objdump/byte, hash, and string comparison → [knowledge/docs/firmware/](../firmware/README.md) | Confirmed (image/address/handler/storage/hardware inventory) / Unconfirmed (ROM, secondary MCU, sensor map) | G2 NVM-SBL/boot ROM, secondary MCU cores (GX8002/EM9305/touch/box), Apollo510B MMIO map, R1 MBR/SoftDevice/bootloader/OTP/sensor FIFO map, and physical-device captures are blocked items |
| ADB BLE bridge | Example implementation + emulator smoke test | Confirmed (bridge protocol) | Sharing an actual BLE connection requires a physical device |
| Example local mocks (translation/weather/calendar/notes/AI/ASR/GoMore data) | `MockBackend`/`GoMoreLocal` | Mock/substitute | Wire flow is preserved; these are not server responses |

## 4. Items that can only be verified on a physical device

This environment has no BLE adapter, so none of the following is verified yet. When physical-device validation is performed, record the result date, device/firmware version, and capture/log in `knowledge/analysis/` or the corresponding document, then raise the confidence level.

- Simultaneous G2/R1 connection and Android SMP bonding (including the OS confirmation dialog)
- G2 DevCfg AUTH/PIPE_ROLE_CHANGE/TIME_SYNC/CFG_REQ responses and the 15-second heartbeat
- G2 Setting write ack and whether 0/false fields are actually applied
- EvenHub page creation/text/image tiles/REBUILD/IMU/menu/input events/heartbeat
- Even AI session (wake/ASK/REPLY/agents/HISTORY/SKILL) and the microphone LC3 stream
- Android notification → efs_transmit JSON file upload/allowlist check/display
- R1 v2 initialization, health/sport responses, GoMore `getAlgoKeyStatus`/`setAlgoKey` ack and local pkey acceptance
- G2 OTA 2.5.0.14 (hardware validation flag false), R1 DFU 2.5.0.0005
- G2 Hey Even false rejection rate/false acceptance rate by intonation and the `word` value of `codec wakeup`, manual invocation, and trimming behavior
- Actual G2/R1 connection sharing, raw write, and traffic through the ADB bridge

## 5. What the tests prove and do not prove

- The 84 unit tests verify **pure logic in encoders/decoders/parsers/validators/state machines** and fixed vectors. Examples: AA CRC/fragmentation, protobuf round trip/explicit 0, EvenHub/image, EvenAI, R1 v2 CRC/cmdWire/subWire, EVENOTA CRC/bundle, G2 OTA golden frame, R1 DFU packets, GoMore local/RAW/ready JSON, LC3 frame size, DashboardExt layout (including `widgetSeq` field 6).
- `verify_assets.py` checks the G1/G2 schema subset and hashes (362 messages/1,320 fields/135 enums/891 values) as well as firmware metadata provenance, that firmware binaries are not tracked in git, the G2 Hey Even extracted JSON keyword values (`hey_even` 567/100/1, `hi_even` 460/101/1), component hashes, the `parse_proto.py` tag-extraction regression (`widgetSeq=6`, repeated enum order 3/5/4, `aInt64`/`pPS` tags), the cloud API catalog 229 paths/counts by category and SHA-256, method hints 195 paths, OpenAPI 3.1 229 paths/200 operations/30 unknown, operationId uniqueness, response presence, and relative Markdown links in the docs. `extract_cloud_endpoints.py`, `extract_cloud_methods.py`, and `build_cloud_openapi.py` deterministically regenerate the three artifacts from `pp.txt`/`asm`.
- The emulator smoke test (AVD `even_test`, API 36) verifies APK installation, rendering of 8 tabs/12 sections, no crashes, and ADB bridge commands.
- Neither proves **whether hardware/firmware actually accepts those bytes**. Add vectors to the tests when physical-device captures become available.
