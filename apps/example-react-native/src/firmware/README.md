# Firmware cache

Official Even G2 and R1 firmware stays out of Git and out of the app bundle. The app downloads it on demand from the pinned official HTTPS URLs in [`specs.ts`](./specs.ts), verifies the pinned byte length and SHA-256 hash, and keeps the result in the device cache. Source metadata holds only URLs, versions, sizes, hashes, and artifact names; no binary or base64 firmware is stored in the repository or app.

## Device cache layout

The React Native adapter uses Expo SDK 58 `expo-file-system` APIs under the app cache directory:

```
<Paths.cache>/odd-realities/firmware/
  g2/2.5.1.12/bundle.bin
  r1/2.5.1.0007/application.bin
  r1/2.5.1.0007/application.dat
```

The default R1 spec is 2.5.1.0007. `FIRMWARE_R1_PREVIOUS_SPEC` supports an explicitly configured 2.5.0.0005 cache. The OS may clear the cache directory. `ensure` validates the cached files against the expected lengths and SHA-256 hashes on every call and downloads again when a file is missing, short, oversized, or corrupt. `check` never opens the network. `ensure(device, { offline: true })` only validates the cache and returns an explicit `offline_miss` or `offline_invalid` failure instead of substituting another version or artifact.

`ensure` returns `{ ok: true, value }` with `device`, `version`, `status` (`cached` or `downloaded`), `directoryUri` (with the directory-form trailing slash required on iOS), and `files`. Each file exposes its name, size, pinned SHA-256, and explicit `file://` device `uri` so the future G2 OTA and R1 DFU flows can read or stream the verified bytes. The service also supports an `AbortSignal` and a 30-second operation timeout. It does not retry automatically; callers may call `ensure` again after a failure or abort.

## Implementation

- `createFirmwareCacheService` is an injectable service over a small `FirmwareCacheStorage` interface (`entry`, `makeDirectory`, `remove`, `move`, `readFile`, `writeFile`, `download`, `uri`). Duplicate in-process `ensure` calls share one operation. Aborting the last waiter aborts the operation and waits for staging cleanup.
- `createExpoFirmwareStorage` is the React Native adapter. It uses `expo/fetch` streaming into an `expo-file-system` `File` handle, checks HTTP statuses, follows only HTTPS redirects manually (up to five), and rejects non-HTTPS URLs before any network call. Downloads are capped by `Content-Length` and by counting streamed chunks before writing a chunk that would exceed `maxBytes`. No plaintext token or URL query/credential is logged; error text is redacted.
- Downloads and extracted members are staged as hidden `.part` files inside a hidden staging directory on the same device parent. After exact validation they are moved to their final names and the staging directory is published with same-parent directory moves: the previous target is moved to a hidden backup, staging is moved to the target, the backup is removed on success, and the backup is restored if the publish move fails. Network, HTTP, size, hash, ZIP, extraction, timeout, and abort failures before the commit point clean the staging directory and leave any existing target files untouched. The commit point is after all staging has validated and immediately before the existing-target inspection. Once publication starts, filesystem moves finish as one atomic commit and callers receive the completed success result rather than a false abort or timeout after replacement.
- G2 downloads the single pinned bundle directly. R1 downloads the pinned ZIP and uses the pure-JS safe ZIP reader in [`zip.ts`](./zip.ts). It validates every central-directory member name, including records beyond a forged EOCD entry count and requiring the actual count to match EOCD, (rejects traversal, absolute paths, backslashes, empty/`.`/`..` segments), symlinks/special modes, encryption flags, duplicate required members, missing members, and unsupported compression. Only the exact required members are inflated (raw DEFLATE via `fflate`, output capped at the pinned artifact size) into memory, then checked for exact length, ZIP CRC-32, and SHA-256 before any file is written. There is no zip-slip path because archive names are never joined to output paths; output names come from the pinned metadata.
- Verification reuses `@hyperlapse122/odd-realities-protocol` portable `sha256Hex`, `computeCrc32`, `readU16Le`, `readU32Le`, and `decodeUtf8`; it does not duplicate hash/CRC logic and does not add a native digest dependency. The pinned files are small enough (largest 4.59 MB) to verify in JS memory. The same staging moves rely on `expo-file-system` moving a directory to a sibling path on the same app cache filesystem.

## Tests

Host tests live in `apps/example-react-native/tests/firmware/` and import only the pure service, specs, errors, ZIP reader, and a host fake storage over a temporary directory. They use tiny fabricated bytes and fabricated ZIP archives built in memory, with no real firmware, no real network, and no React Native imports:

```sh
pnpm --filter @odd-realities/example test -- tests/firmware
pnpm --filter @odd-realities/example typecheck
```

Coverage includes official metadata parity with `knowledge/specs/firmware/*.metadata.json` without binaries, G2 and R1 ensure/check/cache hits, explicit offline misses and corrupt cache repair, source hash/size mismatches, R1 member hash/size/missing/unsafe/duplicate/symlink/encryption/CRC/corrupt-DEFLATE rejection, old cache preservation on failure and publish rollback, in-process writer deduplication, partial `.part` cleanup on abort/network/HTTP errors, timeout retry, token/URL redaction, download size caps, and zip-slip absence.

## Deferred verification boundary

These tests exercise the service against a host fake storage adapter. The Expo adapter is typechecked against SDK 58 APIs but was not run on a physical device or simulator in this slice. Official live CDN network execution, iOS/Android streaming file writes, cross-process restart cleanup, and actual G2 OTA / R1 DFU consumption of the cached artifacts are deliberately deferred to the OTA/DFU feature verification and are not claimed here. The health feature's G2 OTA and R1 DFU read these artifacts through `createVerifiedFirmwareCache(firmwareCache, readFirmwareFile)` in `src/features/health/firmware/cache.ts`. Verifying the real adapter on both platforms with the official pinned URLs remains open.
