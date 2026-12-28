# Third-party notices

- **liblc3** (Google, Apache License 2.0): LC3 decoder C sources in `packages/lc3/cpp/liblc3/`. License text: `packages/lc3/cpp/liblc3/LICENSE`. Source reference: https://github.com/google/liblc3 (commit `f9c127fd35975a0494b9e187589501ee984dc4b6` at analysis time).
- **Even Realities firmware**: G2 2.5.0.14 and R1 2.5.0.0005 metadata, provenance, and SHA-256 hashes are in `../../knowledge/specs/firmware/README.md`. Firmware binaries remain the property of Even Realities and are not committed or redistributed in this repository. Download them on demand from pinned official URLs after hash verification with `python3 knowledge/tools/update/fetch_firmware.py ensure --device all`. They are used only for interoperability research and verification, with no license granted.
- **AndroidX / Kotlin / Jetpack Compose / Material3**: Apache-2.0 / respective open-source licenses, resolved from Gradle dependencies and not vendored in this repository.
