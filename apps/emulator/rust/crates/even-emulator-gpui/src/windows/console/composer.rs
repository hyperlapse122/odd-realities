//! The console's hand-written requests: a G2 protobuf message, an R1 frame, or raw bytes.
//! Each form is parsed into a [`Request`], or into the message that says what to fix.

use super::commands;
use super::history::{ReplyFilter, Request};
use crate::model;
use even_emulator_core::g2::frame::parse_frame;
use even_emulator_core::util::hex_to_bytes;
use serde_json::{Map, Value, json};

/// The channels a raw frame can go to: the two G2 lenses and the ring.
pub(super) const CHANNELS: [&str; 3] = ["g2_r", "g2_l", "r1"];
/// The magic field names; the console gives each send a fresh value.
const MAGIC_FIELDS: [&str; 2] = ["magicRandom", "MagicRandom"];

pub(super) struct G2MessageForm<'a> {
    pub message: &'a str,
    pub sid: &'a str,
    pub flags: &'a str,
    pub sync_id: &'a str,
    pub mtu: &'a str,
    pub channel: &'a str,
    pub fields: &'a str,
}

pub(super) fn g2_message(form: G2MessageForm) -> Result<Request, String> {
    let message = form.message.trim();
    if message.is_empty() {
        return Err("Enter a message name.".into());
    }
    let mut fields: Map<String, Value> = match serde_json::from_str(form.fields) {
        Ok(Value::Object(fields)) => fields,
        Ok(_) => return Err("Fields must be a JSON object.".into()),
        Err(err) => return Err(format!("Fields are not valid JSON: {err}.")),
    };
    for name in MAGIC_FIELDS {
        if let Some(magic) = fields.get_mut(name) {
            *magic = json!(model::fresh_magic());
        }
    }
    let flags = model::parse_u64(form.flags).map_err(|err| format!("Flags: {err}."))?;
    let sync_id =
        model::parse_optional_u64(form.sync_id).map_err(|err| format!("Sync id: {err}."))?;
    let mtu = model::parse_optional_u64(form.mtu).map_err(|err| format!("MTU: {err}."))?;
    let sid_text = form.sid.trim();
    // The session resolves an empty SID from the message, and a name from the catalog.
    let sid = if sid_text.is_empty() {
        model::sid_hint_for_message(message).and_then(|hint| model::parse_u64(hint).ok())
    } else {
        model::parse_u64(sid_text).ok()
    };
    let mut params = json!({
        "message": message,
        "fields": fields,
        "flags": flags,
        "channel": form.channel,
    });
    if !sid_text.is_empty() {
        params["sid"] = json!(sid_text);
    }
    if let Some(sync_id) = sync_id {
        params["sync_id"] = json!(sync_id);
    }
    if let Some(mtu) = mtu {
        params["mtu"] = json!(mtu);
    }
    Ok(Request {
        source: "console-g2-send",
        label: message.to_string().into(),
        method: "g2_message",
        params,
        replies: ReplyFilter::G2 {
            sid: sid.and_then(|sid| u8::try_from(sid).ok()),
        },
    })
}

pub(super) const R1_VARIANTS: [&str; 2] = ["firmware", "app"];

pub(super) struct R1FrameForm<'a> {
    pub variant: &'a str,
    pub module: &'a str,
    pub cmd: &'a str,
    pub sub: &'a str,
    pub status: &'a str,
    pub serial: &'a str,
    pub payload: &'a str,
}

pub(super) fn r1_frame(form: R1FrameForm) -> Result<Request, String> {
    let status = model::parse_u64(form.status)
        .ok()
        .filter(|status| *status <= 0xff)
        .ok_or("Status must be a number from 0 to 255.")?;
    let serial = model::parse_u64(form.serial)
        .ok()
        .filter(|serial| *serial <= 0xffff)
        .ok_or("Serial must be a number from 0 to 65535.")?;
    let mut params = json!({
        "module": model::parse_number_or_string(form.module),
        "cmd": model::parse_number_or_string(form.cmd),
        "sub": model::parse_number_or_string(form.sub),
        "status": status,
        "serial": serial,
        "variant": form.variant,
    });
    let payload = form.payload.trim();
    if !payload.is_empty() {
        params["payload"] = json!(payload);
    }
    let label = format!(
        "{} {} {}",
        form.module.trim(),
        form.cmd.trim(),
        form.sub.trim()
    );
    Ok(commands::r1_send("console-r1-send", label, params))
}

pub(super) fn raw_wire(channel: &str, hex: &str) -> Result<Request, String> {
    let bytes =
        hex_to_bytes(hex.trim()).map_err(|_| "Enter the frame as hex bytes.".to_string())?;
    if bytes.is_empty() {
        return Err("Enter the frame as hex bytes.".into());
    }
    let (device, replies) = if channel.starts_with("r1") {
        ("r1", ReplyFilter::R1 { route: None })
    } else {
        let sid = parse_frame(&bytes).ok().map(|frame| frame.sid);
        ("g2", ReplyFilter::G2 { sid })
    };
    Ok(Request {
        source: "console-wire-send",
        label: format!("Raw frame to {channel}").into(),
        method: "send_wire",
        params: json!({"device": device, "channel": channel, "data": model::hex_encode(&bytes)}),
        replies,
    })
}

/// Fields for a new message of a schema: each scalar field at its default, magic fresh.
pub(super) fn fields_template(detail: &Value) -> String {
    let mut template = model::schema_fields_template(detail);
    if let Some(fields) = template.as_object_mut() {
        for name in MAGIC_FIELDS {
            if let Some(magic) = fields.get_mut(name) {
                *magic = json!(model::fresh_magic());
            }
        }
    }
    model::pretty(&template)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form<'a>(message: &'a str, sid: &'a str, fields: &'a str) -> G2MessageForm<'a> {
        G2MessageForm {
            message,
            sid,
            flags: "32",
            sync_id: "",
            mtu: "",
            channel: "g2_r",
            fields,
        }
    }

    #[test]
    fn a_g2_message_gets_a_fresh_magic_and_waits_on_its_sid() {
        let fields = r#"{"commandId": 4, "magicRandom": 7}"#;
        let request = g2_message(form("DevCfgDataPackage", "0x80", fields)).unwrap();
        assert_eq!(request.method, "g2_message");
        assert_eq!(request.params["sid"], "0x80");
        assert_eq!(request.params["flags"], 32);
        assert_eq!(request.params["fields"]["commandId"], 4);
        assert!(request.params["fields"]["magicRandom"].as_i64().unwrap() > 0);
        assert_eq!(request.replies, ReplyFilter::G2 { sid: Some(0x80) });

        // An empty SID is left to the session, which resolves it from the message.
        let request = g2_message(form("G2SettingPackage", "", "{}")).unwrap();
        assert!(request.params.get("sid").is_none());
        assert_eq!(request.replies, ReplyFilter::G2 { sid: Some(0x09) });
    }

    #[test]
    fn a_g2_message_names_what_to_fix() {
        assert_eq!(
            g2_message(form(" ", "", "{}")).unwrap_err(),
            "Enter a message name."
        );
        assert_eq!(
            g2_message(form("DevCfgDataPackage", "", "[1]")).unwrap_err(),
            "Fields must be a JSON object."
        );
        assert!(
            g2_message(form("DevCfgDataPackage", "", "{"))
                .unwrap_err()
                .starts_with("Fields are not valid JSON")
        );
    }

    #[test]
    fn an_r1_frame_checks_status_and_serial() {
        let r1 = |status, serial, variant| {
            r1_frame(R1FrameForm {
                module: "system",
                cmd: "0",
                sub: "pairAuth",
                status,
                serial,
                variant,
                payload: "01",
            })
        };
        let request = r1("2", "1", R1_VARIANTS[0]).unwrap();
        assert_eq!(request.params["variant"], "firmware");
        assert_eq!(
            r1("2", "1", R1_VARIANTS[1]).unwrap().params["variant"],
            "app"
        );
        assert_eq!(request.params["cmd"], 0);
        assert_eq!(request.params["sub"], "pairAuth");
        assert_eq!(request.params["payload"], "01");
        assert!(matches!(
            request.replies,
            ReplyFilter::R1 { route: Some(_) }
        ));
        assert!(r1("256", "1", "firmware").is_err());
        assert!(r1("0", "70000", "firmware").is_err());
    }

    #[test]
    fn a_raw_frame_needs_hex_and_targets_its_channel() {
        assert!(raw_wire("g2_r", "zz").is_err());
        assert!(raw_wire("g2_r", "").is_err());
        let request = raw_wire("r1", "0102").unwrap();
        assert_eq!(request.params["device"], "r1");
        assert_eq!(request.params["data"], "0102");
    }
}
