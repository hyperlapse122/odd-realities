# @hyperlapse122/odd-realities-lc3

Expo module for decoding the Even G2 microphone LC3 notification stream to 16 kHz mono signed 16-bit little-endian PCM. It wraps Google's Apache-2.0 liblc3 C implementation.

## Usage

Configure [GitHub Packages](https://github.com/hyperlapse122/odd-realities#quick-start) for the @hyperlapse122 scope, then install the decoder.

```sh
pnpm add @hyperlapse122/odd-realities-lc3@0.1.0-next.0
```

Rebuild your Expo app to autolink the native module. Expo Go does not include it.

```ts
import { evenLc3, G2MicStreamDecoder } from '@hyperlapse122/odd-realities-lc3';

const stream = new G2MicStreamDecoder(evenLc3);

// Pass each Uint8Array from the G2 microphone notification stream.
async function decodeNotification(packet: Uint8Array) {
  const result = await stream.processPacket(packet);
  if (result?.decoded.ok) return result.decoded.pcm;
  if (result) console.warn(result.decoded.code, result.decoded.message);
  return null;
}

// When recording stops, release the handle and restart sequence tracking.
await stream.endSession();
// When disposing the consumer, permanently close the stream.
await stream.close();
```

The stream reports sequence gaps, resync markers, metadata and typed decode results. Submit packets in notification order. Applications manage their own PCM retention. Consumers supplying their own native bridge can import `createEvenLc3` and `G2MicStreamDecoder` from `@hyperlapse122/odd-realities-lc3/pure`, which has no Expo or React Native runtime imports.

## Native API

The shared C API lives in `cpp/even_lc3.h` and `cpp/even_lc3.c`, compiled once into the iOS pod and Android JNI library:

- `open(config)` creates a decoder handle for fixed 10 ms, 16 kHz, mono, 40-byte-frame LC3. Invalid duration, sample rate, channel count, or frame size return `invalid_config`.
- `reset(handle)` clears the decoder state while preserving the handle identity.
- `decodePacket(handle, packet)` accepts 200-byte stream-only input or 204/205-byte packets: first 200 bytes are five 40-byte LC3 frames and the trailing 4/5 bytes are metadata. It returns the S16LE PCM, raw/stream/metadata bytes and base64, and per-frame `ok`/`plc` statuses and counts. A frame that liblc3 decodes with concealment is counted as `plc` and keeps its concealed PCM; it does not fail the packet. A frame liblc3 cannot decode fails the whole packet with `decode_failed`, so a success result never carries error frames.
- `close(handle)` releases the decoder. Closed, stale, and malformed handles are rejected with typed `closed_handle` or `invalid_handle` errors.

Handles are bounded to 16 per process, input to 205 bytes, and PCM to 1600 bytes. Each handle has its own mutex and lifecycle generation; concurrent operations serialize per handle and close waits for active operations before freeing. Failures never return sentinel PCM.

The TypeScript wrapper in `src/even-lc3.ts` takes and returns `Uint8Array` and base64 without Node `Buffer`. Native bridge calls use base64 strings; the wrapper validates native responses and reports typed failures.

## Layout

- `cpp/liblc3/`: preserved liblc3 sources and `LICENSE`.
- `cpp/even_lc3.{h,c}`: platform-independent handle/locking/decode core.
- `android/src/main/cpp/`: CMake build file and JNI wrapper.
- `ios/EvenLc3Core.swift`, `ios/EvenLc3Module.swift`: Swift core and Expo module bridge.
- `fixtures/`: pinned packet and expected decoded PCM metadata/hash generated on host by `scripts/generate-fixture.mjs` from the same C encoder.
- `probes/`: host and iOS simulator probes; Android instrumentation probe lives in `android/src/androidTest/`.
- `scripts/verify-lc3.mjs`: host, iOS Simulator, Android emulator hash/metrics gate with a planted-failure control.

## Verification

Required host tools: Node, pnpm, Xcode + booted iOS Simulator, `xcodegen` only for the existing app UI evidence script, Android SDK with NDK + CMake + platform-tools `adb` + booted emulator, and Python 3 only for the existing app smoke driver. `verify-lc3.mjs` uses only Node, `clang`/Xcode command line tools, Gradle through the generated Expo Android project, and `adb`.

Generate/check fixtures:

```sh
node packages/lc3/scripts/generate-fixture.mjs
node packages/lc3/scripts/generate-fixture.mjs --check
```

Run native proof (host + booted iOS Simulator + booted Android emulator):

```sh
node packages/lc3/scripts/verify-lc3.mjs all
```

The script checks the fixture encoder output, verifies module-selected hash/metrics on each platform, checks 204/205 lengths, PLC behavior, malformed inputs, handle limits, reset/close identity, concurrency, and CPU architecture compile coverage. iOS builds use the deployment target from the generated Expo Podfile (`ios.deploymentTarget` or its fallback) and compile arm64 simulator, x86_64 simulator, and arm64 device slices; the podspec does not hardcode deployment or architecture flags. Android builds the module test APK through the generated Expo Gradle project.

Planted-failure path:

```sh
PLANT_FAILURE=1 node packages/lc3/scripts/verify-lc3.mjs all
```

This must exit nonzero with hash mismatches for host, iOS Simulator, and Android emulator. Evidence is written under `apps/example-react-native/artifacts/lc3/` or `artifacts/lc3-planted/`.

The module-selected Release app builds and UI evidence are checked by the app-level scripts:

```sh
pnpm --filter @odd-realities/example smoke:ios
pnpm --filter @odd-realities/example smoke:android
```

The legacy Android app uses CMake to build the same C sources with its own JNI wrapper.

## Replay dual-firmware speech

Follow the [synthetic speech capture procedure](https://github.com/hyperlapse122/odd-realities/blob/main/apps/emulator/docs/renode-g2.md#synthetic-speech-capture). Set `host_hash` to the decoded PCM SHA-256 printed by the speech checker. With a booted emulator, run the command below from the repository root. Use `ios` for a booted iPhone simulator.

```sh
EVEN_G2_SPEECH_PACKETS="$work/wire-packets.bin" EVEN_G2_DECODED_SHA256="$host_hash" node packages/lc3/scripts/verify-lc3.mjs android
```

## Reproducible PCM

The native builds and probes use `-ffp-contract=off -U__ARM_NEON`. This selects the portable liblc3 transform and prevents fused multiply-add rounding from changing individual PCM samples across architectures.

## Evidence limits

The fixtures pin the decoder output for a synthetic input. They cannot establish speech quality. The host, Android emulator and iOS simulator produced identical PCM for a nine-word synthetic phrase sent through the dual G2 firmware. For 205-byte notifications from that firmware, the sequence counter is the final byte. See [iOS verification results](https://github.com/hyperlapse122/odd-realities/issues/38). No physical G2 microphone stream has been tested. [Hardware validation](https://github.com/hyperlapse122/intelligence/issues/227) tracks that work.
