# Feature map

The emulator runs the original firmware on Renode. A phone reaches it through the same wire boundary it uses on hardware, and accepts raw wire traffic. A separately supplied schema is needed for the full generic G2 message catalog. The embedded schema supports a limited independently documented subset. What answers is what the firmware implements.

Each device reports hardware boundary coverage in `capabilities` and `executor`. See [`docs/executor.md`](executor.md), [`docs/renode-g2.md`](renode-g2.md), and [`docs/renode-r1.md`](renode-r1.md) for verified firmware execution and remaining boundaries.

## Firmware support

| Operation | Behaviour |
|---|---|
| R1 binding in Example | Firmware pairAuth establishes the modeled bond for Example. Binding uses both synthetic lens addresses and requires a firmware acknowledgement. OS bonding stays skipped. |
| G2 audio | [Dual firmware](renode-g2.md#optional-dual-firmware) exposes left ATT notifications on `6450/6402`. The transport test checks payload integrity, not decoded sound quality. |
| G2 update | The [original bootloader test](renode-g2.md#verify-an-install-and-a-cold-boot) transfers six components to each lens, installs the main application in place from 2.4.1.4 to 2.5.0.14 and verifies reset and cold boot. Enable the [dual OTA bridge](renode-g2.md#dual-ota-bridge) for per-lens OTA and automatic reset. |
| Charging case | Insertion sends a UART2 poll and the G2 firmware replies. Removal clears the modeled docked state. |
| R1 update | Firmware enters DFU, then a modeled bootloader handles transfer. With explicit storage, a successfully booted image [persists across sessions](renode-r1.md). |

Clients use the [GATT bridge](gatt-bridge.md). Writes must fit ATT MTU minus three bytes. Notifications arrive whole by default. Enable `--strict-notification-mtu` to drop oversized notifications. The bridge does not verify physical radio behavior.

### G2 case lifecycle

`case_insert` accepts integer `soc` (0 to 100), boolean `charging`, and integer `lid_status` (0 or 1). Use `case_remove` with an empty object. Snapshots expose numeric `g2.case.in_case`. It is 1 after insertion and 0 after removal or reset. Repeated commands leave the state as it is and emit no additional `case` transition event. Insertion payloads are validated even on a repeat.

Run the [case lifecycle scenario](../scenarios/g2_case_lifecycle.json) from the repository root. It uses the configured G2 firmware bundle.

```sh
apps/emulator/bin/even-emu run --scenario-name g2_case_lifecycle
```

The run ends with `g2.case.in_case` set to 0 and one `inserted` and one `removed` event on the `case` channel. The `charging` field describes the case status. The [power scenario](renode-g2.md#modeled-case-contacts-and-charge) models both contacts, depletion and right-lens charging.

## G2

| Feature | Wire path | Emulator surface |
|---|---|---|
| Auth, pipe role, ring connect/unpair, disconnect, time sync, heartbeat config/report, quick restart, factory restore, command exception | SID `0x80` DevCfg commands 4,5,6,7,8,9,10,13,14,15,128,129,130,131,132 | `g2_message` with `DevCfgDataPackage`; UI G2 presets |
| Brightness, head-up, wear detection, silent mode, app page, universe units, gestures, dominant hand, shortcuts, setting report | SID `0x09` G2Setting | `G2SettingPackage`; UI settings report preset |
| EvenHub page create/rebuild/text/image/audio/IMU/menu/shutdown/heartbeat/events/private/system | SID `0xE0` evenhub_main_msg_ctx Cmd 0..23 | Schema console; UI EvenHub text preset; the firmware renders the page to its 576×288 framebuffer |
| EvenAI wake/VAD/ask/analyse/reply/skills/prompt/event/heartbeat/config/home/agents/history | SID `0x07` EvenAIDataPackage | `evenai_wake` input; UI EvenAI preset; generic schema console |
| Notifications, whitelist control/check, Android notification upload | SID `0x04` + EFS `0xAA` file type 1 | UI Notify test; `NotificationDataPackage`; EFS START/C5 |
| File service whitelist/notification/export/cancel | SID `0xC4..0xC7` raw EFS | `g2.ota` EFS builders; generic `send_wire` |
| Dashboard, DashboardExt widget layout upload | SID `0x01`, `0x1F` | Schema console |
| Menu, Quicklist, Translate, Teleprompt, Navigation, Transcribe, Conversate, Note, SyncInfo, Logger, Tracepoint, AudioReport, ModuleConfig, Terminal, Onboarding, GlassesCase, RingRelay | SIDs `0x03,0x0C,0x05,0x06,0x08,0x0A,0x0B,0x12,0x0D,0x0F,0x11,0x13,0x20,0x30,0x10,0x81,0x91` | Generic schema/raw console; UI feature catalog lists all |
| EVENOTA BLE OTA (BEGIN/FILE_CHECK/BLOCK/END, 4096 B blocks, update flag/reset) | SIDs `0xC0..0xC3`, SID `0x80` heartbeat | `g2.ota` codecs; `send_wire`; `firmware inspect` verifies a supplied bundle |
| Microphone LC3 stream + audio control | L lens GATT `6450/6402`, EvenHub AudioCtr | `inject` mic gain/audio; dual firmware emits L-lens frames; headed UI mic control |
| Hey Even local wake | GX8002 UART BUXX / codec | `inject kind=hey_even` records a codec keyword detection and pulses GPIO29, and the firmware runs its own wake path to EvenAI CTRL `WAKE_UP` |
| Touch, touchpad gestures, button, IMU head-up/down, ALS, battery, charging, charging case, R1 relay | GPIO/I2C/UART/BLE hardware boundaries | UI touchpad and gesture buttons, case lid, mic gain; `inject` for touch, input events, IMU/ALS I2C registers and the case. IMU pitch, head gestures, ALS lux, battery and charging have no injection hook yet |
| Display | Nema GPU / 576×288 4bpp | The original firmware UI, started by a touchpad double click, submits Nema command lists rasterized into the real 576×288 4bpp framebuffer; the headed canvas and `/api/frame.png`, `/api/frame.4bpp` return the captured framebuffer with capture metadata |

## R1

| Feature | Wire path | Emulator surface |
|---|---|---|
| GATT service `BAE80001`, write `BAE80012`, notify `BAE80013`, SMP bonding | BLE | `r1_send`; UI R1 panel |
| Pair auth, device status/info, wear, user, time sync, touch status/switch, advStart/linkToGlasses, get/set algoKey, health/system settings, SN, nvRecover, power, pairDelete, deleteRingInfo, heartbeat | system module | UI R1 send form; `r1_send` |
| HR, SpO2, HRV, temperature, activity, sleep, vivo, daily/point/all-day/period data, test open/close, force awake, report enable | health module | UI vitals/sleep buttons; `inject` kinds `set_hr`, `set_spo2`, `set_hrv`, `set_temp`, `set_steps`, `sleep_start`, `sleep_end`, `wear` |
| sportState (stock only command) | sport module | `r1_send module=sportState`; UI R1 send form |
| Sensors: GH3X2X PPG, BMA456/LIS2DOC/QMA6100, IQS7211E touch, GXT310X temp, ST25DV NFC, PMIC/ADC | I2C/GPIO/ADC | UI R1 controls; `inject`; Renode board peripheral models |
| Storage: NVMC, FAL 7 partitions, FDS 3 pages, pKey slots | internal flash | Renode flash backing file; `firmware`/storage docs |
| Nordic Secure DFU (init packet, firmware, FE59/buttonless, CRC/PRN) | DFU | `r1.dfu` codecs; UI DFU button; `inject dfu_mode`; `firmware inspect` on `.dat` |

## Coverage

The original firmware image runs unmodified. Verified boundaries include G2 Nema rasterization and panel capture, CY8C4046 touch, EM9305 HCI/GATT phone AA round trips with legacy SMP encryption, GX8002 codec with I2S0/PDM0 mic capture, IMU/ALS I2C hooks, and R1 GATT notifications, SMP security completion, FE59 buttonless entry with modeled Secure DFU transport, PPG/accel/PMIC/touch/temp/NFC devices, and vital injection through modeled sensor paths. Remaining boundaries are listed in `docs/renode-g2.md` and `docs/renode-r1.md`.
