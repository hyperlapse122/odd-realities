//! An attended test on the shipped firmware, driven through the device window.

mod support;

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::harness::{Job, Source, Verdict};
use even_emulator_gpui::attend::Setup;
use even_emulator_gpui::device_host::{DeviceHost, Refused};
use even_emulator_gpui::host::{BridgeMode, DEFAULT_SLICE_MS, HostConfig, Lifecycle};
use even_emulator_gpui::windows;
use gpui_kit::test::TestWindowExt as _;
use gpui_kit::{AnyWindowHandle, AppContext as _, Entity, TestAppContext};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use support::common::g2_config;
use support::settle;

struct Attended {
    folder: PathBuf,
    window: AnyWindowHandle,
    host: Entity<DeviceHost>,
    exits: Arc<Mutex<Vec<Verdict>>>,
}

impl Drop for Attended {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.folder);
    }
}

impl Attended {
    /// Opens the workbench on a scenario that asks for one click and checks that the firmware
    /// took it.
    fn open(cx: &mut TestAppContext, emulator: EmulatorConfig) -> Self {
        cx.executor().allow_parking();
        let folder =
            even_emulator_core::util::create_private_temp_dir("even-attended-test").unwrap();
        let file = folder.join("click.json");
        let scenario = json!({"name": "one click", "steps": [
            {"id": "boot", "op": "advance", "ms": 1000},
            {"id": "click", "op": "operate", "input": {"touchpad": "click"}, "ask": "Click."},
            {"id": "seen", "op": "expect", "event": {"device": "g2", "kind": "uart1"},
             "contains": "SINGLE_CLICK(0)", "within_ms": 500},
        ]});
        std::fs::write(&file, scenario.to_string()).unwrap();
        let job = Job::load(
            Source::File(file),
            emulator.clone(),
            None,
            Some(folder.join("out")),
        )
        .unwrap();
        let exits = Arc::new(Mutex::new(Vec::new()));
        let exited = exits.clone();
        let setup = Setup::new(
            job,
            Arc::new(move |verdict| exited.lock().unwrap().push(verdict)),
        )
        .unwrap();
        let config = HostConfig {
            emulator,
            bridge: BridgeMode::Off,
            slice_ms: DEFAULT_SLICE_MS,
            realtime: false,
        };
        cx.update(|cx| even_emulator_gpui::run(config, Some(setup), cx));
        cx.run_until_parked();
        Self {
            folder,
            window: cx.update(|cx| cx.windows()[0]),
            host: cx.update(|cx| windows::host(cx)).unwrap(),
            exits,
        }
    }

    /// `open`, and waits until the scenario asks for the click.
    fn start(cx: &mut TestAppContext, context: &str) -> Option<Self> {
        let attended = Self::open(cx, g2_config(context)?);
        settle(cx, |cx| {
            attended.host.read_with(cx, |host, _| {
                if let Lifecycle::Failed(message) = host.lifecycle() {
                    panic!("the devices failed to start: {message}");
                }
            });
            attended.shows("attend-skip", cx)
        });
        Some(attended)
    }

    fn shows(&self, id: &'static str, cx: &mut TestAppContext) -> bool {
        cx.update_window(self.window, |_, window, cx| {
            window.render_frame(cx);
            window.try_find(id).is_some()
        })
        .unwrap()
    }

    fn time_ms(&self, cx: &mut TestAppContext) -> i64 {
        support::on_host(&self.host, cx, |session| {
            session.snapshot()["time_ms"].as_i64().unwrap()
        })
    }

    fn report(&self) -> Value {
        let text = std::fs::read_to_string(self.folder.join("out/report.json")).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    fn wait_for_verdict(&self, cx: &mut TestAppContext) -> Value {
        settle(cx, |_| self.report()["verdict"] != "unfinished");
        self.report()
    }

    fn gestures(&self) -> usize {
        std::fs::read_to_string(self.folder.join("out/events.jsonl"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter(|event| event["kind"] == "touch_gesture")
            .count()
    }
}

#[gpui_kit::test]
fn only_the_input_a_step_asks_for_reaches_the_devices(cx: &mut TestAppContext) {
    let Some(attended) = Attended::start(cx, "only_the_input_a_step_asks_for_reaches_the_devices")
    else {
        return;
    };
    let time = attended.time_ms(cx);
    // A double click, then every other way the workbench has to disturb the devices.
    cx.simulate_keystrokes(attended.window, "enter r h");
    attended.host.update(cx, |host, cx| {
        host.restart(cx);
        host.relaunch(cx);
        host.set_running(true, cx);
        host.step(100);
    });
    let changed = attended.host.read_with(cx, |host, _| {
        host.change(|session| session.reset(None).is_ok())
    });
    assert!(cx.foreground_executor().block_test(changed) == Err(Refused::Attended));
    cx.run_until_parked();
    assert_eq!(attended.time_ms(cx), time, "no device time passes");
    assert!(attended.shows("attend-skip", cx), "the step still asks");

    cx.simulate_keystrokes(attended.window, "space");
    let report = attended.wait_for_verdict(cx);
    assert_eq!(report["verdict"], "passed", "{report:#}");
    assert_eq!(report["mode"], "attended");
    assert_eq!(attended.gestures(), 1);

    cx.quit();
    assert_eq!(*attended.exits.lock().unwrap(), [Verdict::Passed]);
}

#[gpui_kit::test]
fn a_skipped_step_never_ends_in_a_pass(cx: &mut TestAppContext) {
    let Some(attended) = Attended::start(cx, "a_skipped_step_never_ends_in_a_pass") else {
        return;
    };
    cx.update_window(attended.window, |_, window, cx| {
        window.click("attend-skip", cx)
    })
    .unwrap();
    let report = attended.wait_for_verdict(cx);
    assert_eq!(report["verdict"], "incomplete", "{report:#}");
    assert_eq!(report["exit_code"], 3);
    assert_eq!(report["steps"][2]["outcome"], "skipped");
    assert_eq!(attended.gestures(), 0);
}

#[gpui_kit::test]
fn a_failed_start_could_not_run_and_offers_no_retry(cx: &mut TestAppContext) {
    let Some(config) = g2_config("a_failed_start_could_not_run_and_offers_no_retry") else {
        return;
    };
    let attended = Attended::open(
        cx,
        EmulatorConfig {
            renode: Some("/usr/bin/false".into()),
            ..config
        },
    );
    let report = attended.wait_for_verdict(cx);
    assert_eq!(report["verdict"], "could_not_run", "{report:#}");
    assert!(attended.shows("device-failure", cx));
    assert!(!attended.shows("relaunch", cx));
}
