# Odd Realities for Lynx

Use a custom Lynx host on Android or iOS. The host supplies Bluetooth and
registers one OddBle module per runtime. Lynx Explorer alone cannot load it.

Install matching SDK and protocol versions from GitHub Packages after publication.
For an unreleased build, install both local archives described in the root README.

```sh
npm install @hyperlapse122/odd-realities-lynx@0.1.0-next.0 @hyperlapse122/odd-realities-protocol@0.1.0-next.0
```

On Android, include the package's android directory as a Gradle library, add
it to the app's dependencies and register the module after initializing Lynx.

```java
LynxEnv.inst().registerModule("OddBle", com.oddrealities.lynx.OddBleModule.class);
```

Use an Activity-backed LynxView for the permission dialog. Check the merged
manifest for scan and connect permissions on API 31+ and location on older
devices. On iOS add `pod 'OddBle', :path => '../node_modules/@hyperlapse122/odd-realities-lynx'`
to the host Podfile, register OddBle with the Lynx configuration and supply
NSBluetoothAlwaysUsageDescription. See the sample hosts for Lynx 4.3.0 setup.

Call the factory on the background thread from a ReactLynx effect or event.
Install an AbortController polyfill before creating a session if your runtime
lacks the web API. Keep one transport active per module and dispose it on unmount.

```ts
import { createLynxTransport } from '@hyperlapse122/odd-realities-lynx';
import { CompanionSession } from '@hyperlapse122/odd-realities-lynx/session';

const transport = await createLynxTransport(NativeModules.OddBle);
const session = new CompanionSession({ transport });
const unsubscribe = session.subscribe(() => console.log(session.getSnapshot().disposed));
// On teardown
unsubscribe();
await session.dispose();
```

The /transport, /session and /emulator entry points share their implementation
with the React Native package. The bridge sends binary values as base64 strings
inside JSON. While listeners are active, the background thread drains queued
events every 32 ms. A suspended runtime can delay delivery. No automatic
background reconnection is guaranteed. iOS manages pairing. The emulator needs
a host WebSocket or an injected webSocketFactory. The package has no LAN discovery
binding. Connect by URL and token.

[Example and platform instructions](https://github.com/hyperlapse122/odd-realities/tree/main/apps/example-lynx)

CoreBluetooth uses the same callback for reads and notifications. While a
characteristic is monitored on iOS, consume its notification stream. Direct
reads of that characteristic return an error to prevent ambiguous delivery.
