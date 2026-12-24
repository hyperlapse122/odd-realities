mod common;

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::session::{EmulatorSession, ScenarioRun};
use serde_json::json;

fn check_case_lifecycle(config: EmulatorConfig) {
    let session = EmulatorSession::new(config).unwrap();
    session.start().unwrap();
    let snapshot = || session.snapshot()["g2"].clone();
    assert_eq!(snapshot()["case"]["in_case"], 0);
    let valid = json!({"soc": 81, "charging": true, "lid_status": 1});
    for invalid in [
        json!({}),
        json!({"soc": -1, "charging": true, "lid_status": 1}),
        json!({"soc": 101, "charging": true, "lid_status": 1}),
        json!({"soc": 81, "charging": 1, "lid_status": 1}),
        json!({"soc": 81, "charging": true, "lid_status": 2}),
    ] {
        assert!(session.inject("g2", "case_insert", invalid).is_err());
    }
    assert_eq!(snapshot()["case"]["in_case"], 0);

    let mut run = ScenarioRun::from_file("g2_case_lifecycle.json").unwrap();
    let mut result = None;
    for expected in [1, 1, 1, 0, 0] {
        result = session.scenario_step(&mut run, 1000).unwrap();
        let g2 = snapshot();
        assert_eq!(g2["case"]["in_case"], expected);
    }
    let result = result.expect("scenario complete");
    let transitions: Vec<_> = result["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|event| event["device"] == "g2" && event["channel"] == "case")
        .map(|event| (&event["kind"], &event["data"]))
        .collect();
    assert_eq!(
        transitions,
        [
            (
                &json!("inserted"),
                &json!({"modeled": true, "soc": 81, "charging": true, "lid_status": 1})
            ),
            (&json!("removed"), &json!({"modeled": true})),
        ]
    );

    session
        .inject("g2", "case_lid", json!({"lid_status": 1}))
        .unwrap();
    assert_eq!(snapshot()["case"]["lid_status"], 1);
    assert_eq!(snapshot()["case"]["in_case"], 0);
    assert_eq!(snapshot()["case"]["power"]["delivering"], false);
    session
        .inject("g2", "case_lid", json!({"lid_status": 0}))
        .unwrap();
    assert_eq!(snapshot()["case"]["lid_status"], 0);

    session.inject("g2", "case_insert", valid).unwrap();
    assert_eq!(snapshot()["case"]["in_case"], 1);
    assert!(session.inject("g2", "case_insert", json!({})).is_err());
    session.reset(Some("g2")).unwrap();
    assert_eq!(snapshot()["case"]["in_case"], 0);

    let mut power_run = ScenarioRun::from_file("g2_case_power.json").unwrap();
    for (case_units, lens_units, positive, ground, delivering) in [
        (1000, 84000, true, true, true),
        (600, 84400, true, true, true),
        (0, 84900, true, true, false),
        (0, 84900, false, false, false),
        (0, 84800, false, false, false),
        (1000, 84800, true, false, false),
        (1000, 84700, true, false, false),
    ] {
        session.scenario_step(&mut power_run, 1000).unwrap();
        assert_eq!(
            snapshot()["case"]["power"],
            json!({
                "modeled": true,
                "contacts": {"positive": positive, "return": ground},
                "delivering": delivering,
                "case_charge_units": case_units,
                "right_lens_charge_units": lens_units,
                "units_per_percent": 1000,
            })
        );
    }
    session.reset(Some("g2")).unwrap();
    assert_eq!(
        snapshot()["case"]["power"]["right_lens_charge_units"],
        84000
    );
    assert_eq!(snapshot()["case"]["power"]["delivering"], false);
}

#[test]
fn renode_case_lifecycle() {
    let Some(bundle) = common::g2_bundle_fixture("G2 case lifecycle scenario") else {
        return;
    };
    let config = EmulatorConfig {
        g2_bundle: Some(bundle),
        ..Default::default()
    };
    if config.find_renode().is_none() {
        common::skip_or_fail("G2 case lifecycle scenario: renode executable not found");
        return;
    }
    check_case_lifecycle(config);
}
