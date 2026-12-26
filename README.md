# Odd Realities

Odd Realities is an independent React Native and Lynx SDK for Even Realities G2 glasses
and the R1 ring. Use it to discover peripherals, open GATT links, exchange
frames and decode notifications. The BLE path needs no account or server.
The SDK is experimental. Hardware coverage varies by firmware.
This project supports interoperability research and is not affiliated with Even Realities.
No license to third-party materials is granted. Product names belong to their
owners and imply no endorsement.

See the [Even 2.5.1 compatibility matrix and migration guide](knowledge/docs/analysis/release-251.md) for verified files and hardware limits.

## Choose an adapter

| Capability | React Native | Lynx Android | Lynx iOS |
| --- | --- | --- | --- |
| Protocol, sessions, G2 and R1 control | Shared | Shared | Shared |
| BLE scan, connect, read, write, monitor, disconnect | BLE PLX | Android GATT | CoreBluetooth, unbuilt |
| Explicit bonding | Android | Android | System managed |
| Emulator WebSocket transport | Built in | OkHttp example host | URLSession example host |
| Local network discovery | Expo module | Android NSD | Bonjour, unbuilt |
| Example UI | Expo | Shared feature screens | Shared feature screens, unbuilt |
| Hardware verification for this change | Pending | Pending | Pending |

[React Native example](apps/example-react-native/README.md) ·
[Lynx example](apps/example-lynx/README.md) · [Lynx SDK](packages/lynx/README.md)

## Lynx quick start

The preview uses ReactLynx 0.130.2 and custom Lynx 4.3.0 hosts. From the
repository root, build the JavaScript bundle before compiling the host.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --dir apps/example-lynx build
(cd apps/example-lynx/android && ./gradlew :app:assembleDebug)
```

For iOS, follow the [XcodeGen and CocoaPods steps](apps/example-lynx/ios/README.md).
To use the SDK in another project, [register OddBle](packages/lynx/README.md).
Create the transport with `await createLynxTransport(NativeModules.OddBle)`
and pass it to `new CompanionSession({ transport })`. Use a single active
transport per Lynx runtime. No React Native or Expo installation is required.

For local installation, run the following after the root build. Install the
two resulting archives together with `npm install /path/to/protocol.tgz /path/to/lynx.tgz`,
substituting the filenames printed by pnpm.

```sh
mkdir -p artifacts
pnpm --dir packages/protocol pack --pack-destination "$PWD/artifacts"
pnpm --dir packages/lynx pack --pack-destination "$PWD/artifacts"
```

## React Native quick start

Use an Expo 59.0.7 development build with React Native 0.89.1, React 19.3.1
and Node 26. For GitHub Packages, use a personal access token (classic)
with read:packages and read access to both packages. Enter your GitHub
username and use the token as the password. Keep credentials out of Git.
Check the [releases](https://github.com/hyperlapse122/odd-realities/releases)
for availability before installing. The SDK packages have independent versions.
The command below installs the 0.1.0-next.0 preview. When choosing a newer React
Native package, install the protocol version listed in its peer dependencies.

```sh
npm login --scope=@hyperlapse122 --auth-type=legacy --registry=https://npm.pkg.github.com
npm install @hyperlapse122/odd-realities-protocol@0.1.0-next.0 @hyperlapse122/odd-realities-react-native@0.1.0-next.0 expo-modules-core@59.0.6 react-native-ble-plx@3.5.1
```

Add `react-native-ble-plx` to the Expo plugins array. In Android's manifest
declare BLUETOOTH_SCAN and BLUETOOTH_CONNECT for API 31+, plus BLUETOOTH,
BLUETOOTH_ADMIN and ACCESS_FINE_LOCATION for older devices. Check the merged
manifest after prebuild. On iOS supply an NSBluetoothAlwaysUsageDescription
that explains the purpose. For optional emulator discovery add
NSLocalNetworkUsageDescription and `_even-emu._tcp` in NSBonjourServices.
See the [example configuration](apps/example-react-native/app.json). Build a new native
app with `pnpm exec expo run:android` or `pnpm exec expo run:ios` on macOS.
Expo Go lacks these modules. Bare React Native requires Expo Modules and
autolinking. Tested versions and limitations are listed below.

## Connect a session

Start from a user action. Update your device picker from the immutable
snapshot and pass the selected device to `connect`. Keep the session alive
while using the devices. Call `close` on teardown.

```ts
import { createBlePlxTransport, type ScannedDevice } from '@hyperlapse122/odd-realities-react-native';
import { CompanionSession, type CompanionSnapshot } from '@hyperlapse122/odd-realities-react-native/session';

export function openSession(update: (snapshot: CompanionSnapshot) => void) {
  const session = new CompanionSession({ transport: createBlePlxTransport() });
  const unsubscribe = session.subscribe(() => update(session.getSnapshot()));
  return {
    async scan() {
      await session.refreshBluetoothAccess();
      if (session.getSnapshot().bluetooth.status === 'ready') session.startScan();
    },
    async connect(device: ScannedDevice) {
      if (device.role === 'unknown') throw new Error('Choose a G2 lens or R1');
      session.stopScan();
      await session.connectToDevice(device.role, device);
      return session.getSnapshot();
    },
    syncGlassesClock: () => session.sendG2TimeSync(),
    async close() {
      unsubscribe();
      await session.dispose();
    },
  };
}
```

Read `scan.devices` for selectable peripherals and `errorState` for failures.
Connect the desired G2 lenses separately. Check link readiness and the R1 pair
state before issuing commands. Call `syncGlassesClock()` only after G2 authentication and user consent. OS pairing may require a user prompt.

## Direct GATT access

Call this function from a user action. Pass the role you intend to connect
to and cancel the controller when leaving the screen. Break out of the scan
before connecting so low-latency discovery stops while you use the link.
Only use devices you own.

```ts
import { createBlePlxTransport as createTransport, type ScannedDevice as Device, type GattConnection } from '@hyperlapse122/odd-realities-react-native';

export async function visit(role: 'g2_l' | 'g2_r' | 'r1', signal: AbortSignal,
  use: (link: GattConnection) => Promise<void>) {
  const ble = createTransport();
  try {
    const access = await ble.checkAccess(signal);
    if (!access.ok) throw new Error(access.error.message);
    let target: Device | undefined;
    for await (const device of ble.scan(signal)) {
      if (device.role !== role) continue;
      target = device;
      break;
    }
    if (!target || signal.aborted) return;
    const result = await ble.connect(target, signal);
    if (!result.ok) throw new Error(result.error.message);
    try {
      await use(result.value);
    } finally {
      await result.value.disconnect();
    }
  } finally {
    await ble.dispose();
  }
}
```

A GATT connection alone does not authenticate a session. See the
[session implementation](packages/shared/session) for G2 left/right
coordination and R1 pairing. No physical-device compatibility is claimed
for this release. Check the [version matrix](knowledge/compatibility.json)
before testing a particular firmware.

The current SDK firmware pins cover G2 2.5.1.12 and R1 2.5.1.0007.
R1 2.5.0.0005 remains available through `R1DfuProto.PREVIOUS`. The
[release review](knowledge/docs/analysis/release-251.md) records source hashes,
version support and verification limits.

## Guides

- [React Native API and native bindings](packages/react-native/README.md)
- [Protocol API](packages/protocol/README.md) and [wire specifications](knowledge/docs/protocols/README.md)
- [Architecture](packages/README.md) and [integration example](apps/example-react-native/README.md)
- [Emulator setup and firmware prerequisites](apps/emulator/README.md)
- [Development and testing](CONTRIBUTING.md) and [maintenance](docs/maintenance.md)
- [Protocol changelog](packages/protocol/CHANGELOG.md) and [React Native changelog](packages/react-native/CHANGELOG.md)
- [Security](SECURITY.md), [third-party notices](THIRD_PARTY_NOTICES.md)

## Development without devices

Run `pnpm build`, then `pnpm --dir packages/lynx test` for the bridge
contract and `bash scripts/lynx-consumer.sh` for an isolated archive install.
With the [emulator prerequisites](apps/emulator/README.md) in place, run
`cargo build --locked -p even-emulator-cli` and `node scripts/compare-adapters.mjs`.
This connects both adapters to separate seeded emulator sessions and compares
their GATT inventories and negotiated MTUs. It does not exercise native radios.


Run `pnpm install --frozen-lockfile`, `pnpm build` and
`cargo test --locked -p even-emulator-core -p even-emulator-bridge --lib`
from the repository root. These tests need no firmware. See the emulator
guide above for optional runtime inputs and the bridge.

## License

[Apache-2.0](LICENSE) covers original code, examples and machine interfaces.
[CC BY 4.0](LICENSE-DOCS) covers original prose. See [NOTICE](NOTICE) for attribution.

### Bare React Native

For a Community CLI project, configure Expo Modules before installing the SDK.
Use Expo 59.0.7, React Native 0.89.1 and expo-modules-core 59.0.6 together.
Expo 58's Android toolchain cannot load the compiler plugin required by
expo-modules-core 59. Install pods again on iOS.
The React Native adapter requires Expo Modules. For a host without Expo, install only
the protocol package and supply your own transport.
