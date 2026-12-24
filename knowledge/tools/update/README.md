# Update and verification tools

## `schema_diff.py`

Compare `proto_schema_raw.json` (required) and `proto_enums.json` (optional) at two points in time.

```bash
python3 knowledge/tools/update/schema_diff.py OLD_SCHEMA NEW_SCHEMA \
  [--old-enums OLD_ENUMS --new-enums NEW_ENUMS] \
  [--json] [--fail-on-diff]
```

Example output:

```
+ message NewMessage (4 fields, even_connect/g2/proto/generated/...)
  + ExistingMessage.newField tag=12 type=int repeated=False meth=a
  ~ ExistingMessage.tag=7 (name: 'old'->'new', type: 'int'->'string')
  - ExistingMessage.removedField tag=3 type=bool
+ enum NewEnum (3 values)
  + ExistingEnum.5 = NEW_VALUE
```

- Exit code: 0 by default, 1 when there are changes if `--fail-on-diff` is given.
- `--json` outputs `{messages:[...], enums:[...], changed:bool}`.
- Comparing a file with itself outputs `no schema/enum changes`.

## `fetch_firmware.py`

Download and verify the pinned G2/R1 firmware into the external cache.

```bash
python3 knowledge/tools/update/fetch_firmware.py ensure --device g2|r1|all [--offline] [--json]
python3 knowledge/tools/update/fetch_firmware.py check  --device g2|r1|all [--json]
python3 knowledge/tools/update/fetch_firmware.py ensure --device g2 --version 2.5.1.12 [--offline] [--json]
```

- `ensure` verifies cached binaries and downloads missing or invalid files from the pinned HTTPS URLs.
- `check` validates cached binaries without network access.
- Pinned URLs, sizes, and SHA-256 values come from `knowledge/specs/firmware/<device>-*.metadata.json`.
- Explicit versions can also be selected from `knowledge/specs/firmware/versions/`.
  The default remains the original pinned baseline. `--version` requires a single device.
- The default cache is `$HOME/.cache/odd-realities/firmware`; use `--cache-dir` or `EVEN_FIRMWARE_CACHE` to override it.
- Firmware binaries are not committed or redistributed in this repository.

## `verify_assets.py`

```bash
python3 knowledge/tools/update/verify_assets.py [--root PATH] [--research-dir EXTERNAL_PATH]
```

Verification:

- Required documentation/tool/example files exist
- With `--research-dir` only, verify the historical external snapshots, including schema counts, tags and SHA-256. The input directory must be outside the repository and contain the original `knowledge/specs/` layout. Without that flag, the snapshots are not checked.
- Pinned metadata provenance, source URLs, sizes, and SHA-256 values for `knowledge/specs/firmware/*.metadata.json` without requiring binary files or network access
- Whether all firmware/component hashes are recorded in `knowledge/specs/firmware/README.md`
- Whether forbidden firmware binaries or old example asset files are tracked in git
- All Markdown relative link targets exist

**In the next version**, if schema counts, hashes, or firmware hashes change, update the `EXPECTED_*` constants in this script to the new baseline as well. These are intentionally pinned baseline checks.
