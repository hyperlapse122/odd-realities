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
full schema remain ignored unless the Rust feature or environment variable is set.
Run the independent subset checks without the external schema using
`cargo test --locked -p even-emulator-core --test independent_schema`. Schema
loading happens once per process. Never commit or redistribute externally derived
data without resolving its rights.

## Release checklist

Use SemVer. Before 1.0, increment the minor version for breaking changes and
the patch version for compatible fixes. Keep both package versions and the
protocol peer pin aligned. Update the archive names in the consumer test,
matrix, root installation example and changelog together. Use pnpm pack
to resolve workspace and catalog versions in the package manifests.

Run every [development check](../CONTRIBUTING.md) on a clean checkout.
Inspect both archives and their notices. Record checksums, native builds,
device models, firmware versions and limitations. Confirm package scope ownership,
reporting channel, third-party terms and the approved license. Keep publishing
disabled until explicit authorization. Release the protocol before the native SDK.
