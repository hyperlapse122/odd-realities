# even-adb-bridge

Android-only Expo module for the ADB BLE bridge. It owns the localhost socket and the adb broadcast receiver. The bridge commands run in TypeScript (`src/features/tools/adb-bridge.ts`) against the app session, with the request, reply, error-code and `traffic` event shapes of the Kotlin example's `AdbBleBridge`. The protocol is documented in `knowledge/docs/protocols/adb-ble-bridge.md`.

## Native side

- `AdbBleBridgeServer` binds `127.0.0.1:<port>` only and reads one JSON request per line. Each non-blank line goes to JS as an `onRequest` event with its client id. JS answers through `send(clientId, line)` and streams traffic through `broadcast(line)`. Each client has its own writer thread.
- `onState` reports `{ running, port, clients, error }` after a start, a bind failure, a client connecting or leaving, and a stop.
- Limits: at most 4 clients at once; a fifth gets `{"id":null,"ok":false,"code":"too_many_clients",...}` and is closed. A request line longer than 65536 chars gets `line_too_long` the same way and its client is closed. Each client queues at most 512 traffic lines; when a client reads too slowly the oldest queued traffic line is dropped. Replies are never dropped.
- A JS reload destroys the module and stops the bridge. Start it again after the reload.
- `BleBridgeControlReceiver` keeps the Kotlin action names. It requires `android.permission.DUMP`, which `adb shell` holds and other apps do not. It ignores the broadcast when the app's JS runtime is not running, because no code would answer the requests.

## Usage

Open the app, connect G2 or R1 from the app, then:

```bash
adb shell am broadcast \
  -n com.oddrealities.example/expo.modules.evenadbbridge.BleBridgeControlReceiver \
  -a com.even.kotlin.DEBUG_BLE_BRIDGE_START --ei port 8765
adb forward tcp:8765 tcp:8765
python3 knowledge/tools/adb_ble_bridge.py status

adb shell am broadcast \
  -n com.oddrealities.example/expo.modules.evenadbbridge.BleBridgeControlReceiver \
  -a com.even.kotlin.DEBUG_BLE_BRIDGE_STOP
```

The Tools tab's Start bridge and Stop bridge buttons do the same. The host script's `start` and `stop` subcommands hard-code the Kotlin app's component name, so use the broadcasts above for this app.

## Differences from the Kotlin bridge

- `status.adapterEnabled` and `status.permissionsGranted` are `null`, because the session does not watch the OS adapter or permission state.
- A `traffic` event's `summary` is the Kotlin protocol summary, decoded from the frame alone. Kotlin knows the call site, so a write the bridge `send` command made reads `bridge raw <n>B` there; here it reads as the frame decodes, or `raw <n>B` (G2) and `ring <n>B` (R1) when it does not decode.
- `connections[].ready` is the session link's ready state, and `connected` is the GATT connection state. Kotlin sets both from one GATT ready flag.

## iOS

iOS has no adb. The wrapper in `index.ts` returns `unsupported_platform` from `start` and never calls native code.
