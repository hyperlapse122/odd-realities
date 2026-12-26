# Native reference example

[android](android/README.md) contains the historical Kotlin and Jetpack Compose
reference implementation used for protocol research and regression checks. It
has its own implementation and does not demonstrate the React Native SDK API.
The React Native example lives in [apps/example-react-native](../apps/example-react-native/README.md).

The native example builds its LC3 decoder from the vendored liblc3 source in
`apps/example-react-native/modules/even-lc3/cpp/liblc3`. See that directory's license and
[the module documentation](../apps/example-react-native/modules/even-lc3/README.md).
