# Lynx example

Home, Talk, Library and Gear follow the [React Native example](../example-react-native/README.md).
The two apps share the feature controllers, connection flow, settings, tools,
console and all 12 Library sections. The Lynx host supplies input controls,
file storage, microphone capture, LC3 decoding, gallery selection, local
network discovery and WebSockets. Notification capture and the ADB bridge
are Android-only. Talk uses the offline demo provider. To use local AI and speech, follow the [host server instructions](../example-react-native/README.md#local-ai-and-speech-on-an-emulator)
and build with `EVEN_LOCAL_INFERENCE=host pnpm --dir apps/example-lynx build`.
Rebuild the native host to embed that bundle. The host sends questions and
speech to loopback port 17865. Cancelling ignores late responses but does
not stop an in-flight native request. The on-device Apple provider remains
specific to the React Native example.

The build runs `prepare-shared.mjs` to compile the reachable example modules
against ReactLynx, Lynx controls and the public Lynx adapter. Edit the source
in the React Native example and restart the Lynx build after shared changes.
Generated files under `src/shared` are ignored. The installed SDK contains no
example code. The background runtime loads the session after the first render.
The example imports URL and indexing polyfills for PrimJS.

The type check runs TypeScript 7 (`tsc`). The `typescript` alias provides the
TypeScript 6 compiler API for `prepare-shared.mjs` and satisfies Rspeedy’s peer dependency.

The emulator target uses the shared WebSocket transport. Start the
[bridge](../emulator/docs/gatt-bridge.md) and use the URL reachable from
the device. The Android debug host reads the string extras `emulatorUrl` and
`emulatorToken` on its launch intent. Use Android Studio's launch settings
to supply them. For a local Android emulator, replace the loopback host
with 10.0.2.2. The iOS host reads `EVEN_EMULATOR_WS_URL` and
`EVEN_EMULATOR_TOKEN` from the Xcode run scheme. Keep these values out
of version control. Open Connection, enter the address and pairing code, then tap Connect.
The sample hosts use OkHttp and NSURLSession respectively. The Android debug app permits local ws connections.

From the repository root, install dependencies and build the SDK first, then
build this app.

```sh
pnpm install --frozen-lockfile
pnpm --filter @hyperlapse122/odd-realities-protocol build
pnpm --filter @hyperlapse122/odd-realities-lynx build
pnpm --filter @odd-realities/example-lynx build
```

The resulting bundle is `dist/main.lynx.bundle`. Load it in an Android or iOS
Lynx host that registers the `OddBle` native module from the Lynx SDK and has
the required Bluetooth permissions. Lynx Explorer alone does not provide this
module. The app shows the failure when the host does not register it.

Run `pnpm --filter @odd-realities/example-lynx typecheck` to check types.
Building the JavaScript bundle does not verify native builds or BLE hardware.

On Android, use JDK 17, Android SDK 35 and Build Tools 36.0.0, NDK 27.1.12297006 and CMake 3.22.1. After the bundle
build, run the following from this example directory.

```sh
cd android
./gradlew :app:installDebug
```

The [iOS host](ios/README.md) uses XcodeGen. Use the bundled hosts for the
native services above. A generic preview host lacks these modules.

## Compare the two apps

1. Start `target/debug/even-emu bridge --seed 7` from the repository root with
   the local firmware available. Use a fresh bridge for each run.
2. In Home → Connection, enter `10.0.2.2:<port>` on the Android emulator and
   the pairing code printed by the bridge. Allow local network access when prompted.
3. Open Manage connections → Scan devices. Stop after three results. Connect
   each lens and the ring, inspect Device status, disconnect and reconnect.
4. In Library → Note, enter a draft, save it and reopen the app. The local
   copy persists even when the glasses are offline. Check Talk, Health/Device,
   Firmware and Gear → Tools with the same target. Avoid running an update
   against physical equipment during a UI check.
5. Return to Connection → Real device for BLE testing.

After building, run `pnpm --dir apps/example-lynx parity:check` from the root.
It checks every RN action test ID in the built bundle. It cannot validate
native permissions, button behavior or physical hardware.

### Android action verification

Follow the [mounted Android test guide](../example-react-native/e2e/mounted/README.md)
to exercise the 154 shared cases in both Android runtimes and compare their
reports. The test entry invokes mounted handlers and checks firmware effects
and expected limitations. It bypasses production navigation and touch hit
testing. Use the regular app for manual gesture and layout checks.
