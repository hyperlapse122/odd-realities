//! Small pure helpers shared by the workbench views.

use serde_json::{Map, Number, Value};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
}

pub fn compact_json(value: &Value, max_chars: usize) -> String {
    let text = serde_json::to_string(value).unwrap_or_else(|_| value.to_string());
    truncate_text(&text, max_chars)
}

pub fn truncate_text(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        text.to_string()
    } else {
        let mut out: String = text.chars().take(max_chars.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

pub fn format_time_ms(ms: i64) -> String {
    let ms = ms.max(0);
    if ms >= 1000 {
        format!("{:.2} s", ms as f64 / 1000.0)
    } else {
        format!("{ms} ms")
    }
}

pub fn parse_u64(text: &str) -> Result<u64, String> {
    let trimmed = text.trim().replace('_', "");
    if trimmed.is_empty() {
        return Err("Expected an integer value".to_string());
    }
    let (digits, radix) = if let Some(rest) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        (rest, 16)
    } else {
        (trimmed.as_str(), 10)
    };
    u64::from_str_radix(digits, radix)
        .map_err(|_| format!("Invalid integer {text:?} (decimal or 0x hex)"))
}

pub fn parse_optional_u64(text: &str) -> Result<Option<u64>, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        Ok(None)
    } else {
        parse_u64(trimmed).map(Some)
    }
}

pub fn parse_number_or_string(text: &str) -> Value {
    let trimmed = text.trim();
    match parse_u64(trimmed) {
        Ok(v) if v <= i64::MAX as u64 => Value::Number(Number::from(v)),
        _ => Value::String(trimmed.to_string()),
    }
}

pub fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

pub fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

static MAGIC_COUNTER: AtomicU32 = AtomicU32::new(0);
static MAGIC_SEED: OnceLock<u32> = OnceLock::new();

/// Fresh magic value for G2 commands, in 1..=255: the firmware decodes `magicRandom` as one
/// byte and rejects larger values. G2Setting cmd 1 ignores a repeated magic value, so each
/// call differs from the one before.
pub fn fresh_magic() -> i64 {
    let seed = *MAGIC_SEED.get_or_init(|| (now_millis() % 255) as u32);
    let seq = MAGIC_COUNTER.fetch_add(1, Ordering::Relaxed);
    i64::from((seed + seq % 255) % 255 + 1)
}

/// Service SID for a G2 message, matching the service catalog.
pub fn sid_hint_for_message(name: &str) -> Option<&'static str> {
    let sid = match name {
        "DashboardDataPackage" => "0x01",
        "meun_main_msg_ctx" => "0x03",
        "NotificationDataPackage" => "0x04",
        "TranslateDataPackage" => "0x05",
        "TelepromptDataPackage" => "0x06",
        "EvenAIDataPackage" => "0x07",
        "navigation_main_msg_ctx" => "0x08",
        "G2SettingPackage" => "0x09",
        "TranscribeDataPackage" => "0x0A",
        "ConversateDataPackage" => "0x0B",
        "QuicklistDataPackage" => "0x0C",
        "sync_info_main_msg_ctx" => "0x0D",
        "HealthDataPackage" => "0x0E",
        "logger_main_msg_ctx" => "0x0F",
        "OnboardingDataPackage" => "0x10",
        "tracepoint_main_msg_ctx" => "0x11",
        "NoteDataPackage" => "0x12",
        "AudioReportDataPackage" => "0x13",
        "DashboardExtPackage" => "0x1F",
        "module_configure_main_msg_ctx" => "0x20",
        "TerminalDataPackage" => "0x30",
        "DevCfgDataPackage" => "0x80",
        "GlassesCaseDataPackage" => "0x81",
        "RingDataPackage" => "0x91",
        "ota_transmit" => "0xC0",
        "efs_transmit" => "0xC4",
        "evenhub_main_msg_ctx" => "0xE0",
        _ => return None,
    };
    Some(sid)
}

/// R1 systemTime payload: i16 LE timezone (0) + u32 LE unix seconds + 6 zero bytes.
pub fn r1_time_sync_payload() -> String {
    let unix = now_unix_secs() as u32;
    let mut bytes = Vec::with_capacity(12);
    bytes.extend_from_slice(&0i16.to_le_bytes());
    bytes.extend_from_slice(&unix.to_le_bytes());
    bytes.extend_from_slice(&[0u8; 6]);
    hex_encode(&bytes)
}

/// R1 setAlgoKey payload: [length=64] + 64-byte pkey.
pub fn r1_algo_key_payload() -> String {
    let mut key = Vec::with_capacity(65);
    key.push(0x40);
    let seed = b"EVEN-EMU-PKEY-";
    while key.len() < 65 {
        let take = (65 - key.len()).min(seed.len());
        key.extend_from_slice(&seed[..take]);
    }
    hex_encode(&key)
}

pub fn get_path<'a>(value: &'a Value, path: &[&str]) -> Option<&'a Value> {
    let mut current = value;
    for key in path {
        current = current.get(*key)?;
    }
    Some(current)
}

pub fn get_str<'a>(value: &'a Value, path: &[&str]) -> Option<&'a str> {
    get_path(value, path).and_then(Value::as_str)
}

pub fn get_bool(value: &Value, path: &[&str]) -> Option<bool> {
    get_path(value, path).and_then(Value::as_bool)
}

pub fn get_i64(value: &Value, path: &[&str]) -> Option<i64> {
    get_path(value, path).and_then(Value::as_i64)
}

pub fn get_f64(value: &Value, path: &[&str]) -> Option<f64> {
    get_path(value, path).and_then(Value::as_f64)
}

pub fn get_u64(value: &Value, path: &[&str]) -> Option<u64> {
    get_path(value, path).and_then(Value::as_u64)
}

fn scalar_default(field_type: &str, enum_values: Option<&Value>) -> Option<Value> {
    let t = field_type.to_ascii_lowercase();
    if t == "bool" {
        return Some(Value::Bool(false));
    }
    if t == "string" {
        return Some(Value::String(String::new()));
    }
    if t == "bytes" {
        return Some(Value::String(String::new()));
    }
    if matches!(
        t.as_str(),
        "int32"
            | "int64"
            | "uint32"
            | "uint64"
            | "sint32"
            | "sint64"
            | "fixed32"
            | "fixed64"
            | "sfixed32"
            | "sfixed64"
            | "int"
    ) {
        return Some(Value::Number(0.into()));
    }
    if let Some(enums) = enum_values.and_then(Value::as_object) {
        let mut keys: Vec<i64> = enums.keys().filter_map(|k| k.parse::<i64>().ok()).collect();
        keys.sort_unstable();
        if let Some(first) = keys.first() {
            return Some(Value::Number((*first).into()));
        }
        return Some(Value::Number(0.into()));
    }
    None
}

/// Builds a conservative JSON template for the top-level scalar fields of a
/// `schema_message` response. Nested/repeated fields stay for the user to add.
pub fn schema_fields_template(detail: &Value) -> Value {
    let mut map = Map::new();
    let Some(fields) = detail.get("fields").and_then(Value::as_array) else {
        return Value::Object(map);
    };
    for field in fields {
        let Some(name) = field.get("name").and_then(Value::as_str) else {
            continue;
        };
        if field
            .get("repeated")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            continue;
        }
        let field_type = field.get("type").and_then(Value::as_str).unwrap_or("");
        let enum_values = field.get("enum");
        if let Some(default) = scalar_default(field_type, enum_values) {
            map.insert(name.to_string(), default);
        }
    }
    Value::Object(map)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_decimal_and_hex() {
        assert_eq!(parse_u64("42").unwrap(), 42);
        assert_eq!(parse_u64("0x20").unwrap(), 32);
        assert_eq!(parse_optional_u64("  ").unwrap(), None);
        assert!(parse_u64("nope").is_err());
    }

    #[test]
    fn hex_encodes_bytes() {
        assert_eq!(hex_encode(&[0x01, 0xab, 0xff]), "01abff");
    }

    #[test]
    fn r1_time_sync_payload_has_expected_size() {
        let payload = r1_time_sync_payload();
        assert_eq!(payload.len(), 24);
    }

    #[test]
    fn r1_algo_key_payload_has_length_prefix_and_64_bytes() {
        let payload = r1_algo_key_payload();
        assert_eq!(payload.len(), 130);
        assert!(payload.starts_with("40"));
    }

    #[test]
    fn fresh_magic_fits_one_byte_and_never_repeats_back_to_back() {
        let values: Vec<i64> = (0..600).map(|_| fresh_magic()).collect();
        assert!(values.iter().all(|v| (1..=255).contains(v)), "{values:?}");
        assert!(values.windows(2).all(|pair| pair[0] != pair[1]));
    }

    #[test]
    fn sid_hint_maps_known_messages() {
        assert_eq!(sid_hint_for_message("G2SettingPackage"), Some("0x09"));
        assert_eq!(sid_hint_for_message("DevCfgDataPackage"), Some("0x80"));
        assert_eq!(sid_hint_for_message("evenhub_main_msg_ctx"), Some("0xE0"));
        assert_eq!(sid_hint_for_message("not_a_message"), None);
    }

    #[test]
    fn schema_template_uses_scalar_defaults() {
        let detail = serde_json::json!({
            "fields": [
                {"name": "commandId", "type": "eDevCfgCommandId", "repeated": false, "enum": {"4": "AUTH"}},
                {"name": "magicRandom", "type": "int", "repeated": false},
                {"name": "authMgr", "type": "AuthMgr", "repeated": false},
                {"name": "list", "type": "int", "repeated": true}
            ]
        });
        let template = schema_fields_template(&detail);
        assert_eq!(template["commandId"], 4);
        assert_eq!(template["magicRandom"], 0);
        assert!(template.get("authMgr").is_none());
        assert!(template.get("list").is_none());
    }
}
