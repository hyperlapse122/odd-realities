# @hyperlapse122/odd-realities-react-native

## 0.1.0-next.1

### Patch Changes

- d039f1a: Prevent overlapping scans from replacing the active BLE listener. Restarting after cancellation waits for cleanup, and disposal stops the scan once.
- 84dd1ed: Add a Lynx adapter and expose the shared emulator transport from both SDKs.

  Bound 64-bit varint encoding to ten bytes for signed notification checksums.
- d039f1a: Close the GATT link and clear its generation when a transport throws during session setup.
- Updated dependencies [84dd1ed]
  - @hyperlapse122/odd-realities-protocol@0.1.0-next.1

## 0.1.0-next.0

### Minor Changes

- c9eee23: Read `sessionDiagnostics` to inspect passive link, MTU, and GATT observations. Failed setup clears stale observations. Upgrade to Expo `^59.0.7`, React Native `0.89.x` and `expo-modules-core` `~59.0.5` together for this preview.

### Patch Changes

- c9eee23: Respect small G2 ATT write limits and reject fragment overflow and single-frame truncation. Protocol CRC16 uses a lookup table, and trailing padding and punctuation are processed in a single pass. The mock discovery backend rejects invalid hosts.
- Updated dependencies [c9eee23]
  - @hyperlapse122/odd-realities-protocol@0.1.0-next.0

## 0.0.1 (2026-12-24)

- Expose GATT links, Android bond control, and cross-platform DNS-SD.
- Verify isolated Android and iOS consumer builds.
- Publish a preview to GitHub Packages under `@hyperlapse122` with the `next` tag.
