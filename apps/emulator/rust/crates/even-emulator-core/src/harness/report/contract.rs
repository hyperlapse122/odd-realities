//! The test harness and the example app's action matrix write one report format. Both are held to
//! `tests/fixtures/report-contract.json`; the matrix's half is
//! `apps/example-react-native/tests/matrix/report-contract.test.mjs`.

use super::{Firmware, Image, Mode, Report, SavedFiles, Stop, aggregate};
use crate::harness::{Outcome, Signal, Source, StepResult};
use serde_json::{Value, json};
use std::time::Duration;

fn contract() -> Value {
    let text = include_str!("../../../../../../tests/fixtures/report-contract.json");
    serde_json::from_str(text).unwrap()
}

fn text(value: &Value) -> String {
    value.as_str().unwrap().to_string()
}

fn outcome(label: &str, detail: &Value) -> Outcome {
    let detail = || detail.as_str().unwrap_or("why").to_string();
    match label {
        "passed" => Outcome::Passed,
        "failed" => Outcome::Failed(detail()),
        "skipped" => Outcome::Skipped,
        "unconfirmed" => Outcome::Unconfirmed(detail()),
        "not_run" => Outcome::NotRun,
        other => panic!("unknown outcome {other}"),
    }
}

fn report(steps: Vec<StepResult>, stop: Option<Stop>) -> Report {
    Report {
        source: Source::File("scenarios/contract.json".into()),
        name: "Report contract".into(),
        mode: Mode::Unattended,
        bless: false,
        steps,
        stop,
        firmware: Firmware::default(),
        repro: "cargo run -q -p even-emulator-cli -- test contract".into(),
        elapsed: Duration::ZERO,
        saved: SavedFiles::default(),
    }
}

/// The report without what only the harness knows, which the matrix does not write.
fn shared(report: &Report, finished: bool) -> Value {
    let mut json = report.to_json(finished);
    let fields = json.as_object_mut().unwrap();
    for own in ["bless", "evidence"] {
        fields.remove(own).unwrap();
    }
    for step in fields["steps"].as_array_mut().unwrap() {
        step.as_object_mut().unwrap().remove("recorded").unwrap();
    }
    json
}

#[test]
fn the_report_matches_the_shared_example() {
    let mut expected = contract()["report"].take();
    let steps = expected["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|step| StepResult {
            id: text(&step["id"]),
            op: text(&step["op"]),
            outcome: outcome(&text(&step["outcome"]), &step["detail"]),
        });
    let mut report = report(steps.collect(), None);
    let image = |image: &Value| {
        Some(Image {
            version: Some(text(&image["version"])).filter(|version| version != "unknown"),
            sha256: text(&image["sha256"]),
            file: text(&image["file"]).into(),
        })
    };
    report.firmware = Firmware {
        g2: image(&expected["firmware"]["g2"]),
        r1: image(&expected["firmware"]["r1"]),
    };
    assert_eq!(shared(&report, true), expected);

    expected["verdict"] = json!("unfinished");
    expected["exit_code"] = Value::Null;
    expected["reason"] = Value::Null;
    assert_eq!(shared(&report, false), expected);
}

#[test]
fn verdicts_and_exit_codes_match_the_shared_example() {
    let contract = contract();
    for case in contract["verdicts"].as_array().unwrap() {
        let steps = case["outcomes"].as_array().unwrap().iter().enumerate();
        let steps = steps.map(|(index, label)| StepResult {
            id: index.to_string(),
            op: "expect".into(),
            outcome: outcome(&text(label), &Value::Null),
        });
        let stop = &case["stop"];
        let stop = match (stop["couldNotRun"].as_str(), stop["interrupted"].as_i64()) {
            (Some(why), _) => Some(Stop::CouldNotRun(why.into())),
            (None, Some(signal)) => {
                let signals = [Signal::Interrupt, Signal::Terminate];
                let sent = |s: &Signal| i64::from(s.number()) == signal;
                Some(Stop::Interrupted(signals.into_iter().find(sent).unwrap()))
            },
            (None, None) => None,
        };
        let report = report(steps.collect(), stop).to_json(true);
        for field in ["verdict", "exit_code", "reason"] {
            assert_eq!(report[field], case[field], "{field} of {case}");
        }
    }
    for case in contract["aggregate"].as_array().unwrap() {
        let codes: Vec<i32> = serde_json::from_value(case["codes"].clone()).unwrap();
        assert_eq!(json!(aggregate(&codes)), case["exit_code"], "{case}");
    }
}
