# G2/R1 firmware runtime architecture and hardware baseline

This directory documents the platform, boot, memory, peripheral, and protocol handler baseline for **running and verifying the public firmware binaries of Even G2 (2.5.0.14) and R1 (2.5.0.0005) without modification**. The app-side wire protocol description is in [protocols/](../protocols/), the app rebuild guide is in [implementation/](../implementation/), and this directory covers the firmware internals and address evidence beneath them.

Firmware binaries remain the property of Even Realities and are not committed or redistributed in this repository. Download them on demand from pinned official URLs after hash verification with `python3 knowledge/tools/update/fetch_firmware.py ensure --device all`. The default cache is `$HOME/.cache/odd-realities/firmware`; set `EVEN_FIRMWARE_CACHE` to override it. Provenance and hashes are in the [firmware manifest](../../specs/firmware/README.md).

- Targets: G2 EVENOTA `bundle.bin` 2.5.0.14, R1 `application.bin`/`application.dat` 2.5.0.0005, official app `com.even.sg` 2.5.0.
- Address notation: virtual addresses unless noted otherwise. G2 main uses base `0x438000`, the bootloader uses base `0x410000`, and R1 uses base `0x27000` (file offset + `0x27000`).
- Evidence levels: **[Confirmed]** verified by binary bytes, disassembly, decompilation, strings, or hashes; **[App evidence]** official app asm, schema, or example code; **[Proposal]** implementation choice; **[Unconfirmed]** requires additional dumps or captures.
- Evidence rule: do not add constants or handlers that are not supported by evidence in the specification. Do not raise an evidence level without a physical device or capture.

The addresses and runtime observations in this directory describe the stated 2.5.0 baseline. The [2.5.1 R1 comparison](../analysis/r1-251.md) records the newer image and its independent limits.

## 1. Document map

| Document | Content |
|---|---|
| [g2-runtime.md](g2-runtime.md) | G2 Apollo510B memory, boot, RTOS, IRQ, MMIO, and secondary MCUs; GX8002 audio and wake; boot checkpoints |
| [g2-protocol-services.md](g2-protocol-services.md) | G2 AA transport and fragmentation; 22 DevCfg commands; G2Setting; service dispatch table and handlers; EvenHub/EFS/notification/Dashboard/other service status |
| [g2-ota-security.md](g2-ota-security.md) | EVENOTA/TOC/CRC-32C; BLE OTA state machine; bootloader verification and programming; EFS/ESDK |
| [r1-runtime.md](r1-runtime.md) | R1 nRF52840-class Cortex-M4F; vectors, boot, SVC, RTOS, and IRQ; flash/FAL/FDS/SRAM; peripherals and sensors; health and sport firmware structure |
| [r1-protocol-handlers.md](r1-protocol-handlers.md) | R1 framing, CRC, and ACK; system, health, and sport dispatch and handlers; pKey, pairing, binding, and DFU; test vectors |
| [verification-checkpoints.md](verification-checkpoints.md) | Boot, command, OTA, health, and storage checkpoints; fixed inputs and state; known mismatches and blockers |

## 2. Image inventory

### 2.1 G2 2.5.0.14 (`bundle.bin` 4,591,169B, SHA-256 `f6a55cd1…8b652e`)

| Component | Size | Load/entry | Notes |
|---|---:|---|---|
| `ota/s200_bootloader.bin` | 149,773 | `0x410000`–`0x43490D`; SP `0x2007FB00`, reset `0x432CB2` | Cortex-M55, IAR init and compressed RAM |
| `ota/s200_firmware_ota.bin` | 3,808,116 | 32B preamble + main `0x438000`–`0x7D9B54`; SP `0x2007FB00`, reset `0x608C0E` | Cortex-M55 hard-float |
| `firmware/codec.bin` | 329,884 | GX8002 (C-SKY CK804, non-ARM), FW1/FW2 BINH | FWPK v`0x0206`, 2 sections |
| `firmware/ble_em9305.bin` | 211,948 | EM9305 BLE controller; record mapping `0x300000/0x300400/0x302000/0x302400` | separate core, HCI/SPI |
| `firmware/touch.bin` | 34,720 | PSoC CY8C4046FNI-class Cortex-M0, base `0x0` | FWPK 1 record |
| `firmware/box.bin` | 55,784 | charging case MCU, base `0x08000000` | EVEN wrapper + 55,752B |

- `main.elf` is a loader-oriented artifact where `.text` starts at file offset `0x54` while the ELF program header overlaps at `p_offset=0x34`. **The byte baseline is `s200_main_app.bin`/OTA payload**, and string offset conversion is `main.elf offset - 0x54 + 0x438000` or `s200_main_app.bin offset + 0x438000`. **[Confirmed]**
- Detailed hashes, CRCs, and TOC are in [g2-ota-security.md](g2-ota-security.md) chapters 1–2.

### 2.2 R1 2.5.0.0005 (`application.bin` 619,252B, SHA-256 `2cb544e0…4a7bc1c`)

- Raw ARM Thumb image, load base `0x27000`, size `0x972F4`, initial MSP `0x2003B6C8`, reset `0x27488`. **[Confirmed]**
- The public package contains only `application.bin`, `application.dat` (141B signed init packet), and `manifest.json`. **MBR, SoftDevice, bootloader, and settings are not included**. `application.dat` metadata: applicationVersion 3, hardwareVersion 52, softDeviceFirmwareIds `[256]`, signed true.
- Detailed memory and partitions are in [r1-runtime.md](r1-runtime.md) chapters 1–3.

## 3. Platform summary

| Item | G2 2.5.0.14 | R1 2.5.0.0005 |
|---|---|---|
| Main SoC | Ambiq Apollo510B, Arm Cortex-M55 (Thumb-2/FPU/TrustZone) | Nordic nRF52840-class Cortex-M4F (FICR 1MB flash/256KB RAM/rev) |
| RTOS/stack | FreeRTOS + CMSIS-RTOS2 + Cordio WSF/Cordio BLE host | FreeRTOS-style M4F port + SoftDevice S140 v7-class (fwid `0x100`) + Nordic Peer Manager/FDS |
| BLE | EM9305 controller over HCI/SPI + Cordio host | SoftDevice SVC/GATT; service `BAE80001` write `…0012` notify `…0013` |
| Code/memory | MRAM boot `0x410000`, app `0x438000`; DTCM `0x20000000–0x2007FFFF`, SRAM `0x20080000–0x2037FFFF` | flash `0x27000–0xBE2F4`, SRAM `0x20000000–0x20040000`, SoftDevice RAM `0x20000000–0x200064A8` |
| NV/storage | External NOR MX25U25643G (MSPI1 XIP) littlefs `/ota`,`/user`,`/log`,`/configure`,`/firmware` + FlashDB KV/NV, internal MRAM update flag `0x7FE000` | Internal flash NVMC + FAL `device_flash` 7 partitions + FDS 3 pages |
| Secondary MCUs | GX8002 codec (C-SKY), CY8C4046FNI touch (M0), charging case (STM32G0-class), EM9305 BLE | None (external I2C/GPIO sensors and PMIC) |
| Sensors/human I/O | LVGL9.3/Ambiq GPU, JBD4010/Hongshi A6NG ULED, OPT3007 ALS, ICM45608 IMU, BQ27427/BQ25180/NPMX, touch, buzzer | GH3X2X PPG, BMA456/LIS2DOC/QMA6100 accel, IQS7211E touch, GXT310X0/X2 temp, ST25DVxxKC NFC, PMIC/ADC, watchdog |
| Boot dependencies | NVM-SBL `0x400000–0x40FFFF`/boot ROM `0x02000000` dumps unavailable | MBR/SoftDevice/bootloader images unavailable; `BL_ADDR` is read from `0xFF8` or UICR+`0x14` |

## 4. Key constraints for running the original binaries

- **G2**: The main and bootloader code is statically analyzed as CM55 code, but from boot it depends on clock, power, MRAM, MSPI NOR, NVIC, SysTick, and FreeRTOS initialization, as well as the PMIC, sensors, display/GPU, touch, codec, EM9305, CryptoCell, and OTP/NOR initial images. The secondary MCU firmware (codec, touch, box, EM9305) cannot run directly on the CM55, so each needs a core or peripheral model or a UART/I2C/HCI boundary model.
- **R1**: The app code can run on a Cortex-M4F, but without the bootloader `SVC #0` callback table (`0x20033564`), SoftDevice SVC/GATT/IRC, FDS/NVMC, and external sensor initialization, it stops during early boot or advertising. Some handlers, such as `getAlgoKeyStatus`/`setAlgoKey` and `linkToGlasses`, were confirmed to be stubs or RAM-only state in 2.5.0.0005 ([r1-protocol-handlers.md](r1-protocol-handlers.md) chapters 3, 4, and 5).
- **Common**: The remaining blockers are ROM, bootloader, and SoftDevice images not present in the public package; sensor register and FIFO maps; OTP and calibration values; and physical device captures. The detailed list is in [verification-checkpoints.md](verification-checkpoints.md) chapter 5.

## 5. Related existing documents

- Wire protocol: [communication.md](../protocols/communication.md), [r1-health.md](../protocols/r1-health.md), [gomore.md](../protocols/gomore.md), [firmware-ota.md](../protocols/firmware-ota.md)
- Firmware/app cross-check history: [analysis/r1-firmware.md](../analysis/r1-firmware.md), [analysis/evidence-and-confidence.md](../analysis/evidence-and-confidence.md), [reference/open-questions.md](../reference/open-questions.md)
- Tools and update procedures: [analysis/methodology.md](../analysis/methodology.md), [operations/next-version-playbook.md](../operations/next-version-playbook.md)
