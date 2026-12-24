# Even R1 on Renode 1.17.1

## Release profiles verified on 2026-12-24

Set `EVEN_TEST_R1_VERSION=2.5.1.0007` or `2.5.0.0005` for the Rust boot and sensor tests. Use `EVEN_REQUIRE_RENODE=1` to require the runtime. Provision the matching [official image](../../../knowledge/docs/analysis/r1-251.md) first.

The new application loads at `0x27000`, with SP `0x2003A7D0` and reset vector `0x27489` (Thumb). The shim selects release-specific instruction and data addresses. The HRV callback moves from `0x72680` to `0x73FAC`. The sensor test supplies synthetic measurements to the hardware model and requires application-generated wire notifications for HR 72, SpO2 96 and HRV 64. This exercises serialization and event delivery. It cannot establish optical accuracy or the rate of spurious readings.

The DFU model accepts the original application and init packet, then runs the installed image and checks pairing after restart. Radio timing, vendor signature acceptance on hardware and the physical bootloader remain outside this model.

## Historical baseline for 2.5.0.0005

Board model: `apps/emulator/renode_assets/r1/` (loaded by the Rust `R1ExecutorAdapter` in `even-emulator-core::backend::renode::r1`).

Status (2026-12-17): the original shipped application boots to protocol and BLE readiness. The model verifies GATT value access, firmware SMP completion, FE59 buttonless entry to bootloader shutdown, GH3X2X PPG initialization and FIFO access, YHM2710 PMIC, QMA6100 accelerometer, IQS7211E touch startup and runtime gesture injection, GXT310X temperature, ST25DVxxKC NFC, and vital injection through modeled sensor paths that produces firmware health notifications. Secure DFU control, packet, CRC, PRN, and execute transitions are modeled on top of the production `DfuTarget` codec after firmware buttonless entry. The shipped package contains no MBR or bootloader image. A stand-in at `0x0` takes the firmware's SYSRESETREQ: after a DFU shutdown the core sleeps there and no bootloader code executes; any other reset restarts the application from the boot snapshot in the same Renode process, which reads the flash file again, carries RAM, GPREGRET, and GPREGRET2 over, adds SREQ to RESETREAS, and emits an R1 `dfu` `reboot` event with reason `system_reset`. A reset with the nRF5 bootloader's DFU start value (`0xB1`) in GPREGRET enters DFU mode with reason `firmware-gpregret` instead, without the shutdown log. A boot whose firmware resets the core 4 times before it settles fails with `R1 firmware reset 4 times during boot`. When the modelled bootloader executes the last object of a DFU, it boots the received application the same way, loaded over the application region, and every later firmware reset boots it too; its `reboot` event carries `booted: true`. An image whose vector table does not point into RAM and into the application region stays unbooted (`booted: false`). A session reset or a new start boots the configured application again by default. With explicit Renode storage (for example, `EVEN_EMULATOR_STORAGE`), a completed DFU that boots successfully stores its image and version together in `r1/installed-application.json`. Session resets and later sessions using that storage boot the installed image. The configured firmware files remain read-only inputs.

## Inputs and evidence

| Item | Value |
| --- | --- |
| `application.bin` | 619,252 B, load `0x27000`, SP `0x2003B6C8`, reset `0x27488`, SHA-256 `2cb544e05413dec300f1b6e490af722c7e68c9b308ba085dc6353b1344a7bc1c` |
| `application.dat` | 141 B signed DFU init packet: application_version 3, hardware_version 0x34, SD fwid 0x100, firmware_size 619252, fw_hash `1cbca744...52c`, signed |
| Flash | 1 MiB at `0x0`. Erased code reads `0xFF` (`ResetByte: 0xFF`). Storage `0xD1000..0x100000` uses `R1_FLASH_FILE`. |
| RAM | 256 KiB at `0x20000000` |
| Renode | 1.17.1 (config, `RENODE`, and PATH discovery) |
| Firmware discovery | `--r1-app`, `--r1-dat`, `$EVEN_R1_*`. Normal app execution loads `application.bin`. `application.dat` is optional DFU init-packet metadata for snapshots and `firmware inspect`; the default Renode app script does not load it. |

Board model files:

- `r1_nrf52840.repl`: Cortex-M4F, NVIC and SysTick, flash code and storage, RAM, FICR/UICR/NVMC, POWER/CLOCK, UART, TWIM/I2C, GPIOTE, SAADC, timers, RTC, PWM, NFCT, CCM, SoftDevice shim, and I2C target instances.
- `R1_Board.cs`: FICR/UICR, NVMC flash helpers, POWER/CLOCK, `R1_Rtc`, `R1_Twim`, `R1_Yhm2710`, TEMP/SAADC/NFCT/CCM/PWM, and GPIO shim hooks used by the firmware bit-banged I2C buses.
- `R1_Shim.cs`: SoftDevice and bootloader SVC shim, bootloader callable table, BLE event queue and IRQ22, GATT write/hvx/value store, bit-banged modeled I2C devices (GXT310X0/X2 at `0x48`/`0x4A`, ST25DVxxKC at `0x57`, GH3X2X PPG at `0x14`), sensor and vital injection commands, firmware log hooks, and Secure DFU transport.

## Verified firmware behavior

1. **Erased flash handshake:** flash `0xFF8` reads `0xFFFFFFFF`, so the stock application reads `BL_ADDR` correctly and boots directly through the `svc 0x13` vector-base switch.
2. **SoftDevice contract:** `0x10` SoftDevice enable configures IRQ22, `0x13` vector base, `0x00` bootloader handshake, `0x60` BLE enable, `0x7C` device name, `0x4B` and `0x61` event get, `0x28` and `0x29` flash erase and write with SoftDevice event id 2, `0xA8` and `0xAA` GATT service and characteristic registration, `0xAC` and `0xB0` value set, `0xAD` value get, and `0xAE` hvx with the S140 layout (`handle@0`, `type@2`, `offset@4`, `p_len@8`, `p_data@12`). Notifications queue `BLE_GATTS_EVT_HVN_TX_COMPLETE` so firmware TX queues release. Indications (`type == 2`) queue only `BLE_GATTS_EVT_HVC`.
3. **BLE event delivery:** GAP connected `0x10`, GATTS write `0x50`, and advertising timeout `0x1C` events pend IRQ22 so the firmware SWI2 handler polls `svc 0x61`.
4. **Firmware logs:** hooks at `0x96AD0`, `0x979F4`, and `0x418A0` append to `sysbus.shim DrainLogs`. The adapter emits them as `r1` log events.
5. **CCCD and notifications:** `InjectSubscribe 0 0x0013` sets CCCD `0x0043=0100`. Firmware logs `p_client->is_eus_notification_enabled = 1`. The firmware emits these notifications:
   - pairAuth ack: `00a28e2f0364016434120300080d00632b00`
   - deviceStatus response: `00a81c09d164016434120300011300784654020100000000`
6. **SMP security completion:** after pairAuth, firmware logs `pair auth: wait PM_EVT_CONN_SEC_SUCCEEDED` and `PM_EVT_CONN_SEC_PARAMS_REQ`. SVC `0x7F` (`sd_ble_gap_sec_params_reply`) queues `SEC_INFO_REQUEST`; SVC `0x86` (`sd_ble_gap_sec_info_reply`) queues successful `AUTH_STATUS` and `CONN_SEC_UPDATE`. Firmware 2.5.0.0005 reads `sec_mode` at event byte 8; placing it at byte 6 causes firmware encryption error `0x1006`. Firmware then logs `phone connect:PM_EVT_CONN_SEC_SUCCEEDED` and `pair auth: security succeeded, report success`. No `Connection security failed` or `error_src: REMOTE` log remains.
7. **FE59 buttonless entry:** writing `0x01` returns firmware indication `200101` on handle `0x0F10`. Firmware logs `Device is preparing to enter bootloader mode.`, `Disconnected 1 links.`, `Device will enter bootloader mode.`, `[power] DFU enter caller=6 reason=1`, and `Shutdown complete.`. Snapshot reports `r1.dfu.mode=bootloader`, `active=true`, and `firmware_entered_bootloader=true`.
8. **Secure DFU transport:** after firmware buttonless entry, the shim models the bootloader transport with `r1::dfu::DfuTarget`. Shipped `application.dat` passes `SELECT(1)`, `CREATE(1)`, packet transfer, `CALC_CRC`, and `EXECUTE`. The shipped `application.bin` first 240 B transfers in 12 packets with a PRN receipt on packet 12 and matching CRC. A full small signed init plus 45 B firmware transfer completes with version `2.5.0.0006`, progress `1.0`, and a reboot event.
9. **PMIC:** `R1_Yhm2710` answers `device_stacmd` with chip ID `0xA0`. Firmware logs `Chip ID is right 0xA0` and `YHM2710_init success`. The firmware reads the battery from SAADC CH0 (AIN5, 12 bit, 1.749 mV per code). On each `TASKS_SAMPLE`, `R1_Saadc` writes `BatteryCode` (2350 by default, 4.11 V) to the next `RESULT.PTR` (`0x62C`) slot; `TASKS_STOP` only raises `EVENTS_STOPPED`. The firmware turns the default into an 84 % battery (`0x54` in the deviceStatus response). P1.01 is the charger's active-low status line and idles high; low, with charger state `0xC0` in PMIC register 6, means charging. Below 3350 mV the firmware logs `battery voltage low` and powers the ring off after ten readings, about 60 s after boot.
10. **GH3X2X PPG:** the model at bit-banged address `0x14` returns `0xAA` at `0x0036` and `0x55` at `0x0037`, serves status and FIFO registers `0x0508..0x050B`, and accepts FIFO injection. Firmware logs `success ppg init`. No `failed ppg init` log remains.
11. **Accelerometer:** QMA6100 at TWIM1 `0x12` returns chip ID `0x90` at `0x00` and handles `0x11` and `0x33` writes and reads. The model counters in `snapshot().r1.executor.shim.qma` record firmware chip ID reads and init writes, and no `acc fault` log appears.
12. **Touch and temperature/NFC:** IQS7211E at TWIM0 `0x56` returns chip ID `0x58`, answers status and report registers through `0x10F`, and drives P0.17 LATCH and GPIOTE `EVENTS_PORT` IRQ6. Firmware reaches `IQS7211E_Init_finished` and `service_touch_open: source=3`. Injected tap, double, triple, long, tap-long, swipe, press, and release gestures produce firmware `PRESS`, `SINGLE_CLICK`, `DOUBLE_CLICK`, `LONG_PRESS`, `LONG_RELEASE`, `TAP_LONG_PRESS`, `SLIDER_UP`, and `SLIDER_DOWN` logs; triple tap yields three distinct single clicks. GXT310X0/X2 at `0x48`/`0x4A` return ID `0x50`, clearing temperature probe errors. ST25DVxxKC at `0x57` returns ID `0x50` and logs `nfc_st25dvxxkc_init success`.
13. **Vital injection:** the adapter maps `set_hr`, `set_spo2`, `set_hrv`, `set_temp`, `set_steps`, `wear`, `sleep_start`, and `sleep_end` to modeled sensor and firmware-action paths. HR, SpO2, and HRV use the firmware result-reader hook at `0x84D80`. Temperature, steps, wear, and sleep use modeled GXT310X, activity, wear, and firmware sleep hooks. Firmware emits health notifications for HR (module 2 cmd 1, payload `0x48`), SpO2 (module 2 cmd 2, payload `0x60`), and HRV (module 2 cmd 4, payload `0x40`) and logs `HRV_QUEUED ... rmssd:64`, `TEMP ... min0=30500`, `steps:4321`, `wear_status:1`, and `sleep candidate wear=1`. `gh3_push` queues GH3X2X FIFO words and `gxt_temp` updates the GXT310X model, both observable in snapshot counters.
    `battery {"percent"}` sets the cell voltage and `charging {"charging"}` sets the charger. The firmware applies its own rules to both:
    - Off the charger, it samples every 30 s and averages eight readings twice, so the level reaches a new value in about eight minutes. It ignores a rise unless the new level is above 94 %.
    - On the charger, it counts the level up by time, about 1 % every 60 to 90 seconds, and does not follow a lower voltage. When the level stays the same for two minutes while the voltage rises by 35 mV, it logs `battery v2 stuck recover` and takes the level from the voltage.
    - The charger state settles after 10 to 30 s (`charge report settled: 2` on, `1` off). The second byte of the deviceStatus payload is then 1 while charging and 2 otherwise.
    - A firmware restart keeps the injected values. A session reset clears them.
14. **Wall-clock stability:** `R1_Cpu` runs on after an address hook. Renode's `CortexM` ends the time slice at each hook, which hands control between two host threads. The firmware passes thousands of hooks in a few milliseconds, and with every host core busy 50 ms of ring time took more than three minutes. The bit-bang hook returns directly to LR on non-read edge handling (`PC = LR`) with cached pin selectors. Firmware advances without Renode wall-clock stalls.
15. **Idle:** the FreeRTOS tickless idle calls `sd_app_evt_wait` (SVC `0x41` at `0x9AC16`). The shim continues it in the firmware's own no-SoftDevice branch at `0x9AC20` (WFE until an NVIC interrupt is pending), the way the SoftDevice sleeps, instead of returning at once. The ring then executes about 0.1 M instructions per device second instead of the full 64 MIPS, and with `emulation SetAdvanceImmediately true` idle time costs no host time: 5 s of ring time takes about 0.3 s instead of 57 s.
16. **RTC:** `R1_Rtc` raises TICK, OVRFLW, and COMPARE from one counter. The FreeRTOS tick handler steps `COUNTER - tick count` modulo 2^24, so TICK must never outrun COUNTER. With Renode's `NRF52840_RTC` it did: the ring stopped reading writes about 30 s after boot in some runs, reset itself at 512 s after it had gone on its charger, and its wall clock stayed at 0.

## Tests

```bash
python3 knowledge/tools/update/fetch_firmware.py ensure --device r1
EVEN_REQUIRE_RENODE=1 cargo test -p even-emulator-core \
  --test renode --test renode_r1 --test renode_r1_sensors --test renode_r1_dfu --test renode_r1_touch --test renode_sensors \
  -- --nocapture
```

The tests read `$HOME/.cache/odd-realities/firmware/r1/2.5.0.0005/application.bin` and `application.dat`. Set `EVEN_FIRMWARE_CACHE` or `EVEN_FIRMWARE_DIR` to change the cache root. Firmware binaries remain Even Realities property and are not committed or redistributed here; the downloader fetches them from pinned official URLs after hash verification. Optional tests skip with an explicit absent-cache message when Renode or the cached fixture is missing. With `EVEN_REQUIRE_RENODE=1`, fixture discovery calls the downloader ensure and fails clearly on fetch, hash, or missing-Renode errors.

## Renode capabilities

- `ble: true` for verified GATT notifications, value access, SMP completion, and FE59 buttonless entry.
- `dfu: true` for the verified firmware buttonless entry and the modeled Secure DFU transport.
- `sensors: true` and `storage: true` for the modeled sensor stack, vital injection, and flash backing.
- `touch: true` for the verified IQS7211E runtime report path and gesture injection.
- `display`, `imu`, `als`, `mic`, and `ota` depend on the active device set. R1 has no lens display. OTA image transfer report over the phone radio is not verified end to end.

## Remaining boundaries

- **No bootloader image in the shipped package:** after `[RING]Shutdown complete.`, the firmware resets into the stand-in MBR at `0x8`, where the core sleeps. The shim models bootloader Secure DFU transport with the production codec, but no original bootloader code, SoftDevice bootloader event, or hardware signature verification runs. Supplying an official bootloader image would allow real bootloader execution.
- **Vital injection path:** HR, SpO2, and HRV injection hooks firmware sensor result readers at `0x84D80` instead of pushing samples through the GH3X2X FIFO. `gh3_push` models FIFO word injection separately, and firmware output is verified through firmware-generated health notification frames.
- **Temperature log signedness:** firmware formats `temp0` and `temp2` as signed shorts, so values above 32767 mC appear negative in that single log line while `min` and `max` show the positive value. This is firmware behavior.
