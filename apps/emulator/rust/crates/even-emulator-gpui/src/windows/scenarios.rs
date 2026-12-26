//! Scenarios window: runs the core's bundled scenarios and shows each run's outcome.
//!
//! A scenario drives the devices itself, step by step, in place of the device clock. The host
//! runs it a unit at a time, so the lens, the bridge and the other windows stay live, and a
//! pause or restart cancels it.

use super::common::{UiId, label, mono_label};
use crate::device_host::{DeviceHost, Refused};
use crate::host::Lifecycle;
use crate::model;
use even_emulator_core::session::{SCENARIO_FILES, ScenarioRun, bundled_scenario};
use gpui_kit::component::{
    ActiveTheme as _, Disableable as _, Icon, IconName, Sizable as _, StyledExt as _,
    alert::Alert,
    button::{Button, ButtonVariants as _},
    clipboard::Clipboard,
    h_flex,
    list::ListItem,
    scroll::ScrollableElement as _,
    spinner::Spinner,
    tag::Tag,
    v_flex,
};
use gpui_kit::{
    AnyElement, App, AppContext as _, Context, Entity, ImageSource, InteractiveElement as _,
    IntoElement, ObjectFit, ParentElement as _, Render, SharedString, Styled as _,
    StyledImage as _, Subscription, Window, div, img, prelude::FluentBuilder as _, rems,
};
use serde_json::Value;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

/// Runs kept in the list, newest first.
const RUN_HISTORY: usize = 20;
static NEXT_SCREENSHOT_RUN: AtomicUsize = AtomicUsize::new(1);
/// Device time past which a run on firmware warns that it is slow.
const LONG_ON_FIRMWARE_MS: i64 = 60_000;
/// Characters of a step's result a row shows.
const STEP_RESULT_CHARS: usize = 240;

/// A bundled scenario.
struct Scenario {
    /// The file stem the core runs it by.
    stem: &'static str,
    source: Value,
    name: SharedString,
    description: SharedString,
    steps: usize,
    /// The device time its `advance` steps add up to.
    device_ms: i64,
}

fn catalog() -> Vec<Scenario> {
    SCENARIO_FILES
        .iter()
        .filter_map(|(stem, _)| {
            let scenario = bundled_scenario(stem)?;
            let steps = scenario.get("steps").and_then(Value::as_array)?;
            let device_ms = steps
                .iter()
                .filter(|step| step.get("op").and_then(Value::as_str) == Some("advance"))
                .filter_map(|step| step.get("ms").and_then(Value::as_i64))
                .sum();
            Some(Scenario {
                stem,
                name: model::get_str(&scenario, &["name"])
                    .unwrap_or(stem)
                    .to_string()
                    .into(),
                description: model::get_str(&scenario, &["description"])
                    .unwrap_or_default()
                    .to_string()
                    .into(),
                steps: steps.len(),
                device_ms,
                source: scenario,
            })
        })
        .collect()
}

struct Run {
    number: usize,
    /// Index into the catalog.
    scenario: usize,
    started: Instant,
    state: RunState,
}

impl Run {
    fn evict_screenshots(&self, cx: &mut App) {
        if let RunState::Finished { report, .. } = &self.state {
            for path in &report.screenshots {
                ImageSource::from(path.as_path()).remove_asset(cx);
            }
        }
    }
}

enum RunState {
    Running,
    Finished { took: Duration, report: Report },
    Failed { took: Duration, error: SharedString },
}

/// What a finished run did, read from the core's scenario result.
struct Report {
    steps: Vec<Step>,
    screenshots: Vec<PathBuf>,
    time_ms: i64,
    snapshot_json: SharedString,
}

struct Step {
    index: u64,
    op: SharedString,
    result: SharedString,
}

impl Report {
    fn from_result(result: &Value) -> Self {
        let steps: &[Value] = result
            .get("steps")
            .and_then(Value::as_array)
            .map_or(&[], Vec::as_slice);
        let snapshot = result.get("snapshot").cloned().unwrap_or(Value::Null);
        Report {
            steps: steps
                .iter()
                .map(|step| Step {
                    index: model::get_u64(step, &["index"]).unwrap_or(0),
                    op: model::get_str(step, &["op"])
                        .unwrap_or("?")
                        .to_string()
                        .into(),
                    result: step
                        .get("result")
                        .map(|result| model::compact_json(result, STEP_RESULT_CHARS))
                        .unwrap_or_default()
                        .into(),
                })
                .collect(),
            screenshots: steps
                .iter()
                .filter(|step| model::get_str(step, &["op"]) == Some("screenshot"))
                .filter_map(|step| model::get_str(step, &["result", "saved"]))
                .map(PathBuf::from)
                .collect(),
            time_ms: model::get_i64(&snapshot, &["time_ms"]).unwrap_or(0),
            snapshot_json: model::pretty(&snapshot).into(),
        }
    }
}

fn scenario_run(source: &Value, number: usize) -> ScenarioRun {
    let mut source = source.clone();
    if let Some(steps) = source.get_mut("steps").and_then(Value::as_array_mut) {
        for (index, step) in steps.iter_mut().enumerate() {
            if step["op"] == "screenshot"
                && let Some(path) = step["path"].as_str()
                && Path::new(path).is_relative()
            {
                step["path"] = Value::String(format!("gpui-run-{number}/step-{index}/{path}"));
            }
        }
    }
    ScenarioRun::new(&source)
}

/// Device and wall time as a person reads it: 650 ms, 1.5 s, 30 min 5 s.
fn format_duration_ms(ms: i64) -> String {
    match ms {
        ..1_000 => format!("{ms} ms"),
        1_000..60_000 => format!("{:.1} s", ms as f64 / 1000.),
        _ => {
            let seconds = ms / 1000;
            match (seconds / 60, seconds % 60) {
                (minutes, 0) => format!("{minutes} min"),
                (minutes, seconds) => format!("{minutes} min {seconds} s"),
            }
        }
    }
}

fn format_took(took: Duration) -> String {
    format_duration_ms(took.as_millis().try_into().unwrap_or(i64::MAX))
}

pub struct ScenariosView {
    host: Entity<DeviceHost>,
    catalog: Vec<Scenario>,
    /// Newest first.
    runs: VecDeque<Run>,
    runs_started: usize,
    /// The run whose outcome shows, by number.
    selected: Option<usize>,
    _host: Subscription,
}

impl ScenariosView {
    pub fn new(host: Entity<DeviceHost>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.on_release(|this, cx| {
            for run in &this.runs {
                run.evict_screenshots(cx);
            }
        })
        .detach();
        Self {
            _host: cx.observe(&host, |_, _, cx| cx.notify()),
            host,
            catalog: catalog(),
            runs: VecDeque::new(),
            runs_started: 0,
            selected: None,
        }
    }

    pub fn host(&self) -> &Entity<DeviceHost> {
        &self.host
    }

    fn running(&self) -> bool {
        self.runs
            .iter()
            .any(|run| matches!(run.state, RunState::Running))
    }

    fn run(&mut self, scenario: usize, cx: &mut Context<Self>) {
        let host = self.host.read(cx);
        if self.running() || !host.is_ready() || !host.is_running() {
            return;
        }
        self.runs_started += 1;
        let number = self.runs_started;
        self.runs.push_front(Run {
            number,
            scenario,
            started: Instant::now(),
            state: RunState::Running,
        });
        if self.runs.len() > RUN_HISTORY
            && let Some(run) = self.runs.pop_back()
        {
            run.evict_screenshots(cx);
        }
        self.selected = Some(number);

        let screenshot_run = NEXT_SCREENSHOT_RUN.fetch_add(1, Ordering::Relaxed);
        let run = scenario_run(&self.catalog[scenario].source, screenshot_run);
        let outcome = self.host.read(cx).run_scenario(run);
        cx.spawn(async move |this, cx| {
            let outcome = outcome.await;
            let outcome = cx
                .background_spawn(async move {
                    outcome.map(|outcome| outcome.map(|result| Report::from_result(&result)))
                })
                .await;
            this.update(cx, |this, cx| {
                if let Some(run) = this.runs.iter_mut().find(|run| run.number == number) {
                    let took = run.started.elapsed();
                    run.state = match outcome {
                        Ok(Ok(report)) => RunState::Finished { took, report },
                        Ok(Err(error)) => RunState::Failed {
                            took,
                            error: error.into(),
                        },
                        Err(refused) => RunState::Failed {
                            took,
                            error: match refused {
                                Refused::Attended => "An attended test is in progress.",
                                Refused::NotRunning => {
                                    "The devices stopped before the scenario finished."
                                }
                            }
                            .into(),
                        },
                    };
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }
}

fn status(id: impl UiId + Copy, run: &Run, cx: &App) -> AnyElement {
    match &run.state {
        RunState::Running => h_flex()
            .gap_1()
            .child(Spinner::new().xsmall())
            .child(
                label(id, "Running")
                    .text_xs()
                    .text_color(cx.theme().muted_foreground),
            )
            .into_any_element(),
        RunState::Finished { .. } => Tag::success()
            .xsmall()
            .child(
                label(id, "Finished")
                    .text_xs()
                    .text_color(cx.theme().success_foreground),
            )
            .into_any_element(),
        RunState::Failed { .. } => Tag::danger()
            .xsmall()
            .child(
                label(id, "Failed")
                    .text_xs()
                    .text_color(cx.theme().danger_foreground),
            )
            .into_any_element(),
    }
}

fn section_title(id: &'static str, title: &'static str) -> impl IntoElement {
    label(("section-title", id), title)
        .text_sm()
        .font_semibold()
}

impl ScenariosView {
    fn render_catalog(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let muted = theme.muted_foreground;
        let firmware = matches!(
            self.host.read(cx).lifecycle(),
            Lifecycle::Ready(info) if info.executes_firmware
        );
        let blocked = if !self.host.read(cx).is_ready() {
            Some("Scenarios run once the devices have started.")
        } else if self.running() {
            Some("One scenario runs at a time.")
        } else if !self.host.read(cx).is_running() {
            Some("Scenarios run while the device clock runs.")
        } else {
            None
        };
        let rows = self.catalog.iter().enumerate().map(|(ix, scenario)| {
            h_flex()
                .id(("scenario", scenario.stem).element_id())
                .gap_3()
                .items_start()
                .px_3()
                .py_2()
                .when(ix > 0, |row| row.border_t_1().border_color(theme.border))
                .child(
                    v_flex()
                        .flex_1()
                        .min_w_0()
                        .gap_1()
                        .child(
                            label(("scenario-name", scenario.stem), scenario.name.clone())
                                .text_sm()
                                .font_semibold(),
                        )
                        .child(
                            label(
                                ("scenario-description", scenario.stem),
                                scenario.description.clone(),
                            )
                            .text_xs()
                            .text_color(muted),
                        )
                        .child(
                            label(
                                ("scenario-size", scenario.stem),
                                format!(
                                    "{} steps · {} of device time",
                                    scenario.steps,
                                    format_duration_ms(scenario.device_ms)
                                ),
                            )
                            .text_xs()
                            .text_color(muted),
                        )
                        .when(
                            firmware && scenario.device_ms >= LONG_ON_FIRMWARE_MS,
                            |info| {
                                info.child(
                                    h_flex()
                                        .gap_1()
                                        .items_start()
                                        .child(
                                            Icon::new(IconName::TriangleAlert)
                                                .xsmall()
                                                .mt_0p5()
                                                .text_color(theme.warning),
                                        )
                                        .child(
                                            label(
                                                ("scenario-slow", scenario.stem),
                                                format!(
                                                    "Takes at least {} here, since the firmware \
                                                     runs every step. Pause stops a run.",
                                                    format_duration_ms(scenario.device_ms)
                                                ),
                                            )
                                            .flex_1()
                                            .min_w_0()
                                            .text_xs(),
                                        ),
                                )
                            },
                        ),
                )
                .child(
                    Button::new(("scenario-run", scenario.stem).element_id())
                        .small()
                        .outline()
                        .icon(IconName::Play)
                        .label("Run")
                        .disabled(blocked.is_some())
                        .on_click(cx.listener(move |this, _, _, cx| this.run(ix, cx))),
                )
        });
        v_flex()
            .gap_2()
            .child(section_title("scenarios", "Scenarios"))
            .children(blocked.map(|reason| {
                label("scenarios-blocked", reason)
                    .text_xs()
                    .text_color(muted)
            }))
            .child(
                v_flex()
                    .bg(theme.group_box)
                    .border_1()
                    .border_color(theme.border)
                    .rounded(theme.radius_lg)
                    .children(rows),
            )
            .into_any_element()
    }

    fn render_runs(&self, cx: &mut Context<Self>) -> AnyElement {
        let muted = cx.theme().muted_foreground;
        let mut list = v_flex().gap_1().child(section_title("runs", "Runs"));
        if self.runs.is_empty() {
            return list
                .child(
                    label("runs-empty", "No runs yet")
                        .text_sm()
                        .text_color(muted),
                )
                .into_any_element();
        }
        for run in &self.runs {
            let number = run.number;
            let took = match &run.state {
                RunState::Running => None,
                RunState::Finished { took, .. } | RunState::Failed { took, .. } => {
                    Some(format_took(*took))
                }
            };
            list = list.child(
                ListItem::new(("run", number).element_id())
                    .selected(self.selected == Some(number))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.selected = Some(number);
                        cx.notify();
                    }))
                    .child(
                        h_flex()
                            .gap_2()
                            .child(
                                label(
                                    ("run-name", number),
                                    format!("#{number} {}", self.catalog[run.scenario].name),
                                )
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_sm(),
                            )
                            .children(took.map(|took| {
                                label(("run-took", number), took)
                                    .text_xs()
                                    .text_color(muted)
                            }))
                            .child(status(("run-status", number), run, cx)),
                    ),
            );
        }
        list.into_any_element()
    }

    fn render_outcome(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let muted = theme.muted_foreground;
        let Some(run) = self
            .selected
            .and_then(|number| self.runs.iter().find(|run| run.number == number))
        else {
            return v_flex()
                .id("outcome-empty")
                .flex_1()
                .items_center()
                .justify_center()
                .child(
                    label(
                        "outcome-empty-text",
                        "Run a scenario to see its steps, screenshots and final state here",
                    )
                    .text_sm()
                    .text_color(muted),
                )
                .into_any_element();
        };
        let scenario = &self.catalog[run.scenario];
        let mut header = h_flex()
            .gap_2()
            .child(
                label(
                    "outcome-title",
                    format!("#{} {}", run.number, scenario.name),
                )
                .text_base()
                .font_semibold(),
            )
            .child(status("outcome-status", run, cx));
        let mut body = v_flex().gap_4();
        match &run.state {
            RunState::Running => {
                body = body.child(
                    label(
                        "outcome-running",
                        format!(
                            "Running {} of device time in place of the device clock. Pause \
                             or Restart stops the run.",
                            format_duration_ms(scenario.device_ms)
                        ),
                    )
                    .text_sm()
                    .text_color(muted),
                );
            }
            RunState::Failed { took, error } => {
                header = header.child(
                    label("outcome-took", format_took(*took))
                        .text_xs()
                        .text_color(muted),
                );
                body = body.child(
                    Alert::error("outcome-error", error.clone()).title("The scenario stopped"),
                );
            }
            RunState::Finished { took, report } => {
                header = header.child(
                    label("outcome-took", format_took(*took))
                        .text_xs()
                        .text_color(muted),
                );
                body = body.child(
                    h_flex()
                        .gap_2()
                        .child(
                            label(
                                "outcome-final",
                                format!(
                                    "Ended at {} device time",
                                    format_duration_ms(report.time_ms)
                                ),
                            )
                            .flex_1()
                            .text_sm()
                            .text_color(muted),
                        )
                        .child(
                            Clipboard::new("outcome-copy-snapshot")
                                .value(report.snapshot_json.clone())
                                .tooltip("Copy the final snapshot as JSON"),
                        ),
                );
                if !report.screenshots.is_empty() {
                    body = body.child(render_screenshots(report, cx));
                }
                body = body.child(render_steps(report, cx));
            }
        }
        v_flex()
            .id("outcome")
            .flex_1()
            .min_w_0()
            .min_h_0()
            .child(header.px_4().py_2().border_b_1().border_color(theme.border))
            .child(
                div()
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scrollbar()
                    .child(body.p_4()),
            )
            .into_any_element()
    }
}

fn render_screenshots(report: &Report, cx: &App) -> AnyElement {
    let theme = cx.theme();
    v_flex()
        .gap_2()
        .child(section_title("screenshots", "Screenshots"))
        .children(report.screenshots.iter().enumerate().map(|(ix, path)| {
            let muted = theme.muted_foreground;
            let image = img(path.clone())
                .id(("screenshot", ix).element_id())
                .w_full()
                .h_full()
                .object_fit(ObjectFit::Contain)
                .with_fallback(move || {
                    label(("screenshot-missing", ix), "The file could not be read")
                        .text_sm()
                        .text_color(muted)
                        .into_any_element()
                });
            let path = path.clone();
            v_flex()
                .gap_1()
                .child(
                    // The lens is 576x288.
                    div()
                        .w(rems(24.))
                        .h(rems(12.))
                        .bg(gpui_kit::black())
                        .rounded(theme.radius)
                        .overflow_hidden()
                        .child(image),
                )
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            mono_label(("screenshot-path", ix), path.display().to_string(), cx)
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_color(theme.muted_foreground),
                        )
                        .child(
                            Button::new(("screenshot-reveal", ix).element_id())
                                .xsmall()
                                .ghost()
                                .label("Show in Finder")
                                .on_click(move |_, _, cx| cx.reveal_path(&path)),
                        ),
                )
        }))
        .into_any_element()
}

fn render_steps(report: &Report, cx: &App) -> AnyElement {
    let muted = cx.theme().muted_foreground;
    v_flex()
        .gap_1()
        .child(section_title("steps", "Steps"))
        .children(report.steps.iter().map(|step| {
            h_flex()
                .gap_2()
                .items_start()
                .child(
                    mono_label(("step-index", step.index), format!("{:02}", step.index), cx)
                        .w(rems(1.5))
                        .flex_shrink_0()
                        .text_color(muted),
                )
                .child(
                    h_flex()
                        .w(rems(5.5))
                        .flex_shrink_0()
                        .child(Tag::secondary().xsmall().child(step.op.clone())),
                )
                .child(
                    mono_label(("step-result", step.index), step.result.clone(), cx)
                        .flex_1()
                        .min_w_0(),
                )
        }))
        .into_any_element()
}

impl Render for ScenariosView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let catalog = self.render_catalog(cx);
        let runs = self.render_runs(cx);
        let outcome = self.render_outcome(cx);
        let theme = cx.theme();
        h_flex()
            .id("scenarios-root")
            .size_full()
            .items_stretch()
            .bg(theme.background)
            .text_color(theme.foreground)
            .child(
                v_flex()
                    .id("scenarios-side")
                    .w(rems(22.))
                    .flex_shrink_0()
                    .min_h_0()
                    .border_r_1()
                    .border_color(theme.border)
                    .child(
                        div()
                            .flex_1()
                            .min_h_0()
                            .overflow_y_scrollbar()
                            .child(v_flex().gap_5().p_3().child(catalog).child(runs)),
                    ),
            )
            .child(outcome)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_catalog_sums_each_scenarios_device_time() {
        let catalog = catalog();
        assert_eq!(catalog.len(), SCENARIO_FILES.len());
        let health = catalog
            .iter()
            .find(|scenario| scenario.stem == "r1_health_roundtrip")
            .expect("bundled");
        assert_eq!(format_duration_ms(health.device_ms), "30 min 5 s");
    }

    #[test]
    fn durations_read_in_the_largest_fitting_unit() {
        assert_eq!(format_duration_ms(650), "650 ms");
        assert_eq!(format_duration_ms(1_500), "1.5 s");
        assert_eq!(format_duration_ms(120_000), "2 min");
    }

    #[test]
    fn repeated_runs_keep_separate_screenshot_files() {
        let source = json!({"steps": [
            {"op": "screenshot", "path": "capture.png"},
            {"op": "screenshot", "path": "capture.png"}
        ]});
        let Some(config) = crate::common::g2_config("GPUI scenario screenshots") else {
            return;
        };
        let session = crate::common::started(config);

        for number in [1, 2] {
            let mut run = scenario_run(&source, number);
            assert!(session.scenario_step(&mut run, 100).unwrap().is_none());
            let result = session.scenario_step(&mut run, 100).unwrap().unwrap();
            let report = Report::from_result(&result);
            for (index, path) in report.screenshots.iter().enumerate() {
                assert!(path.ends_with(format!("gpui-run-{number}/step-{index}/capture.png")));
                assert!(path.is_file());
            }
        }
    }

    #[test]
    fn a_report_lists_steps_screenshots_and_the_final_state() {
        let report = Report::from_result(&json!({
            "name": "G2 boot",
            "steps": [
                {"index": 0, "op": "advance", "result": 1000},
                {"index": 1, "op": "screenshot", "result": {"saved": "/tmp/a.png", "bytes": 10}},
            ],
            "snapshot": {"time_ms": 1500},
        }));
        assert_eq!(report.steps.len(), 2);
        assert_eq!(report.steps[1].op.as_ref(), "screenshot");
        assert_eq!(report.screenshots[0], PathBuf::from("/tmp/a.png"));
        assert_eq!(report.time_ms, 1500);
    }
}
