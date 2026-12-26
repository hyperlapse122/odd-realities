# Even G2/R1 communication protocol details

This document is the baseline reference for the BLE communication protocol exchanged with Even G2 (glasses) and Even R1 (ring), and for the higher-level flows. It was compiled by comparing analysis results for the official app `com.even.sg` 2.5.0 against public captures and reference implementations, and it corresponds to the implementation files in the example app (`examples/android`).

- Target baseline: official app `com.even.sg` 2.5.0 (250), G2 firmware 2.5.0.14, R1 firmware 2.5.0.0005
- Implementation example: `examples/android/app/src/main/java/com/even/kotlin/{protocol,ble,debug,model,mock,data,notify,ui}`
- Related documents: [GoMore](gomore.md), [R1 health layout](r1-health.md), [Firmware/OTA](firmware-ota.md), [ADB bridge](adb-ble-bridge.md), [Rebuild guide](../implementation/rebuild-guide.md), [Historical notes](../history/protocol-notes-2026-12-15.md), [Update playbook](../operations/next-version-playbook.md)
- Confidence labels
  - **Confirmed**: the official app asm/schema matches public captures or documents, or unit test vectors verify it
  - **Implementation basis**: adopted based on the official app or documents, but not re-verified on actual hardware
  - **Mock/unimplemented**: replaced or deferred because it relies on an external API or an unanalyzed area

> This environment has no physical G2/R1 BLE hardware, so every protocol was verified only through official app asm/jadx, Ghidra, public capture documents, unit tests, and the Android emulator. This document does not report physical device validation results.

---

## Contents

1. System overview and layers
2. Common rules
3. Even G2 protocol
4. Even R1 protocol
5. Debug ADB BLE bridge
6. Notification pipeline (Android → glasses)
7. Pairing and session lifecycle
8. Mock external APIs and local persistence
9. Timeout, retry, and error handling summary
10. Verification, tests, and limitations
- Appendix A. Enum and constant tables
- Appendix B. Capture and test vectors
- Appendix C. Implementation file map

---

## 1. System overview and layers

### 1.1 Devices and roles

| Device | BLE name pattern | Transport | Primary role |
|---|---|---|---|
| Even G2 (right R lens) | `Even G2_<model>_R_<serial>` (models S20/S21/S22/S28/S29/P10/P11) | AA frames + protobuf (service `5450`) | primary channel for commands/settings/EvenHub/Even AI/events |
| Even G2 (left L lens) | `Even G2_<model>_L_<serial>` | auxiliary connection on service `5450` + render notification `6450/6402` | receives raw LC3 microphone stream, renders on the left lens |
| Even R1 (ring) | `EVEN R1_<last 3 MAC bytes>`, `B210…`, `B290…`, `DfuTarg` | custom binary frames (service `BAE80001`) | heart rate/activity/HRV/serial/firmware, G2 binding |

The main scenario is a **simultaneous G2 (R+L) + R1 connection**. The G2 R lens is the command channel, and the L lens receives the microphone stream over an auxiliary connection. R1 uses a separate BLE connection, and ring data/events can be relayed through G2 service `0x91`. Even G1 support is excluded; the focus is G2/R1.

### 1.2 Software layers

```
┌──────────────────────────────────────────────────────────────┐
│ Compose UI (ui/AppRoot.kt, ui/screens/*)                     │
│  Devices · Status · AI · Tools · Settings · Console · Info   │
└───────────────────────────┬──────────────────────────────────┘
                            │ StateFlow<EvenUiState> / public fun
┌───────────────────────────▼──────────────────────────────────┐
│ EvenBleController (ble/EvenBleController.kt)                 │
│  Scan/permissions, G2 R+L, R1, notification/pairing/mock     │
│  G2/R1 request serialization, retries, session state machine │
└───────┬─────────────────┬──────────────────┬─────────────────┘
        │                 │                  │
┌───────▼───────┐ ┌───────▼────────┐ ┌───────▼──────────┐
│ BleGattClient │ │ protocol/*     │ │ mock/MockBackend │
│ Connection/   │ │ G2Frame/Proto  │ │ data/SettingsStore│
│  CCCD/MTU     │ │ EvenHub/EvenAI │ │ notify/Forward   │
│ Write queue/  │ │ RingProtocol   │ │                  │
│  timeout      │ │ debug/Bridge   │ │                  │
│ raw notify    │ │                │ │                  │
└───────────────┘ └────────────────┘ └──────────────────┘
```

### 1.3 Transport layer summary

| Item | G2 | R1 |
|---|---|---|
| Service UUID | `00002760-08c2-11e1-9073-0e8ac72e5450` | `bae80001-4f05-4503-8e65-3af1f7329d1f` |
| Write | `…5401` (write without response) | `bae80012-…` |
| Notify | `…5402` (CCCD `0x0100`) | `bae80013-…` |
| Additional notify | L lens `…6450/…6402` (raw) | none |
| Requested MTU | 247 (degrades to default 23 on failure) | 247 |
| Framing | 8B AA header + payload + CRC16 LE at the end | v2: 5B outer (`00`+CRC32) + 12B model header + payload (CRC16 LE). App implementation uses IEEE CRC-32 BE; 2.5.0.0005 firmware `pb.tran` uses custom CRC-32C LE (§4.2 note). Legacy 15B header is a decoder fallback |
| Request-response matching | service/sync/CRC + protobuf magic/packageId | v2: serialId/status/module/cmd/sub + payload (legacy: seq/flags/cmd/sub) |
| Key security | app-level AuthMgr (no OS bonding for G2) | Android SMP bonding + pairAuth (v2 payload `01`, legacy capture `08 0d 3f 01 01`) |

---

## 2. Common rules

- **Endianness**: G2 AA header fields are 1 byte, CRC is little-endian. G2/Even AI/EvenHub use protobuf varint (least significant byte first). In R1 frames, only flags is big-endian; timestamps are little-endian.
- **Custom protobuf codec**: `protocol/Proto.kt` implements only wire type 0 (varint), 1 (fixed64/double), and 2 (length-delimited). There is no external protobuf dependency.
- **proto2 presence and explicit zero**: the official app sometimes explicitly encodes proto2/optional fields even when they are 0/false. It uses `ProtoWriter`'s `intAlways`, `int64Always`, `boolAlways`, `stringAlways`, and `bytesAlways`, especially for zero-valued fields in `DevCfg`/`G2Setting`/`EvenHub`/`EvenAI`. If a field is omitted, it reads as the default value 0.
- **magicRandom**: the G2 G2Setting/EvenHub/EvenAI magic cycles through the 1-byte range 1..255 (since the glasses ignore values of 256 or above in some cases, it stays in 1..255). DevCfg is also 1..255.
- **Synchronization**: G2 transmissions are serialized per frame with `g2SendMutex`, and R1 with `ringSendMutex`. Raw G2 console sends use the same G2 mutex.
- **BLE write pipeline**: `BleGattClient` follows CCCD activation (main notify + raw notify, two in total when required) → MTU negotiation → ready. A CCCD failure or timeout is treated as a connection failure; an MTU negotiation failure or rejection proceeds with the default ATT MTU of 23. Writes complete on `onCharacteristicWrite`, and an 800ms timeout completes the deferred with false and closes the connection so late callbacks do not mix with the next write.

---

## 3. Even G2 protocol

### 3.1 BLE GATT and scanning

- Service `00002760-08c2-11e1-9073-0e8ac72e5450`, write `…5401`, notify `…5402`.
- Legacy firmware channels `…1001/0001/0002` and `…7450/7401/7402` exist. The official 2.x app writes everything to `5401`. Firmware 2.5.0.14 accepts file writes on `5401` and on `7401`, but answers them only on `7402`.
- Render service for the L lens microphone stream: `00002760-08c2-11e1-9073-0e8ac72e6450`, notify `…6402`.
- G2 L/R are classified by name in scan results. Even if the user selects L, the app connects to R when the R lens of the same pair is in the scan list. If R is absent, a standalone L connection is refused (L is not a command channel, so it fails silently).
- When the L lens is present in scan results during a G2 connection, the app automatically opens the L auxiliary connection and enables both the `5402` CCCD on `5450` and the `6402` CCCD. The L lens does not send commands.

### 3.2 AA frame (`protocol/G2Frame.kt`)

```
offset  size  field
0       1     0xAA magic
1       1     (destinationId << 4) | sourceId
               phone→glasses: 0x21 (dest=2, src=1)
               glasses→phone: 0x12 (dest=1, src=2)
2       1     syncId (0..255, increments per message, wraps)
3       1     packetLen = this packet's payload length (+ 2 for CRC on the last packet)
4       1     packetTotalNum
5       1     packetSerialNum (1-based)
6       1     serviceId (SID)
7       1     flags: bit0 notify | bits1..4 resultCode | bit5 syncBoth |
                     bits6..7 version
8..     N     payload (a fragment when split)
[last]  2     CRC-16/CCITT-FALSE (full payload) little-endian (last packet only)
```

- CRC: init `0xFFFF`, poly `0x1021`, xorout `0x0000`, computed over the fully reassembled payload. Only after the last packet, as 2B LE.
- Verification vectors: payload `08 0c 10 4f 72 00` → `0xCC79`, wire `79 cc`; ASCII `123456789` → `0x29B1`.
- Fragmentation (MTU=247): `maxPayload = MTU - 15 = 232`, `threshold = MTU - 17 = 230`.
  - remaining amount ≤ threshold → final fragment (includes CRC)
  - otherwise `min(remaining - threshold, maxPayload)` (at least 2B) becomes the next fragment
  - example: 231B → `[2, 229]` two packets
- With MTU 23, maxPayload=8 and threshold=6 shrink automatically.
- `syncBoth=true` commands set flags bit5 to `1` (`0x20`); heartbeat and some asynchronous transmissions use `0x00`.
- Reassembly: `G2Reassembler` collects fragments under the `(syncId, serviceId)` key, verifies total/CRC, and builds `G2Message(crcOk)`. Messages with a CRC mismatch are discarded, and only a log entry remains.

### 3.3 DevCfg (service `0x80`, `DevCfgDataPackage`)

Field numbers:

| Field | Name | Note |
|---|---|---|
| 1 | commandId | |
| 2 | magicRandom | 1..255 |
| 3 | authMgr | `AuthMgr` |
| 4 | roleChange | `PipeRoleChange` |
| 5 | ringInfo | `RingInfo` |
| 6 | connParam | |
| 7 | disconnectInfo | |
| 8 | unpairInfo | `UnpairInfo` |
| 9 | commandException | |
| 10 | setDeviceInfo | |
| 11 | getDeviceInfo | |
| 12 | restoreFactory | |
| 13 | baseHeartBeat | empty message |
| 14 | quickRestart | empty message |
| 128 | timeSync | `TimeSync` |
| 129 | audControl | |
| 130 | heartbeatCfg | HeartbeatCfg |
| 132 | heartbeatReport | glasses→phone |

Key commandIds:

| cmd | Meaning | payload (fields) |
|---|---|---|
| 4 | AUTH | field3 `AuthMgr{1 secAuth=true, 2 phoneType=4, 3 result}` |
| 5 | PIPE_ROLE_CHANGE | field4 `PipeRoleChange{1 asCmdRole=1(RIGHT), 2 result}` |
| 6 | RING_INFO | field5 `RingInfo{1 connectRing, 2 ringMac, 3 ringName, 4 connRet, 5 result}` |
| 7 | CONN_PARAM | field6 `BleConnectParam{1 MTU, 2 connInterval, 3 setSpeed(eConnParamState:0 SLOW), 4 setSpeedRet bool, 5 result}` |
| 8 | DISCONNECT | field7 `DisconnectInfo{1 dev, 2 ringMac, 3 result}` |
| 9 | UNPAIR | field8 `UnpairInfo{1 dev, 2 ringMac, 3 result}` |
| 10 | COMMAND_EXCEPTION | field9 `DevCfgCmdException{1 commandId(eDevCfgCommandId), 2 result}` |
| 11 | SET_DEVICE_INFO | field10 `DeviceInfo{1 repeated infoValue(DeviceInfoValue), 2 result}` |
| 12 | GET_DEVICE_INFO | field11 `DeviceInfo{1 repeated infoValue(DeviceInfoValue), 2 result}` |
| 13 | RESTORE_FACTORY | field12 `RestoreFactory{1 result}` (empty request) |
| 14 | BASE_HEARTBEAT | field13 `BaseConnHeartBeat{1 result}`, `syncBoth=false` |
| 15 | QUICK_RESTART | field14 `QuickRestart{1 result}` |
| 128 | TIME_SYNC | field128 `TimeSync{1 timestamp int64, 2 timezone int64, 3 result}` |
| 129 | AUD_CONTROL | field129 `AudControl{1 cmd(eAudCmd:0 AUD_CMD_NONE), 2 status, 3 result}` |
| 130 | HEARTBEAT_CFG | field130 `HeartbeatCfg{1 enable, 2 intervalS, 3 result}` |
| 132 | HEARTBEAT_REPORT | glasses→phone field132 `HeartbeatReport{1 utc, 2 rightSoc, 3 leftSoc}` |

- `DeviceInfoValue` fields: `1 cfgInfoItem(eDeviceConfigInfoItem:0 ALL_INFO), 2 alsState(ALSInfo{1 brightness,2 autoOC(eSwitchState:0 CLOSE),3 result}), 3 antiShakeEnable(eSwitchState), 4 displayMode(Mode{1 mode,2 result}), 5 wakeMode(Mode), 6 wakeupAngle(HeadAngle{1 angle,2 offset,3 result}), 7 glassesSN(SnInfo{1 snId bytes,2 result}), 8 deviceSN(SnInfo), 9 bleMac(BleMac{1 mac bytes,2 result})`. `eGlassesLR`: `0=BOTH`, `1=RIGHT`.
- All 22 `eDevCfgCommandId` values (from objs.txt): `0 NONE, 1 CONNECT_PRO, 2 SERVICE_PRO, 3 COMMAND_PRO, 4 AUTHENTICATION, 5 PIPE_ROLE_CHANGE, 6 RING_CONNECT_INFO, 7 BLE_CONNECT_PARAM, 8 DISCONNECT_INFO, 9 UNPAIR_INFO, 10 COMMAND_EXCEPTION, 11 SET_DEVICE_INFO, 12 GET_DEVICE_INFO, 13 RESTORE_TO_FACTORY_SETTINGS, 14 BASE_CONNECT_HEART_BEAT, 15 QUICK_RESTART, 128 TIME_SYNC, 129 AUD_CONTROL, 130 HEARTBEAT_CFG_SET, 131 HEARTBEAT_CFG_GET, 132 HEARTBEAT_REPORT, 255 COMMAND_ERROR`. In the builder table above, commandId 3 is `COMMAND_PRO`, 14 is `BASE_CONNECT_HEART_BEAT`, and 130 is `HEARTBEAT_CFG_SET`.
- `eDevice`: `0=RING`, `1=GLASSES`, `2=RING_GLASSES`, `4=PHONE_ANDROID`.

#### G2 session establishment sequence

```
GATT connect (5450) → service discovery → notify CCCD → MTU 247
  → DevCfg AUTH(cmd4, field3 {secAuth=true, phone=4})   (up to 3 attempts, 1.8s wait)
  → receive response AuthMgr{secAuth=true, result=0}
  → DevCfg PIPE_ROLE_CHANGE(cmd5, field4 {1})
  → DevCfg TIME_SYNC(cmd128, field128 {epoch, tz/15min})
  → G2Setting request cmd2 (field4 {1}) request default settings/battery/firmware
  → EvenAI CONFIG (enable voice wake)
  → RING_INFO + R1 linkToGlasses (when R1 is connected)
  → DevCfg HEARTBEAT every 15s (cmd14, syncBoth=false)
```

- The connection is kept even without an authentication response, and the UI can retry.
- TimeSync's timezone is the UTC offset divided by 15 minutes, and negative values are encoded as a 64-bit two's complement varint.
- For G2 `RING_INFO` and `UNPAIR(dev=RING)`, `ringMac` is sent as **6 reversed bytes**, matching `macToBytes(..., isReserve=true)` in the official app. `UnpairInfo` `dev=RING(0)` is encoded as an explicit 0 so the field is not omitted.
- `unpairInfo` builder: `{1 devAlways, 2 ringMac bytes (optional), 3 result (optional)}`.
- After G2 is ready, even if R1 is not connected, RING_INFO can be sent when a saved ring address exists. When R1 initialization finishes, send RING_INFO to G2 and then send `linkToGlasses` twice.

### 3.4 G2Setting (service `0x09`, `G2SettingPackage`)

Package fields:

| Field | Name |
|---|---|
| 1 | commandId (`0 NONE, 1 DEVICE_RECEIVE_INFO, 2 DEVICE_RECEIVE_REQUEST, 4 DEVICE_RESPOND_TO_APP`) |
| 2 | magicRandom |
| 3 | DeviceReceiveInfoFromAPP (app→glasses write) |
| 4 | DeviceReceiveRequestFromAPP (settings read request/report) |
| 5 | DeviceSendInfoToApp |
| 6 | DeviceRespondToAPP (glasses→app ack `{1 packageId=magic, 2 receiveFlag: 0 success}`) |
| 7 | AppRespondToDevice |

#### `DeviceReceiveInfoFromAPP` submessage (inside field 3)

| Subfield | Name | Content |
|---|---|---|
| 1 | brightness | `{1 autoAdjust, 2 brightnessLevel(2..100), 3 leftCalibration, 4 rightCalibration}` |
| 2 | yCoordinate | `{1 level}` |
| 3 | xCoordinate | `{1 level}` |
| 4 | headUp | `{1 switch, 2 angle, 3 calibrationSwitch, 4 calibration}` |
| 5 | wearDetection | `{1 switch}` |
| 6 | silentMode | `{1 switch}` |
| 7 | appPage | `{1 page}` |
| 8 | advanced | `{1 killAllFeature}` |
| 9 | universe | `{1 unitFormat, 2 distanceUnit, 3 timeFormat, 4 dateFormat, 5 temperatureUnit}` |
| 10 | gestureControlList | `{ repeated 1 {1 screenOn, 2 operationType, 3 appType} }` |
| 11 | dominantHand | `{1 hand, 2 ringMac bytes}` (ringMac is a **bytes field (reversed MAC)**) |
| 12 | controlDevice | `{1 turnOnDevice}` |
| 13 | shortcut | `{1 glasses{1 target, 2 application, 3 widgetId, 4 evenhubName}, 2 ring{1 application, 2 displayOffEnable, 3 widgetId, 4 evenhubName}}` |

- `TemperatureUnit` (official enum): `0 UNKNOWN, 1 CELSIUS, 2 FAHRENHEIT`.
- The enum names for `unitFormat/distanceUnit/timeFormat/dateFormat` are not preserved in the AOT snapshot, so the schema integer values are exposed as is (also noted in the UI).
- `ShortcutApplicationType`: `0 NONE, 1 EVEN_AI, 2 MENU, 3 QUICK_NOTE, 4 QUICKLIST, 5 NOTIFICATION, 6 CONVERSATE, 7 TRANSLATE, 8 TELEPROMPT, 9 NAVIGATE, 10 TERMINAL, 12 EVENHUB`.
- When the ring shortcut app is unknown, changing only displayOff in `shortcutRing` can overwrite application with `NONE(0)`, so the app disables that switch until the ring shortcut app is confirmed and also guards against it in the controller.

#### `DeviceReceiveRequestFromAPP` / report fields (field 4)

| Field | Name | Note |
|---|---|---|
| 1 | settingInfoType | 0=brightness/1=default |
| 2 | autoBrightnessLevel | |
| 3 | yCoordinateLevelRestored | |
| 4 | xCoordinateLevelRestored | |
| 5 | leftSoftwareVersion | |
| 6 | rightSoftwareVersion | |
| 7 | headUpSwitchRestored | |
| 8 | headUpAngleRestored | |
| 9 | headUpAngleCalibrationRestored | |
| 10 | wearDetectionSwitchRestored | |
| 11 | deviceRunningStatus | |
| 12 | battery | |
| 13 | chargingStatus | |
| 14 | silentModeSwitchRestored | |
| 15 | leftCalibrationRestored | |
| 16 | rightCalibrationRestored | |
| 17 | headUpRecalibrationSuccess | |
| 18 | autoBrightnessSwitchRestored | |
| 19 | unreadMessageCount | |

- Write: commandId 1, magic, submessage in field3 → glasses ack field6 `{packageId=magic, receiveFlag=0}`.
- Read: commandId 2, magic, field4 `{1 settingInfoType}` → field4 report.
- The app tracks requests with `g2PendingSettingTags[magic] = tag`; if `receiveFlag != 0`, it logs that the setting was rejected and automatically requests the default settings again.
- It also parses `ev.info` (field3 echo) and reflects universe/dominantHand/shortcutRing values in local state.

### 3.5 EvenHub (service `0xE0`, `evenhub_main_msg_ctx`)

Official 27 fields (`evenhub_main_msg_ctx`, 1-based field number):

| # | Name | # | Name |
|---|---|---|---|
| 1 | Cmd | 14 | HeartPacketCmd |
| 2 | MagicRandom | 15 | DevResHeartPacket |
| 3 | CreateMessage | 16 | CommonDevicePrivateEvent |
| 4 | StartupResCmd | 17 | DevSysEvent (system/IMU events) |
| 5 | ImgRawMsg | 18 | AudioCtrCommand (`AudioCtrCmd{1 AudoFuncEn}`) |
| 6 | ImgResCmd | 19 | AudioResCommand (`AudioResCmd{1 AudioStat}`) |
| 7 | RebuildContainer | 20 | MenuStartEv |
| 8 | RebuildResCmd | 21 | MenuRes (`MenuStartUpResPonse{1 errorCode, 2 errorString}`) |
| 9 | TextUpgrade | 22 | ImuCtrl (`IMU_CtrlCmd{1 IMUReportEn, 2 reportFrq}`) |
| 10 | TextResCmd | 23 | IMURes (`IMUReportEnStatus`) |
| 11 | ShutDownCmd | 24 | MenuItemClickEvent (`{1 ItemID}`) |
| 12 | ShutDownResCmd | 25 | MenuSubItemSwitchRequest (`{1 ParentItemID, 2 SubItemID, 3 SubItemIndex}`) |
| 13 | DevEvent (`SendDeviceEvent`) | 26 | MenuSubItemSwitchResponse (`{1 ParentItemID, 2 SubItemID, 3 Status}`) |

Cmd constants (from the official schema, `EvenHubCmd`):

| Cmd | Name | Cmd | Name |
|---|---|---|---|
| 0 | APP_REQUEST_CREATE_STARTUP_PAGE_PACKET | 12 | APP_REQUEST_HEARTBEAT_PACKET |
| 1 | OS_RESPONSE_CREATE_STARTUP_PAGE_PACKET | 13 | OS_RESPONSE_HEARTBEAT_PACKET |
| 2 | OS_NOITY_EVENT_TO_APP_PACKET (input event) | 14 | OS_PRIVATE_SYSTEM_EVENT_PACKET |
| 3 | APP_UPDATE_IMAGE_RAW_DATA_PACKET | 15 | APP_REQUEST_AUDIO_CTR_PACKET |
| 4 | OS_RESPONSE_IMAGE_RAW_DATA_PACKET | 16 | OS_RESPONSE_AUDIO_CTR_PACKET |
| 5 | APP_UPDATE_TEXT_DATA_PACKET | 17 | MENU_START |
| 6 | OS_RESPONSE_TEXT_DATA_PACKET | 18 | MENU_STARTUP_RESPONSE (app→glasses) |
| 7 | APP_REQUEST_REBUILD_PAGE_PACKET | 19 | OPEN_IMU |
| 8 | OS_RESPONSE_REBUILD_PAGE_PACKET | 20 | IMU_ACK |
| 9 | APP_REQUEST_SHUTDOWN_PAGE_PACKET | 21 | MENU_ITEM_CLICK (glasses→app) |
| 10 | OS_RESPONSE_SHUTDOWN_PAGE_PACKET | 22 | MENU_SUBITEM_SWITCH_REQUEST (glasses→app) |
| 11 | OS_PRIVATE_EVENT_PACKET | 23 | MENU_SUBITEM_SWITCH_RESPONSE (app→glasses) |

#### Page creation and containers

- `CreateStartUpPageContainer`: `{1 ContainerTotalNum, 2 repeated ListObject(ListContainerProperty), 3 repeated TextObject(TextContainerProperty), 4 repeated ImageObject(ImageContainerProperty), 5 widgetId(appToken=10000), 6 MenuObject(MenuContainerProperty), 7 sessionId}`.
- `RebuildPageContainer`: `{1 ContainerTotalNum, 2 repeated ListObject, 3 repeated TextObject, 4 repeated ImageObject, 5 MenuObject}` (no widgetId/sessionId).
- Official layout (app defaults): top nav text `(0,0,576,44, id=1, name="nav", eventCapture=0)`, body `(0,44,576,244, id=2, name="body", eventCapture=1)`. padding 4/8.
- `TextContainerProperty` fields 1..14: `1 XPosition,2 YPosition,3 Width,4 Height,5 BorderWidth,6 BorderColor,7 BorderRadius,8 PaddingLength,9 ContainerID,10 ContainerName,11 IsEventCapture,12 Content,13 zOrderIndex,14 TextColor`.
- `ImageContainerProperty` fields 1..7: `1 XPosition,2 YPosition,3 Width,4 Height,5 ContainerID,6 ContainerName,7 zOrderIndex`.
- `ListContainerProperty` fields 1..13: `1 XPosition,2 YPosition,3 Width,4 Height,5 BorderWidth,6 BorderColor,7 BorderRadius,8 PaddingLength,9 ContainerID,10 ContainerName,11 ItemContainer(List_ItemContainerProperty),12 IsEventCapture,13 zOrderIndex`; `List_ItemContainerProperty{1 ItemCount,2 ItemWidth,3 IsItemSelectBorderEn,4 repeated ItemName string}`.
- `TextContainerUpgrade`: `{1 ContainerID, 2 ContainerName, 3 ContentOffset, 4 ContentLength, 5 Content(string), 6 TextColor}`. The app updates only the body (containerId=2, name="body").
- `ShutDownContaniner`: `{1 exitMode}` (0 immediate/1 confirm). `HeartBeatPacket`: `{1 Cnt}` (5-second interval); response `ResponseHeartBeatCmd{1 Cnt,2 ResCmdMsg}`. If the heartbeat stops, the firmware can clean up the plugin task.
- Images: `Cmd=3`, field5 `ImageRawDataUpdate{1 ContainerID,2 ContainerName,3 MapSessionId,4 MapTotalSize,5 CompressMode,6 MapFragmentIndex,7 MapFragmentPacketSize,8 MapRawData}`. The official app/firmware uses 4bpp BMP (118B header, bottom-up, 4096B fragments, field5 omitted when CompressMode=0 for uncompressed). The app splits the 576x256 body into 288x128 2x2 tiles and streams them, and on `Cmd=7` REBUILD resends all tiles in a new session. `Cmd=19/22` IMU (100..1000ms) and `Cmd=17/18/21/22/23` menu are also implemented. For details, see [`rebuild-guide.md`](../implementation/rebuild-guide.md) 4.3 EvenHub.

#### Response, event, and success codes

- Input events arrive as `Cmd=2`, field13 `SendDeviceEvent{1 ListEvent(List_ItemEvent{1 ContainerID,2 ContainerName,3 CurrentSelectItemName,4 CurrentSelectItemIndex,5 EventType}), 2 TextEvent(Text_ItemEvent{1 ContainerID,2 ContainerName,3 EventType}), 3 SysEvent(Sys_ItemEvent{1 EventType,2 EventSource,3 IMUData{x,y,z double},4 systemExitReasonCode,5 widgetId,6 sessionId})}`.
- `Sys_ItemEvent` event types: `0 CLICK, 1 SCROLL_TOP, 2 SCROLL_BOTTOM, 3 DOUBLE_CLICK, 4 FOREGROUND_ENTER, 5 FOREGROUND_EXIT, 6 ABNORMAL_EXIT, 7 SYSTEM_EXIT, 8 IMU_DATA_REPORT`. `EventSourceType`: `1 touch (glasses), 2 touch (ring), 3 button`.
- Menu events/fields: `Cmd=17` field20 `MenuStartUpEvent{1 widgetId}`; `Cmd=18` field21 `MenuStartUpResPonse{1 errorCode,2 errorString}`; `Cmd=21` field24 `MenuItemClickEvent{1 ItemID}`; `Cmd=22` field25 `MenuSubItemSwitchRequest{1 ParentItemID,2 SubItemID,3 SubItemIndex}`; `Cmd=23` field26 `MenuSubItemSwitchResponse{1 ParentItemID,2 SubItemID,3 Status}`. The menu list itself is carried in `CreateStartUpPageContainer` field6 / `RebuildPageContainer` field5 `MenuObject(MenuContainerProperty{1 repeated MenuItems(MenuItemProperty)})`, and `MenuItemProperty{1 ItemName,2 ItemID,3 Position,4 repeated SubItems(MenuSubItemProperty{1 ItemName,2 ItemID}),5 CheckedIndex}`.
- EvenHub ack responses use different success codes depending on the response field (`EvenHub_ErrorCode_List`):

| Response field | Meaning | Success value |
|---|---|---|
| 4 | create ack | 0 |
| 6 | image ack (`ResImageRawDataCmd.ErrorCode` = field8) | 4 |
| 8 | rebuild ack | 6 |
| 10 | text ack | 8 |
| 12 | shutdown ack | 10 |
| 15 | heartbeat ack (field15 `DevResHeartPacket.ErrorCode` = field2) | 12 |
| 19 | audio response (field1 `AudioStat`) | 1 |
| 21 | menu startup response (field1 errorCode) | 0 |
| 23 | IMU response (field1 enabled) | != -1 |
| 26 | menu subitem switch response (field3 status) | 0 |

- On a failure value, record it in `lastEvenHubError`. Response fields 20 (MenuStartEv), 24 (MenuItemClick), and 25 (MenuSubReq) are handled as events/requests, not acks.

### 3.6 Even AI (service `0x07`, `EvenAIDataPackage`)

`EvenAIDataPackage` fields: `1 commandId, 2 magicRandom, 3 ctrl, 4 vadInfo, 5 askInfo, 6 analyseInfo, 7 replyInfo, 8 skillInfo, 9 promptInfo, 10 event, 11 heartbeat, 12 commResp, 13 config, 14 sessionId, 15 homeInfo, 16 history, 17..21 agent*`.

| cmd | Name | Field | Main subfields | Direction/purpose |
|---|---|---|---|---|
| 1 | CTRL | 3 | `{1 status, 2 errorCode, 3 triggerInfo{1 source, 2 displayLayer}}` | status (1 WAKE_UP, 3 EXIT, 4 STANDBY), invocation path (1 voice, 2 long press, 3 menu) |
| 2 | VAD_INFO | 4 | `{1 vadStatus, 2 errorCode}` | 1 START, 2 END, 3 TIMEOUT |
| 3 | ASK_INFO | 5 | `{1 cmdCnt, 2 streamEnable, 3 textMode, 4 text bytes, 5 errorCode, 6 replaceFrom, 7 turnId, 8 id}` | question/ASR result (`sendAsr`) |
| 4 | ANALYSE_INFO | 6 | `{1 errorCode}` | analysis loading |
| 5 | REPLY_INFO | 7 | `{1 cmdCnt, 2 streamEnable, 3 textMode, 4 text bytes, 5 errorCode, 6 fTextEnd, 8 turnId, 9 id}` | AI response text (`sendAIReplay`) |
| 6 | SKILL | 8 | skill message | brightness/translation/notification/navigation/note/calendar/EvenHub/terminal/Even AI, etc. |
| 7 | PROMPT_INFO | 9 | `{1 promptType, 2 errorCode, 3 turnId, 4 id, 5 text}` | errors/prompts (1 network, 4 trouble, 7 ASR, 8 AI, 10 agent) |
| 8 | EVENT | 10 | `{1 event, 2 errorCode, 3 longPressInfo, ...}` | 1 SCROLL, 2 STREAM_COMPLETE, 4 DOUBLE_CLICK, 5 LONG_PRESS, 6/7/8 skill action, 9 suggestion, 10 HOME_REQUEST |
| 9 | HEARTBEAT | 11 | `{1 hbCnt, 2 errorCode}` | session keepalive |
| 10 | CONFIG | 13 | `{1 voiceSwitch, 2 streamSpeed, 3 errorCode, 4 duplexMode, 5 streamEnable, 6 autoExitTimeoutS}` | voice wake/streaming/auto-exit settings |
| 11 | HOME | 15 | `{1 greeting bytes, 2 repeated suggestion{1 id, 2 text}}` | home greeting/suggestions |
| 12 | HISTORY | 16 | page request/item/end/topic/delete | history |
| 13..17 | AGENT_SYNC / MENU_REQ / SWITCH_REQ / SWITCH_RESP / SWITCH_INFO | 17..21 | agent synchronization/switching | |

#### App Even AI flow (mock responses)

1. When G2 is ready, send `CONFIG(voiceSwitch=0, streamSpeed=1, duplexMode=0, streamEnable=1, autoExitTimeoutS=30)` → enables local "Hey Even" voice wake on the glasses. Firmware 2.5.0.14's `SVC_EvenAIWakeup` refuses a codec wake (source 1) while `voice_switch` is 1 and accepts it while 0, so 0 means wake on and 1 means wake off; the Kotlin reference app in `examples/android` still sends 1.
2. When the glasses send `CTRL WAKE_UP` or the user presses "Call Hey Even (mock)" in the UI, start the session:
   - increment `sessionId`, send `CTRL(WAKE_UP, triggerSource=1, displayLayer=1)` (in UI mock mode),
   - if no EvenHub page exists, create one and send `AudioCtrCmd(AudoFuncEn=1)`,
   - start a 5-second `HEARTBEAT(hbCnt)`.
3. On receiving `VAD END` or sending a question from the UI:
   - send `ASK_INFO(cmdCnt=0, text=question, turnId/id=0)` (mock ASR),
   - after 350ms send `ANALYSE_INFO(errorCode=0)`,
   - split the mock response at UTF-8 code point boundaries into chunks of at most 512B and repeatedly send `REPLY_INFO(cmdCnt=i, streamEnable=1, fTextEnd=last?1:0, turnId, id)` (120ms per chunk).
4. On receiving `CTRL EXIT/STANDBY` or "end session":
   - send `CTRL(EXIT, sessionId)` (in UI mode), cancel response/heartbeat tasks, send `AudioCtrCmd(AudoFuncEn=0)` if a stream is in progress, and reset state.
5. Reflect `PROMPT_INFO` and `EVENT` (DOUBLE_CLICK/SCROLL/HOME_REQUEST/STREAM_COMPLETE) in status/logs. On HOME_REQUEST, if the session is active, send the mock home question once.

- The official app uses a WebSocket-based `EvenAiV2Client` + ASR (e.g., Soniox) + AI server, but this app uses the `buildMockAiReply` mock response instead of a server (**mock**).
- The 512B chunk split does not break UTF-8 code points.
- `Hey Even` call detection is not performed by the phone; it runs in the GX8002 codec firmware inside G2 (LVP/BunKws `hey_even`/`hi_even`), and G2 main firmware reads the detection result over UART and sends `CTRL WAKE_UP`. Call gating, keyword thresholds 567/460, comparison across 2.0.1.14..2.5.0.14, and research on improving accent and pronunciation accuracy are summarized in [hey-even-wake-word.md](../analysis/hey-even-wake-word.md).

### 3.7 Microphone stream (L lens, 6450/6402)

- **Location**: `6450` render service and `6402` notify on the G2 left (L) lens. This is not the `5450/5402` command channel.
- **Prerequisite for activation**: an EvenHub page (container) must be open. If no page exists, the app creates an "Even AI" page and then sends `AudioCtrCmd`.
- **Control**: EvenHub `Cmd=15` (field18) `{1 AudoFuncEn=1}` → response `Cmd=16` (field19) `{1 AudioStat}`. When `AudioStat=1`, the stream is armed. To stop, use `AudoFuncEn=0`.
- **Packets**: unframed raw notifications. 204/205 bytes per notification (the official app handles both 205 and 204). The first 2 bytes are `[0xCC normal | 0xCD new session][seq]` followed by an LC3 payload (about 203B, 16kHz mono, 20ms chunks). Official `_handleStreamResponse` asm also passes 205/204B to `decodeLc3`.
- **Statistics**: `handleG2MicPacket` reflects packet count, accumulated bytes, last seq, first 24B hex of the last packet, and receive time in state.
  - A `0xCD` (new session) frame resets the seq comparison and increments the resync count.
  - For `0xCC` frames, a difference of 1..127 from the expected seq is counted as a loss; duplicates (seq==last) and backward jumps are not counted as losses.
- **LC3→PCM decoding implemented**: matching the official app's `flutter_ezw_lc3`, `liblc3` is built with the NDK via JNI from source for both ABIs (`cpp/even_lc3_jni.c`; shared C source now lives in `apps/example-react-native/modules/even-lc3/cpp/liblc3/`). `Lc3Decoder(dtUs=10000, srHz=16000)` decodes the five 40B LC3 frames at the start of a 200B packet into 160 S16LE samples (320B) per frame and stores them in a 256KB ring buffer (`micPcmBytes/micPcmFrames/micPcmLastHex/micPcmError`). Speech recognition itself is a mock.
- **Heartbeat**: if the EvenHub 5-second keepalive and DevCfg 15-second heartbeat are not maintained, the firmware can clean up the plugin task and the stream can stop.

### 3.8 Other G2 services catalog (2.5.0 final implementation basis)

| SID | Service | Implementation status |
|---|---|---|
| `0x01` | Dashboard | weather/schedule/news builder, status/page parsing, UI push |
| `0x03` | Menu | menu info send/response parsing, SyncInfo integration |
| `0x04` | Notification | `NotificationControl(1)`, `WhitelistCtrl(3)`, `WhitelistChk(4)`, `CommResp(161)` (`NotificationIOS(2)` payload meaning unconfirmed) |
| `0x05` | Translate | CTRL/RESULT/NOTIFY/MODE/LANG/HEARTBEAT, UI demo streaming |
| `0x06` | Teleprompt | full flow for file list/selection/page/scroll/heartbeat/mode switching |
| `0x07` | Even AI | full flow mock + home/agent menu and switching |
| `0x08` | Navigation | start/favorites/guidance/map/arrival/reroute/transport mode |
| `0x09` | G2Setting | full implementation |
| `0x0A` | Transcribe | CTRL/RESULT/heartbeat, demo streaming |
| `0x0B` | Conversate | START/CONFIG/transcription/tag/note/interface/language |
| `0x0C` | Quicklist | ITEM/MULT_ITEMS/EVENT/FOREGROUND_*/commResp, toggle/add/full sync |
| `0x0D` | SyncInfo | request/notification, fg/bg triggers |
| `0x0E` | Health | SINGLE/MULT/HIGHLIGHT/SLEEP push/parser |
| `0x0F` | Logger | heartbeat/log packet parsing |
| `0x10` | Onboarding | config/events |
| `0x11` | Tracepoint | heartbeat/file request parsing |
| `0x12` | Note | LIST/META/PAGE/CONTROL/DRAFT/REQUEST/RESPONSE official direction implementation |
| `0x13` | AudioReport | CONTROL/STATUS_NOTIFY/COMM, start/stop/result UI |
| `0x1F` | DashboardExt | `DashboardExtLayoutConfigureFile` create/edit (position, widget order, userExt), SHA-256, 4094B fragment upload (cmd 0→1→2→3→4→5→6→7), PB info/widget context parsing |
| `0x20` | ModuleConfig | language/dashboard auto-close |
| `0x30` | Terminal | full demo flow for OPEN/CLOSE/ASR/CONTENT/QUERY/SESSION |
| `0x80` | DevCfg | full implementation |
| `0x81` | GlassesCase | parser/status display |
| `0x91` | R1 data relay | 17-field RawData/Event parsing and state reflection |
| `0xC0/0xC1` | OTA | EVENOTA verification + full BLE OTA implementation ([`firmware-ota.md`](firmware-ota.md)) |
| `0xC4/0xC5/0xC6` | File service | START/DATA/EXPORT implementation, official notification/whitelist pipeline |
| `0xE0` | EvenHub | Cmd 0..23 + image streaming/IMU/menu/audio |

- For field, direction, and flow details, see [`rebuild-guide.md`](../implementation/rebuild-guide.md) 4.3 and each `EvenProtocols.kt`/`EvenServicesProto.kt`. Official notifications now use the **efs_transmit file notification** as the primary path rather than the EvenHub overlay, and the overlay is a fallback on failure. `NotificationDataPackage` control is sent with the actual command id (0/1/2/3/4/161).

### 3.9 Behavior measured on firmware 2.5.0.14

The shipped firmware ran on the Renode emulator. A physical pair was not checked.

- **Command ids.** The firmware selects the handler by command id, so a package with id 0 is ignored.
  - Teleprompt: 1 control, 2 file list, 3 page data, 4 AI sync, 5 global mode, 162 file list request, 165 scroll sync, 166 response, 167 page load done, 169 mode switch response, 255 heartbeat.
  - Conversate: the values in Appendix A.2.
  - Navigation: 2 favorite list, 4 location selected, 13 device exit, 14 review changed, 15 compass changed, 18 switch transport. The glasses ignore a transport switch from the phone. The mode goes in the basic info. After ARRIVE (11) the glasses keep the arrival page for about 4.2 s, close it and send DEVICE_EXIT (13). They do so also when a new navigation has started in the meantime, which ends that navigation, so the app starts the next one after the exit.
  - Starting one of these apps closes the one that runs, and the glasses then refuse its heartbeats (seen on the shipped firmware in Renode).
  - Onboarding: 1 config.
- **Responses.** A response omits an error of zero, so an empty `COMM_RESP` body means success.
- **Opening an app.** The glasses confirm a start before the page is up and drop page data until then. SID `0x0D` command 1 field 3 `{1: appId}` reports the open app. Teleprompt opened after about 1.2 s. Conversate opened after about 0.9 s and then showed its loading page for 2 s.
- **Transcribe.** SID `0x0A` has no application in this release. The glasses never answer it.
- **EvenHub.** A page created while a page of the same widget is open is ignored. Send `SHUTDOWN` first.
- **Even AI events.** `SCROLL`, `SKILL_ACTION_CONFIRM`, `SKILL_ACTION_CANCEL` and `SUGGESTION_CONFIRM` go from the glasses to the phone only. The phone receives result -1 when it sends one. The firmware accepts `SKILL_ACTION_CONFIRM_TIMEOUT` from the phone.
- **Even AI skills and history.** A skill card needs a question in the same session. History is accepted only after the glasses request it.
- **Terminal.** The names below are the firmware's own, from its log.
  - Session state: 1 idle, 2 thinking, 3 tool, 4 responding, 5 await user. Content kind: 1 user input, 2 agent result, 3 tool activity, 4 query, 5 answer. Content with an id the glasses know replaces that line.
  - The glasses take state and content only for the current session. `SESSION_LIST_UPDATE` (8) with a new current id, or `SESSION_CHANGE` (10), turns them to it. Only `SESSION_CHANGE` takes them out of the session list when the id stays the same, as after a reopen.
  - They report the turn with `DISPLAY_STATE_NOTIFY` (167) after about 50 ms and clear the screen, so lines sent before it are lost. Resend the lines of a session the glasses turn back to.
  - `NEW_SESSION_REQUEST` (166) omits agent 0 and waits 5 s for `NEW_SESSION_RESULT` (11). `SESSION_SWITCH_REQUEST` (165) waits for `SESSION_SWITCH_RESULT` (9), then `SESSION_CHANGE`. In both results 1 is success, and 0 denies the request.
  - The glasses close the terminal after 20 s without a message, so the app sends command 255 every 5 s. They do not know command 240 (`COMM_RESP`).
- **Conversate limits.** A tag needs its extended text (field 3). `cueDuration` is one byte of seconds, and a larger value rejects the whole message.
- **Floating point fields.** Weather temperature, health values and EvenHub IMU axes are `float`, not `double`.
- **Notes.** A note id is exactly 16 bytes. A note with another length is dropped.
- **Dashboard layout file.** Each string holds up to 31 bytes, so the hash is the first 31 characters of the SHA-256 hex. `widgetSeq` holds up to five entries. A centered watchface accepts no widgets.

---

## 4. Even R1 protocol

### 4.1 BLE GATT and scanning

- Names `EVEN R1_<last 3 MAC bytes>`, `B210…`, `B290…`, `DfuTarg`.
- Service `bae80001-4f05-4503-8e65-3af1f7329d1f`, write `bae80012-4f05-4503-8e65-3af1f7329d1f`, notify `bae80013-4f05-4503-8e65-3af1f7329d1f`. (The `…0010/0011` pair is unused/reserved in observations.)
- MTU request 247, standard CCCD activation.

### 4.2 Frame format (2.5.0 v2 + legacy fallback)

The 2.5.0 app uses `BleRing1Model` (12B header) + `BleRing1Transfer` (5B outer). The old 15B capture is kept only as a decoder fallback. For the full mapping and verification vectors, see [gomore.md](gomore.md) chapter 1.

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
  [10..11] CRC16 LE (poly 0xA001 / init 0xFFFF, CRC-16/MODBUS family, [10..11]=0 during calculation)
  [12..]   payload
```

- App implementation verification vectors: `CRC16("123456789") = 0x4B37`, `CRC32("123456789") = 0xCBF43926`.
- **Firmware comparison note (2.5.0.0005)**: firmware `pb.tran` `FUN_0002eb48` verifies outer `[1..4]` with `FUN_0006a174` as **CRC-32C (MSB-first poly `0x1EDC6F41`, init 0, no XOR) little-endian** (`"123456789"`→`0xC052A8C8`). This disagrees with the IEEE CRC-32 big-endian in the official app asm/example, so both are recorded until physical device capture. For details, see [r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md) chapter 1. **[Confirmed/ISSUES]**
- The firmware model parser `FUN_00086c74` checks only `len>=12`, `model[0]=0x64`, `model[2]>=0x64`, and `moduleWire`, and does **not verify CRC16, the declared length, or payload boundaries**. Handlers read the payload using the declared length (`model[8..9]`).
- `RingProtocol.decode()` accepts v2 only when both the outer CRC32 and the model CRC16 pass.
- `moduleWire = moduleOrdinal + 1` (system 0→1, health 1→2, sport 2→3). `cmdWire` maps ordinal 0..8 → same, 9 (vivo)→8, 10 (sportState)→9. In the health module, cmdWire 8 is vivo; in the sport module, cmdWire 8 is sportRunData, distinguished by module.
- `subWire` is not an enum ordinal but the value from the `BleRing1SubCmd.subCmd(cmd)` lookup table. The full table is in [gomore.md](gomore.md) chapter 1.

legacy 15B capture frames (past official app/firmware, for decoder compatibility):

```
offset size field
0      1    0x00 frame marker
1..4   4    4-byte anti-replay hash (random per packet; the ring ignores retransmission of a recently accepted hash)
5      1    0x64 marker
6      1    seqGroup (default 0x01, some group responses 0x02)
7      1    0x64 marker
8      1    seq (u8, increments per write)
9..10  2    flags (u16 BIG-endian): 0 REQUEST / 1 SET / 2 PUSH / 3 RESPONSE
11     1    0x00 spacer
12     1    cmd byte
13     1    sub byte (firmware lookup table value)
14     1    0x00 spacer
15..   N    payload (variable, no trailing CRC)
```

- The legacy hash was 4B from `SecureRandom`, and repeating the same hash could cause the ring to disconnect within about 15 seconds. Current v2 requests use serialId/CRC.

### 4.3 cmd/sub tables (current v2 + legacy capture)

**Currently used (v2) commands**: `module`/`cmd`/`sub` are Dart enum ordinals and are converted to wire values.

| Function | module | cmd (wire) | sub ordinal (wire) | status | payload |
|---|---|---|---|---|---|
| pairAuth | system 0 | system 0 (0) | pairAuth 7 (wire 8) | notify 0 | `01` (PHONE) |
| healthSettingsStatus (formerly config1) | system 0 | system 0 (0) | 12 (wire 14) | notify 0 (GET) / set `0x02` | GET request has no payload. Firmware handler 0x0e (`FUN_000880a4`) GET response is **12B** `[0..3 settings_time u32LE][4 health_enable][5..11 zero]` (confirmed in 2.5.0.0005). SET reads payload `[0..3] time, [4] enable`, sends ACK (status `0x03`) first, then updates the KV blob (`+0x18 bit0`, `+0x20 time`) and emits event `0x100D`. The app `toBytes` uses a 24B buffer, but the response is 12B |
| systemSettingsStatus (formerly config2) | system 0 | system 0 (0) | 13 (wire 15) | notify 0 (GET) / set `0x02` | GET request has no payload. App model `toBytes` (24B buffer): `[0..3] settings_time, [4] sw_type, [5] sw_status, [6..11] sw_reserved 6B`; `fromBytes` requires ≥12B. Firmware GET response is 12B `[0..3]=0, [4] sw_type=0, [5] sw_status=dcdc, [6..11] 0`, and SET uses payload +4/+5 |
| pairDelete | system 0 | system 0 (0) | 17 (wire 19) | no confirmed app builder | Firmware handler 0x13 (`FUN_000887cc`): ACK (status `0x03`) → 100ms delay → event `0x8000` (bond deletion/reboot is the event path) |
| deleteRingInfo | system 0 | system 0 (0) | 23 (wire 132) | set `0x02` | `[0x02]` 1B. Firmware handler 0x84 (`FUN_00087c14`) checks length 1/type 1,2, sends ACK (status `0x03`), and queues a 1B type in event `0x2007`; on queue failure, returns error ack `0x07` |
| timeSync | system 0 | system 0 (0) | systemTime 4 (wire 5) | set `0x02` | tz time i16 LE + unix u32 LE + 6B zero (12B) |
| linkToGlasses / advStart | system 0 | system 0 (0) | advStart 9 (wire 10) | notify 0 | 12B `BleRing1SystemHostMac.toBytes()`: G2 R MAC reversed 6B + G2 L MAC reversed 6B (`macToBytes(isReserve:true)`). R1 firmware handler 0x0a requires payload≥12B; without both MACs, the official app skips transmission |
| getAlgoKeyStatus | system 0 | system 0 (0) | 10 (wire 11) | notify 0 | none. 2.5.0.0005 firmware is a stub and responds only with **25 bytes of 0** (status=0, empty UUID) |
| setAlgoKey | system 0 | system 0 (0) | 11 (wire 12) | set `0x02` | `[String.length u8]+UTF-8 pkey`. Firmware ACKs immediately, then in the asynchronous event `0x2004` worker verifies and stores exactly 64B only (wrong lengths also get a success ACK) |
| HR test open / close | health 1 | heartRate 1 (1) | 37→4 / 38→5 | notify 0 | none |
| SpO2 test open | health 1 | spo2 2 (2) | 39→4 | notify 0 | none |
| Temperature daily | health 1 | temperature 3 (3) | 24→1 | notify 0 | empty payload or 4B day selector (u32LE) |
| HRV test open | health 1 | hrv 4 (4) | 36→4 | notify 0 | none |
| Activity daily / all-day | health 1 | activity 5 (5) | 24→1 / 26→2 | notify 0 | empty payload or 4B day selector |
| Sleep daily / forceAwake | health 1 | sleep 6 (6) | 24→1 / 28→2 | notify 0 | empty payload or 4B day selector / none |
| Sport run start / stop | sport 2 | sportRunCtrl 7 (7) | 31→0 / 32→1 | notify 0 | empty payload (optional) |
| Sport run data | sport 2 | sportRunData 8 (8) | 33→0 | notify 0 | response payload (minimum 12B layout, best-effort) |
| Vivo state / test open | health 1 | vivo 9 (wire 8) | 35→1 / 40→2 | notify 0 | none / 7B response |
| Sport state | sport 2 | sportState 10 (wire 9) | 34→0 | notify 0 | response minimum 6B |

- Health/sport requests use the builders in `R1HealthProtocol.kt`, and `daySelectorPayload(dayIndex)` is a 4B little-endian selector. The wire combinations for test open/close, daily/all-day/forceAwake, and sport control are all listed in the table above.
- **Firmware handler comparison (2.5.0.0005)**: based on the 19 entries in the health module table `0x9EE74`, daily/point/measure accept only status `0x00`, and test-open/close/vivo and sleep force-awake accept only **status `0x02` (bit1=1, bit0=0)**. The app sends these with status `0x02`. With `0x00` the ring stays silent. **There are no handlers for temperature cmdWire 3 or sportRunCtrl/Data (cmd 7/8)** (no response), HRV measure (sub 3) is a no-op, and the sport module has only one entry, `sportState` (cmdWire 9/sub 0). reportEnable (`cmd 0x7F/sub 1`) updates only RAM `0x20006844` without an ACK. For details, see [r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md) chapter 4.
- The full `cmdWire`/`subWire` tables are in [gomore.md](gomore.md) chapter 1; for health v2 response parsing, see section 4.5 below and [gomore.md](gomore.md) chapter 2.

Commands observed in the legacy 15B capture (historical record):

| cmd | sub | Name | payload/meaning |
|---|---|---|---|
| `0x08` | `0x0d` | pairAuth (legacy) | payload `3f 01 01`; v2 uses system subWire 8 with `01` |
| `0x0e` | `0x0c` | config1Get (legacy) | nonce 2B → response `sub=0x18` 13B settings blob |
| `0x0f` | `0x0c` | config2Get (legacy) | nonce 2B → response `sub=0x18` |
| `0x05` | `0x12` | timeSync (legacy) | flags PUSH, payload `b9 0e 10 ff` + u32LE unix sec |
| `0x04` | `0x18` | hrvInit (legacy) | payload `nonce2 + 02 + 00×11` (14B) |
| `0x0a` | `0x12` | linkToGlasses (legacy) | payload `nonce2 + G2 R MAC reversed 6B` (sent twice) |
| `0x02` | `0x2c` | firmware response (legacy) | payload offset2..17 hw 16B, offset18..33 sw 16B |
| `0x11` | `0x85` | serial push (legacy) | extract `[A-Z0-9]{15,}` from payload ASCII |
| `0x01` | `0x24`→ | heart rate push (legacy) | common header `... 10 ff + window u32LE + sample u32LE + tail` |
| `0x01` | `0x20` | activity push (legacy) | tail u16LE samples |
| `0x01` | `0x28` | multi-metric push (legacy) | tail interpretation incomplete (raw storage/display) |
| `0x01` | `0x1c` | small push (unidentified) (legacy) | observed frequently |
| `0x0b` | `0x0c`/`0x25` | algoKey query/response (legacy) | v2 uses system subWire 11 query/12 set ([gomore.md](gomore.md)) |
| `0x7e/0x7f` | `0x16`/`0x13` | phoneStatus/ack | observed, unimplemented |

> The legacy table is based on early HCI captures and `g2-kit-unofficial/ble/ring.ts`, among others. The current example app sends every request as v2; legacy is kept only for decoding and viewing past captures. v2 `pairDelete` is confirmed as system subWire 19 and `deleteRingInfo` as wire 132 (the example provides a `deleteRingInfo` builder/test; `pairDelete` documents only firmware handler evidence). `phoneStatus` (legacy `0x7e/0x7f`) is not in the 2.5.0 `BleRing1SubCmd`/`BleRing1Cmd` ordinals, so it is not a v2 transmission target.

### 4.4 Initialization sequence

```
GATT ready (BAE80001/0012/0013, MTU 247)
 → Android SMP bonding (createBond + awaitBond; the user accepts the OS confirmation dialog)
 → pairAuthInit(seq, payload=01)                 [v2 system subWire 8]
 → 120ms → healthSettingsStatus(seq)             [system subWire 14; formerly config1Get]
 → 90ms  → systemSettingsStatus(seq)             [system subWire 15; formerly config2Get]
 → 90ms  → timeSync(seq)                         [system subWire 5, SET, 12B: tz hours i16LE + unix u32LE + zeros]
 → 90ms  → hrvInit(seq)                          [health cmd 4 subWire 4, SET]
 → 150ms → (G2 ready) G2 RING_INFO + R1 linkToGlasses ×2 (v2 system subWire 10, G2 R/L MAC reversed 6B+6B=12B)
 → update ready state → getAlgoKeyStatus(seq)    [system subWire 11]
      → if status==1, automatically send setAlgoKey(subWire 12) with the local pkey (GoMore local built-in)
```

- If G2 is not ready yet, `linkToGlasses` is sent later in `g2RingBindJob` after G2 is ready.
- On `linkToGlasses` success, the R1 address/name is stored in `SettingsStore.pairedRingAddress/Name`.
- The G2-side `ringMac` used in G2 `DevCfg RING_INFO`/`UNPAIR(dev=RING)` and G2Setting dominantHand uses the reversed MAC. The v2 `linkToGlasses` payload is 12B: G2 R MAC reversed 6B + G2 L MAC reversed 6B. The official app `BleRing1SystemHostMac.isComplete` proceeds with `toBytes()`/`advStart` only when both R and L parse as 6B, and the R1 firmware subWire 0x0a handler also rejects payloads shorter than 12B with an ack error.
- Android SMP bonding is actual BLE security (LE Secure Connections), and `pairAuth` is a local app-level handshake after that. No Even server, account, or internet is required.
- The legacy capture sequence (pairAuth `08 0d 3f 01 01` → config1/2 `0e/0f 0c` → timeSync `05 12` → hrvInit `04 18`) is kept only for decoder compatibility.

### 4.5 Health push parsing

#### v2 (2.5.0 current)

- v2 health/sport responses arrive as `BleRing1Model` (module/cmt/sub/status/payload). `R1HealthProtocol.parse()` extracts metric/sub names and known fixed fields on a best-effort basis.
- Detailed layouts are documented in [r1-health.md](r1-health.md). Summary:
  - ActivityDaily: 7B item `slot u8 (10 min), steps s16, actKcal s16, allKcal s16`; timestamp=`baseSec*1000 + slot*600000`.
  - CommonDaily: 4B compact (avg/max/min u8) or 7B wide (HRV, s16); timestamp `baseSec*1000 + hour*3600*1000`. The `withLatestData` block has a 12B header in compact mode and a 13B header in wide mode.
  - Sleep: 32B header + 3B stage (`type u8, half_minutes u16`) × N + trailing u32 + period tail (hr 5B, hrv 6B, spo2 5B). `payload[1]=efficiency, [2]=score, [3]=end_reason, [8..9]=body_temp, [12..15]=start_ts, [16..19]=end_ts, [20..29]=total/wake/rem/light/deep`.
  - Point: `timezone s16@0, tsSec s32@2, state u8@6, value u8@7(len 8..9)/s16@7(len≥10)`. AllDayActivity: `timezone s16@0, tsSec s32@2, steps s32@6, calories s16@10, extra s16@12`.
  - PeriodPoint fragments: `u16 count` + entries `timestamp u32 + value u8 (5B) or u16 (6B)`; valid only when lengths match exactly.
  - SportState (cmd 10): minimum 6B, state code `payload[5]`; SportRunData (cmd 8): minimum 12B, u32@3 (duration), u16@7 (distance), u32@9 (calories); VivoTestResult (cmd 9): exactly 7B, result type `payload[6]`.
  - HeartRate (cmd 1): extract values in the 30..220 range as bpm candidates from 6B or more; SpO2 (cmd 2): candidates in the 70..100 range; HRV (cmd 4): u16LE@0 (ms), Temperature (cmd 3): u16LE@0 (the 0.01°C scale still lacks sufficient evidence; best-effort 3696→36.96°C).
  - Daily health items form a variable-length list, so the full payload hex is always preserved and used for UI/RAW merging.
- Status ack detection: `status bit0=1` (ack) && `bits2..3=0` (ok). Measurement frames have `bit0=0` (notify) and are stored/merged into RAW. ACK frames are only stored in RAW and are not reflected in measurements.
- For GoMore activation/RAW merge/ready JSON/local pkey, see [gomore.md](gomore.md) chapter 2.

#### legacy 15B capture push (historical record)

Common payload format (length ≥13):

```
[0..1]  per-push nonce/hash
[2]     flag byte (01/02/03/04)
[3..4]  fixed marker 10 ff
[5..8]  window-start timestamp u32LE
[9..12] sample timestamp u32LE
[13..]  metric-specific tail
```

- **Heart rate (sub 0x24 legacy)**: interpret the tail as 4-byte groups `[intervalMin, bpm, bpm, bpm]`. `extractBpm` chooses the maximum value in the 30..220 range as the display BPM.
- **Activity (sub 0x20 legacy)**: interpret the tail as an array of 2-byte u16LE samples and use the last value for the step count display.
- **Multi (sub 0x28 legacy)**: keep the raw tail in logs/state and update `lastHealthAt`.
- `RingRawData` from the G2 relay (`0x91`) is also parsed and reflected in R1 state as battery/chargeStates/hr/spo2/hrv/temp/steps.

### 4.6 Pairing/unpairing

- **Local unpair (`ringUnpair`)**: remove the saved pairing address/name, send `DevCfg UNPAIR(dev=RING, ringMac=reversed MAC)` if G2 is connected, disconnect R1 BLE and reset state. Automatic G2 `RING_INFO`/`linkToGlasses` rebinding does not happen on the next G2 connection because the R1 address has been erased (until the user connects R1 again).
- **Unpair ring from G2 (`g2UnpairRing`)**: performs the same full path as `ringUnpair()`.
- **pairAuth / GoMore setAlgoKey / pairDelete / deleteRingInfo**: in 2.5.0 v2, authentication is SMP bonding + pairAuth (v2 system cmd 0/subWire 8, payload `01`; legacy capture `08 0d 3f 01 01`), and the GoMore pkey is a health algorithm license rather than authentication. The protocol flow is `getAlgoKeyStatus` (system subWire 11) → response `[status][prefix][UUID]` → generate the local built-in 64-character pkey → `setAlgoKey` (subWire 12, `[String.length][UTF-8 pkey]`). **2.5.0.0005 firmware measurements**: because of the stub, `getAlgoKeyStatus` (`0x87FD4`) returns only **25 bytes of 0** with status=0 and an empty UUID, and `setAlgoKey` (`0x88A40`) sends a success ACK **before** length validation, then validates and stores exactly 64B in the asynchronous event `0x2004` worker (`0x3BFA0`→`0x72DD0`) (wrong lengths still get a success ACK; flash is unchanged). `pKey.bin` is stored in FAL `device_flash+0xA000/0x1000` as `{u32 len=0x40, u32 crc32c}+64B`, and `01PEpKey.bin` is magic `01PE` + the `pKey.bin` name. It runs without a GoMore server/API/account, shows locally built-in health data immediately at app start, and persistently stores/merges R1 RAW frames ([`gomore.md`](gomore.md), [`knowledge/docs/firmware/r1-protocol-handlers.md`](../firmware/r1-protocol-handlers.md) chapter 5). `pairDelete` was confirmed as v2 system subWire 19 (ACK→100ms→event `0x8000`) and `deleteRingInfo` as wire 132 (payload `[0x02]`, SET, type 1/2 validation followed by event `0x2007`). `linkToGlasses` is a RAM binding, and no flash write was found. `phoneStatus` is not in the 2.5.0 v2 enum.

### 4.7 G2 ring relay (service `0x91`)

`RingDataPackage{1 commandId, 2 magicRandom, 3 event{1 ringMac bytes, 2 eventId eRingEvent, 3 eventParam, 4 errorCode}, 4 rawData{1 battery, 2 chargeStates, 3 hr, 4 hrTimestamp, 5 spo2, 6 spo2Timestamp, 7 hrv, 8 hrvTimestamp, 9 temp, 10 tempTimestamp, 11 actKcal, 12 actKcalTimestamp, 13 allKcal, 14 allKcalTimestamp, 15 steps, 16 stepsTimestamp, 17 errorCode}}`.

- `eRingCommandId`: `0 NONE, 1 EVENT, 2 RAW_DATA`.
- On reception, update the R1 state and set `linkedToGlasses` to true.

---

## 5. Debug ADB BLE bridge (shared app connection)

During debugging and feature development, the PC can **share the app's existing G2 R/L and R1 GATT connections** to observe packets and protocol traffic in real time and inject raw bytes. `debug/AdbBleBridge.kt` opens a JSON-lines TCP server on `127.0.0.1:8765` (configurable), and `EvenBleController` supplies app connections/traffic through the `Host` interface (`bridgeSnapshot/bridgeConnections/bridgeLogs/bridgeSendRaw`) and `emitBridgeTraffic()`. It does not create a separate `BluetoothGatt` session, so it does not conflict with the app's normal connection.

### 5.1 Enabling and disabling

1. Connect G2 R/L and R1 in the app UI first.
2. Turn on the **Tools tab → ADB BLE bridge (debug)** switch, or use an adb broadcast:
   ```bash
   adb shell am broadcast -n com.even.kotlin/.debug.BleBridgeControlReceiver \
       -a com.even.kotlin.DEBUG_BLE_BRIDGE_START --ei port 8765
   adb shell am broadcast -n com.even.kotlin/.debug.BleBridgeControlReceiver \
       -a com.even.kotlin.DEBUG_BLE_BRIDGE_STOP
   ```
3. Forwarding and checking:
   ```bash
   adb forward tcp:8765 tcp:8765
   python3 knowledge/tools/adb_ble_bridge.py status
   python3 knowledge/tools/adb_ble_bridge.py connections
   ```
   `knowledge/tools/adb_ble_bridge.py start` performs the start broadcast together with `adb forward`.

### 5.2 Transport format and commands

- One JSON object per line (UTF-8, `\n`), response `{"id", "ok":true, "result"}` or `{"id", "ok":false, "code","error"}`, event `{"event":"traffic", ...}`.
- Commands: `ping`, `status` (adapter/permissions/app state/shared connections), `connections`, `logs` (limit 1..300, newest first), `send` (role + hex data).
- Shared roles:
  - `g2` (aliases `g2_r`, `g2r`, `right`): G2 R command channel, write `…5401`, notify `…5402`
  - `g2_left` (`g2_l`, `g2l`, `left`): G2 L auxiliary connection, write `…5401`, notify `…5402`, raw notify `…6402` (6450 service)
  - `r1` (`ring`): R1 ring, write `BAE80012`, notify `BAE80013`
- Each `connections` entry includes `role, aliases, label, address, name, ready, connected, stage, mtu, serviceUuid, writeUuid, notifyUuid, rawNotifyUuid`. Disconnecting in the app removes the entry.
- `send` does not create a new connection; it sends raw bytes through the existing `BleGattClient.write()`. To preserve ordering with the app, `g2` serializes with `g2SendMutex`, `g2_left` with `g2LeftSendMutex`, and `r1` with `ringSendMutex`. The response comes after `onCharacteristicWrite` completes; if the app's 800ms write timeout closes the connection, it returns `write_failed`.

### 5.3 `traffic` events (packet debugging)

```json
{"event":"traffic","ts":1765800000123,"direction":"tx","role":"g2",
 "address":"AA:BB:CC:DD:EE:FF","service":"00002760-...5450",
 "characteristic":"00002760-...5401","len":17,"data":"aa2101...",
 "summary":"svc=0x80 sync=12 pkt=1/1 len=7 syncBoth=true"}
```

`emitBridgeTraffic()` call sites:

| Direction | role | Location | Target |
|---|---|---|---|
| TX | `g2` | `sendG2()` each AA frame | settings/EvenHub/EvenAI/heartbeat/notifications, etc. |
| TX | `g2` | `g2SendRaw()` / `send g2` | console/bridge raw |
| RX | `g2` | `g2Listener.onGattNotification()` | original AA frame before reassembly |
| RX | `g2_left` | `g2LeftListener.onGattRawNotification()` | 205B LC3 microphone packet (every packet) |
| RX | `g2_left` | `g2LeftListener.onGattNotification()` | L lens notification |
| TX | `r1` | `ringSend()` each packet | pairAuth/config/timeSync/HRV/link/health |
| TX | `r1` | `send r1` (console `ringSendRaw` goes through `ringSend`) | raw |
| RX | `r1` | `handleRingNotification()` | all R1 packets (including parse failures) |

The `summary` field contains G2 AA (`svc/sync/pkt/flags/len/crc`), R1 (`ring seq/flags/cmd/sub/payload`), G2 L mic (`mic marker/seq/len`), and raw (`raw N B`, `bridge raw N B`) summaries. The `logs` command returns the app's recent `LogEntry` (`time, dir, tag, summary, hex`) newest first. For detailed protocol and CLI usage, see [`adb-ble-bridge.md`](adb-ble-bridge.md).

### 5.4 Limitations

- It remains alive only while the app process is alive. Disconnecting in the app removes shared connections.
- `send` bypasses the app protocol state machine, so sending incorrect raw bytes during authentication/synchronization can leave the session in an abnormal state.
- It is localhost-only and binds with the `INTERNET` permission. The emulator has no BLE radio, so actual shared connections must be verified on a physical device.

---

## 6. Notification pipeline (Android → glasses)

```
[Sample notification UI] ─┐
                          ├─► EvenBleController.dispatchNotification()
[Android NotificationListenerService]
  (NotificationForwardService)
    - exclude group summaries and empty notifications
    - ignore own package and system packages
    - extract title/body/subtitle/app label/time
                │
                ├─ notification use off → ignore
                ├─ do-not-disturb option on + system filter != ALL → skip
                ├─ issue msg_id (32-bit cycle, new id when content changes)
                ├─ update recent notification list (max 12) state
                └─ G2 connected + auto-display + EvenAI inactive →
                      efs_transmit file notification (ANDROID_MSG_JSON_NOTIFICATION)
                        - only on failure, G2 EvenHub "Notification · App name" overlay fallback
                        - auto g2EvenHubClose() after durationSec
```

- **Android access**: `NotificationForwardService` declares the `BIND_NOTIFICATION_LISTENER_SERVICE` permission and an intent-filter in the manifest as a `NotificationListenerService`. It works after the user allows system notification access and enables "Forward Android notifications to glasses" in the Tools tab.
- **Binder thread handling**: service callbacks are not on the main thread, so `forwardAndroidNotification`/`dismissForwardedNotification` switch to the main looper to update state.
- **Update/delete**: when content changes under the same `sbn.key`, update with a new msg_id and close the previous G2 overlay. When a notification is removed, `dismissForwardedNotification` closes the G2 overlay. "Clear list" empties both the recent list and the forwarded key/msg_id map.
- **G2 official path**: `sendNotificationFileLocked` uploads a type 1 `ANDROID_MSG_JSON_NOTIFICATION` JSON file to the `user/notify_whitelist.json` path (newlines replaced with `|`). It falls back to the EvenHub overlay only on failure. During an EvenAI session, the overlay does not cover the AI screen.
- **Whitelist/settings**: after G2 is ready, sends `NotificationControl` (cmd 1) → `WhitelistCtrl` (cmd 3) → whitelist JSON upload → `WhitelistChk` (cmd 4, CRC32) in order, and resends once on FILE_INEXIST/FAIL.
- **EFS upload**: the firmware checks the custom CRC-32C (`FUN_0048A310`, poly `0x1EDC6F41`, init 0) and the exact file size. See [g2-ota-security.md](../firmware/g2-ota-security.md) chapter 4 for the reply sequence.
- **Auto-close/do-not-disturb**: the G2 overlay closes automatically after `durationSec`, and a new notification cancels the previous timer. When `avoidDisturb` is enabled, transmission is skipped when the system `NotificationManager.currentInterruptionFilter != INTERRUPTION_FILTER_ALL`.
- **G2 notification settings (NotificationDataPackage 0x04)**: the full `eNotificationCommandId` values are `0 NONE_COMMAND, 1 NOTIFICATION_CTRL, 2 NOTIFICATION_IOS, 3 NOTIFICATION_WHITELIST_CTRL, 4 NOTIFICATION_WHITELIST_CHK, 161 NOTIFICATION_COMM_RSP`, and `eWhitelistCheckStatus` is `0 UNKNOWN_STATUS, 1 FILE_INEXIST, 2 CHECK_SUCCESS, 3 CHECK_FAIL`. Actual transmissions use `1 NOTIFICATION_CTRL`, `3 NOTIFICATION_WHITELIST_CTRL`, `4 NOTIFICATION_WHITELIST_CHK`, and `161 NOTIFICATION_COMM_RSP`. For detailed JSON/packet layouts, see [`rebuild-guide.md`](../implementation/rebuild-guide.md) 4.3 File service and `EfsTransmitProto.kt`, `NotificationFileJson.kt`.

---

## 7. Pairing and session lifecycle

### 7.1 Simultaneous G2 + R1 connection (main scenario)

```
[App scan]
  ├─ Even G2_*_L_*  ──┐
  ├─ Even G2_*_R_*  ──┼─► connectG2(R first)
  └─ EVEN R1_*      ──┘        │
                               ├─ G2 R GATT → auth → pipe role → timeSync → config → EvenAI config
                               ├─ G2 L auxiliary GATT (5402 + 6402 CCCD) → wait for raw mic
                               └─ G2 RING_INFO (if an R1 address exists)
[EVEN R1 connection: offline pairing]
  └─ R1 GATT (createBond requests SMP bonding + awaitBond 25s) → pairAuth(v2 system subWire 8, payload `01`; legacy capture `080d 3f0101`) → health/system settings status(subWire 14/15) → timeSync(subWire 5) → HRV init(subWire 4)
       → if G2 is ready, G2 RING_INFO + linkToGlasses×2 (v2 system subWire 10, R/L MAC reversed 6B+6B=12B)
       → linkedToGlasses=true, save pairedRing
[Operation]
  - G2: settings/EvenHub/EvenAI/microphone LC3
  - R1: health push/serial/firmware/HRV, receive G2 relay (0x91)
```

### 7.2 Fully offline pairing (no official app or internet)

- **No pairing prerequisites**: the app's `startOfflinePairing()` finds the G2 right (R) lens and R1 by BLE scan and connects to both automatically. The official app, account, server, and internet are not required at any step.
- **G2**: `DevCfg AUTH(secAuth=1, phoneType=4)` → `PIPE_ROLE_CHANGE(RIGHT)` → `TIME_SYNC` → `CFG_REQ` → ready. If the L lens is also scanned, the L auxiliary GATT (6450/6402) connects automatically.
- **R1**: `createBond()` requests Android SMP bonding and `awaitBond(25s)` waits for completion (requires accepting the system pairing confirmation dialog). Then pairAuth (v2 system subWire 8, payload `01`; legacy `080d 3f0101`) → health/system settings status → timeSync → hrvInit → G2 `RING_INFO` + linkToGlasses (R/L MAC reversed 12B) ×2.
- **Unpairing**: G2 DevCfg UNPAIR(GLASSES)/RESTORE_FACTORY + remove OS bonding + delete saved device; R1 `removeBond()` + delete saved address/name + G2 UNPAIR(dev=RING, reversed MAC). All of this completes locally.
- The GoMore pkey is an algorithm license rather than authentication, so it is not required for pairing; activation is attempted with the local built-in pkey (no server/API). ESDK is enterprise-only and unused.

### 7.3 Disconnect/unpair

- **G2 user disconnect**: close G2/auxiliary L connections, cancel jobs, set R1 `linkedToGlasses=false` (the R1 connection itself is kept).
- **G2 unpair**: send `DevCfg UNPAIR(dev=GLASSES)` + delete the last device information in `SettingsStore`.
- **G2 factory reset/quick restart**: `DevCfg RESTORE_FACTORY(cmd13, field12)` / `QUICK_RESTART(cmd15, field14)` respectively.
- **G2 authentication retry**: repeat from Auth through pipe role/time synchronization/settings request.
- **R1 local unpair**: delete saved R1 address/name, send `UNPAIR(dev=RING, ringMac=reversed)` if G2 is connected, disconnect R1 BLE and reset state. It is not automatically rebound on the next G2 connection.

---

## 8. Mock external APIs and local persistence

| Area | Official app | This app | Implementation |
|---|---|---|---|
| Account/login | Even cloud account | **Not used** (no account, token, or login UI/gate) | - |
| Translation | server translation | local sample dictionary without an account (ko↔en/ja/zh) + fallback | `MockBackend.translate` |
| Weather/calendar | weather/calendar API | Seoul 22°C clear + 3 sample schedules | `MockBackend.weather/calendar` |
| Notes | cloud note sync | local note list CRUD + glasses display | `MockBackend.sampleNotes`, controller |
| Quicklist | cloud quicklist | local to-do list add/toggle + glasses display | `MockBackend.sampleQuicklist` |
| Even AI/ASR | WebSocket AI + ASR server | same protocol, response is `buildMockAiReply` | `EvenAiProto`, controller |
| R1 pairAuth | pairDelete (firmware only) | SMP bonding + pairAuth (0x01); GoMore is a non-authentication health algorithm license, so v2 `getAlgoKeyStatus`/`setAlgoKey` + automatic local built-in pkey + RAW storage/local data ([`gomore.md`](gomore.md)); `pairDelete` is v2 subWire 19, `deleteRingInfo` is wire 132 (`[0x02]` SET) | `RingProtocol`, controller |
| G2 notification file | efs_transmit JSON file | official JSON file transmission + EvenHub fallback on failure | `EfsTransmitProto`, `NotificationFileJson` |
| G2 NotificationControl | 0x04 control | sent with actual command id | `NotificationProto` |
| Firmware update | server/app OTA | G2 2.5.1.12 / R1 2.5.1.0007 SHA-pinned packages, fetched on demand | `EvenOta`, `G2OtaProto`, `R1DfuProto`, `FirmwareUpdater` |

`SettingsStore` keys (SharedPreferences `even_kotlin_prefs`):

- `last_name`, `last_address`, `last_family`
- `notif_enabled`, `notif_auto_display`, `notif_duration_sec`, `notif_avoid_disturb`, `notif_forward_incoming`
- `notif_whitelist_apps`, `notif_whitelist_disabled`
- `paired_ring_address`, `paired_ring_name`
- `gomore_local_enabled`, `gomore_local_pkey`, `gomore_local_activated_at`, `gomore_raw_export_path`, `gomore_ready_export_path`

---

## 9. Timeout, retry, and error handling summary

| Situation | Policy |
|---|---|
| GATT connection | 12-second timeout; on failure, show status error and close |
| Service/characteristic/CCCD | if no CCCD, proceed to next step; write start failure/timeout (2.5s)/failed status is a connection failure |
| MTU | request failure/rejection/1.5s no response → ready with default ATT MTU 23 |
| BLE write | on 800ms timeout, complete deferred with false + close connection via `fail()` (prevents late callback mixing) |
| G2 AUTH | up to 3 attempts, waits 1.8s for response. Connection kept and retry possible even without response |
| G2 heartbeat | 15-second DevCfg, `syncBoth=false` |
| G2 EvenHub heartbeat | 5-second interval while a page is open |
| G2 Setting response | magic→tag tracking, log + re-request default settings on reject flag |
| G2 write failure | stop that transmission, reflect in status/log |
| R1 write | `ringSendMutex` + BLE write await, failure log |
| Android notification | deliver to main looper, new msg_id on content change, close G2 overlay on delete |

---

## 10. Verification, tests, and limitations

### 10.1 Unit tests (84 in the baseline run, all passing)

19 test files / 84 `@Test` methods:

- `Crc16Test`: CCITT-FALSE vectors.
- `G2FrameTest`: AA header/fragmentation/reassembly/CRC error/231B split.
- `G2ProtoTest`: protobuf negative varint, DevCfg Auth/TimeSync/Heartbeat, RingInfo/Unpair explicit 0, G2Setting report/response/Info echo.
- `EvenHubTest`: create/text/shutdown/heartbeat, input events, ack success codes (field 6/10/12/15, etc.), AudioCtr field18/19, IMU field22/23, menu field25/26.
- `EvenAiProtoTest`: CTRL/ASK/ANALYSE/REPLY/EVENT/HEARTBEAT/CONFIG round trips, code point splitting, VAD/HOME/HISTORY/SKILL/agent.
- `EvenHubImageTest`: 4bpp BMP header/palette/tile/fragment/page layout.
- `EvenServicesProtoTest`: Note direction/Quicklist/Health/Prompt/Terminal/Dashboard/Menu layout.
- `EfsTransmitProtoTest`: START 93B/chunk/response, notification/whitelist JSON/CRC/UTC date.
- `RingProtocolTest`: legacy capture hex vectors (pairAuth/linkToGlasses/timeSync/config1/config2/hrvInit), v2 CRC/encoding/decoding/module-specific cmdWire, GoMore 64B pkey verification, health push/firmware/serial, reversed MAC helper, linkToGlasses 12B (R/L), settings status 12B layout, deleteRingInfo wire132 SET.
- `GoMoreLocalTest`: local pkey determinism/priority, immediate health data, RAW merge/ACK exclusion/epoch ordering, ready JSON/control character escaping, RAW storage/export/clear.
- `GoMoreDemoTest`: service demo/R1 v2 health commands and parsers.
- `MockBackendTest`: translation dictionary/fallback/zh/AI/dictation/conversation summary, briefing/quicklist format.
- `DeviceClassifierTest`: G2/R1 name/left-right/pair key, G1 name is UNKNOWN (unsupported).
- `EvenOtaTest`: CRC32C vectors, full latest 2.5.0.14 EVENOTA verification, tamper rejection.
- `G2OtaProtoTest`: CRC16 golden frame, 232B split, ACK fixture.
- `R1DfuProtoTest`: DFU payload/response/SELECT parsing/packet splitting.
- `MiniJsonTest`: ADB BLE bridge request parsing/serialization/error handling.
- `G2MicCodecTest`: LC3 frame splitting/PCM state.
- `DashboardExtLayoutTest`: layout protobuf/hash/fragments.

For test execution results and the full list, see [`testing-and-verification.md`](../operations/testing-and-verification.md) chapter 2.

### 10.2 Emulator verification

- Installed the debug APK on Android 16 (API 36) AVD `even_test` successfully.
- Verified rendering of 8 tabs (Devices/Status/AI/Apps/Tools/Settings/Console/Info), with no FATAL exceptions.
- ADB BLE bridge ping/status/connections/logs/send error/monitor/STOP smoke passed.
- No physical BLE hardware, so G2/R1 physical device communication and OTA/DFU verification were not performed.

### 10.3 Unimplemented items and limitations

- No physical G2/R1 hardware BLE communication or OTA/DFU validation (no BLE adapter in the environment). 2.5.0.14 has hardwareValidated=false in the archive.
- Even AI HISTORY/SKILL protocol and UI implemented (page request/item/end, skill UI model, confirm/cancel/timeout/suggestion events). The actual AI/ASR/translation/weather servers are mocks; GoMore/health runs with a local built-in engine + R1 RAW without a server/API.
- R1 health v2 commands and frame parsing, locally built-in sleep/sport/HRV/SpO2/skin temperature/heart rate time series usable immediately at app start, and RAW persistent storage/analysis/export implemented. The daily/sleep/point/allDay byte layouts are fully analyzed ([r1-health.md](r1-health.md)); some example parsers remain raw/best-effort. `pairDelete` is documented in firmware docs with only the wire confirmed, and `phoneStatus` is not in the v2 enum.
- The full Quicklist/Notification/DevCfg/Conversate enum values were confirmed from objs.txt (Appendix A.2). Some commandId enums such as Teleprompt/Transcribe/Navigation/Onboarding/Logger/Tracepoint/DashboardExt still lack names in AOT, so they keep the default 0 fallback and field-based detection. Quicklist foreground commandIds (`4 FOREGROUND_CONTROL, 5 FOREGROUND_ASR_RESULT, 6 FOREGROUND_RESULT`) and action/outcome values are also confirmed, but the example keeps only the parser.
- DashboardExt widget editing/layout upload implements the full protocol flow; physical device response validation is not possible (no BLE in the environment).
- R1 v2/GoMore was verified with blutter asm + own round-trip tests, and comparison against real captures is unverified ([`gomore.md`](gomore.md)).
- 1000B `pt_ota` separation, ESDK public key/message/status, and the EFS START 93B firmware layout were confirmed (the EFS firmware custom CRC-32C vs app IEEE CRC-32 and the `fileSize+2` mismatch are ISSUES). G2 `eHealthSleepState` (0 UNKNOWN,1 AWAKE,2 ASLEEP) and R1 `BleRing1SleepStageType` (0 awake,1 rem,2 light,3 deep) are confirmed. For the R1 sleep payload, the builder writes `[2]=0` initial value, `[4..7]` stage ratio, `[10..11]` timezone, and second-unit time; the score writer/app unit difference is unconfirmed. Firmware temperature internal unit was confirmed as 0.001°C, and sleep body_temp is converted at 0.01°C. For details, see [knowledge/docs/firmware/](../firmware/README.md).
- The official app cloud API path/auth catalog is in [`cloud-api.md`](../reference/cloud-api.md), and the health architecture is in [`gomore.md`](gomore.md) 3.1.
- For the full detailed list, see [`rebuild-guide.md`](../implementation/rebuild-guide.md) chapter 12 and [`firmware-ota.md`](firmware-ota.md) chapter 6.

### 10.4 Final verification results

- `./gradlew --no-daemon testDebugUnitTest` passed 84 tests with 0 failures.
- `./gradlew --no-daemon assembleDebug` generated the debug APK.
- `./gradlew --no-daemon lintDebug` reported 0 errors (33 warnings, 6 hints).
- AVD `even_test` (API 36, headless/swiftshader) installation, 8-tab rendering, switching 12 sections in the `Apps` tab, and no FATAL logs were confirmed.
- Detailed procedure/checklist: [`testing-and-verification.md`](../operations/testing-and-verification.md).

---

## Appendix A. Enum and constant tables

### A.1 G2 SIDs

`0x01` dashboard/app launch, `0x03` menu, `0x04` notification, `0x05` translation, `0x06` teleprompt,
`0x07` Even AI, `0x08` navigation, `0x09` settings, `0x0A` transcribe, `0x0B` conversate,
`0x0C` quicklist, `0x0D` SyncInfo, `0x0E` health, `0x0F` logger, `0x10` onboarding,
`0x11` tracepoint, `0x12` note, `0x13` audio report, `0x1F` dashboard extension,
`0x20` module config, `0x30` terminal, `0x80` DevCfg, `0x81` glasses case, `0x91` R1 relay,
`0xC0/0xC1` OTA, `0xC4/0xC5/0xC6` file service, `0xE0` EvenHub.

### A.2 G2 enums

- `eDevice`: 0 RING, 1 GLASSES, 2 RING_GLASSES, 4 PHONE_ANDROID
- `eGlassesLR`: 0 BOTH, 1 RIGHT
- `ShortcutApplicationType`: 0 NONE, 1 EVEN_AI, 2 MENU, 3 QUICK_NOTE, 4 QUICKLIST, 5 NOTIFICATION, 6 CONVERSATE, 7 TRANSLATE, 8 TELEPROMPT, 9 NAVIGATE, 10 TERMINAL, 12 EVENHUB
- `TemperatureUnit`: 0 UNKNOWN, 1 CELSIUS, 2 FAHRENHEIT
- `eErrorCode`: 0 SUCCESS, 6 NULL, 7 FAIL, 8 NOT_SUPPORT, 11 INVALID_LENGTH
- EvenHub `EventSourceType`: 1 touch (glasses), 2 touch (ring), 3 button
- EvenHub `SysEventType`: 0 CLICK, 1 SCROLL_TOP, 2 SCROLL_BOTTOM, 3 DOUBLE_CLICK, 4 FOREGROUND_ENTER, 5 FOREGROUND_EXIT, 6 ABNORMAL_EXIT, 7 SYSTEM_EXIT, 8 IMU_DATA_REPORT
- EvenAI `eEvenAICommandId`: 0 NONE, 1 CTRL, 2 VAD_INFO, 3 ASK, 4 ANALYSE, 5 REPLY, 6 SKILL, 7 PROMPT, 8 EVENT, 9 HEARTBEAT, 10 CONFIG, 11 HOME, 12 HISTORY, 13 AGENT_SYNC, 14 AGENT_MENU_REQUEST, 15 AGENT_SWITCH_REQUEST, 16 AGENT_SWITCH_RESPONSE, 17 AGENT_SWITCH_INFO
- EvenAI `eEvenAIEvent`: 1 SCROLL, 2 STREAM_COMPLETE, 4 DOUBLE_CLICK, 5 LONG_PRESS, 6 SKILL_ACTION_CONFIRM, 7 SKILL_ACTION_CONFIRM_TIMEOUT, 8 SKILL_ACTION_CANCEL, 9 SUGGESTION_CONFIRM, 10 HOME_REQUEST
- DevCfg `eDevCfgCommandId` all 22 values: 0 NONE, 1 CONNECT_PRO, 2 SERVICE_PRO, 3 COMMAND_PRO, 4 AUTHENTICATION, 5 PIPE_ROLE_CHANGE, 6 RING_CONNECT_INFO, 7 BLE_CONNECT_PARAM, 8 DISCONNECT_INFO, 9 UNPAIR_INFO, 10 COMMAND_EXCEPTION, 11 SET_DEVICE_INFO, 12 GET_DEVICE_INFO, 13 RESTORE_TO_FACTORY_SETTINGS, 14 BASE_CONNECT_HEART_BEAT, 15 QUICK_RESTART, 128 TIME_SYNC, 129 AUD_CONTROL, 130 HEARTBEAT_CFG_SET, 131 HEARTBEAT_CFG_GET, 132 HEARTBEAT_REPORT, 255 COMMAND_ERROR
- Quicklist `eQuicklistCommandId`: 0 NONE_COMMAND, 1 ITEM, 2 MULT_ITEMS, 3 EVENT, 4 FOREGROUND_CONTROL, 5 FOREGROUND_ASR_RESULT, 6 FOREGROUND_RESULT, 161 COMM_RSP. `eQuicklistDataType`: 0 UNKNOWN_TYPE, 1 FULL_UPDATE, 2 ADD, 3 MODIFY, 4 DELETE. `eQuicklistEvent`: 0 NONE_EVENT, 1 UPDATE_DATA_UP, 2 UPDATE_DATA_DOWN. `eQuicklistTsType`: 0 DATETIME, 1 DATE, 2 TIME. `eQuicklistForegroundControlAction`: 0 FOREGROUND_CONTROL_NONE, 1 FOREGROUND_CONTROL_START, 2 FOREGROUND_CONTROL_STOP_MANUAL, 3 FOREGROUND_CONTROL_STOP_TIMEOUT, 4 FOREGROUND_CONTROL_CANCEL. `eQuicklistForegroundOutcome`: 0 QUICKLIST_OUTCOME_UNKNOWN, 1 QUICKLIST_OUTCOME_SUCCESS, 2 QUICKLIST_OUTCOME_NETWORK_ERR, 3 QUICKLIST_OUTCOME_TROUBLE_UNDERSTAND, 4 QUICKLIST_OUTCOME_AUDIO_ERROR, 5 QUICKLIST_OUTCOME_ASR_SERVER_ERR, 6 QUICKLIST_OUTCOME_AI_SERVER_ERR
- Notification `eNotificationCommandId`: 0 NONE_COMMAND, 1 NOTIFICATION_CTRL, 2 NOTIFICATION_IOS, 3 NOTIFICATION_WHITELIST_CTRL, 4 NOTIFICATION_WHITELIST_CHK, 161 NOTIFICATION_COMM_RSP. `eWhitelistCheckStatus`: 0 UNKNOWN_STATUS, 1 FILE_INEXIST, 2 CHECK_SUCCESS, 3 CHECK_FAIL
- Conversate `ConversateCommandId` all 17 values: 0 CONVERSATE_NONE, 1 CONVERSATE_CONTROL, 2 CONVERSATE_PREP_NOTE_LIST_REQUEST, 3 CONVERSATE_PREP_NOTE_LIST, 4 CONVERSATE_PREP_NOTE_SELECT, 5 CONVERSATE_TAG_DATA, 6 CONVERSATE_TRANSCRIBE_DATA, 7 CONVERSATE_PREP_NOTE_PACKET, 161 CONVERSATE_STATUS_NOTIFY, 162 CONVERSATE_COMM_RESP, 163 CONVERSATE_TAG_TRACKING_DATA, 164 CONVERSATE_OS_REQUEST_INTERFACE_SWITCH, 165 CONVERSATE_APP_RESPONSE_INTERFACE_SWITCH, 166 CONVERSATE_OS_REQUEST_LANG_SWITCH, 167 CONVERSATE_APP_RESPONSE_LANG_SWITCH, 168 CONVERSATE_OS_REQUEST_END_SESSION, 255 CONVERSATE_HEART_BEAT
- R1 health/sleep/period runtime enums are in [r1-health.md](r1-health.md) chapter 4.

---

## Appendix B. Capture and test vectors

### B.1 G2 AA

- payload `08 0c 10 4f 72 00` → CRC `0xCC79`, last packet wire `79 cc`.
- ASCII `123456789` → CRC `0x29B1`.
- 231B payload, MTU 247 → split `[2, 229]`.

### B.2 R1 (hex, lowercase)

- pairAuthInit(seq=1, hash `97 19 53 f9`, payload `3f 01 01`):
  `00971953f964016401000000080d003f0101`
- A synthetic link test uses `02:10:20:80:FE:40`. Its first address encodes as `40 fe 80 20 10 02` in the payload.
- timeSync(seq=3, unix `0x69DD330C`, hash `e0 bf 0d 85`):
  `00e0bf0d8564016403000200051200b90e10ff0c33dd69`
- config1Get(seq=0x28, nonce `91 2f`, hash `d5 fa ce af`):
  `00d5faceaf640164280000000e0c00912f`
- config2Get(seq=0x29, nonce `01 5d`, hash `00 04 5a 68`):
  `00045a68640164290000000f0c00015d`
- hrvInit(seq=0x2C, nonce `1e de`, hash `0e 86 24 a9`):
  `000e8624a96401642c0000000418001ede020000000000000000000000`
- Extract BPM 86 from the heart rate push tail (range 30..220), firmware `2.0.8.0012` / `603MV1.9.3`.

---

## Appendix C. Implementation file map (based on `examples/android/`)

| File | Role |
|---|---|
| `protocol/Proto.kt` | custom protobuf wire writer/reader (varint/fixed64/bytes/double, `*Always`) |
| `protocol/Crc16.kt` | CRC-16/CCITT-FALSE |
| `protocol/G2Frame.kt` | AA frame encoder/decoder/reassembly |
| `protocol/G2Proto.kt` | DevCfg (auth/ring info/unpair/heartbeat/time), G2Setting (InfoFromApp/Report/Respond) |
| `protocol/EvenHubProto.kt` | EvenHub Cmd 0..23, container/text/image/audio/IMU/menu/event/ack codes |
| `protocol/EvenAiProto.kt` | EvenAI packet builder/parser, UTF-8 code point splitting |
| `protocol/EvenProtocols.kt` | Translate/AudioReport/Note/Quicklist/Health/SyncInfo/ModuleConfig/Notification/RingRelay/GlassesCase/GenericDataPackage/G2ServiceCatalog |
| `protocol/EvenServicesProto.kt` | Teleprompt/Navigation/Transcribe/Conversate/Dashboard/Menu/Terminal/Onboarding/Logger/Tracepoint/DashboardExt |
| `protocol/EvenHubImage.kt` | 4bpp BMP encoder/ARGB→tile/fragment/sample |
| `protocol/EfsTransmitProto.kt` | efs_transmit START/DATA/EXPORT/CRC/chunk |
| `protocol/NotificationFileJson.kt` | notification/whitelist JSON/UTC date/app list |
| `protocol/EvenOta.kt` | EVENOTA parser/CRC32C/internal preamble/SHA pin |
| `protocol/G2OtaProto.kt` | G2 OTA AA-0x21 envelope/opcode/ACK |
| `protocol/R1DfuProto.kt` | R1 Nordic DFU constants/payload/response |
| `protocol/RingProtocol.kt` | R1 frame/command/push/firmware/serial/reversed MAC/algoKey |
| `ble/FirmwareGatt.kt`, `ble/FirmwareUpdater.kt` | GATT for firmware, G2 OTA/R1 DFU runner |
| `ble/BleGattClient.kt` | GATT connection/dual CCCD/MTU/serialized writes/timeouts/raw notify |
| `ble/EvenBleController.kt` | scan/session/settings/EvenHub/EvenAI/microphone/R1/notification/pairing/mock flow + shared bridge Host/traffic tap |
| `debug/AdbBleBridge.kt` | localhost JSON-lines bridge (shares app G2/R1 connections, traffic events, raw send) |
| `debug/MiniJson.kt` | dependency-free JSON parser/serializer |
| `debug/BleBridgeControlReceiver.kt` | start/stop bridge via adb broadcast |
| `../../tools/adb_ble_bridge.py` | host CLI (status/connections/send/logs/monitor) |
| `mock/MockBackend.kt` | local mock (translation/weather/schedule/notes/quicklist/AI/dictation/conversation summary, no account) |
| `data/SettingsStore.kt` | local persistence |
| `notify/NotificationForwardService.kt` | Android NotificationListenerService |
| `ui/screens/*` | Devices/Status/AI/Apps/Tools/Settings/Console/Info UI (including `GlassAppsScreen.kt` 12 sections) |
| `../../docs/protocols/firmware-ota.md`, `../../docs/implementation/rebuild-guide.md` | firmware/offline authentication/OTA/DFU, app rebuild guide |

### Evidence sources

- [`../history/protocol-notes-2026-12-15.md`](../history/protocol-notes-2026-12-15.md) for a summary of the full analysis process and results
- `../../specs/proto/proto_schema_raw.json` for the updated 2.5.1 Dart protobuf schema, 362 messages / 1320 fields. See the [2.5.0 to 2.5.1 comparison](../reference/g2-settings-codes.md)
- `../../specs/proto/proto_enums.json` (original `pp.txt` is a blutter artifact) for enums and strings
- public reference repository `g2-kit-unofficial` (`ble/ring.ts`, `ble/ring.test.ts`, `ble/audio.ts`, `ble/docs/*`; [external-repos.md](../reference/external-repos.md)) for G2/R1 capture verification
- public reference repository `G2CC` for G2 AA/EvenHub reference ([external-repos.md](../reference/external-repos.md))
- Ghidra output for `libehpk`, `libmmkv`, and `libeven` must remain outside the repository.
