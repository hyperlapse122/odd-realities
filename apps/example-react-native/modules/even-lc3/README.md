# even-lc3

Local Expo module for decoding the Even G2 microphone LC3 notification stream to 16-bit PCM. It wraps the same Apache-2.0 `google/liblc3` C implementation used by the legacy Android example app; no Even firmware is included or used.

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
node apps/example-react-native/modules/even-lc3/scripts/generate-fixture.mjs
node apps/example-react-native/modules/even-lc3/scripts/generate-fixture.mjs --check
```

Run native proof (host + booted iOS Simulator + booted Android emulator):

```sh
node apps/example-react-native/modules/even-lc3/scripts/verify-lc3.mjs all
```

The script checks the fixture encoder output, verifies module-selected hash/metrics on each platform, checks 204/205 lengths, PLC behavior, malformed inputs, handle limits, reset/close identity, concurrency, and CPU architecture compile coverage. iOS builds use the deployment target from the generated Expo Podfile (`ios.deploymentTarget` or its fallback) and compile arm64 simulator, x86_64 simulator, and arm64 device slices; the podspec does not hardcode deployment or architecture flags. Android builds the module test APK through the generated Expo Gradle project.

Planted-failure path:

```sh
PLANT_FAILURE=1 node apps/example-react-native/modules/even-lc3/scripts/verify-lc3.mjs all
```

This must exit nonzero with hash mismatches for host, iOS Simulator, and Android emulator. Evidence is written under `apps/example-react-native/artifacts/lc3/` or `artifacts/lc3-planted/`.

The module-selected Release app builds and UI evidence are checked by the app-level scripts:

```sh
pnpm --filter @odd-realities/example smoke:ios
pnpm --filter @odd-realities/example smoke:android
```

The legacy Android app uses CMake to build the same C sources with its own JNI wrapper.

## Evidence limits

LC3 is lossy. Fixtures pin deterministic decoder output for a synthetic PCM vector, not near-lossless audio or speech quality. Host, iOS Simulator, and Android emulator hashes match for the pinned packet. No physical G2 microphone stream, BLE radio, or real device audio capture was exercised; the G2 microphone framing remains an implementation basis until captured from hardware.
