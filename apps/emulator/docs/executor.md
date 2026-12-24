# Firmware executor

The executor runs the supplied original Even G2 and R1 firmware images inside Renode. It
never edits firmware bytes and never replaces firmware handlers with a mock. It is the
emulator's only backend; status and snapshots report `backend: "renode"` and
`executes_firmware: true`.

## What executes

| Device | Image | Load address | Entry | Board model |
|---|---|---|---|---|
| G2 | main image from `bundle.bin` (or extracted `main.bin`) | `0x438000` | SP `0x2007fb00`, reset `0x608c0e` | Apollo510B Cortex-M55, CLKGEN/RTC, PWRCTRL, CTIMER/STIMER, UART0-3, IOM/I2C/SPI, MSPI NOR/XIP + CQ/DMA panel, Nema GPU rasterizer, CY8C4046 touch, GX8002 codec + I2S0/PDM0 capture, EM9305 HCI/GATT phone path, ADC/board detect, pacer, trace |
| R1 | `application.bin` (plus optional `.dat` metadata) | `0x27000` | SP `0x2003b6c8`, reset `0x27488` | nRF52840 Cortex-M4F, FICR/UICR/NVMC/flash storage, POWER/CLOCK, TWIM/I2C + bit-banged I2C devices (GXT310X, ST25DV, GH3X2X), YHM2710 PMIC, QMA6100 accel, IQS7211E touch, GPIOTE/SAADC/Timer/RTC/PWM/NFCT/CCM, SoftDevice/GATT/SMP/DFU shim |

## Boot and execution flow

R1 boots directly because flash `0xFF8` reads `0xFFFFFFFF` (erased `ResetByte: 0xFF`),
switches vector base through SoftDevice `svc 0x13`, and reaches `APP B210 START`, RTOS
thread sync, `proto_register_ble_recv_callback`, `proto_port_init`, `ble version`,
`VER25005` and device name `EVEN R1_*`. GATT writes trigger GAP/GATTS events; injected
CCCD subscription enables `sd_ble_gatts_hvx`; firmware-generated pairAuth ack and
deviceStatus notifications are delivered back through the adapter.

G2 extracts the Apollo main image from an EVENOTA bundle at runtime, boots it at
`0x438000`, maps a generated Boot ROM MRAM helper at `0x02000000`, and models the EM9305
IOM6 SPI/GPIO117 handshake, HCI Reset/Read Local Version command complete and BLE init
commands through `0x2025`. A touchpad double click starts the UI, as a wearer wakes the
glasses; the firmware's sync link needs the emulated slave lens on UART0 to acknowledge
first. The UI submits Nema command lists. After boot the adapter turns on the firmware's UART
log (`AT^LOGTYPE UART -d/STORE_UART`) and reads display power from it: when the display
thread closes the display, the lens frame turns dark (the framebuffer keeps the last picture),
`status().g2.display_on` turns false and a `display`/`power` event is emitted; opening the
display or drawing a new picture turns it on again. The Nema rasterizer draws them into the real 576x288 4bpp
framebuffer, and the MSPI0 CQ/DMA and hongshi a6n-g panel model completes buffer
submission. Frame endpoints return the captured framebuffer. Phone AA frames round-trip
through IOM6 HCI/GATT 5450, CY8C4046 touch reports reach the firmware through GPIO27
IRQ56, and GX8002 codec plus I2S0/PDM0 capture feed injected PCM to the firmware audio
thread. See `docs/renode-g2.md` and `docs/renode-r1.md` for measured evidence and
remaining boundaries.

## Emulator-only boundaries

- R1 SoftDevice SVC contract: enable/vector base/BLE enable, event get, name, GATT
  service/characteristic add (`0xA8`/`0xAA`), value set/get (`0xAC`/`0xB0`/`0xAD`), hvx
  (`0xAE`), flash erase/write (`0x28`/`0x29`), event wait (`0x41`), plus
  `InjectConnected`/`InjectGattWrite`/`InjectSubscribe` shim commands.
- R1 bit-banged and TWIM devices provide GXT310X0/X2 temp (`0x48`/`0x4A`), ST25DVxxKC
  NFC (`0x57`), GH3X2X PPG (`0x14` with status and FIFO), YHM2710 PMIC (`device_stacmd`
  chip ID `0xA0`), QMA6100 accelerometer (TWIM1 `0x12`), and IQS7211E touch (TWIM0
  `0x56`). Vital injection through modeled sensor paths drives firmware health notifications. SMP
  security completion, FE59 buttonless entry, and the modeled Secure DFU transport are
  verified. The shipped package has no bootloader image, so bootloader execution after
  shutdown is modeled rather than run.
- G2 UART1 shell, UART3 GX8002 BUXX control responder and RX injection, I2S0/PDM0 RX
  DMA PCM injection, CY8C4046 touch with GPIO27 IRQ56, EM9305 HCI/GATT 5450 phone wire
  round trip, and IOM I2C IMU/ALS register hooks.
- Unsupported hardware injection kinds return explicit errors rather than fabricating
  input.

## Verification

See `docs/verification.md`, `docs/renode-g2.md`, and `docs/renode-r1.md` for measured
checkpoints, captured firmware logs/notifications and remaining blockers.
