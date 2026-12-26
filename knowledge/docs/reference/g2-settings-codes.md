# G2 settings codes in Example

Connect G2 and open **Gear → Settings → Language and units**. Choose **Glasses language → Korean (index 8) → Apply language** for Korean. This sends index 8 to the glasses. Phone UI language and translation source/target languages are separate. To keep the dashboard visible, choose **Dashboard auto-off → Never → Apply dashboard auto-off**. Check the result on the glasses. Neither ModuleConfig event acknowledges a saved change.

For **Apply units and formats**, pick the missing values first. The app sends all five fields together, retaining reported values you did not edit, including unfamiliar codes. An absent field has no implied zero. A settings report from the firmware can omit all five fields. A packet, response or matching echo alone cannot prove persistence after reboot.

## What changed from Android 2.5.0 to 2.5.1

Compared the 250 and 251 manifests for `com.even.sg`, the ARM64 split contents and the [extracted protobuf data](../../specs/proto/README.md). Both have 73 distinct permission names, 30 services, 12 activities and five DEX files. Receiver count rose from 13 to 14 with `QuicklistAlarmReceiver`. ARM64 library count rose from 47 to 48 with `libeven_cloud_dart.so`. These names alone do not establish behavior. Cloud and other historical [2.5.0 analysis](../protocols/communication.md) remain version-specific.

| Extract | 2.5.0 | 2.5.1 |
| --- | --- | --- |
| Messages / fields | 362 / 1,318 | 362 / 1,320 |
| EvenAIConfig | No tag 7 | `disableVoiceWakeupDuringFeatures`, uint32 (kind 0x8000). No feature bit assignments established. |
| HealthSleepDetail | No tag 6 | `utcOffsetMinutes`, sint32 (kind 0x2000), signed ZigZag minutes |
| Enum groups / values | 134 / 882 | 135 / 891 |
| NavigationDeviceAction | Absent from extract | 0 menu, 1 select, 2 close, 3 review, 4 compass, 5 compassStart, 6 compassComplete, 7 switchMode, 8 endSession |

The last row describes app actions. See `navigation_device_request.dart` for the conversion from Navigation_Cmd_list. Do not send those action ordinals as BLE commands. No existing tags or shortcut assignments changed in the comparison. Both extracts contain **11 Note**, omitted from the earlier table.

## Language and dashboard

ModuleConfig uses service 0x20, command 0. Dots separate nested protobuf tags. For language **3.1**, the app explicitly serializes zero. Use the sync map rather than the app's internal language ordinal (Korean is internally 9).

| Index | Language | Index | Language | Index | Language |
| --- | --- | --- | --- | --- | --- |
| 0 | English | 1 | German | 2 | French |
| 3 | Spanish | 4 | Italian | 5 | Japanese |
| 6 | Simplified Chinese | 7 | Traditional Chinese | 8 | Korean |

In the 2.5.1 ARM64 output, follow `core/i18n/glasses_language_sync.dart` at 0x2ed95c8 to the nine-entry map at pp+0x4bf08. Match object identities in objs.txt with `app_language_registry.dart` (0x34f2b60 and 0x36074dc). The two Chinese values resolve to Hans and Hant in that order. The sender calls sendSysLanguageChangeEvent at 0x45f8f70. Firmware records unsupported-language fallback at 0x383edd, set at 0x383f35, store at 0x3c5859 and read at 0x3c9ee5. Its strings do not list individual languages or the fallback index.

Dashboard **4.1** accepts **3, 5, 10, 15** seconds in the official picker. **65365 (0xFF55)** disables auto-off. See ScreenOffOption in `auto_screen_off_out_model.dart` and the special case at 0x3a1c1a8. Firmware confirms Never at 0x37f499, read at 0x376501, set at 0x378a11 and save at 0x398de5. The earlier demo values 0 and 1 have no confirmed meaning here.

## G2Setting

For service 0x09, command 1, paths below start within InfoFromApp (outer field 3). The five Universe fields are under tag 9. The app's `common/services/setting/unit_service.dart` (0x390c160–0x390c258) and `g2_setting.pb.dart` establish ordering. Firmware help strings give the meanings below.

| Setting | Path | Values | Bundle offset |
| --- | --- | --- | --- |
| Unit system | 9.1 | 0 metric, 1 imperial | 0x361b2d |
| Distance | 9.2 | 0 km, 1 miles | 0x361af2 |
| Time | 9.3 | 0 24-hour, 1 12-hour | 0x361a20 |
| Date | 9.4 | 0 YYYY/MM/DD, 1 MM/DD/YYYY, 2 DD/MM/YYYY | 0x361a9b |
| Temperature | 9.5 | 0 unknown (enum), 1 Celsius, 2 Fahrenheit | 0x361a5b |
| Dominant hand | 11.1 | 0 left, 1 right | 0x361b70 |

**Shortcuts (13).** Glasses target is 0 none, 1 left, 2 right. The glasses and ring use ShortcutApplicationType. Firmware logs separate targets and apps at 0x3377d1 and EvenHub details at 0x379ff1. The enum does not guarantee that every target can run every app.

| Code | App | Code | App |
| --- | --- | --- | --- |
| 0 | None | 7 | Translate |
| 1 | Even AI | 8 | Teleprompt |
| 2 | Menu | 9 | Navigation |
| 3 | Quick Note | 10 | Terminal |
| 4 | Quicklist | 11 | Note |
| 5 | Notifications | 12 | EvenHub |
| 6 | Conversate | | |

**Numeric inputs.** [Example validation](../../../apps/example-react-native/src/features/tools/settings-controller.ts) accepts brightness (1) from 2 to 100, Y (2), X (3) and app page (7) from 0 to 10, head-up angle from 0 to 60 and calibration from 0 to 255. These are client limits. The firmware page log at 0x372f39 supplies no page names.

## App-specific codes

- **Translation.** `proto_translate_ext.dart` handles inbound 0xA3 (163), path 6.1, as a raw mode. Firmware strings at 0x419b3d and 0x3f4e35 do not identify 0 or 1. Example keeps both numeric. Outbound support and their meanings remain unconfirmed.
- **Navigation.** The official basic_info_msg uses 1 walking and 2 cycling in `proto_navigation_ext.dart`. The travel mode handler in `glasses_travel_mode_switch.dart` validates these two choices for request 0x12. Response 0x13 carries a separate acceptance flag. See firmware 0x39a04d. Example uses the same labels for its legacy service 0x08 command 0 path 11.1. Equivalence on hardware and the meaning of 0 are unverified.
- **Teleprompt.** `proto_teleprompter_ext.dart` maps 0 AI, 1 manual, 2 auto, 3 local, with manual fallback. Scroll codes are 0 continuous, 1 pagination, 2 disabled. Global options use command 5 and switch messages use 0xA8/0xA9. See firmware 0x39ce05 and 0x3bdf19. The demo sets options internally.

## Reproduce and interpret the evidence

The supplied 2.5.1 app bundle has SHA-256 `62deae05186b5d5b04af645d131b284e6536b26b55990b60e4b5876d374b49ff`. The ARM64 libapp.so in config.arm64_v8a.apk has SHA-256 `34ba9837a07f23ed3209399a27bfe68a332a609cc2835d0b84707746bfbb2714`. Use the [extraction guide](../analysis/proto-schema-extraction.md) for each version, then compare both schema and enum files with [schema_diff.py](../../tools/update/schema_diff.py). Blutter reported processCallLeafRuntime warnings. The diff covers recovered registrations and objects, not all executable behavior.

On 2026-12-21 the [public archive](https://github.com/AM-Guru/evenRealities-webflasher/tree/946d619ddd25633956f41ffcfd81289a6746a8e8/public/firmware-updates) still listed G2 **2.5.0.14** and R1 **2.5.0.0005** as the newest archived versions. Both matched the [pinned firmware](../../specs/firmware/README.md). The official [G2 update procedure](https://support.evenrealities.com/hc/en-us/articles/13499311356943-Update-Even-G2-Firmware) checks availability on a connected device. A staged rollout can differ. No physical glasses were tested.

Firmware offsets above are hexadecimal byte positions in the complete G2 EVENOTA bundle, not addresses in the extracted main image. From the repository root run

```sh
python3 knowledge/tools/update/fetch_firmware.py ensure --device all
LC_ALL=C strings -t x "${EVEN_FIRMWARE_CACHE:-$HOME/.cache/odd-realities/firmware}/g2/2.5.0.14/bundle.bin" | grep -Ei 'language|dashboard|metric_unit|distance_unit|time_format|date_format|temperature_unit|dominant_hand'
```

## Verification coverage

The Example integration test selects Korean, Never and an imperial format set and checks the outgoing values. The settings harness checks fixed Universe payloads, acknowledgement, and report decoding for every named format code. Separate tests cover preserving unlabelled fields and accepting a later report that differs from the acknowledged write. Run these with `pnpm --filter @odd-realities/example test tests/features/tools/settings.test.ts tests/features/tools/session-settings.test.ts tests/app/app-integration.test.tsx`.

The [Android captures and run notes](../../../apps/example-react-native/parity/android/README.md#251-settings-follow-up) identify the build and backend used for each capture. They record native picker selection and a separate Renode run. Firmware readback per option, persistence after reboot on physical G2, and iOS picker captures remain open. Translation mode meanings and the legacy navigation command's equivalence remain unverified.

### G2 2.5.0.14 firmware trace, 2026-12-23

Run `node apps/example-react-native/scripts/action-matrix.mjs node --only 'set-universe|set-language-index|set-dashboard-auto-close|refresh-config'`.
All four actions passed with the original firmware in Renode. Event numbers
refer to run 43113333 and change on replay.

| Event | Observation |
| --- | --- |
| 1647, 1650 | Korean sent as 8. Firmware logged SystemLanguageSaveToFlash with language 8. |
| 1706 | Never sent as 65365 (protobuf d5 fe 03). No saved-value reply observed. |
| 1725, 1733, 1755 | The write, firmware UART and returned Universe message agreed on 1, 1, 1, 2, 2 for Imperial, Miles, 12-hour, DD/MM/YYYY and Fahrenheit. |
| 1789, 1804 | A separate refresh returned both firmware versions and omitted Universe. |

The settings regression test replays the captured echo and the subsequent
report body with the new request's magic. It verifies that a refresh updates
the firmware versions while retaining the last reported formats. A fresh
connection cannot infer these formats from the refresh alone.

The iOS Release run 3f5c13b3 selected Korean,
Never and
all five formats in SwiftUI menus.
The [four checks](../../../apps/example-react-native/parity/ios/results.tsv) include a separate console refresh.
