//! The device host thread. It owns the `EmulatorSession` and the embedded bridge, runs the
//! device clock in slices, applies queued input between slices, and reports frames, events,
//! clock stats and lifecycle changes over a channel. Nothing else calls the session.

use even_emulator_bridge::{Bind, Bridge, BridgeConfig, Clock};
use even_emulator_core::backend::BootStage;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::session::{EmulatorSession, MAX_ADVANCE_MS, ScenarioRun};
use futures::SinkExt;
use futures::channel::{mpsc, oneshot};
use futures::future::{FutureExt, Shared, select};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::mpsc as std_mpsc;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const DEFAULT_SLICE_MS: u32 = 50;
/// How long a paused host waits for a command before it services the bridge again.
const PAUSED_TICK: Duration = Duration::from_millis(20);
/// How long the host waits before it looks again for device time a harness allows.
const DRIVEN_WAIT: Duration = Duration::from_millis(1);
const STATS_INTERVAL: Duration = Duration::from_millis(250);
const READINGS_INTERVAL: Duration = Duration::from_secs(1);
const SPEED_WINDOW: Duration = Duration::from_secs(1);
/// The diagnostic canvas (before the first firmware frame) changes with the boot clock; resend
/// it at most this often.
const DIAGNOSTIC_FRAME_INTERVAL: Duration = Duration::from_millis(500);
const EVENT_PAGE: usize = 256;
const EVENT_QUEUE: usize = 64;
const COMMAND_QUEUE: usize = 128;
const COMMAND_BATCH: usize = 16;
/// How far device time may fall behind wall time before the pacer stops trying to catch up.
const MAX_LAG_MS: f64 = 250.0;
/// Wall time one unit of a scenario aims for, so the lens, the bridge and commands are served
/// about as often while it runs as between slices.
const SCENARIO_UNIT_BUDGET: Duration = Duration::from_millis(50);

#[derive(Clone, Debug)]
pub struct HostConfig {
    pub emulator: EmulatorConfig,
    pub bridge: BridgeMode,
    pub slice_ms: u32,
    /// Sleep between slices so device time never runs ahead of wall time. The workbench sets
    /// it; a harness that wants the devices as fast as the host can run them clears it. The
    /// Renode machines skip idle time either way, so they catch up when they fall behind.
    pub realtime: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BridgeMode {
    Off,
    /// 127.0.0.1 with a per-run token.
    Loopback {
        port: Option<u16>,
    },
    /// Every interface plus DNS-SD, with a token that the caller keeps across runs.
    Lan {
        token: String,
        port: Option<u16>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TouchGesture {
    Click,
    Double,
    Triple,
    Long,
    ScrollUp,
    ScrollDown,
}

impl TouchGesture {
    /// The gesture name `inject g2 gesture` takes.
    fn wire_name(self) -> &'static str {
        match self {
            Self::Click => "click",
            Self::Double => "double_click",
            Self::Triple => "triple_click",
            Self::Long => "long_press",
            Self::ScrollUp => "scroll_up",
            Self::ScrollDown => "scroll_down",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Click => "Click",
            Self::Double => "Double",
            Self::Triple => "Triple",
            Self::Long => "Long press",
            Self::ScrollUp => "Scroll up",
            Self::ScrollDown => "Scroll down",
        }
    }

    /// Gesture for a run of `count` quick clicks.
    pub fn from_click_count(count: usize) -> Self {
        match count {
            0 | 1 => Self::Click,
            2 => Self::Double,
            _ => Self::Triple,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RingGesture {
    Tap,
    Double,
    Triple,
    Long,
    SwipeUp,
    SwipeDown,
}

impl RingGesture {
    pub const ALL: [RingGesture; 6] = [
        Self::Tap,
        Self::Double,
        Self::Triple,
        Self::Long,
        Self::SwipeUp,
        Self::SwipeDown,
    ];

    /// The gesture name `inject r1 touch` takes.
    fn wire_name(self) -> &'static str {
        match self {
            Self::Tap => "tap",
            Self::Double => "double",
            Self::Triple => "triple",
            Self::Long => "long",
            Self::SwipeUp => "swipe_up",
            Self::SwipeDown => "swipe_down",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Tap => "Tap",
            Self::Double => "Double",
            Self::Triple => "Triple",
            Self::Long => "Long press",
            Self::SwipeUp => "Swipe up",
            Self::SwipeDown => "Swipe down",
        }
    }

    pub fn from_click_count(count: usize) -> Self {
        match count {
            0 | 1 => Self::Tap,
            2 => Self::Double,
            _ => Self::Triple,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeviceInput {
    Touchpad(TouchGesture),
    Ring(RingGesture),
    RingWorn(bool),
    HeyEven,
}

impl DeviceInput {
    fn injection(self) -> (&'static str, &'static str, Value) {
        match self {
            Self::Touchpad(gesture) => ("g2", "gesture", json!({"gesture": gesture.wire_name()})),
            Self::Ring(gesture) => ("r1", "touch", json!({"gesture": gesture.wire_name()})),
            Self::RingWorn(worn) => ("r1", "wear", json!({"worn": worn})),
            Self::HeyEven => (
                "g2",
                "hey_even",
                json!({"trigger_source": 1, "display_layer": 1}),
            ),
        }
    }

    pub fn label(self) -> String {
        match self {
            Self::Touchpad(gesture) => format!("Touchpad {}", gesture.label().to_lowercase()),
            Self::Ring(gesture) => format!("Ring {}", gesture.label().to_lowercase()),
            Self::RingWorn(true) => "Ring worn".into(),
            Self::RingWorn(false) => "Ring taken off".into(),
            Self::HeyEven => "Hey Even".into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeviceInfo {
    pub backend: String,
    pub executes_firmware: bool,
    pub devices: Vec<String>,
}

impl DeviceInfo {
    fn from_status(status: &Value) -> Self {
        let backend = status
            .get("backend")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string();
        let devices = match status.get("devices").and_then(Value::as_array) {
            Some(list) => list
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect(),
            None => vec!["g2".into(), "r1".into()],
        };
        Self {
            backend,
            executes_firmware: status
                .get("executes_firmware")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            devices,
        }
    }

    pub fn has(&self, device: &str) -> bool {
        self.devices.iter().any(|d| d == device)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Lifecycle {
    /// Creating the session or (re)starting the devices.
    Booting,
    Ready(DeviceInfo),
    Failed(String),
    Stopped,
}

/// One G2 lens framebuffer: 576x288, 4 bits per pixel, high nibble is the left pixel.
#[derive(Clone, Debug)]
pub struct LensFrame {
    pub seq: u64,
    pub time_ms: i64,
    pub fb4: Arc<[u8]>,
}

impl LensFrame {
    /// Counter 0 is the core's diagnostic canvas, drawn until the firmware draws.
    pub fn is_firmware(&self) -> bool {
        self.seq != 0
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ClockStats {
    pub time_ms: i64,
    pub running: bool,
    /// Virtual time over wall time across the last second; `None` while paused or warming up.
    pub speed: Option<f64>,
    /// Wall time of the last advance slice.
    pub slice_wall_ms: f64,
    /// Firmware frame changes per wall second across the last second.
    pub frames_per_sec: f64,
    /// Wall time from the last input being queued to the first frame change after it ran.
    pub input_to_frame_ms: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BridgeInfo {
    pub url: String,
    pub port: u16,
    pub lan: bool,
    pub lan_urls: Vec<String>,
    pub pairing_code: String,
    pub mdns_instance: Option<String>,
    pub clients: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BridgeStatus {
    Off,
    Listening(BridgeInfo),
    Failed(String),
}

#[derive(Clone, Debug)]
pub struct InputReport {
    pub input: DeviceInput,
    pub result: Result<(), String>,
    /// Wall time the input waited for the current slice to finish.
    pub queued_ms: f64,
    /// Wall time the injection took.
    pub apply_ms: f64,
}

#[derive(Clone, Debug)]
pub enum HostEvent {
    Lifecycle(Lifecycle),
    Stage(BootStage),
    Frame(LensFrame),
    Clock(ClockStats),
    Readings(DeviceReadings),
    Events(Vec<Value>),
    Bridge(BridgeStatus),
    InputApplied(InputReport),
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DeviceReadings {
    pub ring: Vec<(&'static str, String)>,
    pub wear: Option<bool>,
    pub g2_ota: Option<String>,
}

impl DeviceReadings {
    fn from_snapshot(snapshot: &Value) -> Self {
        let mut readings = Self::default();
        let ota = &snapshot["g2"]["ota"];
        if ota.is_object() {
            let progress = ota["progress"].as_u64().unwrap_or_default();
            readings.g2_ota = Some(if ota["rebooting"] == true {
                "Restarting".into()
            } else if ota["active"] == true {
                format!("Updating · {progress}%")
            } else if progress == 100 {
                "Updated".into()
            } else {
                "Idle".into()
            });
        }
        let r1 = &snapshot["r1"];
        if r1.as_object().is_none_or(|fields| fields.is_empty()) {
            return readings;
        }
        let missing = || "—".to_string();
        let number = |value: &Value, unit: &str| {
            if value.is_number() {
                format!("{value}{unit}")
            } else {
                missing()
            }
        };
        let string = |value: &Value| value.as_str().filter(|s| !s.is_empty()).map(str::to_owned);
        readings.wear = r1["wear"].as_bool();
        let vitals = &r1["vitals"];
        readings.ring =
            vec![
                (
                    "State",
                    r1["connected"].as_bool().map_or_else(missing, |connected| {
                        if connected {
                            "Connected".into()
                        } else {
                            "Disconnected".into()
                        }
                    }),
                ),
                (
                    "Battery",
                    number(
                        &r1["battery"],
                        if r1["charging"] == true {
                            "% · Charging"
                        } else {
                            "%"
                        },
                    ),
                ),
                (
                    "Wear",
                    readings.wear.map_or_else(missing, |worn| {
                        if worn { "Worn".into() } else { "Off".into() }
                    }),
                ),
                (
                    "Steps",
                    number(
                        r1.get("steps")
                            .filter(|v| v.is_number())
                            .unwrap_or(&r1["today"]["steps"]),
                        "",
                    ),
                ),
                ("HR", number(&vitals["hr"], " bpm")),
                ("SpO₂", number(&vitals["spo2"], "%")),
                ("HRV", number(&vitals["hrv"], " ms")),
                ("Temp", number(&vitals["temp"], " °C")),
            ];
        let executor = &r1["executor"];
        if executor.is_object() {
            readings.ring.extend([
                (
                    "Executor",
                    string(&executor["backend"]).unwrap_or_else(|| "renode".into()),
                ),
                (
                    "PC",
                    string(&executor["pc"])
                        .or_else(|| executor["pc"].as_u64().map(|pc| format!("0x{pc:x}")))
                        .unwrap_or_else(missing),
                ),
                (
                    "Firmware",
                    executor["firmware_path"]
                        .as_str()
                        .and_then(|path| path.rsplit(['/', '\\']).next())
                        .filter(|name| !name.is_empty())
                        .map(str::to_owned)
                        .unwrap_or_else(missing),
                ),
                (
                    "BLE name",
                    string(&r1["deviceName"])
                        .or_else(|| string(&executor["shim"]["deviceName"]))
                        .unwrap_or_else(missing),
                ),
            ]);
        }
        let dfu = &r1["dfu"];
        if !executor.is_object()
            || dfu["active"] == true
            || dfu["completed"] == true
            || dfu["mode"] == true
        {
            let dfu = if dfu["active"] == true {
                let progress = (dfu["progress"].as_f64().unwrap_or_default() * 100.0).round();
                format!("Updating · {progress:.0}%")
            } else if dfu["completed"] == true {
                "Updated".into()
            } else if dfu["mode"] == true {
                "Bootloader".into()
            } else {
                string(&dfu["state"]).unwrap_or_else(|| "Idle".into())
            };
            readings.ring.push(("DFU", dfu));
        }
        readings
    }
}

type SessionCall = Box<dyn FnOnce(&EmulatorSession) + Send>;
pub type ScenarioOutcome = Result<Value, String>;

enum Command {
    SetRunning(bool),
    Step(u32),
    Input(DeviceInput, Instant),
    Restart,
    Call(SessionCall),
    Scenario(ScenarioRun, oneshot::Sender<ScenarioOutcome>),
    Shutdown,
}

/// The UI side of the host thread. Dropping it shuts the thread down.
pub struct HostHandle {
    commands: std_mpsc::SyncSender<Command>,
    stop_events: Option<oneshot::Sender<()>>,
    thread: Option<JoinHandle<()>>,
    exited: std_mpsc::Receiver<()>,
}

impl HostHandle {
    pub fn spawn(config: HostConfig) -> (Self, mpsc::Receiver<HostEvent>) {
        let (commands, command_rx) = std_mpsc::sync_channel(COMMAND_QUEUE);
        let (events, event_rx) = mpsc::channel(EVENT_QUEUE);
        let (stop_events, stop_rx) = oneshot::channel();
        let (exit_tx, exited) = std_mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("even-device-host".into())
            .spawn(move || {
                run(
                    config,
                    command_rx,
                    Outbox {
                        events: Mutex::new(events),
                        stop: stop_rx.shared(),
                    },
                );
                let _ = exit_tx.send(());
            })
            .expect("spawn device host thread");
        (
            Self {
                commands,
                stop_events: Some(stop_events),
                thread: Some(thread),
                exited,
            },
            event_rx,
        )
    }

    fn send(&self, command: Command) -> bool {
        self.commands.try_send(command).is_ok()
    }

    pub fn set_running(&self, running: bool) -> bool {
        self.send(Command::SetRunning(running))
    }

    pub fn step(&self, ms: u32) -> bool {
        self.send(Command::Step(ms))
    }

    pub fn input(&self, input: DeviceInput) -> bool {
        self.send(Command::Input(input, Instant::now()))
    }

    pub fn restart(&self) -> bool {
        self.send(Command::Restart)
    }

    /// Runs `f` on the host thread between slices. The receiver is cancelled if the queue
    /// is full, boot failed, or the host shut down.
    pub fn call<R, F>(&self, f: F) -> oneshot::Receiver<R>
    where
        R: Send + 'static,
        F: FnOnce(&EmulatorSession) -> R + Send + 'static,
    {
        let (reply, receiver) = oneshot::channel();
        self.send(Command::Call(Box::new(move |session| {
            let _ = reply.send(f(session));
        })));
        receiver
    }

    /// Runs `run` on the host a unit at a time, with the lens, the bridge and other commands
    /// served between units. It is refused while the clock is paused. A pause, a restart, a
    /// device reset or another scenario cancels it with an error; the receiver is cancelled
    /// when the host shuts down or has no session.
    pub fn run_scenario(&self, run: ScenarioRun) -> oneshot::Receiver<ScenarioOutcome> {
        let (reply, receiver) = oneshot::channel();
        if let Err(std_mpsc::TrySendError::Full(Command::Scenario(_, reply))) =
            self.commands.try_send(Command::Scenario(run, reply))
        {
            let _ = reply.send(Err("The device command queue is full.".into()));
        }
        receiver
    }

    /// Stops the clock, closes the bridge and stops the devices. Waits up to `timeout` for the
    /// host to finish what it is doing (a boot cannot be interrupted); past that the thread is
    /// left to finish on its own, and Renode still dies with this process. Only the first call
    /// waits.
    pub fn shutdown(&mut self, timeout: Duration) {
        let Some(thread) = self.thread.take() else {
            return;
        };
        drop(self.stop_events.take());
        self.send(Command::Shutdown);
        if self.exited.recv_timeout(timeout).is_ok() {
            let _ = thread.join();
        }
    }
}

impl Drop for HostHandle {
    fn drop(&mut self) {
        self.shutdown(Duration::from_secs(5));
    }
}

struct Outbox {
    events: Mutex<mpsc::Sender<HostEvent>>,
    stop: Shared<oneshot::Receiver<()>>,
}

impl Outbox {
    fn stopping(&self) -> bool {
        self.stop.clone().now_or_never().is_some()
    }

    fn send(&self, event: HostEvent) {
        let mut events = self.events.lock().unwrap();
        // The UI waits synchronously on shutdown, so a full queue must never prevent exit.
        futures::executor::block_on(select(self.stop.clone(), events.send(event)));
    }
}

fn run(config: HostConfig, commands: std_mpsc::Receiver<Command>, out: Outbox) {
    out.send(HostEvent::Lifecycle(Lifecycle::Booting));
    let session = match EmulatorSession::new(config.emulator.clone()) {
        Ok(session) => Arc::new(session),
        Err(err) => {
            out.send(HostEvent::Lifecycle(Lifecycle::Failed(format!(
                "Could not create the devices: {err}"
            ))));
            idle_until_shutdown(&commands, &out);
            return;
        }
    };
    let mut stage = StageWatch::new(&session);
    if let Err(err) = stage.during(&out, || session.start()) {
        session.stop();
        out.send(HostEvent::Lifecycle(Lifecycle::Failed(format!(
            "Could not start the devices: {err}"
        ))));
        idle_until_shutdown(&commands, &out);
        return;
    }
    out.send(HostEvent::Lifecycle(Lifecycle::Ready(
        DeviceInfo::from_status(&session.status()),
    )));

    #[cfg(feature = "driver")]
    let matrix = crate::matrix::Matrix::from_env();
    let (mut bridge, bridge_status) = start_bridge(&session, &config.bridge);
    let mut bridge_clients = 0;
    out.send(HostEvent::Bridge(bridge_status));

    let mut device = DeviceLoop::new(Arc::clone(&session), config.slice_ms, config.realtime);
    let mut scenario: Option<ActiveScenario> = None;
    'host: while !out.stopping() {
        for command in device.next_commands(&commands, scenario.is_none()) {
            if out.stopping() {
                break 'host;
            }
            match command {
                Command::SetRunning(running) => {
                    if !running {
                        ActiveScenario::cancel(&mut scenario, "the clock was paused");
                    }
                    device.set_running(running);
                }
                Command::Step(ms) => device.step(ms, &out),
                Command::Input(input, queued_at) => device.apply_input(input, queued_at, &out),
                Command::Restart => {
                    ActiveScenario::cancel(&mut scenario, "the devices restarted");
                    out.send(HostEvent::Lifecycle(Lifecycle::Booting));
                    let outcome = stage.during(&out, || session.reset(None));
                    device.restarted();
                    out.send(HostEvent::Lifecycle(match outcome {
                        Ok(_) => Lifecycle::Ready(DeviceInfo::from_status(&session.status())),
                        Err(err) => Lifecycle::Failed(format!("Restart failed: {err}")),
                    }));
                }
                Command::Call(call) => {
                    let resets = session.reset_count();
                    call(&session);
                    if session.reset_count() != resets {
                        ActiveScenario::cancel(&mut scenario, "a device was reset");
                    }
                    device.resync();
                }
                Command::Scenario(run, reply) => {
                    if !device.running {
                        let _ = reply.send(Err("The clock is paused.".into()));
                        continue;
                    }
                    ActiveScenario::cancel(&mut scenario, "another scenario started");
                    scenario = Some(ActiveScenario::new(run, reply, config.slice_ms));
                }
                Command::Shutdown => break 'host,
            }
        }
        // A scenario runs the device clock itself, unpaced, in place of the slices.
        if scenario.is_some() {
            ActiveScenario::run_unit(&mut scenario, &session);
            device.scenario_ran();
        } else {
            let allowed = bridge.as_ref().and_then(Bridge::clock_allowance_ms);
            device.tick(allowed, &out);
        }
        if let Some(bridge) = &bridge {
            bridge.service();
            #[cfg(feature = "driver")]
            if let Some(matrix) = &matrix {
                if let Err(err) = matrix.service(&session, bridge) {
                    eprintln!("GPUI matrix request failed: {err}");
                }
            }
            let clients = bridge.client_count();
            if clients != bridge_clients {
                bridge_clients = clients;
                out.send(HostEvent::Bridge(listening(bridge, clients)));
            }
        }
        stage.poll(&out);
        device.publish(&out);
    }
    if let Some(mut bridge) = bridge.take() {
        bridge.close();
    }
    session.stop();
    let _ = out
        .events
        .lock()
        .unwrap()
        .try_send(HostEvent::Lifecycle(Lifecycle::Stopped));
}

/// Without a session every call is dropped, which cancels its reply.
fn idle_until_shutdown(commands: &std_mpsc::Receiver<Command>, out: &Outbox) {
    while !out.stopping()
        && let Ok(command) = commands.recv()
    {
        if matches!(command, Command::Shutdown) {
            return;
        }
    }
}

fn start_bridge(
    session: &Arc<EmulatorSession>,
    mode: &BridgeMode,
) -> (Option<Bridge>, BridgeStatus) {
    let (bind, port, token) = match mode {
        BridgeMode::Off => return (None, BridgeStatus::Off),
        BridgeMode::Loopback { port } => (Bind::Loopback, *port, None),
        BridgeMode::Lan { token, port } => (Bind::Lan, *port, Some(token.clone())),
    };
    #[cfg(feature = "driver")]
    let token = if bind == Bind::Loopback && crate::matrix::Matrix::from_env().is_some() {
        std::env::var("GPUI_MATRIX_TOKEN").ok()
    } else {
        token
    };
    let config = BridgeConfig {
        bind,
        port,
        token,
        clock: Clock::Host,
        ..BridgeConfig::default()
    };
    match Bridge::start(Arc::clone(session), config) {
        Ok(bridge) => {
            let status = listening(&bridge, 0);
            (Some(bridge), status)
        }
        Err(err) => (None, BridgeStatus::Failed(err.to_string())),
    }
}

fn listening(bridge: &Bridge, clients: usize) -> BridgeStatus {
    let startup = bridge.startup();
    BridgeStatus::Listening(BridgeInfo {
        url: startup.url.clone(),
        port: startup.port,
        lan: startup.bind == Bind::Lan,
        lan_urls: startup.lan_urls.clone(),
        pairing_code: startup.pairing_code.clone(),
        mdns_instance: startup.mdns_instance.clone(),
        clients,
    })
}

/// A scenario the host runs a unit at a time between its other work.
struct ActiveScenario {
    run: ScenarioRun,
    reply: oneshot::Sender<ScenarioOutcome>,
    /// Device time one unit of an `advance` step may run. It grows while units finish well
    /// inside `SCENARIO_UNIT_BUDGET` and shrinks when one overruns it.
    advance_ms: i64,
    min_advance_ms: i64,
}

impl ActiveScenario {
    fn new(run: ScenarioRun, reply: oneshot::Sender<ScenarioOutcome>, slice_ms: u32) -> Self {
        let min_advance_ms = i64::from(slice_ms.max(1));
        Self {
            run,
            reply,
            advance_ms: min_advance_ms,
            min_advance_ms,
        }
    }

    fn run_unit(scenario: &mut Option<Self>, session: &EmulatorSession) {
        let Some(active) = scenario else {
            return;
        };
        let advanced = active.run.next_advance_ms(active.advance_ms);
        let started = Instant::now();
        let outcome = session.scenario_step(&mut active.run, active.advance_ms);
        if let Some(advanced) = advanced {
            active.resize(advanced, started.elapsed());
        }
        let finished = match outcome {
            Ok(None) => return,
            Ok(Some(result)) => Ok(result),
            Err(err) => Err(err.to_string()),
        };
        if let Some(active) = scenario.take() {
            let _ = active.reply.send(finished);
        }
    }

    /// Grows the advance chunk after a full one that ran well inside the budget, and shrinks it
    /// to fit after one that overran.
    fn resize(&mut self, advanced: i64, took: Duration) {
        if took > SCENARIO_UNIT_BUDGET {
            let scaled = advanced as f64 * SCENARIO_UNIT_BUDGET.as_secs_f64() / took.as_secs_f64();
            self.advance_ms = (scaled as i64).max(self.min_advance_ms);
        } else if advanced == self.advance_ms && took < SCENARIO_UNIT_BUDGET / 2 {
            self.advance_ms = self.advance_ms.saturating_mul(2).min(MAX_ADVANCE_MS);
        }
    }

    fn cancel(scenario: &mut Option<Self>, why: &str) {
        if let Some(active) = scenario.take() {
            let _ = active.reply.send(Err(format!("Cancelled: {why}.")));
        }
    }
}

/// Reports boot stage changes. While a blocking start or reset runs, a watcher thread reads the
/// stage, which the core keeps outside the session lock.
struct StageWatch {
    progress: Option<even_emulator_core::backend::BootProgress>,
    last: Option<BootStage>,
}

impl StageWatch {
    fn new(session: &EmulatorSession) -> Self {
        Self {
            progress: session.boot_progress(),
            last: None,
        }
    }

    fn poll(&mut self, out: &Outbox) {
        let Some(progress) = &self.progress else {
            return;
        };
        let stage = progress.get();
        if self.last != Some(stage) {
            self.last = Some(stage);
            out.send(HostEvent::Stage(stage));
        }
    }

    fn during<R>(&mut self, out: &Outbox, work: impl FnOnce() -> R) -> R {
        let Some(progress) = self.progress.clone() else {
            return work();
        };
        let done = std::sync::atomic::AtomicBool::new(false);
        let result = std::thread::scope(|scope| {
            let watcher = scope.spawn(|| {
                let mut last = None;
                while !done.load(std::sync::atomic::Ordering::Acquire) {
                    let stage = progress.get();
                    if last != Some(stage) {
                        last = Some(stage);
                        out.send(HostEvent::Stage(stage));
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                last
            });
            let result = work();
            done.store(true, std::sync::atomic::Ordering::Release);
            self.last = watcher.join().ok().flatten();
            result
        });
        self.poll(out);
        result
    }
}

/// The clock, the frame and event cursors, and the measurements the UI shows.
struct DeviceLoop {
    session: Arc<EmulatorSession>,
    slice_ms: u32,
    realtime: bool,
    running: bool,
    has_g2_frames: bool,
    frame_seq: Option<u64>,
    last_diagnostic: Option<Instant>,
    event_cursor: u64,
    pace_anchor: Option<(Instant, i64)>,
    speed_samples: VecDeque<(Instant, i64)>,
    frame_times: VecDeque<Instant>,
    pending_input: Option<Instant>,
    stats: ClockStats,
    stats_sent: Option<(Instant, ClockStats)>,
    readings_at: Option<Instant>,
    readings: Option<DeviceReadings>,
    /// Set by `EVEN_GPUI_STATS`: when the stats were last printed to stderr.
    stats_log: Option<Option<Instant>>,
    failed: bool,
}

impl DeviceLoop {
    fn new(session: Arc<EmulatorSession>, slice_ms: u32, realtime: bool) -> Self {
        let has_g2_frames = session.frame_seq("g2").is_ok();
        let time_ms = session.time_ms();
        Self {
            session,
            slice_ms: slice_ms.max(1),
            realtime,
            running: true,
            has_g2_frames,
            frame_seq: None,
            last_diagnostic: None,
            event_cursor: 0,
            pace_anchor: None,
            speed_samples: VecDeque::new(),
            frame_times: VecDeque::new(),
            pending_input: None,
            stats: ClockStats {
                time_ms,
                running: true,
                ..ClockStats::default()
            },
            stats_sent: None,
            readings_at: None,
            readings: None,
            stats_log: std::env::var_os("EVEN_GPUI_STATS").map(|_| None),
            failed: false,
        }
    }

    /// After a restart the frame counter and device time may start over, so the next publish
    /// fetches the current frame and the clock measurements begin again.
    fn restarted(&mut self) {
        self.frame_seq = None;
        self.last_diagnostic = None;
        self.pending_input = None;
        self.frame_times.clear();
        self.stats.input_to_frame_ms = None;
        self.readings_at = None;
        self.readings = None;
        self.resync();
    }

    /// Calls and injections run device time of their own, so the clock re-reads
    /// the time and paces and measures from there instead of sleeping until wall time catches
    /// up. The last measured speed stays shown until the next one.
    fn resync(&mut self) {
        self.stats.time_ms = self.session.time_ms();
        self.pace_anchor = None;
        self.speed_samples.clear();
        self.stats_sent = None;
    }

    /// A scenario unit moved device time unpaced, so there is no speed to show while it runs.
    fn scenario_ran(&mut self) {
        self.stats.time_ms = self.session.time_ms();
        self.stats.speed = None;
        self.pace_anchor = None;
        self.speed_samples.clear();
    }

    /// Limit console and input work between slices. A paused host waits briefly when idle.
    fn next_commands(&self, commands: &std_mpsc::Receiver<Command>, idle: bool) -> Vec<Command> {
        let mut batch = Vec::new();
        if idle && (!self.running || self.failed) {
            match commands.recv_timeout(PAUSED_TICK) {
                Ok(command) => batch.push(command),
                Err(std_mpsc::RecvTimeoutError::Timeout) => return batch,
                Err(std_mpsc::RecvTimeoutError::Disconnected) => {
                    batch.push(Command::Shutdown);
                    return batch;
                }
            }
        }
        while batch.len() < COMMAND_BATCH {
            match commands.try_recv() {
                Ok(command) => batch.push(command),
                Err(std_mpsc::TryRecvError::Empty) => break,
                Err(std_mpsc::TryRecvError::Disconnected) => {
                    batch.push(Command::Shutdown);
                    break;
                }
            }
        }
        batch
    }

    fn set_running(&mut self, running: bool) {
        if self.failed || self.running == running {
            return;
        }
        self.running = running;
        self.pace_anchor = None;
        self.speed_samples.clear();
        self.stats.running = running;
        self.stats.speed = None;
        self.stats_sent = None;
    }

    fn step(&mut self, ms: u32, out: &Outbox) {
        if self.running || self.failed {
            return;
        }
        self.advance(ms, out);
        self.stats_sent = None;
    }

    fn apply_input(&mut self, input: DeviceInput, queued_at: Instant, out: &Outbox) {
        let started = Instant::now();
        let (device, kind, payload) = input.injection();
        let result = self
            .session
            .inject(device, kind, payload)
            .map(|_| ())
            .map_err(|err| err.to_string());
        self.stats.input_to_frame_ms = None;
        self.stats_sent = None;
        self.readings_at = None;
        self.pending_input = result.is_ok().then_some(queued_at);
        out.send(HostEvent::InputApplied(InputReport {
            input,
            result,
            queued_ms: ms(started - queued_at),
            apply_ms: ms(started.elapsed()),
        }));
        self.resync();
    }

    /// One slice while running, paced in real time so virtual time does not run ahead of wall
    /// time. `allowed` is the device time a harness that drives the clock lets the devices run.
    fn tick(&mut self, allowed: Option<i64>, out: &Outbox) {
        if !self.running || self.failed {
            return;
        }
        let slice = allowed.map_or(i64::from(self.slice_ms), |ms| ms.min(i64::from(self.slice_ms)));
        if slice == 0 {
            std::thread::sleep(DRIVEN_WAIT);
            return;
        }
        self.advance(slice as u32, out);
        if !self.realtime {
            return;
        }
        let ahead = self.pace_anchor.map(|(wall, virtual_ms)| {
            (self.stats.time_ms - virtual_ms) as f64 - ms(wall.elapsed())
        });
        match ahead {
            Some(ahead) if ahead > 0.0 => {
                std::thread::sleep(Duration::from_secs_f64(ahead.min(100.0) / 1000.0));
            }
            // A slow slice put the devices behind. They skip idle time, so catching up would
            // run them visibly fast; pace from here instead.
            Some(ahead) if ahead >= -MAX_LAG_MS => {}
            _ => self.pace_anchor = Some((Instant::now(), self.stats.time_ms)),
        }
    }

    fn advance(&mut self, slice_ms: u32, out: &Outbox) {
        let started = Instant::now();
        match self.session.advance_ms(i64::from(slice_ms)) {
            Ok(time_ms) => {
                self.stats.time_ms = time_ms;
                self.stats.slice_wall_ms = ms(started.elapsed());
                let now = Instant::now();
                self.speed_samples.push_back((now, time_ms));
                while self
                    .speed_samples
                    .front()
                    .is_some_and(|(at, _)| now - *at > SPEED_WINDOW)
                {
                    self.speed_samples.pop_front();
                }
                if let Some((at, first)) = self.speed_samples.front() {
                    let wall = ms(now - *at);
                    if wall >= 250.0 {
                        self.stats.speed = Some((time_ms - first) as f64 / wall);
                    }
                }
            }
            Err(err) => {
                self.failed = true;
                self.running = false;
                self.stats.running = false;
                self.stats.speed = None;
                out.send(HostEvent::Lifecycle(Lifecycle::Failed(format!(
                    "The devices stopped: {err}"
                ))));
            }
        }
    }

    /// Sends the new frame, new events and, at most every `STATS_INTERVAL`, the clock stats.
    fn publish(&mut self, out: &Outbox) {
        if self.has_g2_frames && !self.failed {
            self.publish_frame(out);
        }
        let events = self
            .session
            .events_since(self.event_cursor, None, EVENT_PAGE);
        if let Some(last) = events
            .last()
            .and_then(|e| e.get("seq"))
            .and_then(Value::as_u64)
        {
            self.event_cursor = last;
            out.send(HostEvent::Events(events));
        }
        let now = Instant::now();
        if !self.failed
            && self
                .readings_at
                .is_none_or(|at| now - at >= READINGS_INTERVAL)
        {
            let readings = DeviceReadings::from_snapshot(&self.session.readings());
            self.readings_at = Some(Instant::now());
            if self.readings.as_ref() != Some(&readings) {
                self.readings = Some(readings.clone());
                out.send(HostEvent::Readings(readings));
            }
        }
        while self
            .frame_times
            .front()
            .is_some_and(|at| now - *at > SPEED_WINDOW)
        {
            self.frame_times.pop_front();
        }
        self.stats.frames_per_sec = self.frame_times.len() as f64 / SPEED_WINDOW.as_secs_f64();
        if self
            .stats_sent
            .as_ref()
            .is_none_or(|(at, previous)| *previous != self.stats && at.elapsed() >= STATS_INTERVAL)
        {
            self.stats_sent = Some((now, self.stats.clone()));
            out.send(HostEvent::Clock(self.stats.clone()));
        }
        if let Some(logged) = &mut self.stats_log
            && logged.is_none_or(|at| at.elapsed() >= Duration::from_secs(1))
        {
            *logged = Some(now);
            eprintln!(
                "even-gpui stats: t={}ms running={} speed={} slice={:.1}ms fps={:.1} input_to_frame={}",
                self.stats.time_ms,
                self.stats.running,
                self.stats.speed.map_or("-".into(), |s| format!("{s:.2}")),
                self.stats.slice_wall_ms,
                self.stats.frames_per_sec,
                self.stats
                    .input_to_frame_ms
                    .map_or("-".into(), |v| format!("{v:.0}ms")),
            );
        }
    }

    fn publish_frame(&mut self, out: &Outbox) {
        // u64::MAX asks for the current frame whatever its counter.
        let since = self.frame_seq.unwrap_or(u64::MAX);
        let update = match self.session.frame_since("g2", since) {
            Ok(update) => update,
            Err(_) => return,
        };
        let Some(fb4) = update.fb4 else {
            return;
        };
        if update.seq == 0 {
            if self
                .last_diagnostic
                .is_some_and(|at| at.elapsed() < DIAGNOSTIC_FRAME_INTERVAL)
            {
                return;
            }
            self.last_diagnostic = Some(Instant::now());
        } else {
            self.frame_times.push_back(Instant::now());
            if let Some(queued_at) = self.pending_input.take() {
                self.stats.input_to_frame_ms = next_frame_latency(queued_at.elapsed());
            }
        }
        self.frame_seq = Some(update.seq);
        out.send(HostEvent::Frame(LensFrame {
            seq: update.seq,
            time_ms: self.stats.time_ms,
            fb4: fb4.into(),
        }));
    }
}

fn next_frame_latency(elapsed: Duration) -> Option<f64> {
    (elapsed <= Duration::from_secs(5)).then(|| ms(elapsed))
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common;

    #[test]
    fn unrelated_late_frames_do_not_measure_input_latency() {
        assert_eq!(next_frame_latency(Duration::from_millis(320)), Some(320.0));
        assert_eq!(next_frame_latency(Duration::from_secs(29)), None);
    }

    /// Only a hang takes this long: no wait may fail because the machine is busy.
    const HANG: Duration = Duration::from_secs(600);

    type Spawned = (HostHandle, mpsc::Receiver<HostEvent>);

    fn ring_host(bridge: BridgeMode) -> Option<Spawned> {
        Some(host_with(common::r1_config("GPUI host")?, bridge, true))
    }

    fn glasses_host() -> Option<Spawned> {
        Some(host_with(
            common::g2_config("GPUI host")?,
            BridgeMode::Off,
            true,
        ))
    }

    #[test]
    fn device_readings_cover_ring_health_executor_and_updates() {
        let snapshot = json!({
            "r1": {
                "connected": false, "battery": 0, "charging": true, "wear": false,
                "vitals": {"hr": 0, "spo2": 98, "hrv": 42, "temp": 34.5},
                "today": {"steps": 0}, "dfu": {"active": true, "progress": 0.375},
            },
            "g2": {"ota": {"active": true, "progress": 64}},
        });
        let readings = DeviceReadings::from_snapshot(&snapshot);
        assert_eq!(readings.wear, Some(false));
        assert_eq!(readings.g2_ota.as_deref(), Some("Updating · 64%"));
        assert_eq!(
            readings.ring,
            [
                ("State", "Disconnected"),
                ("Battery", "0% · Charging"),
                ("Wear", "Off"),
                ("Steps", "0"),
                ("HR", "0 bpm"),
                ("SpO₂", "98%"),
                ("HRV", "42 ms"),
                ("Temp", "34.5 °C"),
                ("DFU", "Updating · 38%"),
            ]
            .map(|(label, value)| (label, value.to_owned())),
        );

        let readings = DeviceReadings::from_snapshot(&json!({
            "r1": {
                "connected": true,
                "executor": {
                    "pc": 65536, "firmware_path": "/firmware/ring/application.bin",
                    "shim": {"deviceName": "Even R1"},
                },
            },
        }));
        assert_eq!(readings.wear, None);
        assert_eq!(readings.g2_ota, None);
        assert_eq!(readings.ring[4], ("HR", "—".into()));
        assert_eq!(
            readings.ring[8..],
            [
                ("Executor", "renode"),
                ("PC", "0x10000"),
                ("Firmware", "application.bin"),
                ("BLE name", "Even R1"),
            ]
            .map(|(label, value)| (label, value.to_owned())),
        );
    }

    #[test]
    fn device_readings_follow_the_firmware_once_the_clock_runs_after_an_injection() {
        let Some((host, mut events)) = ring_host(BridgeMode::Off) else {
            return;
        };
        let first = collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Readings(_))
        });
        let Some(HostEvent::Readings(initial)) = first.last() else {
            panic!("no initial device readings");
        };
        let worn = !initial.wear.unwrap_or(false);
        host.set_running(false);
        collect_until(
            &mut events,
            HANG,
            |e| matches!(e, HostEvent::Clock(stats) if !stats.running),
        );
        host.input(DeviceInput::RingWorn(worn));
        host.set_running(true);
        let changed = collect_until(
            &mut events,
            HANG,
            |e| matches!(e, HostEvent::Readings(readings) if readings.wear == Some(worn)),
        );
        assert!(matches!(
            changed.last(),
            Some(HostEvent::Readings(readings)) if readings.wear == Some(worn)
        ));
    }

    fn host_with(emulator: EmulatorConfig, bridge: BridgeMode, realtime: bool) -> Spawned {
        HostHandle::spawn(HostConfig {
            emulator,
            bridge,
            slice_ms: DEFAULT_SLICE_MS,
            realtime,
        })
    }

    /// The wall time a run may take: `limit`, or twice what the firmware alone needs for the
    /// same device time when the machine is too loaded to keep up.
    fn loaded_limit(limit: Duration, unpaced: Duration) -> Duration {
        limit.max(unpaced * 2)
    }

    /// Collects events until `done` holds or the deadline passes.
    fn collect_until(
        events: &mut mpsc::Receiver<HostEvent>,
        timeout: Duration,
        mut done: impl FnMut(&HostEvent) -> bool,
    ) -> Vec<HostEvent> {
        let deadline = Instant::now() + timeout;
        let mut seen = Vec::new();
        while Instant::now() < deadline {
            match events.try_recv() {
                Ok(event) => {
                    let stop = done(&event);
                    seen.push(event);
                    if stop {
                        return seen;
                    }
                }
                Err(mpsc::TryRecvError::Closed) => break,
                Err(mpsc::TryRecvError::Empty) => std::thread::sleep(Duration::from_millis(5)),
            }
        }
        panic!(
            "condition not met within {timeout:?}; saw {} events",
            seen.len()
        );
    }

    #[test]
    fn shutdown_releases_event_backpressure_with_the_receiver_still_alive() {
        let (stop, stop_rx) = oneshot::channel();
        let (mut events, _receiver) = mpsc::channel(1);
        while events
            .try_send(HostEvent::Lifecycle(Lifecycle::Booting))
            .is_ok()
        {}
        let out = Outbox {
            events: Mutex::new(events),
            stop: stop_rx.shared(),
        };

        let (done, exited) = std_mpsc::channel();
        let sender = std::thread::spawn(move || {
            out.send(HostEvent::Lifecycle(Lifecycle::Stopped));
            done.send(()).unwrap();
        });
        assert_eq!(
            exited.recv_timeout(Duration::from_millis(50)),
            Err(std_mpsc::RecvTimeoutError::Timeout),
        );
        drop(stop);
        exited.recv_timeout(HANG).unwrap();
        sender.join().unwrap();
    }

    #[test]
    fn virtual_time_runs_at_wall_speed_without_input() {
        let Some((_host, mut events)) = glasses_host() else {
            return;
        };
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Ready(_)))
        });
        let booted = futures::executor::block_on(_host.call(|session| session.time_ms())).unwrap();
        let started = Instant::now();
        let seen = collect_until(
            &mut events,
            HANG,
            |e| matches!(e, HostEvent::Clock(stats) if stats.time_ms >= booted + 600),
        );
        let wall = started.elapsed();
        assert!(
            wall >= Duration::from_millis(400),
            "the pacer let 600 ms of virtual time pass in {wall:?}"
        );
        assert!(
            seen.iter()
                .any(|e| matches!(e, HostEvent::Frame(f) if f.is_firmware()))
        );
    }

    #[test]
    fn virtual_time_runs_ahead_of_wall_time_when_not_realtime() {
        let Some(config) = common::r1_config("GPUI host") else {
            return;
        };
        let (_host, mut events) = host_with(config, BridgeMode::Off, false);
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Ready(_)))
        });
        let (booted, unpaced) = futures::executor::block_on(_host.call(|session| {
            let started = Instant::now();
            let booted = session.advance_ms(3000).unwrap();
            (booted, started.elapsed())
        }))
        .unwrap();
        let started = Instant::now();
        collect_until(
            &mut events,
            HANG,
            |e| matches!(e, HostEvent::Clock(stats) if stats.time_ms >= booted + 3000),
        );
        let wall = started.elapsed();
        // A machine too loaded to run the firmware ahead of wall time cannot show the difference.
        assert!(
            wall < Duration::from_secs(3) || unpaced * 2 > Duration::from_secs(3),
            "3 s of virtual time took {wall:?} without the pacer, the firmware alone {unpaced:?}"
        );
    }

    #[test]
    fn a_call_that_runs_device_time_leaves_the_clock_at_wall_speed() {
        let Some((host, mut events)) = ring_host(BridgeMode::Off) else {
            return;
        };
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Ready(_)))
        });
        let called = Instant::now();
        let after_call =
            futures::executor::block_on(host.call(|session| session.advance_ms(10_000)))
                .unwrap()
                .unwrap();
        let unpaced = called.elapsed() / 5;
        let started = Instant::now();
        collect_until(
            &mut events,
            HANG,
            |e| matches!(e, HostEvent::Clock(stats) if stats.time_ms >= after_call + 2000),
        );
        assert!(
            // Waiting for wall time to catch up with the call would take 10 s.
            started.elapsed() < loaded_limit(Duration::from_secs(8), unpaced),
            "2 s of device time took {:?} after the call",
            started.elapsed()
        );
    }

    #[test]
    fn a_restart_sends_the_lens_again() {
        let Some((host, mut events)) = glasses_host() else {
            return;
        };
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Frame(_))
        });
        host.restart();
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Ready(_)))
        });
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Frame(_))
        });
    }

    fn advances(steps: usize, ms: i64) -> ScenarioRun {
        ScenarioRun::new(&json!({
            "steps": vec![json!({"op": "advance", "ms": ms}); steps],
        }))
    }

    #[test]
    fn a_scenario_runs_in_units_with_the_host_served_between_them() {
        let Some((host, mut events)) = ring_host(BridgeMode::Off) else {
            return;
        };
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Ready(_)))
        });
        let start = futures::executor::block_on(host.call(|session| session.time_ms())).unwrap();
        let end = start + 3 * 4_000;
        let outcome = host.run_scenario(advances(3, 4_000));
        let mut times = Vec::new();
        let mut call = None;
        collect_until(&mut events, HANG, |e| {
            if let HostEvent::Clock(stats) = e {
                times.push(stats.time_ms);
                if stats.time_ms > start && call.is_none() {
                    call = Some(host.call(|session| session.time_ms()));
                }
            }
            times.last().is_some_and(|t| *t >= end)
        });
        let during = times
            .iter()
            .filter(|t| (start + 1..end).contains(*t))
            .count();
        assert!(during >= 3, "clock reports while it ran: {times:?}");
        let called_at = futures::executor::block_on(call.unwrap()).unwrap();
        assert!(called_at < end, "the call waited for the whole scenario");
        assert!(futures::executor::block_on(outcome).unwrap().is_ok());
    }

    #[test]
    fn a_pause_or_a_restart_cancels_a_scenario() {
        let Some((host, mut events)) = ring_host(BridgeMode::Off) else {
            return;
        };
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Ready(_)))
        });
        let paused = host.run_scenario(advances(20, 1000));
        host.set_running(false);
        host.set_running(true);
        let restarted = host.run_scenario(advances(20, 1000));
        host.restart();
        for (outcome, why) in [(paused, "paused"), (restarted, "restarted")] {
            let error = futures::executor::block_on(outcome).unwrap().unwrap_err();
            assert!(error.contains(why), "{error}");
        }
    }

    #[test]
    fn a_scenario_is_refused_while_the_clock_is_paused() {
        let Some((host, mut events)) = ring_host(BridgeMode::Off) else {
            return;
        };
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Ready(_)))
        });
        host.set_running(false);
        let before = futures::executor::block_on(host.call(|session| session.time_ms())).unwrap();
        let outcome = host.run_scenario(advances(1, 1000));
        let error = futures::executor::block_on(outcome).unwrap().unwrap_err();
        assert!(error.contains("paused"), "{error}");
        let after = futures::executor::block_on(host.call(|session| session.time_ms())).unwrap();
        assert_eq!(after, before);
    }

    #[test]
    fn a_device_reset_from_a_call_cancels_a_scenario() {
        let Some((host, mut events)) = ring_host(BridgeMode::Off) else {
            return;
        };
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Ready(_)))
        });
        let outcome = host.run_scenario(advances(1000, 1000));
        let reset = host.call(|session| session.reset(Some("r1")).map(|_| ()));
        futures::executor::block_on(reset).unwrap().unwrap();
        let error = futures::executor::block_on(outcome).unwrap().unwrap_err();
        assert!(error.contains("reset"), "{error}");
    }

    #[test]
    fn steps_that_run_no_device_time_leave_the_advance_chunk_alone() {
        let Some(config) = common::r1_config("GPUI scenario units") else {
            return;
        };
        let session = common::started(config);
        let wear =
            json!({"op": "inject", "device": "r1", "kind": "wear", "payload": {"worn": true}});
        let mut steps = vec![wear; 8];
        steps.push(json!({"op": "advance", "ms": 10_000}));
        let (reply, _outcome) = oneshot::channel();
        let run = ScenarioRun::new(&json!({ "steps": steps }));
        let mut scenario = Some(ActiveScenario::new(run, reply, DEFAULT_SLICE_MS));
        for _ in 0..8 {
            ActiveScenario::run_unit(&mut scenario, &session);
        }
        let active = scenario.as_ref().unwrap();
        assert_eq!(active.advance_ms, i64::from(DEFAULT_SLICE_MS));
        session.stop();
    }

    #[test]
    fn paused_clock_stays_put_and_step_advances_once() {
        let Some((host, mut events)) = ring_host(BridgeMode::Off) else {
            return;
        };
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Ready(_)))
        });
        host.set_running(false);
        let paused = collect_until(
            &mut events,
            HANG,
            |e| matches!(e, HostEvent::Clock(stats) if !stats.running),
        );
        let HostEvent::Clock(stats) = paused.last().unwrap() else {
            unreachable!()
        };
        let at = stats.time_ms;
        std::thread::sleep(Duration::from_millis(200));
        host.step(1000);
        let stepped = collect_until(
            &mut events,
            HANG,
            |e| matches!(e, HostEvent::Clock(stats) if stats.time_ms != at),
        );
        let HostEvent::Clock(stats) = stepped.last().unwrap() else {
            unreachable!()
        };
        assert_eq!(stats.time_ms, at + 1000);
    }

    #[test]
    fn input_is_applied_and_reaches_the_event_log() {
        let Some(config) = common::both_config("GPUI host input") else {
            return;
        };
        let (host, mut events) = host_with(config, BridgeMode::Off, true);
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Ready(_)))
        });
        host.input(DeviceInput::Touchpad(TouchGesture::Double));
        host.input(DeviceInput::Ring(RingGesture::SwipeUp));
        let mut reports = Vec::new();
        collect_until(&mut events, Duration::from_secs(30), |e| {
            if let HostEvent::InputApplied(report) = e {
                reports.push(report.clone());
            }
            reports.len() == 2
        });
        assert_eq!(
            reports[0].input,
            DeviceInput::Touchpad(TouchGesture::Double)
        );
        assert_eq!(reports[1].input, DeviceInput::Ring(RingGesture::SwipeUp));
        assert!(reports.iter().all(|r| r.result.is_ok()), "{reports:?}");
        let touch = host.call(|session| {
            session
                .events_since(0, Some("g2"), 10_000)
                .into_iter()
                .any(|e| e.to_string().contains("double_click"))
        });
        assert!(futures::executor::block_on(touch).unwrap());
    }

    #[test]
    fn the_speed_stays_shown_across_an_input() {
        let Some((host, mut events)) = glasses_host() else {
            return;
        };
        collect_until(
            &mut events,
            HANG,
            |e| matches!(e, HostEvent::Clock(stats) if stats.speed.is_some()),
        );
        host.input(DeviceInput::Touchpad(TouchGesture::Click));
        let mut applied = false;
        let seen = collect_until(&mut events, HANG, |e| {
            applied |= matches!(e, HostEvent::InputApplied(_));
            applied && matches!(e, HostEvent::Clock(_))
        });
        let Some(HostEvent::Clock(stats)) = seen.last() else {
            unreachable!()
        };
        assert!(stats.speed.is_some(), "the speed chip blanked");
    }

    #[test]
    fn calls_run_on_the_host_and_fail_without_a_session() {
        let Some((host, mut events)) = ring_host(BridgeMode::Off) else {
            return;
        };
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Ready(_)))
        });
        let backend = futures::executor::block_on(
            host.call(|session| session.status()["backend"].as_str().map(str::to_string)),
        );
        assert_eq!(backend.unwrap().as_deref(), Some("renode"));

        let (broken, mut events) = HostHandle::spawn(HostConfig {
            // No firmware, so no session.
            emulator: EmulatorConfig::default(),
            bridge: BridgeMode::Off,
            slice_ms: DEFAULT_SLICE_MS,
            realtime: true,
        });
        collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Lifecycle(Lifecycle::Failed(_)))
        });
        assert!(futures::executor::block_on(broken.call(|_| ())).is_err());
    }

    #[test]
    fn loopback_bridge_reports_its_address_and_clients() {
        let Some((_host, mut events)) = ring_host(BridgeMode::Loopback { port: Some(0) }) else {
            return;
        };
        let seen = collect_until(&mut events, HANG, |e| {
            matches!(e, HostEvent::Bridge(_))
        });
        let Some(HostEvent::Bridge(BridgeStatus::Listening(info))) = seen.last() else {
            panic!("bridge did not start: {:?}", seen.last());
        };
        assert!(info.url.starts_with("ws://127.0.0.1:"));
        assert_eq!(info.pairing_code.len(), 8);
        assert!(!info.lan);
        assert_eq!(info.clients, 0);
    }
}
