# Even G1 protocol (legacy knowledge preservation)

> G1 is outside the support scope as of 2.5.0 and has been removed from the example app (UNKNOWN in the classifier). This document is separated from the historical record so that the public G1 protocol knowledge obtained in the early analysis and the notification/allowlist/dashboard observations are not discarded. The current implementation target is G2/R1.

## Nordic UART basics

- Service `6e400001-b5a3-f393-e0a9-e50e24dcca9e`, write `...0002`, notify `...0003`, MTU 251.
- Names contain `_L_` / `_R_`; connect the L/R temples together. After connecting, write `4D FB` and the device is ready when `F5 11` is received.
- Requests and responses are matched by the first byte (opcode), with status bytes 0xC9 success / 0xCB continue / 0xCA failure.
- Spontaneous `F5 <code> <value>` events: 09 charging, 0A battery %, 0E/0F case, 06/07/08/0B wear/case, 04/05 do not disturb, 11 ready.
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
- Text screen `0x4E`: 9-byte header `4E seq total index status p5 p6 scroll hide` + UTF-8 (<=191 bytes per packet, <=400 bytes per message, status 0x30 keep / 0x40 auto-close / 0x70 normal). Close screen `0x18`.
- Notification `0x4B`: `4B 00 count index` + UTF-8 JSON (<=176 bytes per packet), left temple.



## G1 notification, allowlist, dashboard (analysis at the time)

- `0x4B` sendNotify: the official app uses it only with the LEFT temple, header `4B 00 count index` + UTF-8 chunk (<=176B), JSON `{"ncs_notification":{msg_id,action=0,app_identifier(truncated to 31 chars if 32 or longer),title,subtitle,message,time_s,date(YYYY-MM-DD HH:mm:ss),display_name}}`.
  Per-packet response `4B C9` (continue/success) or `4B CB`, 1000ms timeout, full list retried at most 6 times.
- `0x4C` removeNotify: `4C` + msg_id u32 BIG-endian (5B), LEFT only, no response.
- `0x04` allowlist: `{"calendar_enable":bool,"call_enable":bool,"msg_enable":bool,"ios_mail_enable":bool,"app":{"list":[{"id":...,"name":...}],"enable":bool}}`,
  header `04 count index` + chunk (<=177B), response `04 C9/CB`, 300ms, 3 attempts.
- `0x06/0x01` dashboardBaseInfo 22B: `06 16 00 seq 01 | t_s u32LE | t_ms u64LE | weatherIcon | temp s8 | tempUnit(0=C,1=F) | timeFormat(0=24h,1=12h) | dateFormat`.
  `0x06/0x06` dashboardMode 7B: `06 07 00 seq 06 layout mainWidget` (mainWidget 0xFF=health).
- Kotlin: `G1Protocol.buildNotificationJson/removeNotificationFrame/buildAllowlistJson/allowlistPackets/dashboardBaseFrame/dashboardModeFrame`,
  controller `sendSampleNotification/forwardAndroidNotification/dismissNotification/g1SendAllowlist/g1UpdateMockDashboard`.
  The allowlist is sent automatically when the G1 connection becomes ready.



## References

- Early sources: public repository `LabbeSimon/G1_Extended` (`docs/PROTOCOL_NOTES.md`, `Even Realities G1 BLE Protocol.txt`) and the app asm/jadx analysis from that time.
- G1 uses `6e400001-...` Nordic UART and has a completely different protocol from G2/R1. Do not confuse it with G2/R1 knowledge.
