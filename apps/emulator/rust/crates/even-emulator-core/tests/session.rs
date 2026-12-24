use common::{Shared, shared};
use even_emulator_core::errors::EmulatorError;
use even_emulator_core::g2::services;
use even_emulator_core::r1::frame as r1_frame;
use even_emulator_core::session::{EmulatorSession, ScenarioRun};
use serde_json::{Value, json};
use std::sync::MutexGuard;

mod common;

static G2: Shared = Shared::new();
static R1: Shared = Shared::new();

fn g2() -> Option<MutexGuard<'static, EmulatorSession>> {
    shared(&G2, || common::g2_config("G2 session tests"))
}

fn r1() -> Option<MutexGuard<'static, EmulatorSession>> {
    shared(&R1, || common::r1_config("R1 session tests"))
}

/// Creates a text page and returns once the firmware has acknowledged it.
fn create_text_page(session: &EmulatorSession, content: &str) {
    let since = session.last_event_seq();
    session
        .g2_message(
            "evenhub_main_msg_ctx",
            &json!({
                "Cmd": 0,
                "MagicRandom": 3,
                "CreateMessage": {
                    "ContainerTotalNum": 1,
                    "TextObject": [{
                        "ContainerID": 1,
                        "ContainerName": "main",
                        "IsEventCapture": 1,
                        "Content": content,
                        "XPosition": 10,
                        "YPosition": 10,
                        "Width": 200,
                        "Height": 50
                    }],
                    "widgetId": 10000
                }
            }),
            Some(&json!("0xE0")),
            0x20,
            None,
            247,
            "g2_r",
        )
        .unwrap();
    let ack = common::wait_for_g2_reply(
        session,
        since,
        "EvenHub CREATE_PAGE_ACK",
        0xE0,
        services::parse_evenhub,
        |reply| reply["cmd"] == 1 && reply["magic"] == 3,
    );
    assert_eq!(ack["is_success"], true, "page create was rejected: {ack}");
}

fn r1_log_contains(session: &EmulatorSession, since: u64, needle: &str) -> bool {
    session
        .events_since(since, Some("r1"), 100_000)
        .iter()
        .any(|event| {
            event["channel"] == "log"
                && event["data"]["line"]
                    .as_str()
                    .is_some_and(|line| line.contains(needle))
        })
}

fn r1_frames(result: &Value) -> Vec<r1_frame::R1Frame> {
    result["outgoing"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|item| even_emulator_core::util::hex_to_bytes(item["hex"].as_str()?).ok())
        .filter_map(|raw| r1_frame::decode_lenient(&raw, Some("firmware")).ok())
        .collect()
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn g2_auth_role_evenhub_click() {
    let Some(session) = g2() else {
        return;
    };
    session.reset(Some("g2")).unwrap();
    let auth = session
        .g2_message(
            "DevCfgDataPackage",
            &json!({"commandId": 4, "magicRandom": 1, "authMgr": {"secAuth": true, "phoneType": 4}}),
            Some(&json!("0x80")),
            0,
            None,
            247,
            "g2_r",
        )
        .unwrap();
    assert!(!auth["outgoing"].as_array().unwrap().is_empty());
    session
        .g2_message(
            "DevCfgDataPackage",
            &json!({"commandId": 5, "magicRandom": 2, "roleChange": {"asCmdRole": 1}}),
            Some(&json!("0x80")),
            0,
            None,
            247,
            "g2_r",
        )
        .unwrap();
    let before = session.screenshot_4bpp("g2").unwrap();
    create_text_page(&session, "Hello");
    session.advance(300).unwrap();
    assert_ne!(session.screenshot_4bpp("g2").unwrap(), before);
    let out = session
        .inject("g2", "gesture", json!({"action": "click"}))
        .unwrap();
    assert!(out.is_object());
    assert!(!session.events_since(0, None, 500).is_empty());
    let png = session.screenshot_png("g2", 1).unwrap();
    assert!(png.starts_with(b"\x89PNG"));
}

#[test]
fn r1_pair_status_health() {
    let Some(session) = r1() else {
        return;
    };
    session.inject("r1", "connected", json!({})).unwrap();
    let out = session
        .r1_send(
            &json!("system"),
            &json!(0),
            &json!("pairAuth"),
            Some("01"),
            2,
            1,
            "firmware",
            "r1",
        )
        .unwrap();
    assert!(!out["outgoing"].as_array().unwrap().is_empty());
    assert_eq!(out["outgoing"][0]["decoded"]["ok"], true, "{out}");
    let out = session
        .r1_send(
            &json!("system"),
            &json!(0),
            &json!("deviceStatus"),
            Some(""),
            0,
            0x1234,
            "firmware",
            "r1",
        )
        .unwrap();
    assert!(r1_frames(&out).iter().any(|f| f.serial == 0x1234), "{out}");

    // Open the heart rate and SpO2 tests, so the firmware reports the readings.
    for (cmd, serial) in [(1, 7), (2, 8)] {
        let open = r1_frame::encode_v2(2, cmd, 4, &[], serial, 0x02, "firmware").unwrap();
        session.send_wire("r1", "r1", &open).unwrap();
    }
    let since = session.last_event_seq();
    session.inject("r1", "wear", json!({"worn": true})).unwrap();
    session
        .inject("r1", "set_hr", json!({"value": 77}))
        .unwrap();
    session
        .inject("r1", "set_spo2", json!({"value": 98}))
        .unwrap();
    session
        .inject("r1", "set_steps", json!({"value": 5000}))
        .unwrap();
    session.inject("r1", "sleep_start", json!({})).unwrap();
    session.advance(1500).unwrap();
    let drain = r1_frame::encode_v2(1, 0, 1, &[], 0x20, 0, "firmware").unwrap();
    session.send_wire("r1", "r1", &drain).unwrap();
    // The firmware sends readings on its own, so they may arrive before the drain request.
    let sent: Vec<Value> = session
        .events_since(since, Some("r1"), 20000)
        .into_iter()
        .filter(|event| event["kind"] == "wire_out")
        .map(|event| event["data"].clone())
        .collect();
    let frames = r1_frames(&json!({ "outgoing": sent }));
    for (cmd, value) in [(1, 77), (2, 98)] {
        assert!(
            frames
                .iter()
                .any(|f| f.module == 2 && f.cmd == cmd && f.sub == 1 && f.payload.contains(&value)),
            "no health report with {value}: {frames:?}"
        );
    }
    assert!(r1_log_contains(&session, since, "steps:5000"));
    assert!(r1_log_contains(&session, since, "sleep candidate wear=1"));
    session.inject("r1", "sleep_end", json!({})).unwrap();
    assert!(session.snapshot()["r1"]["fault"].is_null());
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn bundled_scenarios_run() {
    let Some(config) = common::both_config("bundled scenarios") else {
        return;
    };
    let session = common::started(config);
    for name in [
        "g2_boot_touch.json",
        "g2_evenhub_page.json",
        "g2_case_lifecycle.json",
        "g2_case_power.json",
        "r1_health_roundtrip.json",
        "full_pairing.json",
    ] {
        let res = session.run_scenario_file(name).unwrap();
        assert!(res["steps"].as_array().unwrap().len() >= 3);
        assert!(res["snapshot"]["g2"].is_object());
    }
    session.stop();
}

#[test]
fn a_scenario_runs_in_units_that_split_long_advances() {
    let Some(session) = r1() else {
        return;
    };
    let scenario = json!({"name": "units", "steps": [
        {"op": "advance", "ms": 2500},
        {"op": "inject", "device": "r1", "kind": "wear", "payload": {"worn": true}},
    ]});
    let start_ms = session.time_ms();
    let mut run = ScenarioRun::new(&scenario);
    let mut times = Vec::new();
    let mut chunks = Vec::new();
    let result = loop {
        chunks.push(run.next_advance_ms(1000));
        if let Some(result) = session.scenario_step(&mut run, 1000).unwrap() {
            break result;
        }
        times.push(session.time_ms() - start_ms);
    };
    assert_eq!(
        times,
        [1000, 2000, 2500],
        "one unit per 1000 ms of device time"
    );
    assert_eq!(chunks, [Some(1000), Some(1000), Some(500), None]);
    let steps = result["steps"].as_array().unwrap();
    assert_eq!(steps.len(), 2);
    assert_eq!(steps[0]["result"]["advanced_ms"], 2500);
    assert_eq!(steps[1]["op"], "inject");
    assert_eq!(result["name"], "units");
    assert!(result["snapshot"]["r1"].is_object());
}

#[test]
fn scenario_screenshot_contained() {
    let Some(session) = r1() else {
        return;
    };
    for path in ["/tmp/escape.png", "../escape.png"] {
        let err = session
            .scenario_run(&json!({"steps": [{"op": "screenshot", "path": path}]}))
            .unwrap_err();
        assert!(
            matches!(err, EmulatorError::Protocol(_)),
            "expected Protocol error for {path}: {err:?}"
        );
    }
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn generic_schema_escape_hatch() {
    let Some(session) = r1() else {
        return;
    };
    let names = session.command("schema_messages", &json!({})).unwrap();
    assert!(
        names
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n == "DevCfgDataPackage")
    );
    let info = session
        .command("schema_message", &json!({"message": "G2SettingPackage"}))
        .unwrap();
    assert_eq!(info["name"], "G2SettingPackage");
    assert!(info["fields"].as_array().unwrap().len() > 5);
}

#[test]
fn malformed_protobuf_wire_is_rejected_without_panic() {
    let Some(session) = g2() else {
        return;
    };
    let malformed = vec![0x80u8; 24];
    for sid in [0x80u8, 0x09, 0xE0, 0x07, 0x01, 0x91, 0xC0] {
        let frames = even_emulator_core::g2::frame::encode_frame(&malformed, sid, 0, 247, 1, 1, 2);
        for frame in frames {
            let _ = session.send_wire("g2", "g2_r", &frame);
        }
    }
    // Length varint overflow must return a protocol error, not panic.
    let length_overflow = [0x0au8, 0xff, 0xff, 0xff, 0xff, 0x7f];
    let frames =
        even_emulator_core::g2::frame::encode_frame(&length_overflow, 0xE0, 0, 247, 2, 1, 2);
    for frame in frames {
        let _ = session.send_wire("g2", "g2_r", &frame);
    }
    let snap = session.snapshot();
    assert!(snap.is_object());
    assert!(snap["g2"]["fault"].is_null(), "{}", snap["g2"]["fault"]);
    assert!(
        session
            .inject("g2", "gesture", json!({"action": "click"}))
            .is_ok()
    );
}

#[test]
fn screenshot_scale_advance_and_sid_bounds() {
    let Some(config) = common::g2_config("session bounds") else {
        return;
    };
    let session = common::started(config);
    assert!(session.screenshot_png("g2", 0).is_err());
    assert!(session.screenshot_png("g2", 17).is_err());
    assert!(session.advance(86_400_001).is_err());
    assert!(
        session
            .g2_send(&json!(300), Some("01"), 0, None, 247, "g2_r")
            .is_err()
    );
    assert!(
        session
            .g2_send(&json!("0x1ff"), Some("01"), 0, None, 247, "g2_r")
            .is_err()
    );
    let hex_prefix = session
        .g2_send(&json!("0x80"), Some("0x01"), 0, None, 247, "g2_r")
        .unwrap();
    assert_eq!(hex_prefix["payload_hex"], "01");
    assert_eq!(hex_prefix["sid"], 128);
    session.stop();
    assert!(session.advance(1).is_err());
    assert!(session.reset(None).is_err());
}

#[test]
fn r1_inject_string_does_not_read_local_files() {
    let Some(session) = r1() else {
        return;
    };
    let dir = even_emulator_core::util::create_private_temp_dir("even-r1-inject-test").unwrap();
    let file = dir.join("secret.txt");
    std::fs::write(&file, b"SECRET-FILE-CONTENT").unwrap();
    let path_text = file.to_string_lossy().to_string();
    session
        .inject("r1", "firmware", json!({"data": path_text}))
        .unwrap();
    let snap = session.snapshot();
    let expected = snap["r1"]["dfu"]["expected_firmware_size"]
        .as_u64()
        .expect("expected_firmware_size");
    assert_eq!(expected, path_text.len() as u64);
    assert_ne!(expected, 19);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn r1_reset_reboots_out_of_the_bootloader() {
    let Some(session) = r1() else {
        return;
    };
    session.inject("r1", "connected", json!({})).unwrap();
    session.send_wire("r1", "buttonless", &[0x01]).unwrap();
    assert_eq!(session.snapshot()["r1"]["dfu"]["mode"], "bootloader");
    let seq = session.last_event_seq();

    session.reset(Some("r1")).unwrap();

    let kinds: Vec<String> = session
        .events_since(seq, Some("r1"), 100)
        .iter()
        .filter(|event| event["channel"] == "dfu")
        .map(|event| event["kind"].as_str().unwrap_or_default().to_string())
        .collect();
    assert_eq!(kinds, vec!["reboot"]);
    assert_eq!(session.snapshot()["r1"]["dfu"]["mode"], "app");
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn frame_since_returns_pixels_only_when_the_lens_changed() {
    let Some(session) = g2() else {
        return;
    };
    session.reset(Some("g2")).unwrap();
    let first = session.frame_since("g2", 0).unwrap();
    let fb = first.fb4.clone().expect("first read returns the frame");
    assert_eq!(fb, session.screenshot_4bpp("g2").unwrap());
    let same = session.frame_since("g2", first.seq).unwrap();
    assert_eq!((same.seq, same.fb4), (first.seq, None));

    create_text_page(&session, "Hello");
    session.advance(300).unwrap();
    let changed = session.frame_since("g2", first.seq).unwrap();
    assert!(changed.seq > first.seq);
    assert_ne!(changed.fb4.expect("changed frame"), fb);
    let now = session.time_ms();
    assert_eq!(session.advance_ms(250).unwrap(), now + 250);
}
