use super::*;
use crate::harness::Scenario;
use crate::input::{RingGesture, TouchGesture};
use std::cell::RefCell;

/// Devices that remember what they were told and answer from a scripted state.
#[derive(Default)]
struct Fake {
    sent: RefCell<Vec<Value>>,
    advanced: RefCell<Vec<i64>>,
    events: RefCell<Vec<Value>>,
    /// Device time when `g2.auth` turns true.
    auth_at: i64,
    /// The ring's touch service opens this long after `touch_init`.
    ring_opens_after: i64,
    ring_init_at: RefCell<Option<i64>>,
    lens: Vec<u8>,
    undrawn: bool,
    dead: std::cell::Cell<bool>,
}

impl Fake {
    fn now(&self) -> i64 {
        self.advanced.borrow().iter().sum()
    }

    fn log(&self, event: Value) {
        let mut events = self.events.borrow_mut();
        let mut event = event;
        event["seq"] = json!(events.len() + 1);
        events.push(event);
    }

    fn sent_kinds(&self) -> Vec<String> {
        self.sent
            .borrow()
            .iter()
            .filter_map(|s| s["kind"].as_str().map(str::to_string))
            .collect()
    }
}

impl Devices for Fake {
    fn command(&self, step: &Value) -> Result<(), String> {
        self.sent.borrow_mut().push(step.clone());
        match step["kind"].as_str() {
            Some("gesture") => self.log(json!({"channel": "input", "kind": "touch_gesture"})),
            Some("touch_init") => *self.ring_init_at.borrow_mut() = Some(self.now()),
            Some("broken") => return Err("no such injection".into()),
            _ => {}
        }
        Ok(())
    }

    fn advance(&self, ms: i64) -> Result<(), String> {
        self.advanced.borrow_mut().push(ms);
        Ok(())
    }

    fn snapshot(&self) -> Value {
        let enabled = self
            .ring_init_at
            .borrow()
            .is_some_and(|at| self.now() >= at + self.ring_opens_after);
        json!({
            "g2": {"auth": self.now() >= self.auth_at},
            "r1": {"executor": {"shim": {"touch": {"enabled": i64::from(enabled)}}}},
        })
    }

    fn events_since(&self, since: u64, limit: usize) -> Vec<Value> {
        let events = self.events.borrow();
        events
            .iter()
            .filter(|e| e["seq"].as_u64() > Some(since))
            .take(limit)
            .cloned()
            .collect()
    }

    fn last_event_seq(&self) -> u64 {
        self.events.borrow().len() as u64
    }

    fn lens(&self) -> Result<Lens, String> {
        Ok(Lens {
            drawn: !self.undrawn,
            pixels: self.lens.clone(),
        })
    }

    fn check_alive(&self) -> Result<(), String> {
        match self.dead.get() {
            true => Err("no answer".into()),
            false => Ok(()),
        }
    }

    fn lens_png(&self) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
    }
}

fn run(steps: Value, version: Option<&str>) -> Run {
    let text = json!({"name": "t", "steps": steps}).to_string();
    let scenario = Scenario::parse(&text).unwrap();
    Run::new(&scenario, version.map(str::to_string), false)
}

fn labels(run: &Run) -> Vec<&'static str> {
    run.results().iter().map(|r| r.outcome.label()).collect()
}

fn click() -> DeviceInput {
    DeviceInput::Touchpad(TouchGesture::Click)
}

fn operate(id: &str) -> Value {
    json!({"id": id, "op": "operate", "input": {"touchpad": "click"}, "ask": "Click."})
}

fn clicked(id: &str) -> Value {
    json!({"id": id, "op": "expect", "within_ms": 100,
           "event": {"channel": "input", "kind": "touch_gesture"}})
}

fn look(id: &str, lens: Value) -> Value {
    json!({"id": id, "op": "look", "ask": "Same?", "lens": lens})
}

fn until_person(run: &mut Run, devices: &Fake) {
    while run.turn() == Turn::Work {
        run.work(devices);
    }
}

#[test]
fn another_input_is_rejected_and_never_sent() {
    let devices = Fake::default();
    let mut run = run(json!([operate("tap"), clicked("seen")]), None);
    for other in [
        DeviceInput::Touchpad(TouchGesture::Double),
        DeviceInput::Ring(RingGesture::Tap),
        DeviceInput::HeyEven,
    ] {
        assert_eq!(
            run.answer(Answer::Input(other), &devices),
            Err(Rejected::OtherInput { asked: click() })
        );
    }
    assert_eq!(
        run.answer(Answer::Matches, &devices),
        Err(Rejected::NotAsked)
    );
    assert!(devices.sent.borrow().is_empty());
    assert_eq!(labels(&run), ["not_run", "not_run"]);

    run.answer(Answer::Input(click()), &devices).unwrap();
    until_person(&mut run, &devices);
    assert_eq!(run.turn(), Turn::Done);
    assert_eq!(labels(&run), ["passed", "passed"]);
}

#[test]
fn a_waiting_check_advances_the_clock_until_it_holds_or_runs_out() {
    let wait = |within: i64| {
        let devices = Fake {
            auth_at: 120,
            ..Fake::default()
        };
        let mut run = run(
            json!([{"id": "auth", "op": "expect", "state": "g2.auth", "equals": true,
                    "within_ms": within},
                   {"id": "after", "op": "advance", "ms": 10}]),
            None,
        );
        until_person(&mut run, &devices);
        (labels(&run), devices.now(), run.results())
    };
    let (outcomes, time, _) = wait(1_000);
    assert_eq!(outcomes, ["passed", "passed"]);
    assert_eq!(time, 160, "three 50 ms polls, then the advance");

    let (outcomes, time, results) = wait(80);
    assert_eq!(outcomes, ["failed", "not_run"], "a failure ends the run");
    assert_eq!(time, 80, "never past the limit");
    assert_eq!(
        results[0].outcome.detail(),
        Some("expected g2.auth = true, got false after 80 ms of device time")
    );
}

#[test]
fn an_event_check_sees_only_what_the_latest_input_caused() {
    let devices = Fake::default();
    devices.log(json!({"channel": "input", "kind": "touch_gesture"}));
    let mut run = run(
        json!([{"id": "insert", "op": "inject", "device": "g2", "kind": "case_insert"},
               clicked("stale")]),
        None,
    );
    until_person(&mut run, &devices);
    assert_eq!(labels(&run), ["passed", "failed"]);
}

#[test]
fn skipping_an_input_skips_the_checks_on_its_effect_and_not_the_rest() {
    let devices = Fake::default();
    let mut run = run(
        json!([
            operate("tap"),
            clicked("seen"),
            {"id": "wait", "op": "advance", "ms": 5},
            clicked("still"),
            operate("again"),
            clicked("seen-again"),
        ]),
        None,
    );
    run.answer(Answer::Skip, &devices).unwrap();
    until_person(&mut run, &devices);
    run.answer(Answer::Input(click()), &devices).unwrap();
    until_person(&mut run, &devices);
    assert_eq!(
        labels(&run),
        [
            "skipped", "skipped", "passed", "skipped", "passed", "passed"
        ]
    );
}

#[test]
fn a_long_advance_runs_in_fixed_units() {
    let devices = Fake::default();
    let mut run = run(
        json!([{"id": "long", "op": "advance", "ms": 2_500},
               {"id": "c", "op": "expect", "state": "g2.auth", "equals": true}]),
        None,
    );
    until_person(&mut run, &devices);
    assert_eq!(*devices.advanced.borrow(), [1_000, 1_000, 500]);
}

#[test]
fn a_ring_input_is_asked_for_only_once_the_firmware_listens() {
    let tap = json!([{"id": "ring", "op": "operate", "input": {"ring": "tap"}, "ask": "Tap."}]);
    let tap = json!([tap[0], {"id": "c", "op": "expect", "state": "g2.auth", "equals": true}]);
    let devices = Fake {
        ring_opens_after: 200,
        ..Fake::default()
    };
    let mut ready = run(tap.clone(), None);
    assert_eq!(ready.turn(), Turn::Work);
    assert_eq!(
        ready.answer(Answer::Input(DeviceInput::Ring(RingGesture::Tap)), &devices),
        Err(Rejected::NotAsked)
    );
    until_person(&mut ready, &devices);
    assert!(matches!(ready.turn(), Turn::NeedsInput { .. }));
    assert_eq!(devices.now(), 200);
    assert_eq!(devices.sent_kinds(), ["touch_init"]);

    let devices = Fake {
        ring_opens_after: i64::MAX / 2,
        ..Fake::default()
    };
    let mut never = run(tap, None);
    until_person(&mut never, &devices);
    assert_eq!(never.turn(), Turn::Done);
    assert_eq!(labels(&never), ["failed", "not_run"]);
    assert_eq!(devices.now(), RING_READY_MS);
}

#[test]
fn a_look_passes_only_when_the_person_and_the_comparison_agree() {
    let pixels = vec![7u8; 16];
    let devices = Fake {
        lens: pixels.clone(),
        ..Fake::default()
    };
    let same = json!({"2.0": sha256_hex(&pixels)});
    let other = json!({"2.0": "0".repeat(64)});
    let judge = |lens: &Value, version: Option<&str>, answer: Answer| {
        let mut run = run(json!([look("page", lens.clone())]), version);
        assert!(matches!(run.turn(), Turn::NeedsLook { .. }));
        run.answer(answer, &devices).unwrap();
        labels(&run)[0]
    };
    for answer in [Answer::Matches, Answer::MachineOnly] {
        assert_eq!(judge(&same, Some("2.0"), answer), "passed");
        assert_eq!(judge(&other, Some("2.0"), answer), "failed");
        assert_eq!(judge(&same, Some("3.0"), answer), "unconfirmed");
        assert_eq!(judge(&same, None, answer), "unconfirmed");
    }
    assert_eq!(judge(&same, Some("2.0"), Answer::Differs), "failed");
    assert_eq!(judge(&same, Some("3.0"), Answer::Differs), "failed");
    assert_eq!(judge(&same, Some("2.0"), Answer::Skip), "skipped");
}

/// The fake still answers from what it knew, as the emulator does when a Renode dies.
#[test]
fn no_check_passes_once_a_device_is_dead() {
    let pixels = vec![7u8; 16];
    for step in [
        look("page", json!({"2.0": sha256_hex(&pixels)})),
        look("page", json!({})),
        json!({"id": "auth", "op": "expect", "state": "g2.auth", "equals": true}),
    ] {
        let devices = Fake {
            lens: pixels.clone(),
            ..Fake::default()
        };
        let mut run = run(
            json!([step, {"id": "after", "op": "advance", "ms": 5}]),
            Some("2.0"),
        );
        devices.dead.set(true);
        run_unattended(&mut run, &devices, |_| {});
        assert_eq!(labels(&run), ["failed", "not_run"], "{step}");
    }
}

#[test]
fn a_run_does_not_pass_when_a_device_dies_in_its_last_command() {
    let devices = Fake::default();
    let mut run = run(
        json!([{"id": "auth", "op": "expect", "state": "g2.auth", "equals": true},
               {"id": "last", "op": "inject", "device": "g2", "kind": "case_remove"}]),
        None,
    );
    run.work(&devices);
    devices.dead.set(true);
    run.work(&devices);
    assert_eq!(labels(&run), ["passed", "failed"]);
}

#[test]
fn a_look_before_the_firmware_draws_fails_blessed_or_not() {
    let pixels = vec![7u8; 16];
    let devices = Fake {
        lens: pixels.clone(),
        undrawn: true,
        ..Fake::default()
    };
    let steps = json!([look("page", json!({"2.0": sha256_hex(&pixels)}))]);
    let scenario = Scenario::parse(&json!({"name": "t", "steps": steps}).to_string()).unwrap();
    for bless in [false, true] {
        let mut run = Run::new(&scenario, Some("2.0".into()), bless);
        run_unattended(&mut run, &devices, |_| {});
        assert_eq!(labels(&run), ["failed"], "bless: {bless}");
        assert!(run.blessed().is_empty());
    }
}

#[test]
fn bless_records_the_lens_hash_instead_of_comparing() {
    let devices = Fake {
        lens: vec![1; 4],
        ..Fake::default()
    };
    let scenario = Scenario::parse(
        &json!({"name": "t", "steps": [look("page", json!({"2.0": "0".repeat(64)}))]}).to_string(),
    )
    .unwrap();
    let mut run = Run::new(&scenario, Some("2.0".into()), true);
    run_unattended(&mut run, &devices, |_| {});
    assert_eq!(labels(&run), ["passed"]);
    assert_eq!(run.blessed()["page"], sha256_hex(&[1; 4]));
}

#[test]
fn bless_never_records_a_blank_lens() {
    let devices = Fake {
        lens: vec![0; 4],
        ..Fake::default()
    };
    let scenario =
        Scenario::parse(&json!({"name": "t", "steps": [look("page", json!({}))]}).to_string())
            .unwrap();
    let mut run = Run::new(&scenario, Some("2.0".into()), true);
    run_unattended(&mut run, &devices, |_| {});
    assert_eq!(labels(&run), ["failed"]);
    assert!(run.blessed().is_empty());
}

#[test]
fn an_unattended_run_answers_for_itself_and_stops_at_a_failed_command() {
    let devices = Fake::default();
    let mut run = run(
        json!([
            operate("tap"),
            clicked("seen"),
            {"id": "bad", "op": "inject", "device": "g2", "kind": "broken"},
            {"id": "never", "op": "advance", "ms": 5},
        ]),
        None,
    );
    run_unattended(&mut run, &devices, |_| {});
    assert_eq!(labels(&run), ["passed", "passed", "failed", "not_run"]);
    assert_eq!(devices.sent_kinds(), ["gesture", "broken"]);
    assert!(devices.advanced.borrow().is_empty());
}
