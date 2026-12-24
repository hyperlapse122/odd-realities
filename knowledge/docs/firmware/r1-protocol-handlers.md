# R1 protocol framing, dispatcher, and handler baseline

This document covers BLE framing, CRC, ACK, dispatch tables, system/health/sport handlers, and storage/pKey/pairing/DFU behavior in R1 2.5.0.0005 `application.bin`, with firmware addresses. See [communication.md](../protocols/communication.md) chapter 4 for the app-side wire tables, [r1-health.md](../protocols/r1-health.md) for health payload layouts, and [gomore.md](../protocols/gomore.md) for the GoMore flow.

- Addresses are virtual addresses (raw + `0x27000`). Evidence levels: **[Confirmed]**, **[App evidence]**, **[Proposal]**, **[Unconfirmed]**.
- **Key mismatch**: The 2.5.0.0005 firmware verifies the outer transfer with **CRC-32C (poly `0x1EDC6F41`, init 0, no XOR) little-endian**, while the official app asm/example uses IEEE CRC-32 big-endian. Both are recorded until a physical device capture is available, and original-firmware baseline documents follow CRC-32C LE. **[Confirmed/ISSUES]**

## 1. Receive, transmit, and framing

### 1.1 BLE receive port
- `FUN_00085D7C` (`proto_ble_recv`): checks buffer/len, then calls the `*(u32*)(0x20006D5C+4)` callback with `(conn_handle, buf, len)`. `FUN_00086B4C` (`proto_port_init`) zeroes the port struct `0x20006D5C` and registers send callback `0x2EDB9`@+0 and recv callback `0x86C75`@+4, logging `proto_port_init: initialized successfully`. Send `FUN_00085EC0` calls the `0x20006D5C` function pointer. **[Confirmed]**
- BLE event `FUN_00069EB0`: type 3 is forwarded through `FUN_0002EB48(conn, 2, buf, len)`, tx uses `0x2F9EC`/`0x2F728`. The `pb.tran` success callback enqueues type-2 `Thread_MsgRxFromBle`, and consumer `FUN_0003F65C` checks `data[0]>=0x64` before calling `proto_ble_recv`. Type 1 handles `AT^`/other protocols. **[Confirmed/Proposal]**
- System (moduleWire=1) requests are not logged; only moduleWire 2/3 log `ble proto rx:cmd:0x%06x`. **[Confirmed]**

### 1.2 Outer transfer `pb.tran` (`FUN_0002EB48`)
- State struct `0x20006A88` (literal `0x2ED38`), fallback buffer `0x20019218` (2×`0xEF`), maximum packet count `0x10`. **[Confirmed]**
- `len<5` → `[pb.tran]length is too short =%d`, returns `-1`. `buf[0]==0`: single-frame payload=`buf+5`, len-5; expected = LE u32 at `buf[1..4]`; compared with `FUN_0006A174(payload,len-5)` (CRC-32C init 0); on match calls `state+0x18(conn_lo16, type=2, payload, len)`, on mismatch a 6B error to `state+0x0c`. **[Confirmed]**
- `buf[0]` 1..16 accumulates fragments, `>0x10` gives `[pb.tran]PACKET TO LARGE =%d`; `byte0<2` uses the static buffer, ≥2 uses `malloc((byte0+1)*0xEF)`; copies `len-5`, and a repeated `byte0` rewinds the offset of the previous chunk and replaces it; when `byte0==0`, checks the accumulated buffer CRC and completes. **[Confirmed]**
- CRC-32C `FUN_0006A174` table `0x9E158`, `"123456789"` → `0xC052A8C8`; stores the result little-endian in `buf[1..4]`. **[Confirmed]**

### 1.3 Model frame parser (`FUN_00086C74`)
- Checks: `len>=12`, `model[0]==0x64`, `model[2]>=0x64`, `moduleWire(model[1])` in 0..3 or `0x7F`. Dispatch key `(moduleWire<<16)|(cmdWire<<8)|subWire`. Only moduleWire 2/3 log `ble_proto_rx_cmd:0x%06x`. **[Confirmed]**
- **No validation of CRC16, declared length, or actual BLE length**: payload access `FUN_000863FC` returns NULL if the declared length (`model[8..9]`) is 12, otherwise returns `frame+12` and does not inspect the actual received len. Handlers compute the payload length as `model[8..9]-12`. A malformed short payload risks an out-of-bounds read. **[Confirmed]**
- Model header: `[0]=0x64 version`, `[1]=moduleWire` (1 system,2 health,3 sport), `[2]=moduleVersion`, `[3..4]=serialId u16LE`, `[5]=status`, `[6]=cmdWire`, `[7]=subWire`, `[8..9]=declared length u16LE=12+payload`, `[10..11]=CRC16 LE`, `[12..]=payload`. **[Confirmed]**

### 1.4 Transmit builder, status bits, and CRC16
- `FUN_0008606C(conn, desc6, payload, len)`: allocates `12+payload` (`0x89EFC`), builds the model with `FUN_00086A40`, calls send callback `0x85EC0`, frees. Returns 2=null descriptor, 5=both BLE link checks `0x521BC`/`0x52150` are 0, 6=`0x37BB8(conn,desc)` failure, 3=malloc failure (`proto malloc failed, cmd: %d, len:%d`), 4=send failure (`proto_cmd_report: ble send failed, result = %d`). **[Confirmed]**
- `FUN_00086A40`: `model[0]=0x64`, module, `model[2]=*(u8*)(0x20006CDC+module)`, serial, status, cmd, sub, length=`payloadLen+12`, payload copy, `FUN_0006A14C` CRC16 computed with the model CRC field zeroed and stored LE at `[10..11]`. If `status bit0=0` (notification), replaces serial with the incrementing counter at `0x20006CBC`; if `bit0=1` (response/ack), echoes the input serial. **[Confirmed]**
- CRC16 `FUN_0006A14C`: table `0x9DF58`, init `0xFFFF`, reflected poly `0xA001`, no final XOR; `"123456789"` → `0x4B37`. **[Confirmed]**
- 6B descriptor `[status][module][cmd][sub][serial u16LE]`:
  - `0x85FC4`/`0x85FFC`/`0x86034(ctx, subWire, module, serial, ack)`: cmd=0, `status=(ack<<2)|3`; ack=0 → `0x03` OK, ack=1 → `0x07` error.
  - `0x862D4(ctx, cmdSubPacked, module, flag, serial, payload, len)`: `status=(flag^1)|2`; flag=0 → `0x03` response, flag=1 → `0x02` notification/SET-shaped.
  - `0x86316`: `status=flag^1` (flag=1 → `0x00` request/notify, flag=0 → `0x01`).
  - `0x89160(conn, subWire, flag, serial, payload, len)`/`0x891B2` (wrapper): system module=1, cmd=0, `status=(flag^1)|2`.
  - `0x86986` health ack helper: queues event `(param4,param5,param6)` to `0x909FC` and sends a subWire ack (`ack=!success`) only when the request has `bit1=1 && bit0=0` and declared length==12; otherwise ack error 1.
- Event queue `FUN_000909FC(eventId, data, len)`: success 1/failure 0 (all callers check it), copies payload. System handler event IDs `3`, `0x19`, `0x100A`, `0x100D`, `0x2004`, `0x2007`; health events are in §3. Queue depth/capacity is **[Unconfirmed]**.

### 1.5 ACK tracking / `packetAck` (subWire `0x7E`)
- Global ACK table with 32 entries × `0x14`B. clear-all `FUN_00085B44` logs `[RING]ack clear: module=%d cmd=%d sub=%d seq=%d, free param=%p`; timeout sweep `FUN_00085C64` uses **9999ms** based on tick `FUN_000807EC()`, logs `ack timeout: ...`, frees the `entry+0xC` param, then clears. **[Confirmed]**
- Entry: `+0 valid`, `+1 module`, `+2 cmd`, `+3 sub`, `+4 serial u16`, `+8 callback`, `+0xC param`, `+0x10 timestamp`. `FUN_000876B4` removes the matching `(module,cmd,sub,serial)` entry (`ack removed: ...`). **[Confirmed]**
- `packetAck` handler `FUN_000886D0`: requires payload, `module=payload[0], cmd=payload[1], sub=payload[2], serial=u16 payload[4..5]` (payload[3] ignored, no length check), removes the entry and calls callback(param); no response frame. **[Confirmed]**

## 2. Dispatch tables

- **System**: table `0x9EF14`, 24 entries `{u16 key,u16 pad,u32 handler}`, lookup `FUN_00086D54` binary search, key `(cmdWire<<8)|subWire`; system cmdWire=0, so subWire is the key. The `0x9EF00` from earlier notes is the end of the adjacent health table, not the start of the system table. **[Confirmed]**
- **Health/sport**: health `0x9EE74` 19 entries (§3), sport `0x9EFF0` 1 entry key `0x0900`→`FUN_00087B00`. module `0x7F` table `0x9EFF8` key 1→`FUN_00089278` (copies a 9B payload to event `0xF`, no ack). **[Confirmed]**
- **RAM module table** `0x20006CCC` (moduleWire index; no static xref to the initialization code found), moduleVersion table `0x20006CDC` (value `0x64` required). The system handler `0x87B59` registration point is **[Unconfirmed]**. The parser also accepts module 0. **[Confirmed/Unconfirmed]**

System subWire map (`0x9EF14`):

| subWire | handler | Name/summary |
|---:|---|---|
| `0x01` | `0x87F68` | deviceStatus |
| `0x02` | `0x87EE0` | deviceInfo (32B `"2.5.0.0005"`, `"603MV1.9.3"`) |
| `0x03` | `0x89090` | wearStatus |
| `0x04` | `0x88F6C` | userInfo |
| `0x05` | `0x88C44` | systemTime |
| `0x06` | — | touchStatus not implemented (no response) |
| `0x07` | `0x88DD0` | touchSwitch |
| `0x08` | `0x886F0` | pairAuth |
| `0x09` | `0x87FB0` | otaStart |
| `0x0A` | `0x87BB4` | advStart/linkToGlasses |
| `0x0B` | `0x87FD4` | getAlgoKeyStatus |
| `0x0C` | `0x88A40` | setAlgoKey |
| `0x0E` | `0x880A4` | healthSettingsStatus |
| `0x0F` | `0x88A78` | systemSettingsStatus |
| `0x10` | `0x87F34` | deviceSn |
| `0x11` | `0x88554` | nvRecover |
| `0x12` | `0x88840` | powerControl |
| `0x13` | `0x887CC` | pairDelete |
| `0x7E` | `0x886D0` | packetAck |
| `0x7F` | `0x88534` | legacy heartbeat/config (meaning Unconfirmed) |
| `0x82` | `0x88928` | removeRingNotify |
| `0x83` | `0x88DBC` | firmware-only ack stub |
| `0x84` | `0x87C14` | deleteRingInfo |
| `0x85` | `0x8834C` | heartbeat 0x85 |
| `0x86` | `0x88964` | heartbeat 0x86 / reportTime |

## 3. System handler behavior

- **deviceStatus `0x87F68`**: ignores payload/status; 7B response `[b0=FUN_974B4() (default 1), b1=1/2/3 from FUN_9749A/97488, b2=1, b3..b6=0]`, sub 1 status `0x03` serial echo, no log. **[Confirmed]**
- **deviceInfo `0x87EE0`**: responds with sub 2 status `0x03` combining the two 16B fields (version/`603MV1.9.3`) into 32B. **[Confirmed]**
- **wearStatus `0x89090`**: reads wear state from `func_0x51388()`, logs `proto system recv wear status, wear status: %d`, and responds with 1B sub 3 status `0x03`. **[Confirmed]**
- **userInfo `0x88F6C`**: requires payload (no length check); logs `payload[0], payload[1], u16@2, u16@4`; sub 4 ack status `0x03`; event `0x100A` 12B `[payload[1], role(2 if payload[0]==1 else 1), payload[2], payload[4], FF×6, 00 00]` (zero-initialized buffer). **[Confirmed]**
- **systemTime `0x88C44`**: requires payload; tz u16@0, unix u32@2; event 3 12B (current tz/new tz/current unix/new unix from `0x8DE70`/`0x8DE60`); sub 5 ack status `0x03` serial echo; empty notification sub 4 userInfo (`0x862D4(...,4,1,1,0,0,0)` status `0x02`); after checking NV valid `func_0x7EF0C`, logs `nv_data_valid, report nv_recover`/`nv_data_lose, request nv_recover`, and on failure sends `0x7EFD4` or `0x87AB6` (sub `0x11` notification via `0x86316` flag1 status `0x00`). **[Confirmed]**
- **touchSwitch `0x88DD0`**: sub 7 ack/notification `0x891B2(ctx,7,0,0,&zero,1)` serialId=0, status `0x03`, payload 1B 0; `payload[0]==1` logs PHONE and stops, `2` logs GLASSES, and depending on switch_state 0/≠0 calls `0x91B3C(0)`/`0x91CC0()`. **[Confirmed]**
- **pairAuth `0x886F0`**: requires payload; `payload[0]==1` logs PHONE, `0x531A8(ctx)`, `0x2F480(ctx,2,1,payload)`; always sends sub 8 response `0x891B2(ctx,8,0,serial,&zero,1)` status `0x03` 1B 0 (no error ack for other types either). **[Confirmed]**
- **otaStart `0x87FB0`**: no payload parse; sub 9 ack status `0x03`; 2000ms blocking delay `FUN_000806B4`; event 4 `FUN_0002F714` (proposed meaning: OTA/bootloader reset). **[Confirmed/Proposal]**
- **linkToGlasses `0x87BB4`**: requires payload pointer + length (`model.length-12`); if length<12, sub `0x0A` error ack (`0x85FFC(...,0x0A,1,serial,1)` status `0x07`); success ack status `0x03`; `0x53BA4(payload,payload+6)` writes 2 MAC/len records to RAM global (`[0x53BDC]+106`) and increments the counter and locks (`0x9AA80`/`0x9AAB0`), then event `0x20000` (`0x2F714`), `0x521B0()`, `0x2F480(ctx,0x200,12,payload)`; log `THREAD_BLE_EVT_TARGET_GLASSES_MAC`; **no FAL/KV/FDS write, so it appears to be a RAM binding**; persistence after reboot is Unconfirmed. **[Confirmed/Unconfirmed]**
- **getAlgoKeyStatus `0x87FD4`**: copies 28B template `0x9EFD4` (`[01,00...]`) → since `FUN_00072DA4()` returns 0, payload[0]=0, `0x72D98` is not called, the 28B buffer is zeroed and then `0x72D9A`; copies 24B to payload+1; `0x8756E` responds with sub `0x0B` **25B** (`[status 0][24 zero]`) status `0x03` serial echo. The stock response is 25 zero bytes. Log `[RING]sta:%d, devid:%s`. **[Confirmed]**
- **setAlgoKey `0x88A40`**: requires payload (no response if absent); immediately sends sub `0x0C` status `0x03` serial echo ACK, then copies length byte+key to the event queue via `FUN_000909FC(0x2004, payload, payload[0]+1)`; this handler has no 0x40 check (async path §5). The ACK succeeds regardless of length. **[Confirmed]**
- **healthSettingsStatus `0x880A4`**: GET (bit1=0) reads enable/time through `FUN_00076AC4` and logs `proto settings get: health_enable:%d, settings_time:%d`; sub `0x0E` status `0x03` serial echo responds with **12B** `[u32LE settings_time@0][u8 enable@4][7 zero]`. SET (bit1=1) requires payload, first sends ack (status `0x03`), logs `proto settings:%d, sw_health: %d, kv:%d,%d`, and if `payload[4]` enable differs from the current value, updates the KV blob (`+0x18 bit0`, `+0x20 time`) through `FUN_00076B9C(enable,time)` and queues event `0x100D` 1B enable; failure log `health enable update message send failed`. **[Confirmed]**
- **systemSettingsStatus `0x88A78`**: GET: `FUN_00076A7C` (blob byte `+0x18 bit1` dcdc), logs `proto settings get: sw dcdc:%d`, 12B response `[u32 0@0][u8 sw_type=0@4][u8 sw_status=dcdc@5][6 zero]`. SET: first sends ack status `0x03`, requires payload, logs `proto settings set: sw type:%d, sw status:%d`, and only when `sw_type==0` and payload[5] differs from the current value does it commit KV via `FUN_00076B2C(new!=0)`; it proceeds only if `svc #0x3F` (0x88B78) returns 0, and if new==0 calls `FUN_0006B2C8(true,4)`. **[Confirmed]**
- **deviceSn `0x87F34`**: reads KV blob `0x7EE64`/`0x76CC8` (0x7C B); if stack offset 0x3D is 0xFF/absent, returns 15B of 0xFF, otherwise copies 15B from blob offset 0x1F; sub `0x10` status `0x03` serial echo 15B response; no log. **[Confirmed]**
- **nvRecover `0x88554`**: requires payload; logs `CMD_SYSTEM_NV_RECOVER cmd: %d, len: %d, crc: %d` (payload[0] cmd, u16@1 len, u16@3 crc). cmd=2,len=0x74: compares the local NV blob CRC16/IBM (`0x6A14C`) with payload[3..4], then responds `{cmd=2,len=0x74,crc16}` via `0x87668`; when the CRC matches or data is fetched, validates battery type@0x61, voltage comp s16@0x63, ring size@0x65, product BSN/SN, temp cal 6B@0x43..0x48, and acc cal 6B@0x49..0x4E, then writes and commits through `FUN_00076D00`. Logs `crc mismatch, expected/calc`, invalid battery_type/voltage_compensation/ring_size/product_bsn_len, set battery type/... **[Confirmed]**
- **powerControl `0x88840`**: requires payload; if payload[0] is 0/>3, sub `0x12` error ack (`ack=1` status `0x07`); for 1..3, ok ack (status `0x03`), 100ms delay, 1→`FUN_000981CC(2,2,1,0)`, 2→`FUN_974D4`/`FUN_8DE60`/`FUN_76A3C` then `FUN_000981CC(1,2,1,0)`, 3→logs `CMD_SYSTEM_POWER_CONTROL: recovery, post EVENT_SYSTEM_RESUME_SETTING` then `FUN_000981CC(0xB,2,5,0)`. **[Confirmed]**
- **pairDelete `0x887CC`**: no payload parse; logs `CMD_SYSTEM_PAIR_DELETE: unpair (delete BLE bonds only, then reboot)`; sub `0x13` status `0x03` ack; 100ms delay; event `0x8000` via `0x2F714` (the handler itself does not delete bonds; proposed meaning: delayed/reboot event). **[Confirmed/Proposal]**
- **removeRingNotify `0x88928`**: requires payload; sub `0x82` status `0x03` ack; `0x76B60(0)`, `0x98090(&ctx,&arg)`, `0x53A74(&ctx,arg&0xFF)` (meanings Unconfirmed). **[Confirmed/Unconfirmed]**
- `0x83` `0x88DBC`: sub `0x83` status `0x03` serial echo, no payload/log (firmware-only stub). **[Confirmed]**
- **deleteRingInfo `0x87C14`**: requires payload pointer+length; if payload is absent or length≠1, logs `CMD_SYSTEM_DELETE_RING_INF invalid payload len: %d` and sends error ack (status `0x07`); if type is not 1/2, logs invalid type and sends error ack; for a valid type, logs `CMD_SYSTEM_DELETE_RING_INF type: %d`, queues event `0x2007` 1B type (`0x909FC`), on queue failure logs `storage queue full, type: %d` and sends error ack, and on success sends ack status `0x03`. Actual deletion is asynchronous through the event (§5). **[Confirmed]**
- **heartbeat `0x85` `0x8834C`**: declared length==14 (payload 2B) and conn handle must equal `FUN_000521B0()`; reads timeout u16 and logs `rx heartbeat 0x0085 conn=%u timeout=%u s (0=off)`; queues event `0x19` 2B timeout, failure log `heartbeat config queue failed`; no ACK. **[Confirmed]**
- **heartbeat `0x86` `0x88964`**: declared length==28 (payload 16B), conn handle match; logs payload[0..1] u16 timeout `rx heartbeat 0x0086 conn=%u timeout=%u s (0=off)`; stores `timeout/30` as u16 at `0x9769C+8`; no ACK. **[Confirmed]**
- `0x7F` `0x88534`: without frame checks, calls `FUN_000713C8(0x5286D,0)` then tail-calls `FUN_000711B8(0x5286D,ctx,0x7800)` (proposed legacy heartbeat/config timeout). **[Unconfirmed]**

## 4. Health and sport dispatch and behavior

### 4.1 Handler table and status gates
- Health dispatch `FUN_00086410(ctx, frame)`: `frame[6]=cmdWire`, `frame[7]=subWire`, key `(cmd<<8)|sub`, 19-entry table `0x9EE74` binary search (`FUN_00086D54`), miss gives no response. Responses use `0x85FC4`/`0x8606C`. **[Confirmed]**
- Gates: daily/point/measure require status `bit1=0 && bit0=0` (`0x00`); test-open/close/vivo and sleep force-awake (`0x86604`) require **`bit1=1 && bit0=0` (`0x02`)**; report-enable does not check status bits; sportState requires `bit0=0`. The example app builder and existing documents send test-open/force-awake with status `0x00`, which is a **mismatch**. Recheck with an official app capture is required. **[Confirmed/ISSUES]**

| key | handler | Behavior/event |
|---|---|---|
| `0101` | `0x864F0` | HR daily: ACK `0x101` + event `0x0E` `{0,1,serial}` |
| `0102` | `0x867CE` | HR point: no ACK + event `0x0E` `{0,0,serial}` |
| `0103` | `0x86758` | HR measure: ACK `0x103` + event `0x1002` byte1 |
| `0104/0105` | `0x866F4`/`0x866C4` | HR test open/close via `0x86986`: event `0x1018`/`0x1019`, response sub 0104/0105 |
| `0201` | `0x865C0` | SpO2 daily: ACK `0x201` + event `0x0E` `{1,1,serial}` |
| `0202` | `0x86834` | SpO2 point: event `0x0E` `{1,0,serial}` |
| `0203` | `0x86794` | SpO2 measure: ACK `0x203` + event `0x1004` byte1 |
| `0204` | `0x86884` | SpO2 test open via `0x86986`: event `0x1019`, response 0204 |
| `0401` | `0x86534` | HRV daily: ACK `0x401` + event `0x0E` `{5,1,serial}` |
| `0402` | `0x86800` | HRV point: event `0x0E` `{5,0,serial}` |
| `0403` | `0x86792` | HRV measure: no-op (`bx lr`) |
| `0404` | `0x8672C` | HRV test open via `0x86986`: event `0x1016`, response 0404 |
| `0501` | `0x864AA` | Activity daily: ACK `0x501` + event `0x0E` `{4,1,serial}` |
| `0502` | `0x86476` | Activity all-day: no ACK + event `0x0E` `{4,0,serial}` |
| `0601` | `0x8657A` | Sleep daily: ACK `0x601` + event `0x0E` `{6,1,serial}` |
| `0602` | `0x86604` | Sleep force awake: event `0x100E` 4B current time, no ACK, failure log `0x86668` |
| `0802` | `0x868B0` | Vivo test open via `0x86986`: event `0x1017`, response 0802 |
| `7F01` | `0x86868` | report enable: if no payload 0, else payload[0]!=0, logs `0x8E940`, stores to RAM `0x20006844`, **no ACK** |

- **No handler for cmdWire 3 (temperature)** and **no handler for cmdWire 7/8 (sportRunCtrl/Data)** (no response). `0x86986` also requires declared length==`0x0C` (empty payload), otherwise error ACK. **[Confirmed]**
- **Sport `0x87AD8` + table `0x9EFF0` with 1 entry key `0x0900`→`FUN_00087B00`**: supports only sportState cmdWire 9/subWire 0. Requires `status bit0=0`; SET (`bit1=1`) gives `FUN_00086034(...,0x900,3,serial,3)` error; empty-payload GET builds state with `func_0x44880(&buf,0x900,...)` and responds through `func_0x87938(ctx,&buf,0,serial)`, with no response if the builder fails; nonempty payload gives error 1. No `sport`/`workout`/`exercise` string or code references exist. **[Confirmed]**

### 4.2 Health settings, clear, report enable, and daily test
- Health settings GET/SET are in §3 `0x880A4`; the 12B GET response is confirmed.
- `health clear all` `FUN_0008E23C` (caller `0x40364`): calls `0x74F8C` and, if nonzero, `0x6F064`; initializes HR/SpO2/temp/stress daily caches (`0x64A5C`, `0x663C8`, `0x669B0`, `0x66820`; 0x48 B struct zero+timezone/time), activity cache (`0x6468C`, 0x240 B), and sleep cache (`0x64B6C`, 0x90 B); `0x6564C`/`0x6565C`; zeroes the 24B state and saves through `0x76CA4`. RAM+KV cleanup is confirmed; the internal `health.db` erase is **[Unconfirmed]**. **[Confirmed]**
- report enable `0x86868` stores only the `0x20006844` byte. The only other literal reference to this address is `0x8E1F8` periodic sleep maintenance (`0x20006848`+4 timestamp, calling `0x8F268/0x8FE44/0x8F914/0x8EBF0` at 3-hour = `0x2A30`s intervals), and another notify gate consumer is **[Unconfirmed]**. **[Confirmed]**
- daily test `FUN_0008E43C` (selector 9): fills 24 hourly 3B entries into the HR/SpO2/temp daily caches using RNG `func_0x27608` (HR `rand%0x28+0x3c`=60..99, SpO2/temp synthesis formulas), sets end marker/timestamp; factory/test path. **[Confirmed]**

### 4.3 Sleep live/settlement/builder/notification
- live `FUN_0004E520`: `param_1==0` branch `FUN_4D2C0`: updates sleep status, logs `[SLP][STATUS] old/new/ts`, clears `+0x4C` timestamp or sets `now+0x1c20` (+7200s), calls `0x6B318/0x4BBB0/0x43DC4`, event `0xC` and `FUN_8E0E4(3,...)`; nonzero branch logs `[SLP][LIVE] sleep candidate wear=%u` (`0x513A4`) then `FUN_4DA58(1)`. **[Confirmed]**
- settlement `FUN_0004E7BC`: session guard `FUN_4E490` (flags `+0xEE,+0xF0`, `+0xDC==+0xE0`, stage count `+0xEC!=0`, `(e0-d8)==sum u32 0xC8..0xD4`); on guard failure with flags set, returns if `(e0-d8)>0x1D`, otherwise `discarded short session` (`0x4EAF8`); when valid, `TST=field_CC+field_D0+field_D4` (excludes awake `0xC8`). `TST==0` → `discarded no sleep (TST=0)`; proceeds if `FUN_4E470==0 || TST>0x1D`, otherwise `discarded short sleep (TST<15min)`; **session/TST units are 30s ticks**, threshold `>29` tick = `>=30` tick = 900s = 15 minutes. Without the living confirmation flag `[2]`/`[3]`, `discarded: no living confirmation`. Packet allocation `0x89EFC`, builder `FUN_4E292`, `buf[3]=end_reason`, `FUN_77BAC` once, event `0xD`, success log `sleep report queued: %u-%u stages=%u`, failure logs allocation/build/queue full. **[Confirmed]**
- Sleep payload builder `FUN_0004E292`:
  - `FUN_4E3B0` required size = `0x20 + stageCount` (0 if stageCount>200).
  - `[0]=1 or 2` (from `local_58==0`), `[1]=efficiency`, `[2]=0` (initial value), `[3]=end_reason` (caller), `[4..7]` = 4 stage percentages summing to 100 (`count*100/total`), `[8..9]=body_temp` (`FUN_4E270`: 0 if sample count `+0xE8<120`, otherwise `(sum+5)/10`; input mean 0.001°C → payload rounds to 0.01°C), `[10..11]=timezone i16` (`FUN_8DE70`; linked to app `field_4b` and the reboot fix `*60*1000`), `[12..15]=start_ts`, `[16..19]=end_ts` (`(start_offset+seg)*30` seconds), `[20..29]=total/wake/rem/light/deep` (`FUN_8C1B4(x)=x*30` seconds, 0xFFFF cap), `[30..31]=stageCount`, stage array at `+0x20` by `FUN_8A9F4` (undecoded). **[Confirmed/Unconfirmed]**
  - Difference from app docs: existing `r1-health.md` treats `[4..7]` as reserved and describes durations in minutes, but the firmware records percentages/seconds. The `[2]` score is initialized to 0 in the builder, and no later score writer was found (`0x9109C` only logs). Meaning must be confirmed with a physical device/app capture. **[ISSUES]**
- Notification/storage chain: thunk `0x3BC08`→`FUN_0009109C` (logs `sleep %d-%d...`, efficiency/score/total_time/body_temp `0x9121C/0x91290`, event `0x2000` len `stageCount+0x20`, calls `FUN_00090F00`); `FUN_00090F00` stores to `sleep.db` through `func_0x6616C(data,stageCount+0x20)`, event `0x15`, failure logs `sleep data is null`/`sleep data storage fail`/`sleep ready message send failed; app pull required` (`0x91024`); `0x913FC`/`0x91400` check the link then notify via `func_0x878D4`, failure log `0x91484`/success `0x914E8`. **[Confirmed]**

### 4.4 Measurement, tests, and temperature
- Command-side measurement handlers are in the table; HRV sub3 is a no-op. Internal logs/functions: HR measure `0x3B0A0`/`0x3B0E0`, SpO2 mode `0x3B344`/measure `0x3B550`/`0x3B58C`, stress `0x3B3C8`/`0x3B638`, temp mode `0x3B400`/`0x3B450`, temp measure `0x3B6A0`/`0x3B6D8`, test callback logs HR `0x56E70..0x56FB4`, SpO2 `0x578BE..0x57A3C`, HRV `0x57160..0x57320`, Vivo `0x57BBC`/`0x57C68..0x57D14`. HRV `FUN_47B18` (PPG start+rollback), `FUN_47CC4` (owner/retry, timer `FUN_4762C(0x78)`/`0x8D2B8`); SpO2 timing `FUN_500A8` (skips `0x50563` when health is disabled; second-unit midnight-based timer `0x8C3C0`/`0x8D2B8`). **[Confirmed]**
- Temperature internal unit is confirmed by `0xb8638` `TEMP: sensor_cnt=%d, temp0=%d, temp2=%d, avg=%d (unit: 0.001C)`; GXT310X0 `0x90`/X2 `0x94` on `i2c_2`, enable failure `0x5A964/0x5A9B8`, one-shot/switch logs `0x7464C/0x7472C`, board ID `0x50`; sleep body_temp is 0.01°C. **[Confirmed]**
- Internal sync (`activity_sync`/`hr_sync`/`hrv_sync`/`spo2_sync`): future ts clamp, stale day skip, ACK future/out-of-order rejection, `last_sync` update, flush/alloc failure logs, and `last_sync > now` self-heal. **[Confirmed]**

## 5. Storage, pKey, pairing, binding, and DFU

- FAL partition offsets/sizes, the FDS 3-page range, and `01PE` magic are in [r1-runtime.md](r1-runtime.md) chapter 2.
- **pKey storage `FUN_00072DD0`**: `pKey.bin` partition `0x0A000/0x1000`; 8B header `{u32 len=0x40, u32 crc32c}`@0, 64B key@+8 (`0xA008–0xA047`); if length is not exactly `0x40`, logs `gomore pKey len is err:%d` and returns; checks data null/partition/ready/malloc; CRC-32C `FUN_0006A174` over 64B; the presence probe reads **partition offset+4** (checksum word), and if `!=0xFFFFFFFF`, erases a 4KiB sector and logs `gomore store erase`; after write logs `gomore store pKey success:64`. CRC32C test vectors: `"123456789"`→`0xC052A8C8`, 64×`'A'`→`0x405C3FFE`, bytes 0..63→`0xCF41BC26`. **[Confirmed]**
- **Slot `FUN_0007325C`** (pKey+previousData): header+pkey, slot `{u32 len,u32 reserved=0,data[align(len)]}`, max 3, empty slot `0xFFFFFFFF`, budget `align(pkeyLen)+align(dataLen)+0x10 < 0x401` (64B key, max data 0x3B0=944B), slot2 full heuristic then erase/restore/write; **in stock 2.5.0.0005, `0x72DB2`→`0x72DA8` is a stub (writes u16 0 and returns 0), so this path is dead code**. **[Confirmed]**
- **`setAlgoKey` async storage**: `0x88A40` sends ACK immediately, then passes payload (`[len][key]`) as event `0x2004`; worker `0x3BFA0` logs `storage gm l:%d,k:%s` and calls `0x72DD0(data=payload+1,len=payload[0])`. 63/65B keys also receive a success ACK before storage fails (`gomore pKey len is err`), and flash is unchanged. The stock `getAlgoKeyStatus` response is 25B zero (§3), so it never emits the `status==1` unset signal. **[Confirmed]**
- **Pairing/binding**: Nordic Peer Manager + FDS bond (actual SMP), separate phone/glasses roles; `pairAuth` payload[0]==1 is PHONE; `linkToGlasses` binds payload 12B (2 G2 R/L MACs in reverse order) only in RAM (no flash write found, may be lost after reboot); `pairDelete` 0x13 is ack→100ms→event `0x8000` (bond deletion via the Peer Manager/event path); `deleteRingInfo` wire 0x84 validates type 1/2 and emits event `0x2007`; factory reset confirms the FDS/log erase path but not pKey.bin erase. **[Confirmed/Unconfirmed]**
- **DFU/OTA**: application-side buttonless events are confirmed: event 0 `[RING]Device is preparing to enter bootloader mode.` (`0x5AEA4`)→`0x42AC2`/`0x5A19E`/`0x5A9B0`; event 1 `Device will enter bootloader mode.`, `[RING][power] DFU enter caller=%u reason=%u`, `0x82414(0xA,6,1,0)`/`0x82548`, DFU event persistence `0x6B2BC(10,6,1)` (failure log `DFU event persistence failed`), `0x97700`+log flush (`DFU compress log flush failed`), disconnect log `Disconnected %d links.`, unknown event `Unknown event from ble_dfu_buttonless.`; power reset `0x5609C` state==2 `Power management wants to reset to DFU mode.`/allowed logs. Save/defer gates: `0x544FC` (blocked logs `ota save started, defer bootloader entry`, else `reboot in progress, defer dfu`; returns 1 only when `0x98598()==2`), `0x54448` (`ota save done, continue to bootloader`→`0x7D09C(4)`), `0x40258` (`ota save done, continue dfu shutdown`, `reboot ignored: ota save running`), thread_manager reset barrier (`reset prepare`). `otaStart` `0x87FB0` sends ACK, then 2000ms delay + event 4. Because the bootloader/SoftDevice images are not in the package, **only the stock bootloader's Secure DFU objects (`CREATE/SELECT/CALC_CRC/EXECUTE`), signature verification, and flashing remain blocked**. The app/protocol contract is in [firmware-ota.md](../protocols/firmware-ota.md) chapter 5. **[Confirmed/Blocker]**

## 6. Fixed test vectors

CRC32C = poly `0x1EDC6F41`, init 0, no XOR (`"123456789"`→`0xC052A8C8`); CRC16 = poly `0xA001`, init `0xFFFF` (`"123456789"`→`0x4B37`). Outer = `[00][crc32c LE 4][model]`. **[Confirmed/Verified]**

- deviceStatus GET, serial `0x1234`, status `0x00`, cmd 0, sub 1:
  - model `64 01 64 34 12 00 00 01 0c 00 8b 5e` (CRC16 `0x5E8B`); outer `00 56 5c 87 ff 64 01 64 34 12 00 00 01 0c 00 8b 5e`.
  - Expected response notification payload `[01 01 01 00 00 00 00]`: model `64 01 64 34 12 03 00 01 13 00 7d 70 01 01 01 00 00 00 00` (CRC16 `0x707D`; outer CRC32C LE `a0 e0 2a 08`).
- healthSettingsStatus GET (sub `0x0E`): model `64 01 64 02 00 00 00 0e 0c 00 20 2b`; outer `00 53 d8 aa 05 64 01 64 02 00 00 00 0e 0c 00 20 2b`.
  - Example response (time `0x11223344`, enable 1): model `64 01 64 02 00 03 00 0e 18 00 e5 98 44 33 22 11 01 00 00 00 00 00 00 00` (CRC16 `0x98E5`).
- systemSettingsStatus GET response (dcdc=1): model `64 01 64 02 00 03 00 0f 18 00 05 40 00 00 00 00 00 01 00 00 00 00 00 00` (CRC16 `0x4005`).
- getAlgoKeyStatus stock response: model `64 01 64 02 00 03 00 0b 25 00 f7 c7` + 25 zero bytes (CRC16 `0xC7F7`).
- setAlgoKey request: status `0x02`, sub `0x0C`, model length `13+len`; ACK `64 01 64 <serial> 03 00 0c 0c 00 <crc16>`, event `0x2004` `[len][key bytes]`.
- deleteRingInfo SET payload `[02]`: ACK sub `0x84` status `0x03` serial echo with no payload; event `0x2007` `[02]`; if queue is full, status `0x07`.
- Health handler gates/events/sleep settlement boundaries are in §4; verify temperature cmd3/sport cmd7/8 no-response negative vectors.
