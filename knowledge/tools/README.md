# Tools

| Path | Purpose | Usage |
|---|---|---|
| `analysis/parse_proto.py` | Extract protobuf message schemas from blutter asm | `python3 knowledge/tools/analysis/parse_proto.py /path/to/blutter_out` |
| `analysis/extract_enums.py` | Extract ProtobufEnum from blutter `objs.txt` (preferred) or `pp.txt` | `python3 knowledge/tools/analysis/extract_enums.py objs.txt out.json` |
| `analysis/extract_cloud_endpoints.py` | Extract official app cloud/API paths from blutter `pp.txt` | `python3 knowledge/tools/analysis/extract_cloud_endpoints.py pp.txt $RESEARCH_DIR/knowledge/specs/app/cloud-endpoints.json` |
| `analysis/extract_cloud_methods.py` | Extract HTTP methods and query/body positions from calls around path literals in blutter `asm` | `python3 knowledge/tools/analysis/extract_cloud_methods.py asm $RESEARCH_DIR/knowledge/specs/app/cloud-endpoints.json $RESEARCH_DIR/knowledge/specs/app/cloud-methods.json` |
| `analysis/build_cloud_openapi.py` | Generate OpenAPI 3.1 JSON from the path catalog and method evidence | `python3 knowledge/tools/analysis/build_cloud_openapi.py $RESEARCH_DIR/knowledge/specs/app/cloud-endpoints.json $RESEARCH_DIR/knowledge/specs/app/cloud-methods.json $RESEARCH_DIR/knowledge/specs/app/cloud-api.openapi.json` |
| `analysis/inspect_g2_hey_even.py` | Extract codec/main Hey Even keywords and markers from the G2 EVENOTA bundle | `python3 knowledge/tools/analysis/inspect_g2_hey_even.py $HOME/.cache/odd-realities/firmware/g2/2.5.0.14/bundle.bin $RESEARCH_DIR/knowledge/specs/firmware/g2-hey-even.json` |
| `update/schema_diff.py` | Diff old/new schema and enums | [update/README.md](update/README.md) |
| `update/fetch_firmware.py` | Download and verify pinned G2/R1 firmware into the external cache | `python3 knowledge/tools/update/fetch_firmware.py ensure --device all` |
| `update/verify_assets.py` | Verify metadata/provenance, schema counts, documentation links, and required files | `python3 knowledge/tools/update/verify_assets.py` |
| `r1/raw_to_elf.py` | Wrap R1 raw firmware in a minimal ELF32 for use with llvm-objdump | `python3 knowledge/tools/r1/raw_to_elf.py application.bin /tmp/r1.elf --base 0x27000` |
| `ghidra/*.java` | Ghidra headless decompilation/R1 GoMore scripts | [ghidra/README.md](ghidra/README.md) |
| `adb_ble_bridge.py` | ADB BLE bridge host CLI for the example app | [adb-ble-bridge.md](../docs/protocols/adb-ble-bridge.md) |

Set `RESEARCH_DIR` to an external working directory before using the extraction examples. Create the output directories there. The files generated from external inputs must remain outside the repository. All Python tools use only the standard library. Commands assume execution from the repository root (`odd-realities/`).

## Schema extraction update

```bash
python3 knowledge/tools/analysis/parse_proto.py /path/to/blutter_out
python3 knowledge/tools/analysis/extract_enums.py /path/to/blutter_out/objs.txt /path/to/blutter_out/proto_enums.json
python3 knowledge/tools/analysis/extract_cloud_endpoints.py /path/to/blutter_out/pp.txt $RESEARCH_DIR/knowledge/specs/app/cloud-endpoints.json
python3 knowledge/tools/analysis/extract_cloud_methods.py /path/to/blutter_out/asm $RESEARCH_DIR/knowledge/specs/app/cloud-endpoints.json $RESEARCH_DIR/knowledge/specs/app/cloud-methods.json
python3 knowledge/tools/analysis/build_cloud_openapi.py $RESEARCH_DIR/knowledge/specs/app/cloud-endpoints.json $RESEARCH_DIR/knowledge/specs/app/cloud-methods.json $RESEARCH_DIR/knowledge/specs/app/cloud-api.openapi.json
```

## G2 Hey Even extraction update

```bash
python3 knowledge/tools/update/fetch_firmware.py ensure --device g2
python3 knowledge/tools/analysis/inspect_g2_hey_even.py \
  $HOME/.cache/odd-realities/firmware/g2/2.5.0.14/bundle.bin \
  $RESEARCH_DIR/knowledge/specs/firmware/g2-hey-even.json
```

For detailed procedures, see [proto-schema-extraction.md](../docs/analysis/proto-schema-extraction.md). For the full update sequence, see [next-version-playbook.md](../docs/operations/next-version-playbook.md).

## ADB BLE bridge

```bash
adb forward tcp:8765 tcp:8765
python3 knowledge/tools/adb_ble_bridge.py status
python3 knowledge/tools/adb_ble_bridge.py connections
python3 knowledge/tools/adb_ble_bridge.py monitor --role g2
python3 knowledge/tools/adb_ble_bridge.py logs --limit 50
python3 knowledge/tools/adb_ble_bridge.py send r1 <hex>
```
