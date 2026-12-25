//! G2 Renode hardware I/O and phone BLE/HCI boundary verification on the shipped
//! 2.5.0.14 firmware image. Covers the CY8C4046 touch controller, firmware input/log
//! paths, codec UART3, IMU/ALS register hooks, and the phone GATT 5450/5401 -> firmware
//! AA transport -> 5402 notification round trip.
//! Tests skip cleanly when Renode or the shipped G2 bundle is unavailable.

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::g2::frame as fr;
use even_emulator_core::session::EmulatorSession;
use even_emulator_core::util::hex_to_bytes;
use serde_json::{Value, json};

mod common;

fn start_g2() -> Option<EmulatorSession> {
    let bundle = common::g2_bundle_fixture("G2 I/O Renode test")?;
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        // These boundaries are checked on the idle firmware, before anything starts the UI.
        g2_start_ui: false,
        ..Default::default()
    };
    if cfg.find_renode().is_none() {
        common::skip_or_fail("G2 I/O Renode test: renode executable not found");
        return None;
    }
    let session = EmulatorSession::new(cfg).expect("create Renode session");
    session.start().expect("start G2 Renode backend");
    Some(session)
}

fn file_text(session: &EmulatorSession, path: &str) -> String {
    String::from_utf8_lossy(
        &session
            .get_file(path)
            .unwrap_or_else(|| panic!("missing capture file {path}")),
    )
    .to_string()
}

#[track_caller]
fn wait_uart_contains(session: &mut EmulatorSession, label: &str, needle: &str) {
    common::wait_until(session, label, 2000, 50, |s| {
        file_text(s, "g2/uart1.txt").contains(needle)
    });
}

#[track_caller]
fn wait_touch_reports(session: &mut EmulatorSession, label: &str, before: usize) {
    common::wait_until(session, label, 1500, 25, |s| {
        file_text(s, "g2/touch_capture.log")
            .matches("REPORT read")
            .count()
            > before
    });
}

fn touch_input_codec_and_register_checks(session: &mut EmulatorSession) {
    session
        .inject(
            "g2",
            "shell",
            json!({"line": "AT^LOGTYPE UART -d/STORE_UART"}),
        )
        .expect("enable firmware UART logs");
    wait_uart_contains(session, "G2 UART log switch ack", "log type set");

    let touch_boot = file_text(session, "g2/touch_capture.log");
    assert!(
        touch_boot.contains("CFG write threshold=800") && touch_boot.contains("ACK read 07 00 17"),
        "touch boot init missing from touch_capture.log: {touch_boot}"
    );

    session
        .inject("g2", "shell", json!({"line": "tp cfg read"}))
        .expect("tp cfg read");
    wait_uart_contains(session, "G2 tp cfg read response", "Gesture cfg: long_press_threshold_ms=800");
    session
        .inject("g2", "shell", json!({"line": "tp cfg write 1000"}))
        .expect("tp cfg write");
    common::wait_until(session, "G2 tp cfg write response", 2000, 50, |s| {
        file_text(s, "g2/uart1.txt").contains("Gesture cfg updated and verified successfully.")
            && file_text(s, "g2/touch_capture.log").contains("CFG write threshold=1000")
    });
    session
        .inject("g2", "shell", json!({"line": "tp version"}))
        .expect("tp version");
    wait_uart_contains(session, "G2 tp version response", "tp version:1.0.0.0");
    let uart = file_text(session, "g2/uart1.txt");
    assert!(
        uart.contains("Gesture cfg: long_press_threshold_ms=800"),
        "firmware tp cfg read missing: {uart}"
    );
    assert!(
        uart.contains("DRV_TouchWriteGestureCfg success: threshold=1000")
            && uart.contains("Gesture cfg updated and verified successfully.")
            && uart.contains("tp version:1.0.0.0"),
        "firmware touch cfg/version logs missing: {uart}"
    );
    let touch_after_cfg = file_text(session, "g2/touch_capture.log");
    assert!(
        touch_after_cfg.contains("CFG write threshold=1000"),
        "CY8C4046 did not receive threshold write: {touch_after_cfg}"
    );

    let seq = session.last_event_seq();
    session
        .inject("g2", "gesture", json!({"action": "click"}))
        .expect("inject firmware touch gesture");
    common::wait_until(session, "G2 touch click report and gesture log", 1500, 25, |s| {
        file_text(s, "g2/touch_capture.log")
            .contains("REPORT read prox=0x00 mask=0x04 diffx=1 speed=0")
            && file_text(s, "g2/uart1.txt").contains("SLIDER_EVENT_SINGLE")
            && Value::Array(s.events_since(seq, Some("g2"), 200))
                .to_string()
                .contains("\"mask\":4")
    });
    let touch_click = file_text(session, "g2/touch_capture.log");
    assert!(
        touch_click.contains("REPORT read prox=0x00 mask=0x04 diffx=1 speed=0"),
        "firmware did not read injected CY8C4046 report: {touch_click}"
    );
    let uart = file_text(session, "g2/uart1.txt");
    assert!(
        uart.contains("I/touch.ges") && uart.contains("SLIDER_EVENT_SINGLE"),
        "firmware touch.ges log missing for injected click: {uart}"
    );
    let events = Value::Array(session.events_since(seq, Some("g2"), 200)).to_string();
    assert!(
        events.contains("touch_gesture") && events.contains("\"mask\":4"),
        "adapter touch_gesture event missing: {events}"
    );

    let mut reports = file_text(session, "g2/touch_capture.log")
        .matches("REPORT read")
        .count();
    session.inject("g2", "tap", json!({})).expect("tap alias");
    wait_touch_reports(session, "G2 tap alias report read", reports);
    let after_tap = file_text(session, "g2/touch_capture.log")
        .matches("REPORT read")
        .count();
    assert!(
        after_tap > reports,
        "tap alias produced no firmware report read"
    );
    reports = after_tap;
    session
        .inject("g2", "swipe", json!({"direction": "left"}))
        .expect("swipe alias");
    wait_touch_reports(session, "G2 swipe alias report read", reports);
    let after_swipe = file_text(session, "g2/touch_capture.log")
        .matches("REPORT read")
        .count();
    assert!(
        after_swipe > reports,
        "swipe alias produced no firmware report read"
    );
    reports = after_swipe;
    for alias in ["long", "triple", "press", "release"] {
        session
            .inject("g2", alias, json!({}))
            .unwrap_or_else(|e| panic!("gesture alias {alias} failed: {e}"));
        wait_touch_reports(session, &format!("G2 gesture alias {alias} report read"), reports);
        let after_alias = file_text(session, "g2/touch_capture.log")
            .matches("REPORT read")
            .count();
        assert!(
            after_alias > reports,
            "gesture alias {alias} produced no firmware report read"
        );
        reports = after_alias;
    }

    let seq = session.last_event_seq();
    session
        .inject("g2", "input", json!({"device": 0, "event": 1, "value": 0}))
        .expect("inject firmware input event");
    common::wait_until(session, "G2 firmware input event", 750, 25, |s| {
        Value::Array(s.events_since(seq, Some("g2"), 200))
            .to_string()
            .contains("firmware_input")
    });
    session
        .inject("g2", "sinput", json!({"device": 0, "event": 1, "value": 0}))
        .expect("inject firmware sinput event");
    common::wait_until(session, "G2 firmware sinput and input-manager log", 1500, 25, |s| {
        let events = Value::Array(s.events_since(seq, Some("g2"), 200)).to_string();
        events.contains("firmware_input")
            && events.contains("\"kind\":\"sinput\"")
            && file_text(s, "g2/uart1.txt").contains("received touch bar double click event")
    });
    let events = Value::Array(session.events_since(seq, Some("g2"), 200)).to_string();
    assert!(
        events.contains("firmware_input") && events.contains("\"kind\":\"sinput\""),
        "firmware input/sinput events missing: {events}"
    );
    let uart = file_text(session, "g2/uart1.txt");
    assert!(
        uart.contains("received touch bar double click event"),
        "firmware input manager log missing: {uart}"
    );

    session
        .inject("g2", "shell", json!({"line": "codec open"}))
        .expect("codec open shell command");
    // The capture file is cheap to read and the snapshot is not, so the wait reads the file the
    // snapshot's `uart3_bytes` counts.
    common::wait_until(session, "G2 codec UART3 TX frames", 1500, 50, |s| {
        s.get_file("g2/uart3.bin").map_or(0, |bytes| bytes.len()) >= 8
    });
    let snap = session.snapshot();
    let uart3_bytes = snap["g2"]["executor"]["uart3_bytes"].as_u64().unwrap_or(0);
    assert!(uart3_bytes >= 8, "codec UART3 TX missing: {uart3_bytes}");
    let uart3 = session.get_file("g2/uart3.bin").expect("uart3 capture");
    assert_eq!(&uart3[..4], b"BUXX", "uart3 capture is not BUXX framed");
    let seq = session.last_event_seq();
    session
        .inject("g2", "codec_uart", json!({"hex": "42005558"}))
        .expect("codec UART RX injection");
    common::wait_until(session, "G2 codec UART RX event", 500, 25, |s| {
        let events = Value::Array(s.events_since(seq, Some("g2"), 200)).to_string();
        events.contains("codec_uart_rx") && events.contains("\"rx_fifo\":4")
    });
    let events = Value::Array(session.events_since(seq, Some("g2"), 200)).to_string();
    assert!(
        events.contains("codec_uart_rx") && events.contains("\"rx_fifo\":4"),
        "codec UART RX event missing: {events}"
    );

    session
        .inject("g2", "imu_reg", json!({"reg": 0x1a, "value": 0x20}))
        .expect("imu_reg");
    session
        .inject("g2", "als_reg", json!({"reg": 0x00, "value": 0x1234}))
        .expect("als_reg");
    session
        .inject(
            "g2",
            "i2c_reg",
            json!({"iom": 4, "addr": 0x69, "reg": 0x1b, "value": 0x25}),
        )
        .expect("i2c_reg");
    let snap = session.snapshot();
    assert!(
        snap["g2"]["fault"].is_null(),
        "firmware faulted during touch/input/register checks: {}",
        snap["g2"]["fault"]
    );
    let hook = snap["g2"]["executor"]["i2c_hook_log"]
        .as_str()
        .unwrap_or("");
    assert!(
        hook.contains("I2C_HOOK W dev=0x69 reg=0x1a val=0x20")
            && hook.contains("I2C_HOOK W dev=0x45 reg=0x0 val=0x1234")
            && hook.contains("I2C_HOOK W dev=0x69 reg=0x1b val=0x25"),
        "I2C register hook evidence missing: {hook}"
    );



}

fn phone_ble_hci_gatt_wire_round_trip(session: &mut EmulatorSession) {

    // DevCfg authentication request from the phone over AA SID 0x80, flags=0 so the firmware
    // routes it to the phone message path (flags bit 0x20 is the peer-lens sync path).
    let auth_payload = hex_to_bytes("080410651a0408011004").expect("auth payload hex");
    let frame =
        fr::encode_single(&auth_payload, 0x80, 0x00, 247, 1, 1, 2).expect("encode phone AA frame");
    assert_eq!(frame[0], fr::MAGIC);

    let seq = session.last_event_seq();
    let result = session
        .send_wire("g2", "g2_r", &frame)
        .expect("send phone AA frame over BLE/HCI/GATT");
    let outgoing = result["outgoing"].as_array().cloned().unwrap_or_default();
    assert!(
        !outgoing.is_empty(),
        "firmware did not return a GATT 5402 notification: {result}"
    );
    let out_hex = outgoing[0]["hex"].as_str().unwrap_or("");
    let events = session.events_since(seq, Some("g2"), 500);
    let matching: Vec<_> = events
        .iter()
        .filter(|event| event["kind"] == "wire_out" && event["data"]["hex"] == out_hex)
        .collect();
    assert_eq!(matching.len(), 1, "G2 Renode notification once: {events:?}");
    assert_eq!(matching[0]["data"]["channel"], "g2_r");
    assert_eq!(matching[0]["data"]["peer"], "g2_r");
    assert_eq!(matching[0]["data"]["service"], "5450");
    assert_eq!(matching[0]["data"]["characteristic"], "5402");
    let raw = hex_to_bytes(out_hex).expect("outgoing hex");
    assert_eq!(raw[0], fr::MAGIC, "outgoing is not an AA frame: {raw:?}");
    let parsed = fr::parse_frame(&raw).expect("parse firmware AA response");
    assert_eq!(parsed.src, fr::GLASSES_SOURCE);
    assert_eq!(parsed.dest, fr::GLASSES_DEST);
    assert_eq!(parsed.sid, 0x80);
    assert_eq!(&parsed.payload[..4], &[0x08, 0x04, 0x10, 0x65]);

    let cap = file_text(session, "g2/em9305_capture.log");
    assert!(
        cap.contains("INJECT 04 3e 13 01 00 40 00 01 00 11 22 33 44 55 66"),
        "LE Connection Complete injection missing: {cap}"
    );
    assert!(
        cap.contains("INJECT 02 40 20") && cap.contains("12 45 08 01 00"),
        "ATT CCCD write ACL injection missing: {cap}"
    );
    assert!(
        cap.contains("INJECT 02 40 20") && cap.contains("52 42 08 aa 21"),
        "phone AA frame ATT write ACL injection missing: {cap}"
    );
    assert!(
        cap.contains("ACL_TX 02 40 00") && cap.contains("1b 44 08 aa 12"),
        "firmware-originated ACL notification on GATT 5402 missing: {cap}"
    );
    assert!(
        cap.contains("HCI_EVT 04 13 05 01 40 00 01 00"),
        "HCI Number of Completed Packets event missing: {cap}"
    );

    let g2 = session.status()["g2"].clone();
    assert_eq!(
        g2["connected"], true,
        "phone link is up after a write: {g2}"
    );
    assert_eq!(
        g2["auth"], true,
        "firmware auth reply should mark auth ok: {g2}"
    );

    let auth2_payload = hex_to_bytes("080410661a0408011004").expect("auth2 payload hex");
    let frame2 = fr::encode_single(&auth2_payload, 0x80, 0x00, 247, 2, 1, 2)
        .expect("encode second phone AA frame");
    let result2 = session
        .send_wire("g2", "g2_r", &frame2)
        .expect("send second phone AA frame");
    let outgoing2 = result2["outgoing"].as_array().cloned().unwrap_or_default();
    assert!(
        !outgoing2.is_empty(),
        "second firmware GATT notification missing: {result2}"
    );
    let raw2 = hex_to_bytes(outgoing2[0]["hex"].as_str().unwrap_or("")).expect("outgoing2 hex");
    let parsed2 = fr::parse_frame(&raw2).expect("parse second firmware AA response");
    assert_eq!(parsed2.sid, 0x80);
    assert_eq!(&parsed2.payload[..4], &[0x08, 0x04, 0x10, 0x66]);
    let cap2 = file_text(session, "g2/em9305_capture.log");
    assert!(
        cap2.matches("1b 44 08 aa 12").count() >= 2,
        "expected two firmware notifications in capture: {cap2}"
    );

    // The app's G2Setting config request (type 1). The firmware's setting report is a
    // 41-byte notification, larger than the earlier DevCfg replies, and must arrive whole.
    let setting_request =
        hex_to_bytes("aa21040a0101092008021004220208014bf1").expect("setting request hex");
    let result3 = session
        .send_wire("g2", "g2_r", &setting_request)
        .expect("send G2Setting config request");
    let outgoing3 = result3["outgoing"].as_array().cloned().unwrap_or_default();
    let report_hex = outgoing3
        .iter()
        .filter_map(|out| out["hex"].as_str())
        .find(|hex| hex_to_bytes(hex).is_ok_and(|raw| raw.get(6) == Some(&0x09)))
        .unwrap_or_else(|| panic!("G2Setting report missing: {result3}"));
    let report_raw = hex_to_bytes(report_hex).expect("setting report hex");
    let report = fr::parse_frame(&report_raw)
        .unwrap_or_else(|_| panic!("G2Setting report is not a whole AA frame: {report_hex}"));
    assert_eq!(report_raw.len(), 8 + report.packet_len as usize);
    assert_eq!(
        report.crc,
        Some(fr::crc16(&report.payload)),
        "setting report CRC: {report_hex}"
    );
    assert!(
        report.payload.windows(8).any(|w| w == b"2.5.0.14"),
        "setting report should carry the firmware version: {report_hex}"
    );
}

#[test]
fn g2_io_suite() {
    let Some(mut session) = start_g2() else {
        return;
    };
    touch_input_codec_and_register_checks(&mut session);
    session.reset(Some("g2")).expect("reset G2");
    phone_ble_hci_gatt_wire_round_trip(&mut session);
    phone_link_completes_smp_and_stays_connected(&mut session);
    session.stop();
}

/// Runs on the phone link the wire round trip opened.
fn phone_link_completes_smp_and_stays_connected(session: &mut EmulatorSession) {
    // The old phone-link model ignored SMP, leaving the firmware waiting until its 30 s
    // pairing timeout disconnected the phone. Pairing now finishes within the first second.
    session.advance(3000).expect("advance past SMP exchange");
    let uart = file_text(session, "g2/uart1.txt");
    assert!(
        uart.contains("DM_SEC_ENCRYPT_IND: connId = 1, status = 0x00"),
        "phone link was not encrypted: {uart}"
    );
    assert!(
        !uart.contains("DM_SEC_PAIR_FAIL_IND")
            && !uart.contains("[ENC] timeout disc")
            && !uart.contains("[ENC] smp failed"),
        "SMP failed or disconnected the phone link: {uart}"
    );
    let capture = file_text(session, "g2/em9305_capture.log");
    assert!(
        capture.contains("HCI_CMD opcode=0x2017 plen=32"),
        "firmware did not use the controller LE Encrypt command during SMP: {capture}"
    );
    assert!(
        capture.contains("ACL_TX 02 40 00 15 00 11 00 06 00 06"),
        "firmware did not distribute its LTK after encryption: {capture}"
    );

    // The link remains usable for AA traffic after the security procedure completes.
    let auth_payload = hex_to_bytes("080410671a0408011004").expect("auth payload hex");
    let frame2 = fr::encode_single(&auth_payload, 0x80, 0x00, 247, 3, 1, 2)
        .expect("encode AA frame after SMP");
    let result2 = session
        .send_wire("g2", "g2_r", &frame2)
        .expect("send second phone AA frame");
    let outgoing2 = result2["outgoing"].as_array().cloned().unwrap_or_default();
    assert!(
        !outgoing2.is_empty(),
        "firmware stopped answering AA traffic after SMP: {result2}"
    );
}

#[test]
fn firmware_starts_with_glasses_worn() {
    let Some(mut session) = start_g2() else {
        return;
    };
    wait_uart_contains(&mut session, "wear sensor", "prox=PROXIMITY_WEAR(2)");
    let uart = file_text(&session, "g2/uart1.txt");
    assert!(uart.contains("recv sensor data sync, role=1, state=2"), "{uart}");
}

#[test]
fn als_starts_and_polls_under_indoor_illumination() {
    let Some(bundle) = common::g2_bundle_fixture("G2 ALS test") else { return };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        ..Default::default()
    };
    if cfg.find_renode().is_none() {
        common::skip_or_fail("G2 ALS test: renode executable not found");
        return;
    }
    let session = EmulatorSession::new(cfg).expect("create Renode session");
    session.start().expect("boot G2");
    session.advance(3000).expect("advance G2");
    let uart = file_text(&session, "g2/uart1.txt");
    assert!(uart.contains("ALS start read data success"), "ALS failed to start");
    assert!(uart.contains("ALS polling"), "ALS did not poll");
    assert!(!uart.contains("ALS start read data error"), "ALS start emitted an error");
}
