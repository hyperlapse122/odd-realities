//! R1 Renode sensor/vital hardware-model and injection tests.
//! Uses the shipped Even R1 2.5.0.0005 firmware and skips cleanly when Renode or
//! the firmware fixture is unavailable (EVEN_REQUIRE_RENODE=1 makes a skip fail).

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::r1::frame as f;
use even_emulator_core::session::EmulatorSession;
use serde_json::{Value, json};

mod common;

fn start_session(tag: &str) -> Option<EmulatorSession> {
    let context = format!("R1 Renode sensors test {tag}");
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
    Some(session)
}

fn send(
    session: &EmulatorSession,
    module: u8,
    cmd: u8,
    sub: u8,
    payload: &[u8],
    serial: u16,
    status: u8,
) -> Vec<String> {
    let raw = f::encode_v2(module, cmd, sub, payload, serial, status, "firmware").unwrap();
    let res = session.send_wire("r1", "r1", &raw).expect("send wire");
    res["outgoing"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| x["hex"].as_str().map(|h| h.to_ascii_lowercase()))
        .collect()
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

fn decode_firmware_frames(hexes: &[String]) -> Vec<f::R1Frame> {
    hexes
        .iter()
        .filter_map(|h| {
            let raw = even_emulator_core::util::hex_to_bytes(h).ok()?;
            f::decode_lenient(&raw, Some("firmware")).ok()
        })
        .collect()
}

fn has_log(lines: &[String], needle: &str) -> bool {
    lines.iter().any(|l| l.contains(needle))
}

#[test]
fn r1_sensors_hardware_and_vitals_injection() {
    let Some(mut session) = start_session("r1_sensors_hardware_and_vitals_injection") else {
        return;
    };

    let boot_logs = log_lines(&session);
    for needle in [
        "Chip ID is right 0xA0",
        "YHM2710_init success",
        "success ppg init",
        "IQS7211E_Init",
    ] {
        assert!(
            has_log(&boot_logs, needle),
            "missing firmware hardware-init evidence {needle:?}\nlogs:\n{}",
            boot_logs.join("\n")
        );
    }
    for bad in [
        "Chip ID is not right",
        "failed ppg init",
        "acc fault",
        "TCH_ERR",
    ] {
        assert!(
            !has_log(&boot_logs, bad),
            "unexpected hardware fault {bad:?} in boot logs:\n{}",
            boot_logs.join("\n")
        );
    }

    let boot_snapshot = session.snapshot();
    let shim = &boot_snapshot["r1"]["executor"]["shim"];
    assert!(
        shim["qma"]["chipIdReads"].as_u64().unwrap_or(0) > 0
            && shim["qma"]["initWrites"].as_u64().unwrap_or(0) > 0,
        "QMA6100 model was not initialized by firmware: {}",
        shim["qma"]
    );
    let gh3_before = shim["gh3"]["queued"].as_u64().unwrap_or(0);
    session
        .inject("r1", "gh3_push", json!({"hex": "01020304"}))
        .expect("gh3_push");
    session
        .inject("r1", "gxt_temp", json!({"milli_c": 37250}))
        .expect("gxt_temp");
    let model_snapshot = session.snapshot();
    let model_shim = &model_snapshot["r1"]["executor"]["shim"];
    assert!(
        model_shim["gh3"]["queued"].as_u64().unwrap_or(0) > gh3_before,
        "GH3 FIFO words were not queued: {}",
        model_shim["gh3"]
    );
    assert_eq!(model_shim["gxt"]["temp0"], 37250);
    assert_eq!(model_shim["gxt"]["temp2"], 37250);

    session
        .inject("r1", "connected", json!({}))
        .expect("inject connected");
    let pair = f::encode_v2(1, 0, 8, &[1], 0x0001, 0, "firmware").unwrap();
    let _ = session.send_wire("r1", "r1", &pair).expect("send pairAuth");

    let mut health = 0x11223344u32.to_le_bytes().to_vec();
    health.push(1);
    health.extend_from_slice(&[0u8; 7]);
    let _ = send(&session, 1, 0, 14, &health, 4, 0x02);

    let _ = send(&session, 2, 1, 4, &[], 7, 0x02); // HR test open
    let _ = send(&session, 2, 2, 4, &[], 8, 0x02); // SpO2 test open
    let _ = send(&session, 2, 4, 4, &[], 9, 0x02); // HRV test open

    session
        .inject("r1", "set_hr", json!({"value": 72}))
        .expect("set_hr");
    session
        .inject("r1", "set_spo2", json!({"value": 96}))
        .expect("set_spo2");
    session
        .inject("r1", "set_hrv", json!({"value": 64}))
        .expect("set_hrv");
    common::wait_until(
        &mut session,
        "R1 vital health notifications",
        1500,
        20,
        |s| {
            let lines = log_lines(s);
            [
                "HRV_QUEUED t:2 rmssd:64",
                "last_hrv: 64",
                "ble proto tx:cmd:0x020101",
                "ble proto tx:cmd:0x020201",
                "ble proto tx:cmd:0x020401",
            ]
            .iter()
            .all(|needle| has_log(&lines, needle))
        },
    );

    // The firmware sends these on its own, so they arrive as events with no phone request.
    let drain: Vec<String> = session
        .events_since(0, Some("r1"), 20000)
        .iter()
        .filter(|event| event["kind"] == "wire_out")
        .filter_map(|event| event["data"]["hex"].as_str().map(str::to_ascii_lowercase))
        .collect();
    let frames = decode_firmware_frames(&drain);

    let health_frame = |cmd: u8, value: u8| {
        frames.iter().any(|fr| {
            fr.module == 2
                && fr.cmd == cmd
                && fr.sub == 1
                && fr.status == 2
                && fr.payload.contains(&value)
        })
    };
    assert!(
        health_frame(1, 72),
        "missing firmware HR notification with 72; frames={:?}\ndrain={drain:?}",
        frames.iter().map(|fr| fr.to_json()).collect::<Vec<_>>()
    );
    assert!(
        health_frame(2, 96),
        "missing firmware SpO2 notification with 96; frames={:?}\ndrain={drain:?}",
        frames.iter().map(|fr| fr.to_json()).collect::<Vec<_>>()
    );
    assert!(
        health_frame(4, 64),
        "missing firmware HRV notification with 64; frames={:?}\ndrain={drain:?}",
        frames.iter().map(|fr| fr.to_json()).collect::<Vec<_>>()
    );

    let vitals = &session.readings()["r1"]["vitals"];
    assert_eq!(
        (&vitals["hr"], &vitals["spo2"], &vitals["hrv"]),
        (&json!(72), &json!(96), &json!(64))
    );

    let vital_logs = log_lines(&session);
    for needle in [
        "HRV_QUEUED t:2 rmssd:64",
        "last_hrv: 64",
        "ble proto tx:cmd:0x020101",
        "ble proto tx:cmd:0x020201",
        "ble proto tx:cmd:0x020401",
    ] {
        assert!(
            has_log(&vital_logs, needle),
            "missing firmware vital evidence {needle:?}\nlogs:\n{}",
            vital_logs.join("\n")
        );
    }

    session
        .inject("r1", "set_temp", json!({"temp_c": 30.5}))
        .expect("set_temp");
    session
        .inject("r1", "set_steps", json!({"value": 4321}))
        .expect("set_steps");
    session.inject("r1", "wear", json!({})).expect("wear");
    session
        .inject("r1", "sleep_start", json!({}))
        .expect("sleep_start");
    common::wait_until(
        &mut session,
        "R1 injected sensor action logs",
        1500,
        20,
        |s| {
            let lines = log_lines(s);
            lines
                .iter()
                .any(|l| l.contains("[TEMP] result") && l.contains("min0=30500"))
                && lines
                    .iter()
                    .any(|l| l.contains("TEMP: sensor_cnt=2") && l.contains("temp0=30500"))
                && lines
                    .iter()
                    .any(|l| l.contains("all_kcal:") && l.contains("steps:4321"))
                && lines.iter().any(|l| l.contains("wear_status:1"))
                && lines.iter().any(|l| l.contains("sleep candidate wear=1"))
        },
    );

    let action_logs = log_lines(&session);
    assert!(
        action_logs
            .iter()
            .any(|l| l.contains("[TEMP] result") && l.contains("min0=30500")),
        "missing firmware temperature measurement with injected 30500 mC:\n{}",
        action_logs.join("\n")
    );
    assert!(
        action_logs
            .iter()
            .any(|l| l.contains("TEMP: sensor_cnt=2") && l.contains("temp0=30500")),
        "missing firmware TEMP printf result with 30500 mC:\n{}",
        action_logs.join("\n")
    );
    assert!(
        action_logs
            .iter()
            .any(|l| l.contains("all_kcal:") && l.contains("steps:4321")),
        "missing firmware activity read with injected 4321 steps:\n{}",
        action_logs.join("\n")
    );
    assert!(
        action_logs.iter().any(|l| l.contains("wear_status:1")),
        "missing firmware wear_status:1 after wear injection:\n{}",
        action_logs.join("\n")
    );
    assert!(
        action_logs
            .iter()
            .any(|l| l.contains("sleep candidate wear=1")),
        "missing firmware sleep candidate log after sleep_start:\n{}",
        action_logs.join("\n")
    );

    let readings = &session.readings()["r1"];
    assert_eq!(readings["steps"], 4321);
    assert_eq!(readings["vitals"]["temp"], 30.5);
    assert_eq!(readings["wear"], true);

    let actions_before = session.snapshot()["r1"]["executor"]["shim"]["firmwareActionsCompleted"]
        .as_u64()
        .unwrap_or(0);
    session
        .inject("r1", "sleep_end", json!({}))
        .expect("sleep_end");
    common::wait_until(
        &mut session,
        "R1 sleep_end firmware actions",
        1500,
        20,
        |s| {
            s.snapshot()["r1"]["executor"]["shim"]["firmwareActionsCompleted"]
                .as_u64()
                .unwrap_or(0)
                >= actions_before + 2
        },
    );
    let end_snapshot = session.snapshot();
    assert!(
        end_snapshot["r1"]["fault"].is_null(),
        "firmware faulted after sleep_end: {}",
        end_snapshot["r1"]["fault"]
    );
    let actions_after = end_snapshot["r1"]["executor"]["shim"]["firmwareActionsCompleted"]
        .as_u64()
        .unwrap_or(0);
    assert!(
        actions_after >= actions_before + 2,
        "sleep_end firmware actions did not execute: before={actions_before} after={actions_after}"
    );

    assert!(
        session
            .inject("r1", "not_a_real_inject_kind", json!({}))
            .is_err(),
        "unsupported inject kind must return an explicit error"
    );

    session.stop();
}
