# GPUI device workbench

`even-emu-gpui` runs an emulated G2 and R1 the way the Android Emulator or iOS Simulator runs a
phone. It opens one device window: the G2 lens streams the original firmware's framebuffer, the
touchpad strip and the R1 ring widget send input, and the toolbar runs, pauses and restarts the
devices. Everything that is only needed to inspect the devices (events, logs, the protocol
console, the snapshot, scenarios) lives in separate windows that the Window menu opens.

The same process serves the raw-GATT WebSocket bridge (`docs/gatt-bridge.md`) on the LAN and
advertises it over DNS-SD, so the Expo app (`apps/example-react-native`) on a simulator or a phone connects to
the running devices with the pairing code shown in the device window.

## Design

### Threads and ownership

```text
UI thread (GPUI)                         host thread "even-device-host"
----------------                         ------------------------------
DeviceHost entity ──Command──────────▶   owns EmulatorSession and Bridge
  lifecycle, stage, clock, lens,          loop:
  bridge status, input reports              apply queued commands (inputs, calls)
EventFeed entity  ◀──HostEvent────────      advance one slice (50 ms virtual) if running
  newest session events (bounded)           bridge.service()
                                            frame_since(g2, seq) -> Frame when changed
windows observe these entities              events_since(cursor) -> Events
and never touch the session                 clock stats, stage and client count changes
```

- `host` (no GPUI) is the actor. `HostHandle::spawn(HostConfig)` creates the session on the
  host thread, boots it, starts the bridge and runs the clock loop. Only this thread calls
  `EmulatorSession`; the bridge's own threads call it through the session's lock between slices.
- `DeviceHost` (GPUI entity) holds the `HostHandle` and keeps the state the windows render.
  Incoming events wake it. It coalesces them for 16 ms and then applies at most eight messages
  per batch. Both queues have fixed capacities. The host waits for space in the event queue,
  and the UI rejects commands when the command queue is full. Shutdown interrupts the host's
  wait for space, closes the bridge and stops Renode.
- `EventFeed` (GPUI entity) is a separate entity so a new frame does not re-render the event
  and log windows, and a burst of UART lines does not re-render the device window.

### Host contract

```rust
pub struct HostConfig { emulator: EmulatorConfig, bridge: BridgeMode, slice_ms: u32, realtime: bool }
pub enum BridgeMode { Off, Loopback { port: Option<u16> }, Lan { token: String, port: Option<u16> } }

enum Command {                      // private; HostHandle methods send them
    SetRunning(bool),
    Step(u32),                      // advance once while paused
    Input(DeviceInput, Instant),    // queued, applied between slices in order
    Restart,                        // reset all devices with boot stages
    Call(Box<dyn FnOnce(&EmulatorSession) + Send>),  // diagnostic windows; reply by oneshot
    Shutdown,
}

pub enum DeviceInput { Touchpad(TouchGesture), Ring(RingGesture), RingWorn(bool) }
pub enum TouchGesture { Click, Double, Triple, Long, ScrollUp, ScrollDown }
pub enum RingGesture { Tap, Double, Triple, Long, SwipeUp, SwipeDown }

pub enum HostEvent {
    Lifecycle(Lifecycle),           // Booting | Ready(DeviceInfo) | Failed(String) | Stopped
    Stage(BootStage),               // core stages: launching .. first_frame
    Frame(LensFrame),               // seq, time_ms, 576x288 4bpp, only when the counter moved
    Clock(ClockStats),              // time_ms, running, measured speed, slice wall time, fps
    Events(Vec<Value>),             // new session events in sequence order
    Bridge(BridgeStatus),           // Off | Listening { url, lan_urls, pairing_code, mdns, clients } | Failed
    InputApplied(InputReport),      // input, result, queue wait, apply time
}
```

- Diagnostic windows call `DeviceHost::call(|session| ...)`, which returns a future of the
  closure's result. One path serves every inspection request, so the host does not mirror the
  session API in an enum.
- Inputs have their own typed path because they are the device's controls: they keep their
  order, and the host reports their queue wait, apply time, and the latency to the next frame.
- Frames travel only when `frame_since` reports a new counter. The UI keeps the newest frame of
  each drain and converts it once into a `RenderImage` at the window's integer pixel scale, so
  the lens stays sharp under the GPU's linear sampling.
- Run and pause show at once: `DeviceHost` keeps the requested state until the host's clock
  stats confirm it, so the button does not flicker back while a slice finishes.
- A restart resets the frame cursor and the clock measurements, because the device's frame
  counter and time may start over. A call, an input or a scenario can run device time of its
  own, so after each one the clock re-reads the time and paces from there instead of sleeping
  until wall time catches up.
- A scenario started from the Scenarios window runs while the clock runs, in place of its
  slices, a unit at a time: one step, or part of a long `advance` sized to about 50 ms of wall
  time (the half-hour step of `r1_health_roundtrip` included). Between units the host serves the
  lens, the bridge and commands as it does between slices. Pause, Restart, another scenario or
  quitting cancels the run. Each workbench run writes screenshots to its own directory.
  GPUI loads the selected run's previews on demand. A `scenario_run` a bridge client sends
  still runs in one piece.
- The ring firmware ignores touch until its touch service opens, which the glasses do when
  they pair with the ring. The emulated glasses never pair, so the core's R1 adapter opens the
  service before the first ring gesture after every boot, whichever path rebooted the ring.
- The G2 firmware closes its display by itself (the dashboard about 11 s after it opens). The
  core then serves a dark lens frame and emits a `display`/`power` event; `DeviceHost` follows
  those events and the lens shows "Display off" with the way to wake it.
- The clock runs slices of `slice_ms` virtual time while running. The workbench sets
  `realtime: true`, so the host sleeps when virtual time gets ahead of wall time and starts a
  fresh reference after a slow slice instead of racing to catch up. Tests set it to false to
  run unpaced. The G2 Renode recipe advances immediately through WFI idle time, so the host is
  the only 1.0x pacing and the speed chip shows virtual time over wall time across the last
  second.
- While a harness drives the clock (the matrix operation `clock`, see
  [Device time](gatt-bridge.md#device-time)), a slice is never longer than the bridge allows.

### Windows

| Window | Opens with | Content |
| --- | --- | --- |
| Device (main) | launch | lens (1x or 2x; the window grows with it), touchpad strip, R1 ring, run/pause, restart, step, speed, boot stage, connection card |
| Events | Window ▸ Events (⌘1) | virtualized event table with device, channel and text filters, follow, JSON detail |
| Protocol Console | Window ▸ Protocol Console (⌘2) | lens page, session and ring presets, G2 message, R1 frame and raw wire composers, history with decoded replies, schema pages |
| Logs | Window ▸ Logs (⌘3) | G2 UART, Nema display and R1 log lines with source filter, search, follow and copy |
| Inspector | Window ▸ Inspector (⌘4) | backend and device state, G2 and R1 sensor injections, lens PNG export, per-device reset |
| Scenarios | Window ▸ Scenarios (⌘5) | bundled scenarios, one run at a time, recent runs with steps and lens screenshots |

Each window is its own entity holding `Entity<DeviceHost>` (and `Entity<EventFeed>` where it
needs events). Opening a window that is already open brings it to the front. Closing the device
window quits the app.

### Bridge token

The workbench serves the bridge on the LAN with a token that survives restarts, so a phone that
paired once keeps its pairing code. The token lives in `even-emulator/bridge-token` under the
user's config directory (`~/Library/Application Support` on macOS, `$XDG_CONFIG_HOME` or
`~/.config` elsewhere; `EVEN_EMULATOR_CONFIG_DIR` overrides it), with mode 0600. `--bridge
loopback` and the test harness keep a per-run token.

## Run

```sh
cargo run -p even-emulator-gpui        # or: bash apps/emulator/scripts/gpui-dev.sh
```

With no arguments the workbench runs the original firmware from the firmware cache
(`~/.cache/odd-realities/firmware`, fetched with `knowledge/tools/update/fetch_firmware.py`) in
Renode, and serves the bridge on the LAN. `--bridge loopback|off` keeps the phone app out, and `--help` lists the rest. A missing firmware
or Renode shows the reason and the fix in the device window.

To connect the Expo app, start it with the address from the device window (a simulator) or pick
the workbench from the list it finds over DNS-SD (a phone on the same network), then enter the
pairing code.

## Attended tests

`--attend <scenario>` runs a test scenario (see the emulator README) in the device window,
with the phone bridge off. The device clock is stopped whenever no step is running, so
device time and the lens match an unattended run. A card at the top of the right column
names the step:

- An input step takes only the input it asks for, or Skip (S). Another input is not sent to
  the firmware, and the card says so.
- A lens step takes Matches (Y), Differs (N) or Skip (S). It passes only when you pick
  Matches and the hash comparison agrees.

A skipped step never counts as passed: the test ends as incomplete, with exit code 3.

Run, Step, Restart, scenario starts, console sends, Mac mic audio, injections and device
resets are refused while the test owns the devices. If the devices cannot start, the test
could not run (exit code 2); run it again after the fix. Closing the window ends the test
and writes the report.

## On firmware

Measured on the development Mac with the shipped G2 2.5.0.14 and R1 2.5.0.0005 firmware
(`EVEN_GPUI_STATS=1` prints the clock to stderr once a second):

- Both devices share one clock and advance at the same time, so the slower one sets the pace.
  Through the core session in 100 ms slices, unpaced, G2 alone runs at about 1.25x of real time
  on display-on work (median of 5 runs). The GPUI workbench host paces both devices to about
  1.00x (two 30 s runs). G2 is the limit: its firmware's display work varies, so G2 swings
  between about 1.0x and 1.5x over 2 s windows. The idle ring runs several times faster than
  real time, because its firmware sleeps in `sd_app_evt_wait`.
- The core session reaches the firmware's first lens frame about 7 s after it starts.
- A touchpad scroll reaches a new lens frame about 0.9 s later (measured before the
  board-model changes). Opening the ring's touch service takes about 0.06 s and a tap about
  0.1 s.
- The dashboard closes the display by itself about 11 s after it opens, and a double click
  wakes it for another 11 s.

## Verification

- `cargo test -p even-emulator-gpui --features driver`: host, device-host, token and model unit
  tests, and UI integration tests for the device window, each inspection window and an
  attended test. The tests that start devices need Renode and the firmware cache. The window
  tests run with `realtime: false`, unpaced.
- `apps/emulator/scripts/gpui-capture.sh` drives the workbench with the gpui-kit driver and
  saves a screenshot of the device window and each inspection window.
- On firmware, run the app with `GPUI_KIT_DRIVER=socket:<path>` (debug build with
  `--features driver`) and use `screenshot <file>`, which captures only the app's own window.
