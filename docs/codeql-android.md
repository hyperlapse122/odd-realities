# Android CodeQL alert 14

[Alert 14](https://github.com/hyperlapse122/odd-realities/security/code-scanning/14) identifies `setWebContentsDebuggingEnabled(true)` in `@expo/log-box` 58.0.16. The analyzed build is the Android Debug variant, as configured in `.github/workflows/codeql.yml`.

The package's `ExpoLogBoxWebViewWrapper.kt` checks `context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0` immediately before enabling WebView debugging. Its `ExpoLogBoxPackage.kt` also returns no lifecycle listeners unless both `BuildConfig.DEBUG` and `BuildConfig.EXPO_UNSTABLE_LOG_BOX` are true. These observations apply to the locked [58.0.16 package](https://registry.npmjs.org/@expo/log-box/-/log-box-58.0.16.tgz). They should be reviewed again when the Expo package changes.

The SDK workflow builds both Android variants and inspects the packaged manifests with `aapt dump badging`. It rejects a debuggable Release APK and requires the Debug APK to be reported as debuggable. This checks the built artifact and exercises both outcomes of the manifest check. It does not prove that every WebView call in every dependency is guarded. The disposition of this alert depends on the Expo source review above as well as the Release manifest check.

On 2026-12-24, `:app:assembleRelease -PreactNativeArchitectures=x86_64 --max-workers=2` completed locally. Android build-tools 37.0.0 reported package `com.oddrealities.example` without `application-debuggable` in the resulting APK. The CI run on the PR must independently confirm both variants.

Proposed disposition: the reported call is guarded for a non-debuggable Release build. No dependency patch or scanner exclusion is needed for this occurrence.
