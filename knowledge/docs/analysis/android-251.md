# Android 2.5.0 and 2.5.1 comparison

This record describes a reproducibility check on 2026-12-24. It covers the Android packages and recovered Dart protobuf registrations, not device behavior. The binaries and generated research snapshots remain outside the public repository.

## Input artifacts

| Input | Package version | Bytes | SHA-256 | Provenance and scope |
| --- | --- | ---: | --- | --- |
| App bundle | `com.even.sg` 2.5.0 (250) | 438,658,291 | `50682e7b37d6b2a263dac5d9ba3e7e42ef2b7d3e9a5a8a34d8715df3d94d4b00` | Previously downloaded APKPure file recovered locally. [APKPure's 2.5.0 listing](https://apkpure.net/cn/even-realities/com.even.sg/download/2.5.0) publishes the same digest. |
| App bundle | `com.even.sg` 2.5.1 (251) | 461,055,775 | `62deae05186b5d5b04af645d131b284e6536b26b55990b60e4b5876d374b49ff` | User-provided file, matches the [prior evidence record](evidence-and-confidence.md). |
| 2.5.0 base APK | 250 | 103,504,108 | `6316ccc90e79f0c2dcbde2a74c0e7535d192182956cdce50909765b4688b2032` | The prior extracted base APK matches the app bundle member. |
| 2.5.1 base APK | 251 | 119,635,519 | `aabaa471bfaae73400daa0c977d28c8854e5107f2c20d10dc3129ca942d929bf` | Extracted from the user-provided app bundle. |
| 2.5.0 ARM64 `libapp.so` | 250 | 80,610,224 | `d130160c799183fcc841b3ca4385d4c30dd985012b6680f0bb95090515b5a5be` | Prior extraction. Its ARM64 split matches the app bundle member SHA-256 `f6345e29fb03b55f57968f0847854b2f2a781f2e0db7c7d528ed168b698dcf79`. |
| 2.5.1 ARM64 `libapp.so` | 251 | 82,641,840 | `34ba9837a07f23ed3209399a27bfe68a332a609cc2835d0b84707746bfbb2714` | Extracted from the app bundle ARM64 split, matches the prior evidence record. |

The 2.5.0 app bundle contains 20 APK members and the 2.5.1 app bundle contains five. Both app bundle manifests name 73 distinct permissions, minimum SDK 28 and target SDK 36. APKPure lists 2.5.0 on 2026-12-04 and 2.5.1 on 2026-12-21 in its [version history](https://apkpure.net/cn/even-realities/com.even.sg/versions). These are third-party listing dates, not independently established official release dates. `apksigner verify --print-certs` succeeded for all 25 APK members of both app bundles. All 25 report signer certificate SHA-256 `f1ff544cfa3112ab594a1591283d239b4b202496bf7ba03295a77a1f00bba779`. This confirms consistency between the inspected APK signatures. The certificate has not been independently matched to an authoritative publisher fingerprint.

Firecrawl's local request to the APKPure 2.5.0 page returned HTTP 403. Its listing was accessed through the web search fallback.

## Reproduced schema comparison

Both ARM64 apps contain Dart VM 3.11.5 and were processed with the same locally built Blutter source at commit `4a60ac648bf448c5a7596437243bcd0b9376fdf0`. The original Blutter terminated with SIGSEGV during `DartDumper::DumpCode`. GDB located the fault in `DartField::Print`, at a dereference of a null synthetic field type. Initializing the synthetic field pointers alone did not resolve the crash. The [reproducible patch](../../tools/analysis/blutter-dart-field.patch) initializes them and prints `<unresolved-type>` for an unavailable type. Each version emits one such placeholder in Flutter's `navigator.dart`. With that patch, both builds completed assembly, IDA and Frida generation without an exception. This result does not resolve the synthetic type.

The original 2.5.1 crash left 4,639 assembly files. The patched run emitted 7,221, recovering 2,582 paths absent from the interrupted output, including BLE, transcription and translation libraries. The patched runs still log one `processCallLeafRuntime` analysis warning for 2.5.0 and two for 2.5.1, so successful termination does not establish correct interpretation of every function. In particular, implementation semantics and server behavior need separate validation.

The patched 2.5.0 run emitted 6,834 assembly files. Relative to that run, 2.5.1 has 550 additional paths and 163 paths absent. In the `flutter_ezw_asr` directory, 16 paths appear and two disappear. In `translate`, seven appear and two disappear. These are path comparisons and do not prove which features execute or improve latency or accuracy.

The earlier 362-message number covers only the G1/G2 `even_connect` generated paths. The complete emitted `*.pb.dart` file set contains ten additional files and 32 additional messages in each version, including audio, transcription, translation, MCU and vector-tile models. The expanded comparison finds 38 files and 394 messages in both versions, with 1,432 registrations in 2.5.0 and 1,434 in 2.5.1. The new `--all` mode includes these paths without changing the existing default output. The parser recognizes the additional `aI`, `aD` and specialized `aQS` registrations. The `aQS` interpretation requires the observed registration constants in the Dart protobuf implementation. Dart `double` does not by itself establish whether an `aD` field uses float or double wire encoding. The expanded registration comparison found the same two additions. Its JSON SHA-256 is `dac8950ad23061d0b427177ab5a084f6d88bd3e80cae497f3b3f8b575751b33c` for 2.5.0 and `a0ffeda9490da814a049ab4baf529b7a8fe7cf2822bf0de436bd3378e9080a0f` for 2.5.1.

An independently implemented [registration coverage audit](../../tools/analysis/audit_proto_coverage.py) counted one builder per generated message, compared each builder's field-registration method counts with the parsed schema, and checked missing names, types, tags and duplicate tags. The standard scope has 28 generated files and 362 classes in each version. The expanded scope has 38 generated files and 394 classes. Each emitted class has one builder, and neither scope reports a registration discrepancy or a missing extracted name, tag or Dart value type. This checks the emitted generated paths, and does not prove that Blutter found all classes, that each extracted type is semantically correct, or that hidden, non-protobuf or server interfaces are covered.
Run the **same current** `parse_proto.py` and `extract_enums.py` on each version before comparing. The old 2.5.0 JSON was produced with an earlier extractor and produces spurious additions when directly compared with the current 2.5.1 JSON. Re-extraction yields the following.

| G1/G2 subset | 2.5.0 | 2.5.1 |
| --- | ---: | ---: |
| Messages | 362 | 362 |
| Fields | 1,318 | 1,320 |
| Enum groups | 134 | 135 |
| Enum values | 882 | 891 |

The comparison reports `EvenAIConfig.disableVoiceWakeupDuringFeatures` at tag 7 and `HealthSleepDetail.utcOffsetMinutes` at tag 6 as added fields. It also reports the nine-value `NavigationDeviceAction` enum, which the existing analysis describes as app actions rather than BLE command values. The recovered registration difference alone does not establish firmware support, persistence or hardware behavior. See [G2 settings codes](../reference/g2-settings-codes.md) for field types and the existing interpretation.

For reproducibility, the regenerated 2.5.0 schema and enum JSON hashes are `25506038137d25837fa71e0e365f12d8ffb84c7cc72cb872d6758bc1bbbf903c` and `4f2ab7a2966eb63a6713f403d667866ad2c81356a8582a8ecfd89f6a7c4c5894`. The 2.5.1 hashes are `4cc8a866d1014e35c8405e20fd96992775c395e46afd6dfe7345922a1e4b0406` and `28135dd830d8673051fbfa98bb16efd07607dab82ca7cf598dfaee5c2e841995`. These files are research inputs and are not redistributed here.

For R1 update discovery, the emitted 2.5.1 code contains `CheckUpdateController.checkRingUpdate`, `queryFirmwareInfo`, `ApiServiceCommonExt._checkFirmwareSource` and `downloadR1Firmware`. The request construction includes an `is_ring` map key and selects a firmware source. These are static call-path observations. They establish neither a live server response nor the availability, version or authenticity of any particular file.

The [extraction guide](proto-schema-extraction.md) documents the input and extraction commands. After extracting both versions with the same scripts, run `knowledge/tools/update/schema_diff.py` with both schema paths and the matching `--old-enums` and `--new-enums` paths. Generated registrations cover neither non-protobuf services nor all app and server behavior.

## App bundle members

| Version | File | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| 2.5.0 | `com.even.sg.apk` | 103,504,108 | `6316ccc90e79f0c2dcbde2a74c0e7535d192182956cdce50909765b4688b2032` |
| 2.5.0 | `config.es.apk` | 37,273 | `20f9d631f1d2d6f51c4148daa586b846dd33656a6801d5124c82f599061a3de1` |
| 2.5.0 | `config.fr.apk` | 33,177 | `4e42a28f3292c00c4e6a23c83e51f0bd2e4434f0cea2eee52f074edba57142a5` |
| 2.5.0 | `config.hi.apk` | 29,081 | `f61f4d84b88188c38a65e5a9314bfbbc3c8ec9a5d79fb4fde9c0ba8b99266d24` |
| 2.5.0 | `config.in.apk` | 29,081 | `00e6b55a1d3fb1f2db1cbca84fdcc04e564c85d12daccd16fc35de31c64ad851` |
| 2.5.0 | `config.ko.apk` | 29,081 | `93769ec5d152d18593178de6d95f73ffdd3f9b0a1dc785dccb6bb0f47f882da5` |
| 2.5.0 | `config.my.apk` | 29,081 | `0d8c593925f0dd4ec4b7171fad11633172dd7db8351d80fece96f64a0e507768` |
| 2.5.0 | `config.pt.apk` | 33,177 | `eb2c0de76d69ebfcfb37c30ffe8fea1b049e022481713b4aedc67cf3ffcdd0de` |
| 2.5.0 | `config.ru.apk` | 33,177 | `21ed306a283333ba782aecac6d59ed1befdeea38eb082825ef853530a97efab9` |
| 2.5.0 | `config.th.apk` | 29,081 | `74db171459da7ca86a76e038dee88643881f399a6834fc76fe7e1aeed413d0e5` |
| 2.5.0 | `config.tr.apk` | 29,081 | `e98ec1898a9827a54b64ac0978195763651d643e56cf848885619f0b155b91d6` |
| 2.5.0 | `config.vi.apk` | 29,081 | `ccc1cab5949c12ef3a2a4b05a9c2738085d1bb8fe14684f156542d3fcbe04dc8` |
| 2.5.0 | `config.xxhdpi.apk` | 100,784 | `5903048ae01fff09952c3669f1d3d3dee0bbaac4928b60b2f768415e25a32a95` |
| 2.5.0 | `config.zh.apk` | 41,369 | `9862a1d18516ef38ea24aa08116e52eccba20fd5858bd4325d833463a3741ebe` |
| 2.5.0 | `config.en.apk` | 45,465 | `09bbb752dea577230abdb065cd0d15cb3714ab912b4ba232b1b3cf231ce726b6` |
| 2.5.0 | `config.it.apk` | 29,081 | `0ce32d52d862cbb366583262d8f3ef1c988ed2ac63f92d633ef8ab92478e7435` |
| 2.5.0 | `config.ar.apk` | 29,081 | `537a4384162b433547fe1be085e9a7f82b9d667ca5144083e524139bd5b30f4e` |
| 2.5.0 | `config.de.apk` | 29,081 | `6924aa01bf9d783d296a26a7e75f407410e50075f2e7bdd8812be55757474702` |
| 2.5.0 | `config.arm64_v8a.apk` | 334,499,941 | `f6345e29fb03b55f57968f0847854b2f2a781f2e0db7c7d528ed168b698dcf79` |
| 2.5.0 | `config.ja.apk` | 29,081 | `8e39dc1c7ce3b5f8f56facf06211e2e5db4524c678491091a418456bc4eb614b` |
| 2.5.1 | `com.even.sg.apk` | 119,635,519 | `aabaa471bfaae73400daa0c977d28c8854e5107f2c20d10dc3129ca942d929bf` |
| 2.5.1 | `config.arm64_v8a.apk` | 341,266,614 | `9c102d5678bae20b1ba726e165baa13c6d09eec771cfded0a9502eff02411f11` |
| 2.5.1 | `config.en.apk` | 45,465 | `a12c8bef0724933c65f11175def865ca19d5cc4e489daf367bb00ee738c058d3` |
| 2.5.1 | `config.fr.apk` | 33,177 | `2fe349dc02f8a7b0bff156906cbaf2d903068b07ce2026b2efeb39a28a7a18c7` |
| 2.5.1 | `config.mdpi.apk` | 67,903 | `7485d859f8f3c3134cf7f03b47cee1c51660212ff3f3b9427c2d82bd876a7ab9` |
