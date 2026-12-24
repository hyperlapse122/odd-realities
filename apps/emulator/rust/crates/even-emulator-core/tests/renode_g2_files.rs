//! File uploads, write bursts and restarts against the shipped G2 firmware, over the phone link.

use even_emulator_core::g2::{frame, ota, services};
use even_emulator_core::session::EmulatorSession;
use even_emulator_core::util::hex_to_bytes;
use serde_json::{Value, json};

mod common;

const CONTROL_SID: u8 = 0xc4;
const DATA_SID: u8 = 0xc5;
const SETTING_SID: u8 = 0x09;

fn authorize(session: &EmulatorSession) {
    let since = session.last_event_seq();
    session
        .g2_message(
            "DevCfgDataPackage",
            &json!({"commandId": 4, "magicRandom": 101, "authMgr": {"secAuth": true, "phoneType": 4}}),
            Some(&json!(0x80)),
            0,
            None,
            247,
            "g2_r",
        )
        .expect("send auth request");
    common::wait_for_g2_reply(
        session,
        since,
        "auth reply",
        0x80,
        services::parse_devcfg,
        |reply| reply["command_id"] == 4,
    );
}

/// Writes every fragment back to back, as a phone does. The file service ignores messages that
/// carry the flag the other services need.
fn write(session: &EmulatorSession, channel: &str, sid: u8, payload: &[u8], sync: u8) {
    let flags = if matches!(sid, CONTROL_SID | DATA_SID) {
        0
    } else {
        0x20
    };
    for fragment in frame::encode_frames(payload, sid, flags, 247, sync, 1, 2) {
        session
            .write_wire("g2", channel, &fragment)
            .expect("write a fragment");
    }
}

/// The `[command, result]` the glasses answer on the file service's notify characteristic.
fn file_reply(session: &EmulatorSession, since: u64, sid: u8, command: u8) -> u8 {
    for _ in 0..60 {
        let reply = session
            .events_since(since, Some("g2"), 100_000)
            .iter()
            .filter(|event| {
                event["kind"] == "wire_out" && event["data"]["characteristic"] == "7402"
            })
            .filter_map(|event| hex_to_bytes(event["data"]["hex"].as_str()?).ok())
            .filter_map(|bytes| frame::parse_frame(&bytes).ok())
            .find(|frame| frame.sid == sid && frame.payload.first() == Some(&command));
        if let Some(reply) = reply {
            return reply.payload[1];
        }
        session.advance(50).expect("advance while waiting");
    }
    panic!("no answer to file command {command} on sid {sid:#x}");
}

fn upload(session: &EmulatorSession, channel: &str, file: &[u8], announced: &[u8]) -> u8 {
    let since = session.last_event_seq();
    write(
        session,
        channel,
        CONTROL_SID,
        &ota::build_efs_start(0, Some(announced), None, None, None),
        1,
    );
    assert_eq!(
        file_reply(session, since, CONTROL_SID, ota::EFS_SEND_START),
        0,
        "start"
    );
    write(
        session,
        channel,
        CONTROL_SID,
        &ota::build_efs_send_data_header(),
        2,
    );
    write(session, channel, DATA_SID, file, 3);
    assert_eq!(
        file_reply(session, since, DATA_SID, ota::EFS_SEND_DATA),
        0,
        "data"
    );
    let since = session.last_event_seq();
    write(
        session,
        channel,
        CONTROL_SID,
        &ota::build_efs_result_check(),
        4,
    );
    file_reply(session, since, CONTROL_SID, ota::EFS_SEND_RESULT_CHECK)
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn g2_checks_uploaded_files_and_answers_every_write_of_a_burst() {
    let Some(config) = common::g2_config("G2 files") else {
        return;
    };
    let session = common::started(config);
    authorize(&session);

    // Six fragments, so a lost or reordered one shows up in the firmware's own checksum.
    let apps: Vec<Value> = (0..30)
        .map(|i| json!({"id": format!("com.example.application{i}"), "name": format!("Application {i}")}))
        .collect();
    let file = json!({"calendar_enable": true, "call_enable": true, "msg_enable": true,
        "app": {"list": apps, "enable": true}})
    .to_string()
    .into_bytes();
    let mut damaged = file.clone();
    damaged[700] ^= 1;
    for channel in ["g2_r_file", "g2_r"] {
        assert_eq!(
            upload(&session, channel, &file, &file),
            0,
            "{channel}: intact file"
        );
        assert_ne!(
            upload(&session, channel, &damaged, &file),
            0,
            "{channel}: damaged file"
        );
    }

    let since = session.last_event_seq();
    let magics: Vec<u8> = (21..33).collect();
    for magic in &magics {
        let read = services::g2setting_request(i64::from(*magic), 1);
        write(&session, "g2_r", SETTING_SID, &read, *magic);
    }
    for magic in &magics {
        common::wait_for_g2_reply(
            &session,
            since,
            "settings report",
            SETTING_SID,
            services::parse_g2setting,
            |reply| reply["magic"] == *magic,
        );
    }
}

/// Asks for a settings report and waits for it.
fn read_settings(session: &EmulatorSession, magic: u8) {
    let since = session.last_event_seq();
    let read = services::g2setting_request(i64::from(magic), 1);
    write(session, "g2_r", SETTING_SID, &read, magic);
    common::wait_for_g2_reply(
        session,
        since,
        "settings report",
        SETTING_SID,
        services::parse_g2setting,
        |reply| reply["magic"] == magic,
    );
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn g2_answers_after_a_write_as_long_as_the_mtu_allows() {
    let Some(config) = common::g2_config("G2 long write") else {
        return;
    };
    let session = common::started(config);
    authorize(&session);

    // With its ATT, L2CAP and HCI headers the packet is 256 bytes, one more than the length
    // byte of the radio's reply header can carry.
    session
        .write_wire("g2", "g2_r", &[0x55; 244])
        .expect("write 244 bytes");
    read_settings(&session, 41);
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn g2_restarts_when_the_phone_asks_and_accepts_the_phone_again() {
    let Some(config) = common::g2_config("G2 restart") else {
        return;
    };
    let session = common::started(config);
    for request in [
        services::devcfg_quick_restart(51, 0),
        services::devcfg_restore_factory(52, 0),
    ] {
        authorize(&session);
        let since = session.last_event_seq();
        write(&session, "g2_r", 0x80, &request, 7);
        let restarted = |kind: &str, text: &str| {
            session
                .events_since(since, Some("g2"), 100_000)
                .iter()
                .any(|event| event["kind"] == kind && event["data"].to_string().contains(text))
        };
        for _ in 0..40 {
            if restarted("uart1", "software version: V") {
                break;
            }
            session.advance(100).expect("run the firmware");
        }
        assert!(restarted("reboot", "system_reset"), "no system reset");
        assert!(
            restarted("uart1", "software version: V"),
            "the firmware did not boot again"
        );
        assert_eq!(session.snapshot()["g2"]["connected"], false);
    }
    authorize(&session);
    read_settings(&session, 53);
}
