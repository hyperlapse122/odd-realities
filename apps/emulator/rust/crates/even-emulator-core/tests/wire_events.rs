use even_emulator_core::g2::{frame as fr, services as svc};
use even_emulator_core::session::EmulatorSession;
use even_emulator_core::util::{bytes_to_hex, hex_to_bytes};
use even_emulator_core::wire;
use serde_json::{Value, json};
use std::sync::MutexGuard;

use common::{Shared, shared};

mod common;

static G2: Shared = Shared::new();
static G2_DUAL: Shared = Shared::new();
static R1: Shared = Shared::new();

fn g2() -> Option<MutexGuard<'static, EmulatorSession>> {
    shared(&G2, || common::g2_config("G2 wire events"))
}

/// Both lenses, so `g2_l` traffic comes from the left lens's own firmware.
fn g2_dual() -> Option<MutexGuard<'static, EmulatorSession>> {
    shared(&G2_DUAL, || {
        let mut config = common::g2_config("G2 dual wire events")?;
        config.g2_dual_firmware = true;
        Some(config)
    })
}

fn r1() -> Option<MutexGuard<'static, EmulatorSession>> {
    shared(&R1, || common::r1_config("R1 wire events"))
}

fn events_with_hex(events: &[Value], hex: &str) -> Vec<Value> {
    events
        .iter()
        .filter(|event| {
            matches!(event["kind"].as_str(), Some("wire_in" | "wire_out"))
                && event["data"]["hex"].as_str() == Some(hex)
        })
        .cloned()
        .collect()
}

fn assert_outgoing_event(
    event: &Value,
    device: &str,
    channel: &str,
    peer: &str,
    service: &str,
    characteristic: &str,
) {
    assert_eq!(event["kind"], "wire_out");
    assert_eq!(event["device"], device);
    assert_eq!(event["channel"], "tx");
    assert_eq!(event["data"]["channel"], channel);
    assert_eq!(event["data"]["peer"], peer);
    assert_eq!(event["data"]["service"], service);
    assert_eq!(event["data"]["characteristic"], characteristic);
    let hex = event["data"]["hex"].as_str().expect("wire_out hex");
    let raw = hex_to_bytes(hex).expect("wire_out hex bytes");
    assert_eq!(event["data"]["length"], raw.len());
}

#[test]
fn response_outgoing_events_appear_once_with_gatt_coordinates() {
    let (Some(g2), Some(r1)) = (g2(), r1()) else {
        return;
    };

    let seq = g2.last_event_seq();
    let auth = g2
        .g2_message(
            "DevCfgDataPackage",
            &json!({
                "commandId": 4,
                "magicRandom": 1,
                "authMgr": {"secAuth": true, "phoneType": 4}
            }),
            Some(&json!("0x80")),
            0,
            None,
            247,
            "g2_r",
        )
        .unwrap();
    let outgoing = auth["outgoing"].as_array().expect("G2 outgoing array");
    assert!(!outgoing.is_empty(), "no G2 auth reply: {auth}");
    let events = g2.events_since(seq, Some("g2"), 100_000);
    for frame in outgoing {
        let hex = frame["hex"].as_str().unwrap();
        let matching = events_with_hex(&events, hex);
        assert_eq!(
            matching.len(),
            1,
            "G2 response raw frame must appear exactly once: {matching:?}"
        );
        assert_outgoing_event(&matching[0], "g2", "g2_r", "g2_r", "5450", "5402");
    }

    let seq = r1.last_event_seq();
    let pair = r1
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
    let outgoing = pair["outgoing"].as_array().expect("R1 outgoing array");
    assert!(!outgoing.is_empty());
    let events = r1.events_since(seq, Some("r1"), 100_000);
    for frame in outgoing {
        let hex = frame["hex"].as_str().unwrap();
        let matching = events_with_hex(&events, hex);
        assert_eq!(
            matching.len(),
            1,
            "R1 response raw frame must appear exactly once: {matching:?}"
        );
        assert_outgoing_event(&matching[0], "r1", "r1", "r1", "BAE80001", "BAE80013");
    }
    assert!(
        events.iter().any(|event| event["channel"] == "log"),
        "the firmware's own log lines must remain available alongside wire_out: {events:?}"
    );
}

#[test]
fn g2_l_mic_and_command_coordinates_are_explicit_not_length_based() {
    for len in [204usize, 205] {
        let mut command = vec![0u8; len];
        command[0] = fr::MAGIC;
        let coords = wire::GattCoordinates::for_outgoing("g2", "g2_l", &command);
        assert_eq!(coords.peer, "g2_l");
        assert_eq!(coords.service, "5450");
        assert_eq!(coords.characteristic, "5402");

        let mut mic = vec![0u8; len];
        mic[0] = 0xCD;
        mic[1] = 1;
        let coords = wire::GattCoordinates::for_outgoing("g2", "g2_l", &mic);
        assert_eq!(coords.peer, "g2_l");
        assert_eq!(coords.service, "6450");
        assert_eq!(coords.characteristic, "6402");

        let data = wire::wire_out_data("g2_l", &mic, coords, None);
        assert_eq!(data["length"], len);
        assert_eq!(data["hex"], bytes_to_hex(&mic));
        assert_eq!(data["hex"].as_str().unwrap().len(), len * 2);
    }

    // Inbound raw L-mic bytes keep their render-service coordinates at both legal notification
    // sizes (204 and 205 bytes). The firmware takes only AA frames from the phone, so this is
    // checked on the coordinate functions.
    for len in [204usize, 205] {
        let mut raw = vec![0u8; len];
        raw[0] = 0xCC;
        raw[1] = 7;
        if len == 205 {
            raw[len - 1] = 0xAB;
        }
        let coords = wire::GattCoordinates::for_incoming("g2", "g2_l", &raw);
        assert_eq!(coords.peer, "g2_l");
        assert_eq!(coords.service, "6450");
        assert_eq!(coords.characteristic, "6402");
        let data = wire::wire_in_data("g2_l", &raw, coords);
        assert_eq!(data["channel"], "g2_l");
        assert_eq!(data["length"], len);
        assert_eq!(data["hex"].as_str().unwrap().len(), len * 2);
    }

    let Some(session) = g2_dual() else {
        return;
    };
    let auth_payload = svc::devcfg_auth(7, true, 4, 0);
    let frame = fr::encode_single(&auth_payload, 0x80, 0, 247, 3, 1, 2).unwrap();
    let seq = session.last_event_seq();
    let response = session.send_wire("g2", "g2_l", &frame).unwrap();
    let outgoing = response["outgoing"].as_array().unwrap();
    let left: Vec<&Value> = outgoing
        .iter()
        // Command notifications are AA frames; the left lens may also be streaming mic audio.
        .filter(|item| {
            item["channel"] == "g2_l" && item["hex"].as_str().is_some_and(|h| h.starts_with("aa"))
        })
        .collect();
    assert!(!left.is_empty(), "no reply from the left lens: {response}");
    let events = session.events_since(seq, Some("g2"), 100_000);
    for item in left {
        let matching = events_with_hex(&events, item["hex"].as_str().unwrap());
        assert_eq!(
            matching.len(),
            1,
            "G2 L command notification must appear once: {matching:?}"
        );
        assert_outgoing_event(&matching[0], "g2", "g2_l", "g2_l", "5450", "5402");
    }
    let sent: Vec<&Value> = events
        .iter()
        .filter(|event| event["kind"] == "wire_in")
        .collect();
    assert_eq!(sent.len(), 1, "one inbound write: {sent:?}");
    assert_eq!(sent[0]["data"]["channel"], "g2_l");
    assert_eq!(sent[0]["data"]["peer"], "g2_l");
    assert_eq!(sent[0]["data"]["service"], "5450");
    assert_eq!(sent[0]["data"]["characteristic"], "5401");
    assert_eq!(sent[0]["data"]["length"], frame.len());
    assert_eq!(sent[0]["data"]["hex"], bytes_to_hex(&frame));
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn advance_and_injection_retain_full_g2_l_mic_frames() {
    let Some(session) = g2_dual() else {
        return;
    };
    session
        .g2_message(
            "DevCfgDataPackage",
            &json!({
                "commandId": 4,
                "magicRandom": 1,
                "authMgr": {"secAuth": true, "phoneType": 4}
            }),
            Some(&json!("0x80")),
            0,
            None,
            247,
            "g2_r",
        )
        .unwrap();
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
                        "Content": "Mic page",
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
    let audio_payload = svc::evenhub_audio_ctr(true, 30);
    let audio_frames = fr::encode_frame(&audio_payload, 0xE0, 0x20, 247, 30, 1, 2);
    for frame in audio_frames {
        session.send_wire("g2", "g2_r", &frame).unwrap();
    }

    let seq = session.last_event_seq();
    let pcm = [0x00, 0x24, 0x00, 0xdc].repeat(24_000);
    session
        .inject(
            "g2",
            "mic_pcm",
            json!({"lens": "left", "path": "i2s0", "format": "pcm16le", "clear": true, "data": pcm}),
        )
        .unwrap();
    session.advance(500).unwrap();
    let events = session.events_since(seq, Some("g2"), 100_000);
    let mic: Vec<&Value> = events
        .iter()
        .filter(|event| event["kind"] == "wire_out" && event["data"]["characteristic"] == "6402")
        .collect();
    assert!(mic.len() >= 2, "expected mic frames: {events:?}");
    let mut seen = std::collections::HashSet::new();
    for event in mic {
        assert_outgoing_event(event, "g2", "g2_l", "g2_l", "6450", "6402");
        let hex = event["data"]["hex"].as_str().unwrap();
        assert_eq!(event["data"]["length"], 205);
        assert_eq!(hex.len(), 205 * 2, "mic frame hex was truncated");
        assert!(seen.insert(hex), "mic frame appears twice: {event}");
    }
}

#[test]
fn advance_retains_scheduled_g2_frames_and_r1_autonomous_frames() {
    let (Some(g2), Some(r1)) = (g2(), r1()) else {
        return;
    };
    // Waking EvenAI without answering it leaves the firmware to end the session on its own,
    // while device time passes.
    g2.g2_send(
        &json!("0x80"),
        Some("080410651a0408011004"),
        0,
        None,
        247,
        "g2_r",
    )
    .unwrap();
    g2.inject(
        "g2",
        "hey_even",
        json!({"trigger_source": 1, "display_layer": 1}),
    )
    .unwrap();
    let seq = g2.last_event_seq();
    g2.advance(8000).unwrap();
    let events = g2.events_since(seq, Some("g2"), 100_000);
    let wire_out: Vec<&Value> = events
        .iter()
        .filter(|event| event["kind"] == "wire_out")
        .collect();
    assert!(
        !wire_out.is_empty(),
        "no frames from the advance: {events:?}"
    );
    for event in wire_out {
        assert_outgoing_event(event, "g2", "g2_r", "g2_r", "5450", "5402");
        let raw = hex_to_bytes(event["data"]["hex"].as_str().unwrap()).unwrap();
        assert_eq!(raw[0], fr::MAGIC);
    }

    // The R1 sends heart rate reports on its own once the test is open.
    r1.inject("r1", "connected", json!({})).unwrap();
    for (module, cmd, sub, payload, serial) in
        [(1u8, 0u8, 8u8, &[1u8][..], 1u16), (2, 1, 4, &[], 7)]
    {
        let raw = even_emulator_core::r1::frame::encode_v2(
            module, cmd, sub, payload, serial, 0x02, "firmware",
        )
        .unwrap();
        r1.send_wire("r1", "r1", &raw).unwrap();
    }
    let seq = r1.last_event_seq();
    r1.inject("r1", "wear", json!({"worn": true})).unwrap();
    r1.inject("r1", "set_hr", json!({"value": 77})).unwrap();
    r1.advance(1500).unwrap();
    let events = r1.events_since(seq, Some("r1"), 100_000);
    let wire_out: Vec<&Value> = events
        .iter()
        .filter(|event| event["kind"] == "wire_out")
        .collect();
    let mut seen = std::collections::HashSet::new();
    let mut reported = false;
    for event in wire_out {
        assert_outgoing_event(event, "r1", "r1", "r1", "BAE80001", "BAE80013");
        let hex = event["data"]["hex"].as_str().unwrap();
        assert!(seen.insert(hex), "duplicate R1 raw frame: {event}");
        let raw = hex_to_bytes(hex).unwrap();
        reported |= even_emulator_core::r1::frame::decode_lenient(&raw, Some("firmware"))
            .is_ok_and(|f| f.module == 2 && f.cmd == 1 && f.payload.contains(&77));
    }
    assert!(reported, "no heart rate report: {seen:?}");
}
