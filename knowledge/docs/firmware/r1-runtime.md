# R1 firmware runtime, memory, and peripherals

This document covers the CPU, boot, memory, storage, RTOS, IRQ, and peripherals of R1 2.5.0.0005 `application.bin` (619,252B, SHA-256 `2cb544e0…4a7bc1c`), plus the health and sport firmware structure. See [r1-protocol-handlers.md](r1-protocol-handlers.md) for protocol handlers and test vectors, and [r1-health.md](../protocols/r1-health.md) for app-side payload descriptions.

- Addresses: virtual address = raw file offset + `0x27000` (Ghidra/objdump basis). Initial MSP `0x2003B6C8`, reset `0x27488`.
- Evidence levels: **[Confirmed]** bytes/disassembly/decompilation/strings, **[App evidence]**, **[Proposal]**, **[Unconfirmed]**.

## 1. Image, CPU, and startup path

- ELF/raw: ARM32 Thumb, `p_offset=0x1000` ↔ `p_vaddr=0x27000`, file size `0x972F4`; entry `0x27488`, vector table `0x27000`. **[Confirmed]**
- Vectors: Reset `0x27488`, NMI `0x274AC`, HardFault `0x274B8`, MemManage `0x274C4`, BusFault `0x274D0`, UsageFault `0x274DC`, SVCall `0x27218`, DebugMon `0x2749C`, PendSV `0x2725C`, SysTick `0x2F1F4`. IRQ1 RADIO/IRQ13–15 crypto/RNG and others are default spin stubs and owned by the SoftDevice. **[Confirmed]**
- The SoC is an nRF52840-class Cortex-M4F (1MB flash, 256KB RAM): FICR `0x10000000` has `CODEPAGESIZE +0x10`, `CODESIZE +0x14`, RAM size `+0x10C`, revision `+0x130`; MMIO literals match nRF52840 peripherals (`0x40000000` POWER/CLOCK, `0x40002000` UARTE0, `0x40003000/0x40004000` TWIM0/1, `0x40005000` NFCT, `0x40006000` GPIOTE, `0x40007000` SAADC, `0x4000A000` TIMER2, `0x4000C000` TEMP, `0x4000D000` RNG, `0x4000E000/0x4000F000` ECB/CCM, `0x40010000` WDT, `0x40011000` RTC1, `0x4001B000` TIMER4, `0x4001C000/0x40021000/0x40022000` PWM0/1/2, `0x4001D000` PDM0, `0x4001E000` NVMC, `0x40023000` SPIM2, `0x40024000` RTC2). **[Confirmed/Proposal]**
- reset `0x27488` → `0x2F208` (SystemInit) → `0x27200` (SP reset, `0x284F8` table init) → `main` `0x77F58`:
  1. `SCB->SCR` `0xE000ED10` bit2 `SLEEPDEEP`;
  2. `0x7CE40(0,0x8000)`/`0x7C9D8()`;
  3. version log `0x62374` (`"2.5.0.0005"`, `"603MV1.9.3"`, `"product/B210/app/_build/B210_Application"`);
  4. bootloader handshake `0x5AB90` (§3);
  5. clock init `0x7BC14`, `0x53F50`; board/peripheral init `0x58898`;
  6. BLE/device init `0x66DFC`;
  7. boot banner + `0x7AF10` (RESETREAS `0x40000400`/retained log/power request);
  8. scheduler entry at `[0x200065B4]`; on return, fatal handler `0x54638` (`Fatal error, error_code: %08x`). **[Confirmed]**
- MMIO touched by `SystemInit` `0x2F208`: reads FICR rev `0x10000130/0x10000134`, conditionally writes `0x4000010C/0x40000110/0x40000538`, copies calibration from FICR `0x10000404…`→`0x4000C520…`, `0x4000568C/0x4000F518/0x40000EE4/0x40029640`, reads POWER RESETREAS `0x40000400`, UICR `0x10001208/0x1000120C`, `0x40000558`, NVMC helper `0x7FE68` (`NVMC->CONFIG 0x4001E504`, ready `0x4001E400`), and enables the FPU via `CPACR 0xE000ED88`. When FICR revision returns 0, the errata branch is skipped and the FPU is enabled. **[Confirmed]**
- FPU: `SystemInit` `0x2F32A–0x2F332` sets CPACR bits `0xF00000`; PendSV saves/restores context including FPU register lazy stacking. **[Confirmed]**

## 2. Flash/FAL/FDS/SRAM layout

`BL_ADDR` is the value at flash `0x00000FF8` if it is not `0xFFFFFFFF`, otherwise it is read from UICR `0x10001014` (`0x3C690`, `0x6F486`, `0x7B8E0`). If both are `0xFFFFFFFF`, `0x7B8DC` logs `"No bootloader was found"` and the boot handshake fails. **[Confirmed]**

| Region | Range | Basis |
|---|---|---|
| MBR | `0x0–0x1000` | Standard nRF5 assumption, no image |
| SoftDevice resident | `0x1000–0x27000` | app base `0x27000`, S140 v7-class fwid `0x100`; no image |
| Application | `0x27000–0xBE2F4` | `application.bin` size `0x972F4` |
| FAL `device_flash` | `[BL_ADDR-0x24000, BL_ADDR)` | `0x5D6D0`; FAL table total `0x24000` |
| FDS (Peer Manager) | `[BL_ADDR-0x27000, BL_ADDR-0x24000)` = 3 pages (12KB) | `0x3C690`, `0x6F464`; FICR page size `+0x10` |
| Bootloader + settings | `[BL_ADDR, 0x100000)` | `0xFF8`/UICR+`0x14` |

- `BL_ADDR=0xF8000` (top 32KB of 1MB) is plausible as a manufacturing setting but is a **hypothesis**, and any consistent `BL_ADDR > 0xBE2F4` works. The exact stock UICR values are not in the package. If both `0xFF8` and UICR+0x14 are erased, the app-internal FDS calculation helper (`0x3C690`/`0x6F486`) uses a `0xD9000–0xDC000` fallback based on FICR `CODEPAGESIZE*CODESIZE` (0x100000), but the boot handshake fails with `No bootloader was found`. **[Confirmed/Unconfirmed]**
- FDS page count/state is at `0x20007EE4` (+0x0C start, +0x10 end), PM init `0x84108`, FDS init `0x81CE4` (`fds_register`/`fds_init`), recovery `0x55690`; on failure, `0x55888` erases and resets through AIRCR `0xE000ED0C=0x05FA0004`. Logs: `[RING][pm] FDS pages: data=%d swap=%d erasable=%d bad=%d -> no_pages=%d no_swap=%d`, `[RING][pm] erase FDS area 0x%x-0x%x then reboot`, `FDS area erased, reboot to re-init peer manager`. **[Confirmed]**
- The FDS backend is `nrf_fstorage` (NVMC erase/write), and Peer Manager uses `fds_record_write/update`, `fds_file_delete`, `fds_gc`, `pdb_*`, `pds_peer_data_store`. **[Confirmed]**
- **FAL partition table** `0xB4520` (7 entries × `0x40`B): each record has `magic "01PE"` (`0x45503130`)@+0, name[24]@+4, flash device name[24]@+0x1C, offset@+0x34, length@+0x38. `fal_partition_find` `0x6E6FC` compares against `record+4`, so the name is the suffix after `01PE`. `01PEpKey.bin` is not a separate file; it is magic `01PE` + `pKey.bin`. **[Confirmed]**

| Partition | offset | length |
|---|---:|---:|
| `kv.bin` | `0x00000` | `0x02000` |
| `health.db` | `0x02000` | `0x06000` |
| `sleep.db` | `0x08000` | `0x02000` |
| `pKey.bin` | `0x0A000` | `0x01000` |
| `reserve` | `0x0B000` | `0x03000` |
| `ep.bin` | `0x0E000` | `0x04000` |
| `log.bin` | `0x12000` | `0x12000` |

- SRAM: SoftDevice RAM `[0x20000000, 0x200064A8)`, app RAM `0x200064A8–0x20040000` (based on FICR RAM 256KB; base literal `0xB4D60`, `sd_ble_enable` wrapper `0x7D438` logs `Insufficient RAM allocated for the SoftDevice` if insufficient). Initial MSP `0x2003B6C8`, app stack upper bound near `0x2003B6C8`, crash/retained RAM `0x20034A44`, `0x20035A44`, `0x2003CF00`. **[Confirmed]**
- `device_flash` binding `0x75EE4`, FAL API `0x6E3A0/0x6E5A0/0x6E6FC/0x6E76C/0x6E794/0x619D8`; each service covers the `kv.bin`/health/sleep DB magic and state.

## 3. Boot chain and SoftDevice boundary

### 3.1 Bootloader handshake

- main `0x5AB90` checks `BL_ADDR` through `0x7B8DC`; if absent, returns 4 with `"No bootloader was found"` → fatal.
- If present, calls `SVC #0x13` (`sd_softdevice_vector_table_base_set`) with `BL_ADDR` and logs `"Setting vector table to bootloader: 0x%08x"`. Then calls `SVC #0` with `r0=0x20033564`, `r12=3`.
- If it returns `r0==0`, calls `SVC #0x13` with `0x27000` and logs `"Setting vector table to main app: 0x%08x"`.
- `0x20033564` is the bootloader callback/API table. `0x91E14` reads `[0x20033564]` and calls it with `r1=0x2003356C`; failure 0xF gives `"The bootloader has write protected its settings page..."` (`0xBC0F4`). `0x5ADF0` also checks `[0x20033564]`/`+4`. To pass this stage without the original bootloader, bootloader-side `SVC #0` must install a callable table (`table[0]`, `+4`, `+8`) at `0x20033564` and return 0. **[Confirmed/Proposal]**
- Early boot `0x58898` board initialization order: `0x587D8` (GPIO `ppg_led_en`,`touch_ldo_en`) → `0x596F4` (`sys rtc`,`i2c_2`) → `0x976A0` (`vbat_adc` SAADC) → `0x58A8C` (`device_stacmd`,`ship_mode_en`,`device_stacmd_irq`,`vpmic_isns_adc`) → `0x58E64` (PPG on `i2c_4`) → `0x58634` (accel on `i2c_1`/`acc_int_1`) → `0x59C44` (touch on `i2c_0`) → `0x5983C` (GXT310X0 `0x90`/X2 `0x94` on `i2c_2`) → `0x58978` (NFC ST25DVxxKC on `i2c_5`) → `0x585E0` (watchdog/accel pins); each probe must return a plausible ID/status before control passes to the RTOS. **[Confirmed]**
- After `0x7AF10` (RESETREAS `0x40000400`, `0x824EC` retained-state, log `RESETREAS raw = 0x%08x`), jumps to `[0x200065B4]`; `[thread_manager]thread manager start` (`0x3FFC8`/`0x40064`) is the initial scheduler signal. **[Confirmed]**

### 3.2 SoftDevice SVC and RTOS

- The app is a SoftDevice application. Confirmed SVCs: `0x00` app SVCall (or bootloader API when vector base=`BL_ADDR`), `0x10` `sd_softdevice_enable(lfclk=0xB4CF8=0x01021000, fault_handler)`, `0x11` `sd_softdevice_disable`, `0x13` `sd_softdevice_vector_table_base_set`, `0x4B` `sd_evt_get` (return 5 = `NRF_ERROR_NOT_FOUND` stops polling), `0x60` `sd_ble_enable(&ram_base)`, `0x61` `sd_ble_evt_get(buf 0x1F4 B, &len)`, `0x65` `sd_ble_version_get`, `0x69` `sd_ble_cfg_set` (7 times: VS UUID, service changed, attr table, GAP role count, GAP/GATT conn cfg), `0x6D` GAP address get, `0x76` `sd_ble_gap_disconnect`, `0x77` tx power, `0x7A` FDS recovery (`0x541F8`), `0x7C` GAP device name set (`EVEN R1`/`EVEN R1_%02X%02X%02X`/`_FAC`), `0x86` `sd_ble_gap_sec_info_reply`, `0x88` RSSI, `0x8F` PHY update, `0x90` data length update, `0xA5` GATTC MTU request, `0xAD` GATT server value/attr read, `0xAE` `sd_ble_gatts_hvx`, `0xB0` GATT server value set, `0xB5` `sd_ble_gatts_exchange_mtu_reply`; `0x3F` is likely power/DCDC mode set. Below code `0x9C400` there are 64 SVC immediates and about 150 SVC commands, so the full mapping is **[Unconfirmed]**. **[Confirmed]**
- IRQ22 SWI2_EGU2 `0x2F1E0` checks `[0x200065DC]` and calls `0x80CC0`; this IRQ is required for SoftDevice event queueing. **[Confirmed]**
- RTOS: Cortex-M4F FreeRTOS port, `pxCurrentTCB` `0x20007ADC`; SVCall `0x27218` context restore, `0x27254` first task `SVC #0`, PendSV `0x2725C` save/restore including FPU; SysTick `0x2F1F4` + RTC1 IRQ17 `0x2E104` tick/tickless (`RTC1 0x40011000`); `0x9B338` is similar to a context switch, `0x9B698` polls `sd_evt_get`. CMSIS-RTOS2 APIs (`osThreadNew`, `osTimerNew`, `osMessageQueueNew`) and FreeRTOS coexist, and task/module strings `manager`, `storage`, `algo`, `health`, `ble_gtx`, `ble_msgrx`, `ble_msgtx`, `nfc_charge`, `touch`, `evt_loop`/`fw_evt_loop_mesq`/`fw_evt_loop_mutex`, `algo_reset` are in rodata. **[Confirmed]**
- Logging: `[RING]` logging `0x96AD0` (calls `0x7CD0C/0x7CD14/0x7CD32`), `0x979F4` record builder then `0x3ACD8`, log level byte `0x200069C8`; the `rtt_log_backend` string exists but there is no RTT magic; UARTE0 IRQ `0x2FCE8` (device lookup `0x89290`→`0x20007C00`) is connected, but the main log output path is **[Unconfirmed]**. The `0x96AD0`/`0x979F4` hooks are useful for initial log inspection.

## 4. IRQ, MMIO, peripherals, and sensors

Active vectors (handlers): IRQ0 POWER_CLOCK `0x2DE84`; IRQ2 UARTE0 `0x2FCE8` (`0x40002000`); IRQ3 TWIM0/SPIM0 `0x2E404`; IRQ4 TWIM1/SPIM1 `0x2E414`; IRQ5 NFCT `0x2DBA4`; IRQ6 GPIOTE `0x2B528`; IRQ7 SAADC `0x2E190`; IRQ10 TIMER2 `0x2F458`; IRQ16 WDT `0x2FCF4` (`timeout 0x40010100`); IRQ17 RTC1 `0x2E104`; IRQ22 SWI2_EGU2 `0x2F1E0`; IRQ27 TIMER4 `0x2F46C`; IRQ28/33/34 PWM0/1/2 `0x2DF28/0x2DF38/0x2DF48`; IRQ29 PDM0 `0x2DD98`; IRQ35 SPIM2 `0x2E424`; IRQ36 RTC2 `0x2E16C`. **[Confirmed]**

Board resource name table `0xB9BE8–0xB9D18`: `vpmic_isns_adc`, `vbat_adc`, `vnfc_rect_adc`, `device_flash`, `i2c_0…i2c_5`, `acc_int_1`, `touch_rdy_in/out`, `pmic_irq`, `device_stacmd_irq`, `device_stacmd`, `nfc_gpo_irq`, `mcu_reset_irq`, `ppg_int`, `ppg_led_en`, `ship_mode_en`, `touch_ldo_en`, `ppg_reset_en`, `sys rtc`, `watchdog`; pin/device helpers `0x7D028/0x7D038/0x7D048/0x7D118`. **[Confirmed]**

| Device | Bus/pins | Confirmed facts |
|---|---|---|
| GH3X2X PPG | `i2c_4`, `ppg_int`, `ppg_led_en`, `ppg_reset_en` | `Gh3x2xDemoInit/StartSampling/StopSampling`, `pGGh3x2x_Virtual_Reg_v3.4`; board ID `PPG ID = 0xA5`; generates HR/SpO2/HRV/wear from FIFO/interrupts |
| BMA456 / LIS2DOC / QMA6100 | `i2c_1`, `acc_int_1` | BMA456W init/FIFO, LIS2DOC double-tap (ODR 400Hz, FS 2g), QMA6100 FIFO path; activity/sleep/steps/wear |
| IQS7211E touch | `i2c_0`, `touch_rdy_in/out` | `IQS7211E_Init`, touch open/close; board ID `TOUCH ID = 0x58` |
| GXT310X0/X2 temp | `i2c_2` (`0x90`/`0x94`) | board ID `TEMP1/TEMP2 ID = 0x50`; internal unit 0.001°C; sleep body_temp uses 0.01°C |
| ST25DVxxKC NFC + NFCT | `i2c_5`, `nfc_gpo_irq`, `NFCT 0x40005000` | `nfc_st25dvxxkc_init`, chip id, nfc_charge task; board ID `NFC ID = 0x50` |
| PMIC/charging/battery | ADC/GPIO/I2C | `vpmic_isns_adc`, `vbat_adc`, `vnfc_rect_adc`, `pmic_irq`, `ship_mode_en`; low-voltage threshold `3350mV`, board ID `PMIC ID = 0xA0`; exact PMIC part/register map **[Unconfirmed]** |
| Internal flash NVMC | nRF internal flash | FDS 3 pages `[BL_ADDR-0x27000, BL_ADDR-0x24000)` + NVMC/fstorage erase/write |
| External/data `device_flash` | requires confirmation from driver info structure/dump | FAL 7 partitions `kv/health.db/sleep.db/pKey/reserve/ep/log` (total 0x24000), health/sleep DB |
| Other | — | `device_stacmd`/IRQ factory test, `mcu_reset_irq`, `watchdog` |

## 5. Health and sport firmware structure (summary)

See [r1-protocol-handlers.md](r1-protocol-handlers.md) chapters 3–4 for detailed dispatch, handlers, and payloads, and [r1-health.md](../protocols/r1-health.md) for app receive layouts.

- Health module dispatch `FUN_00086410`, 19-entry table `0x9ee74` (key `(cmdWire<<8)|subWire`, lookup `0x86d54`); sport module dispatch `FUN_00087ad8`, 1-entry table `0x9eff0` (key `0x0900`→`FUN_00087b00`, sportState only). **[Confirmed]**
- The internal health get dispatcher `FUN_0008e9ac` is not a BLE frame parser but a `[module, data_type, serial]` selector: 0 HR (type0 latest/type1 `hr_sync`), 1 SpO2 (type0 latest 70..100/type1 `spo2_sync`), 2/3 none, 4 activity (type0 latest/type1 `activity_sync`), 5 HRV (type0 latest/type1 `hrv_sync`), 6 sleep (type1 `FUN_00065c78`). daily-test selector 9 fills 24 hours of synthetic data using RNG through `FUN_0008e43c`. **[Confirmed]**
- Sleep: live/candidate `FUN_0004e520` (event `0xc`, `FUN_0008e0e4(3,...)`), settlement `FUN_0004e7bc` (session guard `0x4e490`, TST=`cc+d0+d4` in 30s units, discards `TST==0`/`TST<=29` (under 15 minutes)/no living confirmation), builder `FUN_0004e292`, storage/notification `0x90f00`/`0x9109c`/`0x913fc` (logs `0x91024`/`0x914e8`, DB `sleep.db`, events `0x0d/0x15/0x2000`). **[Confirmed]**
- Sensor flow: HR/SpO2/HRV/Vivo test open/measure/flush/store, PPG `FUN_47b18`/HRV owner `FUN_47cc4` (timers `0x78`/`0x8d2b8`), SpO2 timing `FUN_500a8` (skips `0x50563` when health is disabled), temperature/gxt310 measure `0x3b6a0`/`0x3b400`/`0x3b550`/`0x3b0a0`, and `TEMP` log `0xb8638`. **[Confirmed]**
- DB/sync: `health.db`/`sleep.db` FAL partitions, future timestamp clamp in `activity_sync`/`hr_sync`/`hrv_sync`/`spo2_sync`, stale day skip, ack out-of-order rejection, last_sync update, flush, and self-heal log verification. **[Confirmed]**
- Health enable setting: KV 0x34B blob `+0x18 bit0`, `+0x20 settings_time`; when enable is false, SpO2 timing is skipped, sleep subsystem logs `sleep health enable update: requested/applied/stopped`, and the activity module is enabled. **[Confirmed]**

## 6. Boot and connection checkpoints and blockers

- Boot log order (representative): version log (`2.5.0.0005`, `603MV1.9.3`) → bootloader vector-table logs (`0x7B9B0`/`0x7BB40`) → sensor probe IDs (`IMU/BMA456W`, `PPG ID = 0xA5`, `TOUCH ID = 0x58`, `NFC ID = 0x50`, `PMIC ID = 0xA0`, `TEMP1/2 ID = 0x50`) → `[thread_manager]thread manager start` (`0x40064`) → `sd_ble_enable()` (`0x7D693`) → FDS/pm init logs → `[RING]proto_port_init initialized` (`0x86BAC`) → `proto_register_ble_recv_callback registered` (`0x86E88`) → advertising/pairing. **[Confirmed/Proposal]**
- Running the original image as-is requires, besides the source image, MBR/SoftDevice (S140 v7-class, fwid 0x100) and bootloader/settings, or equivalent SVC/bootloader behavior. Remaining blockers are exact stock `BL_ADDR`/UICR values, bootloader image, FICR/OTP/calibration values, GH3X2X/BMA456/touch/temp/NFC/PMIC register and FIFO maps, and SoftDevice SMP/IRQ/event semantics.
