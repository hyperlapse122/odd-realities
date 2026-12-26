# Third-party material and licensing status

The SDK uses Expo, React Native, React and react-native-ble-plx as host
dependencies. No native third-party library is copied into the SDK archives.
Review the installed dependency metadata with `pnpm -r licenses list`.
Preserve applicable copyright, license and attribution notices in redistributions.

- [Example audio codec](apps/example-react-native/THIRD_PARTY_NOTICES.md) contains Google liblc3
  sources under Apache-2.0. The [legacy Android build](examples/android/THIRD_PARTY_NOTICES.md)
  uses the same sources. The 31 vendored source files match the revision identified in the example notices.
- [Emulator notices](apps/emulator/NOTICE.md) cover Renode, g2emu and Rust components.
  Review font conversion and the OFL files in the
  [font directory](apps/emulator/rust/crates/even-emulator-core/fonts) before distribution.
- [Research provenance](knowledge/docs/analysis/provenance.md) describes external inputs.
  Manufacturer names and marks belong to their respective owners.
  No rights to firmware, app packages, extracts or trademarks are granted.

Third-party terms and any prior grants remain in effect. See [NOTICE](NOTICE).

## Build tools and test inputs

- Gradle 8.13 wrapper, Gradle Inc., Apache-2.0. The wrapper JAR matches
  [the upstream checksum](https://services.gradle.org/distributions/gradle-8.13-wrapper.jar.sha256).
  The distribution checksum is pinned in gradle-wrapper.properties.
- The emulator's lens font is a bitmap conversion of Fusion Pixel 2026.11.10.
  Retain all component copyright and OFL files with the font. The conversion
  reproduces the digest recorded in scripts/binary-inventory.json.
- The example gallery input is a synthetic test pattern. The Kotlin vectors
  record the project's own encoder outputs. Neither input is a device capture.
- The full app-derived wire catalog is an optional local research input.
  Do not include it in source distributions or package archives.

## OTA and protocol references

The Kotlin firmware transfer helpers and corresponding protocol ports draw on
[evenRealities-webflasher](https://github.com/AM-Guru/evenRealities-webflasher/tree/946d619ddd25633956f41ffcfd81289a6746a8e8).
The protocol catalog also uses [g2-kit-unofficial](https://github.com/Commute773/g2-kit-unofficial/tree/33da3a7ec2b905ca7148acad69f105a0986b3fb7).
Their original terms follow.

# MIT License

Copyright (c) 2026 evenRealities-webflasher contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

MIT License

Copyright (c) 2026 Shahara

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
