# Analysis methodology and tool notes

This document records the full procedure for extracting protocol knowledge from the official app and firmware, along with the pitfalls actually encountered in this work. When the next version is released, repeat the same sequence. A step-by-step checklist is in [next-version-playbook.md](../operations/next-version-playbook.md).

## 1. Evidence principles

1. **Constants must have a source.** Record at least one of a class/function address, asm call, firmware offset, public capture hex, public repository commit, or test vector.
2. **Do not put speculation in code.** If evidence is missing, mark it `Unconfirmed` and handle it with raw preservation or a default fallback.
3. **Cross-check two independent sources.** For example, R1 v2 was cross-checked against the blutter asm model, the firmware's 64-character pkey validation, and the repository's own CRC tests.
4. **Do not hide unverified hardware behavior.** Passing test vectors or emulator runs is not evidence for Confirmed. Until physical-device verification, a claim stays at Implementation basis.
5. **Preserve original bytes.** If a new firmware field is unknown, do not discard it; keep it as raw hex or a TSV log. It may become evidence for interpretation later.

## 2. Baseline artifacts and tool versions

| Tool/target | Version/commit | Role | What is kept in the repository |
|---|---|---|---|
| Official app | `com.even.sg` 2.5.0 (versionCode 250) | Primary baseline | Version, extracted schemas, evidence summary |
| jadx | 1.5.2 ([skylot/jadx v1.5.2](https://github.com/skylot/jadx/releases/tag/v1.5.2)) | Decompile 5 dex files | Summaries of relevant classes (the full tree is not stored in the repository) |
| blutter | 3.11.5 ([worawit/blutter](https://github.com/worawit/blutter), commit `4a60ac648bf448c5a7596437243bcd0b9376fdf0` at analysis time; Dart 3.11.5 snapshot `78da37fed6bf1489361a312568249f3f`) | `libapp.so` Dart AOT asm/pp/objs | `knowledge/specs/proto/` schemas, `parse_proto.py`, reproduction commands. The prebuilt `blutter_dartvm3.11.5_android_arm64` is not stored in the repository; regenerate it for the same Dart version |
| Ghidra | 12.2 headless ([NSA/ghidra](https://github.com/NationalSecurityAgency/ghidra)), OpenJDK 25 | Decompile native `.so` and R1 firmware | External working directory, `knowledge/tools/ghidra/` scripts |
| llvm-objdump | LLVM 21.1.8 ([llvm/llvm-project](https://github.com/llvm/llvm-project/releases), `--triple=thumbv7-none-eabi`) | Cross-disassemble R1 firmware | ELF wrapper script, key function addresses |
| Android SDK/NDK | compileSdk 36, NDK 28.2.13676358 ([Android Studio](https://developer.android.com/studio)) | Example app and liblc3 build | [`apps/example-react-native`](../../../apps/example-react-native/README.md), [`packages/lc3`](../../../packages/lc3/README.md) |
| Python | 3.14 standard library | Schema parsing/diff/verification/bridge CLI | `knowledge/tools/` |
| Public firmware archive | `AM-Guru/evenRealities-webflasher` `946d619d…` | G2/R1 firmware and metadata | Source URLs, hashes, metadata (firmware binaries are downloaded on demand into the external cache) |
| Public protocol references | `g2-kit-unofficial` `33da3a7e…`, `G2CC` `a401fc38…`, and others | Cross-check captures and hardware observations | [external-repos.md](../reference/external-repos.md) |

The full list of external repositories and their licenses is in [external-repos.md](../reference/external-repos.md).

## 3. Pipeline

```
Android app bundle or standalone APK
 ├─ manifest/resource analysis ───────── package, permissions, services, native libs
 ├─ jadx 1.5.2 ──────────────────────── Kotlin/Java shell, ezw_ble GATT/OTA native bridge
 ├─ blutter 3.11.5 (libapp.so) ──────── Dart AOT asm/pp/objs
 │    └─ parse_proto.py ─────────────── 362 messages/1,318 fields JSON
 │    └─ extract_enums.py ───────────── 134 enums/882 values JSON (objs.txt preferred)
 └─ Ghidra 12.2 headless ────────────── decompile only selected symbols in libeven/libmmkv/libehpk
Public firmware
 ├─ EVENOTA/G2 metadata parsing ──────── components/CRC/internal preamble/storage strings
 └─ R1 application.bin ──────────────── base 0x27000, Thumb ADR scan, ELF wrapper, llvm-objdump
Public reference repositories/captures
 └─ compare against asm/schema ───────── mismatches and hardware observations go to field-notes/open-questions
```

### 3.1 Unpacking the app bundle

Set `APP_BUNDLE` to the local archive path. Work in an empty directory outside the repository. Both reviewed app bundles contain the following base and ARM64 APKs.

```bash
unzip -l "$APP_BUNDLE"
unzip "$APP_BUNDLE" com.even.sg.apk config.arm64_v8a.apk -d splits
unzip splits/com.even.sg.apk -d apk/base
unzip splits/config.arm64_v8a.apk -d apk/arm64
```

- In the manifest, check the package (`com.even.sg`), versionName/Code, minSdk 28, targetSdk 36, permissions, services (such as `NotificationListenerService`), and ABIs.
- Even though the dex code is split into 5 files (`classes.dex`..`classes5.dex`), most BLE protocol logic is in `libapp.so` (Flutter Dart AOT).
- The original APK or app bundle is not stored in the repository for copyright and size reasons. Only the version, hashes, and analysis results are kept.

### 3.2 jadx: Java/Kotlin layer

```bash
knowledge/tools/jadx/bin/jadx -d jadx_out <dex or apk>
```

Findings from this analysis:

- `com.even.sg` / `com.even.even_core`: app initialization, some native bridges.
- `com.fzfstudio.ezw_ble`: official BLE wrapper. G2 OTA (`BleG2OtaNativeContext`), reconnection policy, security failure classification, write channels, and so on. It provides hints for the BLE state machine, but most protobuf/service logic is in the Dart AOT code.
- `com.tencent.mmkv`: settings persistence. Local key-value storage is handled by MMKV, with no BLE protocol logic.
- `com.even.translate.azure`, `com.even.sg.health/navigation/cdm`: some plugin/native integration.
- Conclusion: **The primary source for the BLE protocol is the `libapp.so` AOT asm and the Dart protobuf generated code.** jadx is used to check GATT/OTA surroundings and behavior outside the schema.

### 3.3 blutter: Dart AOT

`libapp.so` is arm64 Dart AOT, and class/field/function metadata remains in the snapshot. Use blutter to extract per-package asm under `asm/`, `pp.txt` (object/string pool), and `objs.txt`.

```bash
# example working directory
python3 knowledge/tools/blutter/blutter.py <directory containing libapp.so> <output directory>
```

Pitfalls recorded in this work:

- **Build failure 1**: CMake could not find the system ICU (`ICU_INCLUDE_DIR`, `uc`), so `dartvm_fetch_build` failed.
- **Build failure 2**: the capstone header (`capstone.h`) include path was missing, so the ninja build failed. Pass the capstone include path to CMake, or use a **prebuilt blutter binary** for the same Dart version (`blutter_dartvm3.11.5_android_arm64`).
- **Stopped during execution**: analyzing `libapp.so` with the prebuilt binary can stop in `processCallLeafRuntime` with "Analysis error ... timeout dumped core". The target package (`asm/even_connect/...`) and `pp.txt`/`objs.txt` may still be generated sufficiently, so **check that the files needed for schema extraction are actually present before using them.** If the full asm is needed, check the blutter patch for that version.
- blutter fails if the Dart version (snapshot hash) differs. Check the Dart snapshot in the beginning of `pp.txt` in `blutter_out` and in the blutter log.

The method and limitations for extracting schemas from the output are in [proto-schema-extraction.md](proto-schema-extraction.md).

### 3.4 Ghidra 12.2 headless: native

```bash
analyzeHeadless /tmp/ghidra/even-proj evenlib \
  -import apk/arm64/lib/arm64-v8a/libeven.so \
  -scriptPath knowledge/tools/ghidra \
  -postScript ExportDecompiled.java 'bert_load_model|speech_processor|EvenProcess|ProdScore' /tmp/libeven.txt 200
```

- `libehpk.so` (Rust): `unpack` package unpacker. Unrelated to BLE.
- `libmmkv.so` (Tencent MMKV): registers `com/tencent/mmkv/MMKV` in `JNI_OnLoad`. It is only a settings store and contains no protocol logic.
- `libeven.so` (30MB): ONNX Runtime + BERT/speech/translation pipeline. Full automatic analysis times out at the 420-second limit, so it is faster to import with `-noanalysis` and decompile only the selected symbols (`bert_load_model`, `speech_processor_set_config/process`, `EvenProcess::put/start/router_task_/scheduler_process_/output_process_/post_result_`, `ProdScoreProcessor`).
- Result: BLE/settings protocol logic is not in `libeven.so`. This is the basis for using local mocks for AI/ASR in the example app.

Keep full logs and decompiled text outside the repository. Reusable scripts are in `knowledge/tools/ghidra/`.

### 3.5 Firmware

- **G2 EVENOTA bundle**: metadata in `knowledge/specs/firmware/` and chapter 2 of [firmware-ota.md](../protocols/firmware-ota.md). `even-ota.ts` verifies the magic/TOC/128B component header/custom CRC-32C/internal preamble.
- **R1 `application.bin`**: raw ARM Cortex-M + Thumb. The base address, ADR scan, ELF wrapper, and `llvm-objdump` procedure are documented separately in [r1-firmware.md](r1-firmware.md).
- Firmware strings are often missed by Ghidra string search alone. In R1 the compiler computes string addresses directly with **Thumb `ADR`**, so an ADR operand scan cross-checked with `llvm-objdump` is required.

### 3.6 Public captures and reference repository comparison

- Confirmed hardware-capture-based observations (especially G2 EvenHub gotchas and audio 6450) in `g2-kit-unofficial`'s `ble/ring.ts`, `ble/ring.test.ts`, `ble/audio.ts`, and `ble/docs/*`.
- `G2CC`'s `docs/PROTOCOL_NOTES.md` and `G2_BLE_PROTOCOL.md` provide hardware-validated observations of G2 AA/EvenHub/services.
- Confirmed the latest G2/R1 firmware archive, G2 OTA/R1 DFU flows, and firmware metadata in `evenRealities-webflasher`.
- `G1_Extended` provided the public G1 protocol documentation, but G1 support was excluded (the knowledge is preserved in [legacy-g1.md](../history/legacy-g1.md)).
- If a reference repository differs from the repository's asm/schema, **prioritize hardware observations, but do not hide the difference; record it in the docs or open questions.**

## 4. Output locations by tool

| Artifact | Location | Notes |
|---|---|---|
| protobuf schema/enums | `$RESEARCH_DIR/knowledge/specs/proto/proto_schema_raw.json`, `proto_enums.json` | Machine-readable; compare with `knowledge/tools/update/schema_diff.py` |
| Schema extractors | `knowledge/tools/analysis/parse_proto.py`, `extract_enums.py` | Regenerated from blutter output; `verify_assets.py` checks builder tag-position regressions |
| Cloud API paths | `$RESEARCH_DIR/knowledge/specs/app/cloud-endpoints.json` + `knowledge/docs/reference/cloud-api.md` | Regenerate 229 paths from `pp.txt` with `knowledge/tools/analysis/extract_cloud_endpoints.py` |
| Cloud API methods/OpenAPI | `$RESEARCH_DIR/knowledge/specs/app/cloud-methods.json`, `$RESEARCH_DIR/knowledge/specs/app/cloud-api.openapi.json` | Extract methods/locations from asm with `extract_cloud_methods.py`, then generate with `build_cloud_openapi.py` (199 paths/200 ops, 30 unknown) |
| G2Setting/DevCfg detail dumps | `$RESEARCH_DIR/knowledge/specs/proto/g2_setting_schema.txt`, `dev_config_schema.txt` | Schema supplements |
| Ghidra evidence | External working directory | Decompilation/analysis logs |
| Ghidra scripts | `knowledge/tools/ghidra/*.java` | Includes R1 GoMore/ADR scripts |
| R1 raw→ELF | `knowledge/tools/r1/raw_to_elf.py` | Minimal ELF for `llvm-objdump` |
| Update/verification | `knowledge/tools/update/schema_diff.py`, `verify_assets.py` | Next-version diff/integrity |
| Firmware metadata | `knowledge/specs/firmware/*.json` + `README.md` | Hashes/sources/components |
| ADB BLE bridge | `knowledge/tools/adb_ble_bridge.py` | Used with the example app |

## 5. Key lessons from this work

- **G2 magicRandom stays in 1..255.** Hardware observations indicate that values of 256 or more are ignored on some paths.
- **proto2 explicit 0 matters.** If 0/false fields are omitted in `DevCfg`/`G2Setting`/`EvenHub`/`EvenAI`, the glasses may ignore the change or revert to defaults.
- **R1 v2 detection checks both CRCs.** A legacy 15B capture can coincidentally share the `0x64` marker, so a frame counts as v2 only when both the outer CRC32 and the model CRC16 match.
- **R1 `subWire` is not an ordinal.** Copy the `BleRing1SubCmd.subCmd(cmd)` table exactly. Module context matters, for example health module cmdWire 8=vivo and sport module cmdWire 8=sportRunData.
- **The R1 firmware load base is 0x27000.** If this value is wrong, every Ghidra/objdump address is off. Confirm it with the first vector table word (SP), the reset vector, and `ldr r0,[pc,#24]; bx r0` at file offset 0x488.
- **Do not give up when Ghidra finds zero string xrefs.** Scan Thumb ADR operands and cross-check with the literal pool or a minimal ELF plus llvm-objdump.
- **The EVENOTA CRC is not standard CRC-32C.** MSB-first poly `0x1EDC6F41`, init 0, no final xor. `"123456789"` → `0xC052A8C8`.
- **GoMore pkey is not authentication.** R1 2.5.0 firmware stores and checksums exactly 64B (0x40) only. Local pkey use can be attempted without the GoMore server, and RAW/local data must still work if it is rejected.
- **Dart protobuf `BuilderInfo` tag positions differ by method.** The `0x206(518)` in `pc()` is a kind argument, not a tag, and the `aInt64`/`pPS` tags are in `x2`. If `parse_proto.py` misreads these as tags, fields such as `DashboardExtLayoutConfigureFile.widgetSeq` are corrupted. Cross-check machine extraction results against the raw asm and tests.
- **Serialize BLE writes.** G2 serializes per frame, R1 per packet, and the firmware GATT layer uses a separate Mutex. Close the connection on timeout so a late write callback does not mix with the next write.
- **A bridge that shares the app connection** is far more useful for debugging. A separate GATT session conflicts with the app connection.

## 6. Related documents

- [proto-schema-extraction.md](proto-schema-extraction.md)
- [r1-firmware.md](r1-firmware.md)
- [evidence-and-confidence.md](evidence-and-confidence.md)
- [field-notes.md](../reference/field-notes.md)
- [open-questions.md](../reference/open-questions.md)
