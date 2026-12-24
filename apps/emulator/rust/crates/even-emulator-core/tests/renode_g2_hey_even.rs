//! "Hey Even" reaches the original G2 firmware through its own wake path.
//!
//! The GX8002 codec detects the keyword on real glasses. The board model stands in for its
//! keyword engine only: `hey_even` records one detection in the codec model and pulses the
//! codec's GPIO29 interrupt. From there the firmware runs unmodified: it queries the codec over
//! UART3 (VoiceEventQuery), logs `codec wakeup`, applies the SVC_EvenAIWakeup gates, and sends
//! EvenAI CTRL WAKE_UP to the phone.
//! Skips cleanly when Renode or the shipped bundle is missing, unless EVEN_REQUIRE_RENODE=1.

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::g2::frame as fr;
use even_emulator_core::g2::services as svc;
use even_emulator_core::session::EmulatorSession;
use even_emulator_core::util::{bytes_to_hex, hex_to_bytes};
use serde_json::{Value, json};

mod common;

const EVENAI_SID: u8 = 0x07;
const SYNC_BOTH: u64 = 0x20;
const WAKE_UP: i64 = 1;
const TRIGGER_VOICE: i64 = 1;

fn start_authed_session(label: &str) -> Option<EmulatorSession> {
    let bundle = common::g2_bundle_fixture(label)?;
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        ..Default::default()
    };
    if cfg.find_renode().is_none() {
        common::skip_or_fail(format!("{label}: renode executable not found"));
        return None;
    }
    let session = EmulatorSession::new(cfg).expect("create Renode session");
    session.start().expect("start G2 Renode backend");
    session
        .g2_send(
            &json!("0x80"),
            Some("080410651a0408011004"),
            0,
            None,
            247,
            "g2_r",
        )
        .expect("DevCfg auth");
    session
        .inject(
            "g2",
            "shell",
            json!({"line": "AT^LOGTYPE UART -d/STORE_UART"}),
        )
        .expect("firmware logs to UART");
    session.advance(300).expect("advance after auth");
    Some(session)
}

/// Says the keyword, lets the firmware work, and returns the EvenAI CTRL messages it sent to the
/// phone and the firmware log lines, both from this attempt only.
fn say_hey_even(session: &EmulatorSession) -> (Vec<Value>, Vec<String>) {
    let seq = session.last_event_seq();
    session
        .inject("g2", "hey_even", json!({}))
        .expect("hey_even inject");
    session.advance(1000).expect("advance after the keyword");
    let events = session.events_since(seq, Some("g2"), 100_000);
    let ctrls = events
        .iter()
        .filter(|e| e["kind"] == "wire_out")
        .filter_map(|e| hex_to_bytes(e["data"]["hex"].as_str()?).ok())
        .filter_map(|raw| fr::parse_frame(&raw).ok())
        .filter(|f| f.sid == EVENAI_SID)
        .map(|f| svc::parse_evenai(&f.payload))
        .filter_map(|ai| ai.get("ctrl").cloned())
        .collect();
    let logs = events
        .iter()
        .filter(|e| e["kind"] == "uart1")
        .filter_map(|e| e["data"]["line"].as_str().map(str::to_string))
        .collect();
    (ctrls, logs)
}

fn is_voice_wake(ctrl: &Value) -> bool {
    ctrl["status"] == WAKE_UP && ctrl["trigger_source"] == TRIGGER_VOICE
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn g2_hey_even_wakes_even_ai_through_the_codec() {
    let Some(session) = start_authed_session("G2 Hey Even Renode test") else {
        return;
    };

    // The example app sends EvenAIConfig with voiceSwitch=0 for wake on, the value
    // SVC_EvenAIWakeup accepts for a codec wake (source 1).
    let enabled = svc::evenai_config(8, 0, 1, 0, 1, 30, 0);
    session
        .g2_send(
            &json!(EVENAI_SID),
            Some(&bytes_to_hex(&enabled)),
            SYNC_BOTH,
            None,
            247,
            "g2_r",
        )
        .expect("send EvenAI config 0");
    session.advance(500).expect("advance after config 0");

    let (ctrls, logs) = say_hey_even(&session);
    assert!(
        logs.iter()
            .any(|l| l.contains("codec wakeup: count 0 -> 1, word=0x64")),
        "firmware did not read the wake from the codec: {logs:#?}"
    );
    assert!(
        ctrls.iter().any(is_voice_wake),
        "firmware sent no EvenAI CTRL WAKE_UP from voice: {ctrls:?}\nlogs: {logs:#?}"
    );

    // Without a phone answering, the firmware leaves EvenAI after its BLE prompt timeout.
    session.advance(6000).expect("let the EvenAI session end");

    // Turning wake off sends EvenAIConfig.voiceSwitch=1. Firmware 2.5.0.14 refuses a codec
    // wake (source 1) while it is 1: SVC_EvenAIWakeup, 0x4B1FEC..0x4B1FFE.
    let config = svc::evenai_config(9, 1, 1, 0, 1, 30, 0);
    session
        .g2_send(
            &json!(EVENAI_SID),
            Some(&bytes_to_hex(&config)),
            SYNC_BOTH,
            None,
            247,
            "g2_r",
        )
        .expect("send EvenAI config");
    session.advance(500).expect("advance after config");

    let (ctrls, logs) = say_hey_even(&session);
    assert!(
        logs.iter()
            .any(|l| l.contains("codec wakeup: count 1 -> 2")),
        "firmware did not read the second wake: {logs:#?}"
    );
    assert!(
        logs.iter()
            .any(|l| l.contains("can not wake evenai") && l.contains("voice_switch = 1")),
        "firmware did not apply its voice_switch gate: {logs:#?}"
    );
    assert!(
        !ctrls.iter().any(is_voice_wake),
        "firmware woke EvenAI despite voice_switch=1: {ctrls:?}"
    );
}
