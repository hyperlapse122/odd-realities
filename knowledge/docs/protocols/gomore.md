# GoMore (algoKey) local built-in implementation, protocol, and firmware analysis

This document describes the GoMore health algorithm license (pkey/algoKey) flow analyzed from the Even Realities 2.5.0 app (`com.even.sg`) and R1 firmware (`r1/2.5.0.0005/application.bin`). For the full R1 framing and command tables, see [communication.md](communication.md) section 4; for the firmware format, see [firmware-ota.md](firmware-ota.md); for implementation examples, see `examples/android/`.

> **Note**: The local pkey path is for offline protocol testing. It is not an authentication bypass and does not grant a health algorithm license. Production use requires the appropriate license from the rights holder.

> **Key conclusion**: The GoMore pkey is a **health algorithm license key, not a pairing or authentication key**. This app uses a **local built-in GoMore mode** by default that runs **without** a GoMore server, an Even account, or the internet. At app start, a local engine generates sleep, heart rate, HRV, SpO2, skin temperature, steps, and sports data and displays it immediately, and v2 health/sports RAW frames received from R1 are permanently stored, merged, and exported to a local file as full payload hex. When R1 connects with `status==1`, the app automatically generates a 64-character local pkey and attempts activation with `setAlgoKey` (no official server call).

## 1. R1 2.5.0 v2 protocol (model/transport layer)

The 2.5.0 app uses `BleRing1Model` (12B header) + `BleRing1Transfer` (5B outer). The old 15B capture (`RingProtocol.legacy`) is kept only as a decoder fallback.

```
BleRing1Transfer (outer)
  [0]      0x00
  [1..4]   CRC32 IEEE (zlib) of model, big-endian
  [5..]    BleRing1Model

BleRing1Model (12B header + payload)
  [0]      version = 0x64
  [1]      moduleWire = moduleOrdinal + 1   (system=1, health=2, sport=3)
  [2]      moduleVersion = 0x64
  [3..4]   serialId u16 LE
  [5]      status byte:
             bit0 statusZero   (notify=0, ack=1)
             bit1 getStatus    (get=0, set=1)
             bits2..3 statusAck (ok=0)
  [6]      cmdWire
  [7]      subWire
  [8..9]   length u16 LE = 12 + payloadLen
  [10..11] CRC16 LE (poly 0xA001 / init 0xFFFF, CRC-16/MODBUS family,
                      [10..11]=0 during calculation)
  [12..]   payload
```

Test vectors: `CRC16("123456789") = 0x4B37`, `CRC32("123456789") = 0xCBF43926`. `RingProtocol.decode()` accepts v2 only when **both** the outer CRC32 and the model CRC16 pass; otherwise it interprets the frame as legacy 15B.

> **2.5.0.0005 firmware cross-check (2026-12-16, ISSUES)**: The firmware `pb.tran` `FUN_0002eb48` verifies the outer `[1..4]` with `FUN_0006a174` **CRC-32C (MSB-first poly `0x1EDC6F41`, init 0, no XOR) little-endian** (`"123456789"`→`0xC052A8C8`). This differs from the app implementation above (IEEE CRC-32 big-endian), and both are recorded until a physical device capture is available. Also, the firmware model parser `FUN_00086c74` checks only `len>=12`/model[0]/[2]/moduleWire and does not verify CRC16, the declared length, or payload boundaries. Details are in [r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md) section 1.

### cmdWire / subWire mapping

- `moduleWire = moduleOrdinal + 1` (system 0→1, health 1→2, sport 2→3)
- `cmdWire`: ordinal 0..8 → same, 9(vivo) → 8, 10(sportState) → 9, others 127.
  - In the health module, cmdWire 8 is `vivo` (9), and in the sport module, cmdWire 8 is `sportRunData` (8); the decoder distinguishes them by module.
- `subWire = BleRing1SubCmd.subCmd(cmdOrdinal, subOrdinal)`: non-obvious relative value table (`SUB_WIRE` in `examples/android/app/src/main/java/com/even/kotlin/protocol/RingProtocol.kt`):
  - system: 0→1,1→2,2→3,3→4,4→5,5→6,6→7,7→8,8→9,9→10,10→11(getAlgoKeyStatus),11→12(setAlgoKey),12→14(healthSettingsStatus),13→15(systemSettingsStatus),14→16(deviceSn),15→17(nvRecover),16→18,17→19,18→126,19→127,20→128,21→129,22→130,23→132,41→133,42→134
  - heartRate: 24→1,25→2,27→3,37→4,38→5
  - spo2: 24→1,25→2,27→3,39→4
  - temperature: 24→1,25→2,27→3
  - hrv: 24→1,25→2,27→3,36→4
  - activity: 24→1,26→2
  - sleep: 24→1,28→2,29→3
  - sportRunCtrl: 31→0,32→1
  - sportRunData: 33→0
  - vivo: 35→1,40→2
  - sportState: 34→0

## 2. GoMore flow (official app)

1. After R1 is ready, the app sends a `getAlgoKeyStatus` request: `module=system`, `subWire=11`, no payload, GET (notify=0).
2. R1 response payload: `[status u8][prefix/length u8][UUID UTF-8, NUL padded]`
   - The official `BleRing1GetAlgoKey.fromBytes` reads `payload[0]` as status and passes `sublist(2)` to `Uint8listExt.decodeToString` to **decode payload[2..] as the UUID**. payload[1] is skipped (presumed to be a length or reserved byte; preserved as prefixByte).
   - `status == 1`: pkey not set. `status == 0`: pkey already set.
   - **Measured on 2.5.0.0005 stock firmware**: handler `0x87FD4` has a stub `FUN_00072DA4()` that returns 0, making status=0, and the UUID is also empty, so it responds with **all 25 bytes zero** (`[00][24 zero]`). Therefore, unlike the app's expectation, stock firmware does not send the `status==1` unset signal. `0x72D98`/`0x72D9A`/`0x72DA8` are also stubs.
3. pkey request: `GET /v2/g/health/get_pkey?uuid=<UUID>` (app `ApiServiceHealthExt.getGoMorePKey`, `{"uuid": uuid}` → `Future<Result<String?>>`).
4. `setAlgoKey`: `module=system`, `subWire=12`, payload `[pkey.length u8] + UTF-8 pkey`, **SET** status (method=set, i.e. 0x02).
   - The official `BleRing1SetAlgoKey.toBytes` writes **Dart `String.length` (number of UTF-16 code units)** as the first byte and appends the string's UTF-8 bytes. For an ASCII pkey, the length equals the byte count.
   - R1 2.5.0 firmware requires this length byte to be **exactly 0x40 (64)** and stores/checksums 64B, so the app checks both `String.length==64` and UTF-8 byte count==64 (ASCII) (`gomore pKey len is err:%d`).
   - **Measured on 2.5.0.0005 stock firmware**: the `setAlgoKey` handler `0x88A40`, when a payload is present, sends an **immediate success ACK** (sub `0x0C`, status `0x03`), queues `[len][key]` on event `0x2004`, and the asynchronous worker `0x3BFA0` calls `FUN_00072DD0(data=payload+1,len=payload[0])` to validate the length and store it. A wrong length still ACKs success but is not stored. The flash write is only visible after the event loop runs.
5. When a response arrives, the official app refreshes latest metrics and sleep summaries with `HealthController.refreshAllLatestData()` in step 4 of `_requestRing1InfoImpl`. Instead of the GoMore API, this app runs `refreshHealthAfterGoMore()` at that point to recompute local built-in data and R1 RAW analysis and sends R1 daily data requests (local built-in mode uses the local pkey from step 3).

### This app's implementation: local built-in GoMore (default, no API)

- **Immediately available data**: `GoMoreLocal.buildOfflineHealth()` (`examples/android/app/src/main/java/com/even/kotlin/gomore/GoMoreLocal.kt`) generates deterministic local data with the fixed seed `offline-r1` at app start (controller `init`) (7 nights of sleep, sleep score/stages, HR/HRV/SpO2/skin temperature time series, steps, 2 sport sessions) and fills `R1State` immediately. `R1State.healthSyncStatus`/`goMoreHealthRefresh` shows "Local built-in data (no GoMore API)". This local data and the RAW storage state are preserved across R1 connect/disconnect (`connectRing`/`disconnectRingInternal`).
- **Local pkey activation**: `GoMoreLocal.generateLocalKey(seed)` is the 64-character hex of `SHA-256("gomore-local-v1|" + seed)` (pkey seed priority is ring UUID → serial → `offline-r1`). `ringActivateGoMoreLocal()` prepares the local key and sends it with `setAlgoKey` (subWire 12, `[String.length]+UTF-8`, SET 0x02) when R1 connects. If the `getAlgoKeyStatus` response right after R1 connection is `status==1`, `applyGoMoreKeyInternal()` automatically sends the same local key. `goMoreLocalActive`/`goMoreLocalEnabled` become true **only when setAlgoKey ACKs success or status==0**. The server `/get_pkey` call, account tokens, and the internet are not used.
- **RAW and local data remain usable on activation failure or rejection**: even with an ACK error or R1 disconnected, in-app built-in data and RAW collection keep working. Activation state is distinguished with `goMoreLocalActive`/`goMorePkeyApplied`.
- **Ready-to-use data**: R1 v2 health/sleep/period payload byte layouts and the app cache flow are described in [r1-health.md](r1-health.md). Built-in local data and RAW merge results are displayed immediately in `R1State` (sleep, vital signs, sports, time series) and the UI summary. `goMoreReadyExport()` exports structured JSON without RAW hex (`filesDir/health_ready.json`: source/generatedAtMs/latest/sleepNights/sportSessions/time series) on `Dispatchers.IO`.
- **Permanent RAW storage and analysis**: `GoMoreRawStore` (`examples/android/app/src/main/java/com/even/kotlin/gomore/GoMoreRawStore.kt`) keeps up to 2000 lines in `filesDir/go_more_raw.tsv`, tab-separated, for v2 health/sport frames: epochMs, module, cmd, sub, status, metric, summary, `values`, and **full payload hex**. (append/export/clear are serialized with a mutex + generation/clear-barrier, and the initial load is protected by the mutex and then uses a generation guard so it does not overwrite newer live state; all run on `Dispatchers.IO`). On receipt, frames are merged into `GoMoreLocal.buildOfflineHealth(..., rawFrames)` in timestamp order, but ACK (response) frames are only stored as RAW and not reflected in measured values. RAW analysis updates HR/SpO2/HRV/skin temperature time series, sport sessions, and latest values (temperature is best-effort in 0.01°C units, 3696→36.96°C).
- **UI and actions**: The R1 health section provides ready-to-use sleep, vital sign, and sports summaries and an `Export health data JSON (ready)` button. The GoMore section provides local activation, key status query, local RAW analysis/refresh, RAW export (`filesDir/go_more_raw_export.tsv`), RAW reset (deletes the export file as well), and manual pkey (debug). The old "Cloud API mock" buttons have been removed.
- **Local RAW analysis functions**: `r1HealthAnalyzeRaw()` (alias of the former `r1HealthSyncDemoSeries()`) merges stored RAW frames into the built-in baseline and recomputes time series, latest values, and sports. `refreshHealthAfterGoMore(reason)` runs this local analysis instead of the GoMore API and sends R1 daily data requests sequentially when R1 connects.
- **Differences from the existing official app 4-step flow**: In step 3 the official app gets the server pkey with `GET /v2/g/health/get_pkey?uuid=`, while this app generates a local pkey at that point. The BLE frames (`getAlgoKeyStatus`/`setAlgoKey`) and the firmware 64-character rule are identical.

### Legacy demo pkey functions

Past GoMore server/account mock code has been removed. The Even account concept itself is not used, and GoMore works with only the local pkey, built-in data, and RAW data.

## 3. Reference analysis of the official app GoMore/health server API (this app does not call it)

**The official app's `/v2/g/health/*` is not a GoMore license-only API but the Even app's health cloud API.** Of these, only `/get_pkey` issues the R1 algorithm license; the rest handle user profile/goals, R1 health data upload, period aggregation and sleep report queries, latest values, and data export. The official app stores R1 data in a local Drift DB and renders screens from local aggregation, and when cloud processing is enabled it uploads the same data and synchronizes with server aggregation (`query_window`, etc.). The app also has a debug screen comparing "local Drift aggregation vs backend query_window".

| Method | Path | Function and main parameters/response keys |
|---|---|---|
| GET | `/v2/g/health/get_pkey` | R1 ring `uuid` → issues a 64-character algorithm license pkey |
| GET | `/v2/g/health/get_info` | Query user health profile/goals → `UserHealth{height, weight, metric(0 metric/1 imperial), stepsTarget, caloriesTarget}` |
| POST | `/v2/g/health/update_info` | Update health profile/goals (`caloriesTarget`, etc., `health_detail_edit`, `is_changed`; e.g. reset calorie goal to 300) |
| GET | `/v2/g/health/sleep_report` | List sleep reports (`start,end` or `day`) → `{first_sync_at, reports:[{date,last_sleep_date,updated_at,has_main,naps,...}]}` |
| GET | `/v2/g/health/sleep_stats` | Period sleep statistics → `SleepStatsResult` (`averages`, daily statistics, `vitals`/`heart_rate_reference`, `hrv_reference`, `temperature_reference`, `spo2_reference`) |
| GET | `/v2/g/health/query_window` | Query a period chart/aggregation for one metric (`metric_type`, period `by_day/by_week/by_month`, etc.) → `HealthWindowResult` (`avg_value,bar_chart,body_temp,bucketDtime,data,deep_time,delta_value,display_style,dtime,efficiency,end,floating_bar,light_time,line_with_markers,localDays,max_value,min_value,overallMax,overallMin,overall_avg/max/min/sum,rem_time,scatter_plot,score,sleep,start,sum_value,total_time,type,value,wake_time`) |
| GET | `/v2/g/health/batch_query_window` | Batch query/prefetch `HealthWindowResult` for multiple modules/periods (`metric_type,mode,start,end,v`) |
| GET | `/v2/g/health/get_latest_data` | Query latest value/time per metric (`metric_type,v` → `{value,timestamp}`); used for latest cards for steps/calories/sleep/skin temperature/heart rate/HRV/SpO2 |
| GET | `/v2/g/health/export` | Export period health data (`query`, `realtime`); used by the official app "Export Health data" ZIP (CSV: steps/calories/sleep/skin_temperature/heart_rate/hrv/blood_oxygen) and raw/realtime export |
| POST | `/v2/g/health/push` | Batch upload of daily health data (`ApiServiceHealthExt.postHealthDailyData`): `mmaValues,period,sleepValues,timestamps,values,steps,uint32_values,calories,calories_values,sleep,sleep_values,mma_values,blood_oxygen,resting,active,uint8_values`, etc. The official app uses per-metric debounce for steps/calories/HR/HRV/SpO2 and a disk cache waiting for upload |
| POST | `/v2/g/health/push_sync` | Sleep segment sync upload (`postHealthSleepSync`, `sleepValues`, `hr_period/hrv_period/spo2_period`). After success, the app pulls `sleep_report` again to refresh sleep reports |

- Upload failure handling hint: on `1401` (dirty data) / `1700` (cloud processing disabled) responses, drop the batch and reconcile the local raw record state. There are disk caches `health_pending_upload_v1` and `health_post_request_log_v1`.
- The table above is reference analysis of the 2.5.0 official app asm/strings (`ApiServiceHealthExt`, `HealthCloudSyncService`, `HealthSleepRepository`, `HealthWindowPrefetcher`, `HealthDataExport*`, `GlobalServicePublicExt`). The exact JSON schemas and error semantics of the server implementation are partly unconfirmed, and the new `get_info`/`update_info` were additionally confirmed on 2026-12-16.
- HTTP methods were re-verified on 2026-12-16 via `GlassesEvenApiClient::get/post` calls in `api_service.dart` asm. As a result, `query_window` and `batch_query_window` were written as POST in the initial summary, but the actual calls are **GET + query** (table corrected above). The remaining 9 match the table methods. The machine-readable OpenAPI is `$RESEARCH_DIR/knowledge/specs/app/cloud-api.openapi.json` (external research input).
- This app does not call any of these APIs and uses a local pkey instead of `/v2/g/health/get_pkey`. All past GoMore cloud mock functions/account mocks have been removed. The test `GoMoreLocalTest` (`examples/android/app/src/test/java/com/even/kotlin/gomore/GoMoreLocalTest.kt`) verifies immediate data, local pkey, RAW merge, and RAW store/export/reset without the API.
- For other official app cloud APIs and common authentication headers, the full catalog is in [cloud-api.md](../reference/cloud-api.md).

### 3.1 Official app health data architecture (2.5.0 analysis)

The official app processes health data received from R1 with a **local Drift SQLite database plus optional cloud sync**. The structure below was confirmed from classes, strings, and SQL in `pp.txt`/asm; the example app does not use this structure directly and replaces it with local test doubles and RAW storage.

**7 health modules** (`HealthModuleType`): `0 steps`, `1 calories`, `2 sleep`, `3 skinTemperature`, `4 heartRate`, `5 hrv`, `6 spo2`.

**Local storage**: `HealthLocalDatabase` opens `health.sqlite`. The file name/open error message contains `userId must be non-empty (uuid required for per-user DB isolation)`, separating databases per account. Main tables/columns:
- `health_raw_records`: `user_id, record_key, metric_type, start_time_ms, end_time_ms, timestamp_ms, value_json, raw_payload, source, device_id, upload_status, upload_attempt_count, last_upload_error, created_at_ms, updated_at_ms, uploaded_at_ms`; `(user_id, record_key)` upsert, indexes on `(user_id, metric_type, start_time_ms, end_time_ms)` and `(user_id, upload_status, updated_at_ms)`.
- `health_system_outbox`: queue of changes to project to Health Connect/Apple Health (`status`, `metric`, `next_attempt_ms`, `attempts`, `last_error`, `payload`, `device_id`, etc.).
- `health_export_coverages`: backfill/export ranges based on `/v2/g/health/export` (`user_id, metric_type, day_start_ms, status, fetched_at_ms`).
- Disk caches: `health_pending_upload_v1` (queue for sleep segment/daily chunk uploads, `removeSleepSegments`, `appendDailyChunk`, etc.), `health_post_request_log_v1` (POST request log), `health_point`/`health_window` (chart/period cache and prefetch), and `health_sleep`-related caches.

**Local processing vs cloud processing**:
- When `Health tracking` is enabled in settings, data collected by R1 is sent to the app and processed **on-device**.
- When `Cloud processing & backup` is enabled, the same data is uploaded to the cloud to provide advanced insights, cross-device sync, and backup. When disabled, data is stored only locally and some insights such as productivity score are disabled, and manual sync may be needed when changing or resetting devices (per app string guidance).
- The official app builds local aggregation with `HealthLocalAggregationService`, `HealthRawLocalStore`, `SleepMetricAggregator`, etc., and when cloud processing is active it also uploads to `/v2/g/health/push` and `push_sync` and queries `/v2/g/health/query_window`, `batch_query_window`, `sleep_report`, and `sleep_stats`. The debug screen has a feature to compare local Drift aggregation with backend `query_window` results.
- Upload failures `1401` (dirty data) / `1700` (cloud processing disabled) have handling strings that drop the batch (`sleep-upload: 1700(cloud processing disabled) -> drop sent batch`).

**Health Connect / Apple Health sync**:
- Android settings has `Sync to Health Connect`/`Connect to Health Connect`, and iOS has `Sync to Apple Health`/`Connect to Apple Health` guidance. When enabled, health data from the Even account is added to the device's Health Connect/Apple Health, and only metrics the user allowed are synced in the background. Health Connect permissions can be managed in system settings at any time.
- Health Connect mapping client fields: `steps`, `activeEnergy`(activeCalories), `sleep`, `bodyTemperature`, `heartRate`, `hrvRmssd`(hrvRMSSD), `oxygenSaturation`. Sleep maps to the `HealthConnectSleepStage` array.
- There is guidance to confirm that account data and device Health Connect/Apple Health data belong to the same person. `health_system_outbox` handles platform writes/retries.

**Official app health data export (CSV ZIP)**:
- `HealthDataExportService` merges local records and cloud `GET /v2/g/health/export` (`query`, `realtime`) data to create `Even_health_data_<date>.zip`. The official app requires a signed-in user (`Health data export requires a signed-in user`).
- The ZIP internal path is `Even_health_data/`, with 7 files: `steps.csv`, `calories.csv`, `sleep.csv`, `skin_temperature.csv`, `heart_rate.csv`, `hrv.csv`, `blood_oxygen.csv`.
- Observed CSV headers: general metrics have 4 columns `timestamp,value,source,ty` or 3 columns `timestamp,value,source`; `calories.csv` has `timestamp,value,resting,active,source`; `sleep.csv` has `timestamp,start_ts,end_ts,total_time,wake_time,rem_time,light_time,deep_time,stages,source,tz,body_temp_delta,end_reason,hr_period,hrv_period,spo2_period` (16 columns). Sleep `stages` is verified to be a `type`(0–3) and `half_minutes`(1–2880) structure, and `tz/timezone` must be an IANA name.
- The example app exports structured JSON without RAW hex, `filesDir/health_ready.json`, instead of the official CSV (see the ready-to-use section above).

**Sleep score and sleep debt/need (official app UI basis)**:
- The sleep score is calculated from **main sleep** only, and naps are not included in the score. Evaluation factors include sleep duration (against estimated need), sleep timing consistency, sleep continuity (awake/interruption), deep and REM ratios (against reference ranges), and efficiency/stage balance.
- `sleep_need` (estimated required sleep) and `sleep_debt` (sleep debt) are estimated from recent sleep records and appear only after several days of records accumulate (e.g. strings for hiding need under 5 days, 14-day HRV baseline, etc.). All are general wellness estimates, not medical diagnoses.
- The R1 sleep stage/score source and the G2 `HealthSleepDetail` protocol are separate. The G2 Health proto type sleep state enum was confirmed in the schema as `eHealthSleepState{0 UNKNOWN,1 AWAKE,2 ASLEEP}`, while R1 daily item detail stage codes and the official score formula remain unconfirmed ([open-questions.md](../reference/open-questions.md) R1-3).

**Profile/goals**: `UserHealth{height, weight, metric(0 metric/1 imperial), stepsTarget, caloriesTarget}`. According to the 2.5.0 app guidance, active calories count only energy burned by exercise and movement and exclude resting metabolic rate, and the calorie goal can be reset to match this change (string `Active calories update`).

## 4. R1 firmware evidence (`application.bin` 2.5.0.0005)

### 4.1 Image load and disassembly

`application.bin` is a raw ARM Cortex-M binary (619,252B). The first vector table word is `SP=0x2003B6C8`, the reset vector is `0x27489` (Thumb, actual `0x27488`), and reset code `ldr r0,[pc,#24]; bx r0` sits at file offset `0x488`, so the **load base is confirmed as 0x27000**. When loaded in Ghidra as `ARM:LE:32:Cortex` at base 0x27000, string references did not appear because the compiler computed string addresses directly with **Thumb `ADR` instructions** rather than literal pools. A Ghidra script scanned `ADR` scalar operands to find the GoMore functions, and the same image was wrapped in a minimal ELF32 wrapper for cross-verification with `llvm-objdump --triple=thumbv7-none-eabi`.

Core functions found through string references (`ADR`):

- `FUN_00072dd0`: GoMore **pKey storage** (`gomore store pKey`)
- `FUN_00073114`: open/initialize the FAL partition `pKey.bin`
- `FUN_0007325c`: GoMore **data storage** (`gomore store data/previousData`)
- `FUN_00072db2` / `FUN_00072da8`: GoMore data flush paths on shutdown/reset (called from the `thread_manager` shutdown routine `FUN_0004117c`)

String list (file offsets): `[RING]gomore pKey len is err:%d`(0x4bfa4), `gomore store pKey is null`(0x4bfe3), `gomore store flash not init`(0x4c020), `gomore store malloc failed`(0x4c060), `gomore store erase`(0x4c0a0), `gomore store pKey success:%d`(0x4c0d0), `pKey.bin`(0x4c1a8), `gomore store data len:%d,pkey len:%d`(0x4c62c), `gomore store previousData is null/too long`(0x4c5e0/0x4c680), `gomore store start:%d, end:%d`(0x4c6d4), `gomore store read_offset:%d, pKey_head.len:%d`(0x4c788), `write_pos/write_offset`(0x4c7ec/0x4c828), `[RING]reset prepare: sleep settled, flush activity delta + gomore`(0x92790), `01PEpKey.bin`(0x8d5e0).

### 4.2 pKey validation and storage (`FUN_00072dd0`)

> The C code below is **pseudocode** that summarizes the Ghidra decompilation for readability; actual variable names and helper names were chosen for analysis convenience.

Decompilation summary:

```c
void gomore_store_pkey(uint8_t *data, int len, ..., ...) {
    if (len != 0x40) {                 // 64 bytes ONLY
        log("[RING]gomore pKey len is err:%d", len);
        return;
    }
    if (!fal_partition_opened("pKey.bin"))
        fal_open("pKey.bin");          // FUN_00073114
    if (data == NULL) { log("gomore store pKey is null"); return; }
    if (partition == NULL || flash_dev == NULL) { log("gomore store flash not init"); return; }
    buf = malloc(0x40);                // FUN_00089efc(64)
    if (!buf) { log("gomore store malloc failed"); return; }
    memcpy(buf, data, 0x40);           // FUN_000276c0
    checksum = FUN_0006a174(buf, 0x40); // CRC-32C Castagnoli(MSB-first, poly 0x1EDC6F41, init 0)
    read_u32(flash_dev, partition_offset + 4, &probe); // quirk: checksum word probe, not len
    if (probe != 0xffffffff) {
        flash_erase(flash_dev, 0x1000);
        log("gomore store erase");
    }
    hdr = { .len = 0x40, .checksum = checksum };
    write_header(flash_dev, &hdr, 8);       // offset 0
    write_data(flash_dev + 8, buf, 0x40);   // offset 8
    free(buf);
    log("gomore store pKey success:%d", 0x40);
}
```

- **The pkey accepts exactly 64 bytes**. If it is not 0x40, it logs `gomore pKey len is err:<len>` and does not store it.
- For all 64B it computes checksum `FUN_0006A174` = **CRC-32C Castagnoli** (MSB-first, poly `0x1EDC6F41`, init 0, no XOR) and writes `{len, checksum}` with an 8B header to flash. Test vectors: `"123456789"`→`0xC052A8C8`, 64×`'A'`→`0x405C3FFE`, bytes 0..63→`0xCF41BC26`. The existence probe reads **partition offset+4** (the checksum word), which is a quirk, and if `!=0xFFFFFFFF` it erases the 0x1000 (4KB) sector and rewrites.
- All error paths correspond to log strings: null data / flash not init / malloc failed / erase / success:64.

### 4.3 `pKey.bin` FAL partition and GoMore data storage (`FUN_00073114`, `FUN_0007325c`)

- `FUN_00073114` finds the partition with the FAL API `FUN_0006e6fc("pKey.bin")`, obtains the flash device with `FUN_0006e3a0(partition+0x1c)`, and stores `{ready=1, partition, flash_dev}` in global state. On failure it logs `[RING]log flash not find fal partition` / `...fal flash device`.
- `FUN_0007325c(data, dataLen)` keeps the pKey and GoMore data (`previousData`) together in the same `pKey.bin` partition:
  - Reads the pkey length (64) from the partition header and aligns to 4B with `pkeyAligned = (pkeyLen+3)&~3`, `dataAligned = (dataLen+3)&~3`.
  - Checks the condition `pkeyAligned + dataAligned + 0x10 < 0x401`. It is allowed only within the 1024B partition budget; if exceeded it logs `gomore store previousData is too long` and stops (maximum data about 944B).
  - Scans `pKey.bin` for slots with the `-1` (empty slot) marker as `write_pos = 0..2`, up to 3 slots. Each slot appears to be an 8B header + aligned data; if no slot exists, it reads the existing pKey area into a temporary buffer, erases the 0x1000 sector, rewrites the pKey, and then writes the `{len, 0}` header and data to the new slot.
  - Logs: `data len:%d,pkey len:%d`, `start/end`, `read_offset/pKey_head.len`, `write_pos/write_offset`.
  - Layout (presumed): `[pkeyLen u32][pchecksum u32][pkey (4B aligned, 64B)][slot0: len u32 + reserved u32 + data][slot1]...`; the exact header offsets and checksum algorithm need further verification.
- `FUN_00072db2` is called from the `thread_manager` shutdown path (`FUN_0004117c`, on reset/shutdown), but because `0x72DA8` is a stub (writes 0 to the u16 argument and returns 0), the `FUN_0007325c` slot write is **dead code in stock 2.5.0.0005** (no active slot writes).
- `01PEpKey.bin` is not a separate name but each FAL partition table record at `0xB4520` with magic `"01PE"` (`0x45503130`) + the name `pKey.bin`. The actual partition is `device_flash` offset `0xA000`, length `0x1000`, and the table has `kv.bin@0x0/0x2000`, `health.db@0x2000/0x6000`, `sleep.db@0x8000/0x2000`, `pKey.bin@0xA000/0x1000`, `reserve@0xB000/0x3000`, `ep.bin@0xE000/0x4000`, `log.bin@0x12000/0x12000`. FDS (Peer Manager) is `[BL_ADDR-0x27000, BL_ADDR-0x24000)`, 3 pages (12KB).

### 4.4 App model and firmware cross-check conclusions

| Item | Official app (2.5.0 asm) | R1 firmware (2.5.0.0005) | This app implementation |
|---|---|---|---|
| getAlgoKeyStatus response | payload[0]=status, UUID=payload[2..] | handler `0x87FD4`, **25B zero** (status 0, empty UUID) due to stub | `parseGetAlgoKey` skips 2 bytes and decodes UUID |
| setAlgoKey length byte | Dart `String.length` (UTF-16 units) | allows only exactly `0x40` (64) | writes `pkey.length` + validates 64-character ASCII (`isValidGoMorePKey`) |
| setAlgoKey body | UTF-8 pkey | handler `0x88A40` immediate ACK→event `0x2004`→async worker `0x3BFA0`→64B validation and storage only in `0x72DD0` | UTF-8 pkey |
| Storage location | - | FAL `pKey.bin` (`device_flash+0xA000/0x1000`), `{len=0x40, CRC-32C}+64B`@+0/+8 | Rules shown in UI/docs |
| After key application | `HealthController.refreshAllLatestData()` | - | `refreshHealthAfterGoMore()`: local built-in baseline+RAW recomputation + R1 daily request |

## 5. Unconfirmed items and limitations

- The v2 byte layout and `cmdWire`/`subWire` were verified by blutter asm control-flow reconstruction plus own round-trip tests, but **no cross-check against an actual R1 capture has been done**.
- `FUN_0006A174` was confirmed as CRC-32C Castagnoli, and the `pKey.bin` header/key offsets, FAL partition table (`0xB4520`), and FDS 3-page range were confirmed. `01PEpKey.bin` is magic `01PE`+`pKey.bin`. The meaning of slot `reserved` and actual device capture behavior of the `getAlgoKeyStatus`/`setAlgoKey` stubs are remaining verification items.
- The v2 system dispatch entry points were confirmed: subWire `0x0B`→`0x87FD4` (getAlgoKeyStatus), `0x0C`→`0x88A40` (setAlgoKey), `0xA`→`0x87BB4` (linkToGlasses), `0x13`→`0x887CC` (pairDelete), `0x84`→`0x87C14` (deleteRingInfo). `linkToGlasses` only binds in RAM (no flash write found), and because stock `getAlgoKeyStatus` returns `status=0`, the app's automatic `status==1` trigger does not work on stock. Details are in [r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md) section 5.
- **Firmware acceptance of the local pkey**: Static analysis shows the R1 firmware checks only the pkey length (0x40), checksum, and flash storage, and no server signature verification was found. Therefore activation with a locally generated 64-character pkey is likely, but the firmware could reject it if official server signature/content verification exists but is hidden. Even in that case, RAW collection and local built-in data/analysis keep working.
- **Data displayed immediately by default**: This is a deterministic local baseline usable without hardware or RAW, and is shown in the UI as "Local built-in data (no GoMore API)". Actual measurements are merged when R1 RAW frames arrive (daily item internal layouts that are not yet confirmed are preserved as raw hex/RAW logs).
- **Entering a real server pkey (64 characters) manually** may activate the official GoMore algorithm, but this app uses a local pkey without a server. No account, token, or sign-in exists anywhere in the app.
