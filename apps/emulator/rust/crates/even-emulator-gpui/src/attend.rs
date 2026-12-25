//! `--attend`: one test scenario, run with a person. The runner moves the devices and nothing
//! else does, so device time and the lens stay what an unattended run sees. The card says what
//! it is waiting for.

use crate::device_host::DeviceHost;
use crate::host::{DeviceInput, Lifecycle, RingGesture, TouchGesture};
use even_emulator_core::harness::run::Rejected;
use even_emulator_core::harness::watchdog::{Watchdog, exit_now};
use even_emulator_core::harness::{Answer, Evidence, Job, Mode, Run, Stop, Turn, Verdict};
use even_emulator_core::session::EmulatorSession;
use gpui_kit::component::{
    ActiveTheme as _, Icon, IconName, Sizable as _, StyledExt as _,
    button::{Button, ButtonVariants as _},
    clipboard::Clipboard,
    h_flex,
    label::Label,
    tag::Tag,
    v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, App, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _,
    Render, SharedString, Styled as _, Subscription, TestSupportExt as _, Window, div, rems,
};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicUsize;

const SIGINT: i32 = 2;
const SIGTERM: i32 = 15;

/// An attended run that is ready to start: its result folder is open and the time limit and
/// signals are watched.
pub struct Setup {
    job: Job,
    evidence: Evidence,
    run: Run,
    watchdog: Watchdog,
}

impl Setup {
    /// Fails with the exit code once the reason is printed.
    pub fn new(job: Job) -> Result<Self, i32> {
        let could_not_run = Verdict::CouldNotRun.exit_code();
        let (evidence, run) = job.open(Mode::Attended, false).map_err(|err| {
            eprintln!("cannot write {}: {err}", job.folder.display());
            could_not_run
        })?;
        let signal = Arc::new(AtomicUsize::new(0));
        for number in [SIGINT, SIGTERM] {
            signal_hook::flag::register_usize(number, signal.clone(), number as usize).map_err(
                |err| {
                    eprintln!("cannot watch signals: {err}");
                    could_not_run
                },
            )?;
        }
        if let Some(why) = job.blocker() {
            return Err(evidence.conclude(Some(Stop::CouldNotRun(why))).exit_code());
        }
        let watched = evidence.clone();
        let watchdog = Watchdog::start(job.timeout, signal, move |stop| {
            // The device host may be stuck, so nothing waits for it. Renode ends with this
            // process.
            exit_now(watched.conclude(Some(stop)).exit_code())
        });
        Ok(Self {
            job,
            evidence,
            run,
            watchdog,
        })
    }

    pub fn evidence(&self) -> Evidence {
        self.evidence.clone()
    }
}

/// Ends a run that cannot be shown to anyone.
pub(crate) fn abandon(evidence: &Evidence, why: &str) {
    exit_now(
        evidence
            .conclude(Some(Stop::CouldNotRun(why.into())))
            .exit_code(),
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Phase {
    /// The devices are booting or running a step.
    Working,
    Input {
        input: DeviceInput,
        ask: SharedString,
    },
    Look {
        ask: SharedString,
    },
    Done(Outcome),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Outcome {
    verdict: Verdict,
    counts: SharedString,
    reason: Option<SharedString>,
}

pub struct Attendance {
    host: Entity<DeviceHost>,
    evidence: Evidence,
    watchdog: Watchdog,
    scenario: SharedString,
    folder: PathBuf,
    /// `None` while the device thread has it.
    run: Option<Run>,
    phase: Phase,
    /// The step the card names, which is also the last one the evidence was captured at.
    step: Option<usize>,
    total: usize,
    note: Option<SharedString>,
    started: bool,
    _observe: Subscription,
}

impl Attendance {
    pub fn new(host: Entity<DeviceHost>, setup: Setup, cx: &mut Context<Self>) -> Self {
        let observe = cx.observe(&host, |this, _, cx| this.follow(cx));
        Self {
            host,
            evidence: setup.evidence,
            watchdog: setup.watchdog,
            scenario: setup.job.source.id().into(),
            folder: std::path::absolute(&setup.job.folder).unwrap_or(setup.job.folder),
            total: setup.run.len(),
            run: Some(setup.run),
            phase: Phase::Working,
            step: None,
            note: None,
            started: false,
            _observe: observe,
        }
    }

    /// Starts the run once the devices are up, and ends it if they are lost.
    fn follow(&mut self, cx: &mut Context<Self>) {
        if matches!(self.phase, Phase::Done(_)) {
            return;
        }
        match self.host.read(cx).lifecycle() {
            Lifecycle::Ready(_) if !self.started => {
                self.started = true;
                let folder = self.folder.clone();
                self.on_devices(cx, move |_, session| session.set_scenario_base(folder));
            }
            Lifecycle::Failed(message) => {
                let why = message.clone();
                self.finish(Some(Stop::CouldNotRun(why)), cx);
            }
            _ => {}
        }
    }

    /// Takes the next step, or waits for the person.
    fn drive(&mut self, cx: &mut Context<Self>) {
        let Some(run) = &self.run else {
            return;
        };
        let phase = match run.turn() {
            Turn::Work => return self.on_devices(cx, |run, session| run.work(session)),
            Turn::Done => return self.finish(None, cx),
            Turn::NeedsInput { input, ask } => Phase::Input {
                input,
                ask: ask.to_string().into(),
            },
            Turn::NeedsLook { ask } => Phase::Look {
                ask: ask.to_string().into(),
            },
        };
        // The time limit covers the automatic steps only.
        self.watchdog.pause();
        self.phase = phase;
        cx.notify();
    }

    /// Runs `act` on the device thread, records what it did, then goes on.
    fn on_devices(
        &mut self,
        cx: &mut Context<Self>,
        act: impl FnOnce(&mut Run, &EmulatorSession) + Send + 'static,
    ) {
        let Some(mut run) = self.run.take() else {
            return;
        };
        self.watchdog.resume();
        self.phase = Phase::Working;
        cx.notify();
        let evidence = self.evidence.clone();
        let captured = self.started.then_some(self.step).flatten();
        let reply = self.host.read(cx).call(move |session| {
            act(&mut run, session);
            evidence.progress(&run);
            if run.current() != captured || captured.is_none() {
                evidence.capture(session);
            }
            run
        });
        cx.spawn(async move |this, cx| {
            let reply = reply.await;
            this.update(cx, |this, cx| match reply {
                Some(run) => {
                    this.step = run.current();
                    this.run = Some(run);
                    this.drive(cx);
                }
                None => this.finish(
                    Some(Stop::CouldNotRun("the device thread dropped a step".into())),
                    cx,
                ),
            })
            .ok();
        })
        .detach();
    }

    fn finish(&mut self, stop: Option<Stop>, cx: &mut Context<Self>) {
        let verdict = self.evidence.conclude(stop);
        self.watchdog.disarm();
        let report = self.evidence.report();
        let counts = [
            ("passed", "passed"),
            ("failed", "failed"),
            ("skipped", "skipped"),
            ("unconfirmed", "unconfirmed"),
            ("not_run", "not run"),
        ]
        .iter()
        .filter_map(|(label, shown)| match report.count(label) {
            0 => None,
            n => Some(format!("{n} {shown}")),
        })
        .collect::<Vec<_>>()
        .join(" · ");
        self.phase = Phase::Done(Outcome {
            verdict,
            counts: counts.into(),
            reason: report.reason().map(Into::into),
        });
        self.note = None;
        cx.notify();
    }

    /// Gives the current step the person's answer. An answer it did not ask for reaches no
    /// device, and the card says so.
    pub fn answer(&mut self, answer: Answer, cx: &mut Context<Self>) -> bool {
        if matches!(self.phase, Phase::Done(_)) {
            self.note = Some("Not sent. The run has ended.".into());
            cx.notify();
            return false;
        }
        let checked = match &self.run {
            Some(run) => run.check(answer),
            None => {
                self.note = Some("Not sent. The devices are still working.".into());
                cx.notify();
                return false;
            }
        };
        match checked {
            Ok(()) => {
                self.note = None;
                self.on_devices(cx, move |run, session| {
                    // `check` accepted this answer for this step just before.
                    let _ = run.answer(answer, session);
                });
                true
            }
            Err(rejected) => {
                self.note = Some(refusal(answer, rejected).into());
                cx.notify();
                false
            }
        }
    }

    /// The state in words. A result adds an icon in its color; the words stay in the
    /// foreground color, which reads in both themes.
    fn state(&self, cx: &App) -> AnyElement {
        let theme = cx.theme();
        let (words, icon, color) = match &self.phase {
            Phase::Working => return Tag::secondary().small().child("Working").into_any_element(),
            Phase::Input { .. } | Phase::Look { .. } => {
                return Tag::primary().small().child("Your turn").into_any_element();
            }
            Phase::Done(outcome) => match outcome.verdict {
                Verdict::Passed => ("Passed", IconName::CircleCheck, theme.success),
                Verdict::Failed => ("Failed", IconName::CircleX, theme.danger),
                Verdict::Incomplete => ("Incomplete", IconName::TriangleAlert, theme.warning),
                Verdict::Interrupted(_) => ("Interrupted", IconName::TriangleAlert, theme.warning),
                Verdict::CouldNotRun => ("Could not run", IconName::CircleX, theme.danger),
            },
        };
        h_flex()
            .gap_1()
            .items_center()
            .text_sm()
            .font_semibold()
            .child(Icon::new(icon).small().text_color(color))
            .child(words)
            .into_any_element()
    }
}

fn refusal(answer: Answer, rejected: Rejected) -> String {
    match (answer, rejected) {
        (Answer::Input(got), Rejected::OtherInput { asked }) => format!(
            "{} was not sent. This step asks for {}.",
            got.label(),
            asked.label().to_lowercase()
        ),
        (Answer::Input(got), Rejected::NotAsked) => {
            format!("{} was not sent. This step asks for no input.", got.label())
        }
        _ => "This step does not take that answer.".into(),
    }
}

/// How to give `input`, with its key when it has one.
fn how_to(input: DeviceInput) -> &'static str {
    match input {
        DeviceInput::Touchpad(TouchGesture::Click) => "Press Space, or click the touchpad.",
        DeviceInput::Touchpad(TouchGesture::Double) => "Press Enter, or double-click the touchpad.",
        DeviceInput::Touchpad(TouchGesture::Triple) => "Press T, or triple-click the touchpad.",
        DeviceInput::Touchpad(TouchGesture::Long) => "Press L, or hold the touchpad.",
        DeviceInput::Touchpad(TouchGesture::ScrollUp) => "Press Up, or drag the touchpad left.",
        DeviceInput::Touchpad(TouchGesture::ScrollDown) => {
            "Press Down, or drag the touchpad right."
        }
        DeviceInput::Ring(RingGesture::Tap) => "Press R, or click the ring.",
        DeviceInput::Ring(_) => "Use the R1 ring below.",
        DeviceInput::RingWorn(_) => "Use the Worn switch on the ring card.",
        DeviceInput::HeyEven => "Press H, or use Hey Even.",
    }
}

impl Render for Attendance {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let muted = theme.muted_foreground;
        let position: SharedString = match (&self.phase, self.step) {
            (Phase::Done(_), _) => format!("{} · {} steps", self.scenario, self.total).into(),
            (_, Some(step)) => {
                format!("{} · step {} of {}", self.scenario, step + 1, self.total).into()
            }
            (_, None) => format!("{} · starting", self.scenario).into(),
        };
        let (headline, detail): (SharedString, SharedString) = match &self.phase {
            Phase::Working if self.step.is_none() => (
                "Starting the devices".into(),
                "Wait until the card asks for something.".into(),
            ),
            Phase::Working => (
                "Running".into(),
                "Wait until the card asks for something.".into(),
            ),
            Phase::Input { input, ask } => (
                ask.clone(),
                format!("{} S skips the step.", how_to(*input)).into(),
            ),
            Phase::Look { ask } => (ask.clone(), "Y matches, N differs, S skips.".into()),
            Phase::Done(outcome) => (
                outcome.counts.clone(),
                outcome
                    .reason
                    .clone()
                    .unwrap_or_else(|| "Every step passed.".into()),
            ),
        };
        let skip = || {
            Button::new("attend-skip")
                .small()
                .ghost()
                .label("Skip")
                .on_click(cx.listener(|this, _, _, cx| {
                    this.answer(Answer::Skip, cx);
                }))
        };
        // The height is fixed so that the ring card below stays put from step to step.
        v_flex()
            .id("attend-card")
            .test_support()
            .h(rems(17.))
            .flex_shrink_0()
            .overflow_hidden()
            .gap_2()
            .p_3()
            .w_full()
            .bg(theme.group_box)
            .border_1()
            .border_color(theme.primary)
            .rounded(theme.radius_lg)
            .child(
                h_flex()
                    .justify_between()
                    .items_center()
                    .child(Label::new("Attended test").text_sm().font_semibold())
                    .child(div().id("attend-state").child(self.state(cx))),
            )
            .child(Label::new(position).text_xs().text_color(muted))
            .child(
                div()
                    .id("attend-ask")
                    .h(rems(3.75))
                    .text_sm()
                    .font_semibold()
                    .line_clamp(3)
                    .child(headline),
            )
            .child(
                div()
                    .id("attend-detail")
                    .h(rems(2.5))
                    .text_xs()
                    .text_color(muted)
                    .line_clamp(2)
                    .text_ellipsis()
                    .child(detail),
            )
            .child(
                h_flex()
                    .id("attend-note")
                    .h(rems(2.5))
                    .gap_2()
                    .items_start()
                    .text_xs()
                    .when_some(self.note.clone(), |this, note| {
                        this.child(Icon::new(IconName::Info).small().flex_shrink_0())
                            .child(div().flex_1().min_w_0().line_clamp(2).child(note))
                    }),
            )
            .child(h_flex().h(rems(2.)).gap_2().items_center().map(|row| {
                match &self.phase {
                    Phase::Working => row,
                    Phase::Input { .. } => row.child(skip()),
                    Phase::Look { .. } => row
                        .child(
                            Button::new("attend-matches")
                                .small()
                                .primary()
                                .label("Matches")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.answer(Answer::Matches, cx);
                                })),
                        )
                        .child(
                            Button::new("attend-differs")
                                .small()
                                .outline()
                                .label("Differs")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.answer(Answer::Differs, cx);
                                })),
                        )
                        .child(skip()),
                    Phase::Done(_) => row
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_xs()
                                .child("Close the window to finish."),
                        )
                        .child(
                            Clipboard::new("attend-copy")
                                .value(SharedString::from(self.folder.display().to_string()))
                                .tooltip("Copy the results folder"),
                        ),
                }
            }))
    }
}
