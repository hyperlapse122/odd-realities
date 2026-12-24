# even-discovery

Expo module that browses DNS-SD for one service type and reports each instance with its resolved host, port, and TXT record. The example browses `_even-emu._tcp` to find emulator bridges and validates their TXT records.

## Events

- `onFound` `{ id, host, port, txt }`: an instance resolved. `id` is the instance name. A re-resolved instance sends `onFound` again with the same `id`.
- `onLost` `{ id }`: a previously found instance left the network.
- `onReady` `{}`: the browse is running, so any earlier `onError` no longer holds.
- `onError` `{ message }`: the browse failed or is waiting, for example when iOS Local Network access is denied, or an instance could not be resolved.

`start(serviceType)` replaces any running browse; `stop()` ends it.

## Native side

- iOS: `NWBrowser` with `bonjourWithTXTRecord`. Each instance is resolved by a short TCP connection to the service endpoint, then cancelled, so the bridge sees one connection that sends nothing. The first attempt is restricted to IPv4; if it fails, one attempt on any address family follows, and a second failure is reported as `onError`. An IPv6 host keeps its `%scope` zone. `app.json` declares `NSBonjourServices` and `NSLocalNetworkUsageDescription`; without them iOS never shows the permission prompt and the browse waits.
- Android: `NsdManager.discoverServices` and `resolveService`, one resolution at a time, tracked across `stop()` so a new browse never starts a second one while an old one is in flight. An instance lost while queued or resolving is not reported. IPv4 addresses are preferred; an IPv6 host keeps its `%scope` zone. No permission is needed while the app targets an API level below 37, where `ACCESS_LOCAL_NETWORK` starts to apply.
