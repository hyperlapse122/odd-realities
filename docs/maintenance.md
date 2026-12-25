# Compatibility maintenance

Use the [version update playbook](../knowledge/docs/operations/next-version-playbook.md)
for new official app and G2/R1 firmware releases. The machine-readable
[compatibility inventory](../knowledge/compatibility.json) separates official app,
device firmware, specification and SDK versions. It is an evidence index, not a
promise that every combination works.

Run `python3 scripts/compatibility.py` to validate the inventory offline. The
checker validates structure and local evidence paths. A passing check cannot
verify the evidence or infer hardware compatibility. Use `analysis` for examination
without runtime verification, `emulator-partial` for limited emulator observations,
`hardware-partial` for limited device observations, `hardware-verified` only when
the evidence identifies coverage and version, and `unverified` when no validation
has been established. Keep the scope in `notes` and the supporting file in
`evidence`. Preserve prior records.

The [provenance inventory](../knowledge/docs/analysis/provenance.md) identifies
research material with unresolved redistribution status. Keep external inputs and
analysis output outside the repository, including during CI and release preparation.

## Wire schema

The bundled schema is a small independently documented subset based on SDK
code and synthetic regression vectors. It does not include a full extracted
catalog. Some semantic helpers rely on definitions beyond the subset. Fallible session
operations report unavailable definitions. Legacy Rust `g2::services` builders
may return empty payloads when definitions are missing. Use the fallible session
or codec APIs and verify payloads before sending.

For an authorized external research schema, keep the input and generated table
outside the repository and opt in before starting the emulator or test process.

```sh
python3 scripts/wire-table.py "$RESEARCH_DIR/knowledge/specs/proto" > "$RESEARCH_DIR/wire.json"
ODD_EMULATOR_WIRE_SCHEMA="$RESEARCH_DIR/wire.json" cargo test --locked -p even-emulator-core --features full-schema-tests
ODD_EMULATOR_WIRE_SCHEMA="$RESEARCH_DIR/wire.json" cargo test --locked -p even-emulator-cli --features full-schema-tests
ODD_EMULATOR_WIRE_SCHEMA="$RESEARCH_DIR/wire.json" cargo test --locked -p even-emulator-gpui --features full-schema-tests --lib
ODD_EMULATOR_WIRE_SCHEMA="$RESEARCH_DIR/wire.json" pnpm --filter @odd-realities/emulator test
ODD_EMULATOR_WIRE_SCHEMA="$RESEARCH_DIR/wire.json" pnpm --filter @odd-realities/emulator test:bun
```

The full regression assertions require that external schema. Firmware-backed tests
also require the relevant external images and Renode. Tests marked as requiring the
full schema are skipped unless requested. Rust tests need the `full-schema-tests`
feature, and Vitest and Bun tests need the environment variable.
`apps/emulator/scripts/verify.sh` turns both on when `ODD_EMULATOR_WIRE_SCHEMA` is set.
Run the independent subset checks without the external schema using
`cargo test --locked -p even-emulator-core --test independent_schema`. Schema
loading happens once per process. Never commit or redistribute externally derived
data without resolving its rights.

## Release checklist

Follow the [SDK release procedure](../CONTRIBUTING.md#prepare-and-publish-an-sdk-release).
The compatibility inventory tracks the SDK packages independently under
`sdk-protocol` and `sdk-react-native`. Add records for the versions in each
batch and preserve the prior records.

Run every [development check](../CONTRIBUTING.md) on a clean checkout.
Inspect both archives and their notices. Record checksums, native builds,
device models, firmware versions and limitations. Confirm package scope ownership,
reporting channel, third-party terms and the approved license. Keep publishing
disabled until explicit authorization.

## SDK migration history

The [0.0.1 release](https://github.com/hyperlapse122/odd-realities/releases/tag/v0.0.1)
built the legacy Android codec from source and separated external research
inputs from normal builds. It introduced the compatibility inventory and
publication checks, a built-in emulator schema and an optional local schema.

Since 0.0.1, the embedded schema has gained role selection, clock sync and
EvenHub startup text. The Example separates hardware and Renode health history,
leaves unclassified legacy files untouched and excludes daily headers from
point data. See the [health migration guide](../knowledge/docs/analysis/release-251.md#health-migration-and-schema-coverage).
Example R1 DFU remains limited to Renode pending signer and hardware verification.
The test harness now checks local driver responses and isolates the package
store for registry installs.
