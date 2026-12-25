//! The harness runner against the shipped R1 firmware: a ring input the run has to wait for,
//! and a check that does not hold.

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::harness::run::run_unattended;
use even_emulator_core::harness::scenario::Source;
use even_emulator_core::harness::{Job, Mode, Outcome, Verdict};
use even_emulator_core::session::EmulatorSession;
use serde_json::json;

mod common;

#[test]
fn a_ring_input_reaches_the_firmware_and_an_unmet_check_fails_the_run() {
    let context = "harness Renode test";
    let Some(app) = common::r1_app_fixture(context) else {
        return;
    };
    let config = EmulatorConfig {
        r1_app: Some(app),
        r1_dat: common::r1_dat_if_present(),
        ..Default::default()
    };
    if config.find_renode().is_none() {
        common::skip_or_fail(format!("{context}: renode executable not found"));
        return;
    }
    let dir = even_emulator_core::util::create_private_temp_dir("even-harness-test").unwrap();
    let file = dir.join("ring.json");
    let scenario = json!({"name": "ring tap", "steps": [
        {"id": "reset", "op": "reset", "device": "r1"},
        {"id": "tap", "op": "operate", "input": {"ring": "tap"}, "ask": "Tap the ring."},
        {"id": "seen", "op": "expect", "event": {"device": "r1", "data": {"message": "3|[RING]= SINGLE_CLICK ="}}, "within_ms": 1500},
        {"id": "unmet", "op": "expect", "state": "r1.connected", "equals": true},
        {"id": "after", "op": "advance", "ms": 10}
    ]});
    std::fs::write(&file, scenario.to_string()).unwrap();

    let job = Job::load(Source::File(file), config, None, Some(dir.join("out"))).unwrap();
    assert_eq!(job.blocker(), None);
    let (evidence, mut run) = job.open(Mode::Unattended, false).unwrap();
    let session = EmulatorSession::new(job.config.clone()).unwrap();
    evidence.attach(session.logs());
    session.start().unwrap();
    run_unattended(&mut run, &session, |run| evidence.progress(run));
    evidence.capture(&session);
    let verdict = evidence.finish(None);
    session.stop();

    let outcomes: Vec<_> = run.results().into_iter().map(|r| r.outcome).collect();
    assert_eq!(
        outcomes[..3],
        [Outcome::Passed, Outcome::Passed, Outcome::Passed]
    );
    assert!(
        matches!(&outcomes[3], Outcome::Failed(why) if why.contains("r1.connected")),
        "{outcomes:?}"
    );
    assert_eq!(outcomes[4], Outcome::NotRun);
    assert_eq!(verdict, Verdict::Failed);
    let out = dir.join("out");
    for name in ["report.json", "events.jsonl", "snapshot.json", "renode.log"] {
        assert!(out.join(name).is_file(), "{name} is missing");
    }
    let renode_log = std::fs::read_to_string(out.join("renode.log")).unwrap();
    let header = renode_log.lines().next().unwrap_or_default();
    assert!(header.ends_with("r1.log <=="), "{header}");
    assert!(
        renode_log.lines().count() > 2 && !renode_log.contains("no log:"),
        "{renode_log}"
    );
    let _ = std::fs::remove_dir_all(&dir);
}
