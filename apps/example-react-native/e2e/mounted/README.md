# Android action checks for both examples

The mounted driver runs the example's ScreenContent inside a test-only Android
entry. It uses the actual React Native or ReactLynx renderer, app session,
native modules and SDK. Both packages use the same Renode matrix, device
clock and Android assertions. The driver selects a tab, expands sections,
invokes the mounted control's callback and reads the rendered component props.
It refuses disabled or missing controls. The picker fields use the shared
option list in place of the platform picker. ADB captures each screen, and
UIAutomator chooses the gallery fixture from the system picker.

This checks the interaction handlers and device effects. It does not cover
touch hit testing, the production navigation stack, focus or scrolling.
Screenshots show the current viewport and may omit a control below the fold.
An expected firmware rejection counts as a passed rejection check. An
expect-only row has no button press. A blocked precondition is not a tap.

## Run

Use a disposable Android emulator with ADB access, JDK, platform tools, the
example build dependencies, Renode and the local firmware cache. The RN
build uses x86_64. Build the workspace and emulator native addon first.
Generate the Expo Android tree if absent. From apps/example-react-native run

```sh
pnpm --dir ../emulator build:native
bash e2e/mounted/build.sh rn
bash e2e/mounted/build.sh lynx
export MATRIX_ANDROID_REVERSE=1
export ANDROID_SERIAL=emulator-5554
for target in rn lynx; do
  export MATRIX_MOUNTED=$target
  export MATRIX_APK="$PWD/artifacts/mounted/$target.apk"
  node e2e/mounted/batch.mjs "artifacts/$target" \
    0-14 15-18 19-26 27-47 48-69 70-97 98-116 117-142 143-148 149-153
done
node e2e/mounted/report.mjs artifacts/results artifacts/rn artifacts/lynx
```

Each range is inclusive and zero-based in e2e/action-matrix.mjs. The host
starts a fresh firmware instance and reinstalls only the selected matrix
app per range. It uses the normal filtered prerequisites. Keep ports 47811
and 48271 free on the device. Test APKs trust the local test host and must
never be distributed. The regular Android example builds use different IDs.
Run the two builds separately from production builds.

For a retry, give the batch command a new output directory and only the
affected range. Pass every result directory to report.mjs in chronological
order. The TSV shows the last result per action and framework. The JSON keeps
the history, evidence pointers and screenshot paths. The report command exits
nonzero if any action is missing or its last attempt did not pass.

## Android touchscreen mode

Build both matrix APKs as above. Before running the batch and report commands,
configure a disposable portrait emulator and enable strict touch checks.

```sh
adb -s "$ANDROID_SERIAL" shell wm size 720x3200
adb -s "$ANDROID_SERIAL" shell wm density 240
export MATRIX_TOUCH=1
```

The tall display reduces scrolling. For each primary action, the runner
measures the actual control in screen coordinates, scrolls with Android
input if needed, waits for stable bounds, saves a before image and sends
an ADB touchscreen tap. A matching callback ID is required. The emulator
and UI expectations still apply. The four expectation-only rows have no
touch target. Navigation, field setup, prerequisites and confirmations
still use the mounted driver. This does not check production routing.

Use a new output directory for every run. Keep MATRIX_TOUCH set when
aggregating to reject callback-only primary actions. The interaction log
records coordinates and the receiving control. Reset any display overrides
on the disposable device when finished.

```sh
adb -s "$ANDROID_SERIAL" shell wm size reset
adb -s "$ANDROID_SERIAL" shell wm density reset
```

For RN, set `MATRIX_UIA=1` alongside `MATRIX_TOUCH=1` to use the settled
Android accessibility bounds for the final tap. This mode saves the UI
hierarchy XML and handles controls clipped by the native scroll container.
Use a device without another active UIAutomator service. Keep separate
output directories for these retries and pass them after the original runs.
