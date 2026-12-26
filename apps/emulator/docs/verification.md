# Verification record

Filled by `apps/emulator/scripts/verify.sh`, `cargo test --workspace`, and the GPUI capture verifier.

## Automated suite

```bash
pnpm install --frozen-lockfile
apps/emulator/scripts/verify.sh
# individual layers:
bash apps/emulator/scripts/with-linux-deps.sh cargo test --workspace -- --test-threads=1
pnpm build
pnpm --dir apps/emulator build
pnpm --dir apps/emulator typecheck
pnpm --dir apps/emulator test
pnpm --dir apps/emulator test:bun
```

`verify.sh` runs these steps. The steps that start a device run the original firmware, so it skips them without Renode.

- The Rust workspace tests. When Renode is available or `EVEN_REQUIRE_RENODE=1` is set, `verify.sh` calls `knowledge/tools/update/fetch_firmware.py ensure --device all` for the external cache, also ensures R1 2.5.1.0007, and exports `EVEN_REQUIRE_RENODE=1`. R1 sessions that name no version then boot 2.5.1.0007, because the newest cached release is the default. The G2 OTA tests also need the 2.4.1.4 bundle, which `fetch_firmware.py` does not provide, so [fetch it first](renode-g2.md#booting-the-previous-release). Every Renode test then executes against real firmware and fails when Renode, fetch, or hash verification fails. Without Renode it fetches no firmware and the firmware tests skip with an absent-cache message. Tests run with `--test-threads=1` to avoid parallel Renode contention. With `ODD_EMULATOR_WIRE_SCHEMA` set, the tests run with `--features full-schema-tests`. Without it, the tests that need the external schema are reported as ignored with that reason.
- CLI checks: `doctor` reports 6 bundled scenarios and the message count of the loaded schema, which is 16 for the bundled schema and 362 for the expanded external schema selected by `ODD_EMULATOR_WIRE_SCHEMA`. With Renode it also runs `features`, the `g2_evenhub_page` scenario and the G2 auth payload check.
- The workspace SDK packages (`pnpm build`), the Node bindings build, typecheck, Vitest and Bun Test. With Renode, the package self-import under Node and Bun.
- The GPUI build with the `driver` feature. With Renode and a display, `scripts/gpui-capture.sh` drives the workbench through the gpui-kit driver and saves 7 window screenshots (`device`, `device-zoom2`, `events`, `protocol-console`, `logs`, `inspector`, `scenarios`) on macOS or Linux; each is the app's own window, never the whole screen.
- `firmware inspect` of the cached G2 EVENOTA bundle (2.5.0.14, 6 components) and R1 init packet (firmware_size 619252).

## Scenario tests

`pnpm emulator:test --all` runs the six bundled scenarios against the firmware and exits 0
only when every check holds (about 10 minutes, mostly `r1_health_roundtrip`). The clicks in
`g2_boot_touch` and `g2_evenhub_page` are checked by the firmware's own touch log line, and
the 30 minutes in `r1_health_roundtrip` by the ring's own heart-rate log line.

The attended mode has been driven only by the gpui-kit driver and by
`cargo test -p even-emulator-gpui --test attended`, not by a person.

## Protocol vectors verified

- CRC16 CCITT-FALSE and MODBUS, CRC32 IEEE, and CRC-32C vectors, including `crc32c(&[b'A';64]) == 0x405C3FFE`.
- G2 AA frame payload `08 0c 10 4f 72 00` gives CRC `0xCC79` and wire bytes `79 CC`. Fragmentation of 231 B yields `[2, 229]`. Schema-driven protobuf preserves explicit zeros and unknown fields.
- G2 DevCfg auth protobuf `080410651a0408011004`. This test used an external schema; the bundled schema is a limited subset.
- R1 v2 frame encoding, init packet parsing and the DFU target state machine (`r1_frame` and `r1_dfu` tests).

## Executor evidence from the external firmware cache

Firmware binaries remain Even Realities property and are not committed or redistributed here. They are downloaded on demand from pinned official URLs after hash verification into `$HOME/.cache/odd-realities/firmware` (`EVEN_FIRMWARE_CACHE` or `EVEN_FIRMWARE_DIR` overrides). The emulator package stores, fetches, and bundles no firmware at runtime. Required Renode verification ensures the cache before tests; optional fixture tests skip with an explicit absent-cache message.

### G2 (Renode, 2.5.0.14 bundle)

Tests: `renode_g2`, `renode_g2_display`, `renode_g2_io`, `renode_g2_audio`, and the G2 part of `renode`.

- No firmware fault. EM9305 HCI init reaches `EM9305 reset status = 0`, `am_devices_em9305_init status:0x0, need_force_dfu:0`, and `BLE FW Ver: 4.4.2.0`. HCI Reset returns `04 0e 04 01 03 0c 00`; Read Local Version returns `04 0e 0c 01 01 10 00 09 00 00 09 59 00 00 00`.
- Shell `singleStart 1` starts the UI. Nema lists reach 305 and kicks 796. The display-buffer lock timeout is gone.
- Nema rasterization writes `fb_a4.bin` (82,944 bytes, 4,167 non-zero bytes, 23 unique byte values, SHA-256 `2e6245f6fbb1da8552b2f7d9d1efe85a5fdd028f08a728bcf3ebf7cb582e295d`), `drawbuf_l8.bin` (165,888 bytes), and `fb_panel.bin` (153,600 bytes). `frame_4bpp` equals the captured framebuffer; `frame_png` is a valid 576x288 PNG encoding the same pixels.
- MSPI0 CQ/DMA and hongshi a6n-g panel responses complete the display-buffer transfer. NVIC routes MSPI0 as IRQ20.
- CY8C4046 touch at IOM5/0x0C returns threshold ACK and `tp version:1.0.0.0`. Injected gestures toggle GPIO27 IRQ56, produce `REPORT enqueue` and `REPORT read` entries, and reach firmware `I/touch.ges ... slider:(0x04)SLIDER_EVENT_SINGLE`.
- `send_wire` phone AA frames round-trip over EM9305 IOM6 HCI and GATT 5450. DevCfg auth returns firmware notification `aa12a40801018000080410651a00d00d`. Non-AA payloads return explicit errors.
- GX8002 UART3 BUXX responder answers `DMICOpen` and `I2SOutputCtrl`. Firmware logs `DMICOpen success`, `I2SOutputCtrl success: ON`, and `codec mic state: 0x0001`.
- Injected 3,200-byte mono PCM16LE writes through I2S0 DMA into firmware buffers. The firmware decodes the sample bytes at `0x2035b788`, advances its packet counter at `0x20078d6c`, and logs `codec audio check pass`. PDM0 injection advances PDM completions and bytes_written.
- Codec UART3 capture and RX injection, IMU and ALS I2C register hooks, and shell `input`/`sinput` paths are verified.

### R1 (Renode, 2.5.0.0005 application.bin and application.dat)

Tests: `renode_r1`, `renode_r1_board`, `renode_r1_sensors`, `renode_r1_dfu`, `renode_r1_touch`, and the R1 part of `renode`.

- No firmware fault. Firmware logs `APP B210 START`, `proto_register_ble_recv_callback`, `proto_port_init`, `ble version`, `VER25005`, and device name `EVEN R1_*`.
- After CCCD subscription, firmware emits pairAuth ack `00a28e2f0364016434120300080d00632b00` and deviceStatus response `00a81c09d164016434120300011300784654020100000000` through `sd_ble_gatts_hvx`. `sd_ble_gatts_value_get` reads stored values.
- pairDelete reboots the ring with SYSRESETREQ: the application boots again from the boot snapshot, flash, RAM, and GPREGRET keep their contents, RESETREAS reads SREQ, ring time runs on, and the phone pairs again. A completed DFU boots the application it received, which answers pairAuth. A reset with `0xB1` in GPREGRET enters DFU mode. A boot that resets 4 times fails with a clear error instead of recursing. A flash page erase reaches the flash file for the whole page. The SAADC writes a reading on `TASKS_SAMPLE` and nothing on `TASKS_STOP`.
- SMP completes: firmware logs `PM_EVT_CONN_SEC_PARAMS_REQ`, `phone connect:PM_EVT_CONN_SEC_SUCCEEDED`, and `pair auth: security succeeded, report success`. SVC calls `0x7F` and `0x86` are observed.
- FE59 buttonless write `0x01` returns indication `200101` on handle `0x0F10`. Firmware logs preparation, disconnect, `DFU enter caller=6 reason=1`, and `Shutdown complete.`. Snapshot reports `r1.dfu.mode=bootloader`.
- The shipped package has no bootloader image, so after the shutdown the core sleeps in the stand-in MBR at `0x8`. The modeled Secure DFU transport validates shipped `application.dat`, transfers the first 240 B of `application.bin` with PRN and CRC, and completes a full small signed init plus 45 B firmware transfer with version `2.5.0.0006` and progress `1.0`.
- PMIC logs `Chip ID is right 0xA0` and `YHM2710_init success`. GH3X2X PPG logs `success ppg init` with status and FIFO injection. QMA6100 model counters record firmware chip ID reads and init writes, and no `acc fault` log appears.
- IQS7211E logs `IQS7211E_Init_finished` and `service_touch_open: source=3`. The touch runtime test injects 28 gesture frames and verifies IRQ entries, report reads, and firmware `PRESS`, `SINGLE_CLICK`, `DOUBLE_CLICK`, `LONG_PRESS`, `LONG_RELEASE`, `TAP_LONG_PRESS`, `SLIDER_UP`, and `SLIDER_DOWN` logs.
- Vital injection through modeled sensor paths produces firmware logs and health notifications for HR `0x48`, SpO2 `0x60`, and HRV `0x40`, plus temperature `30500`, steps `4321`, `wear_status:1`, and `sleep candidate wear=1`. HR, SpO2, and HRV use the firmware result-reader hook; `gh3_push` and `gxt_temp` counters cover the GH3X2X FIFO and GXT310X model paths.
- Run directories are private per-session temp dirs. Explicit `storage_dir` uses an OS-held advisory lock for the active session; a second concurrent session fails explicitly, and a crashed session releases the lock automatically. A session without firmware fails explicitly.
- Monitor-bound R1 inject strings validate hex and reject quotes, backslashes, and control characters. R1 SMP queues `SEC_INFO_REQUEST` on `0x7F` and completes `AUTH_STATUS`/`CONN_SEC_UPDATE` only on `0x86`. Notifications queue `HVN_TX_COMPLETE`; indications queue `HVC`. MSPI1 PIO completion sets the `0x18C0` status bits and raises IRQ21.

See `docs/renode-g2.md` and `docs/renode-r1.md` for commands, register details, and remaining boundaries.
