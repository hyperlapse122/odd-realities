# Field notes: external hardware observations and pitfalls

The content below covers **hardware observations** reported in public reference repositories (mainly `g2-kit-unofficial/ble/docs/gotchas.md`, `audio.md`, `containers.md`, `images.md`, and the `G2CC` capture documents). It includes items not directly cross-checked against the official 2.5.0 asm/schema, so do not assume the example app implements all of them. Use this list as a checklist during physical device validation.

## 1. G2 AA/envelope

- **Fragment `seq` is a group key.** All fragments of one logical message use the same `seq`. Incrementing it per fragment causes the firmware to discard the message as broken. (`g2-kit` observation; same concept as the official app asm's `syncId` rule)
- **`magic` is effectively uint8.** Some paths (especially sid=0xE0 Cmd=0 CreateStartUpPage) compare only the low byte. It cycles through 1..255. Values of 256 or more may not receive an ack.
- **CRC-16/CCITT-FALSE** (init 0xFFFF, poly 0x1021, no reflect, no xorout). Other variants are silently dropped. Can be verified with Cmd=12 heartbeat ack.
- **Write serialization**: If a heartbeat interleaves between multi-fragment messages, the firmware reassembly buffer is corrupted. G2 transmission must always lock per message.

## 2. EvenHub session/container

- **Session prelude**: The order sid=0x01 AppLaunch type=2 + sid=0xE0 CreateStartUpPage is reported to be required. Without it, Cmd=7/3 writes may be silently dropped.
- **A second CreateStartUpPage with the same name is not acked.** Only the first CREATE is acked. Later updates use Cmd=7 REBUILD/UPDATE.
- **Container names are at most 14 characters (hard limit), case-sensitive.** Names of 15 characters or more are silently rejected. The official schema/example leaves headroom at ≤16 bytes, but external observations emphasize 14 characters.
- **Changing container shape requires a new name.** When changing shape from list to text, do not UPDATE the same name; alternate names such as `list-a`/`list-b`.
- **Event capture defaults**: TextContainer `IsEventCapture` defaults to false, List/Image default to true. Text taps arrive as system CLICK_EVENT and cannot distinguish which text container was tapped (only unambiguous when there is one text container).
- **Text content cap**: about 1000 bytes. Beyond that, it is truncated or shows a blank screen. Split pages on the host. There is no font size API (roughly a 50×10 grid).

## 3. EvenHub images

- **The first image stream may be dropped.** Even if fragment acks arrive for the first stream, the lens may remain blank, so it has been reported that you can send a solid/zero warmup frame first and treat the second as the actual first frame.
- **Cmd=3 fragments have a 4KB soft cap.** Payloads over 4096B are silently dropped. External implementations recommend ≤3800B, but the official schema/example uses 4096B fragments. If it fails on a physical device, reduce the fragment size and verify.
- **stuck-session trap**: After an aborted stream, recreating with an adjacent MapSessionId inherits the previous failure state. Avoid by incrementing the session counter by 2.
- **ack-miss tolerance**: A Cmd=3 ack may not arrive even though it was actually applied. Tolerate up to about 3 consecutive misses.
- **Service location**: The microphone/render auxiliary channel is `6450`, not `7450`.

## 4. Heartbeat/lifetime

- **A heartbeat is meaningless before the first CREATE.** There is no plugin task. Maintain a 5-second heartbeat period after the first CREATE.
- **If the heartbeat stops for about 10 seconds or more, the plugin task is cleaned up.** The microphone stream stops as well. Even if the BLE subscription is alive, no frames arrive.

## 5. Left arm/microphone

- **The left arm (L) is silent for asynchronous events.** Wear detection, container taps, and state changes arrive only through the R lens. The microphone stream is received on the L render service `6450/6402` (based on official app 2.5.0 asm).
- **Microphone control Cmd naming confusion**: External `g2-kit` documentation writes "Cmd=18 AudioCtrCmd / Cmd=19 AudioCtrRes", but according to the official 2.5.0 `EvenHub.pb.dart`, it is **Cmd enum 15/16** and **payload field 18/19** that are AudioCtrCommand/AudioResCommand. Do not confuse field numbers with Cmd values. The example app uses Cmd 15/16 + field 18/19 from the official schema ([communication.md](../protocols/communication.md) 3.7).
- **Microphone packet observation difference**: External documentation describes a 205B notification = 2B header (`0xCC`/`0xCD` + seq) + 203B LC3 payload (20ms 16kHz mono 320 samples). The official app asm/example handles 205/204B and decodes the 200B after excluding the first 2B into five 40B LC3 frames (10ms/16kHz/mono, each 160 samples to 320B S16LE). Both interpretations need to be confirmed with physical device recordings ([open-questions.md](open-questions.md) HW-7).

## 6. Settings/misc

- **sid=0x80 DevCfg is dangerous.** It is a development/debug field, and there are observations of writing an unknown `dev_config` field damaging the device to the point of requiring a power restart/re-pairing. Use sid=0x09 G2Setting for user settings.
- **G2 does not use OS BLE bonding (external observation).** The official app uses an app-level AuthMgr handshake. The example also does not use `createBond` for G2. R1, by contrast, uses Nordic Peer Manager SMP bonding.
- **Official app 2.5.0 `G2Setting` reported/Info fields**: Some fields must be explicitly set even to 0/false. If there is no ack, check whether magic matches and check receiveFlag.
- **`NotificationListenerService`/notification files**: Official 2.5.0 prioritizes efs_transmit JSON files, with EvenHub overlay as fallback. The external documentation's observation that "notifications are metadata only" may be based on an older version or a different path.

## 7. Summary of differences between external observations and the 2.5.0 implementation

| Item | External observation | 2.5.0 official schema/example | Status |
|---|---|---|---|
| Microphone control Cmd | Cmd=18/19 | Cmd=15/16, field18/19 | Official schema preferred; physical device verification needed |
| Microphone notification interpretation | 203B LC3 1 frame (20ms) | 200B as 40B×5 (10ms) | Needs confirmation with physical device PCM |
| Image fragment | ≤3800B recommended | 4096B fragment | Reduce if it fails on a physical device |
| Container name | ≤14 characters | Example ≤16B limit | Recommended to design for 14 characters or fewer |
| First image/warmup | Reported as needed | Not implemented | Add warmup if blank on a physical device |
| G2 OS bonding | Not used | Not used | Match |
| R1 SMP bonding | Used | Used (v2) | Implementation basis, not verified on a physical device |
