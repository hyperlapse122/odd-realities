# iOS host

This host embeds the Lynx bundle and registers the OddBle native module. It
requires macOS, Xcode, XcodeGen, CocoaPods, and iOS 15 or later. Use a physical device with
Bluetooth. Run the following from the repository root.

```sh
pnpm --filter @odd-realities/example-lynx build
cd apps/example-lynx/ios
xcodegen generate
pod install
open OddRealitiesLynx.xcworkspace
```

Choose a development team and run on the device. The app requests Bluetooth
access when CoreBluetooth starts. iOS provides no public API for explicitly
bonding or unbonding a peripheral. Pairing is managed by the system.

The host and pod build for the iOS Simulator with Xcode 27.3. Bluetooth behavior on a physical device remains unverified.
