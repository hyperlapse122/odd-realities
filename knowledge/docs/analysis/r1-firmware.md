# R1 firmware decompilation and GoMore storage structure

R1 `application.bin` (2.5.0.0005, 619,252 B) is raw ARM Cortex-M firmware. This document summarizes finding the load base, scanning Thumb `ADR` string references, Ghidra headless decompilation, cross-verification with a minimal ELF wrapper and `llvm-objdump`, and the analysis of GoMore `pKey.bin`. For the protocol and app implementation see [gomore.md](../protocols/gomore.md), for the firmware format in general see [firmware-ota.md](../protocols/firmware-ota.md), and for the full 2026-12-16 firmware comparison see [knowledge/docs/firmware/](../firmware/README.md) (especially [r1-runtime.md](../firmware/r1-runtime.md) and [r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md)).

Firmware binaries remain Even Realities property and are not committed or redistributed here. Download the R1 image from the pinned official URL after hash verification with `python3 knowledge/tools/update/fetch_firmware.py ensure --device r1`. The default cache is `$HOME/.cache/odd-realities/firmware`; `EVEN_FIRMWARE_CACHE` overrides it.

## 1. Confirming the load base: 0x27000

`application.bin` is a raw image, not an ELF. Compute the base from the vector table and reset code.

- First vector table word (offset 0): `SP = 0x2003B6C8` (in SRAM range)
- Second word (offset 4): reset vector `0x27489` (Thumb, bit0=1, so the actual address is `0x27488`)
- At file offset `0x488` is the reset code `ldr r0,[pc,#24]; bx r0`. `0x27488 - 0x488 = 0x27000`
- Therefore **load base = 0x27000**. Import into Ghidra as ARM:LE:32:Cortex with base 0x27000.

If this value is wrong, all string/function addresses are off. In the next version, first check the vector table and offset `0x488` (or the file offset pointed to by the reset vector).

## 2. When Ghidra finds no string xrefs

Initially, even when strings such as `pKey.bin` and `gomore store pKey` were found in Ghidra, there were **almost no direct xrefs.** This is because the compiler computed string addresses directly with **Thumb `ADR` instructions** rather than a literal pool.

Procedure:

1. Find the string address by searching memory bytes in Ghidra (`mem.findBytes`).
2. Scan all instructions for Thumb `ADR` operands (scalar/target address) and find instructions that reference the string address range (for example `0x72f80..0x731c0`).
3. Decompile the function containing that instruction with `DecompileAddr`/`GoMoreDump`.
4. Wrap the same image in an ELF and cross-check with `llvm-objdump --triple=thumbv7-none-eabi`.

The scripts used here are in `knowledge/tools/ghidra/`.

| Script | Purpose |
|---|---|
| `DecompileAddr.java` | Decompile the function containing an address |
| `FindGoMore.java` | Search GoMore strings and decompile functions with direct xrefs |
| `FindGoMore2.java` | Scan string candidates/scalar operands (including ADR range checks) |
| `GoMoreDump.java` | Decompile all functions in an address range (`0x72000..0x73400`) and print call references |
| `RefsTo.java` | Decompile references and functions for specific addresses |
| `BranchTo.java` | Scan branch instructions to a specific function |
| `ExportDecompiled.java` / `ListExports.java` | Batch decompile/extract based on a name regex or symbol list |

Ghidra example:

```bash
analyzeHeadless /tmp/ghidra/r1proj r1 \
  -import application.bin \
  -processor ARM:LE:32:Cortex \
  -loader BinaryLoader -loader-baseAddr 0x27000 \
  -scriptPath knowledge/tools/ghidra \
  -postScript GoMoreDump.java
```

- Ghidra string addresses are raw file offset + base. For example, the log string `[RING]gomore pKey len is err:%d` at file offset `0x4bfa4` maps to virtual address `0x27000 + 0x4bfa4 = 0x72fa4`. `pKey.bin` at file offset `0x4c1a8` maps to `0x731a8`.
- GoMore document/function addresses (`FUN_00072dd0`, etc.) are based on base 0x27000.

## 3. Minimal ELF wrapper and llvm-objdump

Do not rely on Ghidra decompilation alone; cross-check instructions with `llvm-objdump`. Wrapping the raw binary in an ELF32 ARM executable makes the vaddr match the base, so `objdump` addresses match Ghidra addresses.

```bash
python3 knowledge/tools/r1/raw_to_elf.py \
  $HOME/.cache/odd-realities/firmware/r1/2.5.0.0005/application.bin \
  /tmp/r1_application.elf --base 0x27000
llvm-objdump -d --no-show-raw-insn --triple=thumbv7-none-eabi \
  --start-address=0x72dd0 --stop-address=0x73200 /tmp/r1_application.elf
```

`knowledge/tools/r1/raw_to_elf.py` produces the following.

- ELF32 little-endian, ARM, ET_EXEC, e_flags `0x5000200` (ARMv5 EABI soft-float)
- One `PT_LOAD`: file offset `0x1000` → vaddr/paddr `base`, filesz/memsz = raw size, R+X, align `0x1000`
- entry point = `base + 0x488` (change with `--entry` if needed)

> Note: simply prepending headers/sections before the payload makes `PT_LOAD` map the ELF headers as raw data and shifts addresses. Place the payload at a separate file offset (0x1000) and set `PT_LOAD.offset` to that position. The repository's script does this.

## 4. Key GoMore functions and strings

Functions found by the Thumb ADR scan:

| Address | Role | Main evidence |
|---|---|---|
| `FUN_00072dd0` | GoMore **pKey storage** | `gomore store pKey`, `gomore pKey len is err:%d`, `gomore store pKey success:%d` |
| `FUN_00073114` | Open/initialize the FAL partition `pKey.bin` | `pKey.bin`, `log flash not find fal partition` |
| `FUN_0007325c` | GoMore **data storage** (pKey + previousData) | `gomore store data len:%d,pkey len:%d`, slot logs |
| `FUN_00072db2` / `FUN_00072da8` | GoMore data flush call sites on shutdown/reset (but `0x72da8` is a stub) | Called from the `thread_manager` shutdown routine `FUN_0004117c`; because `0x72da8` writes 0 to its u16 argument and returns 0, the `FUN_0007325c` slot write is dead code |
| `FUN_0004117c` | `thread_manager` shutdown/reset path | `[RING]reset prepare: sleep settled, flush activity delta + gomore` |
| `FUN_0006a174` | 64B pKey checksum = **CRC-32C Castagnoli** | Called from `FUN_00072dd0`; MSB-first poly `0x1EDC6F41`, init 0, no final XOR, table `0x9e158` |
| `FUN_0006e6fc` / `FUN_0006e3a0` | FAL partition/flash device lookup | Inside `FUN_00073114` |
| `FUN_00089efc` / `FUN_000276c0` | `malloc(0x40)` / `memcpy` | pKey buffer copy |

String offsets (file → virtual address):

| File offset | Virtual address | String |
|---|---|---|
| `0x4bfa4` | `0x72fa4` | `[RING]gomore pKey len is err:%d` |
| `0x4bfe3` | `0x72fe3` | `gomore store pKey is null` |
| `0x4c020` | `0x73020` | `gomore store flash not init` |
| `0x4c060` | `0x73060` | `gomore store malloc failed` |
| `0x4c0a0` | `0x730a0` | `gomore store erase` |
| `0x4c0d0` | `0x730d0` | `gomore store pKey success:%d` |
| `0x4c1a8` | `0x731a8` | `pKey.bin` |
| `0x4c62c` | `0x7362c` | `gomore store data len:%d,pkey len:%d` |
| `0x4c5e0` / `0x4c680` | `0x735e0` / `0x73680` | `gomore store previousData is null/too long` |
| `0x4c6d4` | `0x736d4` | `gomore store start:%d, end:%d` |
| `0x4c788` | `0x73788` | `gomore store read_offset:%d, pKey_head.len:%d` |
| `0x4c7ec` / `0x4c828` | `0x737ec` / `0x73828` | `write_pos` / `write_offset` |
| `0x92790` | `0xb9790` | `[RING]reset prepare: sleep settled, flush activity delta + gomore` |
| `0x8d5e0` | `0xb45e0` | `01PEpKey.bin` |

## 5. Storage behavior inferred from static analysis

The following describes observations from the analyzed firmware version. Hardware behavior has not been confirmed.

Confirmed:

- Only length `0x40` (64B) is stored. The app's `setAlgoKey` header length byte must be 0x40.
- If a header already exists, erase the `0x1000` (4KB) sector and write the 8B `{len, checksum}` header plus the 64B key.
- Error paths match the log strings: null data / flash not init / malloc failed / erase / success:64.

Resolved (2026-12-16):

- `FUN_0006a174` is **CRC-32C (Castagnoli)**. MSB-first, poly `0x1EDC6F41`, init 0, no final XOR, table `0x9e158`. Same parameters as the EVENOTA custom CRC-32C.
- `FUN_00073114` opens FAL `pKey.bin`, and `FUN_0007325c` scans up to 3 slots in 8B header units. Layout: header `[pkeyLen u32][pkeyCrc u32]`@base, pkey@base+8 (4B aligned), slots start at `base+8+align(pkeyLen)` with `{u32 len, u32 reserved=0, data[align(len)]}`, stride `align(dataLen)+8`, max 3 slots, empty slot `0xffffffff`, budget `align(pkeyLen)+align(dataLen)+0x10 < 0x401` (max data 0x3B0=944B for a 64B key). slot2 full heuristic then erase/restore/write. **In stock 2.5.0.0005 this is dead code because of the `0x72DA8` stub**, and the meaning of `reserved` is Unconfirmed. The pKey existence probe is a quirk that reads partition offset+4 (the checksum word).

## 6. `FUN_00073114` / `FUN_0007325c` partition and data storage

- `FUN_00073114`: finds the partition with FAL API `FUN_0006e6fc("pKey.bin")`, obtains the flash device with `FUN_0006e3a0(partition+0x1c)`, and stores `{ready=1, partition, flash_dev}` in global state.
- `FUN_0007325c(data, dataLen)` keeps the pKey and GoMore data (`previousData`) together in the same `pKey.bin` partition.
  - Reads the pkey length (64) from the header and 4B-aligns with `pkeyAligned = (pkeyLen+3)&~3`, `dataAligned = (dataLen+3)&~3`.
  - Checks `pkeyAligned + dataAligned + 0x10 < 0x401` (partition budget 1024B; since `< 0x401`, max data about 944B) and stops after logging `gomore store previousData is too long` if exceeded.
  - Scans up to 3 slots marked with `-1` (empty slot) as `write_pos = 0..2`. Each slot is an 8B header plus aligned data. If no empty slot exists, keep the existing pKey area in a temporary buffer → erase the `0x1000` sector → rewrite the pKey → write `{len, 0}` header and data in a new slot.
  - Confirmed layout: `[pkeyLen u32][pchecksum u32][pkey (4B aligned, 64B)][slot0: len u32 + reserved u32 + data][slot1]...`, max 3 slots, empty slot marker `0xffffffff`.
- `FUN_00072db2`/`FUN_00072da8` are called from the `thread_manager` shutdown path (`FUN_0004117c`), but the slot write does not run because of the `0x72da8` stub.
- **FAL partition table `0xB4520`** (7 entries × `0x40`B, each record magic `"01PE"` (`0x45503130`)@+0, name[24]@+4, device name[24]@+0x1C, offset@+0x34, length@+0x38): `kv.bin@0x0/0x2000`, `health.db@0x2000/0x6000`, `sleep.db@0x8000/0x2000`, `pKey.bin@0xA000/0x1000`, `reserve@0xB000/0x3000`, `ep.bin@0xE000/0x4000`, `log.bin@0x12000/0x12000`. `01PEpKey.bin` is not a separate partition; it is magic `01PE` plus the name `pKey.bin`.
- FDS (Peer Manager) uses 3 pages (12KB) at `[BL_ADDR-0x27000, BL_ADDR-0x24000)`, and FAL `device_flash` uses `[BL_ADDR-0x24000, BL_ADDR)`. `BL_ADDR` is flash `0xFF8` or UICR `0x10001014` (if neither exists, `No bootloader was found`). The exact stock UICR/BL_ADDR is Unconfirmed.

## 7. R1 protocol, settings, and binding firmware observations

### 7.1 Frame/response helpers and dispatch

- `FUN_000863fc(frame)`: if the model `length` field (`*(u16*)(frame+8)`) is `0xc` (12), treats it as no payload and returns 0; otherwise returns `frame+0xc` (payload pointer).
- `FUN_00085ffc(ctx, subWire, flag, serialId, ack)`: builds an 8B response with a 4B header and 4B serialId. Internally calls `FUN_0008606c(ctx, &local_18, 0, 0)`, and the header word is a combination of `subWire`/`flag`/`serialId`/`ack<<2 | 3`.
- `FUN_000891b2(ctx, subWire, type, serialId, payloadPtr, payloadLen)`: response/transmit helper. Continues into `FUN_000862d4(...)`.
- **Dispatch correction (2026-12-16)**: the system subWire table is `0x9EF14` (24 entries `{u16 key,u16 pad,u32 handler}`, lookup `FUN_00086D54` binary search, key `(cmdWire<<8)|subWire`; system cmdWire=0). The previously recorded `0x9EF00` was the end of the adjacent health table. Confirmed pairs:
  `1→0x87f69, 2→0x87ee1, 3→0x89091, 4→0x88f6d, 5→0x88c45, 7→0x88dd1, 8→0x886f1, 9→0x87fb1, 0xa→0x87bb5, 0xb→0x87fd5, 0xc→0x88a41, 0xe→0x880a5(FUN_000880a4), 0xf→0x88a79(FUN_00088a78), 0x10→0x87f35, 0x11→0x88555, 0x12→0x88841, 0x13→0x887cd, 0x7e→0x886d1, 0x7f→0x88535, 0x82→0x88929, 0x83→0x88dbd, 0x84→0x87c15, 0x85→0x8834d, 0x86→0x88965`.
  Separate table values around `0x9eff0~0x9f008`: `0x900, 0x87b01, 0x1, 0x89279, 0x742a9, 0x73e79, 0x74411`.
- Matches the app model: `0xe` healthSettingsStatus(12→wire14), `0xf` systemSettingsStatus(13→wire15), `0x13` pairDelete(17→wire19), `0x84` deleteRingInfo(23→wire132), `0xa` advStart/linkToGlasses(9→wire10). Do not confuse `BleRing1SubCmd` ordinals with wire values.

### 7.2 health/system settings handlers and the 0x34B settings blob

- **Transport layer correction (2026-12-16)**: `pb.tran` `FUN_0002EB48` verifies the outer `[1..4]` with `FUN_0006A174` **CRC-32C (MSB-first poly `0x1EDC6F41`, init 0, no XOR) little-endian** (mismatch with the app's IEEE CRC-32 big-endian, ISSUES). The model parser `FUN_00086C74` checks only `len>=12`/`model[0]=0x64`/`model[2]>=0x64`/`moduleWire` and does not verify CRC16, declared length, or payload boundaries. The transmit CRC16 is `FUN_0006A14C` (poly `0xA001`, init `0xFFFF`, `"123456789"`→`0x4B37`).
- **`FUN_00088a78` (subWire 0x0f, systemSettingsStatus)**:
  - Confirmed SET path: if status byte (`frame+5`) bit1 is set, send `FUN_00085ffc(ctx, 0xf, 1, serial, 0)` ack, then read payload (`0x863fc`) `+4` as `sw_type` and `+5` as `sw_status`. If `sw_type==0`, read the current dcdc state through `FUN_00076a7c()`, and if it differs from the new `sw_status`, call `FUN_00076b2c(new!=0)`, respond with `software_interrupt(0x3f)`, and if new==0 call `FUN_0006b2c8(true,4)`.
  - Logs: `[RING]proto settings get: sw dcdc:%d` (0x88b98), `[RING]proto settings set: sw type:%d, sw status:%d` (0x88be0).
  - The GET path reads the current dcdc state from `FUN_00076a7c()`, logs it, and responds with 12B `[u32 0@0][u8 sw_type=0@4][u8 sw_status=dcdc@5][6 zero]` on sub `0x0F` status `0x03` serial echo (confirmed in 2.5.0.0005).
- **`FUN_000880a4` (subWire 0x0e, healthSettingsStatus)**:
  - The entry `ldrb [r1,#5]; sbfx bit1; adds #1; beq 0x8814e` branches on status byte bit1 (set). The GET path reads current values with `FUN_00076ac4(&enable, &time)`, logs `[RING]proto settings get: health_enable:%d, settings_time:%d` (0x88218), and responds with **12B** `[u32LE settings_time@0][u8 enable@4][7 zero]` on sub `0x0E` status `0x03` serial echo (confirmed in 2.5.0.0005).
  - SET path (after 0x8814e): payload required, first ack (status `0x03`), then log `proto settings:%d, sw_health: %d, kv:%d,%d` (0x88290); if `payload[4]` enable differs from the current value, update the KV blob (`+0x18 bit0`, `+0x20 time`) through `FUN_00076b9c(enable,time)`, then queue a 1B enable event `0x100D`; on failure log `health enable update message send failed` (0x882f0). Matches the app payload with `[0..3]` time and `[4]` enable.
- **0x34B settings blob**: `FUN_00076cc8(handle, buf, 0x34)` checks the size header (`ldrh [r0,#0x14] == 0x34`) and reads 0x34B from `handle+0x18` with a `FUN_000276c0` memcpy.
  - `FUN_00076ac4`: `blob[0x18] & 1` → health_enable, `blob[0x20]` → settings_time.
  - `FUN_00076b9c(enable, time)`: updates `blob[0x18]` bit0 with `bfi`, stores time in `blob[0x20]`, writes through `FUN_00076d00`, and calls `FUN_00076978` (→0x7678c then XOR 1).
  - `FUN_00076a7c`/`FUN_00076b2c` are helpers that read/write the dcdc switch state.
- App wire: `BleRing1HealthSettingsStatus.toBytes`/`BleRing1SystemSettingsStatus.toBytes` build a 24B Uint8Array. health has only `toBytes`/`forHealthEnable` and no `fromBytes`, but the firmware GET response was confirmed as 12B `[u32@0=settings_time, u8@4=health_enable, 7 zero]`. `forHealthEnable` puts the current unix seconds (microseconds/1e6) as time. system has both `toBytes` and `fromBytes` and writes `u32@0=settings_time, u8@4=sw_type, u8@5=sw_status, 6B sw_reserved`; `fromBytes` requires at least 12B and reads bytes4/5 and swReserved. The firmware system GET is also 12B `[u32 0][sw_type 0][sw_status=dcdc][6 zero]`.

### 7.3 pairDelete / deleteRingInfo / linkToGlasses handlers

- **pairDelete (`0x13`, `FUN_000887cc`/0x887cd)**: log `CMD_SYSTEM_PAIR_DELETE: unpair (delete BLE bonds only, then reboot)` (0xb9160), then ack (`0x85ffc` sub 0x13, flag1, ack0), call `FUN_000806b4(0x64)`, and call `FUN_0002f714(0x8000)`. Inferred to use a delay of 100 and a reboot event.
- **deleteRingInfo (`0x84`, `FUN_00087c14`)**: obtains the payload pointer and computes `frame length - 12` as the payload length.
  - There are a length 0 branch (0x87c52), a length 1 branch (0x87c82), and an other branch (0x87c7e).
  - For length 1, only payload[0] 1 or 2 is allowed; anything else leads to the `CMD_SYSTEM_DELETE_RING_INF invalid type: %d` log, and other lengths lead to `CMD_SYSTEM_DELETE_RING_INF invalid payload len: %d`.
  - For an allowed type, log `CMD_SYSTEM_DELETE_RING_INF type: %d`, queue `FUN_000909FC(0x2007, [type], 1)`, and send ACK sub `0x84` status `0x03`. If queueing fails, log `CMD_SYSTEM_DELETE_RING_INF storage queue full, type: %d` and send an error ack (status `0x07`). Invalid length/type also returns an error ack.
  - The app's `BleRing1SystemDeleteInfo.toBytes` does not read type from a field and returns a constant 1B `[0x02]`; `deleteRingInfo()` sends it as SET (status 0x02).
- **linkToGlasses/advStart (`0xa`, `FUN_00087bb4`)**: obtains the payload with `0x863fc`; if missing or length `< 12`, sends an error ack (1). Otherwise, after ack 0, `FUN_00053ba4(r4, r4+6)` writes two MAC/len 8B records to `[0x53BDC]+106` RAM, posts event `0x20000` (`0x2F714`) after counter/lock, calls `FUN_000521b0()`, processes the 12B payload with `FUN_0002f480(r1=0x200, r2=0xc, r3=r4)`, and logs `THREAD_BLE_EVT_TARGET_GLASSES_MAC`. This handler and `0x53BA4` contain no FAL/KV/FDS write, so this appears to be a **RAM binding**; persistence across reboot is Unconfirmed.
- **App-side HostMac evidence**: `BleRing1SystemHostMac.toBytes` uses `addAll` to append `_leftMacBytes()` (field_b) to the result of `_rightMacBytes()` (field_7), producing a 12B `Uint8Array`. Each helper calls `StringExt.macToBytes(..., isReserve: true)`. `isComplete` checks that both results are 6 bytes long. `getCurrentGlassesHostMacForRingAdv` is built from the MACs of `BleEvDevice.rightDevice()`/`leftDevice()` (empty string fallback), and `startRingAdvForCurrentGlasses` logs `startRingAdvForCurrentGlasses skipped: glasses mac is incomplete, left=...` and does not transmit when incomplete. The body of `StringExt` is not in the blutter asm, so the evidence that `isReserve:true` reverses the byte order is the existing documentation/call convention and the use of the same helper on the G2 side.

### 7.4 Other R1 firmware observations

- Uses actual BLE SMP bonding based on Nordic Peer Manager: logs `pair auth: wait PM_EVT_CONN_SEC_SUCCEEDED`, `pair auth: link already encrypted, report success`, `factory reset: FDS area erase failed, bonds may persist`.
- `pairAuth` is an app-level handshake after SMP. v2 uses system subWire 8 payload `01`; the legacy capture is `08 0d 3f01 01`. The `pairAuth` handler `0x886F0` always responds with sub 8 status `0x03` 1B 0 and calls `0x531A8(ctx)`/`0x2F480(ctx,2,1,payload)` only when payload[0]==1.
- **getAlgoKeyStatus/setAlgoKey stock behavior (2026-12-16)**: because of a stub, `0x87FD4` responds with 25B zero (status=0, empty UUID); `0x88A40`, when a payload is present, ACKs immediately (status `0x03`) before length validation, queues `[len][key]` to event `0x2004`, and the asynchronous worker `0x3BFA0` calls `0x72DD0(data=payload+1,len=payload[0])`. Even an invalid length gets a successful ACK, but flash does not change. Details are in chapters 3 and 5 of [r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md).
- **Health handler comparison**: health table `0x9EE74` has 19 entries (dispatch `0x86410`), sport `0x9EFF0` has 1 entry (`0x0900`→`0x87B00` sportState only). No temperature cmd3 or sport cmd7/8; HRV measure sub3 is a no-op; test-open/force-awake require status `0x02`; report enable `0x86868` updates only RAM `0x20006844` without an ACK; sleep TST/builder field differences are in chapter 4 of [r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md) and chapter 7 of [r1-health.md](../protocols/r1-health.md).
- `AUTH_DEVICE_PHONE` and `AUTH_DEVICE_GLASSES` roles are separate; G2 uses DevCfg `RING_INFO` + R1 `linkToGlasses` (R/L MAC 12B) for separate binding.
- The AT command surface (`AT^DFU`, `AT^FACRST`, `AT^RESET_RING`, etc.) is for factory/bring-up and is not used on the normal BLE path. App DFU uses the standard buttonless characteristic (`8EC90003`).
- Keep the original DAT and BIN unchanged. In all 17 tested R1 packages through 2.5.0.0005, the DAT stores the BIN SHA-256 in reverse byte order in `fw_hash`. The signature is a separate field. Digest agreement does not verify the signature.
- The R1 health/sleep payload layout from the app asm analysis is documented in [r1-health.md](../protocols/r1-health.md).

## 8. Next-version procedure summary

1. Record the new `application.bin` hash and size in `knowledge/specs/firmware/README.md`.
2. Recompute the **load base and reset code offset** from the vector table and reset vector.
3. Import into Ghidra with the base, and find the previous baseline function addresses/string offsets again in the new image.
4. Confirm new functions/strings with the Thumb ADR/string scan scripts, and cross-check with the ELF wrapper plus `llvm-objdump`.
5. Check whether the `pKey.bin`/`pKey` length/storage slot/checksum path changed.
6. Update [gomore.md](../protocols/gomore.md), [open-questions.md](../reference/open-questions.md), and [evidence-and-confidence.md](evidence-and-confidence.md).
