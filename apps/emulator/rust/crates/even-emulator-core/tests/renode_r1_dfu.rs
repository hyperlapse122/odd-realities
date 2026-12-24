//! R1 Renode firmware-backed BLE security/SMP and Secure DFU boundary tests.
//!
//! The shipped Even R1 2.5.0.0005 application firmware is executed in Renode.
//! It drives real Peer Manager security events/SVCs and the FE59 buttonless
//! characteristic through its own handlers. The public firmware package has no
//! bootloader image, so after the firmware logs `Shutdown complete.` the
//! Secure DFU control/packet endpoint is modeled on the emulator side with the
//! production `r1::dfu::DfuTarget` codec and the shipped `.dat`/`.bin` fixtures.
//!
//! Tests skip cleanly when Renode or the shipped firmware assets are unavailable.

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::r1::dfu;
use even_emulator_core::session::EmulatorSession;
use even_emulator_core::util::{bytes_to_hex, hex_to_bytes};
use serde_json::{Value, json};

mod common;

fn start_session(tag: &str) -> Option<EmulatorSession> {
    start_session_with_storage(tag, None)
}

fn start_session_with_storage(
    tag: &str,
    storage_dir: Option<std::path::PathBuf>,
) -> Option<EmulatorSession> {
    let context = format!("R1 Renode test {tag}");
    let app = common::r1_app_fixture(&context)?;
    let dat = common::r1_dat_fixture(&context)?;
    let cfg = EmulatorConfig {
        r1_app: Some(app),
        r1_dat: Some(dat),
        storage_dir,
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

fn start_previous_release(storage_dir: Option<std::path::PathBuf>) -> Option<EmulatorSession> {
    let base = common::cache_root().join("r1/2.5.0.0005");
    let app = base.join("application.bin");
    let dat = base.join("application.dat");
    if !app.is_file() || !dat.is_file() {
        common::skip_or_fail("R1 2.5.0.0005 application and DAT are required".to_string());
        return None;
    }
    let cfg = EmulatorConfig {
        r1_app: Some(app),
        r1_dat: Some(dat),
        storage_dir,
        ..Default::default()
    };
    if cfg.find_renode().is_none() {
        common::skip_or_fail("R1 previous release: Renode unavailable".to_string());
        return None;
    }
    let session = EmulatorSession::new(cfg).expect("create previous-release session");
    session.start().expect("start previous-release session");
    Some(session)
}

fn outgoing_bytes(result: &Value) -> Vec<Vec<u8>> {
    result["outgoing"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item["hex"].as_str())
        .filter_map(|hex| hex_to_bytes(hex).ok())
        .collect()
}

fn outgoing_hex(result: &Value) -> Vec<String> {
    result["outgoing"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item["hex"].as_str().map(|hex| hex.to_ascii_lowercase()))
        .collect()
}

fn event_messages(session: &EmulatorSession) -> Vec<String> {
    let events = session
        .command("events", &json!({"limit": 20000}))
        .expect("events command");
    events
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|event| event["data"]["message"].as_str().map(str::to_string))
        .collect()
}

fn event_kinds(session: &EmulatorSession) -> Vec<String> {
    let events = session
        .command("events", &json!({"limit": 20000}))
        .expect("events command");
    events
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|event| event["kind"].as_str().map(str::to_string))
        .collect()
}

fn control(session: &EmulatorSession, payload: &[u8]) -> Vec<u8> {
    let result = session
        .send_wire("r1", "dfu_control", payload)
        .expect("dfu_control write");
    let out = outgoing_bytes(&result);
    assert!(
        !out.is_empty(),
        "missing DFU control response for {payload:02x?}"
    );
    out[0].clone()
}

fn packet(session: &EmulatorSession, payload: &[u8]) -> Vec<Vec<u8>> {
    let result = session
        .send_wire("r1", "dfu_packet", payload)
        .expect("dfu_packet write");
    outgoing_bytes(&result)
}

#[test]
fn r1_security_smp_buttonless_and_secure_dfu_transport() {
    let Some(session) = start_session("r1_security_smp_buttonless_and_secure_dfu_transport") else {
        return;
    };

    // 1. Real connected/subscribe/pairAuth path. The adapter emits SEC_PARAMS_REQUEST
    // only after the firmware enters its `wait PM_EVT_CONN_SEC_SUCCEEDED` state;
    // the shim answers sd_ble_gap_sec_params_reply (0x7F), queues the follow-up
    // SEC_INFO_REQUEST/AUTH_STATUS/CONN_SEC_UPDATE events, and handles 0x86.
    session
        .inject("r1", "connected", json!({}))
        .expect("inject connected");
    let pair = session
        .send_wire(
            "r1",
            "r1",
            &hex_to_bytes("00cd13d2fa64016434120200080d00632701").expect("pairAuth hex"),
        )
        .expect("send pairAuth wire");
    let pair_hex = outgoing_hex(&pair);
    assert!(
        pair_hex
            .iter()
            .any(|h| h == "00a28e2f0364016434120300080d00632b00"),
        "missing pairAuth firmware ack notification, got {pair_hex:?}"
    );

    let messages = event_messages(&session);
    let wait_pos = messages
        .iter()
        .position(|m| m.contains("pair auth: wait PM_EVT_CONN_SEC_SUCCEEDED"))
        .expect("firmware did not log PM_EVT_CONN_SEC_SUCCEEDED wait");
    let success_pos = messages
        .iter()
        .position(|m| m.contains("pair auth: security succeeded, report success"))
        .expect("firmware did not advance past PM_EVT_CONN_SEC_SUCCEEDED");
    assert!(
        success_pos > wait_pos,
        "security success must follow the firmware wait state"
    );
    assert!(
        messages
            .iter()
            .any(|m| m.contains("PM_EVT_CONN_SEC_PARAMS_REQ")),
        "firmware did not handle SEC_PARAMS_REQUEST"
    );
    let joined = messages.join("\n");
    assert!(
        !joined.contains("Connection security failed"),
        "security failure persisted after SMP event handling: {joined}"
    );
    assert!(
        !joined.contains("error_src: REMOTE"),
        "remote security error persisted after SMP event handling: {joined}"
    );

    let snap = session.snapshot();
    let svc = &snap["r1"]["executor"]["shim"]["svcCounts"];
    assert!(
        svc["0x7F"].as_u64().unwrap_or(0) >= 1,
        "firmware never called sd_ble_gap_sec_params_reply (0x7F): {svc}"
    );
    assert!(
        svc["0x86"].as_u64().unwrap_or(0) >= 1,
        "firmware never called sd_ble_gap_sec_info_reply (0x86): {svc}"
    );
    assert_eq!(snap["r1"]["dfu"]["mode"].as_str(), Some("app"));
    assert_eq!(snap["r1"]["dfu"]["active"].as_bool(), Some(false));

    // 2. Real FE59 buttonless characteristic write (0x0F10) through firmware's
    // write-authorize -> CCCD indication -> HVC confirmation path.
    let seq = session.last_event_seq();
    let buttonless = session
        .send_wire("r1", "buttonless", &dfu::enter_bootloader_payload())
        .expect("buttonless write");
    let buttonless_hex = outgoing_hex(&buttonless);
    assert!(
        buttonless_hex.iter().any(|h| h == "200101"),
        "missing firmware buttonless indication, got {buttonless_hex:?}"
    );
    let events = session.events_since(seq, Some("r1"), 500);
    let matching: Vec<_> = events
        .iter()
        .filter(|event| event["kind"] == "wire_out" && event["data"]["hex"] == "200101")
        .collect();
    assert_eq!(matching.len(), 1, "buttonless indication once: {events:?}");
    assert_eq!(matching[0]["data"]["channel"], "dfu_buttonless");
    assert_eq!(matching[0]["data"]["peer"], "r1");
    assert_eq!(matching[0]["data"]["service"], "FE59");
    assert_eq!(matching[0]["data"]["characteristic"], "8EC90003");

    let messages = event_messages(&session);
    for needle in [
        "Device is preparing to enter bootloader mode.",
        "Disconnected 1 links.",
        "Device will enter bootloader mode.",
        "DFU enter caller=6 reason=1",
        "Shutdown complete.",
    ] {
        assert!(
            messages.iter().any(|m| m.contains(needle)),
            "missing firmware DFU-entry log {needle:?}: {messages:?}"
        );
    }

    let snap = session.snapshot();
    let dfu_snap = &snap["r1"]["dfu"];
    assert_eq!(dfu_snap["mode"].as_str(), Some("bootloader"));
    assert_eq!(dfu_snap["active"].as_bool(), Some(true));
    assert_eq!(
        dfu_snap["firmware_entered_bootloader"].as_bool(),
        Some(true)
    );
    assert_eq!(dfu_snap["bootloader_present"].as_bool(), Some(false));
    assert_eq!(dfu_snap["expected_init_size"].as_u64(), Some(141));
    let expected_size = if common::r1_version() == "2.5.1.0007" {
        624_852
    } else {
        619_252
    };
    assert_eq!(
        dfu_snap["expected_firmware_size"].as_u64(),
        Some(expected_size)
    );
    let evidence = dfu_snap["firmware_evidence"].to_string();
    assert!(evidence.contains("Device will enter bootloader mode."));
    assert!(evidence.contains("Shutdown complete."));
    let pc = snap["r1"]["executor"]["pc"].as_u64().unwrap_or(0);
    // The shipped package has no MBR or bootloader, so the reset that follows the shutdown
    // parks the core in the board's stand-in at 0x8, and the modelled bootloader takes over.
    assert!(
        (0x8..0xc).contains(&pc),
        "firmware should reset into the stand-in MBR after shutdown, got {pc:#x}"
    );
    assert!(event_kinds(&session).iter().any(|k| k == "dfu_mode"));

    // 3. Secure DFU transport using the shipped application.dat and the first
    // 240 bytes of application.bin (12 x 20B packets -> PRN receipt).
    let dat = std::fs::read(common::r1_dat()).expect("read shipped application.dat");
    let app = std::fs::read(common::r1_app()).expect("read shipped application.bin");
    assert_eq!(dat.len(), 141);
    assert_eq!(app.len(), expected_size as usize);
    assert_eq!(dfu::application_version(&app), Some(common::r1_version()));

    let seq = session.last_event_seq();
    let resp = control(&session, &dfu::encode_set_prn(0));
    assert!(dfu::parse_response(&resp).expect("SET_PRN response").ok());
    let resp_hex = bytes_to_hex(&resp);
    let events = session.events_since(seq, Some("r1"), 500);
    let matching: Vec<_> = events
        .iter()
        .filter(|event| event["kind"] == "wire_out" && event["data"]["hex"] == resp_hex)
        .collect();
    assert_eq!(matching.len(), 1, "DFU control response once: {events:?}");
    assert_eq!(matching[0]["data"]["channel"], "dfu_control");
    assert_eq!(matching[0]["data"]["peer"], "r1");
    assert_eq!(matching[0]["data"]["service"], "FE59");
    assert_eq!(matching[0]["data"]["characteristic"], "8EC90001");
    let sel_resp = control(&session, &dfu::encode_select(1));
    let sel = dfu::parse_select_response(&sel_resp).expect("SELECT(1) response");
    assert!(sel.max_size >= dat.len() as u32);
    assert_eq!((sel.offset, sel.crc), (0, 0));
    let resp = control(&session, &dfu::encode_create(1, dat.len() as u32));
    assert!(dfu::parse_response(&resp).expect("CREATE(1) response").ok());
    for pkt in dfu::packets_default(&dat) {
        assert!(packet(&session, &pkt).is_empty());
    }
    let resp = control(&session, &dfu::encode_calc_crc());
    assert_eq!(
        dfu::parse_calc_crc_response(&resp).expect("CALC_CRC init"),
        (dat.len() as u32, dfu::dfu_crc32(&dat, None))
    );
    let resp = control(&session, &dfu::encode_execute());
    assert!(dfu::parse_response(&resp).expect("EXECUTE init").ok());

    let snap = session.snapshot();
    assert_eq!(
        snap["r1"]["dfu"]["target"]["init_validated"].as_bool(),
        Some(true)
    );
    assert_eq!(snap["r1"]["dfu"]["target"]["init_size"].as_u64(), Some(141));
    assert_eq!(
        snap["r1"]["dfu"]["target"]["init_packet"]["firmware_size"].as_u64(),
        Some(expected_size)
    );
    assert_eq!(
        snap["r1"]["dfu"]["target"]["init_packet"]["application_version"].as_u64(),
        Some(3)
    );
    assert_eq!(
        snap["r1"]["dfu"]["target"]["init_packet"]["signed"].as_bool(),
        Some(true)
    );

    let resp = control(&session, &dfu::encode_set_prn(12));
    assert!(
        dfu::parse_response(&resp)
            .expect("SET_PRN(12) response")
            .ok()
    );
    let sel2_resp = control(&session, &dfu::encode_select(2));
    let sel2 = dfu::parse_select_response(&sel2_resp).expect("SELECT(2) response");
    assert_eq!(sel2.max_size, 4096);
    assert_eq!((sel2.offset, sel2.crc), (0, 0));
    let chunk = &app[..240];
    let resp = control(&session, &dfu::encode_create(2, chunk.len() as u32));
    assert!(dfu::parse_response(&resp).expect("CREATE(2) response").ok());
    for (idx, pkt) in dfu::packets_default(chunk).iter().enumerate() {
        let out = session
            .send_wire("r1", dfu::DFU_PACKET_UUID, pkt)
            .expect("packet write via UUID alias");
        let out = outgoing_bytes(&out);
        if idx == 5 {
            let snap = session.snapshot();
            assert_eq!(snap["r1"]["dfu"]["target"]["object_type"].as_u64(), Some(2));
            assert_eq!(
                snap["r1"]["dfu"]["target"]["object_size"].as_u64(),
                Some(240)
            );
            assert_eq!(
                snap["r1"]["dfu"]["target"]["object_written"].as_u64(),
                Some(120)
            );
        }
        if idx == 11 {
            assert_eq!(out.len(), 1, "expected PRN receipt on packet 12");
            let receipt = dfu::parse_receipt(&out[0]).expect("PRN receipt");
            assert_eq!(receipt, (240, dfu::dfu_crc32(chunk, None)));
        } else {
            assert!(
                out.is_empty(),
                "unexpected output on packet {idx}: {out:02x?}"
            );
        }
    }
    let resp = control(&session, &dfu::encode_calc_crc());
    assert_eq!(
        dfu::parse_calc_crc_response(&resp).expect("CALC_CRC data"),
        (240, dfu::dfu_crc32(chunk, None))
    );
    let resp = control(&session, &dfu::encode_execute());
    assert!(dfu::parse_response(&resp).expect("EXECUTE data").ok());
    let snap = session.snapshot();
    assert_eq!(snap["r1"]["dfu"]["mode"].as_str(), Some("bootloader"));
    assert_eq!(snap["r1"]["dfu"]["active"].as_bool(), Some(true));
    assert_eq!(snap["r1"]["dfu"]["completed"].as_bool(), Some(false));
    assert!(
        snap["r1"]["dfu"]["progress"].as_f64().unwrap_or(0.0) > 0.0,
        "snapshot DFU progress did not advance: {}",
        snap["r1"]["dfu"]
    );
    assert_eq!(
        snap["r1"]["dfu"]["target"]["firmware_offset"].as_u64(),
        Some(240)
    );
    assert_eq!(
        snap["r1"]["dfu"]["target"]["firmware_crc32"].as_u64(),
        Some(dfu::dfu_crc32(chunk, None) as u64)
    );

    let firmware: Vec<u8> = (0..45u32).map(|i| ((i * 7) & 0xff) as u8).collect();
    let init_cfg = dfu::InitPacketConfig {
        application_version: 4,
        hardware_version: 52,
        softdevice_firmware_ids: vec![256],
        firmware_size: firmware.len() as i64,
        fw_hash: Some(vec![0x11; 32]),
        signature: Some(vec![0x22; 64]),
        ..Default::default()
    };
    let init = dfu::build_init_packet(&init_cfg);
    session
        .inject(
            "r1",
            "dfu_mode",
            json!({
                "init": bytes_to_hex(&init),
                "firmware": bytes_to_hex(&firmware),
                "version": "2.5.0.0006",
            }),
        )
        .expect("inject dfu_mode");
    let snap = session.snapshot();
    assert_eq!(snap["r1"]["dfu"]["mode"].as_str(), Some("bootloader"));
    assert_eq!(snap["r1"]["dfu"]["reason"].as_str(), Some("inject"));
    assert_eq!(
        snap["r1"]["dfu"]["expected_firmware_size"].as_u64(),
        Some(firmware.len() as u64)
    );

    let resp = control(&session, &dfu::encode_set_prn(0));
    assert!(dfu::parse_response(&resp).unwrap().ok());
    let sel_resp = control(&session, &dfu::encode_select(1));
    assert!(dfu::parse_select_response(&sel_resp).is_some());
    let resp = control(&session, &dfu::encode_create(1, init.len() as u32));
    assert!(dfu::parse_response(&resp).unwrap().ok());
    for pkt in dfu::packets_default(&init) {
        assert!(packet(&session, &pkt).is_empty());
    }
    let resp = control(&session, &dfu::encode_calc_crc());
    assert_eq!(
        dfu::parse_calc_crc_response(&resp).unwrap(),
        (init.len() as u32, dfu::dfu_crc32(&init, None))
    );
    let resp = control(&session, &dfu::encode_execute());
    assert!(dfu::parse_response(&resp).unwrap().ok());

    let resp = control(&session, &dfu::encode_set_prn(12));
    assert!(dfu::parse_response(&resp).unwrap().ok());
    let sel_resp = control(&session, &dfu::encode_select(2));
    assert_eq!(
        dfu::parse_select_response(&sel_resp).map(|s| (s.offset, s.crc)),
        Some((0, 0))
    );
    let resp = control(&session, &dfu::encode_create(2, firmware.len() as u32));
    assert!(dfu::parse_response(&resp).unwrap().ok());
    for pkt in dfu::packets_default(&firmware) {
        assert!(packet(&session, &pkt).is_empty());
    }
    let resp = control(&session, &dfu::encode_calc_crc());
    assert_eq!(
        dfu::parse_calc_crc_response(&resp).unwrap(),
        (firmware.len() as u32, dfu::dfu_crc32(&firmware, None))
    );
    let resp = control(&session, &dfu::encode_execute());
    assert!(dfu::parse_response(&resp).unwrap().ok());

    let snap = session.snapshot();
    let dfu_snap = &snap["r1"]["dfu"];
    assert_eq!(dfu_snap["completed"].as_bool(), Some(true));
    assert_eq!(dfu_snap["rebooted"].as_bool(), Some(false));
    assert_eq!(dfu_snap["active"].as_bool(), Some(true));
    assert_eq!(dfu_snap["mode"].as_str(), Some("bootloader"));
    assert_eq!(dfu_snap["version"].as_str(), Some("2.5.0.0006"));
    assert_eq!(dfu_snap["progress"].as_f64(), Some(1.0));
    assert_eq!(dfu_snap["target"]["rebooted"].as_bool(), Some(false));
    assert_eq!(
        dfu_snap["target"]["firmware_offset"].as_u64(),
        Some(firmware.len() as u64)
    );
    assert_eq!(
        dfu_snap["target"]["firmware_crc32"].as_u64(),
        Some(dfu::dfu_crc32(&firmware, None) as u64)
    );
    assert!(
        session
            .events_since(0, Some("r1"), 100_000)
            .iter()
            .any(|e| e["kind"] == "reboot" && e["data"]["booted"] == false)
    );

    session.stop();
}

fn pair_auth_acked(session: &EmulatorSession) -> bool {
    session
        .inject("r1", "connected", json!({}))
        .expect("inject connected");
    let pair = session
        .send_wire(
            "r1",
            "r1",
            &hex_to_bytes("00cd13d2fa64016434120200080d00632701").expect("pairAuth hex"),
        )
        .expect("send pairAuth wire");
    outgoing_hex(&pair)
        .iter()
        .any(|h| h == "00a28e2f0364016434120300080d00632b00")
}

/// Sends `data[start..end]` as one Secure DFU object of `kind` (1 init, 2 firmware) and
/// executes it. CALC_CRC covers everything sent of that kind so far.
fn send_object(session: &EmulatorSession, kind: u8, data: &[u8], start: usize, end: usize) {
    let resp = control(session, &dfu::encode_create(kind, (end - start) as u32));
    assert!(dfu::parse_response(&resp).expect("CREATE response").ok());
    for pkt in dfu::packets(data, start, Some(end), 244) {
        assert!(packet(session, &pkt).is_empty());
    }
    let resp = control(session, &dfu::encode_calc_crc());
    assert_eq!(
        dfu::parse_calc_crc_response(&resp).expect("CALC_CRC response"),
        (end as u32, dfu::dfu_crc32(data, Some(end)))
    );
    let resp = control(session, &dfu::encode_execute());
    assert!(dfu::parse_response(&resp).expect("EXECUTE response").ok());
}

/// After a DFU the bootloader boots the application it received, so the ring answers the
/// phone again from the new application. The image sent is the shipped one with a boot log
/// line changed, so its log tells it from the application the ring started with. A session
/// reset boots the configured application again, and the ring reports that application's
/// version.
#[test]
fn r1_completed_dfu_boots_the_new_application() {
    check_dfu_application(false);
}

#[test]
fn r1_completed_dfu_survives_reset_and_session_reopen_with_storage() {
    check_dfu_application(true);
}

fn check_dfu_application(persistent: bool) {
    let storage = persistent.then(|| {
        even_emulator_core::util::create_private_temp_dir("even-r1-dfu").expect("temp storage")
    });
    let Some(session) = start_previous_release(storage.clone()) else {
        if let Some(storage) = storage {
            std::fs::remove_dir_all(storage).expect("remove temp storage");
        }
        return;
    };
    let config = session.config();
    let fixture = config.r1_app.as_ref().expect("configured application");
    let original = std::fs::read(fixture).expect("read shipped application.bin");
    assert!(pair_auth_acked(&session), "pairAuth ack before the DFU");
    let configured_version = session.snapshot()["r1"]["firmware"]["version"].clone();
    assert!(
        configured_version.is_string(),
        "R1 firmware version before the DFU"
    );
    let buttonless = session
        .send_wire("r1", "buttonless", &dfu::enter_bootloader_payload())
        .expect("buttonless write");
    assert!(outgoing_hex(&buttonless).iter().any(|h| h == "200101"));
    assert_eq!(
        session.snapshot()["r1"]["dfu"]["mode"].as_str(),
        Some("bootloader")
    );

    let mut app = original.clone();
    let (shipped, installed) = (b"YHM2710_init success", b"YHM2710_init SUCCESS");
    let mut marked = 0;
    for at in 0..app.len() - shipped.len() {
        if &app[at..at + shipped.len()] == shipped {
            app[at..at + shipped.len()].copy_from_slice(installed);
            marked += 1;
        }
    }
    assert!(marked > 0, "the shipped application logs no PMIC init line");
    let init = dfu::build_init_packet(&dfu::InitPacketConfig {
        application_version: 6,
        hardware_version: 52,
        softdevice_firmware_ids: vec![256],
        firmware_size: app.len() as i64,
        ..Default::default()
    });
    // The bootloader expects the update the phone is about to send.
    session
        .inject(
            "r1",
            "dfu_mode",
            json!({
                "init": bytes_to_hex(&init),
                "firmware": bytes_to_hex(&app),
                "version": "2.5.0.0006",
            }),
        )
        .expect("inject the expected update");
    let seq = session.last_event_seq();
    let resp = control(&session, &dfu::encode_set_prn(0));
    assert!(dfu::parse_response(&resp).expect("SET_PRN response").ok());
    send_object(&session, 1, &init, 0, init.len());
    let sel = dfu::parse_select_response(&control(&session, &dfu::encode_select(2)))
        .expect("SELECT(2) response");
    for start in (0..app.len()).step_by(sel.max_size as usize) {
        let end = (start + sel.max_size as usize).min(app.len());
        send_object(&session, 2, &app, start, end);
    }
    let snap = session.snapshot();
    assert_eq!(snap["r1"]["dfu"]["completed"].as_bool(), Some(true));
    assert_eq!(snap["r1"]["dfu"]["mode"].as_str(), Some("app"));
    assert_eq!(snap["r1"]["dfu"]["version"].as_str(), Some("2.5.0.0006"));
    assert!(
        pair_auth_acked(&session),
        "the application the DFU installed does not answer pairAuth"
    );
    let events = session.events_since(seq, Some("r1"), 100_000);
    let reboot = events
        .iter()
        .find(|event| event["kind"] == "reboot")
        .expect("reboot event after the DFU");
    assert_eq!(reboot["data"]["booted"], true, "{reboot}");
    let logged = |events: &[Value], line: &[u8]| {
        let line = String::from_utf8_lossy(line);
        events.iter().any(|event| {
            event["data"]["message"]
                .as_str()
                .is_some_and(|m| m.contains(&*line))
        })
    };
    assert!(
        logged(&events, installed) && !logged(&events, shipped),
        "the ring did not boot the application the DFU sent"
    );

    let seq = session.last_event_seq();
    session.reset(Some("r1")).expect("reset R1");
    let events = session.events_since(seq, Some("r1"), 100_000);
    let (expected_version, expected_log, other_log) = if persistent {
        (json!("2.5.0.0006"), installed, shipped)
    } else {
        (configured_version, shipped, installed)
    };
    assert!(logged(&events, expected_log) && !logged(&events, other_log));
    let reboot = events
        .iter()
        .find(|event| event["kind"] == "reboot")
        .expect("reboot event after the reset");
    assert_eq!(reboot["data"]["version"], expected_version, "{reboot}");
    assert_eq!(
        session.snapshot()["r1"]["firmware"]["version"],
        expected_version
    );
    session.stop();
    drop(session);

    if let Some(storage) = storage {
        let reopened = EmulatorSession::new(config.clone()).expect("reopen Renode session");
        reopened.start().expect("boot R1 from persisted storage");
        let events = reopened.events_since(0, Some("r1"), 100_000);
        assert!(logged(&events, installed) && !logged(&events, shipped));
        assert_eq!(
            reopened.snapshot()["r1"]["firmware"]["version"],
            expected_version
        );
        assert!(pair_auth_acked(&reopened), "pairAuth ack after reopen");
        assert_eq!(
            std::fs::read(fixture).expect("read fixture after DFU"),
            original
        );
        drop(reopened);
        std::fs::remove_dir_all(storage).expect("remove temp storage");
    }
}

/// An application that resets as soon as it starts would reboot forever. The adapter stops
/// after a few resets during one boot and says so.
#[test]
fn r1_application_that_resets_during_boot_fails_the_boot() {
    let Some(session) = start_session("r1_application_that_resets_during_boot_fails_the_boot")
    else {
        return;
    };
    // Vector table, then a reset handler at +0x100 that writes SYSRESETREQ to AIRCR.
    let mut app = vec![0u8; 0x110];
    app[0..4].copy_from_slice(&0x2003_B6C8u32.to_le_bytes());
    app[4..8].copy_from_slice(&0x0002_7101u32.to_le_bytes());
    for (at, half) in [
        (0x100, 0x4801u16),
        (0x102, 0x4902),
        (0x104, 0x6001),
        (0x106, 0xE7FE),
    ] {
        app[at..at + 2].copy_from_slice(&half.to_le_bytes());
    }
    app[0x108..0x10C].copy_from_slice(&0xE000_ED0Cu32.to_le_bytes());
    app[0x10C..0x110].copy_from_slice(&0x05FA_0004u32.to_le_bytes());
    let init = dfu::build_init_packet(&dfu::InitPacketConfig {
        application_version: 6,
        hardware_version: 52,
        softdevice_firmware_ids: vec![256],
        firmware_size: app.len() as i64,
        ..Default::default()
    });
    session
        .inject(
            "r1",
            "dfu_mode",
            json!({"init": bytes_to_hex(&init), "firmware": bytes_to_hex(&app)}),
        )
        .expect("inject the expected update");
    let resp = control(&session, &dfu::encode_set_prn(0));
    assert!(dfu::parse_response(&resp).expect("SET_PRN response").ok());
    send_object(&session, 1, &init, 0, init.len());
    let resp = control(&session, &dfu::encode_create(2, app.len() as u32));
    assert!(dfu::parse_response(&resp).expect("CREATE response").ok());
    for pkt in dfu::packets(&app, 0, None, 244) {
        assert!(packet(&session, &pkt).is_empty());
    }
    let seq = session.last_event_seq();
    let err = session
        .send_wire("r1", "dfu_control", &dfu::encode_execute())
        .expect_err("a boot that keeps resetting must fail");
    assert!(
        err.to_string().contains("reset") && err.to_string().contains("during boot"),
        "unclear error: {err}"
    );
    let events = session.events_since(seq, Some("r1"), 100_000);
    assert!(
        events
            .iter()
            .any(|e| e["kind"] == "reboot" && e["data"]["booted"] == false)
    );
    assert!(
        !events
            .iter()
            .any(|e| e["kind"] == "reboot" && e["data"]["booted"] == true)
    );
    session.stop();
}

#[test]
fn r1_boot_that_never_reaches_ready_cannot_report_success() {
    let Some(session) = start_previous_release(None) else {
        return;
    };
    let mut app = vec![0u8; 0x110];
    app[0..4].copy_from_slice(&0x2003_B6C8u32.to_le_bytes());
    app[4..8].copy_from_slice(&0x0002_7101u32.to_le_bytes());
    app[0x100..0x102].copy_from_slice(&0xE7FEu16.to_le_bytes()); // tight loop
    let init = dfu::build_init_packet(&dfu::InitPacketConfig {
        firmware_size: app.len() as i64,
        ..Default::default()
    });
    session
        .inject(
            "r1",
            "dfu_mode",
            json!({
                "init": bytes_to_hex(&init), "firmware": bytes_to_hex(&app), "version": "fixture"
            }),
        )
        .unwrap();
    send_object(&session, 1, &init, 0, init.len());
    let result = control(&session, &dfu::encode_create(2, app.len() as u32));
    assert!(dfu::parse_response(&result).unwrap().ok());
    for packet_data in dfu::packets(&app, 0, None, 244) {
        packet(&session, &packet_data);
    }
    let seq = session.last_event_seq();
    let error = session
        .send_wire("r1", "dfu_control", &dfu::encode_execute())
        .expect_err("unready application");
    assert!(error.to_string().contains("boot-ready"), "{error}");
    let events = session.events_since(seq, Some("r1"), 100_000);
    assert!(
        events
            .iter()
            .any(|e| e["kind"] == "reboot" && e["data"]["booted"] == false)
    );
    assert!(
        !events
            .iter()
            .any(|e| e["kind"] == "reboot" && e["data"]["booted"] == true)
    );
    session.stop();
}

#[test]
fn r1_official_250_to_251_dfu_boots_and_survives_reopen() {
    let update_dir = common::cache_root().join("r1/2.5.1.0007");
    let app_path = update_dir.join("application.bin");
    let init_path = update_dir.join("application.dat");
    if !app_path.is_file() || !init_path.is_file() {
        common::skip_or_fail("R1 2.5.1.0007 application and DAT are required".to_string());
        return;
    }
    let app = std::fs::read(app_path).expect("read 2.5.1.0007 image");
    let init = std::fs::read(init_path).expect("read 2.5.1.0007 DAT");
    assert_eq!(dfu::application_version(&app), Some("2.5.1.0007"));
    let packet_info = dfu::parse_init_packet(&init).expect("decode real DAT");
    assert!(dfu::is_valid_init_packet(
        &packet_info,
        Some(&app),
        true,
        Some(3),
        Some(52)
    ));
    let storage = even_emulator_core::util::create_private_temp_dir("even-r1-release-dfu").unwrap();
    let Some(session) = start_previous_release(Some(storage.clone())) else {
        std::fs::remove_dir_all(storage).unwrap();
        return;
    };
    assert_eq!(
        session.snapshot()["r1"]["firmware"]["version"],
        "2.5.0.0005"
    );
    let config = session.config();
    let seq = session.last_event_seq();
    session
        .inject(
            "r1",
            "dfu_mode",
            json!({
                "init": bytes_to_hex(&init), "firmware": bytes_to_hex(&app)
            }),
        )
        .expect("set expected update without a version label");
    send_object(&session, 1, &init, 0, init.len());
    let select = dfu::parse_select_response(&control(&session, &dfu::encode_select(2))).unwrap();
    for start in (0..app.len()).step_by(select.max_size as usize) {
        send_object(
            &session,
            2,
            &app,
            start,
            (start + select.max_size as usize).min(app.len()),
        );
    }
    let snapshot = session.snapshot();
    assert_eq!(snapshot["r1"]["firmware"]["version"], "2.5.1.0007");
    assert_eq!(snapshot["r1"]["dfu"]["version"], "2.5.1.0007");
    assert_eq!(snapshot["r1"]["dfu"]["rebooted"], true);
    let running_path = snapshot["r1"]["executor"]["firmware_path"]
        .as_str()
        .expect("running firmware path");
    assert_eq!(std::fs::read(running_path).expect("running image"), app);
    assert!(snapshot["r1"]["executor"]["init_packet_path"].is_null());
    let events = session.events_since(seq, Some("r1"), 100_000);
    assert!(events.iter().any(|e| e["kind"] == "reboot"
        && e["data"]["booted"] == true
        && e["data"]["version"] == "2.5.1.0007"));
    assert!(
        pair_auth_acked(&session),
        "installed firmware responds to pairAuth"
    );
    session.stop();
    drop(session);
    let reopened = EmulatorSession::new(config).expect("reopen session");
    reopened
        .start()
        .expect("boot installed image from persistent storage");
    assert_eq!(
        reopened.snapshot()["r1"]["firmware"]["version"],
        "2.5.1.0007"
    );
    assert!(
        pair_auth_acked(&reopened),
        "persisted firmware responds to pairAuth"
    );
    reopened.stop();
    drop(reopened);
    std::fs::remove_dir_all(storage).unwrap();
}
