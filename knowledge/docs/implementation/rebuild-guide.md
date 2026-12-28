# G2/R1 companion app rebuild guide

This document summarizes transport, protocol, screens, state, authentication, firmware, and verification scope so a G2/R1 companion app at the level of `com.even.sg` 2.5.0 can be rebuilt from this document alone. For detailed wire-protocol baselines, always prefer `knowledge/docs/protocols/` and `knowledge/specs/`. The base protocol tables are in [`communication.md`](../protocols/communication.md), R1 v2/GoMore in [`gomore.md`](../protocols/gomore.md), firmware/OTA/DFU in [`firmware-ota.md`](../protocols/firmware-ota.md), and the debug bridge in [`adb-ble-bridge.md`](../protocols/adb-ble-bridge.md). The working implementation is [`packages/protocol`](../../../packages/protocol/README.md), [`packages/react-native`](../../../packages/react-native/README.md), [`packages/lc3`](../../../packages/lc3/README.md) and the [Expo example app](../../../apps/example-react-native/README.md). Where the example app does less than a complete companion, this guide says so.

## 1. Product scope and principles

- Target: Even G2 smart glasses (left/right lens) + Even R1 smart ring. **G1 is not supported** (classified as UNKNOWN by the classifier).
- Main scenario: G2 right lens command channel + left lens auxiliary channel (microphone), with the R1 ring connected over BLE **at the same time**. Mutual binding via the G2 `0x91` ring relay and G2 `DevCfg RING_INFO`/`linkToGlasses`.
- TypeScript throughout, with React Native and Expo. The protocol package has no platform or protobuf dependency; it uses its own `ProtoWriter`/`ProtoReader`. Native code exists only where the OS requires it: bonding, notification capture, microphone capture, LC3 decoding and the debug socket.
- External cloud services (translation/weather/schedule/notes/quicklist/AI/ASR) are replaced with **local test doubles in the app**, and there is no Even account/login/token concept. GoMore/health work from received R1 frames and a local key, with no server/API. However, BLE/GATT/frames/protobuf/file service/OTA/DFU/authentication handshake use the same wire protocol as real devices.
- **Fully offline up to initial pairing with no Even app/account/internet**. G2 uses local DevCfg AUTH/pipe/time/settings; R1 uses SMP bonding (Android `createBond`) + pairAuth (v2 system subWire 8, payload `01`) + health/system settings status/timeSync/HRV + G2 linkToGlasses to connect and bind after scanning. Unpair/reset is handled with DevCfg UNPAIR/restore + OS bond removal + deletion of local storage.
- Mark every unconfirmed protocol item as unconfirmed/substitute instead of speculating, and keep the confirmed evidence (blutter asm, public reference repositories, G2CC captures, public firmware). The list of external repositories is in [external-repos.md](../reference/external-repos.md).

## 2. Module structure

```
packages/protocol/src/
  g2/proto.ts                  own protobuf wire codec (varint/fixed64/double/bytes, *Always)
  g2/crc16.ts                  CRC-16/CCITT-FALSE (init 0xFFFF, poly 0x1021)
  g2/frame.ts                  G2 AA frame/fragmentation/reassembly/CRC
  g2/g2-proto.ts               DevCfg(0x80) + G2Setting(0x09) builder/parser
  g2/even-hub-proto.ts         EvenHub(0xE0) Cmd 0..23, container/image/audio/IMU/menu/events
  g2/even-hub-image.ts         4bpp BMP encoder, ARGB→tile, 4096B fragment splitting, sample images
  g2/even-ai-proto.ts          EvenAI(0x07) with home/agent/history/skill
  g2/even-protocols.ts         Translate/Note/Quicklist/Health/SyncInfo/AudioReport/ModuleConfig/Notification/RingRelay/GlassesCase/Generic/G2ServiceCatalog
  g2/even-services-proto.ts    Teleprompt/Navigation/Transcribe/Conversate/Dashboard/Menu/Terminal/Onboarding/Logger/Tracepoint/DashboardExt
  g2/dashboard-ext-layout.ts   DashboardExt layout protobuf/hash/fragments and firmware limits
  g2/efs-transmit-proto.ts     efs_transmit binary framing/START metadata/chunks/responses
  g2/notification-file-json.ts whitelist/notification JSON serialization, UTC dateText, app list storage format
  g2/even-ota.ts               EVENOTA bundle verification, custom CRC-32C, internal preamble, SHA-256 pin
  g2/g2-ota-proto.ts           G2 OTA-only AA-0x21 envelope/opcode/CRC/ACK
  g2/g2-mic-codec.ts           G2 microphone packet splitting
  dfu/r1-dfu-proto.ts          R1 Nordic DFU constants/payload/responses/CRC/PRN
  dfu/r1-init-packet.ts        R1 signed init packet parsing and digest check
  ring/ring-protocol.ts        R1 v2 (12B model + 5B outer)/legacy frames, commands, health push, firmware, serial, algoKey
  ring/ring-v2-codec.ts        best-effort decoder for R1 v2 system info, etc.
  ring/r1-health-protocol.ts   R1 v2 health/sport command parsing and encoding (best-effort, preserves raw)
  gomore/gomore-local.ts       local 64-character pkey, observed and demo health data, RAW merge, ready JSON
  gomore/gomore-raw-store.ts   RAW TSV format, 2000-line limit, export/reset
  model/device-classifier.ts   G2/R1 name/side/pair key classification (G1 is UNKNOWN)
  debug/mini-json.ts           bridge JSON with exact 64-bit integers
  mock/mock-backend.ts         local test doubles (translation/weather/schedule/notes/quicklist/AI/dictation/conversation summary)
packages/react-native/src/
  ble-plx-transport.ts         GATT connection, notifications, MTU fallback, serial writes/timeouts, bonding
  firmware-profiles.ts         service sets a firmware link must discover
  session/companion-session.ts scan/connect/disconnect, link generations, feature registration, traffic tap
  session/g2-protocol.ts       G2 auth, pipe role, time and settings sequence
  session/r1-protocol.ts       R1 bonding, pairAuth and timeSync sequence
packages/lc3/                  liblc3 Expo module: G2 microphone LC3→PCM
apps/example-react-native/
  src/features/even-ai/        Even AI session, voice wake, microphone stream, mock replies
  src/features/g2-apps/        the G2 mini-apps, EvenHub images and dashboard layouts
  src/features/health/         R1 health, GoMore key, RAW storage; firmware/ holds the G2 OTA and R1 DFU runners
  src/features/tools/          notifications, settings, pairing, console, ADB bridge commands
  src/storage/                 crash-safe JSON files
  src/firmware/                verified firmware cache
  modules/even-notifications/  Android NotificationListenerService
  modules/even-audio/          phone microphone capture
  modules/even-adb-bridge/     localhost JSON-lines server and adb broadcast receiver
knowledge/tools/adb_ble_bridge.py  bridge host CLI
```

One `CompanionSession` owns the links and publishes an immutable `CompanionSnapshot`. Each feature owner registers with the session, receives decoded packets for its role, and publishes its own state inside that snapshot. Screens read the snapshot through presenters and call only owner actions.

Rules every transport must keep:

- Serialize GATT writes per connection. If a write times out (800 ms), close the connection. A late write callback must never complete the next write.
- Tie every wait to the link generation that started it, so a reply from an old connection cannot complete a request on the new one.
- Only the G2 right lens answers commands. The left lens is silent on `5402` and sends microphone packets on `6402`.

## 3. BLE connection and sessions

### 3.1 Scan and classification

- G2 name patterns: `Even G2_…_L_…` / `…_R_…` (also `G2_…_L_`/`_R_`), R1: `EVEN R1_…`, `B210…`, `DfuTarg`.
- `DeviceClassifier`: determines G2 left/right/Side, identifies R1, classifies G1/others as UNKNOWN. The pair key is used to group L/R/advertisements of the same device.
- Both G2 R and L use `5401` (write)/`5402` (notify) of the same `5450` service, and L additionally enables `6402` raw notify on `6450` to receive the microphone LC3 stream.
- R1 uses service `BAE80001-4F05-4503-8E65-3AF1F7329D1F`, write `BAE80012-…`, notify `BAE80013-…`; on connection it requests SMP bonding.

### 3.2 G2 session establishment

1. After GATT connection, CCCD, and MTU 247 (falls back to 23 on failure), send `DevCfg AUTHENTICATION` (commandId 4, field 3: `{1 secAuth=true, 2 phoneType=4(PHONE_ANDROID)}`). Up to 3 attempts, 1.8 s response wait.
2. Receive the glasses response `authMgr` (field3, `{secAuth=true, result=0}`) → `PIPE_ROLE_CHANGE` (commandId 5, field 4: `{1 asCmdRole=1(RIGHT)}`) → `TIME_SYNC` (commandId 128, field 128: `{1 epochSec, 2 timezone offset/15 min}`) → `G2Setting` cmd 2 (field4 `{1 settingInfoType}`) → ready.
3. After ready:
   - 15 s DevCfg heartbeat (`syncBoth=false`), 5 s EvenHub heartbeat (while a page is open), automatic L lens connection, EvenAI CONFIG (wake word), official notification settings/whitelist upload after 260 ms, SyncInfo request/menu info/dashboard weather and schedule/health snapshot transmission after 420 ms.
   - The example app sends only the EvenAI CONFIG by itself. Its notification settings go out when a setting changes, and SyncInfo, menu, dashboard and health pushes are buttons in the Dashboard section. It connects the left lens from the Devices screen and sends the DevCfg heartbeat from the console.
4. Failure/timeout: up to 3 AUTH attempts (1.8 s response wait); on failure log the status error; the user can retry.

### 3.3 R1 initialization

1. GATT ready → request Android SMP bonding (`ensureBond`, up to 25 s, accept the OS dialog) → pairAuth (v2 system cmd 0, subWire 8, payload `01` = PHONE) → 120 ms.
2. healthSettingsStatus (system subWire 14, formerly config1Get) → 90 ms → systemSettingsStatus (subWire 15, formerly config2Get) → 90 ms → timeSync (v2 system subWire 5, SET: 12B = tz hours i16LE + unix u32LE + 6B zero) → 90 ms → hrvInit (health cmd 4, subWire 4) → 150 ms. The settings status response is 12B (`settings_time u32LE@0, health_enable@4`; system is `sw_type@4, sw_status@5, sw_reserved@6..11`), and the app `toBytes` sends it in a 24B buffer.
3. If G2 is ready, send `RING_INFO` (address/name, reversed MAC) + `linkToGlasses` (v2 system cmd 0, subWire 10, payload G2 R MAC reversed 6B + G2 L MAC reversed 6B = 12B) ×2 to G2. If G2 becomes ready later, send them automatically when G2 becomes ready.
4. Update `ready=true` and `linkedToGlasses`, call `getAlgoKeyStatus` (v2 system subWire 11) → if status==1, automatically send `setAlgoKey` (subWire 12, `[String.length]+UTF-8`, SET 0x02) with the local built-in 64-character pkey. Keep the old legacy 15B captures (`08 0d 3f0101`, `0e/0f 0c`, `05 12`, `04 18`) only for decoder compatibility.
5. The example app marks R1 ready after pairAuth and timeSync, then reads both settings statuses and the key status. It sends hrvInit from the console, and `linkToGlasses` during offline pairing or from the bind buttons. A failed settings read is reported and does not drop the link.

### 3.4 Fully offline pairing (no Even app/internet required)

- The **Start G2+R1 offline pairing** button in the UI [Device] tab or [Tools] tab starts offline pairing. If BLE scan results contain a G2 right (R) candidate and an R1 (excluding `DfuTarg`), it stops scanning and starts connecting to both G2 and R1. If one is missing, it resumes scanning, and after a 45 s limit marks only the found devices as partially complete.
- G2 connection: BLE connection → DevCfg AUTH (local) → PIPE_ROLE_CHANGE(RIGHT) → TIME_SYNC → CFG → ready. A complete companion also connects the L auxiliary GATT (6450/6402) when the L lens is in the scan list; the example app does this by itself only on the emulator. There is no Even account/server/internet call.
- R1 connection: requests SMP bonding, waits up to 25 s for the OS to finish pairing (the user accepts the Android pairing dialog), then binds via pairAuth (v2 system subWire 8, payload `01`) → health/system settings status → timeSync → hrvInit → G2 `RING_INFO`/`ring linkToGlasses` ×2.
- Unpairing: `g2UnpairGlasses()` does DevCfg UNPAIR(GLASSES) + OS bonding removal + local storage deletion, and `ringUnpair()` removes the stored address/name and the OS bond + G2 UNPAIR(RING, reversed MAC). `g2RestoreFactory()` does DevCfg restore. All offline.
- The GoMore algokey is a health algorithm license, not authentication, so it is not required for connection/pairing. A local 64-character pkey is generated without a server, and after R1 connects, `setAlgoKey` is sent automatically when `getAlgoKeyStatus` (status==1) reports it (shown active only on ack success; local data/RAW remain usable on failure). ESDK is enterprise-only and is not used.

### 3.5 Simultaneous use and termination

- G2 R/L and R1 keep separate GATT connections at the same time. G2 connection/disconnection does not drop the R1 connection.
- G2 disconnect: cancel G2-related work, disconnect L, R1 `linkedToGlasses=false` (R1 connection stays). G2 unpair/reset/restart is handled by DevCfg commands.
- R1 disconnect: cancel R1-related work and keep the stored ring address/name. Only an R1 unpair deletes them and sends `UNPAIR(dev=RING)` to G2.
- The Android notification listener is a separate service and operates independently of the G2 session. iOS has no API to read other apps' notifications.

## 4. G2 common framing

### 4.1 AA frame (`frame.ts`)

```
[0] 0xAA
[1] (dst<<4)|src   (phone→glasses 0x21, glasses→phone 0x12)
[2] syncId (u8)
[3] payloadLen (payload bytes of this packet)
[4] totalPackets
[5] packetSerial (1-based)
[6] sid (service)
[7] flags (bit0 notify, bits1-4 result, bit5 syncBoth, bits6-7 version)
[8..] payload piece
```

- Split the whole payload at the **230B fragmentation threshold** for MTU 247 (up to 232B). Attach CRC-16/CCITT-FALSE once after the whole payload as 2B little-endian, placing it at the end of the last fragment or treating it as body CRC (see `G2FrameCodec` and the test vector `08 0c 10 4f 72 00` → `0xCC79` → wire `79 cc`).
- Reassembly is keyed by `(syncId, sid, src/dst)`, and duplicates/out-of-order/CRC mismatches are logged. BLE writes are serialized per connection.
- Service package common: `field 1 = commandId`, `field 2 = magicRandom` (int, 1B random, request/response matching and replay prevention), followed by service-specific payload fields. Fields that need an explicit 0 in protobuf2 are encoded with `ProtoWriter.*Always`.

### 4.2 Service catalog

| SID | Service | Package | Implementation |
|---|---|---|---|
| 0x01 | Dashboard | DashboardDataPackage | dashboard data push/state parsing, news/weather/schedule builders |
| 0x03 | Menu | meun_main_msg_ctx | menu info send/response parsing |
| 0x04 | Notification | NotificationDataPackage | control/whitelistCtrl/whitelistChk/commResp |
| 0x05 | Translate | TranslateDataPackage | CTRL/RESULT/NOTIFY/MODE/LANG/HEARTBEAT |
| 0x06 | Teleprompt | TelepromptDataPackage | CTRL/FILE_LIST/PAGE/AI_SYNC/STATUS/REQ/SCROLL/COMM/HB/LOAD_DONE/MODE/END/GLOBAL |
| 0x07 | Even AI | EvenAIDataPackage | full flow mock + home/agent |
| 0x08 | Navigation | navigation_main_msg_ctx | start/favorites/guidance/map/arrival/recalculation/heartbeat |
| 0x09 | G2Setting | G2SettingPackage | full settings |
| 0x0A | Transcribe | TranscribeDataPackage | CTRL/RESULT/NOTIFY/RESP/HB |
| 0x0B | Conversate | ConversateDataPackage | CTRL/NOTE_LIST/NOTE_SELECT/TAG/TRANSCRIBE/STATUS/COMM/HB/IFACE/LANG/END |
| 0x0C | Quicklist | QuicklistDataPackage | ITEM/MULT_ITEMS/EVENT/commResp |
| 0x0D | SyncInfo | sync_info_main_msg_ctx | request/notification (bg/fg app id) |
| 0x0E | Health | HealthDataPackage | SINGLE/MULT/HIGHLIGHT/SLEEP |
| 0x0F | Logger | logger_main_msg_ctx | heartbeat/log packet parsing |
| 0x10 | Onboarding | OnboardingDataPackage | config/event parsing |
| 0x11 | Tracepoint | tracepoint_main_msg_ctx | heartbeat/file request parsing |
| 0x12 | Note | NoteDataPackage | list/detail/page/control/draft/request/response |
| 0x13 | AudioReport | AudioReportDataPackage | CONTROL/STATUS_NOTIFY/COMM |
| 0x1F | DashboardExt | DashboardExtPackage | PB info/upgrade/widget upgrade |
| 0x20 | ModuleConfig | module_configure_main_msg_ctx | language/dashboard auto-close |
| 0x30 | Terminal | TerminalDataPackage | OPEN/CLOSE/ASR/STATE/CONTENT/QUERY/... |
| 0x80 | DevCfg | DevCfgDataPackage | auth/role/time/heartbeat/ring/reset |
| 0x81 | GlassesCase | GlassesCaseDataPackage | state parser |
| 0x91 | RingRelay | ring relay | EVENT/RAW_DATA parser |
| 0xC0/0xC1 | G2 OTA | OTA envelope | BEGIN/FILE_CHECK/BLOCK/END |
| 0xC4/0xC5/0xC6 | File service | efs_transmit raw | START/DATA/EXPORT |
| 0xE0 | EvenHub | evenhub_main_msg_ctx | Cmd 0..23 + image/IMU/menu |

### 4.3 Service details

#### DevCfg (0x80) in `g2-proto.ts`

- commandId (confirmed, full objs.txt): 0 NONE, 1 CONNECT_PRO, 2 SERVICE_PRO, 3 COMMAND_PRO, 4 AUTHENTICATION, 5 PIPE_ROLE_CHANGE, 6 RING_CONNECT_INFO, 7 BLE_CONNECT_PARAM, 8 DISCONNECT_INFO, 9 UNPAIR_INFO, 10 COMMAND_EXCEPTION, 11 SET_DEVICE_INFO, 12 GET_DEVICE_INFO, 13 RESTORE_TO_FACTORY_SETTINGS, 14 BASE_CONNECT_HEART_BEAT, 15 QUICK_RESTART, 128 TIME_SYNC, 129 AUD_CONTROL, 130 HEARTBEAT_CFG_SET, 131 HEARTBEAT_CFG_GET, 132 HEARTBEAT_REPORT, 255 COMMAND_ERROR.
- payload fields (confirmed): 3 authMgr, 4 roleChange, 5 ringInfo, 6 connParam, 7 disconnectInfo, 8 unpairInfo, 9 commandException, 10 setDeviceInfo, 11 getDeviceInfo, 12 restoreFactory, 13 baseHeartBeat, 14 quickRestart, 128 timeSync, 129 audControl, 130 heartbeatCfg, 132 heartbeatReport. `commandId` is field 1, `magicRandom` is field 2.
- `AuthMgr{1 secAuth, 2 phoneType, 3 result}`, `PipeRoleChange{1 asCmdRole, 2 result}`, `RingInfo{1 connectRing, 2 ringMac, 3 ringName, 4 connRet, 5 result}`, `UnpairInfo{1 dev, 2 ringMac, 3 result}` (`dev=RING(0)` is also encoded as explicit 0), `TimeSync{1 timestamp, 2 timezone, 3 result}`, `HeartbeatReport{1 utc, 2 rightSoc, 3 leftSoc}`.
- App methods: G2Setting has `g2SetAutoBrightness`/`g2SetBrightness`, etc., and DevCfg has `g2RetryAuth`, `g2QuickRestart`, `g2RestoreFactory`, `g2UnpairGlasses`, `g2UnpairRing`, etc. For detailed flows see [communication.md](../protocols/communication.md) 3.3.

#### G2Setting (0x09) in `g2-proto.ts`

- `G2SettingPackage{1 commandId, 2 magicRandom, 3 DeviceReceiveInfoFromAPP, 4 DeviceReceiveRequestFromAPP, 5 DeviceSendInfoToApp, 6 DeviceRespondToAPP, 7 AppRespondToDevice}`; commandId 0 NONE, 1 DEVICE_RECEIVE_INFO, 2 DEVICE_RECEIVE_REQUEST, 4 DEVICE_RESPOND_TO_APP.
- `DeviceReceiveInfoFromAPP` subfields 1..13: brightness{autoAdjust,brightnessLevel,leftCalibration,rightCalibration}, yCoordinate, xCoordinate, headUp{switch,angle,calibrationSwitch,calibration}, wearDetection, silentMode, appPage, advanced{killAllFeature}, universe{unitFormat,distanceUnit,timeFormat,dateFormat,temperatureUnit}, gestureControlList[{screenOn,operationType,appType}], dominantHand{hand, ringMac bytes(reversed 6B)}, controlDevice{turnOnDevice}, shortcut{glasses{target,application,widgetId,evenhubName}, ring{application,displayOffEnable,widgetId,evenhubName}}.
- `DeviceReceiveRequestFromAPP` fields 1..19: settingInfoType(0 brightness/1 default), autoBrightnessLevel, y/xCoordinateLevelRestored, left/rightSoftwareVersion, headUpSwitchRestored, headUpAngleRestored, headUpAngleCalibrationRestored, wearDetectionSwitchRestored, deviceRunningStatus, battery, chargingStatus, silentModeSwitchRestored, left/rightCalibrationRestored, headUpRecalibrationSuccess, autoBrightnessSwitchRestored, unreadMessageCount.
- The app tracks responses with `g2PendingSettingTags[magic] = tag` and, when `receiveFlag != 0`, logs a rejection and requests default settings again. Fields equal to 0/false are also explicitly encoded (`ProtoWriter.*Always`).

#### EvenHub (0xE0) in `even-hub-proto.ts`, `even-hub-image.ts`

- Uses the official 27-field `evenhub_main_msg_ctx` (1-based field number):
  `1 Cmd, 2 MagicRandom, 3 CreateMessage, 4 StartupResCmd, 5 ImgRawMsg, 6 ImgResCmd, 7 RebuildContainer, 8 RebuildResCmd, 9 TextUpgrade, 10 TextResCmd, 11 ShutDownCmd, 12 ShutDownResCmd, 13 DevEvent, 14 HeartPacketCmd, 15 DevResHeartPacket, 16 CommonDevicePrivateEvent, 17 DevSysEvent, 18 AudioCtrCommand, 19 AudioResCommand, 20 MenuStartEv, 21 MenuRes, 22 ImuCtrl, 23 IMURes, 24 MenuItemClick, 25 MenuSubItemSwitchRequest, 26 MenuSubItemSwitchResponse`.
  App `EvenHubCmd` constants: 0 CREATE_PAGE, 1 CREATE_RESP, 2 EVENT_NOTIFY, 3 IMAGE_RAW_DATA, 4 IMAGE_RESP, 5 TEXT_UPGRADE, 6 TEXT_RESP, 7 REBUILD, 8 REBUILD_RESP, 9 SHUTDOWN, 10 SHUTDOWN_RESP, 11 PRIVATE_EVENT, 12 HEARTBEAT, 13 HEARTBEAT_RESP, 14 SYS_EVENT, 15 AUDIO_CTR, 16 AUDIO_RESP, 17 MENU_START, 18 MENU_STARTUP_RESPONSE, 19 OPEN_IMU, 20 IMU_ACK, 21 MENU_ITEM_CLICK, 22 MENU_SUBITEM_SWITCH_REQUEST, 23 MENU_SUBITEM_SWITCH_RESPONSE.
- **CreateStartUpPageContainer** (field 3): `{1 ContainerTotalNum, 2 ListObject[], 3 TextObject[], 4 ImageObject[], 5 widgetId, 6 MenuObject, 7 sessionId}`. `widgetId` defaults to 10000 (`appToken`), and a non-zero sessionId is used to prevent duplicate creation.
- `TextContainerProperty` fields 1..14: `1 XPosition,2 YPosition,3 Width,4 Height,5 BorderWidth,6 BorderColor,7 BorderRadius,8 PaddingLength,9 ContainerID,10 ContainerName,11 IsEventCapture,12 Content,13 zOrderIndex,14 TextColor`.
- `ImageContainerProperty` fields 1..7: `1 XPosition,2 YPosition,3 Width,4 Height,5 ContainerID,6 ContainerName,7 zOrderIndex`. Within the 576x288 lens, image containers have W/H 20..288 x 20..144, max 4, and total containers 1..12 (text+image+event capture constraints). A page must have at least one text area and exactly one `IsEventCapture=1` (the firmware rejects >4 event capture containers). ContainerName ≤16 bytes (public observation: practical container name limit 14 characters).
- `ListContainerProperty`: `1 XPosition,2 YPosition,3 Width,4 Height,5 BorderWidth,6 BorderColor,7 BorderRadius,8 PaddingLength,9 ContainerID,10 ContainerName,11 ItemContainer(List_ItemContainerProperty),12 IsEventCapture,13 zOrderIndex`; `List_ItemContainerProperty`: `1 ItemCount,2 ItemWidth,3 IsItemSelectBorderEn,4 repeated ItemName(string)`.
- `RebuildPageContainer`: `{1 ContainerTotalNum, 2 ListObject[], 3 TextObject[], 4 ImageObject[], 5 MenuObject}`. Unlike create, it has no widgetId/sessionId fields (official schema). The success code for `RebuildResCmd` is 6.
- **Image streaming**:
  - Images must be **4bpp BMP**. `EvenHubImage.buildBmp(w,h)` creates a 118B header (bfOffBits=118: 14B file header + 40B DIB + 16-color palette 64B; bfType="BM", bottom-up not top-down, stride 4-aligned, i*17 16-step gray palette).
  - The page layout splits top nav text (0,0,576,32 or 44) + 576x256 body into 2x2 tiles (288x128) (tile container ids 10..13, names `img0`..`img3`, coordinates (0,32),(288,32),(0,160),(288,160)). The full 576x288 sample uses four 288x144 tiles.
  - Split each tile BMP (288x128 → 118+128*144=18,550B) into **4096B fragments** (5 fragments), and per fragment send `Cmd=3` field 5 `ImageRawDataUpdate{1 ContainerID, 2 ContainerName, 3 MapSessionID, 4 MapTotalSize, 5 CompressMode, 6 FragmentIndex, 7 FragmentPacketSize, 8 FragmentRawData}`. The app omits field5 for uncompressed `CompressMode=0`. Each fragment ACK (`Cmd=4`/field 6) must have `ResponseImageRawDataCmd.ErrorCode(field 8)` = **4(SUCCESS)**. In order from fragment 0, session ID and index match, a new MapSessionID per tile, 160 ms delay between fragments.
  - After reconstruction with `Cmd=7` `RebuildPageContainer{1 ContainerTotalNum, 2 ListObject, 3 TextObject, 4 ImageObject, 5 MenuObject}`, **resend all tiles from the beginning** with new sessions. Success code 6.
  - `Cmd=5` `TextUpgrade{1 ContainerID, 2 ContainerName, 3 ContentOffset, 4 ContentLength, 5 Content, 6 TextColor}`; success 8. `Cmd=9` Shutdown{1 exitMode(0 immediate/1 confirm)}; success 10. `Cmd=12` Heartbeat{1 Cnt}; success 12. If the 5-second heartbeat is not maintained, the firmware may clean up the plugin task.
- **Other private events**: field16 `CommonDevicePrivateEvent{1 ContainerID, 2 ContainerName, 3 eventId, 4 eventData}` and field17 `CommonDevicePrivateSystemEvent{1 EventCmd(SystmEventCommandList), 2 EventValue}`.
- **Audio/microphone**: `Cmd=15` field18 `AudioCtrCmd{1 AudoFuncEn=1}` → `Cmd=16` field19 `AudioResCmd{1 AudioStat=1}`. Raw 205B notifications (= 2B header `[0xCC|0xCD][seq]` + LC3) flow from L lens 6450/6402, and the app decodes 200B of 5×40B LC3 frames (10ms/16kHz/mono) to S16LE PCM via liblc3 JNI (256KB ring buffer).
- **Input events**: `Cmd=2` field13 `SendDeviceEvent{1 ListEvent, 2 TextEvent, 3 SysEvent}`. `Text_ItemEvent{1 ContainerID, 2 ContainerName, 3 EventType}`; `List_ItemEvent{1 ContainerID, 2 ContainerName, 3 CurrentSelectItemName, 4 CurrentSelectItemIndex, 5 EventType}`; `Sys_ItemEvent{1 EventType, 2 EventSource, 3 IMUData{1 x,2 y,3 z double}, 4 systemExitReasonCode, 5 widgetId, 6 sessionId}`. OsEventType 0 CLICK,1 SCROLL_TOP,2 SCROLL_BOTTOM,3 DOUBLE_CLICK,4 FOREGROUND_ENTER,5 FOREGROUND_EXIT,6 ABNORMAL_EXIT,7 SYSTEM_EXIT,8 IMU_DATA_REPORT. EventSourceType 1 glasses touch, 2 ring touch, 3 button.
- **IMU**: `Cmd=19` field22 `ImuCtrl{1 IMUReportEn(bool), 2 reportFrq(ms, 100..1000)}` → `Cmd=20` field23 `IMURes{1 IMUReportEnStatus}` (success criterion `status != -1`; reflects 0/1 state). IMU_DATA_REPORT is at least 13 bytes and arrives as SysEvent IMUData(double x/y/z).
- **Menu**: Menu pages are created with `MenuObject(MenuContainerProperty{1 repeated MenuItems})` in `CreateStartUpPageContainer` field6 or `RebuildPageContainer` field5. `MenuItemProperty` is `{1 ItemName, 2 ItemID, 3 Position, 4 repeated SubItems, 5 CheckedIndex}`; `MenuSubItemProperty{1 ItemName,2 ItemID}`. `Cmd=17` field20 `MenuStartUpEvent{1 widgetId}` is the glasses menu start event (not a static app→glasses menu list). On the glasses, the app responds with `Cmd=18` (field21) `MenuStartUpResPonse{1 errorCode, 2 errorString}` when it receives the menu start event, `Cmd=21` (field24) `MenuItemClickEvent{1 ItemID}`, and `Cmd=22` (field25) `MenuSubItemSwitchRequest{1 ParentItemID,2 SubItemID,3 SubItemIndex}`, responding with `Cmd=23` (field26) `MenuSubItemSwitchResponse{1 ParentItemID,2 SubItemID,3 Status}`. `errorCode` 0 is success. The app controller automatically sends the success response/state update on receiving the event.
- For the success code table see [communication.md](../protocols/communication.md) 3.5: field4=0, field6=4, field8=6, field10=8, field12=10, field15=12, field19=1, field21=0, field23 != -1, field26=0.

#### Even AI (0x07) in `even-ai-proto.ts`

- cmd 1..17 in the [communication.md](../protocols/communication.md) 3.6 table. Package field14 `sessionId`.
- App flow: CONFIG on G2 ready (voiceSwitch=0 for wake on, 1 for wake off; firmware 2.5.0.14 refuses a codec wake while voice_switch=1, so on means 0; streamSpeed=1, streamEnable=1, duplexMode=0, autoExitTimeoutS=30). Glasses `CTRL WAKE_UP` or UI "Hey Even" → increment sessionId, create EvenHub if no page, AudioCtrCmd(1), 5 s heartbeat. VAD END/UI question → ASK_INFO → 350 ms → ANALYSE_INFO → REPLY_INFO stream (512B UTF-8 boundary splitting, fTextEnd). EXIT/STANDBY → cancel work, AudioCtrCmd(0).
- `Hey Even` local invocation is handled by the GX8002 codec firmware LVP/BunKws `hey_even`/`hi_even` models. Main firmware `codec.host` control/gate and post-invocation app ASR trimming (default 200 ms); for accuracy improvement research see [hey-even-wake-word.md](../analysis/hey-even-wake-word.md).
- 2.5.0.14 agents: receive glasses `AGENT_MENU_REQUEST(14, field18)` → app sends `AGENT_SYNC(13, field17) AgentMenu{1 revision, 2 currentAgentId, 3 items{1 agentId,2 name}}`. `AGENT_SWITCH_REQUEST(15, field19){1 requestId,2 revision,3 agentId}` → `AGENT_SWITCH_RESPONSE(16, field20){1 requestId,2 result,3 revision,4 currentAgentId}` → `AGENT_SWITCH_INFO(17, field21){1 id,2 primaryText,3 secondaryText,4 anchorId}`. On dashboard HOME_REQUEST event, send `HOME(11, field15){1 greeting,2 suggestions{1 id,2 text}}`. The app sends 5 demo agents (Even AI, Muse, Grok Bot, Hark Pro, Custom) to the menu. Since agent names are not built into the firmware, the app sends the names.
- HISTORY(12, field16) consists of page request(1)/item(2)/end(3)/topic(5)/delete history(6)/error(7)/delete topic(8). The app replies to PAGE_REQUEST with local mock history as PAGE_ITEM/PAGE_END, and provides LATEST/OLDER/NEWER requests and the AI screen history list. SKILL(6, field8) implements SkillInfo{streamEnable,skillId(eEvenAISkill),skillParam,text,errorCode,fTextEnd,skillInstanceId,actionUi,itemListUi,valueUi,featureUi,turnId,id} and EVENT 6..9 (confirm/timeout/cancel/suggestion).
- EvenAI enum dump: `eEvenAISkill` 0 NONE,1 BRIGHTNESS,2 TRANSLATE_CTRL,3 NOTIFICATION,4 TELEPROMPT,5 NAVIGATE,6 CONVERSATE,7 QUICKLIST,8 AUTO_BRIGHTNESS,9 NOTE,10 CALENDAR,11 EVENHUB,12 TERMINAL,13 EVEN_AI; `eEvenAIHistoryPacketType` 0 UNKNOWN,1 PAGE_REQUEST,2 PAGE_ITEM,3 PAGE_END; `eEvenAIHistoryDirection` 0 UNKNOWN,1 LATEST,2 OLDER,3 NEWER; `eEvenAIHistoryStatus` 0 OK,1 ERROR; `eEvenAIAgentSwitchResult` 0 SUCCESS,2 STALE,3 UNAVAILABLE; `eEvenAIStatus` 0 UNKNOWN,1 WAKE_UP,3 EXIT,4 STANDBY; `eEvenAITriggerSource` 0 UNKNOWN,1 VOICE,2 LONG_PRESS,3 MENU; `eEvenAIDisplayLayer` 0 UNKNOWN,1 FOREGROUND,2 BACKGROUND; `eEvenAIEvent` 0 NONE,1 SCROLL,2 STREAM_COMPLETE,4 DOUBLE_CLICK,5 LONG_PRESS,6/7/8 SKILL_ACTION_CONFIRM/TIMEOUT/CANCEL,9 SUGGESTION_CONFIRM,10 HOME_REQUEST; `eEvenAIPrompt` 0 NONE,1 NETWORK_ERR,4 TROUBLE_UNDERSTAND,7 ASR_SERVER_ERR,8 AI_SERVER_ERR,10 AGENT_DISCONNECTED. `EvenAIHomeInfo` field3 errorCode also exists.

#### Translate (0x05) in `even-protocols.ts`

- `TranslateDataPackage{1 commandId(eTranslateCommandId),2 magicRandom,3 ctrl,4 result,5 notify,6 modeSwitch,7 resp,8 heartbeat,9 langSwitchReq,10 langSwitchRsp}`.
- UI/Cmd: 1 CTRL(field3 `{1 cmd,2 languagePair(bytes),3 useAudio,4 errorCode,5 langList?,6 srcKey bytes,7 dstKey bytes}`), 2 RESULT(field4 `{1 srcText bytes,2 dstText bytes,3 errorCode,4 endFlag,5 speaker bytes}`), 161 NOTIFY(field5 `{1 cmd(TranslateCmd),2 errorCode}`), 163 MODE_SWITCH(field6 `{1 mode}`), 164 LANG_SWITCH_REQ(field9 `{1 langKey bytes}`), 165 LANG_SWITCH_RSP(field10 `{1 errorCode}`), 255 HEARTBEAT(field8 empty), 7 RESP(field7 `{1 errorCode}`).
- `TranslateCmd`: 0 NONE,1 OPEN,2 CLOSE,3 PAUSE,4 RESUME. `TranslateErrorCode`: 0 SUCCESS,1 FAIL,2 NETWORK,3 NOT_SUPPORT,4 FALLBACK_FAIL. `eTranslateCommandId` retains names up to 1/2/161/163/164/165/255 in the enum schema.
- When the glasses send a `cmd=161` package containing ctrl OPEN/errorCode=0, the app starts a session. The app UI provides OPEN/CLOSE/PAUSE/RESUME, language pair, mode switch, lang switch, and local translation result transmission. It streams mock sentences from `MockBackend.translate` as RESULT without an account/token.

#### Teleprompt (0x06) in `even-services-proto.ts`

- `TelepromptDataPackage{1 commandId(TelepromptCommandId), 2 magicRandom}` + fields: 3 Control{1 cmd(Start=1,Pause=2,Resume=3,Close=4),2 TelepromptSetting{1 mode,2 startPageId,3 startLineId,4 totalPages,5 totalLines,6 displayWidth,7 scrollIntervalMs,8 countdownSeconds,9 displayLines,10 scrollMode},3 errCode}; 4 FileList{1 repeated files{1 fileId bytes,2 filename bytes},2 menuConfig{1 mode}}; 5 PageData{1 pageId,2 pageLineCount,3 pageText bytes}; 6 AISync{1 pageId,2 lineId,3 charId}; 7 StatusNotify{1 cmd,2 errCode}; 8 FileListRequest; 9 FileSelect{1 fileId}; 10 PageDataRequest{1 pageId}; 11 ScrollSync{1 pageId,2 lineId}; 12 CommResp{1 errCode}; 13 HeartBeat{1 appPageId,2 appLineId,3 osPageId,4 osLineId}; 14 PageLoadDone{1 startPageId,2 endPageId}; 15 ModeSwitchRequest; 16 ModeSwitchResponse{1 errCode}; 17 EndSessionRequest; 18 GlobalModeUpdate{1 mode}. TelepromptOption mode 0 AI,1 MANUAL,2 AUTO.
- App flow: glasses `FileListRequest` → app FileList response → glasses `FileSelect(fileId)` → app START Control(settings) + PageData(0) + 2.5 s heartbeat → glasses `PageDataRequest(pageId)` → PageData; on `ScrollSync`, update page/line state and send the page if needed; `ModeSwitchRequest` → Response; `EndSession`/Close → stop heartbeat. The app UI registers a custom script from title/body input and runs FileList + selection start.
- The actual cmdId enum values retain only NONE in AOT, but the package builder provides a commandId parameter (default 0), and the receiving side uses a fallback that discriminates by payload oneof field (confirm with a physical-device capture if needed). Fields and submessages are confirmed by schema.

#### Navigation (0x08) in `even-services-proto.ts`

- `navigation_main_msg_ctx{1 cmd,2 magicRandom}` + flat fields 3 extMsg(extend_info_msg){1 errorCode,2 errorMessage,3 errorIndex}, 4 LocationList_msg{1 listNum,2 repeated locationName,3 repeated locationIconIndex,4 errorCode}, 5 basicInfo(basic_info_msg){1 directionSignIndex,2 distance(string),3 roadName,4 spendTime,5 remainDistance,6 etaTime,7 speed,8 navigateWorkMethod,9 errorCode,10 basicInfoIndex}, 6 miniMapData(mini_map_msg){1 mapSize,2 compressMode,3 mapRawData,4 errorCode,5 rotationAngle,6 miniMapBorderEn,7 mapSessionId,8 mapFragmentIndex,9 mapFragmentPacketSize}, 7 maxMap(max_map_msg){1 mapSessionId,2 mapTotalSize,3 compressMode,4 mapFragmentIndex,5 mapFragmentPacketSize,6 mapRawData,7 errorCode}, 8 osSelectLocation(os_select_location_msg){1 locationName,2 errorCode,3 locationIndex,4 navigateMethod}, 9 viewInfo{1 viewIndex}, 10 compassInfo{1 compassIndex}, 11 swtichTransportMethodMsg{1 navigateMethod}, 12 responseInfoMsg{1 status}. `miniMapData` field 6 also exists in the schema, but the example implements only the max map (maxMap).
- Confirmed app→glasses cmd: 0 heartbeat, 5 start, 6 startError(field3), 7 basicInfo(field5), 9 overview(field7), 10 recalc, 11 arrive, 12 stop, 19 switchTransportResp(field12). The command ids for FavoriteList/selectIndex/viewMsg/compassMsg/switchTransport are absent from AOT, so the builder uses the commandId default 0 fallback.
- App flow: UI does Start → FavoriteList/SelectIndex → BasicInfo + heartbeat + CompassMsg every 2 s, Arrive after 6 ticks. Provides arrival/reroute/transport switch/stop buttons. Uses a fixed route (mock) instead of real road data.

#### Transcribe (0x0A) in `even-services-proto.ts`

- `TranscribeDataPackage{1 commandId(eTranscribeCommandId),2 magicRandom,3 ctrl{1 cmd,2 noteIdx,3 errorCode},4 result{1 text bytes,2 errorCode,3 endFlag,4 speaker bytes},5 notify{1 cmd,2 errorCode},6 resp{1 errorCode},7 heartbeat{1 errorCode}}`.
- App UI: the start button sends CTRL START and streams demo sentences as RESULT(text,endFlag) every 350 ms plus heartbeat; supports stop/pause/resume. It reflects glasses notify/result in state. The `TranscribeCmd`/`eTranscribeCommandId` enum retains only NONE(0) in AOT, so ctrl values 1 START/2 PAUSE/3 RESUME/4 CLOSE/5 STOP are used provisionally (documented as unconfirmed). Firmware 2.5.0.14 has no Transcribe application and never answers SID `0x0A`. `TranscribeEventType`/`TranslationEventType` (0 recognizing..8 error) exist as separate enums.

#### Conversate (0x0B) in `even-services-proto.ts`

- `ConversateDataPackage{1 commandId(ConversateCommandId),2 magicRandom,3 control,4 prepNoteListRequest,5 prepNoteList,6 prepNoteSelect,7 tagData,8 transcribeData,9 statusNotify,10 commResp,11 heartBeat,12 tagTrackingData,13 prepNotePacket,14 interfaceSwitchReq,15 interfaceSwitchRsp,16 langSwitchReq,17 langSwitchRsp,18 endSessionReq}`.
- `ConversateControl{1 cmd,2 settings{1 aiCue,2 transcribe,3 autoPopEn,4 useAudio,5 cueDuration},3 noteInfo(ConversatePrepNote{1 title bytes,2 totalPackets}),4 errCode,5 langList{1 key bytes,2 text bytes},6 curLangKey bytes,7 proStatus(0 PRO_STATUS_NORMAL)}`.
- `ConversatePrepNoteList{1 list{1 id,2 title bytes},2 selectId,3 menuConfig{1 transcribe,2 aiCue,3 langList{1 key,2 text},4 curLangKey bytes}}`; `ConversatePrepNoteSelect{1 isSkip,2 selectId}`; `ConversatePrepNotePacket{1 packetIndex,2 text bytes}`.
- `ConversateTagData{1 tagType,2 tagText bytes,3 tagTextExtend bytes,4 tagId}`; `ConversateTagTrackingData{1 tagId,2 openType,3 closeType,4 durationTimeMs}`; `ConversateTranscribeData{1 transcribeText bytes,2 transcribeEndFlag}`; `ConversateStatusNotify{1 cmd,2 errCode}`; `ConversateCommResp{1 errCode}`; `ConversateInterfaceSwitchRequest/Response{transcribe,aiCue}`; `ConversateLangSwitchRequest{1 langKey bytes}`, `Response{1 errCode}`.
- `ConversateCtrlCmd`: 0 CMD_NONE,1 START,2 CLOSE,3 PAUSE,4 RESUME,5 CONFIG. `ConversateErrorCode`: 0 CONVERSATE_SUCCESS,1 CONVERSATE_ERR_FAIL,2 CONVERSATE_ERR_NETWORK,3 CONVERSATE_ERR_FALLBACK_FAIL. **`ConversateTagType` has the full 0..14 set in the schema**: 0 TAG_TYPE_GENERAL,1 TAG_TYPE_KNOWLEDGE,2 TAG_TYPE_COMPREHENSION,3 TAG_TYPE_EXPRESSION,4 TAG_TYPE_EXECUTION,5 TAG_TYPE_VERIFICATION,6 TAG_TYPE_COMPUTATION,7 TAG_TYPE_MEMORY_CALENDAR,8 TAG_TYPE_MEMORY_CONVERSATE,9 TAG_TYPE_MEMORY_KNOWLEDGE_BASE,10 TAG_TYPE_MEMORY_EVEN_AI,11 TAG_TYPE_PROFILE,12 TAG_TYPE_FREE_KNOWLEDGE,13 TAG_TYPE_QUESTION,14 TAG_TYPE_IDEA.
- App UI: START(CONFIG settings) + demo transcript TranscribeData + TagData every 600 ms + 3 s heartbeat; pause/resume/config/close; after close show a mock summary (`MockBackend.conversateSummary`). Glasses `prepNoteListReq` → PrepNoteList, `prepNoteSelect` → PrepNotePacket (note body in 120-character chunks), `interfaceSwitchReq` → Response, `langSwitchReq` → Response, `statusNotify` START → start session.

#### Quicklist (0x0C) in `even-protocols.ts`

- `QuicklistDataPackage{1 commandId(eQuicklistCommandId:0 NONE_COMMAND,1 ITEM,2 MULT_ITEMS,3 EVENT,4 FOREGROUND_CONTROL,5 FOREGROUND_ASR_RESULT,6 FOREGROUND_RESULT,161 COMM_RSP),2 magicRandom,3 item,4 multItems,5 event,6 foregroundControl,7 foregroundAsrResult,8 foregroundResult,9 commResp}`.
- Cmd 1 `ITEM` (field3): `QuicklistItem{1 uid,2 index,3 isCompleted,4 timestamp int64,5 title bytes,6 errorCode,7 tsType}`.
- Cmd 2 `MULT_ITEMS` (field4): `QuicklistMultItems{1 dataType(eQuicklistDataType:0 UNKNOWN_TYPE,1 FULL_UPDATE,2 ADD,3 MODIFY,4 DELETE),2 totalCount,3 repeated items,4 errorCode}`.
- Cmd 3 `EVENT` (field5): `QuicklistEvent{1 event(eQuicklistEvent:0 NONE_EVENT,1 UPDATE_DATA_UP,2 UPDATE_DATA_DOWN),2 uid,3 errorCode}`. `commResp` is field9 `QuicklistCommResp{1 ackedCommand,2 errorCode}`.
- `TsType(eQuicklistTsType)`: 0 DATETIME,1 DATE,2 TIME (DATETIME is the default so it can be omitted).
- `foregroundControl` field6 `{1 action(eQuicklistForegroundControlAction:0 FOREGROUND_CONTROL_NONE,1 FOREGROUND_CONTROL_START,2 FOREGROUND_CONTROL_STOP_MANUAL,3 FOREGROUND_CONTROL_STOP_TIMEOUT,4 FOREGROUND_CONTROL_CANCEL)}`; `foregroundAsrResult` field7 `{1 replaceFrom,2 text bytes,3 isFinal bool,4 errorCode}`; `foregroundResult` field8 `{1 createdCount,2 outcome(eQuicklistForegroundOutcome:0 QUICKLIST_OUTCOME_UNKNOWN,1 QUICKLIST_OUTCOME_SUCCESS,2 QUICKLIST_OUTCOME_NETWORK_ERR,3 QUICKLIST_OUTCOME_TROUBLE_UNDERSTAND,4 QUICKLIST_OUTCOME_AUDIO_ERROR,5 QUICKLIST_OUTCOME_ASR_SERVER_ERR,6 QUICKLIST_OUTCOME_AI_SERVER_ERR),3 repeated previewItems{1 title bytes,2 dueTimeText bytes,3 completed bool},4 resultText bytes,5 errorCode}`. The foreground commandId (4/5/6) and action/outcome values are confirmed via objs.txt, but the example keeps only the parser.
- On glasses EVENT: for UPDATE_DATA_UP, toggle the completion state of that uid and reply with ITEM + commResp; for DOWN, send an update response. When fgAppID=0x0C in SyncInfo, push the full list (MULT_ITEMS FULL_UPDATE). App UI toggles/adds items and syncs all.

#### SyncInfo (0x0D) / ModuleConfig (0x20) / Health (0x0E) / GlassesCase (0x81)

- SyncInfo: `sync_info_main_msg_ctx{1 cmd(Sync_Info_Cmd_list:0 APP_REQUEST_SYNC_INFO,1 OS_NOTIFY_SYNC_INFO),2 magicRandom,3 data(sync_info_data_msg{1 backgroundAppID,2 foregroundAppID})}`. The app sends a request on ready and, based on the response fg/bg, triggers Quicklist full sync (0x0C), Menu resend (0x03), and Translate/Note/dashboard logs.
- ModuleConfig: `module_configure_main_msg_ctx{1 cmd(module_configure_Cmd_list:0 SYSTEM_GENERAL_SETTING_PACKET),2 magicRandom,3 SysGeneralSetting(send_system_general_setting{1 languageIndex}),4 DashboardGeneralSetting(dashboard_general_setting{1 autoCloseValue})}`. The app provides language/auto-close controls.
- Health: `HealthDataPackage{1 commandId(eHealthCommandId:0 NONE,1 SINGLE_DATA,2 MULT_DATA,5 SLEEP_DETAIL),2 magicRandom,3 singleData,4 multData,5 singleHighlight,6 multHighlight,7 sleepDetail}` (see implementation `EvenProtocols.HealthProto`).
  - `HealthSingleData{1 dataType(eHealthDataType:0 UNKNOWN,1 ALL,2 STEPS,3 CALORIES,4 SLEEP,5 HEART_RATE,6 BLOOD_OXYGEN,7 TEMPERATURE,8 HRV,9 PRODUCTIVITY),2 goal,3 value(double),4 avgValue(double),5 duration,6 errorCode,7 trend(eHealthDataTrend: only 0 UNKNOWN_TREND in 2.5.0),8 minValue(double),9 maxValue(double)}`.
  - `HealthMultData{1 dataType,2 repeated dataSet(HealthSingleData),3 errorCode,4 updatedAt,5 historyDataState(eHealthHistoryDataState:0 UNKNOWN,1 NONE,2 EXISTS)}`.
  - `HealthSingleHighlight{1 dataType,2 text bytes,3 errorCode}`; `HealthMultHighlight{1 repeated Highlight(HealthSingleHighlight),2 errorCode,3 status(eHealthHighlightStatus: only 0 HL_UNKNOWN in 2.5.0)}`.
  - `HealthSleepDetail{1 gradeText,2 startAt,3 endAt,4 repeated segments(HealthSleepSegment{1 state(eHealthSleepState:0 UNKNOWN,1 AWAKE,2 ASLEEP),2 durationSec}),5 errorCode}`. **The sleep state enum is confirmed as 0/1/2 in the schema**, and the official example also uses `AWAKE=1`/`ASLEEP=2` (finer REM/LIGHT/DEEP stages are best-effort/unconfirmed in the R1 health daily item).
  - The app pushes demo steps 4321/8000, calories 320/500, heart rate 68, sleep Good/awake(1) 900s/asleep(2) 27000s when G2 is ready, and displays the received state in the UI. The sleep score formula is not in the G2 proto, and the official app uses a main-sleep-based local/cloud score ([gomore.md](../protocols/gomore.md) 3.1).
- GlassesCase: receives and displays `GlassesCaseInfo{1 soc,2 chargeStatus,3 lidStatus,4 inCaseStatus,5 errorCode}`.

#### Note (0x12) in `EvenProtocols.NoteProto` (official direction)

- `NoteDataPackage{1 commandId(NoteCommandId),2 magicRandom,3 listItem,4 detailMeta,5 detailPage,6 ctrl,7 listReq,8 detailReq,9 pageReq,10 loadDone,11 statusNotify,12 commResp,13 draftAsrResult,14 draftControl,15 draftVoiceControl,16 networkStatus}`.
- App→glasses cmd: 1 LIST_ITEM(field3 `{1 sessionId,2 updateType(NoteUpdateType:0 UNKNOWN,1 FULL,2 MODIFY),3 dir(NoteBatchDir:0 INIT,1 UP,2 DOWN),4 batchStatus(NoteBatchStatus:0 OK,1 NO_MORE,2 FAILED),7 repeated NoteItem{1 noteId bytes,2 displayTime,3 isPinned,4 title bytes,5 summary bytes},8 errorCode,9 fromNoteId bytes,10 requestId}`), 2 DETAIL_META(field4 `{1 noteId,2 title bytes,3 displayTime string,4 isPinned,5 totalPages,6 totalLines,7 errorCode,8 requestId}`), 3 DETAIL_PAGE(field5 `{1 noteId,2 pageId,3 pageLineCount,4 pageText bytes,5 startLine,6 requestId,7 errorCode}`), 4 CONTROL(field6 `{1 cmd(NoteCtrlCmd:0 NONE,2 CLOSE,4 REFRESH,5 DETAIL_INVALID),2 entry(NoteEntry:0 NONE,1 SHORTCUT_FOREGROUND,2 BACKGROUND),3 errorCode,4 noteId}`), 5 DRAFT_ASR_RESULT(field13 `{1 replaceFrom,2 text bytes,3 lineCount,4 isFinal}`), 166 COMM_RESP(field12 `{1 ackedCommand,2 errorCode}`).
- Glasses→app cmd: 161 STATUS_NOTIFY(field11 `{1 cmd,2 entry(0 NONE,1 SHORTCUT_FOREGROUND,2 BACKGROUND),3 errorCode}`), 162 LIST_REQUEST(field7 `{1 dir,2 fromNoteId,3 requestId}`), 163 DETAIL_REQUEST(field8 `{1 noteId,2 requestId}`), 164 PAGE_REQUEST(field9 `{1 noteId,2 pageId,3 requestId}`), 165 PAGE_LOAD_DONE(field10 `{1 noteId,2 startPageId,3 endPageId}`), 166 COMM_RESP(field12), 167 DRAFT_CONTROL(field14 `{1 action(NoteDraftControlAction:0 NONE,1 CREATE,2 UNDO,3 SAVE,4 DISCARD),2 entry}`), 168 DRAFT_VOICE_CONTROL(field15 `{1 action(NoteDraftVoiceAction:0 NONE,1 START,2 STOP_MANUAL,3 STOP_TIMEOUT}`).
- `networkStatus` field16 `NoteNetworkStatus{1 disconnected bool}` is in the schema, but the example parser/UI does not use it yet.
- App server flow: 162 → send the list with batchStatus OK and NO_MORE after 40 ms; 163 → find the note and send META with page count (8 lines/page); 164 → page text/startLine; 167 CREATE→initialize draft, UNDO→remove last line, SAVE→add local note and send updated LIST(MODIFY) + commResp, DISCARD→delete; 168 START→stream mock ASR sentences in 12-character chunks as DRAFT_ASR_RESULT (replaceFrom accumulated text) + commResp; STATUS_NOTIFY REFRESH→commResp. The UI provides 162/163/164 simulation and draft save/close/refresh. Notes are supplied from local notes (`state.notes`) without an account/cloud.

#### AudioReport (0x13) in `even-protocols.ts`

- `AudioReportDataPackage{1 commandId(AudioReportCommandId:0 NONE,1 AUDIO_REPORT_CONTROL,161 AUDIO_REPORT_STATUS_NOTIFY),2 magicRandom,3 ctrl,4 statusNotify,5 commResp}`.
- `AudioReportControl{1 cmd(AudioReportCtrlCmd:0 NONE,1 START,2 STOP),2 promptText bytes}`; `AudioReportStatusNotify{1 result(AudioReportResult:0 NONE,1 COMPLETED,2 CANCELED)}`; `AudioReportCommResp{1 errCode(AudioReportErrorCode: only 0 SUCCESS exists in the 2.5.0 enum)}`. The status notification uses cmd 161 and **the result enum is 0 NONE,1 COMPLETED,2 CANCELED** (no FAILED code in the 2.5.0 schema; failures are handled via commResp errCode/state).
- Characteristics: **audio bytes do not travel over 0x13.** Recording is handled by the phone's local audio pipeline, and the glasses send only start/stop and the result verdict. The app waits for a response commResp/reject within 6 s after sending START, and displays termination/result on receiving STATUS_NOTIFY. The UI provides start/stop and completion/cancellation simulation.

#### Dashboard (0x01) in `EvenServicesProto.DashboardProto`

- `DashboardDataPackage{1 commandId(eDashboardCommandId:0 NONE,4 APP_RECEIVE,11 DEV_REQUEST_NEWS_UPGRADE,12 DEV_NOTIFY_NEWS_EVENT),2 magicRandom,3 dashboardRespond(DashboardRespondToApp{1 packageId,2 flag(DashboardReceiveFLAG:0 OK,2 NEWS_VERSION_ERROR)}),4 dashboardReceive(DashboardReceiveFromApp{1 packageId,2 bashboardDisplaySetting,3 bashboardConfig,4 appRequest(AppRequest{1 appRequestNewsInfo})}),5 appRespond(AppRespondToDashboard{1 packageId,2 flag(AppReceiveFLAG)}),6 appReceive(DashboardSendToApp{1 packageId,2 reset bool,3 statusComponents(sStatusComponent),4 widgetComponents(sWidgetComponent),5 pageStateSync}),7 ReqNewsCmd(RequestNewsFifoCountCmd{1 cmd}),8 ResNewsMsg(ResponseNewsFifoMsg{1 count}),9 ReqNewsInfo(AppRequestDeviceNewsInfo{1 cmd}),10 ResNewsInfo(DeviceResponseNewsInfo{1 totalNewsCount,2 repeated newsId}),11 SendNewsData(AppSendNewsData{1 sessionId,2 sessionStatus,3 sessionTotalCount,4 sessionNewsIndex,5 newsId,6 title,7 reportTime int64,8 source,9 content}),12 ResNewsData(DeviceResponseNewData{1 sessionId,2 sessionTotalCount,3 sessionNewsIndex,4 newsId,5 newsStatus}),13 ReqNewsUpgrade(DeviceRequestNewsUpgrade{1 cmd}),14 NotifyNewsEvent(DeviceNotifyNewsEvent{1 eventID(NewsNotifyEvent),2 value}),15 ResClearAllData(AppResetClearAllDataMsg{1 cmd}),16 RespClearAllData(DeviceResponseClearAllDataMsg{1 cmd})}`.
- `DashboardDisplaySetting{1 displayMode,2 statusDisplayCount,3 repeated statusDisplayOrder(StatusType:0 UNKNOWN,1 WEATHER,2 MESSAGE,3 Power),4 widgetDisplayCount,5 repeated widgetDisplayOrder(WidgetType:0 UNKNOWN,1 NEWS,2 STOCK,3 SCHEDULE),6 halfDayFormat,7 temperatureUnit}`.
- `sStatusComponent{1 notification(sNotificationStatus{1 unreadCount}),2 power(sPowerStatus{1 powerLeft double,2 powerRight double})}`; `rStatusComponent{1 weather(rWeatherStatus{1 temperature double,2 unit(TemperatureUnit),3 type(WeatherType),4 updateTime int64,5 weatherStatusString,6 rainfallProbabilityIcon,7 rainfallProbabilityHintString,8 sunsetSelect,9 sunsetStringHint})}`; `sWidgetComponent{1 news,2 stock,3 schedule}`, `rWidgetComponent{1 news,2 stock,3 schedule}`; `sPageStateSync{1 currentPageType(PageType),2 dashboardMain{1 activeTileIndex,2 activeWidgetType(PageWidgetType)},3 newsExpanded,4 stockExpanded,5 calendarExpanded,6 quicklistExpanded,7 healthExpanded,8 noteExpanded}`.
- The app builds weather (`DashboardProto.weather`), schedule (`schedules`), news (`newsWidget`), and news requests, and reflects unread/power/page state from received values.

#### Menu (0x03) in `EvenServicesProto.MenuProto`

- `meun_main_msg_ctx{1 cmd,2 magic,3 MenuInfo{1 count,2 repeated MenuItem{1 itemType,2 iconNum,3 itemName,4 itemAppId}},4 MenuRes{1 respValue}}`. The app sends the EvenAI/translation/teleprompt/conversation/quicklist/note/health/terminal/EvenHub menu on G2 ready / SyncInfo fg=0x03, and reflects the glasses response respValue in logs/state.

#### Terminal (0x30) in `EvenServicesProto.TerminalProto`

- Cmd: 1 OPEN(field3 `{1 agents{1 agentId,2 displayName bytes}, 2 sessionList{1 currentSessionId,2 sessions{1 sessionId,2 title,3 agentId,4 state}}}`), 2 CLOSE(field4 `{1 err}`), 3 ASR_RESULT(field5 `{1 text,2 sentenceFinal,3 allFinal}`), 4 SESSION_STATE_UPDATE(field6 `{1 sessionId,2 state}`), 5 CONTENT_UPSERT(field7 `{1 sessionId,2 contentId,3 kind,4 text}`), 6 QUERY(field8 `{1 queryId,2 question,3 options{1 id,2 text},4 sessionId}`), 7 ERROR_MSG(field15 `{1 errorCode}`), 8 SESSION_LIST_UPDATE(field10 SessionList), 9 SESSION_SWITCH_RESULT(field11 `{1 result}`), 10 SESSION_CHANGE(field12 `{1 sessionId}`), 11 NEW_SESSION_RESULT(field13 `{1 result}`), 12 CONTENT_SYNC(field14 `{1 sessionId,2 phase}`), 13 NEW_SESSION_START(field16 `{1 agentId}`). Glasses→app: 161 START_REQUEST(field20 empty), 162 VOICE_INPUT(field22 `{1 TerminalVoiceCmd 1 START,2 STOP_MANUAL,3 STOP_TIMEOUT,4 CONFIRM,5 CANCEL}`), 163 QUERY_REPLY(field23 `{1 queryId,2 optionId}`), 164 AGENT_INTERRUPT(field24 `{1 sessionId}`), 165 SESSION_SWITCH_REQUEST(field25 `{1 sessionId,2 ...}`), 166 NEW_SESSION_REQUEST(field26 `{1 agentId}`), 167 DISPLAY_STATE_NOTIFY(field28), 168 NEW_SESSION_CANCEL(field27), 169 LIST_FOCUS(field30), 170 OVERLAY_FOCUS, 171 EXIT_NOTIFY(field21), 172 AGENT_FILTER_SYNC(field29), 173 AWAIT_USER_DISMISS(field32), 174 THINKING_WORD_SYNC(field33); 240 COMM_RESP(field40), 255 HEART_BEAT(field41).
- App flow: START_REQUEST received → OPEN context (agent/session list). NEW_SESSION_REQUEST → commResp + NEW_SESSION_START + NEW_SESSION_RESULT(0) + SESSION_CHANGE + SESSION_LIST_UPDATE → stream demo response as THINKING_WORD/`SESSION_STATE_UPDATE(RUNNING)`/CONTENT_UPSERT/CONTENT_SYNC/SESSION_STATE(DONE)/SESSION_LIST. SESSION_SWITCH_REQUEST → SESSION_CHANGE + result; QUERY_REPLY → commResp; AGENT_INTERRUPT → state IDLE; VOICE_INPUT STOP_MANUAL → demo question stream; EXIT_NOTIFY → exit. UI provides OPEN/close/send question/log display.

#### Onboarding (0x10), Logger (0x0F), Tracepoint (0x11), DashboardExt (0x1F)

- Onboarding: `OnboardingDataPackage{1 commandId(eOnboardingCommandId, only 0 NONE in the 2.5.0 enum; the firmware handles config as 1),2 magicRandom,3 config,4 heartbeat(OnboardingHeartbeat{1 errorCode}),5 event(OnboardingEvent)}`; `OnboardingConfig{1 processId(eOnboardingProcessId:0 UNKNOWN,1 START_UP,2 TOUCH,3 HEAD_UP,4 FINISH),2 errorCode,3 touchProcess{1 subProcessId(eOnboardingTouchSubProcessId:0 UNKNOWN,5 TOUCH_ACCESS_MENU,9 TOUCH_FULL_TUTORIAL)}}`; `OnboardingEvent{1 event(eOnboardingEvent:0 UNKNOWN,1 GLS_WEAR_STATUS),2 eventParam,3 errorCode}`. The app sends process/sub via UI buttons and stores received events in state.
- Logger: `logger_main_msg_ctx{1 cmd(logger_Cmd_list),2 magicRandom,3 bleTransEn,4 levelMsg(ble_trans_level_msg{1 bleTransLevel}),5 logStr,6 requestMsg(request_filelist_msg{1 repeated fileName string}),7 delMsg(delete_file_msg{1 fileName string})}`; cmd 0 CONNECT_HEART_PACKET.
- Tracepoint: `tracepoint_main_msg_ctx{1 cmd(tracepoint_Cmd_list),2 magicRandom,3 requestMsg(tracepoint_filelist_msg{1 repeated fileName string}),4 delMsg(tracepoint_delete_file_msg{1 fileName string}),5 rspMsg(tracepoint_common_rsp_msg{1 result int})}`; cmd 0 TRACEPOINT_CONNECT_HEART_PACKET. The app only parses/logs (file extraction/deletion not implemented).
- DashboardExt: `DashboardExtPackage{1 cmdId(dashboard_ext_cmd_list),2 magicRandom,3 ReqPbInfoMsg(AppRequestPbFileInfo{1 cmd}),4 ResPbInfoMsg(OsResponsePbFileInfo{1 isPbFileExist,2 pbFileVersion string,3 pbFileHashCode string}),5 ReqPbUpgrade(AppRequestUpgradePbFile{1 cmd}),6 ResPbupgrade(OsResponseUpgradePbFile{1 status}),7 NotifyPbTransStart(OsNotifyPbFileTransmitStart{1 cmd}),8 SendPbFile(AppSendPbFileData{1 sessionId,2 totalSize,3 compressMode,4 fragmentIndex,5 fragmentPacketSize,6 rawData bytes}),9 ResPbFile(OsResponsePbFileData{1 sessionId,2 totalSize,3 compressMode,4 fragmentIndex,5 fragmentPacketSize,6 OsStatus}),10 NotifyPbUpdate(OsNotifyPbFileUpdate{1 cmd}),11 WidgetCtxUpdate(widgetUpgradeCtxSubCmd{1 TextUpgradeCmd(TextGroupUpgradeCmdList{1 repeated TextGroupUpgradeCmd}),2 ImgUpgradeCmd,3 SetupStatusUpgradeCmd}),12 ResWidgetCtx(OsResponseWidgetCtx{1 subCmd,2 status(widget_ctx_status),3 widgetPostionIndex,4 UserExtIndex,5 mapSessionId,6 mapFragmentIndex})}`.
  - The layout file `DashboardExtLayoutConfigureFile` is `{1 pbFileVersion,2 pbFileHashCode,3 pos(watchface_pos:0 LEFT,1 CENTER,2 RIGHT),4 widgetCount,6 repeated widgetSeq(widget_component_seq:0 NEWS,1 STOCK,2 SCHEDULE,3 HEALTH,4 QUICKLIST,6 NOTE,7 USER_EXT),7 watchfaceLayout(watchfaceLayoutConfigure{1 Layout1,2 Layout2,3 Layout3,4 Layout4}),8 repeated userExtCfg(UserExtLayoutConfigure{1 userExtObjName,2 miniObjCfg,3 expObjCfg,4 iconRawData,5 SetupStatus,6 widgetPostionIndex})}`. **widgetSeq is field 6**: an old schema parser misread the repeated enum `pc()` kind value 518 as a tag, and the example also implemented it incorrectly as 5 (fixed 2026-12-16, `verify_assets.py` regression check). `WatchfaceLayout2Cfg` repeated enum `list` is field 4, and `DashboardDisplaySetting.statusDisplayOrder=3`, `widgetDisplayOrder=5` had the same bug.
  - Upload cmd: 0 info request/1 response/2 upgrade request/3 response/4 transmission start notification/5 data (4094B fragments)/6 fragment response (OsStatus)/7 update success notification; 8 widget context upgrade/9 response. Implemented in `dashboard-ext-layout.ts` and the Dashboard section of the example app. The firmware rejects the whole file, naming nothing, when any string is longer than 31 bytes, so `pbFileHashCode` is the first 31 characters of the SHA-256; `DashboardExtLayout.rejection()` names the rule a layout breaks. Widget images also allow only 4bpp uncompressed BMP.
  - `watchfaceLayoutConfigure` is `WatchfaceLayout1Cfg{1 clockType,2 leftSelect,3 rightSelect}` for all of 1..4, `WatchfaceLayout2Cfg{1 alignIndex,2 clockType,3 dateEn,4 repeated list(watchfaceComponentList)}`, `WatchfaceLayout3Cfg{1 alignIndex,2 dateEn,3 temperatureEn}`, `WatchfaceLayout4Cfg{1 alignIndex,2 worldClockCnt,3 repeated worldClockName string,4 repeated timezoneOffset double}`. `mini_widget_object`/`expand_widget_object` are `{1 widgetPostionIndex,2 UserExtIndex,3 containerType,4 layoutX,5 layoutY,6 layoutHeight,7 layoutLength,8 defaultCtx bytes}`.

#### File service (0xC4/0xC5/0xC6) + notifications in `efs-transmit-proto.ts`, `notification-file-json.ts`

- Not protobuf but raw binary. SID `0xC4` SEND(cid+data), `0xC5` RAW_DATA(4096B without cid), `0xC6` EXPORT(cid+data). Response `[cid][rsp]` + `data` (optional).
- Send CID: 0 START, 1 DATA, 2 RESULT_CHECK. Export CID: 0..3. Rsp: 0 SUCCESS,1 START_ERR,2 DATA_CRC_ERR,3 FLASH_WRITE_ERR,4 TIMEOUT,5 NO_RESOURCES,6 RESULT_CHECK_FAIL,7 FAIL,8 CANCEL.
- START metadata 93B: `[0]=cid 0`, `[1..4]=fileType u32LE`, `[5..8]=size u32LE` (the exact file size), `[9..12]=custom CRC-32C(data) u32LE` (poly `0x1EDC6F41`, init 0, no final XOR), `[13..92]=path, NUL padded` (at most 63 characters). The firmware reads all three numbers; a file sent with type 0, size+2 or an IEEE CRC-32 is rejected. Path example: `user/notify_whitelist.json` (distinguished by fileType). DATA header `01`; `RESULT_CHECK` `02`; send 4096B chunks over C5 without waiting for a response (10 ms between chunks).
- File types (`eEvenFileServiceType`): 0 NOTIFICATION_JSON_WHITELIST, 1 ANDROID_MSG_JSON_NOTIFICATION, 3 TRACEPOINT_FILE, 170 OTHER_FILE. Because value 2 is absent in the 2.5.0 enum, the `2 LOGGER_FILE` assumption is not used (Logger files belong to the Logger 0x0F service family).
- Whitelist JSON: `{"calendar_enable":bool,"call_enable":bool,"msg_enable":bool,"ios_mail_enable":bool,"app":{"enable":bool,"list":[{"id":"...","name":"..."}]}}`; max 60 apps, default list `NotificationFileJson.defaultApps()`.
- Notification JSON: `{"android_notification":{"msg_id":int,"action":0,"app_identifier":"...","title":"...","subtitle":"...","message":"...","time_s":epochSec,"date":"yyyyMMdd'T'HHmmss" UTC,"display_name":"..."}}`. Replace message newlines with `|`.
- `NotificationDataPackage{1 commandId(eNotificationCommandId),2 magicRandom,3 ctrl(NotificationControl{1 notifEnable,2 autoDispEnable,3 dispTime,4 errorCode,5 avoidDisturbEnable}),4 IOS(NotificationIOS{1 appID bytes,2 displayName bytes,3 errorCode}),5 resp(NotificationCommRsp{1 commandId,2 errorCode}),6 whitelistCtrl(NotificationWhitelistCtrl{1 whitelistDisable,2 errorCode}),7 whitelistChk(NotificationWhitelistChk{1 whitelistCrc,2 checkStatus(eWhitelistCheckStatus),3 errorCode})}`. **`NotificationControl` field 4 is errorCode and field 5 is avoidDisturbEnable** (corrected from the initial rebuild doc table order). The full `eNotificationCommandId` values are `0 NONE_COMMAND,1 NOTIFICATION_CTRL,2 NOTIFICATION_IOS,3 NOTIFICATION_WHITELIST_CTRL,4 NOTIFICATION_WHITELIST_CHK,161 NOTIFICATION_COMM_RSP`.
- Send CID (`eEvenFileSendServiceCID`): 0 SEND_START,1 SEND_DATA,2 SEND_RESULT_CHECK. Export CID (`eEvenFileExportServiceCID`): 0 EXPORT_START,1 EXPORT_DATA,2 EXPORT_RESULT_CHECK,3 EXPORT_CANCEL. Response (`eEvenFileServiceRsp`): 0 SUCCESS,1 START_ERR,2 DATA_CRC_ERR,3 FLASH_WRITE_ERR,4 TIMEOUT,5 NO_RESOURCES,6 RESULT_CHECK_FAIL,7 FAIL,8 CANCEL.
- Settings flow: `NotificationControl`(cmd 1 `NOTIFICATION_CTRL`, `{1 notifEnable,2 autoDispEnable,3 dispTime,4 errorCode,5 avoidDisturbEnable}`, 4 values explicit) → `WhitelistCtrl`(cmd 3 `NOTIFICATION_WHITELIST_CTRL`, `{1 whitelistDisable,2 errorCode}`) → whitelist JSON file upload → custom CRC-32C → `WhitelistChk`(cmd 4 `NOTIFICATION_WHITELIST_CHK`, `{1 whitelistCrc,2 checkStatus,3 errorCode}`) → response `status(eWhitelistCheckStatus)`: 0 UNKNOWN_STATUS,1 FILE_INEXIST,2 CHECK_SUCCESS,3 CHECK_FAIL; resend once on failure/absence.
- Notification send: upload file type 1 with msg_id/action/title etc. → on failure only, fall back to an EvenHub overlay. The full `eNotificationCommandId` values are `0 NONE_COMMAND,1 NOTIFICATION_CTRL,2 NOTIFICATION_IOS,3 NOTIFICATION_WHITELIST_CTRL,4 NOTIFICATION_WHITELIST_CHK,161 NOTIFICATION_COMM_RSP`. The app provides a real Android NotificationListenerService (group summary/empty notification/own package/system package filtering, new msg_id when the same key updates, close overlay on removal) and UI sample notifications.

## 5. R1 general protocol

- As of 2.5.0 the current frame is v2: 5B outer (`00` + model CRC32 IEEE big-endian) + 12B model (`version 0x64, moduleWire, moduleVersion 0x64, serialId u16LE, status, cmdWire, subWire, length u16LE, CRC16 LE poly 0xA001/init 0xFFFF`) + payload. For the detailed bit layout and `cmdWire`/`subWire` tables see [communication.md](../protocols/communication.md) 4.2–4.4 and [gomore.md](../protocols/gomore.md) chapter 1.
- Request sequence: SMP bonding → pairAuth (system subWire 8, payload `01`) → healthSettingsStatus (subWire 14) → systemSettingsStatus (subWire 15) → timeSync (subWire 5, SET, 12B) → hrvInit (health cmd 4 subWire 4) → G2 RING_INFO/linkToGlasses (system subWire 10, G2 R/L MAC reversed 12B). Then `getAlgoKeyStatus` (subWire 11) and local pkey `setAlgoKey` (subWire 12).
- v2 health/sport commands are in `r1-health-protocol.ts`: heart rate test open/close (cmd 1), SpO2 test open (cmd 2), temperature daily (cmd 3), HRV test open (cmd 4), activity daily/all-day (cmd 5), sleep daily/forceAwake (cmd 6), sport start/stop (cmd 7), sport run data (cmd 8), vivo test open (cmd 9), sport state (cmd 10). Daily/sleep/point/allDay payload layouts are summarized in [r1-health.md](../protocols/r1-health.md), and the example parser preserves variable-length item raw hex and extracts only known fixed fields on a best-effort basis.
- State ack determination: bit0=1(ack) && bits2..3=0(ok). Ack frames are stored only in RAW and not reflected in measurements/time series.
- GoMore/health works without a GoMore server/account/API, using `GoMoreLocal` and received R1 frames. The 64-character local pkey is `SHA-256("gomore-local-v1|" + seed)` and is activated only on ack success/status==0. For details see [gomore.md](../protocols/gomore.md).
- The legacy 15B header (`[0]=00, [1..4]=hash, [5]=64, [6]=seqGroup, [7]=64, [8]=seq, [9..10]=flags BE, [11]=00, [12]=cmd, [13]=sub, [14]=00`) is kept only as a decoder for compatibility with old captures. The legacy command table and capture vectors are in [communication.md](../protocols/communication.md) 4.3/appendix B.
- All 17 fields of G2 relay (`0x91`) `RingRawData` (battery, chargeStates, hr, hrTimestamp, spo2, spo2Timestamp, hrv, hrvTimestamp, temp, tempTimestamp, actKcal, actKcalTimestamp, allKcal, allKcalTimestamp, steps, stepsTimestamp, errorCode) are parsed and reflected in state.
- pairDelete (v2 system subWire 19) and deleteRingInfo (wire 132, `[0x02]` SET) were confirmed down to the firmware handler. phoneStatus is not in the 2.5.0 v2 enum. See [open-questions.md](../reference/open-questions.md).

## 6. G2 OTA / R1 DFU

Details in [firmware-ota.md](../protocols/firmware-ota.md). The app's Firmware section takes the G2 left/right and R1 addresses and uses the current firmware pins (G2 2.5.1.12 / R1 2.5.1.0007). G2 sends EVENOTA 6 components over DATA 1001/0001/0002 + heartbeat 5401 (4096B block ACK, BEGIN retry 3, component 3 times, restart from component FILE_CHECK on block timeout, MTU≥243); R1 uses FE59 control/packet + buttonless 8EC90003, 20B packets, PRN 12, and sends the original vendor `.dat/.bin` unchanged. Firmware assets are fetched on demand and SHA-pin verified. 2.5.0.14 is hardwareValidated=false and needs physical-device verification.

## 7. No accounts and local test-double services

- All 229 cloud API paths used by the official app, along with the auth common headers/public paths/Terminal PC API context, are cataloged in [`cloud-api.md`](../reference/cloud-api.md) and `$RESEARCH_DIR/knowledge/specs/app/cloud-endpoints.json` (external research input). For the official app's health data architecture (local Drift DB, Health Connect/Apple Health, CSV export, sleep score), see [`gomore.md`](../protocols/gomore.md) 3.1.
- Even account/login/signup/token/session concepts do not exist in the app. Do not add an account state, account keys, a login screen or a token gate.
- All features work immediately without an account: translation/weather/schedule/notes/quicklist/Even AI/dictation/conversation summary use local samples/local test doubles in `MockBackend`.
- GoMore/health work without a server/API via `GoMoreLocal` (local 64-character pkey + health data built from received R1 frames). `buildOfflineHealth` is a separate, labeled demo generator.
- Hardware offline authentication is covered in [firmware-ota.md](../protocols/firmware-ota.md) chapter 3: G2 DevCfg AUTH local, R1 SMP bonding+pairAuth local, and the GoMore pkey is a non-authentication license with automatic local 64-character pkey application + RAW storage. ESDK is enterprise-only and unused.

## 8. UI information structure

The example app has four tabs, Home, Talk, Library and Gear, built on expo-router. Every former single-screen area keeps its own route. The route and action table is in [navigation.md](../../../apps/example-react-native/parity/navigation.md).

- **Devices** (`/more/devices`): permission/Bluetooth scan, **G2+R1 offline pairing card (one-button start/cancel, step/status display)**, G2 R/L and R1 connection cards, discovered device list.
- **Status** (`/more/status`): G2 battery/firmware/settings/left lens/microphone/EvenAI, R1 simultaneous use/health status, recent event names.
- **Talk** (`/ai`): Hey Even mock invocation/session/question and response, **agent menu/selection/home**, history, skills, microphone LC3 stats.
- **Library** (`/apps/<section>`): 12 sections: translation, notes, quicklist, teleprompt, dictation, conversation, navigation, terminal, dashboard/menu (+onboarding), image/HUB (sample/gallery images, REBUILD, IMU, menu, text), health/device (R1/G2 health, audio report, case, file service/whitelist), firmware (G2 OTA/R1 DFU, progress bar/errors).
- **Tools** (`/more/tools`): sample notifications/presets/notification settings, Android notification access, **whitelist send/disable/reset**, ADB BLE bridge, account-free mock translation/note/quicklist/weather·schedule, glasses display, pairing/reset.
- **Settings** (`/more/settings`): G2 settings controls (brightness/auto/silent/wear/head-up/calibration/coordinates/app page/shortcut/ring shortcut/units/gesture/power), R1 shortcut, G2/R1 reset·unpair.
- **Console** (`/more/console`): G2/R1 raw frame send, screen text, communication log.
- **Info** (`/more/info`): protocol summary/limitations.

When designing screens: render from an injected presenter and actions only, disable buttons based on G2/R1 readiness, and show the result, including a failure, next to the control that caused it. A picked image goes through the OS decoder and is scaled to the lens before it becomes tiles.

## 9. State and persistence

- `CompanionSnapshot` holds Bluetooth access, scan results, `g2` (right and left link, auth, settings, battery), `r1` (link, bond, pair, time sync), errors, logs and each feature's published state.
- `G2AppsState`: translate, note, quicklist, teleprompt, transcribe, conversate, navigation, terminal, dashboard, evenHub, health, audioReport, glassesCase, syncInfo, menu, onboarding, fileService. Each sub-state includes input/transmission paused/in progress/last response/error.
- `ToolsSettingsState`: notification preferences and queue, whitelist, G2 settings, notes, quicklist, offline pairing, ownership, console and bridge.
- Files in the app's document directory:

| File | Contents |
|---|---|
| `tools_settings.json` | notification preferences, whitelist apps and its disabled flag, notes, quicklist, last weather/schedule/translation, last G2 name/address/family, paired R1 address/name |
| `g2_apps_data.json` | mini-app local data |
| `gomore_pkey.txt` | the last key the ring acknowledged |
| `go_more_raw.<backend>.tsv` | R1 RAW frames, at most 2000 lines, kept apart for hardware and emulator |
| `go_more_raw_export.<backend>.tsv`, `health_ready.json` | exports the user asked for |
| `connection_target.json` | the last connection target |

- Write to a temporary name and rename it, so a crash cannot leave a half-written file. Unpairing R1 clears its address and name; unpairing G2 clears the last device.
- Logs are kept as a list of time, direction, tag, summary and hex, newest first, at most 300 entries, and used for console/bridge/problem analysis.

## 10. Test-double boundaries and real protocol

| Area | Wire behavior | In-app substitute |
|---|---|---|
| G2/R1 BLE connection, frames, protobuf | Unchanged | - |
| Notification file/whitelist | Unchanged | - |
| EvenHub image/BMP/IMU/menu | Unchanged | - |
| OTA/DFU | Unchanged | external firmware cache (not bundled) |
| Translation/weather/schedule/notes/quicklist/AI/ASR | Instead of cloud/account | `MockBackend` local fixed sentences/samples |
| R1 GoMore pkey/health | Instead of the official server `/v2/g/health/*` | local built-in `SHA-256("gomore-local-v1\|seed")` 64-character pkey, data from received R1 frames/ready JSON |
| Microphone LC3 decoding | Receives raw 205B LC3 | Decodes 40B LC3×5 → S16LE PCM 160 samples/frame via liblc3 (256KB ring), ASR itself is a mock |
| Navigation/teleprompt/conversation/dictation/terminal content | Real protocol | fixed demo routes/sentences/agent responses |

## 11. Implementation order (rebuilding from scratch)

1. `proto.ts` + `crc16.ts` + `frame.ts` + unit tests (AA CRC/fragmentation/reassembly).
2. The GATT transport (serial writes/timeouts/raw notify/MTU fallback/bonding) and `device-classifier.ts`.
3. `g2-proto.ts` DevCfg/G2Setting + `ring-protocol.ts` capture vector tests; the session's scan/connect/auth/heartbeat.
4. `even-hub-proto.ts`/`even-hub-image.ts` + image/IMU/menu/text; `even-ai-proto.ts` mock flow.
5. `efs-transmit-proto.ts` + `notification-file-json.ts` + the notification listener module + notification UI.
6. Each service parser/builder in `even-protocols.ts` + `even-services-proto.ts` + demo handlers + the 12 Library sections.
7. `mock-backend.ts` local test doubles + file storage (device/notification/GoMore local state). Do not include account/login UI.
8. `even-ota.ts`/`g2-ota-proto.ts`/`r1-dfu-proto.ts` + the firmware runners + firmware UI, hash pins.
9. ADB BLE bridge (shared connection traffic tap/raw send).
10. Package and app tests, the emulator action matrix, doc updates.

## 12. Verification, limitations, and unconfirmed items

- Unit tests: `pnpm --dir packages/protocol test` covers AA/CRC/protobuf/EvenHub/EvenAI/R1 legacy+v2/mini-apps/file service/JSON/OTA/R1 DFU/GoMore local·RAW/local test doubles/bridge JSON/classifier/microphone packets/DashboardExt. The example app's tests cover the owners, runners, bridge commands and screens. [testing-and-verification.md](../operations/testing-and-verification.md) chapter 2 maps each suite.
- The emulator runs the original G2 and R1 firmware, and the action matrix checks every app action on raw bridge evidence. Radio behavior, OS bonding, OTA and DFU on real G2/R1 require physical-device verification.
- Items marked unconfirmed (full list in [open-questions.md](../reference/open-questions.md)):
  - Some commandId enums for Logger/Tracepoint. The Teleprompt, Conversate, Navigation and Onboarding ids are in [communication.md](../protocols/communication.md) 3.9.
  - Quicklist foreground control/ASR/result has confirmed field names/numbers/commandId/action/outcome enums, but the example keeps only the parser.
  - Dashboard fields 3..16 detail widget oneof field names/numbers are documented in the schema, but some builders/behaviors are not implemented in the example. DashboardExt real-device layout upload needs verification (`widgetSeq` field 6 fix).
  - R1 temperature internal unit 0.001°C and sleep body_temp 0.01°C conversion are confirmed in firmware, but the RAW→°C scale constant in the app's general aggregation path is unverified. Common daily latest block field names, sleep `[0]` enum (firmware 1/2 vs app 0/1), score writer, stage encoding, and `field_97` name are unconfirmed, and the firmware builder records `[4..7]` stage ratios, `[10..11]` timezone, time in seconds, and `[2]=0` initial values ([r1-health.md](../protocols/r1-health.md) chapter 7, [verification-checkpoints.md](../firmware/verification-checkpoints.md)).
  - Individual request/response schemas of the official app cloud API and the `common` header signature algorithm/key (only 229 paths and header field names recovered), and the base URL/authentication of the Terminal PC/Hark/Muse API.
  - Real ASR/AI cloud servers (protocol/UI implemented); GoMore is replaced with local built-in (immediate data + RAW). R1 pKey checksum (CRC-32C), header/partition (`pKey.bin@0xA000/0x1000`), and slot dead code are confirmed, and what remains is the `getAlgoKeyStatus` 25B zero stub/`setAlgoKey` immediate ACK + async verification and whether the local pkey is accepted on physical devices ([r1-protocol-handlers.md](../firmware/r1-protocol-handlers.md) chapter 5).
  - OTA 2.5.0.14 real hardware verification, ESDK OTP SN provisioning/consumer need, R1 sleep score writer. EFS START 93B firmware layout and 1000B `pt_ota` separation, ESDK public key/message/status, and R1 sleep stage 0 awake/1 rem/2 light/3 deep are confirmed ([g2-ota-security.md](../firmware/g2-ota-security.md), [r1-health.md](../protocols/r1-health.md) chapter 7).
- Detailed protocol tables and capture vectors are in [communication.md](../protocols/communication.md), [gomore.md](../protocols/gomore.md), [firmware-ota.md](../protocols/firmware-ota.md), [adb-ble-bridge.md](../protocols/adb-ble-bridge.md), [cloud-api.md](../reference/cloud-api.md), [protocol-notes-2026-12-15.md](../history/protocol-notes-2026-12-15.md). The update procedure is in [next-version-playbook.md](../operations/next-version-playbook.md), and the verification checklist is in [testing-and-verification.md](../operations/testing-and-verification.md).
