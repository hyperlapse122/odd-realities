# @hyperlapse122/odd-realities-react-native

Experimental BLE and Expo bindings for G2 and R1. Install the matching
@hyperlapse122/odd-realities-protocol archive and all peers in package.json. Configure the
react-native-ble-plx plugin, grant Bluetooth access and rebuild the native app.
The repository README includes a complete connection example.

## API

- `createBlePlxTransport(config?)` creates a manager. Share it across links.
  Call `checkAccess(signal)` before scanning. Android requests runtime permissions.
  iOS waits for Bluetooth access. A denied request or disabled adapter needs user action.
- Iterate `scan(signal)` with `for await`. Results contain id, role, name,
  address and RSSI. Stop by breaking or aborting. Scanning can throw
  `BleTransportError` with code and retryable fields. Only one scan can run per transport.
  A concurrent scan throws a retryable `scan_in_progress` error. If you abort
  and immediately restart, the new scan waits for native cleanup. If the
  wait times out, retry after the native stop finishes or recreate the
  transport. Aborting the restart cancels the wait.
- `connect(device, signal)` returns an Outcome. Narrow on `ok` to access
  `value` or `error` (code, message, retryable and optional cause).
  Inspect link capabilities, generation and MTU. Use `BLE_PLX_UUIDS` for identifiers.
  Register `onNotification` before `subscribe`. Read and write Uint8Array values.
  Unregister listeners, disconnect each link and dispose the manager on shutdown.
- `connectFirmware` checks a firmware service profile. It provides no guarantee
  of update safety. This release has no validated end-to-end upgrade flow.
- `evenBond` provides [Android bond operations](even-bond.md). iOS reports
  unsupported_platform. `evenDiscovery.browse(serviceType, listener)` returns
  a stop function for [DNS-SD discovery](even-discovery.md) on both platforms.
- The `/transport` entry point exposes the injectable BLE adapter, error types,
  protocol profiles and portable wrappers for tests. It loads no native runtime.
  Other paths are internal. Declarations in dist describe the full signatures.

## Integration failures

If a binding is missing, check Expo autolinking for the package, reinstall pods
on iOS and rebuild. A JavaScript reload cannot register a new native module.
For empty scans, check Bluetooth state, OS permission and advertising mode.
Do not assume that an iOS peripheral UUID is a Bluetooth MAC address.

## Session API

Import `CompanionSession` from `@hyperlapse122/odd-realities-react-native/session`.
Pass `{ transport: createBlePlxTransport() }` to its constructor. Use one
session to coordinate both G2 lenses and R1. Its immutable `getSnapshot()`
and `subscribe(listener)` work with React's useSyncExternalStore. A listener
receives no argument and returns control to the session synchronously.
Call the unsubscribe function when a view detaches.

Call `refreshBluetoothAccess()`, check `bluetooth.status`, then `startScan()`.
Use `scan.devices` for selection. Call `stopScan()` and
`connectToDevice(role, device)` for each selected peripheral. Connection
operations publish state, including errors. A resolved promise alone does
not confirm authentication. Inspect the link and `errorState` in the snapshot.
Use `retry(role)`, `disconnect(role)` and finally `dispose()`. Disposal owns
transport teardown. Treat raw traffic from `observeTraffic` as sensitive.

The portable session entry also exports experimental feature-owner and test
helpers. Prefer the session methods above. Application screens, audio playback,
firmware fetching and the emulator socket adapter stay outside this package.

The `/emulator` entry point exports `EmulatorGattTransport`. Supply the
bridge URL and token at runtime and pass the transport to CompanionSession.
The same entry point is available from the Lynx adapter.
