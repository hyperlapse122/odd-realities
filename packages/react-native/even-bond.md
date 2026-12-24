# even-bond

The SDK exposes Android OS SMP bond control through `evenBond`.

## API

- `bondState(address)` returns the OS bond state for an Android Bluetooth MAC address.
- `ensureBond(address, timeoutMs)` requests bonding when needed and waits for `BOND_BONDED` or the timeout while watching `BluetoothDevice.ACTION_BOND_STATE_CHANGED`. The receiver is always unregistered on success, timeout, failure, or module destruction.
- `unbond(address)` calls the target device's OS `removeBond` through reflection. It removes only that address's bond and never toggles global Bluetooth state or restores G2 state.

All Android methods check the runtime `BLUETOOTH_CONNECT` permission on Android 12+ and return structured failures for missing permission, missing adapter, invalid address, timeout, and receiver errors.

## iOS

iOS has no public OS bond API, and CoreBluetooth peripheral identifiers are app-scoped UUIDs, not MAC addresses. The module is Android-only and the TypeScript wrapper returns an explicit `unsupported_platform` result on iOS without storing or treating a UUID as a bond.

## Ownership

This module owns OS bond operations only. App-level bond/ownership state (which device the session considers paired, active, or removed) stays in session state and is not persisted or mirrored here.

## Evidence limits

TypeScript tests use a fake manager and fake bond operations, and native compilation proves the module builds. No physical G2 or R1 radio, pairing prompt, or OS bond was exercised.
