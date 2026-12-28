# Raw-GATT WebSocket bridge

The bridge is the Rust crate `even-emulator-bridge`. It exposes one emulator session as a raw-GATT
WebSocket server. The phone client and the emulator use the same raw frame codecs; the bridge does
not expose `g2_message`, `r1_send`, HTTP helpers, or snapshot mutation. Three front ends run it:

- `even-emu bridge` (the CLI subcommand), and `pnpm --dir apps/emulator gatt-bridge`, which runs it.
- `startGattBridge` in `apps/emulator/src/gatt-bridge.ts`, which runs the same bridge in-process
  over an `Emulator` through the Node addon.
- A host process (the GPUI workbench) that links the crate and calls `Bridge::start`.

```bash
pnpm --dir apps/emulator build:native
pnpm --dir apps/emulator gatt-bridge --seed 7
# {"url":"ws://127.0.0.1:47811/","token":"<per-run token>","pairingCode":"RP6YKHXW","port":47811,"bind":"loopback","emulator":{...}}
apps/emulator/native/even-emu bridge --lan
# adds "lanUrls":["ws://192.168.1.20:47811/"] and "mdns":{"type":"_even-emu._tcp.local.","instance":"Even Emulator (<host>)"}
```

The default port is 47811. When it is taken the bridge falls back to a free port; `--port 0`
always picks a free port. An explicit `--port` that is taken fails to start. A port counts as
taken when anything answers at it on `127.0.0.1` or, with `--lan`, on any of the host's
non-loopback, non-link-local addresses. So two bridges, or a bridge and another program bound to
one LAN address, never share a port, even where SO_REUSEADDR would let them (macOS and the BSDs). The startup line and
DNS-SD report the port actually used.

## Network and authentication

- Bind modes: loopback (default) binds `127.0.0.1` and refuses sockets from anywhere else with
  HTTP 403. `--lan` (`lan: true` in Node) binds `0.0.0.0`, plus `::` when the host has IPv6.
- Credentials: `Authorization: Bearer <secret>` or `?token=<secret>`. Each one present must match
  and at least one must be present, or the upgrade fails with HTTP 401. The secret is the per-run
  token (`--token` fixes it) or its pairing code.
- Pairing code: 8 Crockford base32 characters, the first 40 bits of SHA-256 of the token. Matching
  ignores case and `-`, and reads `O` as `0` and `I`/`L` as `1`, so a person can type it.
- Lockout: 5 failed attempts from one address lock it out for 60 s (HTTP 429 with
  `Retry-After: 60`, even with the right secret). Each IPv4 or IPv6 address counts on its own, so
  one phone with a stale code never locks out another phone on the same network. A successful
  upgrade clears the address's count and marks it paired for the rest of the run. 100 failures
  from all addresses within 60 s lock out every address that has not paired until that minute
  ends. This caps guessing the 40-bit code at 100 tries a minute however many addresses an
  attacker uses, while a phone that already paired keeps reconnecting. The full token from a
  loopback address skips the lockout, because every local client shares 127.0.0.1 and the token
  cannot be guessed; the pairing code from loopback is limited like any other.
- A request without an `Upgrade` header gets HTTP 426. A malformed WebSocket handshake gets 400.
  The request head must arrive within 10 s. At most 64 loopback sockets and 64 LAN sockets may be
  in that state at once, in separate pools so LAN hosts cannot hold local clients out, and one
  LAN address may hold at most 8 of its pool. Sockets past a limit are closed on accept.
  Messages are text JSON of at most 64 KiB.
- Keepalive: the bridge pings every 15 s and drops a client that sends nothing, pongs included,
  for 45 s. It also drops a client with 4,096 messages waiting to be sent, since that client has
  stopped reading.

## DNS-SD

While serving in LAN mode the bridge advertises `_even-emu._tcp` in `local.` with the instance name
`Even Emulator (<hostname>)` on its actual port. The TXT record never carries the token or code:

| Key | Value |
|---|---|
| `v` | `1` |
| `path` | `/` |
| `backend` | the emulator backend, `renode` |
| `fw` | `1` when the backend executes firmware, else `0` |
| `peers` | `g2_r,g2_l,r1` |
| `auth` | `code` |

Checked on macOS with `dns-sd -B _even-emu._tcp` and `dns-sd -L "Even Emulator (<host>)" _even-emu._tcp`.
A responder failure is printed to stderr and does not stop the bridge; clients can still connect by address.

## Clock and embedding

`Clock::Bridge { interval, step_ms }` (the CLI and Node default: every 10 ms, advance 10 ms) has
the bridge advance the session itself. `Clock::Host` (`clock: 'host'` in Node) leaves time to a
host that already runs it: the host advances the session and calls `Bridge::service()` (Node
`bridge.service()`), which delivers new `wire_out` events as notifications, follows R1 mode
changes, and runs queued writes. A pass runs up to eight writes and waits 4 ms for each next
one, so a client that writes one frame per response keeps its pace while the firmware runs. The
bridge never stops the session; its owner does. In Node,
`close()` stops the bridge and then closes the emulator, as before.

### Device time

Firmware on an emulator runs slower than on a device, and how much slower depends on what else the
host does. A client that waits on its own clock therefore gives up early on a busy host. It can
follow the devices' clock instead:

- The bridge counts device time from 0. The count never goes back, also when an emulator resets.
- `wait_clock { untilMs }` answers `{ timeMs }` once the devices have run to `untilMs`, after every
  notification they sent until then. A client that keeps one outstanding turns the answers into
  timers. The app does this in `packages/react-native/src/session/device-clock.ts`.
- An older bridge answers `UNKNOWN_COMMAND`, and the client stays on its own clock.

A test harness can also drive the clock. After `Bridge::drive_clock(Some(until_ms))` (Node
`bridge.driveClock(untilMs)`, the workbench's matrix operation `clock`) the devices stop at
`until_ms`, and at the `untilMs` of each client that uses `wait_clock`. They continue once the
harness and every such client have moved on, so a slow harness or phone sees the same run as a fast
one. `None` (`null` in Node) lets the devices run freely. The call returns the time reached. A host
that owns the clock advances at most `Bridge::clock_allowance_ms()` per step.

## Evidence

Pass `--evidence-file <path>` to have the CLI write a read-only JSON document every 250 ms and once
more on SIGINT, SIGTERM or SIGHUP before the bridge closes. The handlers are in place before the
startup line is printed. A second signal within 1 s of the first is
ignored, since one Ctrl-C reaches the bridge both from the terminal and from `gatt-bridge.mjs`; a
later one exits at once with status 130. The document holds `url`, `port`, `emulator`, `status`, `snapshot`,
`lastEventSeq`, `events` (the first 5,000), and `commands`. It excludes the token and pairing code
and never mutates emulator state; the phone app still talks only raw GATT over the WebSocket. In
Node, `bridge.evidence()` returns the same shape.

## Shared transport contract

`@hyperlapse122/odd-realities-protocol/transport` (`packages/protocol/src/transport/index.ts`) is the pure
shared contract for the app and bridge. It contains the peer ids, full GATT UUID mapping,
advertisement/connection/message schemas, canonical base64, numeric bounds, and runtime
guards (`parseClientMessage`, `parseServerMessage`) that validate every message in both
directions. There is no app or React Native dependency.

Peers and deterministic scan inventory:

| Peer | Name | Address | Services |
|---|---|---|---|
| `g2_r` | `Even G2_S21_R_0201` | `02:45:76:00:02:01` | G2 control `5450` write `5401`, notify `5402`; file `7450` write `7401`, notify `7402`; OTA data `1001` write `0001`, notify `0002` |
| `g2_l` | `Even G2_S21_L_0201` | `02:45:76:00:02:02` | G2 control `5450`, render notify `6450/6402`, file `7450`, OTA data `1001` |
| `r1` (application) | `EVEN R1_000101` | `02:45:76:00:01:01` | R1 main `BAE80001` write `BAE80012`, notify `BAE80013`; DFU `FE59` buttonless `8EC90003` only |
| `r1` (bootloader) | `EVEN R1_000101` | `02:45:76:00:01:01` | DFU `FE59` control `8EC90001`, packet `8EC90002` only |

R1 services depend on its mode, as on hardware. A buttonless `ENTER_BOOTLOADER` (`0x01`) write is
indicated as `20 01 01`, then every R1 connection closes with reason `peer_disconnected`; the next
connect, advertisement and discovery show the bootloader set. When the bootloader executes the
last data object the ring reboots: R1 connections close again and the application set returns.
The bridge follows the emulator's `dfu_mode`/`reboot` events. A G2 firmware restart closes both
lens connections with `peer_disconnected` as well, and the ring stays connected. So does a reset of
the Bluetooth controller by that firmware, which the emulator reports as `phone_link_down`.

The bridge tells the firmware when a client closes a connection, replaces it or drops its socket, so
the glasses and the ring stop what depends on the phone, as on hardware. A lens that hears nothing
of it stays in an update that the phone abandoned, and both lenses then leave commands unanswered.
Closing one lens connection ends that lens's link; closing the last one ends both. The ring's
bootloader is not told.

Names classify as G2 right, G2 left, and R1; the G2 pair shares a classifier pair key. All
addresses are stable and locally administered. Advertisements and connection responses carry
`emulator: { backend, executesFirmware }`.

Client commands (`requestId` required, validated as a safe identifier or non-negative safe
integer; `id` is accepted as an input alias):

- `scan_start`, `scan_stop`
- `connect { peer }`
- `disconnect { connectionId }`
- `subscribe { connectionId, characteristic, enable }` (CCCD enable/disable)
- `read { connectionId, characteristic }` returns `{ connectionId, characteristic, data }`
  with canonical base64 data. The GAP Device Name returns the advertised name as UTF-8.
  Characteristics without read permission return `CHARACTERISTIC_NOT_READABLE`.
- `write { connectionId, characteristic, data, withResponse }` (`data` is canonical base64)
- `request_mtu { connectionId, mtu }` (`23..517`, default 23)
- `wait_clock { untilMs }`, see [Device time](#device-time). `commands()` does not list it.

Server messages:

- `response { command, requestId, result }` matching the command above
- `error { requestId, code, message }` with a code from `GATT_ERROR_CODES`
- `advertisement { advertisement }` emitted after `scan_start`
- `notification { connectionId, peer, generation, service, characteristic, data, length, seq, timeMs }`
  with full raw bytes in base64, full service/characteristic UUIDs, and the emulator event `seq`
- `disconnected { connectionId, peer, generation, reason }`

Wrong write mode is explicit (`WRITE_TYPE_NOT_SUPPORTED`). For example, G2 control writes are
write-without-response only, DFU control and buttonless are write-with-response only, and DFU
packet is write-without-response only. Writes are checked against ATT `MTU - 3` (`MTU_EXCEEDED`),
then queued per connection with a bounded FIFO (`QUEUE_OVERFLOW`). Each connection has its own
generation; disconnect, replacement, or socket close invalidates queued writes and old
connection ids (`STALE_CONNECTION`).

## Raw path behavior

- Writes route the decoded base64 bytes unchanged to native `send_wire` (`b64:<same base64>`)
  on the peer's wire channel: G2 control `g2_r`/`g2_l`, G2 file `g2_r_file`/`g2_l_file`, G2 OTA data `g2_r_ota`/`g2_l_ota`,
  R1 main `r1`, DFU full characteristic UUID. A characteristic the connection's discovery did
  not return is `CHARACTERISTIC_NOT_AVAILABLE`.
- The [dual Renode bridge](renode-g2.md#dual-ota-bridge) exposes service `1001`
  on both lenses. The app uses the discovered characteristics to determine OTA
  support. When the connection advertises `otaBlock: true`, a write without
  response to `0001` may include `otaBlock: true` and the concatenated frames
  of one block (control followed by data). The bridge checks the frame sequence,
  CRC and per-frame MTU before queueing one request. Firmware receives individual
  ATT writes in order. The write response counts all frame bytes. The firmware
  ACK still determines whether the block succeeded. Older bridges receive
  individual writes.
- Notifications come only from `kind: wire_out` events in the emulator's single event log.
  `send_wire.outgoing` is ignored. Only wire-out events after the connection's start sequence
  and after the matching CCCD `subscribe` are delivered. Event polling drains every page in
  sequence order (no skipped pages) and is driven by a fixed small pump that also advances the
  emulator logical clock.
- By default, notifications arrive whole even when they exceed the negotiated MTU. With
  `--strict-notification-mtu` (CLI), `strictNotificationMtu: true` (Node), or
  `BridgeConfig::strict_notification_mtu` (Rust), the bridge drops notifications larger than
  the connection's ATT `MTU - 3` limit. The original event stays in the emulator event log.
- Event drains and queued writes run one service pass at a time, so the session sees writes in
  the order clients sent them. They call the session without holding the bridge's state lock, so
  other commands answer while a write runs the firmware. A write whose connection closes while it
  runs fails with `CONNECTION_CLOSED`, like a queued one. `close()` stops the pump and
  DNS-SD, fails queued writes, sends `disconnected` with `bridge_closed`, closes every socket
  with 1001 and stops listening.
- `commands()` (also `evidence().commands`) lists the received client commands other than
  `write`, recorded before they are handled, oldest first and at most 5,000: a running index,
  type, peer, subscribed characteristic and whether the subscribe enabled it, and the emulator
  event sequence when the command arrived. Writes are already `wire_in` events. The
  example app's action matrix uses it to assert scans, connects and disconnects.

## Proven raw paths and limits

`cargo test -p even-emulator-bridge` runs against the firmware on Renode. It covers write order,
connection events and notification MTU, and the network edge: HTTP 426/401/429, the pairing code,
the per-address lockout, the paired-address and loopback token exemptions, the per-address
pending-handshake limit, a second bridge or a LAN-address listener refused on a taken port,
`Clock::Host` holding writes until `service()`, LAN mode answering on every reported address,
and the DNS-SD TXT record.

The bridge accepts any emulator session over the `send_wire` and `wire_out` event contract. The
connection metadata reports the backend and the `executesFirmware` flag.

Known limits:

- The R1 firmware answers only the firmware CRC-32C frame variant and ignores frames with the
  app IEEE CRC-32 variant. It answers nothing before `pairAuth`. The bridge preserves raw bytes
  unchanged.
- Service discovery is delivered in the `connect` response and shared contract table; there is
  no separate GATT service-discovery request. `subscribe` directly represents the CCCD write.
- Writes are executed on the pump tick (or the host's `service()` call), so even
  write-without-response requests receive their WebSocket response once `send_wire` completes.
