# Firmware analysis, offline authentication, and OTA/DFU

Related documents: [Communication protocol](communication.md), [GoMore](gomore.md), [Firmware manifest](../../specs/firmware/README.md), [R1 firmware decompilation method](../analysis/r1-firmware.md), [Open questions](../reference/open-questions.md).

This document describes the firmware structure, authentication evidence that operates without Even servers, and the G2 BLE OTA and R1 Nordic Secure DFU procedures identified from the Even Realities official 2.5.0 app and the latest public firmware archive (public repository `AM-Guru/evenRealities-webflasher`, commit `946d619ddd25633956f41ffcfd81289a6746a8e8`; [external-repos.md](../reference/external-repos.md)). The table below preserves the 2.5.0 research baseline. The [2.5.1 review](../analysis/release-251.md) documents the G2 2.5.1.12 and R1 2.5.1.0007 pins and the R1 hardware DFU restriction. Third-party firmware binaries remain the property of Even Realities and are not committed or redistributed in this repository. Download them on demand from the pinned official URLs after hash verification with `python3 knowledge/tools/update/fetch_firmware.py ensure --device all`. Original source URLs and archive metadata are in [`knowledge/specs/firmware/`](../../specs/firmware/README.md).

> **Note**: The firmware analysis is provided for interoperability and security research. Do not flash modified or unsigned firmware except on devices you own. The signed `.dat` file must be sent unchanged with its `.bin` pair. Follow applicable laws and terms.

## 1. External firmware cache and pinning

The cache root defaults to `$HOME/.cache/odd-realities/firmware` and can be changed with `EVEN_FIRMWARE_CACHE`, `EVEN_FIRMWARE_DIR`, or `--cache-dir` where supported.

| Target | Version | File | Size | SHA-256 |
|---|---|---|---|---|
| G2 EVENOTA bundle | 2.5.0.14 | `g2/2.5.0.14/bundle.bin` in the cache (original `c012331b….bin`) | 4,591,169 B | `f6a55cd1826634830cf054897c9e8dbfa56705054db7e71bafaef1af608b652e` |
| G2 main component | 2.5.0.14 | `ota/s200_firmware_ota.bin` inside the bundle | 3,808,116 B | `9cdff7b287143c97ab47defa8f39a13b9aa5899c0b2847420770861d28ebffd9` |
| R1 application | 2.5.0.0005 | `r1/2.5.0.0005/application.bin` in the cache | 619,252 B | `2cb544e05413dec300f1b6e490af722c7e68c9b308ba085dc6353b1344a7bc1c` |
| R1 init packet | 2.5.0.0005 | `r1/2.5.0.0005/application.dat` in the cache | 141 B | `266029c48a43382f7ccbe3a6ee07683aed2164f3a198ceaa966d96fb0c26a0d1` |
| R1 distribution zip | 2.5.0.0005 | `r1-2.5.0.0005-7da23f235eed6782dc4ecb3fc0fbce11.zip` | 619,883 B | `8f54bee3ae7eea0b3a442dd59201eedf07262a17e54130fa4e018f4cad94a0e8` |

- 2.5.0.14 was the G2 baseline in that archive snapshot, and its **hardware validation flag is `false`**. The only build in the archive with all 6 components hardware-validated over BLE is 2.2.6.10. The app's OTA follows the validated procedure, but physical device validation is still required separately.
- Keep the original DAT and BIN unchanged. In all 17 tested R1 packages through 2.5.0.0005, the DAT stores the BIN SHA-256 in reverse byte order in `fw_hash`. The signature is a separate field. Digest agreement does not verify the signature.

## 2. G2 EVENOTA bundle format

Little-endian. `EvenOta.kt` validates the entire bundle before transmitting it.

```
0x00  8B  magic = "EVENOTA\0"
0x08  u32 component count (5 or 6)
0x0C  u32 reserved = 0
0x10  16B build date (ASCII, NUL padded)   e.g. "2026-12-01"
0x20  16B build time                       e.g. "16:27:49"
0x30  16B image name                       e.g. "s200_v2.5.0.14"
0x40  16B × count TOC entry
        [u32 entryId][u32 absoluteOffset][u32 storedSize][u32 customCrc32c]
tocEnd 16B trailer = "evenota\0" + 8 zero bytes
first = tocEnd + 16, components laid out contiguously through EOF
```

Each component is `128B header + payload`, and `storedSize == payloadSize + 128`. Header layout:

| Header offset | Size | Value |
|---|---|---|
| 0x00..0x07 | 8 | 0 |
| 0x08 | u32 | payloadSize (embedded file size) |
| 0x0C | u32 | same customCrc32c |
| 0x10 | 4 | 0 |
| 0x14 | 4 | `"EVEN"` |
| 0x18..0x1F | 8 | `FF` padding |
| 0x20 | 4 | 0 |
| 0x24 | u32 | typeId |
| 0x28 | u32 | 3 |
| 0x2C | u32 | `0xFFFFFFFF` |
| 0x30..0x7F | 80 | NUL-padded ASCII path |

Fixed order and topology (for 6 components):

| index | typeId | Path | Payload size | crc32c |
|---|---|---|---|---|
| 0 | 4 | `firmware/codec.bin` | 329,884 | `0x92771122` |
| 1 | 5 | `firmware/ble_em9305.bin` | 211,948 | `0xc074baf7` |
| 2 | 3 | `firmware/touch.bin` | 34,720 | `0x903ca49a` |
| 3 | 6 | `firmware/box.bin` | 55,784 | `0x7d443be0` |
| 4 | 1 | `ota/s200_bootloader.bin` | 149,773 | `0x516caf63` |
| 5 | 0 | `ota/s200_firmware_ota.bin` | 3,808,116 | `0xcd6b4d2f` |

- **custom CRC-32C**: This is not standard CRC-32C. It is MSB-first with poly `0x1EDC6F41`, init 0, and no final xor. `"123456789"` → `0xC052A8C8`. It is computed over the component payload, and both the TOC and header CRCs must match.
- **Differences from metadata.json**: The release folder `metadata.json` lists typeId as codec 4, ble 5, touch 3, box 6, bootloader 1, and main 0, which matches the header typeId. The first field of the container TOC is not typeId but a 1-based `entryId`. `metadata.mainFirmware.runBase=0x00438000`, `installedImageSize=3,808,084`, and `crc32=0x931f99b6` also match the main header below.

### 2.1 Internal component validation

- **main (`typeId=0`) 32B preamble**:
  - `u32@0 = (flags<<24) | declaredTotalSize`; flags must be `0x04`, declaredTotalSize == payload.length.
  - `u32@4` = standard CRC-32 (zlib) over `payload[8:]` (`0x931f99b6`).
  - `u32@0x10 = 0xCB`, `u32@0x14 = runBase = 0x00438000`.
  - `u32@0x08/0x0C/0x18/0x1C = 0`.
  - `installedImageSize = payload.length - 0x20`; `runBase + installedImageSize <= 0x007FE000` (update flag).
  - `u32@0x20` = initial SP (`0x20000000` range), `u32@0x24` = Reset_Handler (bit0=1, runBase..installedEnd).
- **bootloader (`typeId=1`)**: 8B or more, SP `0x20xxxxxx`, reset bit0=1, `0x00410000 <= reset < 0x00410000 + size`, and the end does not exceed `0x00438000` (app base).
- **charging case (`typeId=6`)**: `0x20B header + raw image`; the header has `"EVEN"` at 0, u32BE imageSize at 8, and u32BE additive big-endian word sum at 12; inspection found `imageSize = 55,752 = payload.length - 0x20`, and the raw image is in Cortex-M vector format.
- **codec/touch** start with the `FWPK` magic, and **ble_em9305** has the header `version=0x04040200,total_length=0x33B70,record_count=4,erase_pages_size=29` (the crc32c above is sufficient to validate the content itself).

### 2.2 Storage and services observed in the firmware

- LittleFS mount on external MX25U25643G flash: `/ota`, `/user`, `/log`. File paths omit the leading slash and are used as `user/notify_whitelist.json`, `firmware/codec.bin`, `configure/dashboard_ext.proto`.
- After the main image is written, the glass reads the components (codec/ble/touch/box) from `/firmware/*.bin` and updates the peripherals. The main reboot occurs after the END ACK of the 6th component (`ota/s200_firmware_ota.bin`).
- Evidence for new features in 2.5.0.14: Enterprise SDK Ed25519 authorization (`profile_esdk.c`/`esdk_auth.c`), Even AI agent menu (`evenai.agent`), Dashboard extension widget (`dashboard.uext.store`), AudioReport UI, sleep score (`HealthSleepDetail`).
- Firmware EFS/ESDK function evidence: EFS packet builder `FUN_004fbcb4`, EFS transport reassembly/parser `FUN_004fb754` (AA/SID/CRC16), file CRC `FUN_0048a310` (custom CRC-32C), EFS service paths `FUN_00459040/0045b0d2/00458b56/0045a524`, ESDK authentication path `FUN_0057b7d4`..`FUN_0057be1e` (per Ghidra on the main firmware).
- **EFS/ESDK details (2026-12-16)**: The 93B EFS START was confirmed in `FUN_00459040`, and firmware verification uses custom CRC-32C (`FUN_0048a310`, poly `0x1EDC6F41`, init 0). The example app sends IEEE CRC-32, which is a mismatch, and a `fileSize+2` verification difference was also confirmed. **The 1000B `pt_ota` log is a separate production/test path** (cmd 52..55, `FUN_0048a8fe`→`00490988`/`00490bf8`/`0049106c`/`00490d28`/`00491130`) and is unrelated to the BLE EVENOTA 4096B block. ESDK has a 32B public key at `0x79B628`, domain `"enterprise-sdk-license-v1\0"` at `0x7A8E8C`, message `prefix||BE32(app_id_len)||app_id||BE32(14)||SN14`, 64B base64 Ed25519 signature, and status 0..6; see sections 3–6 of [g2-ota-security.md](../firmware/g2-ota-security.md) for details (CryptoCell/OTP SN provisioning is unconfirmed).
- Error/verification log strings: `[efs.service]fileSize = %d, calc CRC = 0x%x`, `[WHITELIST] Write & verify OK`, `pt_ota_transmit_file: payload_len is not equal to 1000`, `pt_ota_transmit_file: crcCheck is not equal to recv_value[payload_len + 5]`, `timestamp is not equal to upgrade_file_timestamp`, `OTA watchdog ... abort stale session`.

## 3. Authentication without Even servers (offline)

### 3.1 G2

- The current app's G2 connection starts with DevCfg `AUTHENTICATION` (**commandId 4**, field3 `AuthMgr{1 secAuth=true, 2 phoneType=4(PHONE_ANDROID), 3 result}`); when the glass responds with `authMgr`, the app builds the session in the order `PIPE_ROLE_CHANGE(RIGHT)` (cmd5, field4) → `TIME_SYNC` (cmd128, field128) → `CFG_REQ`. This authentication is a **local glass-phone handshake, not an Even cloud account or server key**, and the app already operates offline.
- The **Enterprise SDK (ESDK)** authorization in 2.5.0.14 is a separate path. The glass receives a 64-byte base64 Ed25519 signature, an app_id, and an OTP SN (14B) to grant per-connection authorization, and silently drops traffic on connections without authorization. The firmware confirmed the 32B public key (`0x79B628`), the signature message format (`enterprise-sdk-license-v1\0` + app_id + SN14), CryptoCell Ed25519 verification, and status 0..6 ([g2-ota-security.md](../firmware/g2-ota-security.md) section 6). Whether general consumer use requires it, and how the OTP SN is provisioned, remain [Unconfirmed], and this app does not use ESDK.
- G2 authentication retries send AUTH up to 3 times via `authorizeG2()` and show a state error if the response has `result!=0`.

### 3.2 R1

Analysis of the firmware (`application.bin` 2.5.0.0005):

- The ring uses **actual BLE SMP bonding** based on Nordic Peer Manager. `pair auth: wait PM_EVT_CONN_SEC_SUCCEEDED`, `pair auth: link already encrypted, report success`, `factory reset: FDS area erase failed, bonds may persist`. On the Android side, the app requests SMP bonding with `BluetoothDevice.createBond()` and creates an encrypted link. The app uses `BleGattClient(bondOnConnect=true)` to start bonding automatically when connecting to R1 and shows SMP/offline authentication in the status log.
- `pairAuth` is a local app-level handshake after SMP, not a server challenge. In 2.5.0 v2 it sends system module/cmd 0, subWire 8, and payload `01` (PHONE). The `cmd 0x08 sub 0x0D, payload 3f 01 01` from an older 15B capture is legacy.
- The two authentication roles are separate: `AUTH_DEVICE_PHONE` and `AUTH_DEVICE_GLASSES`. Because the phone link does not automatically substitute for the glass link, G2 uses `DevCfg RING_INFO` (cmd6, field5) and R1 uses `linkToGlasses` (v2 system cmd0/subWire 10, reversed G2 R MAC 6B + reversed G2 L MAC 6B = 12B; legacy 15B `cmd 0x0A sub 0x12`) for separate binding.
- **The Even server pkey is not authentication but a GoMore health algorithm license key** (`gomore pKey len is err`). In the 2.5.0 R1 v2 flow, `getAlgoKeyStatus` (system subWire 11, no payload) → response `[status u8][prefix u8][UUID]` → (the official app calls `GET /v2/g/health/get_pkey?uuid=`; this app generates a local pkey without a server or API) → `setAlgoKey` (system subWire 12, `[String.length][UTF-8 pkey]`, SET). **Measured on 2.5.0.0005 firmware**: because of a stub, `getAlgoKeyStatus` (`0x87FD4`) returns only 25 bytes of zero (status=0, empty UUID), and `setAlgoKey` (`0x88A40`) sends an immediate success ACK and then validates and stores exactly 64B in the asynchronous event `0x2004` worker (`0x3BFA0`→`0x72DD0`) (wrong lengths also ACK success and leave flash unchanged). `pKey.bin` is stored in FAL `device_flash+0xA000/0x1000` as `{len=0x40, CRC-32C}+64B`. The app automatically generates a 64-character local pkey from `SHA-256("gomore-local-v1|uuid")` without the GoMore server and attempts activation; it provides local built-in health data immediately at app start and permanently stores, merges, and exports R1 v2 RAW frames (RAW and local data remain usable even when activation is denied or R1 is disconnected). The old cmd 0x0B is kept only as legacy. Details are in [`gomore.md`](gomore.md) and [r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md) section 5.
- The legacy config cmd `0x0E/0x0F` sub `0x0C` response `0x18` only leaves the `cfg%d switch success` log, and the meaning of the 13-byte blob is unconfirmed. In v2 these correspond to health/system settings status (subWire 14/15), and the layout was confirmed from firmware handlers 0x0e/0x0f and the app model: `settings_time u32LE@0`, health has a 12B response of `health_enable@4 + 7 zero` (2.5.0.0005 GET confirmed), and system has a 12B response of `sw_type@4 + sw_status@5 + sw_reserved 6B`. The app `toBytes` creates a 24B buffer for both, and `BleRing1SystemSettingsStatus.fromBytes` requires 12B. Details are in [communication.md](communication.md) section 4.3 and [r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md) sections 3–4.
- The AT command surface (`AT^DFU`, `AT^FACRST`, `AT^RESET_RING`, etc.) is for factory/bring-up use and is not used over the normal BLE path. `AT^DFU` is an alternative for entering the bootloader from the application, but app DFU uses the standard buttonless characteristic (`8EC90003`).
- **Initial pairing also works without the Even app or the internet.** G2 builds a session after BLE connection through local DevCfg AUTH → PIPE_ROLE_CHANGE → TIME_SYNC → CFG, and R1 pairs from the start through Android `BluetoothDevice.createBond()` SMP bonding + pairAuth (v2 system subWire 8, payload `01`) → health/system settings status → timeSync → HRV → linkToGlasses. The app finds G2 R and R1 in the scan results and connects and binds both devices automatically with the one-button `startOfflinePairing()`. Unpairing completes locally with G2 DevCfg UNPAIR/factory reset and R1 `removeBond()` + deleting the stored address + G2 UNPAIR (dev=RING). The internet, an Even account, and servers are not required at any stage.

### 3.3 Fully offline pairing procedure (app implementation)

1. Press the **Start G2 + R1 offline pairing** button on the [Devices] tab or the [Tools] tab. The app starts a BLE scan (no EVEN app or account, no prior sign-in).
2. When the scan results contain the G2 right (R) lens (`Even G2_…_R_…` or `_R`) and R1 (`EVEN R1_…`/`B210…`; excluding `DfuTarg`), the app stops scanning and starts both GATT connections. If the L lens is also visible, it automatically establishes the L auxiliary connection (6450/6402) as well.
3. G2: `DevCfg AUTHENTICATION(secAuth=1, phoneType=4)` → `PIPE_ROLE_CHANGE(RIGHT)` → `TIME_SYNC` → `CFG_REQ` → G2 ready. No Even cloud or key.
4. R1: request Android SMP bonding and wait for system pairing to complete with `awaitBond(25s)` (the user accepts the OS pairing confirmation prompt), then pairAuth (v2 system subWire 8, payload `01`; legacy capture `080d 3f0101`) → health/system settings status → timeSync → HRV → G2 ready. When G2 is ready, send `RING_INFO` to G2 and `linkToGlasses(reversed G2 R MAC 6B + reversed G2 L MAC 6B = 12B)` twice to R1 → `linkedToGlasses=true`.
5. When both are ready, the status shows "Complete: G2 + R1 offline pairing/binding". If only one device is found, the app reports partial completion after 45 seconds, and the user can scan or try again.
6. **Unpairing**: For G2, DevCfg `UNPAIR(GLASSES)` + remove local storage/OS bonding; for R1, `removeBond()` + delete stored address/name + send `UNPAIR(RING, reversed MAC)` to G2. Factory reset is G2 `RESTORE_FACTORY`. All of this is offline.
7. **Even without any internet or account**, translation, weather, schedule, notes, quick list, AI, and ASR run against the in-app MockBackend, and BLE authentication uses only the local handshakes above.

## 4. G2 BLE OTA (`G2OtaProto.kt`, `G2OtaUpdater` in `FirmwareUpdater.kt`)

### 4.1 Channels and framing

- DATA service `00002760-08C2-11E1-9073-0E8AC72E1001`: write `…0001`, notify `…0002`.
- CONTROL service `…5450`: write `…5401` (heartbeat only during OTA), notify `…5402`.
- It does **not reuse** the normal app AA codec (`0xAA 0x2C …`). OTA envelope:

```
[0] 0xAA
[1] 0x21
[2] seq (u8, increases by 1 per command/block, resets to 0 on reconnect)
[3] chunkLen (<=232)
[4] totalFrag (total fragment count, minimum 1)
[5] fragIndex (1-based)
[6] sid   (0xC0=CONTROL, 0xC1=BLOCK, 0x80=HEARTBEAT)
[7] flags (0x00)
[8..] chunk
```

- body = `payload || crc16LE(CCITT-FALSE over payload)`; the CRC is appended once at the end of the body.
- Split the body into **fixed 232-byte fragments** (including the last fragment, without avoiding a short tail), and prepend an 8B header to each fragment.
- The first byte of the CONTROL payload is the opcode: `0x00 BEGIN`, `0x01 FILE_CHECK`, `0x02 BLOCK`, `0x03 END`.
- BLOCK transmission first sends a frame with the same seq, `sid=0xC0 payload=02` (marker, 3B body), then sends the 4,096B block as 18 fragments (4096+2B CRC) with `sid=0xC1`.
- Heartbeat uses sid `0x80`, payload `08 0e 10 26 6a 00`, and seq from the shared counter.
- ACK frames are `0xAA 0x12 …`, parsed as: `seq=[2]`, `sid=[6]`, `flag=[7]`, `opcode=[8]`, `status=[9]`, payloadLen=`[3]-2`.
- Status codes: `0 SUCCESS, 1 HEADER_ERR, 2 PATH_ERR, 3 CRC_ERR, 4 TIMEOUT, 5 NO_RESOURCES, 6 FLASH_WRITE_ERR, 7 CHECK_FAIL, 8 UPDATING, 9 SYS_RESTART, 10 FAIL`. The last component END ACK allows `SUCCESS` or `UPDATING/SYS_RESTART`. The schema enum `eOTATransmitCID` is 0 START,1 INFORMATION,2 FILE,3 RESULT_CHECK,4 NOTIFY, and the `eOTATransmitRsp` dump contains 0 SUCCESS,3 CRC_ERR,4 TIMEOUT,5 NO_RESOURCES,8 UPDATING,9 SYS_RESTART,10 FAIL (1/2/6/7 are extended statuses used by public implementations and firmware ACK handling).

### 4.2 Session procedure

1. Validate SHA/structure with bundle `EvenOta.parse` + `assertPinnedLatest`. An invalid bundle writes zero bytes over BLE.
2. Connect G2 OTA GATT (DATA/CTRL write + both notify CCCDs) and request MTU 247. Abort if effective MTU−3 < 240 (less than 243). After a 2.5-second settle, clear the notification queue.
3. Send a heartbeat to the CTRL write characteristic every 12 seconds.
4. Attempt `BEGIN` up to 3 times. On failure, reconnect and start at seq=0.
5. Process the components in TOC order (6 components), up to 3 attempts each:
   - `FILE_CHECK(seq, component.header 128B)` → ACK `SUCCESS`.
   - Send each 4,096B block and wait up to 4 seconds for an ACK with `opcode=2`. If the ACK status indicates failure, resend the same block up to 3 times (NAK retry). **On an ACK timeout, never resend the same block**; restart the entire component from its `FILE_CHECK`.
   - After all blocks, send `END(seq)`. Any status other than `SUCCESS/UPDATING/SYS_RESTART` is a failure.
   - If the END status is `UPDATING`/`SYS_RESTART` for the last component, stop heartbeats, wait 10 seconds (reboot), and disconnect.
6. The app verifies the left/right device by name or MAC to prevent writing to the wrong lens.

The 1000B `pt_ota` log is a separate production/PTP path (cmd 52..55) and is unrelated to BLE EVENOTA. BLE OTA writes 4,096B C1 blocks directly to littlefs, with no separate 1000B conversion point. For 2.5.0.14, the archive has hardwareValidated=false.

## 5. R1 Nordic Secure DFU (`R1DfuProto.kt`, `FirmwareUpdater.kt`)

The 2.5.0 procedure and handler addresses below are the historical baseline. The [2.5.1.0007 package](../../specs/firmware/README.md#r1-2510007) has been checked offline and also contains only an application BIN and DAT. A matching digest does not establish signer authenticity or physical-device compatibility.

### 5.1 GATT and packets

- DFU service `0000FE59-0000-1000-8000-00805F9B34FB`
  - control `8EC90001-F315-4F60-9FB8-838830DAEA50` (write with response + notify)
  - packet `8EC90002-F315-4F60-9FB8-838830DAEA50` (write without response)
  - buttonless `8EC90003-F315-4F60-9FB8-838830DAEA50` (write with response)
- Packets are 20 bytes (the last packet is shorter), and data objects slice the source bytes directly into 20B chunks.
- Response: `[0x60][op][status][payload…]`, with `status=0x01` for success.
- Opcodes: `0x01 CREATE, 0x02 SET_PRN, 0x03 CALC_CRC, 0x04 EXECUTE, 0x05 REQUEST_RECEIPT, 0x06 SELECT`.
- SELECT response payload: u32LE maxSize, u32LE offset, u32LE crc. CALC_CRC response: u32LE offset, u32LE crc (standard CRC-32 over object bytes from 0). The PRN receipt is a response that arrives every 12 packets (op 0x03, status=1, payload offset/crc).
- PRN: initially `SET_PRN(0)`, and after sending the init object `SET_PRN(12)`. Receipt wait timeout is 10 seconds.

### 5.2 Procedure

1. Verify the sizes and SHA-256 pins of `application.dat`/`application.bin` from the external cache against the pinned metadata.
2. In application mode, write `0x01` to the buttonless characteristic (needs response) and wait for disconnect (15 seconds). If already in the bootloader, skip this step. Connect the DFU GATT (FE59 control/packet).
3. `SET_PRN(0)`.
4. **init object (type 1)**:
   - `SELECT(type=1)`. Check `maxSize >= 141`.
   - If `offset>0 && crc32(dat, offset)==select.crc`, resume: if offset==141, EXECUTE immediately; otherwise send packets from offset → confirm `CALC_CRC` matches → EXECUTE.
   - Otherwise `CREATE(1, 141)` → send 141B as 20B packets → `CALC_CRC(offset==141, crc)` → `EXECUTE`.
5. `SET_PRN(12)`.
6. **data object (type 2, application.bin)**:
   - Get `maxSize`/`offset`/`crc` with `SELECT(type=2)`. Do not hardcode maxSize; use the response value (usually 4096).
   - If `offset>0 && crc32(app,offset)!=select.crc`, rewind to the start of the current object (`offset - offset%maxSize`).
   - If offset is on an object boundary (`offset % maxSize == 0`, `offset < size`), the previous object's EXECUTE ACK was lost, so send EXECUTE again. If `offset == size`, send EXECUTE and finish.
   - For each object (up to maxSize): `CREATE(2, len)` → (400ms settle for the first data object) → send 20B packets (verify PRN receipt offset/CRC every 12 packets) → check that `CALC_CRC` matches the object end offset and crc32 → `EXECUTE`.
   - On CRC mismatch or failure, retry the same object up to 3 times after 150ms.
7. After completion, the ring restarts. The app does not reconnect automatically; the user reconnects from the Devices tab.

> **Original image boundary (2.5.0.0005)**: The public R1 package contains only `application.bin`/`application.dat` and no MBR/SoftDevice/bootloader/settings. The app DFU buttonless (`8EC90003`) and Secure DFU object protocol are an app/document contract, and the stock firmware `otaStart` (`0x87FB0`) was confirmed to have an ACK followed by a 2000ms delay + event 4, and the `pairDelete`/storage flush/reboot paths were confirmed. The bootloader's actual signature/CRC verification and object handling cannot be confirmed without the bootloader image ([r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md) section 5, [verification-checkpoints.md](../firmware/verification-checkpoints.md) section 5).

## 6. Known unconfirmed items

- For 2.5.0.14, the EVENOTA crc32c/internal CRC has been verified by implementation and tests, but physical device OTA hardware validation has not been performed (archive `hardwareValidated:false`).
- The 1000B `pt_ota` was confirmed as a separate production/test path (cmd 52..55) and separated from the BLE EVENOTA 4096B block. However, its internal timestamp/file verification details and some transport reply status/timeout constants remain unconfirmed ([g2-ota-security.md](../firmware/g2-ota-security.md) sections 7–8).
- The 93B G2 EFS START was cross-checked in firmware at `FUN_00459040`. Firmware verification uses custom CRC-32C, which differs from the example app's IEEE CRC-32 (including the `fileSize+2` difference, ISSUES). [g2-ota-security.md](../firmware/g2-ota-security.md) section 4.
- The R1 package lacks the bootloader and a trusted verification key. Signature authenticity and physical installation remain unverified.
- The ESDK public key (32B @`0x79B628`)/signature message/status were confirmed, but 14B OTP SN provisioning, the selftest message, and whether consumer use requires it remain unconfirmed ([g2-ota-security.md](../firmware/g2-ota-security.md) section 6).
- The G2 `HealthSleepSegment.state` was confirmed as the schema enum `eHealthSleepState{0 UNKNOWN, 1 AWAKE, 2 ASLEEP}`. Comparing the R1 sleep payload against the app layout and firmware builder found differences such as `[4..7]` stage ratios/`[10..11]` timezone/time in seconds/score initial value 0; the official app's sleep score formula, score writer, and stage encoding remain unconfirmed ([r1-health.md](r1-health.md) sections 2.5 and 7).
- The R1 health multi tail (`0x28`) is known as `(type, value)` pairs, but the exact type code mapping is unconfirmed, so the app stores it raw. The sleep stage type enum (0 awake,1 rem,2 light,3 deep) was confirmed from the app asm.
