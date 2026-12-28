# SDK architecture

The [protocol package](protocol/README.md) owns byte codecs, frame reassembly,
device classifiers and the emulator bridge contract. It has no React dependency.
The [React Native package](react-native/README.md) adapts react-native-ble-plx
to typed GATT operations. Its Expo module registers Android OS bonding and
Android/iOS DNS-SD. Keeping the bindings together gives a host one autolinking
target. A separate portable entry point lets unit tests inject a manager
without loading the platform runtime.

The optional [LC3 package](lc3/README.md) decodes G2 microphone packets to
16 kHz mono PCM16. Only apps that install it compile liblc3. The React Native
adapter has no dependency on the decoder.

The SDK session owns multi-device snapshots, authentication, pairing, time sync,
retries and event delivery. The example owns target selection, storage,
UI, audio, notifications and optional local providers. The emulator
WebSocket client has its own entry point. Neither package imports the example.
The Rust emulator uses a separate wire table for cross-implementation tests.
Changes to protocol tags must be checked against both implementations.
