# Protobuf schema research (official app 2.5.1)

The files listed below are historical research outputs and are no longer tracked. `RESEARCH_DIR` refers to a directory outside the repository.

These were extracted from `blutter_out/asm/even_connect/g2/proto/generated/**/*.pb.dart` asm. For the method and limitations, see [proto-schema-extraction.md](../../docs/analysis/proto-schema-extraction.md).

| File | Schema | SHA-256 | Description |
|---|---|---|---|
| `proto_schema_raw.json` | 362 messages / 1,320 fields / 28 generated files | `4cc8a866d1014e35c8405e20fd96992775c395e46afd6dfe7345922a1e4b0406` | `[{class,file,fields:[{name,tag,type,kind,meth,repeated,...}]}]` |
| `proto_enums.json` | 135 enums / 891 values | `28135dd830d8673051fbfa98bb16efd07607dab82ca7cf598dfaee5c2e841995` | `{enumName:{value:NAME}}` (ProtobufEnum only) |
| `dev_config_schema.txt` | DevCfg and other auxiliary schemas | - | Human-readable field/method dump |
| `g2_setting_schema.txt` | Full G2Setting field tree | - | Human-readable table |

Note:

- `proto_enums.json` is produced by `extract_enums.py`, which prefers `objs.txt` over `pp.txt` and collects all `Obj!<Enum>@addr` blocks (pp exposes only some representative instances). Even so, values whose names did not survive in the AOT build, such as ASK(3)/ANALYSE(4)/REPLY(5)/PROMPT(7) for `eEvenAICommandId`, are covered in [communication.md](../../docs/protocols/communication.md) section 3.6 and the commandId table in the example code. Runtime enums (`Super!_Enum`) are not included and are checked separately from objs.txt in places such as `knowledge/docs/protocols/r1-health.md`.
- On 2026-12-16, a tag-extraction bug in `parse_proto.py` was fixed. It corrected reading the `0x206(518)` kind argument of repeated enum `pc()` as a field tag (for example, the actual tag of `DashboardExtLayoutConfigureFile.widgetSeq` is **6**, and `DashboardDisplaySetting.statusDisplayOrder=3`, `widgetDisplayOrder=5`, `WatchfaceLayout2Cfg.list=4`) and missing tags for `aInt64`/`pPS` (`QuicklistItem.timestamp=4`, `List_ItemContainerProperty.ItemName=4`, `LocationList_msg.locationName=2`, `WatchfaceLayout4Cfg.worldClockName=3`, `request_filelist_msg.fileName=1`, `tracepoint_filelist_msg.fileName=1`). `verify_assets.py` regression-checks these tags.
- Non-protobuf items (efs_transmit, G2 OTA envelope, R1 frame, EvenHub image BMP) are not in this schema and are covered in `knowledge/docs/protocols/`.
- New-version extraction/comparison:

```bash
python3 knowledge/tools/analysis/parse_proto.py /path/to/blutter_out
python3 knowledge/tools/analysis/extract_enums.py /path/to/blutter_out/objs.txt /path/to/blutter_out/proto_enums.json
python3 knowledge/tools/update/schema_diff.py $RESEARCH_DIR/knowledge/specs/proto/proto_schema_raw.json /path/to/blutter_out/proto_schema_raw.json \
  --old-enums $RESEARCH_DIR/knowledge/specs/proto/proto_enums.json --new-enums /path/to/blutter_out/proto_enums.json
```
