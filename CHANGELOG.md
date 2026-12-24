# Changes

## Unreleased
- Use GoMoreLocal.buildObservedHealth for received data. The Example isolates hardware and Renode history and leaves unclassified legacy files untouched. See [migration details](knowledge/docs/analysis/release-251.md#health-migration-and-schema-coverage).
- Support role selection, clock sync and EvenHub startup text in the embedded emulator schema.

- Expose R1 init packet checks in the protocol package. Correct the signature algorithm field and validate the application digest.
- Add sessionDiagnostics for passive link, MTU and GATT inspection. Clear stale observations after failed setup.
- Use a CRC16 lookup table and check dual-lens OTA captures against either pinned G2 release.
- Add an opt-in R1 health decoder mode without heuristic readings. The Example now keeps daily headers out of point data.

- Pin G2 2.5.1.12 for OTA validation. Use `EvenOta.assertPinned(bundle, '2.5.0.14')` for archived captures.
- Respect small G2 ATT write limits. Reject fragment overflow and single-frame truncation.
- Pin R1 2.5.1.0007 and retain R1DfuProto.PREVIOUS for 2.5.0.0005. Report device and package versions separately. Example R1 DFU remains limited to Renode until signer authenticity and hardware transfer are verified.
- Include the sleep onset offset in demo data. See the [release review](knowledge/docs/analysis/release-251.md).

- Bound trailing padding and punctuation processing to a single pass.
- Check discovery hosts and local test driver responses.
- Isolate the consumer package store when testing registry installs.

## 0.0.1 (2026-12-24)

- Package the TypeScript protocol and emulator transport contracts with declarations.
- Expose GATT links, Android bond control and cross-platform DNS-SD through the React Native SDK.
- Build the legacy Android codec from source and separate external research inputs from normal builds.
- Add isolated consumer builds, a compatibility inventory and publication checks.
- Distribute the SDK under the hyperlapse122 GitHub Packages scope with the next tag.
- Provide a small built-in emulator schema and an optional local schema for extended testing.
