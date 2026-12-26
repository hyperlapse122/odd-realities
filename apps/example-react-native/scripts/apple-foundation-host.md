# macOS on-device inference

Build the helper on macOS 26 or later with Xcode installed.

```sh
xcrun swiftc -parse-as-library apps/example-react-native/scripts/apple-foundation-host.swift -o /tmp/even-apple-foundation-host
python3 apps/example-react-native/scripts/local-inference.py --apple-binary /tmp/even-apple-foundation-host
```

Select the existing host inference provider in Example. The bridge listens on loopback and the helper uses the on-device system model. Apple Intelligence must be available and enabled. To enable host speech recognition, also provide `--whisper-model /path/to/ggml-tiny.bin`. Text generation does not require Whisper.
