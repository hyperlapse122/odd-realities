# Early analysis notes (2026-12-15, historical record)

> **Historical document banner**
> This document is the original record from the work of 2026-12-15. Later work added removal of G1 support, removal of account/login concepts, local embedding of GoMore, R1 v2 and health time series, G2 OTA and R1 DFU, investigation of EVENOTA CRC, efs_transmit file notification, ADB bridge connection sharing, 81 tests, and more.
> Therefore expressions here such as "unimplemented", "G1", "demo account", and "15B R1 frame" are **not the current baseline**. The current protocol baseline is in [`../protocols/communication.md`](../protocols/communication.md), [`../protocols/gomore.md`](../protocols/gomore.md), and [`../protocols/firmware-ota.md`](../protocols/firmware-ota.md).
> G1 knowledge is preserved separately in [`legacy-g1.md`](legacy-g1.md). The `knowledge/tools/ref` path is an external public reference repository outside this repository, and [external-repos.md](../reference/external-repos.md) lists the URLs and commits.

# Even Realities 2.5.0 analysis protocol notes (implementation basis)

This document summarizes the basis on which the protocol implementation of the early independent prototype (`even-kotlin`) was built.
Original app: `com.even.sg` 2.5.0 (versionCode 250), XAPK `even-realities-2.5.0.xapk`.

## Analysis pipeline

| Tool | Target | Output |
|---|---|---|
| `apkanalyzer` / `aapt2` | split APKs, manifest | `apk/manifest.xml` |
| `jadx 1.5.2` | 5 dex files | `jadx_out/` (Kotlin, ezw_ble, okhttp, protobuf) |
| `blutter 3.11.5` | `libapp.so` (Dart AOT 80MB) | `blutter_out/asm/` 69 packages, `pp.txt`, `objs.txt` |
| `knowledge/tools/analysis/parse_proto.py` | blutter asm `BuilderInfo` | `blutter_out/proto_schema_raw.json` (362 messages / 1318 fields) |
| enum extraction | `Obj!Enum@addr` in `pp.txt` | `blutter_out/proto_enums.json` (130 enums) |
| Ghidra 12.2 headless | `libehpk.so`, `libmmkv.so`, `libeven.so` | `knowledge/tools/ghidra_out/` |

### Ghidra results

- `libehpk.so` (506KB, Rust): `unpack`, the EHPK package unpacker. Unrelated to the BLE/settings protocol.
- `libmmkv.so` (718KB, Tencent MMKV): registers `com/tencent/mmkv/MMKV` through `JNI_OnLoad` and
  provides local key-value storage through
  `initializeMMKV`/`mmkvWithID`/`setDataForKey`/`getDataForKey`.
  In other words, native MMKV handles app settings persistence, and the BLE protocol logic is not in native code.
- `libeven.so` (30MB): ONNX Runtime + BERT/speech/translation (Even AI) pipeline.
  The symbols `bert_load_model`, `speech_processor_set_config/process`, `even::EvenProcess::put/start/router_task_/scheduler_process_/output_process_/post_result_`,
  and `prod_score_module::ProdScoreProcessor` were examined with Ghidra. The decompiled output is no longer kept in this repository.
  Full automatic analysis timed out under the 420-second limit, so the target symbols were decompiled after importing with `-noanalysis`.
  The BLE/settings protocol is in Dart AOT (`libapp.so`) and Java/Kotlin (`ezw_ble`), not in libeven.so.

## G2: BLE GATT

- Service `00002760-08c2-11e1-9073-0e8ac72e5450`
  - Write `...5401` (Write Without Response)
  - Notify `...5402` (CCCD 0x0100)
- The other `...1001/0001/0002`, `...6450/6401/6402`, `...7450/7401/7402` are legacy firmware/display channels.
  Official app 2.x sends all traffic over 5401/5402.
- Device name: `Even G2_<model>_<L|R>_<serial>`, models `S20/S21/S22/S28/S29/P10/P11`.
  The right (R) lens is the main command channel. Requested MTU 247, effective ATT payload 244.
- Android OS BLE bonding is not used (app-level authentication).

## G2: AA frame (EvenBleTransport)

```
0   0xAA
1   (destinationId << 4) | sourceId     phone->glasses 0x21, glasses->phone 0x12
2   syncId (0..255, increments by 1 per message; wraps to 0 after 255)
3   packetLen = payload length (+ 2 for the last packet)
4   packetTotalNum
5   packetSerialNum (1..total)
6   serviceId
7   flags: bit0 notify, bits1..4 resultCode, bit5 syncBoth, bits6..7 version
8.. payload
```

- CRC-16/CCITT-FALSE (init 0xFFFF, poly 0x1021) is computed over the **entire payload** and
  appended as 2 bytes little-endian **only after the last packet**.
  (test vector: payload `080c104f7200` -> `0xcc79`, wire `79 cc`; CCITT "123456789" -> `0x29B1`)
- Official app `_splitDataIntoPackets` splitting rules (MTU=247):
  - `maxPayload = MTU - 15 = 232`
  - `threshold = MTU - 17 = 230`
  - remaining <= threshold -> last fragment
  - otherwise `min(remaining - threshold, maxPayload)` (at least 2 bytes) as the next fragment
  - example: 231 bytes -> `[2, 229]` in 2 packets
- Commands with `syncBoth=true` use flags `0x20` (G2CC notation `xx-20`), heartbeat uses `0x00` (`xx-00`).

## G2: session/authentication (service 0x80 DevCfgDataPackage)

`DevCfgDataPackage` fields: 1 commandId, 2 magicRandom, 3 authMgr, 4 roleChange,
5 ringInfo, 6 connParam, 7 disconnectInfo, 8 unpairInfo, 9 commandException,
10 setDeviceInfo, 11 getDeviceInfo, 12 restoreFactory, 13 baseHeartBeat,
14 quickRestart, 128 timeSync, 129 audControl, 130 heartbeatCfg, 132 heartbeatReport.

Connection order (official app `runG2BusinessConnectionPromotion` / `_handleConnectStatusAfterBase`):

1. GATT connect -> service/characteristic discovery -> notifications enabled -> MTU 247
2. Send `AuthMgr`: commandId 4, field3 `{1: secAuth=true, 2: phoneType=4(PHONE_ANDROID)}`,
   magicRandom kept in 1..255. Up to 3 attempts at 1.8-second intervals.
3. When the glasses send the field3 `AuthMgr{secAuth=true}` notification, authentication is complete.
4. Send `PipeRoleChange`: commandId 5, field4 `{1: asCmdRole=1(RIGHT)}`.
5. Send `TimeSync`: commandId 128, field128 `{1: epoch seconds, 2: UTC offset in 15-minute quarters (quarter-hour, negative values are 64-bit two's-complement varint)}`.
6. Request basic settings/battery/firmware with `G2SettingPackage` cmd 2 (request).
7. Every 15 seconds send `BaseConnHeartBeat`: commandId 14, field13 empty message, **syncBoth=false (flags 0x00)**.
   The glasses send rightSoc/leftSoc/utc in `HeartbeatReport` (commandId 132, field132).
8. QuickRestart commandId 15 field14, RestoreFactory 13 field12, Unpair 9 field8,
   HeartbeatCfg 130 field130, Disconnect 8 field7.

## G2: settings (service 0x09 G2SettingPackage)

`G2SettingPackage` fields: 1 commandId, 2 magicRandom, 3 deviceReceiveInfoFromApp,
4 deviceReceiveRequestFromApp, 5 deviceSendInfoToApp, 6 deviceRespondToAPP, 7 appRespondToDevice.

- commandId: 0 NONE, 1 DeviceReceiveInfo (app to glasses settings write), 2 DeviceReceiveRequest (settings read request),
  4 DeviceRespondToAPP (response).
- `DeviceReceiveRequestFromAPP` {1 settingInfoType (0=brightness/1=basic), 2 autoBrightnessLevel,
  3 yCoordinateLevelRestored, 4 xCoordinateLevelRestored, 5 leftSoftwareVersion,
  6 rightSoftwareVersion, 7 headUpSwitchRestored, 8 headUpAngleRestored,
  9 headUpAngleCalibrationRestored, 10 wearDetectionSwitchRestored, 11 deviceRunningStatus,
  12 battery, 13 chargingStatus, 14 silentModeSwitchRestored, 15 leftCalibrationRestored,
  16 rightCalibrationRestored, 17 headUpRecalibrationSuccess, 18 autoBrightnessSwitchRestored,
  19 unreadMessageCount}
- `DeviceReceiveInfoFromAPP`: 1 brightness `{1 autoAdjust, 2 brightnessLevel(2..100), 3 leftCalibration, 4 rightCalibration}`,
  2 yCoordinate `{1 level}`, 3 xCoordinate `{1 level}`,
  4 headUp `{1 headUpSwitch, 2 headUpAngle, 3 calibrationSwitch, 4 calibration}`,
  5 wearDetection `{1 switch}`, 6 silentMode `{1 switch}`, 7 appPage `{1 page}`,
  8 advanced `{1 killAllFeature}`, 9 universe `{1 unitFormat, 2 distanceUnit, 3 timeFormat, 4 dateFormat, 5 temperatureUnit}`,
  10 gestureControlList, 11 dominantHand `{1 hand, 2 ringMac bytes(6B reversed)}`,
  12 controlDevice `{1 turnOnDevice}`, 13 shortcut `{1 glasses{1 target,2 application,3 widgetId,4 name}, 2 ring{1 application,2 displayOffEnable,3 widgetId,4 name}}`.
- Basic request: commandId 2, magic, field4 `{1: settingInfoType}` -> response field4 contains the report values above.
- Settings write: commandId 1, magic, field3 with the corresponding sub-message -> glasses response field6 `Device_Respond_To_App{1 packageId=magic, 2 receiveFlag(0=success)}`.
- The app proto was observed with proto2/optional presence that explicitly writes field 0/false as well (e.g. `hasSilentModeSwitchRestored`).
  The Kotlin implementation encodes 0 for fields that correspond to explicit setters.

## G2: EvenHub screen (service 0xE0)

`evenhub_main_msg_ctx`: 1 Cmd, 2 MagicRandom, 3 CreateMessage(CreateStartUpPageContainer),
4 StartupResCmd, 5 ImgRawMsg, 6 ImgResCmd, 7 RebuildContainer, 8 RebuildResCmd,
9 TextUpgrade(TextContainerUpgrade), 10 TextResCmd, 11 ShutDownCmd, 12 ShutDownResCmd,
13 DevEvent(SendDeviceEvent), 14 HeartPacketCmd, 15 DevResHeartPacket.

- Cmd values: 0 create, 1 ack, 2 device event, 3 image, 4 ack, 5 text update, 6 ack, 7 rebuild, 8 ack,
  9 shutdown, 10 ack, 12 heartbeat.
- `CreateStartUpPageContainer`: 1 containerTotalNum, 3 repeated TextContainerProperty,
  4 repeated ImageContainerProperty, 5 widgetId(appToken), 6 MenuObject, 7 sessionId.
- `TextContainerProperty`: 1 X, 2 Y, 3 Width, 4 Height, 5 BorderWidth, 6 BorderColor,
  7 BorderRadius, 8 PaddingLength, 9 ContainerID, 10 ContainerName, 11 IsEventCapture,
  12 Content, 13 zOrderIndex, 14 TextColor.
- Official layout: top nav text (0,0,576,44, id1, name "nav", eventCapture 0) +
  body (0,44,576,244, id2, name "body", eventCapture 1). The app creates pages with these 2 text containers.
- `TextContainerUpgrade`: 1 ContainerID, 2 ContainerName, 3 ContentOffset, 4 ContentLength, 5 Content.
- `ShutDownContaniner`: 1 exitMode (0 immediate, 1 confirmation layer). `HeartBeatPacket`: 1 Cnt (5-second interval).
- Input events: service 0xE0, Cmd 2, field13 `SendDeviceEvent{1 ListEvent,2 TextEvent,3 SysEvent}`.
- magicRandom remains a single byte (1..255) (G2CC hardware validation: the glasses silently ignore values >= 256).

## G1: Nordic UART

- Service `6e400001-b5a3-f393-e0a9-e50e24dcca9e`, write `...0002`, notify `...0003`, MTU 251.
- Names contain `_L_` / `_R_`; connect the L/R temples together. After connecting, write `4D FB` and the device is ready when `F5 11` is received.
- Requests and responses are matched by the first byte (opcode), with status bytes 0xC9 success / 0xCB continue / 0xCA failure.
- Spontaneous `F5 <code> <value>` events: 09 charging, 0A battery %, 0E/0F case, 06/07/08/0B wear/case,
  04/05 do not disturb, 11 ready.
- Settings:
  - `0x01 <level 0..42> <auto>` brightness setting (R), `0x29` query -> `[2]=level [3]=auto`
  - `0x03 <0x0C=silent|0x0A=normal> <extra>` (both sides), `0x2B` query -> `[2]=mode [3]=status`
  - `0x27 <0/1>` wear detection (both sides), `0x3A` query -> `[2] in (1,0xFF)=on`
  - `0x0B <angle 0..60> <level>` head-up angle (R), `0x32` query
  - `0x08 06 00 00 03 <0 dashboard|2 none>` head-up type, `08 06 00 <seq> 04 00` query
  - `0x26 06 00 <seq> 05 <fn>` double-tap function, `3F 05` query
  - `0x26 08 00 <seq> 02 <preview> <height 0..8> <depth 1..9>` display, `0x3B` query
  - `0x2C 01` device info -> `[2] battery, [4] voltage=(v+200)/100, [7..9] master fw, [10..12] slave fw`
  - `0x47` unpair, `0x26 05 00 seq 01` reset, `#r` restart
- Text screen `0x4E`: 9-byte header `4E seq total index status p5 p6 scroll hide` + UTF-8
  (<=191 bytes per packet, <=400 bytes per message, status 0x30 keep / 0x40 auto-close / 0x70 normal). Close screen `0x18`.
- Notification `0x4B`: `4B 00 count index` + UTF-8 JSON (<=176 bytes per packet), left temple.

## Independent reference implementation (even-kotlin)

- Pure Kotlin (0 Java sources) + Jetpack Compose Material3, minSdk 28 / target 36.
- `protocol/`: Crc16, Proto (own protobuf wire codec), G2Frame (AA encoder/decoder/reassembly),
  G2Proto (DevCfg/G2Setting), EvenHubProto, G1Protocol.
- `ble/`: BleGattClient (connect/service discovery/CCCD/MTU/serialized writes), EvenBleController (scan,
  G2 session/settings/EvenHub, G1 session/settings/text).
- `ui/`: 5 tabs for device, status, settings, console, and info.
- Tests: `./gradlew testDebugUnitTest` (31) covering CRC, frame splitting/reassembly/CRC errors,
  protobuf round trip/negative varint, G2Setting report/response parsing, EvenHub page/input,
  G1 frame/UTF-8 splitting/device info parsing, and device name classification.

## Known limitations

- Hardware validation on actual G1/G2 hardware could not be performed because this environment has no BLE adapter.
  All protocol evidence comes from official app asm/jadx and public BTSnoop analysis documents.
- G2 implements only the right lens single command pipe. The left lens does not receive settings/display commands.
- R1 ring, OTA, cloud account/Even AI, and notification listener are not implemented.
- G2 X/Y coordinates (0..10), app page (0..10), and dominant hand (0/1) ranges and meanings are provisional mappings.
- G1 `0x4E` text uses page splitting (400 bytes) based on public documents and a keep status of 0x30.

---

# Additional analysis (2026-12-15): Even AI / microphone stream / R1 ring / full service catalog

## Even AI (service 0x07, `EvenAIDataPackage`)

Extracted from the official 2.5.0 app `even_ai.pb.dart` schema and `proto_ai_ext.dart` asm (blutter).

| commandId | Name | Field | Direction/use |
|---|---|---|---|
| 1 | CTRL | 3 `EvenAIControl` | status (1 WAKE_UP, 3 EXIT, 4 STANDBY), triggerInfo (1 voice, 2 long press, 3 menu) |
| 2 | VAD_INFO | 4 | 1 START, 2 END, 3 TIMEOUT (glasses speech detection) |
| 3 | ASK_INFO | 5 | `sendAsr`, question/speech recognition text (1 cmdCnt, 2 streamEnable, 3 textMode, 4 text bytes, 6 replaceFrom, 7 turnId, 8 id) |
| 4 | ANALYSE_INFO | 6 | analysis loading status (1 errorCode) |
| 5 | REPLY_INFO | 7 | `sendAIReplay`, AI response text (4 text bytes, 6 fTextEnd, 8 turnId, 9 id) |
| 6 | SKILL | 8 | skills (brightness/translation/notification/teleprompter/navigation/conversation/quicklist/notes/calendar/EvenHub/terminal/Even AI) |
| 7 | PROMPT_INFO | 9 | error/guidance prompt (1 type: 1 network, 4 trouble, 7 ASR, 8 AI, 10 agent) |
| 8 | EVENT | 10 | 1 SCROLL, 2 STREAM_COMPLETE, 4 DOUBLE_CLICK, 5 LONG_PRESS, 6/7/8 skill action, 9 suggestion, 10 HOME_REQUEST |
| 9 | HEARTBEAT | 11 | `sendEvenHeartbeat` {1 hbCnt} |
| 10 | CONFIG | 13 | `sendAiEnable` {1 voiceSwitch, 2 streamSpeed, 3 errorCode, 4 duplexMode, 5 streamEnable, 6 autoExitTimeoutS} |
| 11 | HOME | 15 | greeting + suggestions |
| 12 | HISTORY | 16 | page request/item/end |
| 13..17 | AGENT_* | 17..21 | agent sync/menu/switch |

- All packets use serviceId 0x07, `syncBoth=true`.
- The official app opens a WebSocket (cloud) connection with `EvenAiV2Client`, sends ASR (e.g. Soniox) results
  as `sendAsr` (AskInfo), and sends AI responses to the glasses as `sendAIReplay` (ReplyInfo).
  The "Hey Even" wake is detected locally on the glasses (voiceSwitch=1), and the app sets
  voice wake/streaming/auto-exit time through `EvenAIConfig`.
- This Kotlin app implements the protocol and flow the same as the real app, but generates in-app mock responses
  instead of using an AI/ASR server, and sends `ASK_INFO -> ANALYSE_INFO -> REPLY_INFO(chunks, fTextEnd)`.

## G2 microphone stream (LC3 over BLE)

- Glasses microphone audio arrives not on the command channel (5450) but as **frameless (raw) notifications**
  on the **left (L) lens** `6450` service / `6402` notify characteristic. The key point is that it is the left lens, not the right (R) lens.
- Activation: EvenHub `Cmd=15` (`APP_REQUEST_AUDIO_CTR_PACKET`, payload field 18 `AudioCtrCmd{1 AudoFuncEn=1}`).
  A page (container) must already be open. The response is `Cmd=16` (`OS_RESPONSE_AUDIO_CTR_PACKET`, field 19
  `AudioResCmd{1 AudioStat}`), and AudioStat=1 means the stream is armed.
- Packet: 205 bytes per notification (the official app also handles 204 bytes), first 2 bytes `[0xCC normal | 0xCD new session][seq]`
  + LC3 payload. 20ms chunks (16kHz mono).
- In official `BleG2CmdTransportPrivateExt._handleStreamResponse` asm, 205/204-byte payloads were also confirmed to be
  decoded with `decodeLc3` and fed into Rx (`micPcmDataStream`). The LC3 to PCM decoder is the
  `flutter_ezw_lc3` native binding, so the Kotlin app exposes raw frame/sequence/loss statistics.
- If the heartbeat stops (5s EvenHub / 15s DevCfg), the firmware cleans up the plugin task and the stream also stops.

## Even R1 ring (direct BLE + G2 relay)

Implementation is based on the HCI capture verification code in `knowledge/tools/ref/g2-kit-unofficial/ble/ring.ts` + `ring.test.ts`.

- Names `EVEN R1_<last 3 bytes of MAC>`, `B210...`, `B290...`, `DfuTarg`.
- GATT `bae80001-4f05-4503-8e65-3af1f7329d1f`, write `bae80012-...`, notify `bae80013-...`.
- Frame: `00 <hash4 random> 64 <seqGroup> 64 <seq> <flags u16 BE> 00 <cmd> <sub> 00 <payload>` (no CRC).
  flags: 0 request, 1 set, 2 push, 3 response.
- Capture verification commands:
  - pairAuth `cmd=0x08 sub=0x0d payload=3f0101` (first packet of the per-session challenge response; full authentication requires a server pkey)
  - config1 `0e/0c`, config2 `0f/0c` (nonce 2B), response `sub=0x18`
  - timeSync `05/12` push payload `b9 0e 10 ff + u32LE unix`
  - HRV init `04/18` payload `nonce2 + 02 + 00×11`
  - linkToGlasses `0a/12` payload `nonce2 + G2 R MAC reversed 6B` (sent twice)
  - serial push `11/85`, firmware response `02/2c` (hw 16B + sw 16B)
  - health push `01/24` (heart rate), `01/20` (activity), `01/28` (multi): payload `... 10 ff + window u32LE + sample u32LE + tail`
    The heart rate tail is 4-byte groups `[interval, bpm, bpm, bpm]`.
- It also parses `RingDataPackage{1 cmd,2 magic,3 event{1 ringMac,2 eventId,3 eventParam,4 err},4 rawData{1 battery,2 chargeStates,3 hr,...}}`
  from G2 service `0x91` (`UX_RING_DATA_RELAY`).
- Full pairAuth (setAlgoKey based on server pkey `/v2/g/health/get_pkey`), R1 OTA/DFU, and full health sync are
  not implemented. Ring initialization sends captured observed commands and provides push/response parsing and UI display.

## G2 full service catalog (SID)

`0x01` dashboard/app launch, `0x03` menu, `0x04` notification, `0x05` translation (Translate),
`0x06` teleprompter, `0x07` Even AI, `0x08` navigation, `0x09` settings (G2Setting),
`0x0A` dictation (Transcribe), `0x0B` conversation (Conversate), `0x0C` quicklist, `0x0D` SyncInfo,
`0x0E` health, `0x0F` logger, `0x10` onboarding, `0x11` tracepoint, `0x12` notes,
`0x13` audio report, `0x1F` dashboard extension, `0x20` module config, `0x30` terminal,
`0x80` DevCfg, `0x81` glasses case, `0x91` R1 data relay,
`0xC0/0xC1` OTA, `0xC4/0xC5/0xC6` file service, `0xE0` EvenHub.

Kotlin implementation:
- `protocol/EvenHubProto.kt`: EvenHub 0..23 Cmd, containers, images, audio control (field18/19),
  IMU (field22/23), menu (field20/21/24/25/26), and per-response success code handling (0/4/6/8/10/12).
- `protocol/EvenAiProto.kt`: full Even AI packet builder/parser, text codepoint splitting.
- `protocol/EvenProtocols.kt`: wrappers for the remaining service packages, parsers and builders for Translate/AudioReport/Note/Quicklist/
  Health/SyncInfo/ModuleConfig/Notification/RingRelay/GlassesCase,
  and layouts for Teleprompt/Conversate/Transcribe/OTA/file service (command IDs not disclosed are caller-specified).
- `protocol/RingProtocol.kt`: R1 frame/command/push parsers (including capture vector unit tests).
- `ble/EvenBleController.kt`: simultaneous G2 R (command) + L (microphone) connection, simultaneous R1 connection, EvenAI mock flow.

## Tests/verification

- 46 unit tests (`./gradlew testDebugUnitTest`): CRC, G2 AA splitting/reassembly, proto round trip,
  G2 settings report/response, EvenHub ack success codes/audio/IMU/menu, Even AI packets,
  R1 capture vectors (pairAuth/linkToGlasses/timeSync/config/hrv/health/firmware/serial),
  G1 frame/UTF-8 notification splitting/device info, and device name classification.
- Installed the debug APK on an Android 16 (API 36) emulator and verified rendering of 6 tabs (device/status/AI/settings/console/info).
- Actual G2/R1 hardware is not available in this environment, so BLE physical-device validation was not performed.

---

# Additional implementation (2026-12-15, second pass): notification / G1 features / pairing / mock external services

## G1 notification, allowlist, dashboard (based on G1_Extended docs/protocol)
- `0x4B` sendNotify: the official app uses it only with the LEFT temple, header `4B 00 count index` + UTF-8 chunk (<=176B),
  JSON `{"ncs_notification":{msg_id,action=0,app_identifier(truncated to 31 chars if 32 or longer),title,subtitle,message,time_s,date(YYYY-MM-DD HH:mm:ss),display_name}}`.
  Per-packet response `4B C9` (continue/success) or `4B CB`, 1000ms timeout, full list retried at most 6 times.
- `0x4C` removeNotify: `4C` + msg_id u32 BIG-endian (5B), LEFT only, no response.
- `0x04` allowlist: `{"calendar_enable":bool,"call_enable":bool,"msg_enable":bool,"ios_mail_enable":bool,"app":{"list":[{"id":...,"name":...}],"enable":bool}}`,
  header `04 count index` + chunk (<=177B), response `04 C9/CB`, 300ms, 3 attempts.
- `0x06/0x01` dashboardBaseInfo 22B: `06 16 00 seq 01 | t_s u32LE | t_ms u64LE | weatherIcon | temp s8 | tempUnit(0=C,1=F) | timeFormat(0=24h,1=12h) | dateFormat`.
  `0x06/0x06` dashboardMode 7B: `06 07 00 seq 06 layout mainWidget` (mainWidget 0xFF=health).
- Kotlin: `G1Protocol.buildNotificationJson/removeNotificationFrame/buildAllowlistJson/allowlistPackets/dashboardBaseFrame/dashboardModeFrame`,
  controller `sendSampleNotification/forwardAndroidNotification/dismissNotification/g1SendAllowlist/g1UpdateMockDashboard`.
  The allowlist is sent automatically when the G1 connection becomes ready.

## Android notification forwarding
- `NotificationForwardService` (NotificationListenerService, BIND_NOTIFICATION_LISTENER_SERVICE):
  extracts title/body/subtitle/app label and passes them to the controller. Excludes group summaries/empty notifications and ignores its own package and system packages.
  G1 uses the official 0x4B JSON; G2 displays an EvenHub page overlay ("Notification · App") (a substitute for G2 file service notification).
- Settings: notification use/auto display/do not disturb/display duration/Android forwarding toggles, recent notification list, and dismiss (G1 0x4C).
- The G2 official app sends the `eEvenFileServiceType.ANDROID_MSG_JSON_NOTIFICATION` file through `sendFileOwned` (efs_transmit 0xC4/C5/C6),
  but the efs_transmit message layout is not in the proto schema dump, so this implementation substitutes an EvenHub overlay.
- G2 NotificationDataPackage(0x04) is a control/whitelist service, and its commandId enum exists only partially in the AOT snapshot,
  so actual transmission is deferred and managed with local settings.

## Pairing / device management
- Added DevCfg `RING_INFO` (cmd 6, field 5 `RingInfo{1 connectRing,2 ringMac,3 ringName,4 connRet,5 result}`) builder/parser.
- DevCfg `UNPAIR` (cmd 9, field 8 `UnpairInfo{1 dev eDevice,2 ringMac,3 result}`) explicitly encodes dev=RING(0) as 0.
- Automatically sends RING_INFO when G2 is ready and when the ring is initialized; stores the pairedRing address when R1 linkToGlasses succeeds.
- G2 unpair (glasses/ring), R1 local pairing release (disconnect + G2 UNPAIR dev=RING + delete stored information; cloud pairDelete is mocked),
  G1 Unpair (0x47), and UI for factory reset/quick restart/authentication retry.
- R1 pairAuth full flow (server pkey `/v2/g/health/get_pkey` -> setAlgoKey) and pairDelete depend on the server, so they are mocked or not implemented.

## G2 settings extension / mock external services
- G2Setting `InfoFromAppBuilder`: universe (unit/distance/time/date/temperature: TemperatureUnit 1=°C,2=°F), shortcutRing (app+displayOff),
  dominantHand (hand + connected R1 MAC). The UI settings tab adds units/formats, ring shortcut, and RING_INFO/R1 release under advanced.
- `mock/MockBackend.kt`: account (locally persisted), translation (sample dictionary + fallback), weather/calendar, notes, and quicklist mocks.
- Tools tab: sample notification/presets/recent notifications, Android notification access, mock account, translation -> glasses display, note CRUD/display,
  quicklist add/toggle/display, weather/calendar briefing/G1 dashboard, and pairing/initialization management.

## Tests
- 55 unit tests pass in total: existing 46 + G1 notification/allowlist/dashboard, DevCfg RingInfo/Unpair (explicit 0), G2Setting Info echo/dominantHand bytes, R1 reversed MAC, MockBackend.

The early prototype kept its communication notes in a local working document. The current protocol documentation is in [`communication.md`](../protocols/communication.md), [`gomore.md`](../protocols/gomore.md), and [`firmware-ota.md`](../protocols/firmware-ota.md).
