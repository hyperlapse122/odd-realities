//! `--attend`: one test scenario, run with a person. The runner moves the devices and nothing
//! else does, so device time and the lens stay what an unattended run sees. The card says what
//! it is waiting for.

use crate::device_host::DeviceHost;
use crate::host::{DeviceInput, Lifecycle, RingGesture, TouchGesture};
use even_emulator_core::harness::{
    Answer, Evidence, Job, Mode, Run, Started, Stop, Turn, Verdict, Watchdog,
};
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

/// Ends the process with the run's verdict. Any thread may call it.
pub type Exit = Arc<dyn Fn(Verdict) + Send + Sync>;

/// The attended test that owns the devices, for whoever may have to end it.
#[derive(Clone)]
pub struct Owner {
    pub(crate) evidence: Evidence,
    pub(crate) exit: Exit,
}

impl Owner {
    pub(crate) fn end(&self, stop: Stop) {
        (self.exit)(self.evidence.conclude(Some(stop)));
    }
}

/// An attended run that is ready to start: its result folder is open and the time limit and
/// signals are watched.
pub struct Setup {
    job: Job,
    run: Run,
    watchdog: Watchdog,
    owner: Owner,
}

impl Setup {
    /// The error is the verdict of a run that cannot start; its reason has been printed.
    pub fn new(job: Job, exit: Exit) -> Result<Self, Verdict> {
        let from_watchdog = exit.clone();
        let Started {
            evidence,
            run,
            watchdog,
        } = job.start(Mode::Attended, false, move |verdict| from_watchdog(verdict))?;
        Ok(Self {
            job,
            run,
            watchdog,
            owner: Owner { evidence, exit },
        })
    }

    pub fn owner(&self) -> Owner {
        self.owner.clone()
    }
}

enum State {
    /// The devices are starting.
    Booting(Run),
    /// The device thread has the run. `step` is the one it had reached, `None` before the first.
    Working {
        step: Option<usize>,
    },
    /// The run waits for the person.
    Asking(Run),
    Done(Ending),
}

struct Ending {
    verdict: Verdict,
    counts: SharedString,
    reason: SharedString,
}

pub struct Attendance {
    host: Entity<DeviceHost>,
    evidence: Evidence,
    watchdog: Watchdog,
    scenario: SharedString,
    folder: PathBuf,
    total: usize,
    state: State,
    note: Option<SharedString>,
    _observe: Subscription,
}

impl Attendance {
    pub fn new(host: Entity<DeviceHost>, setup: Setup, cx: &mut Context<Self>) -> Self {
        let observe = cx.observe(&host, |this, _, cx| this.follow(cx));
        Self {
            host,
            folder: setup.owner.evidence.folder(),
            evidence: setup.owner.evidence,
            watchdog: setup.watchdog,
            scenario: setup.job.source.id().into(),
            total: setup.run.step_count(),
            state: State::Booting(setup.run),
            note: None,
            _observe: observe,
        }
    }

    /// Starts the run once the devices are up, and ends it if they are lost.
    fn follow(&mut self, cx: &mut Context<Self>) {
        match (self.host.read(cx).lifecycle(), &self.state) {
            (_, State::Done(_)) => {}
            (Lifecycle::Ready(_), State::Booting(_)) => {
                let folder = self.folder.clone();
                self.on_devices(cx, move |_, session| session.set_scenario_base(folder));
            }
            (Lifecycle::Failed(message), _) => {
                let why = message.clone();
                self.finish(Some(Stop::CouldNotRun(why)), cx);
            }
            _ => {}
        }
    }

    /// The step the card names.
    fn step(&self) -> Option<usize> {
        match &self.state {
            State::Asking(run) => run.current(),
            State::Working { step } => *step,
            State::Booting(_) | State::Done(_) => None,
        }
    }

    /// Runs `act` on the device thread, records what it did, then goes on. Does nothing while
    /// the device thread has the run.
    fn on_devices(
        &mut self,
        cx: &mut Context<Self>,
        act: impl FnOnce(&mut Run, &EmulatorSession) + Send + 'static,
    ) {
        let working = State::Working { step: self.step() };
        let mut run = match std::mem::replace(&mut self.state, working) {
            State::Booting(run) | State::Asking(run) => run,
            other => {
                self.state = other;
                return;
            }
        };
        self.watchdog.resume();
        cx.notify();
        let evidence = self.evidence.clone();
        let reply = self.host.read(cx).call(move |session| {
            act(&mut run, session);
            evidence.record(&run, session);
            run
        });
        cx.spawn(async move |this, cx| {
            let reply = reply.await;
            this.update(cx, |this, cx| this.replied(reply, cx)).ok();
        })
        .detach();
    }

    /// The device thread gave the run back, or dropped it.
    fn replied(&mut self, run: Option<Run>, cx: &mut Context<Self>) {
        if !matches!(self.state, State::Working { .. }) {
            return;
        }
        let Some(run) = run else {
            let why = "the device thread dropped a step".into();
            return self.finish(Some(Stop::CouldNotRun(why)), cx);
        };
        let turn_is_work = match run.turn() {
            Turn::Done => return self.finish(None, cx),
            Turn::Work => true,
            Turn::NeedsInput { .. } | Turn::NeedsLook { .. } => false,
        };
        self.state = State::Asking(run);
        if turn_is_work {
            self.on_devices(cx, |run, session| run.work(session));
        } else {
            // The time limit covers the automatic steps only.
            self.watchdog.pause();
            cx.notify();
        }
    }

    fn finish(&mut self, stop: Option<Stop>, cx: &mut Context<Self>) {
        let interrupted = self.watchdog.disarm();
        let verdict = self.evidence.conclude(stop.or(interrupted));
        let report = self.evidence.report();
        let counts = report
            .tally()
            .iter()
            .map(|(label, count)| format!("{count} {}", label.replace('_', " ")))
            .collect::<Vec<_>>()
            .join(" · ");
        self.state = State::Done(Ending {
            verdict,
            counts: counts.into(),
            reason: match verdict {
                Verdict::Passed => "Every step passed.".into(),
                _ => report.reason().unwrap_or_default().into(),
            },
        });
        self.note = None;
        cx.notify();
    }

    /// Gives the current step the person's answer. An answer it did not ask for reaches no
    /// device, and the card says so.
    pub fn answer(&mut self, answer: Answer, cx: &mut Context<Self>) -> bool {
        self.note = match &self.state {
            State::Asking(run) => match run.accepts(answer) {
                Ok(()) => None,
                Err(_) => Some(refusal(answer, run.turn()).into()),
            },
            State::Booting(_) | State::Working { .. } => {
                Some("Not sent. The devices are still working.".into())
            }
            State::Done(_) => Some("Not sent. The test has ended.".into()),
        };
        cx.notify();
        if self.note.is_some() {
            return false;
        }
        self.on_devices(cx, move |run, session| {
            // `accepts` allowed this answer for this step just before.
            let _ = run.answer(answer, session);
        });
        true
    }

    /// The state in words. A result adds an icon in its color; the words stay in the
    /// foreground color, which reads in both themes.
    fn badge(&self, cx: &App) -> AnyElement {
        let theme = cx.theme();
        let (words, icon, color) = match &self.state {
            State::Booting(_) | State::Working { .. } => {
                return Tag::secondary().small().child("Working").into_any_element();
            }
            State::Asking(_) => {
                return Tag::primary().small().child("Your turn").into_any_element();
            }
            State::Done(ending) => match ending.verdict {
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

/// What became of an answer the step does not take, and what it does take.
fn refusal(answer: Answer, turn: Turn) -> String {
    let takes = match turn {
        Turn::NeedsInput { input, .. } => {
            format!("This step takes {} or Skip.", input.label().to_lowercase())
        }
        _ => "This step takes Matches, Differs or Skip.".into(),
    };
    match answer {
        Answer::Input(got) => format!("{} was not sent. {takes}", got.label()),
        _ => takes,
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
        let position: SharedString = match (&self.state, self.step()) {
            (State::Done(_), _) => format!("{} · {} steps", self.scenario, self.total).into(),
            (_, Some(step)) => {
                format!("{} · step {} of {}", self.scenario, step + 1, self.total).into()
            }
            (_, None) => format!("{} · starting", self.scenario).into(),
        };
        let wait = "Wait until the card asks for something.";
        let (headline, detail): (SharedString, SharedString) = match &self.state {
            State::Booting(_) | State::Working { step: None } => {
                ("Starting the devices".into(), wait.into())
            }
            State::Working { .. } => ("Running".into(), wait.into()),
            State::Asking(run) => match run.turn() {
                Turn::NeedsInput { input, ask } => (
                    ask.to_owned().into(),
                    format!("{} S skips the step.", how_to(input)).into(),
                ),
                Turn::NeedsLook { ask } => (
                    ask.to_owned().into(),
                    "Y matches, N differs, S skips.".into(),
                ),
                Turn::Work | Turn::Done => ("Running".into(), wait.into()),
            },
            State::Done(ending) => (ending.counts.clone(), ending.reason.clone()),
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
                    .child(div().id("attend-state").child(self.badge(cx))),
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
                let looking = matches!(&self.state, State::Asking(run)
                    if matches!(run.turn(), Turn::NeedsLook { .. }));
                match &self.state {
                    State::Booting(_) | State::Working { .. } => row,
                    State::Asking(_) if !looking => row.child(skip()),
                    State::Asking(_) => row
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
                    State::Done(_) => row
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::{BridgeMode, DEFAULT_SLICE_MS, HostConfig};
    use even_emulator_core::config::EmulatorConfig;
    use even_emulator_core::harness::{Signals, Source};
    use gpui_kit::{AppContext as _, TestAppContext};
    use std::time::Duration;

    #[gpui_kit::test]
    fn a_reply_after_the_end_does_not_revive_the_run(cx: &mut TestAppContext) {
        cx.executor().allow_parking();
        let folder =
            even_emulator_core::util::create_private_temp_dir("even-attendance-test").unwrap();
        let emulator = EmulatorConfig::default();
        let source = Source::Bundled("g2_boot_touch".into());
        let job = Job::load(source, emulator.clone(), None, Some(folder.clone())).unwrap();
        let (evidence, run) = job.open(Mode::Attended, false).unwrap();
        let (_, late) = job.open(Mode::Attended, false).unwrap();
        let setup = Setup {
            watchdog: Watchdog::start(Duration::MAX, Signals::default(), |_| {}),
            owner: Owner {
                evidence,
                exit: Arc::new(|_| {}),
            },
            job,
            run,
        };
        // Without firmware the host thread fails at once; the test drives the run by hand.
        let config = HostConfig {
            emulator,
            bridge: BridgeMode::Off,
            slice_ms: DEFAULT_SLICE_MS,
            realtime: true,
        };
        let owner = setup.owner();
        let host = cx.new(|cx| DeviceHost::new(config, Some(owner), cx));
        let attendance = cx.new(|cx| Attendance::new(host, setup, cx));
        attendance.update(cx, |this, cx| {
            this.on_devices(cx, |run, session| run.work(session));
            this.finish(Some(Stop::CouldNotRun("the devices died".into())), cx);
            this.replied(Some(late), cx);
            let State::Done(ending) = &this.state else {
                panic!("the late reply restarted the run");
            };
            assert_eq!(ending.verdict, Verdict::CouldNotRun);
            assert!(!this.answer(Answer::Skip, cx));
        });
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
