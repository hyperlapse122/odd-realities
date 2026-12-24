# R1 v2 health data layout and app processing

This document describes the byte layout of R1 v2 health response payloads, the 2.5.0 app parsing and cache flow, and runtime enums. For frame/command mapping see [communication.md](communication.md) section 4 and [gomore.md](gomore.md) section 1. The byte offsets in this document are values confirmed from the `fromBytes`/`parse` implementations in the official app `libapp.so` blutter asm, and are **[Implementation basis]** until compared against physical device captures. **2.5.0.0005 firmware cross-check results** are in section 7 below and section 4 of [knowledge/docs/firmware/r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md); differences from the app interpretation are shown together.

## 1. Commands and subcommands

`BleRing1Cmd` ordinals are shared by health/sport.

| ordinal | Name | health wire cmd |
|---|---|---|
| 0 | system | 0 |
| 1 | heartRate | 1 |
| 2 | spo2 | 2 |
| 3 | temperature | 3 |
| 4 | hrv | 4 |
| 5 | activity | 5 |
| 6 | sleep | 6 |
| 7 | sportRunCtrl | 7 |
| 8 | sportRunData | 8 |
| 9 | vivo | 8 (health module) |
| 10 | sportState | 9 (sport module) |
| 11 | healthSetting | 127 (absent from the 2.5.0 transmit table) |

`BleRing1SubCmd` ordinals 0..42: `0 deviceStatus, 1 deviceInfo, 2 wearStatus, 3 userInfo, 4 systemTime, 5 touchStatus, 6 touchSwitch, 7 pairAuth, 8 otaStart, 9 advStart, 10 getAlgoKeyStatus, 11 setAlgoKey, 12 healthSettingsStatus, 13 systemSettingsStatus, 14 deviceSn, 15 nvRecover, 16 powerControl, 17 pairDelete, 18 packetAck, 19 heartbeatPack, 20 ringGlassesHeartbeatPack, 21 ringGlassesShakeHands, 22 removeRingNotify, 23 deleteRingInfo, 24 daily, 25 point, 26 allDayActivity, 27 measure, 28 forceAwake, 29 sleepReportReady, 30 reportEnable, 31 sportRunStart, 32 sportRunStop, 33 sportRunData, 34 sportState, 35 vivoState, 36 hrvTestOpen, 37 heartRateTestOpen, 38 heartRateTestClose, 39 spo2TestOpen, 40 vivoTestOpen, 41 heartbeatV2, 42 reportTime`.

The health module wire sub follows the `RingProtocol.subWire()` table (`gomore.md` section 1). Examples: daily→1, point→2, allDayActivity→2(activity), hrvTestOpen→4, heartRateTestOpen/Close→4/5, spo2TestOpen→4.

> **Measured on 2.5.0.0005 firmware**: The health handler table at `0x9EE74` has 19 entries with **no cmdWire 3 (temperature)** (no response), and HRV measure (sub 3) is a no-op. The sport module table at `0x9EFF0` has only one entry, `sportState` (cmdWire 9/sub 0), with no sportRunCtrl/Data (cmd 7/8). Details and status gates are in section 7.

## 2. Common fragments

### 2.1 PeriodPoint fragment (`BleRing1HealthPeriodPoint.parseTail`)

```
u16 count
count × entry (5B or 6B)
  5B compact: [0..3] timestamp u32 LE, [4] value u8
  6B wide:    [0..3] timestamp u32 LE, [4..5] value u16 LE
```

- `parseTail(tail, wide)` checks with `isValidTail` that **the length is exactly `2 + count * (5 or 6)`**. If not, it returns `null` and the caller treats it as invalid (`PeriodStatus.invalid`).
- Values keep their integer scale. In `toParam`, the period array becomes a `{timestamp:int, value:int}` map.
- Daily/Sleep tails may be preceded by a separate 4B `u32` (field_27/field_97 in the sections below).

### 2.2 Common daily header (`BleRing1HealthDailyFactory._parseDaily`)

Minimum 7 bytes.

```
[0]     u8 itemCount
[1..2]  s16 timezone
[3..6]  s32 baseSec        (reference time, seconds)
[7..]   items
```

- A common daily with the `withLatestData` option enabled has a latest block before items.
  - For a compact item (4B): `[7..10] s32 latest1`, `[11] u8 latest2`, items start at `12`
  - For a wide item (7B): `[7..10] s32 latest1`, `[11..12] u16 latest2`, items start at `13`
  - If the length is shorter than `12/13`, return `null`.
- If residual bytes after items are `1..3`, return `null`. If `4` or more, read the `u32` at the end of items and keep it in the Daily field; if more than 4B remain, parse the rest as a PeriodPoint fragment (option `readPeriodTail`). A tail parse failure does not discard the whole Daily; it becomes an empty period list plus the `invalid` status.
- Daily object fields: `field_7=timezone`, `field_f=baseSec`, `field_1b=itemCount`, `field_23=items`, `field_27=the u32 after items`.

### 2.3 ActivityDaily (`BleRing1HealthActivityDaily`)

Items are 7 bytes, and the count is the header `itemCount` (u8). `withLatestData` is not used.

```
item (7B):
  [0]     u8  slot            (10-minute slot; timestamp = baseSec*1000 + slot*10*60*1000)
  [1..2]  s16 steps
  [3..4]  s16 actKcal         (active calories)
  [5..6]  s16 allKcal         (total calories)
```

- `allTimestamps` = `baseSec*1000 + slot*600000` ms for each item.
- `allSteps`/`allKcal`/`actKcal` are lists of each item's `steps`/`allKcal`/`actKcal` converted to double.

### 2.4 CommonDaily (`BleRing1HealthCommonDaily`)

Hourly average/max/min value arrays. `parseCommonDaily(payload, wideValues, withLatestData)`.

```
item compact (4B, wideValues=false):
  [0] u8 hour, [1] u8 avg, [2] u8 max, [3] u8 min
item wide (7B, wideValues=true, HRV daily):
  [0] u8 hour, [1..2] s16 avg, [3..4] s16 max, [5..6] s16 min
```

- Values become doubles unchanged from integers. `toMap` builds `{avg, max, min}` keys and does not put hour in the map.
- `allTimestamps` = `baseSec*1000 + hour*3600*1000`.
- The push service passes `withLatestData=true` when calling `parseCommonDaily`, and the wide flag is true only when `cmd == hrv`. The two latest block values are passed to the CommonDaily constructor, but there are no `toParam` keys, so the exact field names and units remain unconfirmed.

### 2.5 Sleep (`BleRing1HealthSleep.fromBytes`)

Minimum 32 bytes. All integers are little-endian.

```
[0]      u8  sleepType        (0 long, 1 short)
[1]      u8  efficiency
[2]      u8  score            (the app reads it as the sleep score; the firmware builder writes an initial value of 0)
[3]      u8  end_reason
[4..7]   u8  reserved/unknown (app internal field_23/2b/33/3b, not in toParam)
[8..9]   u16 body_temp
[10..11] s16 field_4b         (official field name unconfirmed; _isReboot1970SleepRange uses it as a minute offset start_ts*1000 + field_4b*60*1000)
[12..15] u32 start_ts         (seconds)
[16..19] u32 end_ts           (seconds)
[20..21] u16 total_time       (minutes)
[22..23] u16 wake_time
[24..25] u16 rem_time
[26..27] u16 light_time
[28..29] u16 deep_time
[30..31] u16 stageCount
[32..]   stageCount × 3B:
           [0] u8 stageType   (0 awake, 1 rem, 2 light, 3 deep)
           [1..2] u16 half_minutes
[32 + 3*stageCount .. +3] u32 trailing (field field_97, used for reboot time correction)
tail (after that):
  u16 hrCount;  hrCount × 5B compact PeriodPoint
  u16 hrvCount; hrvCount × 6B wide PeriodPoint
  u16 spo2Count; spo2Count × 5B compact PeriodPoint
```

- `fromBytes` returns `null` if `len < 32`. With `base = 32 + 3*stageCount`, if `len < base` it skips stage parsing and creates an empty list. `field_97` (the u32 after stages) is read only when `len >= base+4`, otherwise it is `null`. The period tail calls `_parsePeriods` only when `len > base+4`; otherwise the 3 period types are empty lists plus the `absent` status. It becomes `invalid` only when tail parsing (`_parsePeriods`, minimum 6B) returns `null` or the three counts/array lengths do not match.
- `toParam` mapping is `field_b→efficiency, field_13→score, field_1b→end_reason, field_43→body_temp, field_53→start_ts, field_5b→end_ts, field_63→total_time, field_6b→wake_time, field_73→rem_time, field_7b→light_time, field_83→deep_time, field_93→stages, field_9b→hr_period, field_9f→hrv_period, field_a3→spo2_period`, and `toRawParam` adds `field_a7` (PeriodStatus) under the `_period_status` key. Period status is `0 absent, 1 valid, 2 invalid`.
- `_fixRebootSleep` shifts reboot packets whose `start_ts` is near 1970 to the current time. There is a path that discards abnormal ranges by comparing `end_ts` and `field_97`. `_shiftSleepToNow` corrects the time based on `start_ts`, `end_ts`, and `field_97`.
- There is no sleep score formula in the app. The official app displays and stores the `score` from `payload[2]` as is.
- **Firmware builder `FUN_0004E292` cross-check (2026-12-16, ISSUES)**: The builder writes `[0]=1 or 2`, `[1]=efficiency`, `[2]=0 initial value`, `[3]=end_reason`, `[4..7]=4 stage percentages (sum 100, count*100/total)`, `[8..9]=body_temp 0.01°C`, `[10..11]=timezone i16`, `[12..15]=start_ts`, `[16..19]=end_ts`, `[20..29]=total/wake/rem/light/deep seconds (×30, 0xFFFF cap)`, `[30..31]=stageCount`, and the stage array at `+0x20` (`FUN_8A9F4` not decompiled). That is, `[4..7]` is not reserved but stage ratios, `[10..11]` is the timezone, and the time fields are recorded in **seconds** per the firmware. The score writer that fills `[2]` has not been found yet (`0x9109C` only logs), and the correspondence between `[0]` 1/2 and the app enum needs a physical device capture. `[8..9]` rounds the 0.001°C average to 0.01°C as `(sum+5)/10` only when sample count `+0xE8>=120`.

### 2.6 Point (`BleRing1HealthPoint.fromBytes`)

Minimum 8 bytes.

```
[0..1]  s16 timezone
[2..5]  s32 timestampSec
[6]     u8  state             (0 fail,1 success,2 notWear,3 notStationary,4 timeout)
[7]     value:
          len 8..9  -> u8  value
          len >= 10 -> s16 value
```

- `state` goes through `BleRing1HealthPointState.fromCode`. The app stores the enum name string as the sample `state` value.

### 2.7 ActivityAllDay (`BleRing1HealthActivityAllDay.fromBytes`)

Minimum 12 bytes (the length gate in the app code). Actual field access reads up to 14 bytes.

```
[0..1]  s16 timezone
[2..5]  s32 timestampSec
[6..9]  s32 steps
[10..11] s16 calories          (HealthModuleType.calories sample value)
[12..13] s16 extra             (field field_27, unused in app cache samples)
```

## 3. 2.5.0 app receive handling and cache

`HealthGlassesPushIngest` in `even/pages/main_screen/tab_page/health/service/health_glasses_push_service.dart` handles NOTIFY health frames.

- `ring1Notify-point` path (`sub=point`):
  - Parse the payload with `BleRing1HealthPoint.fromBytes`. Failure log: `[HealthSync] ring1Notify-point: parse BleRing1HealthPoint failed, cmd=`.
  - On success, `_cachePointSample()` creates a `HealthPointSample`.
  - `source = "ring_notify_point"`, `state = PointState.name`, `timezone = point.timezone`, `tsMs = point.timestampSec > 0 ? *1000 : nowMs`, `value = point.value(double)`.
- all-day activity path:
  - Parse with `BleRing1HealthActivityAllDay.fromBytes` and create two samples. `source = "ring_notify_all_day"`, `state = "summary"`, `timezone = allDay.timezone`, `tsMs = allDay.timestampSec > 0 ? *1000 : nowMs`.
  - Sample 1: `HealthModuleType.steps`, `value = steps`. Sample 2: `HealthModuleType.calories`, `value = calories`.
  - Log: `[HealthSync] ring1Notify-point: cached all-day steps=.., actKcal=.., ts=..`.
- Common failures: `ring_point_parse_failed` (with data/module maps via `HealthSyncLogger.w`), `ring1Notify-point: parse BleRing1HealthActivityAllDay failed`.
- daily path (`daily` notify): sleep uses `parseSleepDaily`, activity uses `parseActivityDaily`, and temperature skips after logging `ring_daily_skip_reserved_temperature`. Other common daily frames parse with `parseCommonDaily(withLatestData=true, wide=cmd==hrv)`. Failure log `ring_daily_parse_error: cmd=.., error=..`, and on null `ring_daily_null`. Parse results flow to `_persistDailyPacketToLocalDb` and `_handleRing1HealthDailyDataFromNotify`.
- `HealthPointSample` fields: `tsMs (int), value (double), state (String), timezone (int), source (String)`. `toJson` keys are `tsMs, value, state, timezone, source`.
- `HealthPointDayRecord` wraps the per-day sample list and stores it as JSON.
- `_tsSecToMsOrNow(tsSec)`: if `tsSec > 0`, `tsSec * 1000`, otherwise current epoch ms.

## 4. App runtime enums and key mapping

### 4.1 `BleRing1Cmd`/`BleRing1SubCmd`/health status

- `BleRing1Cmd`: 0 system, 1 heartRate, 2 spo2, 3 temperature, 4 hrv, 5 activity, 6 sleep, 7 sportRunCtrl, 8 sportRunData, 9 vivo, 10 sportState, 11 healthSetting.
- `BleRing1Module`: 0 system, 1 health, 2 sport, 3 testable.
- `BleRing1HealthPointState`: 0 fail, 1 success, 2 notWear, 3 notStationary, 4 timeout.
- `BleRing1SleepStageType`: 0 awake, 1 rem, 2 light, 3 deep.
- `BleRing1SleepType`: 0 long, 1 short.
- `BleRing1HealthPeriodStatus`: 0 absent, 1 valid, 2 invalid.
- `BleRing1DeleteInfoType`: 0 eventPoint (the wire payload type is sent by `BleRing1SystemDeleteInfo.toBytes` as the constant `0x02` 1B).
- `BleRing1StatusMethod`: 0 get, 1 set (sent as model status bit1).
- `BleRing1CmdFailureCause`: 0 dispatchRejected, 1 writeFailed.
- `RingPairDeleteOutcome`: 0 skipped, 1 writeFailed, 2 ackFailed, 3 acknowledged.
- `HealthPointDebugType`: 0 steps, 1 calories, 2 sleep, 3 heartRate, 4 hrv, 5 temperature, 6 spo2. Do not mix it with the `BleRing1Cmd`/record-key order, which differs.

### 4.2 `HealthModuleType`

| ordinal | Name |
|---|---|
| 0 | steps |
| 1 | calories |
| 2 | sleep |
| 3 | skinTemperature |
| 4 | heartRate |
| 5 | hrv |
| 6 | spo2 |

Record-key string mapping (separate order): 0 `steps`, 1 `calories`, 2 `sleep`, 3 `body_temp`, 4 `heart_rate`, 5 `hrv`, 6 `blood_oxygen`.

### 4.3 Export and aggregation keys

- The 16 ZIP row keys in `health_data_export_zip_worker.dart`: `timestamp, start_ts, end_ts, total_time, wake_time, rem_time, light_time, deep_time, stages, source, tz, body_temp_delta, end_reason, hr_period, hrv_period, spo2_period`.
- The 11 sleep conversion keys: `total_time, wake_time, rem_time, light_time, deep_time, stages, body_temp_delta, end_reason, hr_period, hrv_period, spo2_period`.
- `BleRing1HealthCommonDailyPeriodExt.periodBuckets` uses only `"timestamp"` from the `{timestamp, value}` period point list to build a `Map<int,int>` (the period `value` is not read). It maps to a one-hour bucket key `base + floor((timestamp-base)/3600000)*3600000` with `base = baseSec*1000`.

## 5. Unconfirmed items

- Body temperature RAW to aggregate scale: The firmware logs the temperature measurement internal unit as `TEMP: ... (unit: 0.001C)` (`0xb8638`), and sleep body_temp (`FUN_0004E270`) converts the 0.001°C average to 0.01°C (`(sum+5)/10`, sample count>=120). However, no 0.01/100 scale constant was found in the app's `BodyTempMetricAggregator.aggregate`/`LatestBodyTempCalculator`/`HealthRawRecordMapper`/`TemperatureUtil`, so the RAW to °C conversion in the general aggregation path is best-effort and needs comparison against physical device responses.
- Sleep header `[4..7]` was confirmed to be written as 4 stage percentages by the firmware builder (the app `toParam` key names remain unconfirmed). `[10..11]` s16 (`field_4b`) is written as the timezone i16 by the builder, while the app `_isReboot1970SleepRange` uses it as a minute offset via `start_ts*1000 + field_4b*60*1000`, which is a difference. The app's minute notation for sleep time fields and the firmware's second recording (`×30`) also need confirmation from a physical device capture.
- The names and units of the CommonDaily `withLatestData` block `latest1`/`latest2` fields are not yet confirmed.
- Sleep `field_97` (the u32 after stages) is used for reboot time correction, but its exact field name has not been confirmed.
- The correspondence between Sleep `[0]` 1/2 (firmware builder) and app `BleRing1SleepType` 0/1, the `[2]` score writer, and `FUN_8A9F4` stage encoding need further analysis or capture.

## 6. Evidence asm addresses

| Target | Address |
|---|---|
| `BleRing1HealthSleep.fromBytes` / `_parsePeriods` | `0x3acb9b4` / `0x3acc228` |
| `BleRing1HealthSleepStage` construction / `BleRing1SleepStageType.fromValue` | `0x3acbe7c` / `0x3acc444` |
| `BleRing1HealthPeriodPoint.parseTail` / `isValidTail` | `0x3ac472c` / `0x3ac4a18` |
| `BleRing1HealthActivityItem.fromBytes` / `HourItem.fromBytes` | `0x3ac4b94` / `0x3acafcc` |
| `BleRing1HealthPoint.fromBytes` / `State.fromCode` | `0x3acccd8` / `0x3acce8c` |
| `BleRing1HealthActivityAllDay.fromBytes` | `0x3acd150` |
| `_parseDaily` / `parseActivityDaily` / `parseCommonDaily` / `parseSleepDaily` | `0x3ac3dc4` / `0x3ac38d0` / `0x3aca6f0` / `0x3acb260` |
| `BleRing1HealthSleepExt.toParam` / `toRawParam` | `0x3ac0c88` / `0x3ac9e50` |
| `HealthGlassesPushIngest._cachePointSample` / `_tsSecToMsOrNow` | `0x3accfb4` / `0x3acd0e0` |
| `HealthPointSample.toJson` | `0x33e3230` |
| `BodyTempMetricAggregator.aggregate` | `0x47e5268` |


## 7. Firmware 2.5.0.0005 cross-check summary

- **Dispatch**: health `FUN_00086410`/table `0x9EE74` (19 entries, key `(cmdWire<<8)|subWire`), sport `FUN_00087AD8`/table `0x9EFF0` (only key `0x0900`→`0x87B00` sportState). A lookup miss gives no response.
- **Status gates**: daily/point/measure use `status=0x00`; HR/SpO2/HRV/Vivo test-open/close and sleep force-awake use `status bit1=1 && bit0=0` (`0x02`); report enable ignores status and sends no ACK; sportState uses `bit0=0`. The mismatch where the example app builder sends test-open/force-awake as `0x00` is `[Needs verification]`.
- **Missing handlers and behavior**: no temperature cmd3 handler, HRV measure sub3 is a no-op, no sport cmd7/8. Test events are HRV test-open `0x1016`, Vivo test-open `0x1017`, HR test-open/close `0x1018`/`0x1019`, SpO2 test-open `0x1019`, HR measure `0x1002`, SpO2 measure `0x1004`. The report enable handler `0x86868` only updates RAM `0x20006844` and does not ACK.
- **health settings**: GET is 12B `[u32 time][u8 enable][7 zero]`; SET reads `[time u32@0][enable u8@4]`, ACKs, updates KV (`+0x18 bit0`,`+0x20 time`), and fires event `0x100D`; clear-all `FUN_0008E23C` resets the RAM cache/KV. The internal health get dispatcher `FUN_0008E9AC` handles only HR/SpO2/activity/HRV/sleep with the `[module,data_type,serial]` selector.
- **Sleep**: live `FUN_0004E520`, settlement `FUN_0004E7BC` (30-second tick, TST=`cc+d0+d4`, discard when `TST=0`/`TST<=29` (under 15 minutes)/no living confirmation), builder `FUN_0004E292` (`[2]=0`, `[4..7]` ratios, `[10..11]` timezone, durations in seconds), storage/notification `0x90F00`/`0x9109C`/`0x913FC` (logs `0x91024`/`0x914E8`, events `0x0D/0x15/0x2000`, DB `sleep.db`).
- **Storage and sensors**: FAL 7 partitions `0xB4520` (health.db 0x2000/0x6000, sleep.db 0x8000/0x2000, pKey.bin 0xA000/0x1000, etc.), FDS 3 pages; GH3X2X PPG i2c_4 (ID 0xA5), BMA456/LIS2DOC/QMA6100 accel i2c_1, GXT310X0/X2 temp i2c_2 (0x90/0x94, ID 0x50, 0.001°C), IQS7211E touch i2c_0 (ID 0x58), ST25DVxxKC NFC i2c_5 (ID 0x50), PMIC/ADC (ID 0xA0, low voltage 3350mV). Details are in [r1-runtime.md](../firmware/r1-runtime.md) sections 4–5.
