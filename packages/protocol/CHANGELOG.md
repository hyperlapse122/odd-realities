# @hyperlapse122/odd-realities-protocol

## 0.1.0-next.1

### Patch Changes

- 84dd1ed: Add a Lynx adapter and expose the shared emulator transport from both SDKs.

  Bound 64-bit varint encoding to ten bytes for signed notification checksums.

## 0.1.0-next.0

### Minor Changes

- c9eee23: Pin G2 OTA validation to 2.5.1.12 and R1 DFU to 2.5.1.0007. Pass `'2.5.0.14'` to `EvenOta.assertPinned` for archived G2 captures and use `R1DfuProto.PREVIOUS` for R1 2.5.0.0005. Dual-lens OTA capture validation accepts either pinned G2 release.

  Expose R1 init packet validation. Read the signature algorithm separately from boot validation and check the application digest.
- c9eee23: Use `GoMoreLocal.buildObservedHealth` to build timelines from received data. Enable the opt-in R1 health decoder mode to omit heuristic readings. Demo data now includes the sleep onset offset.

### Patch Changes

- c9eee23: Respect small G2 ATT write limits and reject fragment overflow and single-frame truncation. Protocol CRC16 uses a lookup table, and trailing padding and punctuation are processed in a single pass. The mock discovery backend rejects invalid hosts.

## 0.0.1 (2026-12-24)

- Package the TypeScript codecs and emulator transport contracts with declarations.
- Publish a preview to GitHub Packages under `@hyperlapse122` with the `next` tag.
