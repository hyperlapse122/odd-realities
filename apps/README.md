# SDK consumers and tools

The [Expo example](example-react-native/README.md) demonstrates the public SDK and hosts
integration tests. Run the root build before starting Metro. A native rebuild
is required after changing Expo module registration or native sources.

The [emulator](emulator/README.md) provides a Rust core, GATT bridge, Node
bindings and optional workbenches. See its [support table](emulator/docs/features.md)
for modeled behavior and firmware-backed coverage. Use synthetic tests first.

The [Lynx example](example-lynx/README.md) includes a ReactLynx bundle and
native Android and iOS hosts. It exercises the same SDK session and GATT APIs.
