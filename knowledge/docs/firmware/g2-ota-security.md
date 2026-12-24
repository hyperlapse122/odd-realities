# G2 OTA, bootloader, and EFS/ESDK firmware structure

This document covers the EVENOTA container, BLE OTA processing, bootloader verification and programming, EFS file service, and ESDK authorization verification in the G2 2.5.0.14 original images, with firmware addresses. See [knowledge/specs/firmware/README.md](../../specs/firmware/README.md) for image hashes and versions, and [firmware-ota.md](../protocols/firmware-ota.md) for the app-side transfer procedure.

> Note: This firmware analysis is provided for interoperability and security research. Do not flash modified or unsigned firmware except on devices you own. Send the signed `.dat` file unchanged together with its `.bin` pair, and follow applicable laws and terms.

- Image baseline: `bundle.bin` 4,591,169 B, SHA-256 `f6a55cd1826634830cf054897c9e8dbfa56705054db7e71bafaef1af608b652e`
- Address notation: firmware virtual addresses unless noted otherwise. `s200_main_app.bin` load base `0x438000`, bootloader `0x410000`.
- Evidence levels: **[Confirmed]** bytes/disassembly/decompilation/log strings, **[Proposal]** implementation choice, **[Unconfirmed]** additional evidence required.

## 1. Images and load addresses

| Image | Size | SHA-256 | Load/entry |
|---|---:|---|---|
| `bundle.bin` | 4,591,169 | `f6a55cd1…8b652e` | EVENOTA container |
| `ota/s200_bootloader.bin` | 149,773 | `ecb91896234392e2b98ec80b1ac3ebf4aa27726d3cbed10927edf0b44d83d665` | `0x410000`–`0x43490D`; SP `0x2007FB00`, reset `0x432CB3` (handler `0x432CB2`) **[Confirmed]** |
| `ota/s200_firmware_ota.bin` | 3,808,116 | `9cdff7b287143c97ab47defa8f39a13b9aa5899c0b2847420770861d28ebffd9` | 32B EVENOTA preamble + main; app `0x438000`–`0x7D9B54` **[Confirmed]** |
| `s200_main_app.bin` = `s200_firmware_ota.bin[0x20:]` | 3,808,084 | `5cb266685333d6dd69f0ca7c5c60b1a8592fe346a3ee8918e1335b8006e79904` | SP `0x2007FB00`, reset `0x608C0F` (handler `0x608C0E`) **[Confirmed]** |
| `firmware/codec.bin` | 329,884 | `e5991247…baa0d4eb` | FWPK v`0x0206`; GX8002 (not CM55), see [g2-runtime.md](g2-runtime.md) |
| `firmware/ble_em9305.bin` | 211,948 | `91a38f7fc05555f86181ecb22b363e3239bfcaaa2ff6171e98524ae64821eca9` | header version `0x04040200`, total_length `0x33B70`, record_count 4, erase_pages_size 29; separate MCU **[Confirmed]** |
| `firmware/touch.bin` | 34,720 | `c14456cd4d432815d79700b251c9a575f75c76a3710f4148c0df6ddba4cb7ba2` | FWPK container, touch MCU **[Confirmed]** |
| `firmware/box.bin` | 55,784 | `36ca0c13558f252af286ae2b36b5e576d087d21d37b15d778e7da9f502a70374` | `EVEN` wrapper + 55,752B raw; SP `0x20002C88`, reset `0x08000145` (flash base likely `0x08000000`) **[Confirmed/Proposal]** |

Main vector table (`0x438000`): NMI `0x4397A7`, HardFault `0x5D4BB9`, SVCall `0x6189A5`, PendSV `0x61894D` (handler `0x61894C`), SysTick `0x4436BD` (handler `0x4436BC`), default `0x608C2D` (handler `0x608C2C`). Reset `0x608C0E` sets MSPLIM/PSPLIM to `0x2007D000`, sets FPU `CPACR 0xE000ED88 |= 0xF00000`, configures PSP, and enters `0x608C30`/`0x581A4E` (`main`). **[Confirmed]** Detailed boot flow is in [g2-runtime.md](g2-runtime.md) chapter 3.

## 2. EVENOTA container and internal verification

Little-endian. **[Confirmed]**

```
0x00  8   "EVENOTA\0"
0x08  u32 componentCount (5 or 6; 2.5.0.14 = 6)
0x0C  u32 0
0x10  16  build date ASCII ("2026-12-01")
0x20  16  build time ASCII ("16:27:49")
0x30  16  image name ASCII ("s200_v2.5.0.14")
0x40  16*N TOC entry: [u32 entryId 1..N][u32 absOffset][u32 storedSize][u32 customCrc32c]
tocEnd 16  trailer "evenota\0" + 8 zero bytes
first = tocEnd + 16; components are contiguous to EOF
```

2.5.0.14 TOC: `tocEnd=0xA0`, first payload `0xB0`. Entry order and typeId:

| index | typeId | Path | Payload size | custom CRC-32C |
|---:|---:|---|---:|---|
| 0 | 4 | `firmware/codec.bin` | 329,884 | `0x92771122` |
| 1 | 5 | `firmware/ble_em9305.bin` | 211,948 | `0xc074baf7` |
| 2 | 3 | `firmware/touch.bin` | 34,720 | `0x903ca49a` |
| 3 | 6 | `firmware/box.bin` | 55,784 | `0x7d443be0` |
| 4 | 1 | `ota/s200_bootloader.bin` | 149,773 | `0x516caf63` |
| 5 | 0 | `ota/s200_firmware_ota.bin` | 3,808,116 | `0xcd6b4d2f` |

- The first field of a container TOC entry is a 1-based `entryId`, not typeId. The **custom CRC-32C** of each component payload (MSB-first, poly `0x1EDC6F41`, init 0, no final XOR; `"123456789"` → `0xC052A8C8`) must match in both the TOC and the internal header. **[Confirmed]**
- **main (`typeId=0`) 32B preamble**: `u32@0=(flags<<24)|declaredTotalSize`, flags=`0x04`; `u32@4`=standard CRC-32 (zlib) over `payload[8:]` (`0x931f99b6`); `u32@0x10=0xCB`; `u32@0x14=runBase=0x438000`; `u32@0x08/0x0C/0x18/0x1C=0`; `installedImageSize=payload.length-0x20`; `runBase+installedImageSize<=0x7FE000`; `u32@0x20`=initial SP (`0x20000000` range); `u32@0x24`=Reset_Handler (bit0=1, runBase..installedEnd). **[Confirmed]**
- **bootloader (`typeId=1`)**: minimum 8B, SP `0x20xxxxxx`, reset bit0=1, `0x410000 <= reset < 0x410000+size`, and the end must not exceed `0x438000`. **[Confirmed]**
- **charging case (`typeId=6`)**: `0x20B` header + raw image; header has `"EVEN"`@0, `u32BE imageSize`@8 (= `payload.length-0x20` = 55,752), `u32BE additive big-endian word sum`@12; raw is in Cortex-M vector format. **[Confirmed]**
- codec/touch use `FWPK` magic; ble_em9305 uses a separate 4-record header. **[Confirmed]**

## 3. BLE OTA and firmware processing paths

- The BLE channel matches the app/docs [firmware-ota.md](../protocols/firmware-ota.md) 4.1: DATA `…1001` write `…0001`/notify `…0002`, CONTROL `…5450` write `…5401`/notify `…5402`, AA OTA envelope `AA 21 seq chunkLen totalFrag fragIndex sid(0xC0/0xC1/0x80) flags chunk`, CRC-16/CCITT-FALSE at the end of the body, 4,096B blocks (18 fragments), BEGIN/FILE_CHECK/BLOCK/END/result. **[Confirmed/App implementation basis]**
- Firmware receive and processing functions **[Confirmed]**:
  - BLE message router `FUN_004941AC`: SID `0xC0..0xC3` → OTA, `0xC4..0xC7` → EFS.
  - OTA reassembly `FUN_004A48E4`, dispatch `FUN_0044AB3E`/`FUN_0044A9DC`; 0x1020 buffer, CRC16 init `0xFFFF`.
  - OTA control `FUN_004475C4`: BEGIN/FILE_CHECK/BLOCK-marker/END; status response `FUN_00446D08`.
  - Block write `FUN_00448F88`: mode-3 littlefs write, running CRC-32C `FUN_0048A310`, ACK `(C1,2,0)`.
  - END verification `FUN_00449C60`: 4KiB read, size + custom CRC-32C check, deletes the file on failure.
  - Reset/flags `FUN_00484D08(0x55555555)`, `FUN_00446D90(0)`; watchdog `FUN_0044AFEC`.
- **1000B `pt_ota` is a separate path**: `FUN_0048A8FE`→`00490988`/`00490BF8`/`0049106C`/`00490D28`/`00491130`, cmd `52..55` production/test path and is unrelated to BLE EVENOTA 4,096B blocks. 7B subheader (`u16 len+4@+3`, last flag@+5, seq@+6, payload@+7, 2B CRC16 at payload end), payload is 1000B if not last, cumulative ≥5999B, timestamp/CRC verification logs; on the BLE channel it is blocked with `production: ptp ota file packet not supported on ble channel, dropped`. The G2-7 mismatch between the 1000B log and the 4096B envelope is resolved by this separation. **[Confirmed]**
- OTA state machine summary: initial IDLE; BEGIN starts only a new session op0/status0; FILE_CHECK checks the 128B header op1/0 (failure op1/1·7); BLOCK marker op2 → C1 payload ≤4096 (0x1020 buffer, rejects bad CRC16) → file write → op2/0 (failure op2/6); END checks custom CRC-32C/size, then for main responds op3/8 → op4/9 + update flag `0x55555555` + reset, while non-main completes without reset. Keeps heartbeat sid `0x80`; on timeout, the ACK restarts the component from FILE_CHECK rather than retransmitting the same block. **[Confirmed/App contract]**

## 4. EFS file service and notification storage

- EFS routing: `FUN_004941AC` → `FUN_0045AFD4` → `FUN_00459040` (START/C4), `FUN_00459EAC` (DATA/result/C5), `FUN_0045A524` (EXPORT/C6), `FUN_0045B0D2` (CANCEL/C7); transport reassembly/builder `FUN_004FB754`/`FUN_004FBCB4`. **[Confirmed]**
- START 93B firmware layout (`FUN_00459040`, `payload[0]` cid=0): `[0] cid=0; [1..4] u32LE fileType; [5..8] u32LE fileSize; [9..12] u32LE rxFileCrc; [13..92] 80B path buffer`. File types: 0 `user/notify_whitelist.json`, 1 `ANDROID_MSG_JSON_NOTIFICATION` (limit `0x2136`), 2/3 export-only, `0xAA` OTHER_FILE (explicit path). C5 `FUN_00459EAC` writes chunks to the file, C6 `FUN_0045A524` exports 0x1000 chunks, and C7 `FUN_0045B0D2` cancels; logs `fileSize = %d, calc CRC = 0x%x`, `Write & verify OK`. **[Confirmed]**
- **App/firmware mismatch**: Firmware EFS file CRC verification uses custom CRC-32C (`FUN_0048A310`, poly `0x1EDC6F41`, init 0, no final xor), while the first Android example sent IEEE CRC-32 at offset 9. The firmware compares `fileSize` against the C5 payload total (`recvTotalLen`), while that example wrote `data.size+2` at offset 5. `@hyperlapse122/odd-realities-protocol` sends the firmware values. **[Confirmed]**
- **Upload sequence on 2.5.0.14**: the firmware answers on `7402` whether the phone writes to `7401` or `5401`. START on C4 returns `[0, result]`. The DATA header `[1]` on C4 has no reply. Each C5 chunk returns `[1, result]` on C5. The result check `[2]` on C4 returns `[2, result]`, with 0 for an intact file and a nonzero value for a damaged one. Frames with the sync flag `0x20` never reach the file service. Checked on the shipped firmware in Renode (`renode_g2_files.rs`), not on physical glasses. **[Confirmed]**
- Storage: external NOR `MX25U25643G` with littlefs `/ota`,`/user`,`/log`,`/configure`,`/firmware`; FlashDB KV/NV. See [g2-runtime.md](g2-runtime.md) and [g2-protocol-services.md](g2-protocol-services.md) for file, partition, and initial image requirements.

## 5. Bootloader verification, programming, and reset

Bootloader (`FUN_0042E650` manager, `FUN_0042E1B0` worker) **[Confirmed]**:

1. initializes clock, MSPI NOR (`drv_mx25u25643g.c`, `littlefs_mx25u25643g_porting.c`), and littlefs; checks update flag `*DAT_0042E7B0 == 0x55555555` (`FUN_0042E57C`, log `otaFlag = 0x%x`). If the flag is absent, logs `DO NOT need updata firmware, GO TO APP` and jumps to the app.
2. If the flag is present, opens `/ota/s200_firmware_ota.bin` through littlefs and reads the 32B header; checks flag bit `0x04` (bits26..29), logs `runBase` correction `bootMetadataInfo.targetRunAddr = 0x%x(0x%x)`, verifies standard reflected CRC-32 (`FUN_0042E544`, init `0xFFFFFFFF`, final xor) over `declaredSize-8` bytes, and checks the app SP/vector region.
3. `FUN_0042DE40` erases and programs `declaredSize-0x20` bytes from stream offset `0x20` to `0x438000` in ≤`0x1000` chunks with read-back verification. Logs `flash write verify ok/failed`, `updata firmware success SP = 0x%x`.
4. On success `FUN_0042E14A`→`FUN_0042DFE8`: sets `VTOR (0xE000ED08)=runBase`, jumps to `*(runBase+4)` (reset vector), and logs `APP jumpaddr app(0x%x) = 0x%x`/`just jump to app(0x%x)`. On failure it logs `Bootloader ota fail, system reset!!!` and resets.
5. No A/B partitions or rollback slots were found; after the header CRC passes, it overwrites `0x438000` in place. Version comparison strings exist (`Found older minor version...`, `Invalid version...`), but the exact gating path is **[Unconfirmed]**.

Memory/backing map **[Confirmed/Proposal]**:
- MRAM/code: bootloader `0x410000..0x43490D`, app `0x438000..0x7D9B54`, update flag `0x7FE000` (within the 4MiB region `0x400000..0x800000`).
- SRAM `0x20000000`; initial SP `0x2007FB00`, reset stack limit `0x2007D000`; upper bound estimated `0x20080000`.
- External NOR MX25U25643G 32MiB on MSPI, littlefs `/ota`,`/user`,`/log`,`/firmware`; XIP data/font files (`file2xip`, `XIP data start at 0x%x`). XIP window/partition offsets are **[Unconfirmed]**.
- Reset paths: bootloader jump, main END type0 flag set + reset, bootloader failure reset, watchdog/DFU reset. Main startup log `Startup reason: CM55 SW reset`.

## 6. ESDK authorization verification

ESDK is not an Even cloud login; it is a per-connection Enterprise SDK license proof. **[Confirmed]**

- 32B public key @ main VA `0x79B628` (`107aba88cdad39173834afcbb1467889cdae4951e8d3c83ae2739e2815d19b46`), returned by `FUN_0057B7D4`.
- Signed message `FUN_0057B7F0`: 26B domain prefix `0x7A8E8C` = `"enterprise-sdk-license-v1\0"`, `u32BE app_id_len` (1..0x40), app_id, `u32BE 0x0000000E`, 14B chip OTP SN (`FUN_004D4864`/`FUN_004D3228`, `FUN_0044BF70 == 0x0E`). The signature is 64B after base64 decoding.
- Verification `FUN_0057B850`: copies the public key/signature to `0x20364B70`/`0x20364AA0`, calls CryptoCell Ed25519 helpers `FUN_00618AA0`/`0x618B08`/`0x618D74`; strings `CryptoCell Ed25519 self test (RFC 8032)`, `CC_LibInit failed`.
- Submission verification `FUN_0057BAB2`: checks app_id/sig length/connection/OTP SN, then verifies; on success stores `{authorized=1, app_len, app_id}` in RAM `0x20076004+8/9/10`; bad conn gives 6. Status codes (`FUN_0057BE1E`): `0 OK,1 FORMAT,2 SN_MISMATCH,3 SIGNATURE,4 INTERNAL,5 NOT_AUTHORIZED,6 NO_LINK`.
- Self test vectors: pubkey @ `0x79B648` = `3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c`; signature @ `0x7303AC` = `92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00`; `FUN_0057BD78` verifies while touching `0xE000EDFC` (DEMCR bit24) and `0xE0001000` (DWT CTRL bit0). Test message/length is **[Unconfirmed]**.
- Whether the normal consumer path requires ESDK is **[Unconfirmed]**: transport path strings `[efs.tran]------not auth------`, `[ota.tran]------not auth------`, `[ble.msgtx]------not auth------` (`FUN_00482EB0`/`FUN_004A4E5E`) suggest a possible gate, but consumer apps do not use ESDK and it is separate from DevCfg local authentication. The default consumer flow is allowed; adding an ESDK policy switch is safer.

## 7. Execution and verification checkpoints and vectors

- Bundle verification: 2.5.0.14 passes the 6 hashes/CRC/TOC/preamble; a 1-bit flip in payload `0x140` is rejected by custom CRC-32C; corrupt box word sum/header/path/type/contiguity is rejected.
- OTA main: BEGIN→6 FILE_CHECK/blocks→main END `(3,8)`→`(4,9)`→update flag `0x55555555`; after reset, bootloader verify/program logs→`APP jumpaddr app(0x438000)`→new app `Startup reason: CM55 SW reset`.
- OTA failure recovery: bad C1 block CRC16 records nothing to the file; write error ACKs status 6 and restarts the component; END CRC mismatch gives status 7 and deletes the file; watchdog stop aborts the session.
- No-update boot: no flag→`DO NOT need updata firmware, GO TO APP`→app jump.
- EFS/ESDK: 93B START+C5 chunks+result → `[0,0]`,`[1,0]`,`[2,0]` (custom CRC-32C); ESDK signature verification succeeds with the embedded public key, SN mismatch 2, signature error 3, format error 1, connection error 6.
- Determinism: with identical input/seed/time, log order, serialized RAM/flash, and OTA ACK byte sequences must be identical.

## 8. Unconfirmed items and dependencies

- Exact OTA watchdog/fresh-activity timeouts and transport reply status 3/4/5/10, bootloader version comparison/rollback path, and update flag storage controller/persistence details (the location is confirmed as `0x7FE000`).
- MRAM/NOR/XIP address windows, littlefs initial image/partition offsets, and MSPI/PMIC/display/audio/GPIO/CryptoCell register maps.
- GX8002 codec, touch MCU, box MCU, and EM9305 controller images are separate cores/firmware that cannot run directly on the CM55 (see [g2-runtime.md](g2-runtime.md)).
- ESDK signature/license verification details, OTP SN 14B provisioning, and the ESDK self test message will be confirmed after obtaining OTP/official documentation evidence.
