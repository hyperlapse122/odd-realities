# External reference repositories and licenses

This repository does **not vendor the public repositories below wholesale.** It records only the URL, commit at analysis time, license, and the parts used. If you need the original text, check out the commit from each URL. The `liblc3` source included in the example app is an exception and includes the license file.

| Repository | URL | Commit at analysis time | License | Knowledge/parts used | Notes |
|---|---|---|---|---|---|
| `g2-kit-unofficial` | https://github.com/Commute773/g2-kit-unofficial | `33da3a7ec2b905ca7148acad69f105a0986b3fb7` | MIT | G2/R1 capture verification: `ble/ring.ts`, `ble/ring.test.ts`, `ble/audio.ts`, `ble/docs/*` (especially `gotchas.md`), G2 EvenHub/settings/session observations | External hardware observations; differences from the repository's 2.5.0 asm are recorded in [open-questions.md](open-questions.md) |
| `G2CC` | https://github.com/expectbugs/G2CC | `a401fc38e57dd963bab313a4dd878d88f38b8026` | AGPL-3.0 | G2 AA/EvenHub/service captures, `docs/PROTOCOL_NOTES.md`, `G2_BLE_PROTOCOL.md`, `EVENHUB_FINDING.md`, `VERIFIED_ENVIRONMENT.md` | Do not copy code (AGPL). Reference only observed facts and documentation |
| `evenRealities-webflasher` | https://github.com/AM-Guru/evenRealities-webflasher | `946d619ddd25633956f41ffcfd81289a6746a8e8` | MIT | G2/R1 firmware archive, metadata, EVENOTA/G2 OTA/R1 DFU procedures, firmware extraction/verification workflow | Firmware URLs/hashes are recorded in `knowledge/specs/firmware/`; firmware binaries are not stored in this repository |
| `G1_Extended` | https://github.com/LabbeSimon/G1_Extended | `602d7c9854e8b374e26af61ad3569110f471fc94` | EUPL-1.2 | G1 Nordic UART protocol/notification/allowlist documentation | G1 is out of support. Knowledge is preserved only in [legacy-g1.md](../history/legacy-g1.md) |
| `even_glasses` | https://github.com/emingenc/even_glasses | `b3fac76fd9b81635cb5f5246fa6ee80538221fb5` | GPL-3.0 | Early G2 text/image/display reference | Code not copied |
| `even-realities-dev-studio` | https://github.com/chuzrodriguez-coder/even-realities-dev-studio | `96ac1aab0434b3a5a4928a7393516fb7d9b1ca68` | No license file | Early reference clone; no code or documentation directly adopted | License unknown; do not reuse code |
| `liblc3` | https://github.com/google/liblc3 | `f9c127fd35975a0494b9e187589501ee984dc4b6` | Apache-2.0 | LC3 decoder C source. Used in Expo module `apps/example-react-native/modules/even-lc3/cpp/liblc3/` and legacy Android JNI build | Module includes a license copy (`apps/example-react-native/modules/even-lc3/cpp/liblc3/LICENSE`) |
| `men-g2-ble-gateway` | https://github.com/gpsnmeajp/men-g2-ble-gateway | `ea00f2b56754368946d7cb53ff4f8c43b17745c8` | MIT (repository), internal `liblc3` is separate | Early G2 gateway/microphone reference | Code not copied |

## Analysis tool sources

| Tool | Source | What is stored in the repository |
|---|---|---|
| jadx 1.5.2 | https://github.com/skylot/jadx/releases/tag/v1.5.2 | Version/usage, binary not included |
| blutter 3.11.5 | https://github.com/worawit/blutter (commit `4a60ac648bf448c5a7596437243bcd0b9376fdf0`) | Version/usage/pitfalls. Prebuilt `blutter_dartvm3.11.5_android_arm64` and Dart SDK are not included in the repository |
| Ghidra 12.2 | https://github.com/NationalSecurityAgency/ghidra | Scripts/decompiled text. Ghidra installation is in the user environment |
| llvm-objdump 21.1.8 | https://github.com/llvm/llvm-project/releases | Only ELF wrapper scripts/commands recorded |
| Android SDK/NDK 28.2.13676358 | https://developer.android.com/studio | Example app Gradle settings and JNI build commands |
| Python 3.14 | https://www.python.org/ | Scripts using only the standard library |

## Public documents/captures referenced

- `g2-kit-unofficial/ble/docs/gotchas.md`: hardware pitfalls such as EvenHub/image/heartbeat/left-arm silence. Summary in [field-notes.md](field-notes.md).
- `G2CC/docs/G2_BLE_PROTOCOL.md`: full HCI/L2CAP/ATT captures and AA envelope/timing.
- `G2CC/docs/EVENHUB_FINDING.md`: observation of the direct BLE path by which EvenHub works on 2.2.2 firmware.
- `evenRealities-webflasher/README.md`, `scripts/build-firmware-archive.mjs`: latest G2/R1 firmware archive structure and verification flags.
- Official Even Realities SDK/protocol documentation (public scope): EvenHub 27 fields/success codes, etc.

## Notes for reproduction

- Even if commits in external repositories change, this repository's documentation is based on the commit at analysis time. When referencing a new version, record the new commit and check the differences.
- Do not copy code from repositories licensed AGPL/GPL/EUPL into the example app. Cite ideas/observed facts and write implementations independently.
- External observations may conflict with the official app 2.5.0 asm/schema. When they conflict, prefer official app evidence, but do not discard external observations; leave differences in [field-notes.md](field-notes.md) and [open-questions.md](open-questions.md).
