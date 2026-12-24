# Even G2 (Apollo510B) Renode board model

Self-contained Renode 1.17.1 model for the unmodified official Even G2 **2.5.0.14**
firmware. Firmware lives outside the repository (supplied via `--g2-bundle`, `--g2-main`,
config, `$EVEN_G2_*`, or the external cache); nothing here modifies or embeds it.

## Quick start

```bash
export RENODE="$(command -v renode)"   # or a local Renode 1.17.1 path
python3 knowledge/tools/update/fetch_firmware.py ensure --device g2
cargo test -p even-emulator-core --test renode_g2 -- --nocapture
cargo test -p even-emulator-core --test renode -- --nocapture
```

The Rust runner (`even-emulator-core/src/backend/renode/g2.rs`) extracts the main image
from an EVENOTA bundle at runtime, generates a 32 MiB all-`0xFF` NOR backing image and a
128 KiB runtime ROM stub, loads `main.bin` at `0x438000` (reset `0x608c0e`, SP `0x2007fb00`)
through `boot-main.resc`, advances virtual time deterministically with `emulation RunFor`
on the paused machine, and exposes status/snapshot/inject/frame endpoints to the session.

## Files

| Path | Purpose |
| --- | --- |
| `platform/apollo510-g2.repl` | Apollo510B peripheral map, NVIC IRQ wiring, memory regions |
| `cs/G2Mspi.cs` | MSPI peripheral + NOR command responder; MSPI0 uled hongshi a6n-g CQ/DMA/panel register model (NVIC IRQ20/21); TXFIFO-after-START flow, 4/32/64 KiB erase, XIP backing at `0x80000000` |
| `cs/G2Timer.cs` | CTIMER16: Timer14 calibration counter + Timer0 compare IRQs |
| `cs/G2Stimer.cs` | STIMER: XT 32768 Hz counter, SCMPR0..7 delta compares timed to the match (compare A is the FreeRTOS tick, NVIC 32), STMINT* regs |
| `cs/G2Gpio.cs` | GPIO block: PAD config, output latches, deterministic inputs + emulator override |
| `cs/G2ClkgenRtc.cs`, `G2Pwrctrl.cs`, `G2AdcBoardDetect.cs` | Clock/RTC, power control, board detection |
| `cs/G2Iom.cs` | IOM I2C/SPI, EM9305 HCI peer, G2I2s/G2Pdm RX DMA capture, emulator hooks (`0xE00..0xE0C`, `0xF00..0xF24`) |
| `cs/G2Uart.cs`, `G2Uart1Shell.cs` | UARTs with TX DMA, UART0 slave-lens TinyFrame responder, UART1 firmware shell/log, UART3 GX8002 BUXX responder/capture + RX injection |
| `cs/G2NemaStream.cs` | Nema GPU command-list capture + software rasterizer (L8 canvas fills/lines/glyphs, L8→L4 conversion, panel copy), counters and dump trigger |
| `cs/G2Pacer.cs`, `G2Trace.cs` | Pacer and scratch trace helpers |
| `boot-main.resc`, `boot-bootloader.resc` | Main boot recipe and experimental bootloader recipe |
| `model.json` | Machine-readable memory map, emulator register map, image hashes |
| `../../../docs/renode-g2.md` | Verified checkpoints, evidence, remaining blockers |

## Verified state

- No firmware fault; firmware reaches EM9305 BLE init
  (`EM9305 reset status = 0`, `am_devices_em9305_init status:0x0, need_force_dfu:0`,
  `BLE FW Ver: 4.4.2.0`) with HCI Reset `0x0c03` and Read Local Version `0x1001`
  command-complete responses.
- Shell `AT^thread` lists 31 tasks including `ui_task`, `displaydrv_mgr_task`,
  `ambiqdraw`, `ble_wsf`; shell `singleStart 1` starts the UI and Nema command-list
  submission (`nema_cmdlists.bin` contains `NCL0` blobs).
- Nema command lists submitted by the UI are rasterized into the real 576x288 4bpp
  framebuffer at `0x20080000` (`fb_a4.bin`, 82,944 bytes), the 576x288 L8 canvas at
  `0x2012a5d0` (`drawbuf_l8.bin`), and the 320x480 panel L8 buffer at `0x20094400`
  (`fb_panel.bin`). `frame_png`/`frame_4bpp` return the captured framebuffer when
  non-empty and fall back to the diagnostic canvas only while empty;
  `snapshot().g2.executor.capture` reports source/frame hash/counter metadata.
- MSPI0 CQ/DMA and the hongshi a6n-g panel register responses complete the firmware
  display-buffer lock/submission path; the `display buffer transfer timer out!` log is gone.
- CY8C4046 touch controller at IOM5/0x0C drives GPIO27 active-low IRQ56. Gesture
  injection reaches firmware `I/touch.ges` logs and slider events.
- The firmware is the master lens. It sends every input event and display command to the
  slave lens over UART0 (TinyFrame: SOF `0x01`, u16 BE ID/LEN/TYPE, CRC16/ARC checksums)
  and runs it only after the slave answers with `command + 1`. `G2Uart` (index 0) plays the
  slave and acknowledges each query, so on the idle firmware a touchpad double click starts
  the dashboard and scrolls and clicks change the lens.
- Phone AA frames sent with `send_wire` round-trip through IOM6 HCI/GATT 5450. Firmware
  ACL TX notifications return as outgoing frames.
- UART3 GX8002 BUXX control replies and I2S0/PDM0 RX DMA capture work. `mic`, `mic_pcm`,
  `mic_frame`, and `audio_frame` inject PCM that the firmware audio thread decodes. IMU
  (`0x69`) and ALS (`0x45`) IOM I2C hooks are verified.

See `apps/emulator/docs/renode-g2.md` for full evidence and remaining boundaries.
