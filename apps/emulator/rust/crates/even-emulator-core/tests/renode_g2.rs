//! Even G2 (Apollo510B) Renode firmware checkpoints: boot/HCI, Nema command-list capture,
//! frame capture metadata/fallback and hardware input/injection boundaries.
//! Tests skip cleanly when Renode or the shipped G2 firmware bundle is unavailable.

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::session::EmulatorSession;
use serde_json::{Value, json};

mod common;

#[test]
fn g2_shipped_firmware_reaches_nema_input_and_codec_boundaries() {
    let Some(bundle) = common::g2_bundle_fixture("G2 Renode test") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        ..Default::default()
    };
    let Some(_renode) = cfg.find_renode() else {
        common::skip_or_fail("G2 Renode test: renode executable not found");
        return;
    };
    let mut session = EmulatorSession::new(cfg).expect("create Renode session");
    let _ = session.start().expect("start G2 Renode backend");

    // 1. Boot/HCI checkpoints + honest frame fallback metadata.
    let snap = session.snapshot();
    let g2 = &snap["g2"];
    let ex = &g2["executor"];
    assert_eq!(g2["executes_firmware"], true);
    assert_eq!(
        g2["fault"],
        Value::Null,
        "G2 firmware should not fault: {g2}"
    );
    let uart = session.get_file("g2/uart1.txt").unwrap();
    let uart = String::from_utf8_lossy(&uart);
    assert!(uart.contains("BLE FW Ver: 4.4.2.0"));
    assert!(uart.contains("original trim value:0x7, new trim value:0x7"));
    let cp = &ex["checkpoints"];
    for key in [
        "em9305_log",
        "em9305_init",
        "reset_ok",
        "trim_ok",
        "ble_fw_version",
        "hci_reset_command",
        "hci_reset_complete",
        "nvm_trim_read",
        "active_state",
    ] {
        assert_eq!(cp[key], true, "G2 checkpoint {key} should be true: {cp}");
    }
    assert_eq!(cp["fault"], false);
    assert_eq!(
        cp["nema_command_lists"], true,
        "start() runs the UI start, so the firmware has submitted Nema lists"
    );
    let cap = ex["em9305_capture_log"].as_str().unwrap_or("");
    assert!(
        cap.contains("HCI_RSP 04 0e 04 01 03 0c 00"),
        "HCI Reset Command Complete missing from capture: {cap}"
    );
    assert!(
        ex["pc"].as_str().map(|p| !p.is_empty()).unwrap_or(false),
        "G2 PC missing"
    );

    let capture = &ex["capture"];
    assert!(
        capture["source"] == "diagnostic_canvas" || capture["source"] == "framebuffer",
        "capture.source invalid: {capture}"
    );
    let fb_meta = &capture["frames"]["fb_a4.bin"];
    assert_eq!(fb_meta["size"], 576 * 288 / 2);
    let fb_non_empty = capture["fb_a4_non_empty"].as_bool().unwrap_or(false);
    assert_eq!(
        fb_non_empty,
        fb_meta["non_empty"].as_bool().unwrap_or(false)
    );
    assert_eq!(
        capture["source"] == "framebuffer",
        fb_non_empty,
        "capture source must be honest about framebuffer content"
    );
    assert_eq!(ex["frames"]["fb_a4.bin"]["size"], 576 * 288 / 2);

    // 2. GX8002 codec UART3 BUXX boundary: firmware TX frames and emulator RX injection.
    session
        .inject("g2", "shell", json!({"line": "codec open"}))
        .expect("codec open shell command");
    common::wait_until(&mut session, "G2 codec UART3 TX frames", 1500, 50, |s| {
        s.snapshot()["g2"]["executor"]["uart3_bytes"]
            .as_u64()
            .unwrap_or(0)
            >= 8
    });
    let snap = session.snapshot();
    let ex = &snap["g2"]["executor"];
    let uart3_bytes = ex["uart3_bytes"].as_u64().unwrap_or(0);
    assert!(
        uart3_bytes >= 8,
        "codec BUXX frames not captured on UART3: {uart3_bytes}"
    );
    assert_eq!(ex["checkpoints"]["codec_uart_tx"], true);
    let uart3 = session
        .get_file("g2/uart3.bin")
        .expect("uart3 codec capture file");
    assert_eq!(
        &uart3[..4],
        b"BUXX",
        "codec UART capture is not a BUXX frame stream"
    );

    let seq = session.last_event_seq();
    let _ = session
        .inject("g2", "codec_uart", json!({"hex": "42555858"}))
        .expect("inject codec UART RX bytes");
    let events = session.events_since(seq, Some("g2"), 200);
    let events_text = Value::Array(events).to_string();
    assert!(
        events_text.contains("codec_uart_rx") && events_text.contains("\"rx_fifo\":4"),
        "codec UART injection event missing/rx FIFO empty: {events_text}"
    );

    // 3. Firmware shell app start drives the original UI to Nema command submission.
    let _ = session
        .inject("g2", "shell", json!({"line": "singleStart 1"}))
        .expect("start UI app via firmware shell");
    common::wait_until(&mut session, "G2 UI Nema command lists", 3000, 50, |s| {
        let snap = s.snapshot();
        let ex = &snap["g2"]["executor"];
        ex["nema"]["kicks"].as_u64().unwrap_or(0) > 1
            && ex["nema"]["lists"].as_u64().unwrap_or(0) > 0
            && ex["nema_cmdlist_bytes"].as_u64().unwrap_or(0) >= 8
    });
    let snap = session.snapshot();
    let g2 = &snap["g2"];
    let ex = &g2["executor"];
    assert_eq!(g2["fault"], Value::Null, "UI app start faulted: {g2}");
    let lists = ex["nema"]["lists"].as_u64().unwrap_or(0);
    let kicks = ex["nema"]["kicks"].as_u64().unwrap_or(0);
    assert!(
        kicks > 1,
        "UI start should kick Nema ring: kicks={kicks} lists={lists}"
    );
    assert!(
        lists > 0,
        "UI start should submit Nema command lists: kicks={kicks} lists={lists}"
    );
    assert_eq!(ex["checkpoints"]["nema_command_lists"], true);
    let cmdlist_bytes = ex["nema_cmdlist_bytes"].as_u64().unwrap_or(0);
    assert!(
        cmdlist_bytes >= 8,
        "Nema command list capture missing: {cmdlist_bytes}"
    );
    let blob = session
        .get_file("g2/nema_cmdlists.bin")
        .expect("captured Nema command list file");
    assert_eq!(&blob[..4], b"NCL0", "Nema command list magic mismatch");
    let nema_log = session
        .get_file("g2/nema_capture.log")
        .expect("Nema capture log file");
    assert!(
        String::from_utf8_lossy(&nema_log).contains("CL#"),
        "Nema capture log has no command list"
    );

    // 4. Firmware input-event path (touchpad/display injection command).
    let seq = session.last_event_seq();
    session
        .inject("g2", "input", json!({"device": 0, "event": 1, "value": 0}))
        .expect("inject firmware input event");
    common::wait_until(&mut session, "G2 firmware input event", 500, 25, |s| {
        Value::Array(s.events_since(seq, Some("g2"), 200))
            .to_string()
            .contains("firmware_input")
    });
    let events = session.events_since(seq, Some("g2"), 200);
    let events_text = Value::Array(events).to_string();
    assert!(
        events_text.contains("firmware_input"),
        "firmware input injection event missing: {events_text}"
    );

    // 5. IMU/ALS I2C register injection through G2Iom emulator hook.
    let _ = session
        .inject("g2", "imu_reg", json!({"reg": 0x1a, "value": 0x20}))
        .expect("inject IMU register");
    let _ = session
        .inject("g2", "als_reg", json!({"reg": 0x00, "value": 0x1234}))
        .expect("inject ALS register");
    let snap = session.snapshot();
    let hook_log = snap["g2"]["executor"]["i2c_hook_log"]
        .as_str()
        .unwrap_or("");
    assert!(
        hook_log.contains("I2C_HOOK W dev=0x69 reg=0x1a val=0x20")
            && hook_log.contains("dev=0x69 reg=0x1a -> 0x20"),
        "IMU hook write/readback missing: {hook_log}"
    );
    assert!(
        hook_log.contains("I2C_HOOK W dev=0x45 reg=0x0 val=0x1234")
            && hook_log.contains("dev=0x45 reg=0x0 -> 0x1234"),
        "ALS hook write/readback missing: {hook_log}"
    );

    session.stop();
}

#[test]
fn g2_firmware_answers_case_status_poll_on_uart2() {
    let Some(bundle) = common::g2_bundle_fixture("G2 case UART test") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        ..Default::default()
    };
    if cfg.find_renode().is_none() {
        common::skip_or_fail("G2 case UART test: renode executable not found");
        return;
    }
    let mut session = EmulatorSession::new(cfg).expect("create Renode session");
    session.start().expect("start G2 Renode backend");
    let status = json!({"soc": 81, "charging": true, "lid_status": 1});
    let since = session.last_event_seq();
    session
        .inject("g2", "case_status_poll", status.clone())
        .expect("send standalone case poll");
    common::wait_until(&mut session, "G2 case UART firmware reply", 750, 50, |s| {
        s.get_file("g2/uart2.bin")
            .is_some_and(|bytes| bytes.len() >= 15)
    });
    let reply = session.get_file("g2/uart2.bin").expect("read UART2 reply");
    assert_eq!(&reply[..8], &[0x5a, 0xa5, 0xff, 10, 0x13, 1, 2, 6]);
    assert_eq!(
        reply[14],
        reply[..14]
            .iter()
            .fold(0_u8, |sum, byte| sum.wrapping_add(*byte))
    );

    assert!(session.inject("g2", "case_insert", json!({})).is_err());
    session
        .inject("g2", "case_insert", status.clone())
        .expect("insert lens");
    common::wait_until(&mut session, "G2 case insertion reply", 750, 50, |s| {
        s.get_file("g2/uart2.bin")
            .is_some_and(|bytes| bytes.len() == reply.len() + 15)
    });
    for action in ["case_insert", "case_remove", "case_remove"] {
        let payload = if action == "case_remove" {
            json!({})
        } else {
            status.clone()
        };
        session.inject("g2", action, payload).expect(action);
        session.advance(100).expect("advance case UART");
    }
    let after_removal = session.get_file("g2/uart2.bin").expect("read UART2");
    assert_eq!(after_removal.len(), reply.len() + 15);

    session
        .inject("g2", "case_insert", status)
        .expect("reinsert");
    common::wait_until(&mut session, "G2 case reinsertion reply", 750, 50, |s| {
        s.get_file("g2/uart2.bin")
            .is_some_and(|bytes| bytes.len() == after_removal.len() + 15)
    });
    let events = session.events_since(since, Some("g2"), 10_000);
    let transitions: Vec<_> = events
        .iter()
        .filter(|event| event["channel"] == "case")
        .map(|event| {
            assert_eq!(event["data"]["modeled"], true);
            event["kind"].as_str().unwrap()
        })
        .collect();
    assert_eq!(transitions, ["inserted", "removed", "inserted"]);
}
