# ADB BLE bridge (app connection sharing / packet and protocol debugging)

Related documents: [Communication protocol](communication.md), [Rebuild guide](../implementation/rebuild-guide.md), [Testing and verification](../operations/testing-and-verification.md). The implementation basis is `examples/android/`, and the host CLI is `knowledge/tools/adb_ble_bridge.py` at the repository root.

During debugging, this feature lets the **PC share the G2 R/L and R1 GATT connections that the app has already established**, observe `TX/RX` traffic in real time, and send raw bytes over the app's connections. The bridge does not create a separate `BluetoothGatt` session, so it does not conflict with the app's normal connections.

- Implementation example: `examples/android/app/src/main/java/com/even/kotlin/debug/`
  - `AdbBleBridge.kt`: `127.0.0.1` JSON-lines TCP server, `traffic` event broadcast, shared host interface
  - `MiniJson.kt`: dependency-free JSON parser/serializer
  - `BleBridgeControlReceiver.kt`: adb broadcast start/stop
- Host tool: `knowledge/tools/adb_ble_bridge.py` (repository root, Python 3 standard library; moved from the identical script in the example app)
- UI: **Tools tab → ADB BLE bridge (debug)** card (switch, shared connection status, port, client count, errors, example commands)
- Sharing owner: `EvenBleController` (`examples/android/app/src/main/java/com/even/kotlin/ble/EvenBleController.kt`)
  - `bridgeSnapshot()`, `bridgeConnections()`, `bridgeLogs()`, `bridgeSendRaw()`
  - `emitBridgeTraffic()`: called at every TX/RX point in the app

> Key point: **connect G2/R1 in the app first**, then turn on the bridge. The connections shown by the bridge are the app's live GATT clients (`g2Client`, `g2LeftClient`, `ringClient`); if the connection is released in the app, it also disappears from the bridge list.

## 1. Prerequisites

1. Launch the app and grant Bluetooth permissions (Android 12+: `BLUETOOTH_SCAN`/`BLUETOOTH_CONNECT`; Android 11 and below: `ACCESS_FINE_LOCATION`).
2. Turn Bluetooth on.
3. Connect G2 R (and G2 L, R1 if needed) in the app UI. The bridge itself can be turned on before connecting, but there is no shared connection, so `connections` is empty.
4. Connect the phone to the PC over adb. Use a physical phone (emulators have no BLE radio).

The bridge uses the app manifest's `INTERNET` permission to bind a localhost socket, but does not communicate over external networks.

## 2. Start and stop

### From the UI

Tools tab → **ADB BLE bridge (debug)** → turn ON the `Share app connections to debug packets` switch. Default port `8765`.

### adb broadcast (without UI)

```bash
adb shell am broadcast \
  -n com.even.kotlin/.debug.BleBridgeControlReceiver \
  -a com.even.kotlin.DEBUG_BLE_BRIDGE_START \
  --ei port 8765

adb shell am broadcast \
  -n com.even.kotlin/.debug.BleBridgeControlReceiver \
  -a com.even.kotlin.DEBUG_BLE_BRIDGE_STOP
```

### Forwarding and checks

```bash
adb forward tcp:8765 tcp:8765
python3 knowledge/tools/adb_ble_bridge.py ping
python3 knowledge/tools/adb_ble_bridge.py status
python3 knowledge/tools/adb_ble_bridge.py connections
```

Convenience commands:

```bash
python3 knowledge/tools/adb_ble_bridge.py start    # start broadcast + adb forward
python3 knowledge/tools/adb_ble_bridge.py forward  # adb forward only
python3 knowledge/tools/adb_ble_bridge.py stop     # stop broadcast
```

The global options `--host` (default `127.0.0.1`) and `--port` (default `8765`) can be used before or after the subcommand. Example: `--port 9000 start`, `start --port 9000`.

## 3. Protocol

- TCP `127.0.0.1:<port>` only. One JSON object per line (UTF-8 + `\n`).
- Request: `{"id": 1, "cmd": "connections"}`
- Response: `{"id": 1, "ok": true, "result": ...}` or `{"id": 1, "ok": false, "code": "...", "error": "..."}`
- Event (no request id): `{"event": "traffic", ...}`
- Multiple clients can connect at the same time. `traffic` events are broadcast in real time to all connected clients (traffic before connection is not delivered; query past records with `logs`).
- Socket writes are handled through a per-client writer thread queue, so they do not block the app's main thread.

### 3.1 Commands

| `cmd` | Arguments | Response `result` | Description |
|---|---|---|---|
| `ping` | none | `"pong"` | Connection check |
| `status` | none | `running, port, clients, adapterPresent, adapterEnabled, permissionsGranted, scanning, g2{}, r1{}, connections[]` | Snapshot of adapter, permissions, app state, and shared connections |
| `connections` | none | `connections[]` | List of shared GATT connections currently held by the app |
| `logs` | `limit` (1..300, default 50) | `logs[]` | Recent app protocol logs (newest first, up to 300) |
| `send` | `role` (required), `data` (hex, required) | `ok, role, address, service, characteristic, written` | Write raw bytes over the app's existing connection |

The role can be specified with one of the `role`/`target`/`channel` keys. `send` uses `role`.

### 3.2 Shared connections (`connections[]`)

| role | Aliases | GATT target | writeUuid | notifyUuid | rawNotifyUuid |
|---|---|---|---|---|---|
| `g2` | `g2_r`, `g2r`, `right` | G2 right (R) command channel (`g2Client`) | `00002760-08c2-11e1-9073-0e8ac72e5401` | `…5402` | none |
| `g2_left` | `g2_l`, `g2l`, `left` | G2 left (L) auxiliary connection (`g2LeftClient`) | `…5401` | `…5402` | `00002760-08c2-11e1-9073-0e8ac72e6402` (6450 render service) |
| `r1` | `ring` | R1 ring (`ringClient`) | `bae80012-4f05-4503-8e65-3af1f7329d1f` | `bae80013-4f05-4503-8e65-3af1f7329d1f` | none |

Fields of each entry:

```json
{
  "role": "g2",
  "aliases": ["g2", "g2_r", "g2r", "right"],
  "label": "G2 right (R) command channel",
  "address": "AA:BB:CC:DD:EE:FF",
  "name": "Even G2_S21_R_...",
  "ready": true,
  "connected": true,
  "stage": "ready",
  "mtu": 247,
  "serviceUuid": "00002760-08c2-11e1-9073-0e8ac72e5450",
  "writeUuid": "00002760-08c2-11e1-9073-0e8ac72e5401",
  "notifyUuid": "00002760-08c2-11e1-9073-0e8ac72e5402",
  "rawNotifyUuid": null
}
```

- `connected`/`ready` are based on the app's `BleGattClient.isReady`. While connecting, the entry appears in the list with `ready:false`.
- The app does not store a separate `name` for `g2_left`, so it is `null`.
- Disconnecting in the app removes the entry from the list.

### 3.3 `traffic` events

Every BLE write/notification exchanged by the app is broadcast in the following form.

```json
{
  "event": "traffic",
  "ts": 1765800000123,
  "direction": "tx",
  "role": "g2",
  "address": "AA:BB:CC:DD:EE:FF",
  "service": "00002760-08c2-11e1-9073-0e8ac72e5450",
  "characteristic": "00002760-08c2-11e1-9073-0e8ac72e5401",
  "len": 17,
  "data": "aa2101...",
  "summary": "svc=0x80 sync=12 pkt=1/1 len=7 syncBoth=true"
}
```

| Field | Description |
|---|---|
| `ts` | Phone epoch milliseconds |
| `direction` | `tx` (app to device) or `rx` (device to app) |
| `role` | `g2` / `g2_left` / `r1` |
| `address` | BLE address of the connection |
| `service`, `characteristic` | GATT service/characteristic UUID (string) |
| `len` | Byte count |
| `data` | Lowercase hex (no spaces) |
| `summary` | Protocol summary computed by the app. G2 AA frames use `svc/sync/pkt/flags/len/crc`, R1 uses `ring seq/flags/cmd/sub/payload`, G2 L mic uses `mic marker/seq/len`, and raw writes use `bridge raw N B`, etc. |

Collection points:

- **G2 TX**: every AA frame in `sendG2()` (settings/EvenHub/EvenAI/heartbeat/notifications, etc.) + console `g2SendRaw()` + bridge `send g2`.
- **G2 RX**: all notifications in `g2Listener.onGattNotification()` + original frames before reassembly.
- **G2 L RX**: 205B LC3 microphone packets in `g2LeftListener.onGattRawNotification()` (every packet) and notifications in `onGattNotification()`.
- **R1 TX**: all packets in `ringSend()` (pairAuth/config/timeSync/HRV/link/health) + console `ringSendRaw()` + bridge `send r1`.
- **R1 RX**: all packets in `handleRingNotification()` (including parse failures).

`traffic` provides both raw bytes and summaries separately from the app's normal logs. App logs (including parsed message summaries) can be queried with the `logs` command.

### 3.4 `send` and write serialization

- `send` **does not create a new GATT connection** and passes raw bytes to the app's existing `BleGattClient.write()`.
- To preserve ordering with the app, it acquires the mutex for that transport before sending.
  - `g2`: `g2SendMutex` (serializes with the app's G2 frame transmissions)
  - `g2_left`: `g2LeftSendMutex`
  - `r1`: `ringSendMutex` (serializes with the app's ring packets)
- All app/BLE writes are sent with `WRITE_TYPE_NO_RESPONSE` (G2 5401, R1 BAE80012). There is no `withResponse` option.
- The response is returned after `onCharacteristicWrite` completes. If the app `BleGattClient` 800ms write timeout is hit, that connection closes with an error and the bridge returns `write_failed`.
- On a successful `send`, `TX/BRIDGE` is added to the app log and a `traffic` TX event is also broadcast (no duplicate events).
- `send` sends raw bytes as-is, so the AA frame header/CRC or the R1 15B header must be constructed directly. It bypasses the app's protocol state (reassembly/sequence/authentication), so use it for debugging purposes only.

### 3.5 Error codes

| Code | Meaning |
|---|---|
| `parse_error` | JSON parse failure |
| `bad_request` | Request is not a JSON object or `cmd` is missing |
| `unknown_command` | Unsupported `cmd` |
| `missing_arg` | Required argument such as `role` is missing |
| `bad_hex` | `data` is not an even-length hex string |
| `empty_data` | Empty data |
| `unknown_role` | Role is not `g2`/`g2_left`/`r1` (or an alias) |
| `not_connected` | No app connection for that role |
| `not_ready` | A connection exists but GATT is not ready, or it was released while waiting for the mutex |
| `write_failed` | BLE write failure (including timeout/disconnection) |

## 4. Host CLI (`knowledge/tools/adb_ble_bridge.py`)

```bash
# status / shared connections
python3 knowledge/tools/adb_ble_bridge.py status
python3 knowledge/tools/adb_ble_bridge.py connections

# real-time traffic monitor (role/direction filter)
python3 knowledge/tools/adb_ble_bridge.py monitor
python3 knowledge/tools/adb_ble_bridge.py monitor --role g2 --direction rx
python3 knowledge/tools/adb_ble_bridge.py monitor --role r1 --duration 30

# recent app logs (protocol summary + hex)
python3 knowledge/tools/adb_ble_bridge.py logs --limit 50
python3 knowledge/tools/adb_ble_bridge.py logs --limit 20 --json

# raw write over app connection
python3 knowledge/tools/adb_ble_bridge.py send g2 aa2101...
python3 knowledge/tools/adb_ble_bridge.py send r1 00971953f964016401000000080d003f0101
python3 knowledge/tools/adb_ble_bridge.py send g2_left 00112233
```

Example `monitor` output:

```
[14:05:12.345] TX g2 17B  svc=0x80 sync=12 pkt=1/1 len=7 syncBoth=true
    aa2101...
[14:05:12.401] RX g2 14B  svc=0x80 sync=12 pkt=1/1 flags=0x1 len=4
    aa...
```

### G2 + R1 simultaneous debugging example

```bash
# 1. Connect G2 R (and L) and R1 in the app
# 2. Start the bridge + forwarding
python3 knowledge/tools/adb_ble_bridge.py start
# 3. Observe traffic (another terminal)
python3 knowledge/tools/adb_ble_bridge.py monitor --role g2
python3 knowledge/tools/adb_ble_bridge.py monitor --role r1
# 4. Perform settings changes/EvenHub/EvenAI/ring initialization etc. in the app UI and check packets
# 5. Inject raw bytes if needed
python3 knowledge/tools/adb_ble_bridge.py send g2 <AA-frame-hex>
# 6. Check protocol interpretation results in app logs
python3 knowledge/tools/adb_ble_bridge.py logs --limit 100
# 7. Stop
python3 knowledge/tools/adb_ble_bridge.py stop
```

Once the G2 L microphone stream is active, 205B packets flow continuously. They appear together in `monitor --role g2` and can be viewed separately with `--role g2_left`.

## 5. Constraints and notes

- **Sharing app connections**: The bridge uses the app's `g2Client`/`g2LeftClient`/`ringClient` directly. If the connection is released in the app or drops due to an error, the shared connection also disappears.
- **Raw write risk**: `send` does not go through the app state machine, so sending incorrect bytes can leave the device/session in an abnormal state. Be careful not to mix with app traffic during authentication/synchronization (the mutex serializes one frame at a time, but does not guarantee protocol ordering itself).
- **App process lifetime**: The bridge server runs inside the app process. It disappears if the app is force-stopped or removed from recents. Keep the screen on or keep the app alive.
- **Permissions**: The bridge socket requires the app's `INTERNET` permission to bind (included in the manifest). Bluetooth features use the permissions the app has already obtained.
- **Emulator**: BLE connections are not possible at all, so shared connections are empty. Use a physical phone.
- **Security**: Bound to `127.0.0.1` and used only with `adb forward`. Because `BleBridgeControlReceiver` is exported, turn off the bridge after use in environments where untrusted apps are installed.
- **Removal of standalone GATT commands**: The previous version's `scan_start`/`connect`/`services`/`read`/`write`/`subscribe` created a separate GATT session; they have now been replaced by the app connection sharing model. Perform connection/scanning in the app UI and use the bridge for observation, raw writes, and log queries.

## 6. Troubleshooting

| Symptom | Check |
|---|---|
| `ConnectionRefusedError` | Check whether the bridge switch/broadcast is on and `adb forward tcp:8765 tcp:8765` |
| `bridge closed the connection` | The bridge was stopped or the app process exited. Start again |
| `connections` is empty | Connect G2/R1 in the app UI first. While connecting, entries appear with `ready:false` |
| `send` → `not_ready` | G2/R1 GATT authentication/settings setup is not yet complete. Check `connections[].ready` in `status` |
| `send` → `write_failed` | BLE write timeout/disconnection. Check app state and reconnect |
| Traffic not visible | Check whether `monitor` is running and check other clients/filters (`--role`, `--direction`) |

## 7. Code summary

| File | Key points |
|---|---|
| `debug/AdbBleBridge.kt` | TCP server/client JSON-lines, `Host` interface (`snapshot/connections/logs/sendRaw`), `emitTraffic()`, `hasClients()`, `hexToBytes/bytesToHex` |
| `debug/MiniJson.kt` | `parse`/`stringify` |
| `debug/BleBridgeControlReceiver.kt` | `ACTION_START`/`ACTION_STOP`/`EXTRA_PORT` |
| `ble/EvenBleController.kt` | `startBleBridge`/`stopBleBridge`, `bridgeSnapshot`/`bridgeConnections`/`bridgeLogs`/`bridgeSendRaw`, call sites for `emitBridgeTraffic` (sendG2/g2SendRaw/g2Listener/g2LeftListener/ringSend/handleRingNotification), `g2LeftSendMutex` |
| `knowledge/tools/adb_ble_bridge.py` | Host CLI (`status/connections/send/logs/monitor/start/stop/forward`) |
