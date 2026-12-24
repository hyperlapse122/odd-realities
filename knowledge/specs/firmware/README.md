# Firmware manifests (baseline: G2 2.5.0.14 / R1 2.5.0.0005)

This pins release metadata from the public firmware archive (`AM-Guru/evenRealities-webflasher`, commit `946d619ddd25633956f41ffcfd81289a6746a8e8`) as the analysis baseline. Firmware binaries remain the property of Even Realities. They are not committed or redistributed in this repository. Download them on demand from the pinned official URLs after hash verification:

```bash
python3 knowledge/tools/update/fetch_firmware.py ensure --device all
```

The default cache is `$HOME/.cache/odd-realities/firmware`; set `EVEN_FIRMWARE_CACHE` to use another directory. This directory holds only metadata and hashes.

## G2 2.5.1.12

The 2.5.1.12 bundle is available from the official CDN. Its version was attributed to an authenticated update API response by [independent research](https://github.com/rayriffy/even-g2-thai/blob/2d1276ea355e1b92eef5577943e82f2de80ea34d/docs/rebases/2.5.1.12.json). We downloaded and inspected the bundle, but did not independently query that API or test the firmware on hardware.

- Official URL: https://cdn.evenreal.co/firmware/c92706d7d1031818933b65b56f67637c.bin
- Size: 4,627,169 bytes
- SHA-256: `1d839251ef2e765e5a67c6316e7154860a2c60978ef3fa3710488d1a2c5ba5ce`
- Metadata and component hashes: [g2-2.5.1.12.metadata.json](versions/g2-2.5.1.12.metadata.json)
- Local inspection: the bootloader and main OTA components differ from 2.5.0.14. The codec, BLE, touch and case components have identical SHA-256 digests across the two bundles. This does not establish behavior or compatibility on hardware.

```bash
python3 knowledge/tools/update/fetch_firmware.py ensure --device g2 --version 2.5.1.12
python3 knowledge/tools/update/fetch_firmware.py check --device g2 --version 2.5.1.12
```

Provenance note: Firmware binaries remain the property of Even Realities and are used only for interoperability research and verification. No license is granted, and do not redistribute them separately.

## G2 2.5.0.14

- Original URL: https://cdn.evenreal.co/firmware/c012331bc3a6f6842c0a999cf7df27c5.bin
- Original file: `c012331bc3a6f6842c0a999cf7df27c5.bin` (MD5 `c012331bc3a6f6842c0a999cf7df27c5`)
- Cache file: `<cache>/g2/2.5.0.14/bundle.bin` (`bundle.bin`), 4,591,169 B
- SHA-256: `f6a55cd1826634830cf054897c9e8dbfa56705054db7e71bafaef1af608b652e`
- `channel: official`, `trust: official-pinned`, `hardwareValidated: false`, `caseVersion: 1.2.57`
- Metadata: `g2-2.5.0.14.metadata.json`
- Change summary (metadata notes): Muse/Grok Bot/Hark Pro/custom agent support in Even AI, sleep details in the Dashboard Health widget, Even Hub plugin Dashboard widget support.
- main firmware: `runBase 0x00438000`, `installedImageSize 3,808,084`, `crc32 0x931f99b6`.

Components:

| index | typeId | Path | Payload size | CRC32C | SHA-256 |
|---|---|---|---|---|---|
| 0 | 4 | `firmware/codec.bin` | 329,884 | `0x92771122` | `e5991247f9119b3f18d79af71f38c7ec744b323adea8ae01853fe3debaa0d4eb` |
| 1 | 5 | `firmware/ble_em9305.bin` | 211,948 | `0xc074baf7` | `91a38f7fc05555f86181ecb22b363e3239bfcaaa2ff6171e98524ae64821eca9` |
| 2 | 3 | `firmware/touch.bin` | 34,720 | `0x903ca49a` | `c14456cd4d432815d79700b251c9a575f75c76a3710f4148c0df6ddba4cb7ba2` |
| 3 | 6 | `firmware/box.bin` | 55,784 | `0x7d443be0` | `36ca0c13558f252af286ae2b36b5e576d087d21d37b15d778e7da9f502a70374` |
| 4 | 1 | `ota/s200_bootloader.bin` | 149,773 | `0x516caf63` | `ecb91896234392e2b98ec80b1ac3ebf4aa27726d3cbed10927edf0b44d83d665` |
| 5 | 0 | `ota/s200_firmware_ota.bin` | 3,808,116 | `0xcd6b4d2f` | `9cdff7b287143c97ab47defa8f39a13b9aa5899c0b2847420770861d28ebffd9` |

Additional files:

| File | Size | SHA-256 |
|---|---|---|
| `firmware_box.raw.bin` (box raw image) | 55,752 | `773b6d4cfdaf0a5a74a557e3babe8222a0ae813436b76a7437c1096d2c60d677` |

### G2 `Hey Even` extract

- File: `g2-hey-even.json` (external research input), 3,884 B, SHA-256 `28e06be628af8f72ed1011e4dde280544a4a76ad4ddd169f937a0a65c2c4fa32`
- Regeneration: `python3 knowledge/tools/analysis/inspect_g2_hey_even.py $HOME/.cache/odd-realities/firmware/g2/2.5.0.14/bundle.bin $RESEARCH_DIR/knowledge/specs/firmware/g2-hey-even.json` (the input bundle computes hashes and build information, so the same command works for new-version comparison)
- Contents: hashes of all 6 components, LVP board model and build time, GX8002 LVP/BunKws keywords `hey_even` (threshold 567, event ID 100, major 1) and `hi_even` (threshold 460, event ID 101, major 1) in `firmware/codec.bin` typeId 4, and related marker offsets. `knowledge/tools/update/verify_assets.py` checks the current-version hash pin.
- From 2.0.1.14 through 2.5.0.14, the two keyword table values were the same in the public `firmware_codec.bin`. The analysis and accuracy improvement study is in [hey-even-wake-word.md](../../docs/analysis/hey-even-wake-word.md).

## R1 2.5.1.0007

The [official CDN package](https://cdn.evenreal.co/firmware/2101b3849ddc3569e1bc5e23b0d18b77.zip) was downloaded independently and matches the locally supplied archive byte for byte. Its application contains the version string `2.5.1.0007`. The CDN Last-Modified header reads 2026-12-19 09:24:37 UTC and is not an established release date. See the [offline comparison](../../docs/analysis/r1-251.md) for evidence and limitations.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| Distribution ZIP | 625,483 | `488a941ab47afc04d63863e26285fc62a02e1f566a9c62b4b42c2cc2fe0435a6` |
| `application.bin` | 624,852 | `d3363ee5573ccd69204643229b06c0b6ecf7a0fd55f5dc8f4b2b5e0fc029d43c` |
| `application.dat` | 141 | `9dc8c79fdfb6ecd3d1dbad937b72a35f9b13cf60ae527440efe269a264e7eeae` |
| `manifest.json` | 154 | `7ec2ef42bdcfa31f4fb5d25638847944704ed1bab55f4b294decd44220412a83` |

The Nordic manifest names the application BIN and DAT only. The signed init packet identifies hardware version 52, application version 3 and SoftDevice requirement 256. Its application digest matches the BIN. A signature is present. Signer authenticity and physical-device identity remain unverified, and the package contains no bootloader or SoftDevice image. [Machine-readable metadata](versions/r1-2.5.1.0007.metadata.json) records the exact pins.

```bash
python3 knowledge/tools/update/fetch_firmware.py ensure --device r1 --version 2.5.1.0007
python3 knowledge/tools/update/fetch_firmware.py check --device r1 --version 2.5.1.0007
```

The Python provisioner keeps 2.5.0.0005 as its unqualified default. The React Native Example uses the 2.5.1.0007 pin and preserves explicit previous-version constants.

## R1 2.5.0.0005

- Original URL: https://cdn.evenreal.co/firmware/7da23f235eed6782dc4ecb3fc0fbce11.zip
- Original zip: `r1-2.5.0.0005-7da23f235eed6782dc4ecb3fc0fbce11.zip`, 619,883 B
- zip SHA-256: `8f54bee3ae7eea0b3a442dd59201eedf07262a17e54130fa4e018f4cad94a0e8`
- `channel: official`, `trust: official-pinned`, `format: nordic-secure-dfu`, `minAppVersion: 2.5.0`
- Metadata: `r1-2.5.0.0005.metadata.json`
- Change summary (metadata notes): health tracking algorithm upgrade, reduced standby battery drain, fixed gesture misrecognition.
- init packet: `applicationVersion 3`, `hardwareVersion 52`, `softDeviceFirmwareIds [256]`, `signed: true`.

Files:

| File | Size | SHA-256 | Cache path |
|---|---|---|---|
| `application.bin` | 619,252 B | `2cb544e05413dec300f1b6e490af722c7e68c9b308ba085dc6353b1344a7bc1c` | `<cache>/r1/2.5.0.0005/application.bin` |
| `application.dat` | 141 B | `266029c48a43382f7ccbe3a6ee07683aed2164f3a198ceaa966d96fb0c26a0d1` | `<cache>/r1/2.5.0.0005/application.dat` |

Keep the original DAT and BIN unchanged. In all 17 tested R1 packages through 2.5.0.0005, the DAT stores the BIN SHA-256 in reverse byte order in `fw_hash`. The signature is a separate field. Digest agreement does not verify the signature.

## Verification

```bash
python3 knowledge/tools/update/verify_assets.py
```

- Check metadata provenance, pinned URLs, sizes, and hashes without requiring cached binaries or network.
- Check that the hash table strings in this README match the metadata hashes.
- Check that firmware binaries are not tracked in git.
- Check cached binaries on demand with `python3 knowledge/tools/update/fetch_firmware.py check --device all` (requires a populated cache; no network).
- The original 2.5.0 URLs and metadata above are as of the analysis date (2026-12-16). Newer G2 and R1 metadata is kept separately so the Python provisioner retains the previous defaults.
