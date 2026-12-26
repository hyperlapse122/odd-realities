//! GPUI side of the host thread: the state every window renders, and the commands they send.

use crate::attend::Owner;
use crate::host::{
    BridgeStatus, ClockStats, DeviceInput, DeviceReadings, HostConfig, HostEvent, HostHandle,
    InputReport, LensFrame, Lifecycle, ScenarioOutcome,
};
use crate::wake::{self, WakeOutcome};
use even_emulator_core::backend::BootStage;
use even_emulator_core::harness::Stop;
use even_emulator_core::session::{EmulatorSession, ScenarioRun};
use futures::{
    StreamExt,
    channel::{mpsc, oneshot},
};
use gpui_kit::{AppContext as _, Context, Entity, Subscription, Task};
use serde_json::Value;
use std::collections::VecDeque;
use std::future::Future;
use std::time::Duration;

/// Coalesce incoming events before the next redraw.
const DRAIN_INTERVAL: Duration = Duration::from_millis(16);
const DRAIN_BATCH: usize = 8;
const EVENT_CAPACITY: usize = 20_000;
const QUIT_WAIT: Duration = Duration::from_secs(3);

/// Why the devices were not asked, or did not answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// Only the attended test may change the devices.
    Attended,
    /// There is no session, or the host stopped first.
    NotRunning,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(match self {
            Self::Attended => "an attended test is in progress",
            Self::NotRunning => "the devices are not running",
        })
    }
}

pub struct DeviceHost {
    handle: HostHandle,
    config: HostConfig,
    lifecycle: Lifecycle,
    stage: Option<BootStage>,
    clock: ClockStats,
    readings: DeviceReadings,
    /// A run or pause the host has not confirmed yet, shown in place of `clock.running`.
    requested_running: Option<bool>,
    bridge: BridgeStatus,
    lens: Option<LensFrame>,
    /// False after the firmware reports closing the display, until it opens it again.
    display_on: bool,
    last_input: Option<InputReport>,
    /// The glasses' answer to the last Hey Even; kept until the next one.
    wake: Option<WakeOutcome>,
    feed: Entity<EventFeed>,
    /// The attended test that owns the devices, if one does.
    owner: Option<Owner>,
    _drain: Task<()>,
    _quit: Subscription,
}

impl DeviceHost {
    /// With an `owner` the clock stands still and everything else that would change the devices
    /// is refused.
    pub fn new(config: HostConfig, owner: Option<Owner>, cx: &mut Context<Self>) -> Self {
        let (handle, events) = HostHandle::spawn(config.clone());
        // The host takes this before its first slice, so no device time passes outside the run.
        let paused = owner.is_some() && handle.set_running(false);
        let feed = cx.new(|_| EventFeed::default());
        let quit = cx.on_app_quit(|this, _| {
            // Ahead of the shutdown, which removes the logs the report keeps.
            let verdict = this
                .owner
                .as_ref()
                .map(|owner| owner.evidence.conclude(Some(Stop::Closed)));
            this.handle.shutdown(QUIT_WAIT);
            // A GPUI app exits with 0 on its own.
            if let (Some(owner), Some(verdict)) = (&this.owner, verdict) {
                (owner.exit)(verdict);
            }
            async {}
        });
        Self {
            handle,
            config,
            lifecycle: Lifecycle::Booting,
            stage: None,
            clock: ClockStats {
                running: true,
                ..ClockStats::default()
            },
            requested_running: paused.then_some(false),
            readings: DeviceReadings::default(),
            bridge: BridgeStatus::Off,
            lens: None,
            display_on: true,
            last_input: None,
            wake: None,
            feed,
            owner,
            _drain: Self::drain_events(events, cx),
            _quit: quit,
        }
    }

    pub fn attended(&self) -> bool {
        self.owner.is_some()
    }

    fn drain_events(mut events: mpsc::Receiver<HostEvent>, cx: &mut Context<Self>) -> Task<()> {
        cx.spawn(async move |this, cx| {
            while let Some(first) = events.next().await {
                cx.background_executor().timer(DRAIN_INTERVAL).await;
                let mut batch = vec![first];
                while batch.len() < DRAIN_BATCH {
                    let Ok(event) = events.try_recv() else {
                        break;
                    };
                    batch.push(event);
                }
                if this.update(cx, |this, cx| this.apply(batch, cx)).is_err() {
                    break;
                }
            }
        })
    }

    /// Replaces the host with a new one. The old host shuts down first, so its bridge port is
    /// free again.
    pub fn relaunch(&mut self, cx: &mut Context<Self>) {
        if self.attended() {
            return;
        }
        self.handle.shutdown(QUIT_WAIT);
        self.feed.update(cx, |feed, _| feed.begin_session());
        let (handle, events) = HostHandle::spawn(self.config.clone());
        self.handle = handle;
        self._drain = Self::drain_events(events, cx);
        self.lifecycle = Lifecycle::Booting;
        self.stage = None;
        self.clock = ClockStats {
            running: true,
            ..ClockStats::default()
        };
        self.requested_running = None;
        self.readings = DeviceReadings::default();
        self.bridge = BridgeStatus::Off;
        self.lens = None;
        self.display_on = true;
        self.last_input = None;
        self.wake = None;
        cx.notify();
    }

    fn apply(&mut self, batch: Vec<HostEvent>, cx: &mut Context<Self>) {
        let mut changed = false;
        let mut new_events = Vec::new();
        for event in batch {
            match event {
                HostEvent::Lifecycle(lifecycle) => {
                    if !matches!(lifecycle, Lifecycle::Ready(_)) {
                        self.readings = DeviceReadings::default();
                    }
                    self.lifecycle = lifecycle;
                    changed = true;
                }
                HostEvent::Logs(logs) => {
                    if let Some(owner) = &self.owner {
                        owner.evidence.attach(logs);
                    }
                }
                HostEvent::Stage(stage) => {
                    self.stage = Some(stage);
                    changed = true;
                }
                // Only the newest frame of a batch is shown.
                HostEvent::Frame(frame) => {
                    self.lens = Some(frame);
                    changed = true;
                }
                HostEvent::Clock(stats) => {
                    if self.requested_running == Some(stats.running) {
                        self.requested_running = None;
                    }
                    if self.clock != stats {
                        self.clock = stats;
                        changed = true;
                    }
                }
                HostEvent::Readings(readings) => {
                    if self.readings != readings {
                        self.readings = readings;
                        changed = true;
                    }
                }
                HostEvent::Events(events) => {
                    if let Some(on) = events.iter().rev().find_map(display_power) {
                        changed |= self.display_on != on;
                        self.display_on = on;
                    }
                    if self.wake == Some(WakeOutcome::Waiting)
                        && let Some(outcome) = events.iter().find_map(wake::classify)
                    {
                        self.wake = Some(outcome);
                        changed = true;
                    }
                    new_events.extend(events);
                }
                HostEvent::Bridge(status) => {
                    self.bridge = status;
                    changed = true;
                }
                HostEvent::InputApplied(report) => {
                    if report.input == DeviceInput::HeyEven {
                        self.wake = report.result.is_ok().then_some(WakeOutcome::Waiting);
                    }
                    self.last_input = Some(report);
                    changed = true;
                }
            }
        }
        if !new_events.is_empty() {
            self.feed.update(cx, |feed, cx| feed.extend(new_events, cx));
        }
        if changed {
            cx.notify();
        }
    }

    pub fn can_send_mic(&self) -> bool {
        self.config.emulator.g2_dual_firmware
            && self.is_running()
            && matches!(&self.lifecycle, Lifecycle::Ready(info) if info.backend == "renode" && info.has("g2"))
    }

    pub fn lifecycle(&self) -> &Lifecycle {
        &self.lifecycle
    }

    pub fn readings(&self) -> &DeviceReadings {
        &self.readings
    }

    pub fn is_ready(&self) -> bool {
        matches!(self.lifecycle, Lifecycle::Ready(_))
    }

    pub fn stage(&self) -> Option<BootStage> {
        self.stage
    }

    pub fn clock(&self) -> &ClockStats {
        &self.clock
    }

    /// Whether the devices run, counting a run or pause the host is still applying.
    pub fn is_running(&self) -> bool {
        self.requested_running.unwrap_or(self.clock.running)
    }

    pub fn bridge(&self) -> &BridgeStatus {
        &self.bridge
    }

    pub fn lens(&self) -> Option<&LensFrame> {
        self.lens.as_ref()
    }

    /// False while the firmware has the display off; the lens frame is dark then.
    pub fn display_on(&self) -> bool {
        self.display_on
    }

    pub fn last_input(&self) -> Option<&InputReport> {
        self.last_input.as_ref()
    }

    pub fn wake_outcome(&self) -> Option<&WakeOutcome> {
        self.wake.as_ref()
    }

    pub fn feed(&self) -> &Entity<EventFeed> {
        &self.feed
    }

    pub fn set_running(&mut self, running: bool, cx: &mut Context<Self>) {
        if !self.attended() && self.is_running() != running && self.handle.set_running(running) {
            self.requested_running = Some(running);
            cx.notify();
        }
    }

    pub fn step(&self, ms: u32) {
        if !self.attended() {
            self.handle.step(ms);
        }
    }

    pub fn input(&mut self, input: DeviceInput, cx: &mut Context<Self>) {
        if !self.attended() && self.is_ready() && !self.handle.input(input) {
            self.apply(
                vec![HostEvent::InputApplied(InputReport {
                    input,
                    result: Err("The device host could not queue the input.".into()),
                    queued_ms: 0.0,
                    apply_ms: 0.0,
                })],
                cx,
            );
        }
    }

    pub fn restart(&mut self, cx: &mut Context<Self>) {
        if !self.attended()
            && (self.is_ready() || matches!(self.lifecycle, Lifecycle::Failed(_)))
            && self.handle.restart()
        {
            self.lifecycle = Lifecycle::Booting;
            cx.notify();
        }
    }

    /// Runs `f` on the host thread between slices. Resolves to `None` when the host has no
    /// session or has stopped.
    pub fn call<R, F>(&self, f: F) -> impl Future<Output = Option<R>> + use<R, F>
    where
        R: Send + 'static,
        F: FnOnce(&EmulatorSession) -> R + Send + 'static,
    {
        let reply = self.handle.call(f);
        async move { reply.await.ok() }
    }

    /// `call` for a window that changes the devices. An attended test refuses it, and `f` does
    /// not run.
    pub fn change<R, F>(&self, f: F) -> impl Future<Output = Result<R, Refused>> + use<R, F>
    where
        R: Send + 'static,
        F: FnOnce(&EmulatorSession) -> R + Send + 'static,
    {
        self.unless_attended(|handle| handle.call(f))
    }

    /// See `HostHandle::run_scenario`.
    pub fn run_scenario(
        &self,
        run: ScenarioRun,
    ) -> impl Future<Output = Result<ScenarioOutcome, Refused>> + use<> {
        self.unless_attended(|handle| handle.run_scenario(run))
    }

    fn unless_attended<R, A>(&self, ask: A) -> impl Future<Output = Result<R, Refused>> + use<R, A>
    where
        A: FnOnce(&HostHandle) -> oneshot::Receiver<R>,
    {
        let reply = if self.attended() {
            Err(Refused::Attended)
        } else {
            Ok(ask(&self.handle))
        };
        async move { reply?.await.map_err(|_| Refused::NotRunning) }
    }
}

/// The `on` flag of a G2 `display`/`power` event.
fn display_power(event: &Value) -> Option<bool> {
    (event["channel"] == "display" && event["kind"] == "power")
        .then(|| event["data"]["on"].as_bool())
        .flatten()
}

/// The newest session events, oldest first. Its own entity so the event and log windows
/// re-render on new events and the device window does not.
#[derive(Default)]
pub struct EventFeed {
    events: VecDeque<Value>,
    dropped: u64,
    last_sequence: u64,
    missed: u64,
}

impl EventFeed {
    fn begin_session(&mut self) {
        self.last_sequence = 0;
    }

    /// Includes events lost upstream, which never occupied a row in this feed.
    pub fn total_dropped(&self) -> u64 {
        self.dropped.saturating_add(self.missed)
    }

    fn extend(&mut self, events: Vec<Value>, cx: &mut Context<Self>) {
        // The session can evict events before the host reads its next page.
        // Its unfiltered sequence starts at one and survives a UI clear.
        for event in &events {
            if let Some(seq) = event["seq"].as_u64() {
                let gap = seq.saturating_sub(self.last_sequence).saturating_sub(1);
                self.missed = self.missed.saturating_add(gap);
                self.last_sequence = self.last_sequence.max(seq);
            }
        }
        self.events.extend(events);
        let overflow = self.events.len().saturating_sub(EVENT_CAPACITY);
        if overflow > 0 {
            self.events.drain(..overflow);
            self.dropped += overflow as u64;
        }
        cx.notify();
    }

    pub fn events(&self) -> &VecDeque<Value> {
        &self.events
    }

    /// Events older than the window's capacity that are no longer kept.
    pub fn dropped(&self) -> u64 {
        self.dropped
    }

    pub fn clear(&mut self, cx: &mut Context<Self>) {
        self.dropped += self.events.len() as u64;
        self.events.clear();
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::{BridgeMode, DEFAULT_SLICE_MS};
    use even_emulator_core::config::EmulatorConfig;
    use gpui_kit::TestAppContext;
    use serde_json::json;

    #[gpui_kit::test]
    fn feed_counts_session_eviction_and_retains_its_cursor_on_clear(cx: &mut TestAppContext) {
        let feed = cx.new(|_| EventFeed::default());
        feed.update(cx, |feed, cx| {
            feed.extend(vec![json!({"seq": 3}), json!({"seq": 4})], cx);
            assert_eq!(feed.total_dropped(), 2);
            assert_eq!(feed.dropped(), 0);
            feed.clear(cx);
            feed.extend(vec![json!({"seq": 5}), json!({"seq": 8})], cx);
            assert_eq!(feed.total_dropped(), 6);
            assert_eq!(feed.dropped(), 2);
            assert_eq!(feed.events().len(), 2);
            feed.extend((9..=20_009).map(|seq| json!({"seq": seq})).collect(), cx);
            assert_eq!(feed.total_dropped(), 9);
            assert_eq!(feed.dropped(), 5);
            feed.begin_session();
            feed.extend(vec![json!({"seq": 4})], cx);
            assert_eq!(feed.total_dropped(), 13);
            assert_eq!(feed.dropped(), 6);
            assert_eq!(feed.events().len(), 20_000);
        });
    }

    fn power(on: bool) -> Value {
        json!({"seq": 1, "time_ms": 0, "device": "g2", "channel": "display", "kind": "power",
               "data": {"on": on}})
    }

    #[gpui_kit::test]
    fn follows_the_display_power_the_firmware_reports(cx: &mut TestAppContext) {
        cx.executor().allow_parking();
        // Without firmware the host thread fails at once; these tests apply events by hand.
        let config = HostConfig {
            emulator: EmulatorConfig::default(),
            bridge: BridgeMode::Off,
            slice_ms: DEFAULT_SLICE_MS,
            realtime: true,
        };
        let host = cx.new(|cx| DeviceHost::new(config, None, cx));
        let display_on = |cx: &mut TestAppContext| host.read_with(cx, |host, _| host.display_on());
        assert!(display_on(cx), "on until the firmware says otherwise");

        host.update(cx, |host, cx| {
            host.apply(vec![HostEvent::Events(vec![power(true), power(false)])], cx)
        });
        assert!(!display_on(cx));
        host.update(cx, |host, cx| {
            host.apply(vec![HostEvent::Events(vec![power(true)])], cx)
        });
        assert!(display_on(cx));
    }

    fn heyeven_report(result: Result<(), String>) -> HostEvent {
        HostEvent::InputApplied(InputReport {
            input: DeviceInput::HeyEven,
            result,
            queued_ms: 0.0,
            apply_ms: 0.0,
        })
    }

    #[gpui_kit::test]
    fn the_first_answer_after_a_hey_even_is_kept_until_the_next_one(cx: &mut TestAppContext) {
        cx.executor().allow_parking();
        // Without firmware the host thread fails at once; these tests apply events by hand.
        let config = HostConfig {
            emulator: EmulatorConfig::default(),
            bridge: BridgeMode::Off,
            slice_ms: DEFAULT_SLICE_MS,
            realtime: true,
        };
        let host = cx.new(|cx| DeviceHost::new(config, None, cx));
        let outcome =
            |cx: &mut TestAppContext| host.read_with(cx, |host, _| host.wake_outcome().cloned());
        let refusal = json!({"seq": 1, "time_ms": 0, "device": "g2", "channel": "uart",
                             "kind": "uart1", "data": {"line": "(1)warn: can not wake evenai"}});
        let apply = |cx: &mut TestAppContext, events: Vec<HostEvent>| {
            host.update(cx, |host, cx| host.apply(events, cx))
        };

        apply(cx, vec![HostEvent::Events(vec![refusal.clone()])]);
        assert_eq!(outcome(cx), None, "no wake was asked for");

        apply(cx, vec![heyeven_report(Ok(()))]);
        assert_eq!(outcome(cx), Some(WakeOutcome::Waiting));

        apply(
            cx,
            vec![HostEvent::Events(vec![power(true), refusal.clone()])],
        );
        let refused = WakeOutcome::Refused("warn: can not wake evenai".into());
        assert_eq!(outcome(cx), Some(refused.clone()));

        apply(
            cx,
            vec![
                HostEvent::InputApplied(InputReport {
                    input: DeviceInput::Touchpad(crate::host::TouchGesture::Click),
                    result: Ok(()),
                    queued_ms: 0.0,
                    apply_ms: 0.0,
                }),
                HostEvent::Events(vec![refusal]),
            ],
        );
        assert_eq!(outcome(cx), Some(refused), "other input keeps the answer");

        apply(cx, vec![heyeven_report(Err("down".into()))]);
        assert_eq!(outcome(cx), None, "a failed send has no answer to wait for");
    }
}
