# even-notifications

Small Android-only Expo module that owns only the OS notification capability. It does not own product state, filtering, duplicate handling, notification file JSON, or the G2 EFS protocol; those stay in TypeScript.

## API

- `getStatus()` reports whether notification access and Android 13+ `POST_NOTIFICATIONS` permission are granted.
- `openAccessSettings()` opens `ACTION_NOTIFICATION_LISTENER_SETTINGS` and returns a structured result when the activity or intent cannot be launched.
- `requestPermission()` requests `POST_NOTIFICATIONS` on Android 13+ when an activity is available.
- `getInterruptionFilter()` returns the current OS interruption filter (DND policy), or `null` when unavailable.
- `drainEvents()` returns and removes queued raw posted/removed notification events in sequence order.
- `ackEvents(throughSequence)` removes queued events through that sequence. Each event is both emitted live and queued, so JS acks what it handled live; otherwise a later drain would return it again.
- `setCaptureEnabled(enabled)` gates the bounded capture queue.
- `subscribe(listener)` emits normalized raw captured events while JS is running.

`EvenNotificationListenerService` is declared with `BIND_NOTIFICATION_LISTENER_SERVICE` and extracts only visible posted/removed notification fields. `POST_NOTIFICATIONS` is declared in the module manifest.

## Boundaries and limits

This module does not send anything to G2 and does not run a background forwarding service. The listener can buffer a bounded number of raw captured events in process memory for JS to drain, but there is no guarantee of delivery after the process dies or while the JS runtime is suspended. Product filtering, ignored packages, DND decisions, duplicates, notification IDs, whitelist JSON, and EFS transfer/CRC lifecycle stay in `src/features/tools`.

## iOS

iOS has no public API to read other apps' notifications. The module is Android-only and the TypeScript wrapper in `index.ts` returns explicit `unsupported_platform` results on iOS without reporting notification access.

## Evidence limits

The wrapper is covered by deterministic TypeScript tests with a fake native module and missing-module path. A native Android build and physical-device notification access flow were not run in this slice, so no runtime permission/dialog or background behavior is claimed.
