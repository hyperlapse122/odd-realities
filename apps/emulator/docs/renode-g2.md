# Even G2 2.5.0.14 on Renode 1.17.1

Board model: `apps/emulator/renode_assets/g2/` (loaded by the Rust `G2ExecutorAdapter` in `even-emulator-core::backend::renode::g2`).

Status (2026-12-17): the original shipped firmware boots without fault, completes EM9305 BLE initialization, starts the UI through the firmware shell, and rasterizes Nema command lists into the real 576x288 4bpp framebuffer. The MSPI0 CQ/DMA and hongshi a6n-g panel path completes the display-buffer lock and transfer. The model also verifies CY8C4046 touch reports over GPIO27 IRQ56, phone AA frames over EM9305 HCI/GATT 5450, GX8002 codec control and I2S0/PDM0 PCM capture, UART3 BUXX injection, and IOM I2C IMU/ALS hooks.

## Inputs and evidence

| Item | Value |
| --- | --- |
| `main.bin` | 3,808,084 B, load `0x438000`, SP `0x2007fb00`, reset `0x608c0e` |
| `main.bin` SHA-256 | `5cb266685333d6dd69f0ca7c5c60b1a8592fe346a3ee8918e1335b8006e79904` |
| `s200_bootloader.bin` | 149,773 B, load `0x410000`, reset `0x432cb2` (experimental recipe) |
| NOR | 32 MiB all-`0xFF`, mapped at XIP `0x80000000`; littlefs `0x81400000`, FlashDB `0x81FC0000..0x82000000` |
| Renode | 1.17.1 (config, `RENODE`, and PATH discovery) |
| Firmware discovery | `--g2-bundle` (main extracted at runtime by the Rust EVENOTA parser), `--g2-main`, `$EVEN_G2_*`. `--g2-boot` is experimental bootloader metadata for `boot-bootloader.resc` and is not loaded by the default executor. |
| Deterministic RTC | `789004800` seconds since 2000-01-01. `0` uses host time. |

CPU: Cortex-M55 (`CPU.CortexM`), 200 MIPS virtual time, reset from the main vector table at `0x438000`. The machine starts paused and advances with `emulation RunFor`. The monitor client talks to Renode's TCP telnet prompt.

## Booting the previous release

The runner reads the initial SP and reset vector from the installed image.
The optional speed patches apply only to the pinned 2.5.0.14 image.
The previous release uses reset PC `0x5fdc3e` and the same application base.
Use the [pinned 2.4.1.4 metadata](https://github.com/AM-Guru/evenRealities-webflasher/blob/946d619ddd25633956f41ffcfd81289a6746a8e8/public/firmware-updates/g2/2.4.1.4/metadata.json)
to fetch the original image outside the repository.

```sh
(
  set -e
  dir="${EVEN_FIRMWARE_CACHE:-${EVEN_FIRMWARE_DIR:-$HOME/.cache/odd-realities/firmware}}/g2/2.4.1.4"
  mkdir -p "$dir"
  tmp=$(mktemp "$dir/download.XXXXXX")
  trap 'rm -f "$tmp"' EXIT
  curl -fLsS https://cdn.evenreal.co/firmware/25574db9f32a7b111cf5e93b1a366c46.bin -o "$tmp"
  echo "1706cf2fecf787a101a97e0abeb7646b55a5964cbcf1cb1c2015564d48bbe306  $tmp" | shasum -a 256 -c -
  mv "$tmp" "$dir/bundle.bin"
)
cargo test -p even-emulator-core --test renode_g2_ota previous_release_boots -- --ignored
```

## Models

1. **MSPI NOR and panel** (`G2Mspi.cs`): page-program flow, 4 KiB, 32 KiB, and 64 KiB erases, XIP backing, and MSPI0 CQ/DMA registers. The hongshi a6n-g panel model answers register writes and completes the display-buffer lock path. NVIC routes MSPI0 as IRQ20.
2. **Timers and FreeRTOS tick** (`G2Timer.cs`, `G2Stimer.cs`): Timer14 calibration, the 1 kHz Timer0 millisecond counter, STIMER compare A for the FreeRTOS tick, and STIMER counter reads. An SCMPRn write is a delta from STTMR, as on silicon, so the FreeRTOS tickless idle (`0x4588cc`) sleeps until its compare matches; one clock entry carries the next compare and is re-armed only when that match moves. Timer0 wakes the CPU every millisecond while the display is on and stops when the display closes. The idle task sleeps at WFI `0x44e1be`. Shell `AT^thread` lists 31 tasks, including `ui_task`, `displaydrv_mgr_task`, `ambiqdraw`, and `ble_wsf`.
3. **GPIO, UARTs, and touch** (`G2Gpio.cs`, `G2Uart.cs`, `G2Uart1Shell.cs`): GPIO straps, GPIO117 EM9305 ready handshake, UART1 firmware shell and logs, UART2 charging case, UART3 GX8002 codec, and CY8C4046 touch at IOM5 address `0x0C`. Touch reports drive GPIO27 active-low IRQ56. GPIO29 is the codec's active-low wake interrupt on the same IRQ.
   UART0 plays the slave lens. Besides acking every master sync frame, it answers the audio manager's boot request (sync id `0x10C`, msg 1) with msg 2, "DMIC closed". Only then does the master power the GX8002 into low-power wake mode (`AUDM_HandlePeerSyncMsg` at `0x530AF8`). Without that answer the codec stays off and every codec interrupt logs `codec is not power on, ignore codec int`.
   The slave lens also answers the UX BLE status sync (sync id `0x103`). The dashboard counts the phone as connected only when both lenses report their phone link (`UX_GetSystemBLEStatus` at `0x484570` tests the self and peer bits), and draws a crossed-out phone icon in its bottom-left corner otherwise. The master announces its own link with message 2 and the slave replies with message 3 carrying the same state, since a phone connects to both lenses. Without that reply the icon stays after the phone pairs.
   The slave lens answers the battery sync (sync id `0x105`) too: the master announces its battery with message 3 and the slave replies with message 2. The glasses report a battery to the phone only once both are known, and report the emptier lens. `battery` and `charging` set the modeled lens as well.
4. **EM9305 SPI/HCI peer** (`G2Iom.cs`): full-duplex `CMD 0x201`/`0x401`, config queries, NVM trim, HCI Reset `0x0c03`, HCI init through `0x2025`, Read Local Version `0x1001`, and LE Encrypt `0x2017` (AES-128 with little-endian HCI blocks). The adapter submits each HCI packet with one `sysbus.iom InjectHci` monitor call to the IOM6 model. This delivers LE Connection Complete, Exchange MTU, CCCD enable, SMP PDUs, and ATT writes to GATT 5450 and 7450. Firmware ACL TX notifications return on handle `0x0844`; file service replies return on `0x0884` (`7402`). The controller holds packets that arrive while the host still has one to read, and reports the next held packet as soon as the host asks. The phone side completes Cordio legacy Just Works pairing (`Security Request` -> `Pairing Request/Response` -> confirm/random -> `HCI Encryption Change`) and the firmware distributes its LTK so the phone link stays encrypted instead of timing out and disconnecting. No ring is in reach of the controller. A connection the firmware starts (`0x200d` or `0x2043`) stays open until it is cancelled (`0x200e`), and the cancel ends with LE Connection Complete status `0x02`. Without that event the firmware resets the controller and loses the phone link.
5. **Nema capture and rasterizer** (`G2NemaStream.cs`): records GPU kicks and `NCL0` command lists, executes L8 fills, lines, quads, glyph blits, L8 to L4 conversion, and panel copy. It writes `fb_a4.bin` (576x288 4bpp), `drawbuf_l8.bin` (576x288 L8), and `fb_panel.bin` (320x480 panel L8). The destination cache invalidates after each kick.
6. **GX8002 codec and PCM capture** (`G2Uart.cs`, `G2Iom.cs`): GX8002 BUXX replies cover DMIC open and close, I2S output control, delay, gain, state query, version, and `VoiceEventQuery` (`0x10`), which answers `[wake count, keyword event id]`. `G2I2s` at `0x40208000` uses IRQ44 and `G2Pdm` at `0x40201000` uses IRQ48. Both model two-stage RX DMA and emulator PCM hooks at `0xF00..0xF24`.
7. **IOM I2C hooks** (`G2Iom.cs`): hooks at `0xE00..0xE0C` read and write ICM-45608 IMU registers at IOM4 `0x69` and OPT3007 ALS registers at IOM2 `0x45`. The [sensor controls](#sensor-controls) change what these chips measure.
   The IMU's I2C master answers for the magnetometer at `0x1E` a nominal 100 µs after START. The sample FIFO holds 32-byte frames at the accelerometer rate and pulses INT1 (GPIO38) at the watermark. The accelerometer reads gravity for the head pitch. The eDMP, which computes an orientation inside the chip, is not emulated: the model writes the GAF quaternion it would produce for that pitch into the frame. A custom platform can set `strictI2c: true` on G2Iom to expose virtual-time completion and NACK for unknown addresses. Its timing assumes a 400 kHz bus. The standard platform uses immediate I2C completion.
   The nPM1300 PMIC at `0x6B` models its ADC: each ADC task raises its `MAIN.EVENTSADCSET` ready bit and the result registers read a healthy battery (VBAT 4.24 V, which this firmware's fuel gauge reports as 84 %, NTC and die 25 C, VSYS 4.0 V, about 11 mA discharge). Without it the fuel gauge never initialised, the battery read as empty, and the device_mgr poll at `0x568F38` stopped the display once a second from 10 s after boot, so a woken dashboard closed within a second.
8. **Boot ROM MRAM helper** (`rom.bin` generated at runtime): 128 KiB stub at `0x0200ff20` lets `OTA_FileSystemSetBootloaderFlag` write its record at `0x7fe000`.
9. **Emulation speed hook**: when `g2_delay_patch=true`, `am_hal_delay_us` at `0x497598` returns directly and the two spin-loop branches in `am_hal_stimer_compare_delta_set` (`0x4A44FE`, `0x4A4508`) are NOPed. The compare routine still computes its target from the entry count, so the compare lands at the same time. The default executor keeps the unmodified instruction stream; the Renode tests enable the patches. `emulation SetAdvanceImmediately true` lets WFI idle time jump to the next timer event; the GPUI workbench host paces its own slices to 1.0x.

## Verified checkpoints

- No firmware fault after boot or UI start. `checkpoints.fault` is `false`.
- UART1 logs show `EM9305 reset status = 0`, `am_devices_em9305_init status:0x0, need_force_dfu:0`, and `BLE FW Ver: 4.4.2.0`. The EM9305 model returns this fixed version at NVM address `0x00402000` for all boards. Both verified G2 releases contain an identical BLE image. The separate eight-byte trim read retains its factory value.
- HCI Reset returns `04 0e 04 01 03 0c 00`. Read Local Version returns `04 0e 0c 01 01 10 00 09 00 00 09 59 00 00 00`.
- Shell `singleStart 1` starts the UI. Nema list count and kick count increase (`lists` reaches 305, `kicks` 796 in the verified run). The display-buffer lock timeout is gone.
- `fb_a4.bin` has 82,944 bytes, 4,167 non-zero bytes, 23 distinct byte values, and SHA-256 `2e6245f6fbb1da8552b2f7d9d1efe85a5fdd028f08a728bcf3ebf7cb582e295d`.
- `frame_4bpp` equals `fb_a4.bin`. `frame_png` is a valid 576x288 PNG that encodes the same framebuffer. Both prefer the captured framebuffer and fall back to the diagnostic canvas only when the capture is empty.
- Touch shell commands `tp cfg read`, `tp cfg write 1000`, and `tp version` succeed. Injected touch gestures produce `REPORT enqueue` and `REPORT read` entries in `touch_capture.log`, toggle GPIO27, and reach firmware logs such as `I/touch.ges ... slider:(0x04)SLIDER_EVENT_SINGLE`.
- `send_wire("g2", "g2_r", auth_frame)` returns a firmware notification parsed from ACL TX on handle `0x0844`: `aa12a40801018000080410651a00d00d`. A repeat write with magic `0x66` returns a second firmware notification. Non-AA raw payloads return an explicit error.
- Direct wire clients can use `g2_r_ota` for the right OTA service `1001` and `g2_l_ota` for its left counterpart in dual mode. A single board rejects left OTA writes. Renode sends writes to firmware ATT handle `0x0822` through the EM9305 model and returns firmware notifications from handle `0x0824`. The NOR model supports the long PIO reads and page programs the firmware uses for littlefs. The default runner boots the main image directly. The [upgrade test](#verify-an-install-and-a-cold-boot) starts the original bootloader on the staged flash. The [dual OTA bridge](#dual-ota-bridge) is opt-in.
- The phone link completes legacy SMP Just Works pairing with the modeled controller AES (`HCI_CMD opcode=0x2017`), logs `DM_SEC_ENCRYPT_IND: connId = 1, status = 0x00`, distributes the firmware LTK (`SMP 0x06`/`0x07`), and keeps answering AA traffic past the former 30 s pairing timeout.
- After the phone link connects, the firmware logs `BleConnectStatusNotifyCallback _data = 1` and the dashboard replaces the crossed-out phone icon with its connected status row.
- Codec `codec open` captures BUXX requests (`0x0c` DMICOpen, `0x0f` I2SOutputCtrl). Firmware logs `DMICOpen success`, `I2SOutputCtrl success: ON`, and `codec mic state: 0x0001`.
- Injected 3,200-byte mono PCM16LE writes through I2S0 DMA into firmware ping and pong buffers. Firmware decodes the injected sample bytes at `0x2035b788`, advances its packet counter at `0x20078d6c`, and logs `codec audio check pass`.
- PDM `pdm open` initializes PDM0 (`CTRL=0xf5`, `DMACFG=0x801`, `INTEN=0x18`, target `0x2035d2c0`, count `0x280`). Injection with `path: "pdm"` advances PDM completions and byte counters.
- `hey_even` runs the firmware's own wake path. The firmware handles the GPIO29 interrupt (`0x58C16C`), sends `VoiceEventQuery`, logs `codec wakeup: count 0 -> 1, word=0x64`, passes the `SVC_EvenAIWakeup` gates (`0x4B1FB8`), logs `startup status=1 trigger=1 layer=1`, and notifies the phone with EvenAI CTRL `WAKE_UP` (status 1, trigger source 1, display layer 1). With no phone answering, it leaves EvenAI about 5 s later (`inline BLE disconnect prompt timeout`).
- The firmware gate at `0x4B1FEC..0x4B1FFE` lets a codec wake (source 1) pass only while `EvenAIConfig.voiceSwitch` is not 1. With `voiceSwitch=1` it still reads the wake from the codec but refuses it: `can not wake evenai, source = 1, ... voice_switch = 1`. The example app therefore sends `voiceSwitch=0` for wake on and `1` for wake off. The Kotlin reference app sends `voiceSwitch=1` on connect; confirm the official app's wire value on real glasses.
- IMU and ALS register hooks write and read back through `i2c_hook.log`. Shell `input` and `sinput` reach the firmware input manager and emit `firmware_input` events.

## Adapter injection kinds

`pin`, `gpio_bank`, `touch` and `touch_pin`, `gesture`, `tap`, `swipe`, `long`, `triple`, `press`, `release`, `uart`, `shell`, `display_dump`, `advance`, `input`, `sinput`, `input_event`, `als`, `imu`, `head_up`, `head_down`, `battery`, `charging`, `imu_reg`, `als_reg`, `i2c_reg`, `case_status_poll`, `case_insert`, `case_remove`, `codec_uart` and `uart3`, `mic`, `mic_pcm`, `mic_frame`, `audio_frame`, `hey_even` and `hi_even` (aliases `wake`, `wake_word`, `evenai_wake`).

`hey_even` stands in for the GX8002 keyword engine and nothing after it. It writes one detection to the codec model (UART3 `0xF0C`: the keyword's LVP event id, 100 for `hey_even` and 101 for `hi_even`, from the `codec.bin` keyword table) and pulses GPIO29 low for 5 ms. Payload `{"keyword": "hi_even"}` picks the other keyword. The event id as the reported `word` is inferred: the firmware only logs it.

With dual firmware, `mic_pcm` with `lens: "auto"` goes to the left lens, the only one that streams its microphone.

### Sensor controls

Each control changes a measurement on the board. The firmware reads it through its own driver and decides what to do. `tests/renode_sensors.rs` checks the firmware's reaction to each.

| Kind | Payload | Hardware change | Firmware reaction |
| --- | --- | --- | --- |
| `als` | `lux` 0 to 4095 | OPT3007 result register | `ALS polling, als_value:…`, then `ALSSyncHandler, recv brightness_level:…` |
| `imu` | `pitch` -90 to 90 degrees | IMU FIFO frames and INT1 | the same head-up and head-down checks as below |
| `head_up` | `angle`, default 30 | pitch of `angle` + 1 degree | `Check head-up event`, then the dashboard starts and the display turns on |
| `head_down` | `angle`, default -45 | pitch of `angle` | `Check head-down event` |
| `battery` | `left`, `right`, `soc` 0 to 100 | nPM1300 VBAT result | `soc changed from … to …` and a settings report to the phone |
| `charging` | `charging` | nPM1300 VBUS, charger status, and current | `charging state changed from 0 to 1` and a settings report to the phone |

- The firmware wakes the dashboard strictly above its head-up angle setting (30 degrees by default). `head_up` therefore adds one degree. Head-down follows when the pitch falls 20 degrees below the setting. The pose stays until the next injection, so a second `head_up` needs a `head_down` first. A dashboard that is already open does not restart.
- Below a pitch of -30 degrees the firmware ignores the light sensor (`ALS read ignored by pitch`).
- The fuel gauge follows a falling voltage over minutes and discards a rise while discharging. It starts again from the voltage after a completed charge, so the charger model reports "completed" for the two status reads that follow a new percentage. The level then arrives within about two seconds.
- The voltage for each percentage was measured on 2.5.0.14. The firmware never reports 7, 9, 10, 30, or 34 %, and shows a neighboring value. A level can drop by one percent after it arrives.
- `soc` sets both lenses. `left` and `right` override it. Without dual firmware the modeled slave lens holds the left level.
- While a lens is in the case, the modeled case charge sets its level and can charge it. `charging: false` does not disconnect the case.

`mic`, `mic_pcm`, `mic_frame`, and `audio_frame` accept bytes, hex, or base64 data. Options include `path: "i2s"` or `"pdm"` and `format: "pcm16le"` or `"stereo16le"`. Incomplete odd-length PCM returns an explicit `BackendUnavailable` error. Unknown kinds return explicit `BackendUnavailable` errors.

## Tests

```bash
python3 knowledge/tools/update/fetch_firmware.py ensure --device g2
EVEN_REQUIRE_RENODE=1 cargo test -p even-emulator-core \
  --test renode --test renode_g2 --test renode_g2_display --test renode_g2_io --test renode_g2_audio \
  --test renode_g2_hey_even --test renode_g2_ota --test renode_sensors \
  -- --nocapture
```

The tests read `$HOME/.cache/odd-realities/firmware/g2/2.5.0.14/bundle.bin`. Set `EVEN_FIRMWARE_CACHE` or `EVEN_FIRMWARE_DIR` to change the cache root. Firmware binaries remain Even Realities property and are not committed or redistributed here; the downloader fetches them from pinned official URLs after hash verification. Optional tests skip with an explicit absent-cache message when Renode or the cached fixture is missing. With `EVEN_REQUIRE_RENODE=1`, fixture discovery calls the downloader ensure and fails clearly on fetch, hash, or missing-Renode errors.

The opt-in main-image probe below acknowledged all 930 blocks and returned END status 8 on G2 2.5.0.14 when allowed up to 300 virtual seconds. It took about 23 minutes on the test host. This verifies the firmware response, not installation or reboot.

```bash
EVEN_REQUIRE_RENODE=1 cargo test -p even-emulator-core --test renode_g2_ota \
  original_g2_firmware_accepts_complete_main_image -- --ignored --nocapture
```

## Verify an install and a cold boot

Fetch [2.4.1.4](#booting-the-previous-release) and the pinned 2.5.0.14 bundle.
Run both opt-in tests from the repository root. Allow time for two complete transfers.

```sh
python3 knowledge/tools/update/fetch_firmware.py ensure --device g2
EVEN_REQUIRE_RENODE=1 cargo test -p even-emulator-core --test renode_g2_ota \
  g2_upgrade_installs_then_cold_boots_new_version -- --ignored --nocapture --test-threads=1
```

1. Boot the previous release and check its UART version. Transfer all six 2.5.0.14
   components in bundle order to the selected lens. Match each block and END
   acknowledgement by channel, sequence and opcode. The left test runs both
   boards with UART0 relay and reads the left board's own storage.
2. Capture 32 MiB of NOR and 4 MiB of MRAM. Check that the old application remains
   intact and the update flag is pending at `0x7fe000`.
3. The left test advances the automatic reboot timer. The right test injects
   `ota_reboot` with `{"lens":"right"}`. The
   selected machine boots the bootloader written to MRAM. The model checks its
   initial stack pointer and reset vector against the source bundle. It loads
   the source bootloader only when both vector words are blank. Its
   MRAM and NOR stay in memory. Both lens clocks and the UART relay keep
   running during installation. Check new UART output, the cleared flag and
   the installed application's SHA-256. A second request without a staged
   update must fail.
4. Start a separate machine from the installed flash. Reset it once more
   without loading any new images. Both boots must skip installation and
   print the target version on UART.

The harness requests the reset. Both tests verify installation of
the main application with the board model's ROM helper. The END responses
confirm transfer of the auxiliary images. They cannot establish whether the
individual peripheral processors installed them. Temporary storage is
removed on success. On failure the printed directory retains flash captures for
local diagnosis. Keep those firmware files out of source control.

### Inspect staged and installed storage

From the repository root, run the following command on the directory containing
`ota-nor.bin` and `ota-mram.bin` from `ota_storage_capture`. Add `--installed`
after installation. The verifier mounts an in-memory copy of the littlefs
partition, compares all six named files with the pinned bundle, checks the
bootloader in MRAM and reads the install flag. In installed mode it also compares
the application body in MRAM. Files under `/firmware` prove staging on the G2.
The auxiliary processors have separate internal storage.

```sh
uv run apps/emulator/scripts/verify-g2-storage.py \
  ~/.cache/odd-realities/firmware/g2/2.5.0.14/bundle.bin "$CAPTURE"
```

## Dual OTA bridge

Set `EVEN_G2_DUAL_FIRMWARE=1` and `EVEN_G2_OTA_REBOOT=1`, or set both
`g2DualFirmware` and `g2OtaReboot` to true in the emulator configuration.
Use a source bundle with a bootloader and omit any separate main image.
Both lens connections expose OTA service `1001`. After the firmware reports
UPDATING or SYS_RESTART for END, advance virtual time by one second. The
model checks the reporting lens's MRAM update flag. Only a pending install
boots that lens through its original bootloader. The peer keeps running and
both G2 bridge connections close on the reboot event. Reconnect to read
the installed version. A session reset still restores the initial fixture.

Set `EVEN_G2_CAPTURE_INSTALL=1` to save the reporting board's NOR and MRAM
after the bootloader reports success, the updated firmware starts and the
pending flag clears. Run the storage verifier with `--installed` on the
`g2` or `g2/left` directory. Keep captures private and delete them after use.

The following test checks OTA BEGIN acknowledgements through WebSocket on
both lenses. The longer tests above use direct ATT injection for the full
transfer, application installation and boot checks.

```sh
cargo test -p even-emulator-bridge --test server renode_ota_routes -- --ignored
```

## Optional dual firmware

Set `EVEN_G2_DUAL_FIRMWARE=1` or pass `g2DualFirmware: true` to the emulator configuration. GPIO156 is low on the right master and high on the left slave. Each lens runs the same cached main image in its own Renode process with separate capture and flash state. The host relays UART0 TX bytes between the two UART RX FIFOs as it advances their clocks. The single-board launch uses the modeled UART peer.

In dual mode the modeled phone connects to both controllers and subscribes to the left firmware's microphone CCCD at ATT handle `0x0865`. Firmware notifications on value handle `0x0864` are exposed as `g2_l` / `6450` / `6402` wire events. Shell and PCM injection accept `lens: "left"` to target the left board. Left Renode captures are in the session's `left/` subdirectory. `inject` with `phone_disconnected` ends the phone link of the lens that `lens` names, or of both without it; the next phone write connects again.

The `renode_g2_dual` integration test opens an EvenHub page, enables audio, and checks the 205-byte wire payloads against the complete left-firmware ATT notifications after EM9305 SPI reassembly.

### Synthetic speech capture

With Renode, the cached G2 2.5.0.14 firmware, eSpeak NG, and FFmpeg, run from the repository root:

```sh
work=$(mktemp -d)
phrase='The quick brown fox jumps over the lazy dog.'
espeak-ng -v en-us -s 155 -w "$work/source.wav" "$phrase"
ffmpeg -v error -i "$work/source.wav" -ac 1 -ar 16000 -c:a pcm_s16le -f s16le "$work/source.pcm"
EVEN_G2_SPEECH_PCM="$work/source.pcm" EVEN_G2_SPEECH_PACKETS="$work/wire-packets.bin" \
  cargo test --locked -p even-emulator-core --test renode_g2_dual \
  capture_left_mic_speech -- --ignored --exact --nocapture
```

The test injects one to four seconds of 16 kHz mono PCM16LE through the left I2S0 DMA hook. It verifies each notification against the firmware capture and saves the original 205-byte values in arrival order, with no delimiters. Pass each complete value to the platform decoder and keep one decoder open for the stream.

For an objective host check, install a C compiler and `uv`, and have the faster-whisper `small` model cached locally. Pass `--model /path/to/model` to use a local model directory.

```sh
uv run scripts/lc3-speech-check.py "$work/source.pcm" "$work/wire-packets.bin" \
  "$work/decoded.wav" --phrase "$phrase"
```

The checker decodes through the LC3 package's C core and requires zero concealed frames, waveform correlation of at least 0.90 after alignment, and matching source and decoded transcripts. It prints the decoded PCM SHA-256 for comparison against platform output. This exercises one controlled English utterance through the emulated lens and native decoder.

## Remaining boundaries

- The GX8002 internal DSP and keyword engine are not modeled: injected microphone audio never triggers a wake, and `hey_even` reports a detection directly. Firmware power-off drives GPIO143 low and clears the modeled GX8002 wake count, last event, and codec configuration.
- UART2 supports raw RX injection with `uart` and `index: 2`, and captures firmware TX in `uart2.bin`. A Renode MMIO smoke test injected `0x5a` at `0x4003bff0` and read it back from `0x4003b000`. Renode memory-access tracing of G2 2.5.0.14 recorded 68 UART2 accesses in the first 2 s of main and 56 in the first 500 ms of the experimental bootloader run. Both touched control or status registers and had zero UART2 data-register accesses or TX bytes. The case initiates the battery-status exchange. Inject `case_status_poll` with `{"soc":81,"charging":true,"lid_status":1}` to send the seven-byte 0x13 poll from case firmware 1.2.57. The G2 firmware replies with its own lens battery status in `uart2.bin`. The injection models one status poll. Use `case_insert` with the same payload to mark the right lens as docked in the emulator and send one poll. Use `case_remove` with `{}` to clear the docked state without sending UART data. These commands emit modeled `case` events (`inserted` and `removed`) only on transitions. A reset clears the modeled state. The `charging` flag describes the case status byte. Physical docking signals, power delivery, and battery charging remain unverified.
- I2S1 (`0x40209000`) and AUDADC (`0x40210000`) are backed by mapped memory. The same startup traces recorded zero accesses to either 4 KiB window. The bootloader recipe finished the sample with PC at `0x40`, so this trace only covers its early path. Main firmware audio capture is verified separately through I2S0 and PDM0.
- The GX8002 and EM9305 remain peripheral models. The left notification path ends at the emulator wire interface. Physical RF delivery is outside the Renode setup.
- The hongshi a6n-g panel is modeled and verified. The alternate jbd4010 panel command set is not exercised by the shipped firmware fixture.

### Modeled case contacts and charge

The emulator exposes a host-side model under `g2.case.power`.
On a new `case_insert`, the case starts at the supplied `soc`. The optional
boolean `positive_contact` and `return_contact` fields both default to true.
Power delivery requires both contacts and nonzero case charge. Removal opens
both contacts. Repeated insertions preserve the current model state.

The right lens starts at 84%. Each percent equals 1,000 model units. After the
first insertion, each virtual millisecond with power consumes one case unit
and adds one lens unit up to full. At full, the case supplies the modeled
operating load. Each millisecond without power consumes one lens unit down to
zero. Reset restores the initial charges and opens both contacts. The case
does not consume charge while its contacts are open. Lid status and the case's
reported charging flag do not determine delivery.

These rates are simulation parameters. Renode feeds modeled charge and power
delivery into firmware-visible PMIC registers. See
[case power in Renode](renode-g2-case-power.md) for the per-lens controls, ADC
mapping and physical limits. `g2_case_power.json` exercises these states. The
two contacts represent power and return. Case protocol notifications and UART
polls continue through the existing simulated data path.

### Run the example app's OTA transfer over WebSocket

Install Renode and uv, cache the official 2.4.1.4 and 2.5.0.14 G2 bundles
as described above, then run this from the repository root.

```sh
cd apps/emulator
pnpm build:native
EVEN_REQUIRE_RENODE=1 pnpm exec vitest run tests/vitest/renode-websocket-ota.test.ts
```

Each lens starts with a fresh pair of boards. To run one case, set
`EVEN_TEST_LENS=LEFT` or `EVEN_TEST_LENS=RIGHT`. The test connects to
the right control service for the phone's DevCfg handshake, then uses
the example app's firmware connection for the selected lens. It waits
for the target version on that lens's UART, checks all six files and the
installed images, and reconnects after reboot. The fixture deletes the
private captures when it exits. This test can take tens of minutes.

### CJK text on G2 2.5.0.14

The emulator supplies the missing external font data to both lenses. The original firmware selects glyphs and sends the draws to Nema. The framebuffer includes the result without an overlay. The emulator recognizes the supported main image by SHA-256 and installs the font in erased spans or upgrades an exact v1.0 image with empty expansion space in the two XIP slots at `0x80100000` and `0x80700000`. Other firmware versions keep their previous storage behavior.

Lens CJK is a local conversion of [Fusion Pixel Font 12px monospaced, Korean variant](https://github.com/TakWolf/fusion-pixel-font/releases/tag/2026.11.10). Hangul syllables and compatibility jamo use an 18-pixel cell to match the Latin capital height. Other glyphs retain their 12-pixel cells. It covers Hangul syllables, compatibility jamo, kana, basic unified ideographs and selected punctuation. Glyph availability and regional forms follow the source font. It does not reproduce the factory font. See the [font license](../rust/crates/even-emulator-core/fonts/OFL.txt) and [upstream notices](../rust/crates/even-emulator-core/fonts/LICENSES/).

To regenerate the bundled image from the repository root, use Python with Pillow 13.0.0. The builder verifies the release archive digest.

```sh
curl -fL https://github.com/TakWolf/fusion-pixel-font/releases/download/2026.11.10/fusion-pixel-font-12px-monospaced-ttf-v2026.11.10.zip -o /tmp/fusion-pixel.zip
python3 apps/emulator/scripts/build-g2-fonts.py /tmp/fusion-pixel.zip
EVEN_REQUIRE_RENODE=1 cargo test -p even-emulator-core --test renode_g2_evenhub
```
