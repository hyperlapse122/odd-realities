# Firmware execution verification checkpoints and fixed vectors

This document collects the boot logs, initial state/storage values, protocol I/O vectors, rejection/failure conditions, and remaining blockers to check when running and verifying the G2 2.5.0.14/R1 2.5.0.0005 original binaries without modification. Detailed evidence is in each document: [g2-runtime.md](g2-runtime.md), [g2-protocol-services.md](g2-protocol-services.md), [g2-ota-security.md](g2-ota-security.md), [r1-runtime.md](r1-runtime.md), [r1-protocol-handlers.md](r1-protocol-handlers.md).

- Evidence levels: **[Confirmed]** verified by binary/strings/hash/computation; **[Needs verification]** requires a physical device/capture or original image; **[Proposal]** chosen verification input/initial value.
- Addresses: G2 main `0x438000`/boot `0x410000`; R1 base `0x27000`.

## 1. Image and initial storage state

### 1.1 G2
- Bootloader `0x410000`, main `0x438000`, update flag `0x7FE000` 32B `ota flag` record (`0x55555555` pending / `0xFFFFFFFF` clear). External NOR 32MB MX25U25643G on MSPI1 XIP `0x80000000`; littlefs `/ota`,`/user`,`/log`,`/configure`,`/firmware`; FlashDB KV/NV (`01PEkvdb`/`kvdb`/`nvdb` magic).
- Normal boot initial state: no update flag, littlefs mounts successfully (or the intended initial image), `boot_count` file exists/increments, `/user/notify_whitelist.json` and `/configure/dashboard_ext.proto` are absent or valid fixtures; FlashDB KV initial values restore system language/dashboard auto-close (`0xFF55` not auto close)/menu/onboarding/ALS/ring settings. **[Confirmed/Proposal]**
- GX8002 codec FW1/FW2, touch, box, and EM9305 images/registers require separate core/device models. EM9305 record targets `0x300000/0x300400/0x302000/0x302400`, data starts at `0x7C`. **[Confirmed]**

### 1.2 R1
- `BL_ADDR` = flash `0xFF8` (if not 0xFFFFFFFF) or UICR `0x10001014`; if none, fatal with `No bootloader was found`. Requires `BL_ADDR > 0xBE2F4`; plausible stock `0xF8000` is **[Proposal]**.
- FAL `device_flash` = `[BL_ADDR-0x24000, BL_ADDR)`, 7-partition table `0xB4520`:

| Partition | offset | length |
|---|---:|---:|
| `kv.bin` (magic `01PEkv.bin`) | `0x00000` | `0x02000` |
| `health.db` | `0x02000` | `0x06000` |
| `sleep.db` | `0x08000` | `0x02000` |
| `pKey.bin` | `0x0A000` | `0x01000` |
| `reserve` | `0x0B000` | `0x03000` |
| `ep.bin` | `0x0E000` | `0x04000` |
| `log.bin` | `0x12000` | `0x12000` |

- FDS = `[BL_ADDR-0x27000, BL_ADDR-0x24000)` 3 pages (12KB), NVMC/fstorage. An empty FDS fixture goes through `[RING][pm] erase FDS area ... reboot` then AIRCR (`0xE000ED0C=0x05FA0004`) reset path; a valid fixture passes `[RING][pm] FDS pages: data=... swap=... erasable=... bad=... -> no_pages=... no_swap=...` and `pm_init`. **[Confirmed/Proposal]**
- SRAM: SoftDevice `[0x20000000,0x200064A8)`, app base `0x200064A8`; if SoftDevice RAM is insufficient, `Insufficient RAM allocated for the SoftDevice`. app MSP `0x2003B6C8`. **[Confirmed]**
- `pKey.bin` (`device_flash+0xA000`) normal storage: 8B header `{u32 len=0x40, u32 crc32c}`@`0xA000`, 64B key@`0xA008–0xA047`; CRC-32C (poly `0x1EDC6F41`, init 0, no XOR). 64×`'A'`→`0x405C3FFE`, bytes 0..63→`0xCF41BC26`, `"123456789"`→`0xC052A8C8`. **[Confirmed]**
- Without initial FAL/FDS/KV/health/sleep DB images, format/erase/CRC failure logs may appear; the exact initial format/littlefs creation logic is **[Needs verification]**. **[Proposal]**

## 2. Boot checkpoints

### 2.1 G2
- Bootloader: `Nor flash mSPI interface initialized.` → `boot_count: %d` → `>>> Even Bootloader start <<<` → `otaFlag = 0x%x` (log order is approximate) → no-update `DO NOT need updata firmware, GO TO APP` → `APP jumpaddr app(0x438000) = 0x608c0f` (or update `need updata firmware`→`crcCheck`/`calc CRC`→`flash write verify ok.`→`updata firmware success SP = 0x2007fb00`→jump; failure `Bootloader ota fail, system reset!!!`). **[Confirmed]**
- Main: `Startup reason: CM55 SW reset` → `[mainThread]>>> SYSTEM BOOT START <<<` → `Git Describe Full:[master:v2.5.0.14-0-gcbe7cec193aa].` → `Software Version:[2.5.0.14],Build time:[...]` → `[task.manager]software version: V2.5.0.14` → task init logs `[DEV_ThreadInit]`/`[DISP_ThreadInit]`/`[HUB_ThreadInit]`/`[thread.audio]`/`[thread.input]` → littlefs/FlashDB init → EM9305 reset/header → codec/touch version/display/ALS/IMU/PMIC probe. **[Confirmed/Proposal]**
- Distinguish paths where peripheral initialization failure can still allow boot from fatal paths (for example NOR/littlefs failure → format/reset log; no EM9305/codec/display response → retry/timeout). Some exact timeout/retry orders are **[Needs verification]**. **[Confirmed/Unconfirmed]**
- After OTA main success: END `(C0,3,8)` response, `(C0,4,9)` + update flag `0x55555555`, reset → bootloader update path → app `Startup reason: CM55 SW reset`. **[Confirmed/App contract]**

### 2.2 R1
- Order: version log (`2.5.0.0005`, `603MV1.9.3`, `product/B210/app/_build/B210_Application`) → bootloader vector-table logs `Setting vector table to bootloader: 0x%08x`/`Setting vector table to main app: 0x27000` → board probes (ID logs or init failure logs) → `[thread_manager]thread manager start` (`0x40064`) → `sd_ble_enable()` (`0x7D693`) → FDS/pm logs → `[RING]proto_port_init initialized` (`0x86BAC`) → `proto_register_ble_recv_callback registered` (`0x86E88`) → advertising/pairing. **[Confirmed/Proposal]**
- Bootloader handshake: `0x5AB90` expects a callable table at `0x20033564` and calls `SVC #0`; return 0 restores the `0x27000` vector table. Failure 0xF/`No bootloader was found`/`FDS area ...` logs are used to identify blocker causes. **[Confirmed]**
- Sensor probe logs/IDs: `PPG ID = 0xA5`, `TOUCH ID = 0x58`, `NFC ID = 0x50`, `PMIC ID = 0xA0`, `TEMP1/TEMP2 ID = 0x50`, BMA456/LIS2DOC/QMA6100 init/FIFO logs, GH3X2X init/start/stop logs. **[Confirmed]**

## 3. Protocol and handler checkpoints and vectors

### 3.1 R1 fixed vectors
CRC32C = poly `0x1EDC6F41`, init 0, no XOR (`"123456789"`→`0xC052A8C8`); CRC16 = poly `0xA001`, init `0xFFFF` (`"123456789"`→`0x4B37`); outer = `[00][crc32c LE 4][model]`. **[Confirmed]**

- deviceStatus GET serial `0x1234`, status `0x00`, cmd0/sub1:
  - model `64 01 64 34 12 00 00 01 0c 00 8b 5e` (CRC16 `0x5E8B`); outer `00 56 5c 87 ff 64 01 64 34 12 00 00 01 0c 00 8b 5e`.
  - Expected response notification payload `[01 01 01 00 00 00 00]`: model `64 01 64 34 12 03 00 01 13 00 7d 70 01 01 01 00 00 00 00` (CRC16 `0x707D`, outer CRC32C LE `a0 e0 2a 08`).
- healthSettingsStatus GET (sub `0x0E`): model `64 01 64 02 00 00 00 0e 0c 00 20 2b`; outer `00 53 d8 aa 05 64 01 64 02 00 00 00 0e 0c 00 20 2b`; response (time `0x11223344`, enable1) model `64 01 64 02 00 03 00 0e 18 00 e5 98 44 33 22 11 01 00 00 00 00 00 00 00` (CRC16 `0x98E5`).
- systemSettingsStatus GET response (dcdc=1): model `64 01 64 02 00 03 00 0f 18 00 05 40 00 00 00 00 00 01 00 00 00 00 00 00` (CRC16 `0x4005`).
- getAlgoKeyStatus stock response: model `64 01 64 02 00 03 00 0b 25 00 f7 c7` + 25 zero bytes (CRC16 `0xC7F7`).
- setAlgoKey request status `0x02` sub `0x0C` model length `13+len` → ACK `64 01 64 <serial> 03 00 0c 0c 00 <crc16>`, event `0x2004` `[len][key bytes]`.
- deleteRingInfo SET payload `[02]` → ACK sub `0x84` status `0x03` serial echo with no payload, event `0x2007` `[02]`; queue full/status error is `0x07`.
- health handlers: test-open/close/vivo and force-awake require status `0x02`, daily/point/measure require status `0x00`; HRV measure sub3 is a no-op; temperature cmd3/sport cmd7/8 give no response; report enable `cmd 0x7F/sub 1` has no ACK and writes RAM `0x20006844`; sportState cmd9/sub0 returns GET response and SET error 3.
- sleep settlement: TST=29 tick→`discarded short sleep (TST<15min)`, TST=30 tick→pass (≥900s); rejects `TST=0`/short session/no living confirmation; on success `sleep report queued` + `sleep.db` storage + notify log `0x914E8`/failure `0x91484`; payload builder `[0]=1/2,[1]=eff,[2]=0,[3]=end_reason,[4..7]=% 4 total 100,[8..9]=body_temp 0.01°C,[10..11]=timezone,[12..19]=start/end unix s,[20..29]=total/wake/rem/light/deep s,[30..31]=stageCount`, stages +0x20.

### 3.2 R1 failure/mismatch checks
- Outer CRC: firmware CRC-32C LE vs official app IEEE CRC-32 BE. `RingProtocol.toFirmwareVariant` converts a frame at the R1 write boundary. Feeding an unconverted frame correctly hits the CRC mismatch error path; determine which one is on the wire with an actual hardware capture, **[Needs verification]**. **[Confirmed/ISSUES]**
- Inbound model CRC16/declared length not verified: frames with tampered CRC16/declared length pass the parser, and handlers read payload using the declared length; short payloads risk out-of-bounds reads. **[Confirmed]**
- `getAlgoKeyStatus` returns only `status=0` + empty UUID (25 zero bytes), and `setAlgoKey` sends a success ACK before length validation and stores only 64B in the async worker; the `previousData` slot path is dead due to the stub. **[Confirmed]**
- `linkToGlasses` binds only in RAM (no flash write found), `pairDelete` is ACK→100ms→event `0x8000`, and factory reset confirms only the FDS/log erase path (pKey.bin erase not confirmed). **[Confirmed/Unconfirmed]**

### 3.3 G2 checkpoints/vectors
- AA CRC16: `"123456789"`→`0x29B1`, `08 0c 10 4f 72 00`→`0xCC79`; verify single/multi fragment reassembly, duplicates/order/4-slot/1500ms retry. **[Confirmed]**
- DevCfg: cmd4 AUTH immediate result0+~200ms secAuth notification; cmd5 role; cmd11/12 no response; unknown→cmd10 result8; cmd14 30s heartbeat timer; cmd128 time sync; cmd129 stub; cmd130/131 cfg; cmd15/13 restart/reset. G2Setting ignores duplicate magic/report field4/set ack field6/non-master notify drop. **[Confirmed]**
- EVENOTA: 6 hashes/TOC/custom CRC-32C; rejects a 1-bit flip in payload `0x140`; rejects corrupt box word sum/header/contiguity; OTA main END `(3,8)`→`(4,9)`+flag `0x55555555`; bad C1 CRC16 records nothing to the file; write error status6 restarts the component; END CRC error status7 deletes the file; watchdog stale abort. **[Confirmed/App contract]**
- EFS/ESDK: 93B START+C5+result→`[0,0]`,`[1,0]`,`[2,0]` (custom CRC-32C); ESDK public key `0x79B628`, domain `"enterprise-sdk-license-v1\0"`, message `prefix||BE32(app_id_len)||app_id||BE32(14)||SN14`, status 0/1/2/3/4/5/6, selftest pubkey/sig @`0x79B648`/`0x7303AC`. **[Confirmed]**
- EvenHub/EFS/notification/DashboardExt services use the request/response/log checkpoints in [g2-protocol-services.md](g2-protocol-services.md). **[Confirmed]**

## 4. Determinism and state preservation conditions

- Virtual time must advance in the same order through FreeRTOS tick/SysTick/STIMER/TIMER/RTC1/RTC2, WSF timer, DevCfg heartbeat 30s/15s, EvenHub 5s, AA 1500ms, Heartbeat 100/200/2000ms, R1 event queue/ACK 9999ms, delay (100/2000ms), and sleep 30s tick. Do not use host wall-clock or scheduler jitter. **[Proposal]**
- BLE TX/RX ordering: G2 has separate RX/TX threads (`ble_msgrx`/`ble_msgtx`/`ble_wsf`), and responses go out as notifications through the service queue, so do not assume an immediate synchronous response to injection. R1 follows BLE event 3→pb.tran→Thread_MsgRxFromBle→event queue→handler→send callback→SoftDevice notify. **[Confirmed]**
- Storage persists across reset: G2 update flag/NOR, LittleFS, FlashDB KV/NV; R1 FAL/FDS/KV blob/pKey/health/sleep DB. The model must cover G2 bootloader flag/`boot_count` and R1 AIRCR/NVIC reset plus the completion order of pending save/defer (ota save/DFU) on reset. **[Confirmed/Proposal]**
- With the same seed/input, log string order, serialized RAM/flash, BLE ACK/notify byte sequences, and sensor FIFO consumption must be identical. Provide fixed seeds/fixtures for RNG/OTP SN/MAC/calibration. **[Proposal]**

## 5. Remaining uncertainties and blockers

- **G2**: no NVM-SBL `0x400000–0x40FFFF`/boot ROM `0x02000000` dump; exact Apollo510B peripheral register/MMIO map (requires HAL boundary model); GX8002 CK804/gxNPU V200/keyword models, EM9305, touch PSoC, box STM32G0 cores/firmware; BLE PHY/radio/pin mux/schematics; CryptoCell/OTP SN; external NOR initial littlefs/FlashDB images; G2 service `0x0A` absence/extra table IDs/EFS CRC mismatch/initial LVGL-display timing.
- **R1**: no MBR/SoftDevice (S140 v7-class fwid 0x100)/bootloader/settings images; exact stock `BL_ADDR`/UICR; full SoftDevice SVC table (some of about 150 SVCs Unconfirmed), SMP/user callbacks/IRQ22 contract; FICR/OTP/calibration; GH3X2X/BMA456/LIS2DOC/QMA6100/touch/temp/NFC/PMIC registers/FIFO/interrupts; sleep `[2]` score writer/`FUN_8A9F4` stage encoding/[0] enum, internal health clear DB, report-enable/health-enable event consumers; physical device confirmation of the outer CRC mismatch and app/firmware status gate mismatch.
- **Common**: no physical device BLE capture/hardware validation, `hardwareValidated:false`, and R1 `.dat` signature/hash verification cannot be confirmed without the bootloader. Update the items above in [open-questions.md](../reference/open-questions.md) and [evidence-and-confidence.md](../analysis/evidence-and-confidence.md) when new dumps or captures become available.
