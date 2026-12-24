# Protocol documentation

| Document | Scope | Baseline evidence |
|---|---|---|
| [communication.md](communication.md) | G2 AA frame, DevCfg/G2Setting/EvenHub/EvenAI/microphone, full G2 SID catalog, R1 v2/legacy, notification file service, pairing, bridge, test vectors | Official app 2.5.0 AOT/schema + public captures/reference repositories |
| [gomore.md](gomore.md) | R1 2.5.0 v2 model/transport, `getAlgoKeyStatus`/`setAlgoKey`, local built-in GoMore, official server API reference, R1 firmware `pKey.bin` analysis | Official app asm + R1 `application.bin` 2.5.0.0005 |
| [firmware-ota.md](firmware-ota.md) | EVENOTA bundle structure, custom CRC-32C, G2 OTA envelope/procedure, R1 Nordic DFU, offline authentication evidence | Public firmware archive + app asm + firmware logs |
| [adb-ble-bridge.md](adb-ble-bridge.md) | Localhost JSON-lines bridge and host CLI sharing the app's G2/R1 GATT connection | Example app implementation + emulator smoke test |

## Absolute rules

- **Add constants only with evidence.** Record at least one of a class/field/function address, public capture hex, firmware logs, or test vectors in the document.
- **Explicit proto2 zero values matter for G2/EvenHub/DevCfg.** If a field is omitted, the firmware may ignore the setting change or revert to defaults.
- **The current baseline is R1 v2.** Keep the 15-byte legacy frame only as a decoder for compatibility with past captures.
- **Distinguish hardware-unverified content from Confirmed.** Content verified without hardware validation is labeled "Implementation basis".
- **G1 is out of support scope.** Past analysis knowledge is preserved only in [legacy-g1.md](../history/legacy-g1.md).

## Confidence labels

| Label | Meaning | Example |
|---|---|---|
| Confirmed | Official app schema/asm matches public captures/test vectors, or the item is confirmed by firmware bytes | G2 AA CRC-16, EvenHub 27 fields, EVENOTA custom CRC-32C, firmware handler/storage addresses ([firmware/](../firmware/README.md)); R1 v2 outer CRC is an app/firmware mismatch (ISSUES) |
| Implementation basis | Supported by official app/firmware/reference implementation evidence but not validated on physical devices | G2 AUTH/PIPE/TIME flow, R1 v2 command sequence, GoMore 64-character pkey |
| Mock/substitute | External servers or unrecovered areas replaced locally by the example app | Translation, weather, calendar, AI/ASR responses, GoMore local data |
| Unconfirmed | Insufficient or conflicting evidence; do not speculate | ESDK OTP SN/consumer requirement, R1 sensor/FIFO model, original ROM/SoftDevice/bootloader, some commandId values |

The full list is in [evidence-and-confidence.md](../analysis/evidence-and-confidence.md), and unconfirmed items are in [open-questions.md](../reference/open-questions.md).
