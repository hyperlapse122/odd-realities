# Updating the compatibility baseline

The SDK, specification, official app, G2 firmware and R1 firmware have separate
versions. Existing records are historical observations and must not be replaced
by a claim that a newer version is compatible. The inventory is at
[`knowledge/compatibility.json`](../../compatibility.json).

## Prepare

1. Run `pnpm test` and `python3 scripts/compatibility.py` from the repository
   root. Record the commit, environment and results. Investigate failures before
   attributing changes to a new release.
2. Check the manufacturer's official release channels and the connected-device
   update flow for available app and firmware versions. Record the date, source,
   version and any rollout limitations. An archive does not prove that a release
   is the newest available for every device.
3. Obtain original artifacts lawfully from the user's device or an authorized
   source. Keep packages, firmware, extracted files and raw analysis output in a
   working directory outside the repository. Record source, date, version, size
   and SHA-256. Never commit or redistribute these inputs.

## Investigate

1. Compare release metadata with the previous baseline. Keep both versions and
   record changed sources and hashes in separate firmware metadata records.
2. Use the procedures in [methodology](../analysis/methodology.md) and
   [schema extraction](../analysis/proto-schema-extraction.md) only in the
   external working directory. For comparable local schema inputs, run
   `python3 knowledge/tools/update/schema_diff.py OLD_SCHEMA NEW_SCHEMA`.
   A matching extraction is not proof of matching runtime behavior.
3. Write independent, minimal protocol observations with version and provenance.
   Label each result as observation, inference, hypothesis, emulator result or
   physical-device result, and describe its limits. Record unresolved conflicts in
   [open questions](../reference/open-questions.md).
4. Do not add original packages, decompiled text, extracted resources or copied
   code to the repository. Keep schemas and catalogs outside the checkout. Their
   unresolved redistribution status is described in [provenance](../analysis/provenance.md).

## Implement and verify

1. Update the protocol implementation and native bindings where evidence supports
   a change. Add independently written or synthetic regression vectors. Update
   example and emulator behavior where applicable.
2. Run the protocol, example and emulator tests that exercise the changed behavior.
   Record exact commands, platform, firmware versions and results. Test physical
   hardware separately when available. Report untested combinations as such.
3. Add inventory entries for newly observed versions and update the evidence links.
   Run `python3 scripts/compatibility.py` and
   `python3 knowledge/tools/update/verify_assets.py` offline. Structural checks
   do not validate the truth of an evidence claim or grant redistribution rights.
4. Update the specification, compatibility notes and release notes without erasing
   older evidence. Inspect the package contents and working tree for external
   artifacts before committing. Publishing, pushing and licensing require the
   approvals specified by the project owner.
