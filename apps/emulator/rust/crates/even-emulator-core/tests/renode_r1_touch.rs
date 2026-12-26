//! R1 touch-runtime coverage on the shipped Even R1 2.5.0.0005 firmware.
//! Injection drives the IQS7211E register model through P0.17/GPIOTE IRQ6.

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::session::EmulatorSession;
use serde_json::{Value, json};
use std::ops::Deref;

mod common;

struct SessionGuard(EmulatorSession);

impl Deref for SessionGuard {
    type Target = EmulatorSession;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl Drop for SessionGuard {
    fn drop(&mut self) {
        self.0.stop();
    }
}

fn start_session(tag: &str) -> Option<SessionGuard> {
    let context = format!("R1 Renode touch test {tag}");
    let app = common::r1_app_fixture(&context)?;
    let cfg = EmulatorConfig {
        r1_app: Some(app),
        r1_dat: common::r1_dat_if_present(),
        ..Default::default()
    };
    if cfg.find_renode().is_none() {
        common::skip_or_fail(format!("{context}: renode executable not found"));
        return None;
    }
    let session = EmulatorSession::new(cfg).expect("create Renode session");
    session.start().expect("start R1 Renode backend");
    Some(SessionGuard(session))
}

fn log_lines(session: &EmulatorSession) -> Vec<String> {
    let res = session
        .command("events", &json!({"limit": 20000}))
        .expect("events");
    let text = match res {
        Value::String(s) => s,
        other => other.to_string(),
    };
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let events = v
        .get("events")
        .and_then(Value::as_array)
        .cloned()
        .or_else(|| v.as_array().cloned())
        .unwrap_or_default();
    events
        .iter()
        .filter_map(|e| {
            e.get("data")
                .and_then(|d| d.get("line"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .collect()
}

fn has_log(lines: &[String], needle: &str) -> bool {
    lines.iter().any(|line| line.contains(needle))
}

fn count_log(lines: &[String], needle: &str) -> usize {
    lines.iter().filter(|line| line.contains(needle)).count()
}

fn assert_no_tch_err(lines: &[String], step: &str) {
    assert!(
        !has_log(lines, "TCH_ERR"),
        "unexpected touch error after {step}:\n{}",
        lines.join("\n")
    );
}

fn touch_state(session: &EmulatorSession) -> Value {
    session.snapshot()["r1"]["executor"]["shim"]["touch"].clone()
}

fn touch_runtime_gestures(session: &SessionGuard) {

    let boot = log_lines(session);
    for needle in [
        "IQS7211E_Init",
        "Function: nrfx_gpiote_init, error code: NRF_SUCCESS.",
    ] {
        assert!(
            has_log(&boot, needle),
            "missing firmware touch boot evidence {needle:?}\nlogs:\n{}",
            boot.join("\n")
        );
    }
    assert_no_tch_err(&boot, "boot");
    let mut seen = boot.len();

    session
        .inject("r1", "touch_init", json!({"enable": 1}))
        .expect("touch_init");
    let logs = log_lines(session);
    let init_logs = &logs[seen..];
    for needle in ["IQS7211E_Init", "service_touch_open: source=3"] {
        assert!(
            has_log(init_logs, needle),
            "missing touch-init evidence {needle:?}\nlogs:\n{}",
            init_logs.join("\n")
        );
    }
    assert_no_tch_err(init_logs, "touch_init");
    assert_eq!(
        touch_state(session)["enabled"],
        json!(1),
        "touch service not enabled"
    );
    seen = logs.len();

    let mut run = |kind: &str, payload: Value, check: &dyn Fn(&[String], &str)| {
        session
            .inject("r1", kind, payload)
            .unwrap_or_else(|e| panic!("{kind}: {e}"));
        let logs = log_lines(session);
        let new_logs = &logs[seen..];
        check(new_logs, kind);
        assert_no_tch_err(new_logs, kind);
        seen = logs.len();
    };

    run("touch", json!({"gesture": "single"}), &|logs, step| {
        assert!(
            has_log(logs, "[RING]= PRESS ="),
            "{step}: missing PRESS\n{}",
            logs.join("\n")
        );
        assert!(
            has_log(logs, "[RING]= SINGLE_CLICK ="),
            "{step}: missing SINGLE_CLICK\n{}",
            logs.join("\n")
        );
    });

    run("double_click", json!({}), &|logs, step| {
        assert!(
            count_log(logs, "[RING]= PRESS =") >= 2,
            "{step}: expected two PRESS events\n{}",
            logs.join("\n")
        );
        assert!(
            has_log(logs, "[RING]= DOUBLE_CLICK ="),
            "{step}: missing DOUBLE_CLICK\n{}",
            logs.join("\n")
        );
    });

    // The stock firmware has no triple-gesture code. Three independent taps
    // must each be delivered as a single click.
    run("triple_click", json!({}), &|logs, step| {
        assert!(
            count_log(logs, "[RING]= PRESS =") >= 3,
            "{step}: expected three PRESS events\n{}",
            logs.join("\n")
        );
        assert!(
            count_log(logs, "[RING]= SINGLE_CLICK =") >= 3,
            "{step}: expected three SINGLE_CLICK events\n{}",
            logs.join("\n")
        );
    });

    run(
        "gesture",
        json!({"gesture": "long_press"}),
        &|logs, step| {
            assert!(
                has_log(logs, "[RING]= PRESS ="),
                "{step}: missing PRESS\n{}",
                logs.join("\n")
            );
            assert!(
                has_log(logs, "[RING]= LONG_PRESS ="),
                "{step}: missing LONG_PRESS\n{}",
                logs.join("\n")
            );
            assert!(
                has_log(logs, "[RING]= LONG_RELEASE ="),
                "{step}: missing LONG_RELEASE\n{}",
                logs.join("\n")
            );
        },
    );

    run(
        "touch",
        json!({"gesture": "tap_long_press"}),
        &|logs, step| {
            assert!(
                has_log(logs, "[RING]= TAP_LONG_PRESS ="),
                "{step}: missing TAP_LONG_PRESS\n{}",
                logs.join("\n")
            );
        },
    );

    run(
        "gesture",
        json!({"gesture": "swipe", "direction": "up"}),
        &|logs, step| {
            assert!(
                has_log(logs, "[RING]= PRESS ="),
                "{step}: missing PRESS\n{}",
                logs.join("\n")
            );
            assert!(
                has_log(logs, "[RING]= SLIDER_UP ="),
                "{step}: missing SLIDER_UP\n{}",
                logs.join("\n")
            );
        },
    );

    run("slider_down", json!({}), &|logs, step| {
        assert!(
            has_log(logs, "[RING]= PRESS ="),
            "{step}: missing PRESS\n{}",
            logs.join("\n")
        );
        assert!(
            has_log(logs, "[RING]= SLIDER_DOWN ="),
            "{step}: missing SLIDER_DOWN\n{}",
            logs.join("\n")
        );
    });

    run("press", json!({}), &|logs, step| {
        assert!(
            has_log(logs, "[RING]= PRESS ="),
            "{step}: missing PRESS\n{}",
            logs.join("\n")
        );
        assert!(
            !has_log(logs, "[RING]= SINGLE_CLICK ="),
            "{step}: unexpected SINGLE_CLICK before release\n{}",
            logs.join("\n")
        );
    });
    session
        .command("advance", &json!({"ms": 200}))
        .expect("advance hold");
    run("touch_up", json!({}), &|logs, step| {
        assert!(
            has_log(logs, "[RING]= SINGLE_CLICK ="),
            "{step}: missing SINGLE_CLICK after release\n{}",
            logs.join("\n")
        );
        assert!(
            !has_log(logs, "[RING]= PRESS ="),
            "{step}: unexpected PRESS on release\n{}",
            logs.join("\n")
        );
    });

    let touch = touch_state(session);
    let frames = touch["frames"].as_u64().unwrap_or(0);
    assert_eq!(touch["enabled"], json!(1));
    assert_eq!(frames, 28, "unexpected injected frame count: {touch}");
    for counter in ["irq", "reports", "callbacks"] {
        assert!(
            touch[counter].as_u64().unwrap_or(0) >= frames,
            "firmware {counter} count missed injected frames: {touch}"
        );
    }
}

/// Nothing pairs with the emulated ring, so the firmware's touch service must be open after
/// every boot, the first one and any reset, without a `touch_init` from the client. A first
/// tap that comes a while after the boot finds the firmware logging the open before it
/// enables the service, so it has to be waited for too.
fn touch_reaches_the_firmware_after_boot_and_reset(session: &SessionGuard) {
    for step in ["boot", "reset", "a late reset"] {
        if step != "boot" {
            session.reset(Some("r1")).expect("reset r1");
        }
        if step == "a late reset" {
            session.advance(1_700).expect("advance");
        }
        let seen = log_lines(session).len();
        session
            .inject("r1", "touch", json!({"gesture": "tap"}))
            .unwrap_or_else(|e| panic!("tap after {step}: {e}"));
        let logs = log_lines(session);
        let new_logs = &logs[seen.min(logs.len())..];
        assert!(
            has_log(new_logs, "[RING]= SINGLE_CLICK ="),
            "tap after {step} did not reach the firmware\n{}",
            new_logs.join("\n")
        );
    }
}

#[test]
fn r1_touch_suite() {
    let Some(session) = start_session("suite") else {
        return;
    };
    touch_reaches_the_firmware_after_boot_and_reset(&session);
    session.reset(Some("r1")).expect("reset r1 before gesture scenario");
    touch_runtime_gestures(&session);
}
