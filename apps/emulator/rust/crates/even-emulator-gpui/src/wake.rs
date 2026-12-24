//! What the glasses did after a Hey Even, read from the session events.

use even_emulator_core::g2::frame::parse_frame;
use even_emulator_core::g2::services::parse_evenai;
use even_emulator_core::util::hex_to_bytes;
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WakeOutcome {
    /// Sent to the glasses; nothing has answered yet.
    Waiting,
    /// The firmware sent EvenAI CTRL WAKE_UP to the phone.
    Woke,
    /// The firmware logged why it did not wake.
    Refused(String),
}

/// Firmware log lines that mean a wake request was dropped.
const REFUSALS: [&str; 7] = [
    "can not wake evenai",
    "ignore wakeup source",
    "ignore EvenAI wakeup",
    "evenai wake up debounced",
    "codec is not power on",
    "input event check failed",
    "ignore synchronized wake",
];

const EVENAI_SID: u8 = 0x07;
const CTRL_WAKE_UP: i64 = 1;

/// `Woke` or `Refused` for an event that answers a wake request, `None` for any other event.
pub fn classify(event: &Value) -> Option<WakeOutcome> {
    match (event["channel"].as_str()?, event["kind"].as_str()?) {
        (_, "wire_out") => is_wake_up(&event["data"]["hex"]).then_some(WakeOutcome::Woke),
        ("uart", "uart1") => refusal(event["data"]["line"].as_str()?).map(WakeOutcome::Refused),
        _ => None,
    }
}

fn is_wake_up(hex: &Value) -> bool {
    let Some(bytes) = hex.as_str().and_then(|hex| hex_to_bytes(hex).ok()) else {
        return false;
    };
    let Ok(frame) = parse_frame(&bytes) else {
        return false;
    };
    frame.sid == EVENAI_SID && parse_evenai(&frame.payload)["ctrl"]["status"] == CTRL_WAKE_UP
}

fn refusal(line: &str) -> Option<String> {
    REFUSALS
        .iter()
        .any(|needle| line.contains(needle))
        .then(|| {
            let text = strip_ansi(line);
            let reason = text.split_once(')').map_or(text.as_str(), |(_, rest)| rest);
            reason.trim().to_string()
        })
}

/// Drops `ESC [ ... letter` color sequences.
fn strip_ansi(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            for c in chars.by_ref() {
                if c.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use even_emulator_core::g2::frame::encode_frame;
    use even_emulator_core::g2::services::evenai_ctrl;
    use even_emulator_core::util::bytes_to_hex;
    use serde_json::json;

    const REFUSAL_LINE: &str = "\u{1b}[33;22mW/service.evenAI  [25/1/1 08:00:05 4844] (1437)warn: can not wake evenai, source = 1, product_mode = 0, ota_status = 0, voice_switch = 1\u{1b}[0m";

    fn uart(line: &str) -> Value {
        json!({"channel": "uart", "kind": "uart1", "data": {"line": line}})
    }

    fn wire_out(sid: u8, payload: &[u8]) -> Value {
        let frames = encode_frame(payload, sid, 0, 200, 1, 0, 0);
        json!({"channel": "g2_r", "kind": "wire_out",
               "data": {"hex": bytes_to_hex(&frames[0])}})
    }

    #[test]
    #[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
    fn the_wake_up_notification_means_the_glasses_woke() {
        let payload = evenai_ctrl(7, 1, 3, Some(1), Some(1), 0);
        assert_eq!(
            classify(&wire_out(EVENAI_SID, &payload)),
            Some(WakeOutcome::Woke)
        );
    }

    #[test]
    #[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
    fn other_evenai_controls_and_services_are_not_a_wake() {
        let exit = evenai_ctrl(7, 4, 3, None, None, 0);
        assert_eq!(classify(&wire_out(EVENAI_SID, &exit)), None);
        let wake = evenai_ctrl(7, 1, 3, Some(1), Some(1), 0);
        assert_eq!(classify(&wire_out(0x01, &wake)), None);
        let garbage = json!({"channel": "g2_r", "kind": "wire_out", "data": {"hex": "zz"}});
        assert_eq!(classify(&garbage), None);
    }

    #[test]
    fn a_firmware_refusal_carries_its_reason() {
        assert_eq!(
            classify(&uart(REFUSAL_LINE)),
            Some(WakeOutcome::Refused(
                "warn: can not wake evenai, source = 1, product_mode = 0, ota_status = 0, \
                 voice_switch = 1"
                    .into()
            ))
        );
    }

    #[test]
    fn every_known_refusal_is_recognized() {
        for needle in REFUSALS {
            let line = format!("(1)warn: {needle}");
            assert_eq!(
                classify(&uart(&line)),
                Some(WakeOutcome::Refused(format!("warn: {needle}")))
            );
        }
    }

    #[test]
    fn unrelated_events_are_ignored() {
        assert_eq!(classify(&uart("I/boot (1)hello")), None);
        let display = json!({"channel": "display", "kind": "power", "data": {"on": true}});
        assert_eq!(classify(&display), None);
    }
}
