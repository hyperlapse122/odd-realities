use super::*;
use crate::harness::fake::Fake;
use crate::harness::report::{Firmware, Image, Mode};
use crate::harness::scenario::{Scenario, Source};
use serde_json::{Value, json};
use std::time::Duration;

const LIMIT: Duration = Duration::from_secs(9);

struct Folder(PathBuf);

impl Folder {
    fn new() -> Self {
        Self(crate::util::create_private_temp_dir("even-evidence-test").unwrap())
    }

    fn json(&self, name: &str) -> Value {
        serde_json::from_slice(&std::fs::read(self.0.join(name)).unwrap()).unwrap()
    }

    fn lines(&self, name: &str) -> usize {
        std::fs::read_to_string(self.0.join(name))
            .unwrap()
            .lines()
            .count()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn devices() -> Fake {
    Fake {
        lens: vec![7u8; 576 * 288 / 2].into(),
        ..Fake::default()
    }
}

fn open(folder: &Folder, steps: Value, bless: bool) -> (Evidence, Run) {
    let file = folder.0.join("scenario.json");
    let text = json!({"name": "t", "steps": steps}).to_string();
    std::fs::write(&file, &text).unwrap();
    let scenario = Scenario::parse(&text).unwrap();
    let run = Run::new(&scenario, Some("2.0".into()), bless);
    let report = Report {
        source: Source::File(file),
        name: "t".into(),
        mode: Mode::Unattended,
        bless,
        steps: run.results(),
        stop: None,
        firmware: Firmware {
            g2: Some(Image {
                version: Some("2.0".into()),
                sha256: String::new(),
                file: PathBuf::new(),
            }),
            r1: None,
        },
        repro: String::new(),
        elapsed: Duration::ZERO,
        saved: SavedFiles::default(),
    };
    let evidence = Evidence::create(&folder.0, report, scenario.screenshots()).unwrap();
    (evidence, run)
}

fn two_steps() -> Value {
    json!([
        {"id": "wait", "op": "advance", "ms": 2_000},
        {"id": "auth", "op": "expect", "state": "g2.auth", "equals": true},
    ])
}

fn look() -> Value {
    json!([{"id": "page", "op": "look", "ask": "?", "lens": {}}])
}

#[test]
fn a_timeout_fails_the_step_it_cut_short_and_dates_the_files() {
    let folder = Folder::new();
    let devices = devices();
    let (evidence, mut run) = open(&folder, two_steps(), false);
    assert!(evidence.record(&run, &devices));
    devices.log(json!({"kind": "during the step"}));
    run.work(&devices);
    assert!(!evidence.record(&run, &devices), "still the first step");

    assert_eq!(
        evidence.finish(Some(Stop::TimedOut(LIMIT))),
        Verdict::Failed
    );
    let report = folder.json("report.json");
    assert_eq!(report["exit_code"], 1);
    assert_eq!(report["steps"][0]["outcome"], "failed");
    assert_eq!(report["steps"][0]["detail"], "timed out after 9 s");
    assert_eq!(report["steps"][1]["outcome"], "not_run");
    assert_eq!(
        report["evidence"],
        json!({"events": "step_start", "snapshot": "step_start", "lens": "step_start"})
    );
}

#[test]
fn a_timeout_during_the_boot_blames_no_step() {
    let folder = Folder::new();
    let (evidence, _run) = open(&folder, two_steps(), false);
    assert_eq!(
        evidence.finish(Some(Stop::TimedOut(LIMIT))),
        Verdict::Failed
    );
    let report = folder.json("report.json");
    assert_eq!(report["exit_code"], 1);
    assert_eq!(report["reason"], "no result within 9 s");
    assert_eq!(report["steps"][0]["outcome"], "not_run");
    assert_eq!(
        report["evidence"],
        json!({"events": null, "snapshot": null, "lens": null})
    );
}

#[test]
fn the_first_finish_decides_and_nothing_is_saved_after_it() {
    let folder = Folder::new();
    let devices = devices();
    let (evidence, mut run) = open(&folder, two_steps(), false);
    evidence.record(&run, &devices);
    assert_eq!(evidence.finish(Some(Stop::Closed)), Verdict::Incomplete);

    devices.log(json!({"kind": "late"}));
    while run.current().is_some() {
        run.work(&devices);
        evidence.record(&run, &devices);
    }
    assert_eq!(evidence.finish(None), Verdict::Incomplete);
    assert_eq!(folder.json("report.json")["verdict"], "incomplete");
    assert_eq!(folder.lines("events.jsonl"), 0);
}

#[test]
fn a_finished_run_says_which_files_are_from_its_end() {
    let folder = Folder::new();
    let devices = devices();
    let (evidence, mut run) = open(&folder, two_steps(), false);
    evidence.record(&run, &devices);
    devices.log(json!({"kind": "during the run"}));
    while run.current().is_some() {
        run.work(&devices);
        if run.current() == Some(1) {
            devices.dead.set(true);
        }
        evidence.record(&run, &devices);
    }
    assert_eq!(evidence.finish(None), Verdict::Failed);
    assert_eq!(
        folder.json("report.json")["evidence"],
        json!({"events": "final", "snapshot": "final", "lens": "earlier"}),
        "the lens of a dead device cannot be read again"
    );
    assert_eq!(folder.lines("events.jsonl"), 1, "each event once");
}

#[test]
fn an_earlier_runs_screenshots_go_and_files_outside_the_folder_stay() {
    let folder = Folder::new();
    let outside = Folder::new();
    let kept = outside.0.join("mine.png");
    let beside = folder.0.join("other.png");
    for file in [&kept, &beside, &folder.0.join("shot.png")] {
        std::fs::write(file, "old").unwrap();
    }
    let shot = |path: &str| json!({"id": path, "op": "screenshot", "path": path});
    let mut steps = two_steps();
    let list = steps.as_array_mut().unwrap();
    list.push(shot("shot.png"));
    list.push(shot(kept.to_str().unwrap()));
    list.push(shot("no/such/folder.png"));
    open(&folder, steps, false);
    assert!(!folder.0.join("shot.png").exists());
    assert!(beside.exists() && kept.exists());
}

#[test]
fn a_bless_run_records_and_says_so() {
    let folder = Folder::new();
    let devices = devices();
    let (evidence, mut run) = open(&folder, look(), true);
    crate::harness::run_unattended(&mut run, &devices, |run| {
        evidence.record(run, &devices);
    });
    assert_eq!(evidence.finish(None), Verdict::Passed);
    let report = folder.json("report.json");
    assert_eq!(report["bless"], true);
    assert_eq!(report["steps"][0]["recorded"], true);
    assert_eq!(report["steps"][0]["outcome"], "passed");
    let recorded = &folder.json("scenario.json")["steps"][0]["lens"]["2.0"];
    let hash = crate::firmware::sha256_hex(&devices.lens.borrow());
    assert_eq!(recorded, &json!(hash));
}

#[test]
fn a_bless_run_that_cannot_write_fails() {
    let folder = Folder::new();
    let devices = devices();
    let (evidence, mut run) = open(&folder, look(), true);
    let _ = run.answer(crate::harness::Answer::MachineOnly, &devices);
    evidence.record(&run, &devices);
    std::fs::remove_file(folder.0.join("scenario.json")).unwrap();
    assert_eq!(evidence.finish(None).exit_code(), 1);
    let reason = folder.json("report.json")["reason"].to_string();
    assert!(reason.contains("not recorded"), "{reason}");
}

#[test]
fn a_failed_bless_run_leaves_the_scenario_alone() {
    let folder = Folder::new();
    let devices = devices();
    let mut steps = look();
    steps
        .as_array_mut()
        .unwrap()
        .push(json!({"id": "bad", "op": "expect", "state": "g2.auth", "equals": "never"}));
    let (evidence, mut run) = open(&folder, steps, true);
    crate::harness::run_unattended(&mut run, &devices, |run| {
        evidence.record(run, &devices);
    });
    assert_eq!(evidence.finish(None), Verdict::Failed);
    assert_eq!(folder.json("scenario.json")["steps"][0]["lens"], json!({}));
}

#[test]
fn a_pass_whose_report_cannot_be_written_fails() {
    let folder = Folder::new();
    let devices = devices();
    let steps = json!([{"id": "auth", "op": "expect", "state": "g2.auth", "equals": true}]);
    let (evidence, mut run) = open(&folder, steps, false);
    while run.current().is_some() {
        run.work(&devices);
        evidence.record(&run, &devices);
    }
    assert_eq!(evidence.report().verdict(), Verdict::Passed);
    std::fs::remove_dir_all(evidence.folder()).unwrap();
    assert_eq!(evidence.finish(None), Verdict::Failed);
    let reason = evidence.report().reason().unwrap();
    assert!(reason.starts_with("the report was not written"), "{reason}");
}
