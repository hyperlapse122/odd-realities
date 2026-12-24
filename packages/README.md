# SDK architecture

The [protocol package](protocol/README.md) owns byte codecs, frame reassembly,
device classifiers and the emulator bridge contract. It has no React dependency.
The [React Native package](react-native/README.md) adapts react-native-ble-plx
to typed GATT operations. Its Expo module registers Android OS bonding and
Android/iOS DNS-SD. Keeping the bindings together gives a host one autolinking
target. A separate portable entry point lets unit tests inject a manager
without loading the platform runtime.

The SDK session owns multi-device snapshots, authentication, pairing, time sync,
retries and event delivery. The example owns target selection, storage,
UI, audio, notifications and optional local providers. The emulator bridge
adapter stays with the example. Neither package imports these consumers.
The Rust emulator uses a separate wire table for cross-implementation tests.
Changes to protocol tags must be checked against both implementations.
