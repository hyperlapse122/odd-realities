# protobuf schema extraction (`parse_proto.py` / `extract_enums.py`)

The Dart AOT code (`libapp.so`) of official app 2.5.1 retains field metadata for generated protobuf classes. Reading blutter asm with regex and instruction patterns reconstructs `BuilderInfo` registrations into JSON. Use `RESEARCH_DIR` for an external working directory when reproducing them.

## 1. Artifacts

| File | Contents | Baseline counts |
|---|---|---|
| `$RESEARCH_DIR/knowledge/specs/proto/proto_schema_raw.json` | Message list. Each entry `{class, file, fields:[{name, tag, type, kind, meth, repeated, kind_hex?}]}` | 362 messages, 1,320 fields, 28 generated files |
| `$RESEARCH_DIR/knowledge/specs/proto/proto_enums.json` | `{enumName: {value: NAME}}` | 135 enums, 891 values |
| `$RESEARCH_DIR/knowledge/specs/proto/dev_config_schema.txt` | Supplementary detail dumps for DevCfg/G2Setting and others | Human-readable table |
| `$RESEARCH_DIR/knowledge/specs/proto/g2_setting_schema.txt` | Full G2Setting field tree | Human-readable table |

Based on the official 2.5.1 Dart generated files:

- `even_connect/g2/proto/generated/**/*.pb.dart`: 28 generated files. Examples: `dashboard.pb.dart` (44 messages), `even_ai.pb.dart` (44), `EvenHub.pb.dart` (36), `terminal.pb.dart` (32), `dashboard_ext.pb.dart` (24), `conversate.pb.dart` (22), `g2_setting.pb.dart` (22), `teleprompt.pb.dart` (20), `note.pb.dart` (16), `navigation.pb.dart` (11), `translate.pb.dart` (10), `quicklist.pb.dart` (9), `health.pb.dart` (7), `ring.pb.dart` (3), `sync_info.pb.dart` (2), etc.
- `parse_proto.py` scans both the g2 path and the g1 path (`even_connect/g1/proto/generated/**/*.pb.dart`). The default count covers 362 G1/G2-path messages in 2.5.1, and G1 messages are not interpreted separately. Additional packages are outside the default output.
- Some services are not in the schema. The file service `efs_transmit` (0xC4/0xC5/0xC6), the OTA envelope (0xAA 0x21), and R1 frames are not protobuf or are defined separately, so they are analyzed separately with asm/firmware/public captures.

## 2. Extraction method

### 2.1 Prerequisites

A directory containing the following, obtained by analyzing the official app's `libapp.so` with blutter 3.11.5:

```
<blutter_out>/
  pp.txt
  objs.txt
  asm/even_connect/g2/proto/generated/**/*.pb.dart
  asm/even_connect/g1/proto/generated/**/*.pb.dart
```

### 2.2 Blutter failure and coverage

The locally researched Blutter commit `4a60ac648bf448c5a7596437243bcd0b9376fdf0` crashes when a synthetic `DartField` has no resolved type. Apply [the field-print patch](../../tools/analysis/blutter-dart-field.patch) to a separate checkout with `git apply --unidiff-zero /absolute/path/to/blutter-dart-field.patch` and rebuild it against the application's Dart VM version. The patch preserves the unresolved state as `<unresolved-type>`. Each inspected app produces one placeholder in Flutter `navigator.dart`. Inspect the tool's log for both analysis warnings and `exception:`. This Blutter revision catches standard exceptions and can return zero after one.

After running the extractor, check the emitted registrations with an independent counter.

```bash
python3 knowledge/tools/analysis/audit_proto_coverage.py /path/to/blutter_out
python3 -m unittest discover -s knowledge/tools/analysis/tests -v
```

To include audio, transcription, translation, MCU and vector-tile generated messages as well, use the expanded output and audit. The default output remains unchanged.

```bash
python3 knowledge/tools/analysis/parse_proto.py --all /path/to/blutter_out
python3 knowledge/tools/analysis/audit_proto_coverage.py --all /path/to/blutter_out
```

The expanded 2.5.1 output has 394 messages and 1,434 field registrations in 38 files. The `aD` type identifies a Dart double, whose specific float or double wire encoding must be verified separately. The specialized `aQS` fallback requires the observed constants in the emitted protobuf implementation. A clean audit covers emitted generated assembly, not omitted app code or the correctness of inferred field types.

### 2.3 Message schema

```bash
python3 knowledge/tools/analysis/parse_proto.py /path/to/blutter_out
# -> /path/to/blutter_out/proto_schema_raw.json
# stderr: messages 362 fields 1320
```

`parse_proto.py` behavior:

1. Find each `class X extends GeneratedMessage` region in the `.pb.dart` asm.
2. Parse the instruction sequence inside `static BuilderInfo _i()`.
3. Treat `BuilderInfo::<method>` calls as fields, and extract `[pp+...] "fieldName"`, the tag (`mov x0,#imm`), the type (`TypeArguments: <...>` / `Closure: () => ...` / `Instance_*`), and kind bits from the preceding instructions.
4. Correct the type and repeated flag by method name: `aOS`→string, `aOB`→bool, `aInt`/`aInt64`, `pc`/`pPS`/`p` are repeated candidates, `e` is enum, and `aOM` is a nested message.

JSON example:

```json
{
  "class": "G2SettingPackage",
  "file": "even_connect/g2/proto/generated/g2_setting/g2_setting.pb.dart",
  "fields": [
    {"name": "commandId", "tag": 1, "type": "g2_settingCommandId", "kind": null, "meth": "e", "repeated": false},
    {"name": "magicRandom", "tag": 2, "type": "int", "kind": 32768, "meth": "a", "repeated": false, "kind_hex": "0x8000"},
    {"name": "deviceReceiveInfoFromApp", "tag": 3, "type": "DeviceReceiveInfoFromAPP", "kind": null, "meth": "aOM", "repeated": false}
  ]
}
```

### 2.4 Enums

```bash
python3 knowledge/tools/analysis/extract_enums.py /path/to/blutter_out/objs.txt /path/to/blutter_out/proto_enums.json
# stderr: enums=135 values=891
```

`extract_enums.py` prefers `objs.txt` (`pp.txt` is also accepted as input when it has the same format). `pp.txt` exposes only representative instances referenced by code, so enum values can be missing. It collects only objects of the following form.

```
[pp+0x13010] Obj!ConversateCtrlCmd@45899e1 : {   # the actual file contains Obj!... blocks in objs.txt
  Super!ProtobufEnum : {
    off_8: int(0x2),
    off_10: "CLOSE"
  }
}
```

- Use only objects with `Super!ProtobufEnum`. Ignore runtime/UI enums with the same name (such as `Super!_Enum`).
- Values are the `off_8` integer and names are the `off_10` string. Merge multiple objects with the same name and sort by numeric key.
- On 2.5.1 it generates the same 135 enums/891 values as `proto_enums.json` (script verified). Runtime/UI enums (`Super!_Enum`) are excluded; runtime enums such as `BleRing1SleepStageType` are read separately from `objs.txt` and documented in [r1-health.md](../protocols/r1-health.md).

## 3. Limitations and notes

1. **Some information disappears in AOT.** This is a `product no-code_comments` build with code comments stripped, so some enum member names are missing from pp. For example, `eEvenAICommandId` is missing 3 ASK, 4 ANALYSE, 5 REPLY, and 7 PROMPT. Fill such values from command flows such as the commandId table in `EvenAiProto.kt`, other asm, or field oneofs, and mark them in the docs as "not sufficient from the schema alone".
2. **`kind`/type values are inferred.** `parse_proto.py` estimates types from register movement patterns and method names. Tags or field names may be empty or `null`. Compare actual encoding against `ProtoWriter` or test vectors.
3. **proto2 presence rules are not visible in the schema.** Check fields that must be written explicitly as 0/false in test vectors or public captures and encode them with `*Always`.
4. **Names do not affect the wire.** On the wire, only field numbers and types matter. Names come from pp strings in asm and may mix camelCase and snake_case inconsistently.
5. **`parse_proto.py` scans only `BuilderInfo` builders.** It may miss separately built constant/enum tables or some service ID/commandId enums, so review the constant tables in the example app (`examples/android/`) and [gomore.md](../protocols/gomore.md) as well.
6. **Dart protobuf builder tag positions differ by method.** `aOS/aOB/aInt64/pPS` take the tag in `x2/r2`, repeated enum `pc()` uses the `mov x0,#tag` before the name as the tag, and the trailing `mov x0,#0x206(518)` is a protobuf kind argument. Ignoring this difference causes corruption such as `DashboardExtLayoutConfigureFile.widgetSeq` being recorded as 518. After the 2026-12-16 fix, `verify_assets.py` regression-checks `widgetSeq=6`, `DashboardDisplaySetting.statusDisplayOrder=3/widgetDisplayOrder=5`, `WatchfaceLayout2Cfg.list=4`, `QuicklistItem.timestamp=4`, `List_ItemContainerProperty.ItemName=4`, `LocationList_msg.locationName=2`, `WatchfaceLayout4Cfg.worldClockName=3`, and logger/tracepoint `fileName=1`. After extraction, update the SHA-256 in `knowledge/specs/proto/README.md` together with this check list.
7. **Diff on the next version.** Compare message/field/enum changes with `knowledge/tools/update/schema_diff.py`, and investigate new fields according to [next-version-playbook.md](../operations/next-version-playbook.md).

## 4. Regenerating the schema for the next version

```bash
# 1) Prepare blutter output for the new app (knowledge/docs/analysis/methodology.md 3.3)
# 2) Extract in a new directory (do not overwrite the existing specs)
python3 knowledge/tools/analysis/parse_proto.py /path/to/new_blutter_out
python3 knowledge/tools/analysis/extract_enums.py /path/to/new_blutter_out/objs.txt /path/to/new_blutter_out/proto_enums.json
# 3) Compare against the previous baseline
python3 knowledge/tools/update/schema_diff.py \
  $RESEARCH_DIR/knowledge/specs/proto/proto_schema_raw.json /path/to/new_blutter_out/proto_schema_raw.json \
  --old-enums $RESEARCH_DIR/knowledge/specs/proto/proto_enums.json \
  --new-enums /path/to/new_blutter_out/proto_enums.json
# 4) Keep both baselines in separate versioned directories outside the checkout.
```

`schema_diff.py` reports added/removed messages, field tag/name/type/repeated changes, and enum additions/removals/value changes. See `knowledge/tools/update/README.md` for detailed usage.
