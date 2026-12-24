//! Renode executor smoke/checkpoint tests with the shipped G2/R1 firmware images.
//! Tests skip cleanly when Renode or the firmware assets are unavailable.

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::session::EmulatorSession;
use serde_json::json;
use std::path::PathBuf;

mod common;

fn renode_or_skip(cfg: &EmulatorConfig) -> Option<PathBuf> {
    match cfg.find_renode() {
        Some(p) => Some(p),
        None => {
            common::skip_or_fail("Renode test: renode executable not found");
            None
        }
    }
}

#[test]
fn g2_shipped_bundle_reaches_em9305_hci_init() {
    let Some(bundle) = common::g2_bundle_fixture("G2 Renode test") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        ..Default::default()
    };
    let Some(_renode) = renode_or_skip(&cfg) else {
        return;
    };
    let session = EmulatorSession::new(cfg).expect("create Renode session");
    let caps = session.capabilities();
    assert_eq!(caps["name"], "renode");
    assert_eq!(caps["executes_firmware"], true);
    assert_eq!(caps["devices"], json!(["g2"]));
    assert_eq!(caps["display"], true);
    assert_eq!(caps["touch"], true);
    assert_eq!(caps["mic"], true);
    assert_eq!(caps["ble"], true);
    assert_eq!(caps["ota"], false);

    let status = session.start().expect("start G2 Renode backend");
    assert_eq!(status["backend"], "renode");
    assert_eq!(status["started"], true);
    assert_eq!(status["devices"], json!(["g2"]));
    assert_eq!(status["g2"]["running"], true);

    let cli_status = session
        .command("status", &json!({}))
        .expect("status command");
    assert_eq!(cli_status["backend"], "renode");
    let cli_snapshot = session
        .command("snapshot", &json!({}))
        .expect("snapshot command");
    assert_eq!(cli_snapshot["backend"], "renode");

    let snap = session.snapshot();
    let g2 = &snap["g2"];
    let ex = &g2["executor"];
    assert_eq!(g2["executes_firmware"], true);
    assert_eq!(g2["fault"], serde_json::Value::Null);
    assert_eq!(ex["fault"], serde_json::Value::Null);
    let cp = &ex["checkpoints"];
    for key in [
        "em9305_log",
        "em9305_init",
        "active_state",
        "reset_ok",
        "trim_ok",
        "ble_fw_version",
        "nvm_trim_read",
        "hci_reset_command",
        "hci_reset_complete",
    ] {
        assert_eq!(cp[key], true, "G2 checkpoint {key} should be true: {cp}");
    }
    assert_eq!(cp["fault"], false);
    let pc = ex["pc"].as_str().expect("G2 PC string");
    assert!(!pc.is_empty());
    assert_ne!(pc.to_ascii_lowercase(), "0xeffffffe");
    let ins = ex["executed_instructions"].as_u64().unwrap_or(0);
    assert!(ins > 0, "G2 executed instructions should be positive");
    let cap = ex["em9305_capture_log"].as_str().unwrap_or("");
    assert!(
        cap.contains("HCI_RSP 04 0e 04 01 03 0c 00"),
        "HCI Reset Command Complete event missing from capture: {cap}"
    );
    // The whole log: once the firmware log is on, the boot lines leave `uart_tail`.
    let uart = String::from_utf8_lossy(&session.get_file("g2/uart1.txt").expect("G2 UART log"))
        .into_owned();
    assert!(
        uart.contains("Enter active state"),
        "UART log missing active state: {uart}"
    );
    assert!(
        uart.contains("am_devices_em9305_init status:0x0"),
        "UART log missing EM9305 init: {uart}"
    );

    let png = session.screenshot_png("g2", 1).expect("G2 frame png");
    assert!(png.len() > 100);
    assert_eq!(&png[..8], &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
    let fb = session.screenshot_4bpp("g2").expect("G2 frame 4bpp");
    assert_eq!(fb.len(), 576 * 288 / 2);

    session.stop();
}

#[test]
fn r1_shipped_firmware_boots_protocol_and_delivers_ble_connected() {
    let Some(app) = common::r1_app_fixture("R1 Renode test") else {
        return;
    };
    let cfg = EmulatorConfig {
        r1_app: Some(app),
        r1_dat: common::r1_dat_if_present(),
        ..Default::default()
    };
    let Some(_renode) = renode_or_skip(&cfg) else {
        return;
    };
    let mut session = EmulatorSession::new(cfg).expect("create Renode session");
    let caps = session.capabilities();
    assert_eq!(caps["name"], "renode");
    assert_eq!(caps["devices"], json!(["r1"]));
    assert_eq!(caps["executes_firmware"], true);
    assert_eq!(caps["storage"], true);
    assert_eq!(caps["ble"], true);
    assert_eq!(caps["sensors"], true);
    assert_eq!(caps["dfu"], true);
    assert_eq!(caps["ota"], false);

    let status = session.start().expect("start R1 Renode backend");
    assert_eq!(status["backend"], "renode");
    assert_eq!(status["devices"], json!(["r1"]));
    assert_eq!(status["r1"]["running"], true);
    let cli_status = session
        .command("status", &json!({}))
        .expect("status command");
    assert_eq!(cli_status["backend"], "renode");
    let cli_snapshot = session
        .command("snapshot", &json!({}))
        .expect("snapshot command");
    assert_eq!(cli_snapshot["backend"], "renode");

    common::wait_until(&mut session, "R1 protocol and BLE readiness", 2000, 25, |s| {
        let snap = s.snapshot();
        let ex = &snap["r1"]["executor"];
        let svc = &ex["shim"]["svcCounts"];
        svc["0x60"].as_u64().unwrap_or(0) >= 1
            && svc["0x61"].as_u64().unwrap_or(0) >= 1
            && ex["executed_instructions"].as_u64().unwrap_or(0) > 0
    });
    let snap = session.snapshot();
    let r1 = &snap["r1"];
    let ex = &r1["executor"];
    let shim = &ex["shim"];
    let svc = &shim["svcCounts"];
    assert!(
        svc["0x60"].as_u64().unwrap_or(0) >= 1,
        "svc 0x60 count: {svc}"
    );
    assert!(
        svc["0x61"].as_u64().unwrap_or(0) >= 1,
        "svc 0x61 count: {svc}"
    );
    assert!(ex["executed_instructions"].as_u64().unwrap_or(0) > 0);
    let pc = ex["pc"].as_u64().unwrap_or(0);
    assert_ne!(pc, 0xEFFF_FFFE);
    let name = shim["deviceName"].as_str().unwrap_or("");
    assert!(
        name.starts_with("EVEN R1_"),
        "unexpected R1 device name {name:?}"
    );

    let events = session
        .command("events", &json!({"limit": 500}))
        .expect("events command");
    let events_text = events.to_string();
    assert!(
        events_text.contains("APP B210 START"),
        "firmware boot log missing from events: {events_text}"
    );
    assert!(
        events_text.contains("proto_port_init: initialized successfully"),
        "protocol init log missing from events: {events_text}"
    );

    let seq = session.last_event_seq();
    let _ = session
        .inject("r1", "connected", json!({}))
        .expect("inject connected");
    common::wait_until(&mut session, "R1 Connected firmware log", 500, 25, |s| {
        s.events_since(seq, Some("r1"), 500)
            .iter()
            .any(|event| event.to_string().contains("Connected"))
    });
    let events = session
        .command("events", &json!({"limit": 500}))
        .expect("events command");
    let events_text = events.to_string();
    assert!(
        events_text.contains("Connected"),
        "BLE connected log missing after inject: {events_text}"
    );

    let png = session.screenshot_png("r1", 1).expect("R1 frame png");
    assert_eq!(&png[..8], &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
    let fb = session.screenshot_4bpp("r1").expect("R1 frame 4bpp");
    assert_eq!(fb.len(), 576 * 288 / 2);

    session.stop();
}
