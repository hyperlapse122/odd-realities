# Specs

Firmware metadata remains in this directory. Extracted app and firmware research snapshots were removed from the tracked tree and require external inputs to reproduce.

| Path | Contents | Baseline |
|---|---|---|
| [proto/README.md](proto/README.md) | Official app 2.5.1 protobuf schema/enum extracts | 362 messages, 1,320 fields, 135 enums / 891 values |
| [app/README.md](app/README.md) | Official app 2.5.0 cloud API path catalog + OpenAPI 3.1 | 229 paths / 9 categories, 199 paths with 200 operations (30 unknown), SHA-256 pin |
| [firmware/README.md](firmware/README.md) | G2 2.5.0.14 and 2.5.1.12 / R1 2.5.0.0005 and 2.5.1.0007 firmware manifests and external G2 Hey Even extract description | SHA-256/URL/components, `g2-hey-even.json` keyword/hash pin |

For schema regeneration and comparison, use `knowledge/tools/analysis/` and `knowledge/tools/update/`. For integrity verification, use `python3 knowledge/tools/update/verify_assets.py`.
