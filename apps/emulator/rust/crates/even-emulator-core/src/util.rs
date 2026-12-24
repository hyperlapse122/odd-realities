use crate::errors::{EmulatorError, Result};
use base64::Engine;
use serde_json::{Map, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn hex_to_bytes(text: &str) -> Result<Vec<u8>> {
    let trimmed = text.trim();
    let body = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .unwrap_or(trimmed);
    let clean: String = body
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-' && *c != '_')
        .collect();
    if clean.len() % 2 != 0 {
        return Err(EmulatorError::protocol(format!(
            "invalid hex payload: odd length {}",
            clean.len()
        )));
    }
    let mut out = Vec::with_capacity(clean.len() / 2);
    let bytes = clean.as_bytes();
    for i in (0..bytes.len()).step_by(2) {
        let hi = hex_val(bytes[i])?;
        let lo = hex_val(bytes[i + 1])?;
        out.push((hi << 4) | lo);
    }
    Ok(out)
}

fn hex_val(b: u8) -> Result<u8> {
    match b {
        b'0'..=b'9' => Ok(b - b'0'),
        b'a'..=b'f' => Ok(b - b'a' + 10),
        b'A'..=b'F' => Ok(b - b'A' + 10),
        _ => Err(EmulatorError::protocol(format!(
            "invalid hex payload: byte 0x{b:02x}"
        ))),
    }
}

pub fn bytes_to_hex(data: &[u8]) -> String {
    let mut s = String::with_capacity(data.len() * 2);
    for b in data {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

pub fn b64_or_hex(value: Option<&str>) -> Result<Vec<u8>> {
    let Some(text) = value else {
        return Ok(Vec::new());
    };
    if let Some(rest) = text.strip_prefix("b64:") {
        return base64::engine::general_purpose::STANDARD
            .decode(rest)
            .map_err(|e| EmulatorError::protocol(format!("invalid base64 payload: {e}")));
    }
    hex_to_bytes(text)
}

/// Value to bytes for protobuf `bytes` fields.
/// Accepts an array of byte numbers, an object `{"hex": "..."}` or `{"$bytes":"hex"}`,
/// a plain string (UTF-8 bytes, matching the Python codec), or `b64:...`.
pub fn value_bytes(value: &Value) -> Result<Vec<u8>> {
    match value {
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let n = item
                    .as_u64()
                    .or_else(|| item.as_i64().map(|v| (v & 0xff) as u64))
                    .unwrap_or(0);
                out.push((n & 0xff) as u8);
            }
            Ok(out)
        }
        Value::String(s) => {
            if let Some(rest) = s.strip_prefix("b64:") {
                base64::engine::general_purpose::STANDARD
                    .decode(rest)
                    .map_err(|e| EmulatorError::protocol(format!("invalid base64 payload: {e}")))
            } else if let Some(rest) = s.strip_prefix("hex:") {
                hex_to_bytes(rest)
            } else {
                Ok(s.as_bytes().to_vec())
            }
        }
        Value::Object(obj) => {
            if let Some(Value::String(hex)) = obj.get("hex") {
                return hex_to_bytes(hex);
            }
            if let Some(Value::String(hex)) = obj.get("$bytes") {
                return hex_to_bytes(hex);
            }
            Ok(Vec::new())
        }
        Value::Null => Ok(Vec::new()),
        other => Ok(other.to_string().into_bytes()),
    }
}

/// Bytes value to the JSON representation used by snapshot/event payloads.
pub fn bytes_to_json(data: &[u8]) -> Value {
    Value::Array(data.iter().map(|b| Value::from(*b)).collect())
}

pub fn bytes_to_hex_json(data: &[u8]) -> Value {
    Value::String(bytes_to_hex(data))
}

pub fn json_u64(value: &Value) -> Option<u64> {
    match value {
        Value::Number(n) => n
            .as_u64()
            .or_else(|| n.as_i64().map(|v| v as u64))
            .or_else(|| n.as_f64().map(|v| v as u64)),
        Value::String(s) => s.trim().parse::<u64>().ok().or_else(|| {
            if let Some(hex) = s
                .trim()
                .strip_prefix("0x")
                .or_else(|| s.trim().strip_prefix("0X"))
            {
                u64::from_str_radix(hex, 16).ok()
            } else {
                None
            }
        }),
        Value::Bool(b) => Some(if *b { 1 } else { 0 }),
        _ => None,
    }
}

pub fn json_i64(value: &Value) -> Option<i64> {
    match value {
        Value::Number(n) => n
            .as_i64()
            .or_else(|| n.as_u64().map(|v| v as i64))
            .or_else(|| n.as_f64().map(|v| v as i64)),
        Value::String(s) => s.trim().parse::<i64>().ok().or_else(|| {
            if let Some(hex) = s
                .trim()
                .strip_prefix("0x")
                .or_else(|| s.trim().strip_prefix("0X"))
            {
                i64::from_str_radix(hex, 16).ok()
            } else {
                None
            }
        }),
        Value::Bool(b) => Some(if *b { 1 } else { 0 }),
        _ => None,
    }
}

pub fn json_int(value: &Value, default: i64) -> i64 {
    json_i64(value).unwrap_or(default)
}

pub fn json_bool(value: &Value, default: bool) -> bool {
    match value {
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_i64().map(|v| v != 0).unwrap_or(default),
        Value::String(s) => match s.to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" | "on" => true,
            "false" | "0" | "no" | "off" | "" => false,
            _ => default,
        },
        Value::Null => default,
        Value::Array(_) | Value::Object(_) => !value.is_null(),
    }
}

pub fn json_str(value: &Value, default: &str) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Null => default.to_string(),
        other => other.to_string(),
    }
}

pub fn get<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    value.as_object().and_then(|m| m.get(key))
}

pub fn get_or<'a>(value: &'a Value, key: &str, default: &'a Value) -> &'a Value {
    get(value, key).unwrap_or(default)
}

pub fn obj() -> Map<String, Value> {
    Map::new()
}

/// Parse a sid/module/cmd/sub argument that may be a JSON number, decimal string, or hex string.
pub fn parse_u32(value: &Value, default: u32) -> Result<u32> {
    match value {
        Value::Number(n) => Ok(n
            .as_u64()
            .or_else(|| n.as_i64().map(|v| v as u64))
            .unwrap_or(default as u64) as u32),
        Value::String(s) => {
            let t = s.trim();
            if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                u32::from_str_radix(hex, 16)
                    .map_err(|_| EmulatorError::protocol(format!("invalid integer {s:?}")))
            } else {
                t.parse::<u32>()
                    .map_err(|_| EmulatorError::protocol(format!("invalid integer {s:?}")))
            }
        }
        Value::Null => Ok(default),
        _ => Ok(default),
    }
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Create a new private directory (0700 on Unix) with an unpredictable name.
pub fn create_private_temp_dir(prefix: &str) -> Result<PathBuf> {
    let base = std::env::temp_dir();
    for _ in 0..32 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let counter = TEMP_COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = base.join(format!(
            "{prefix}-{}-{:x}-{:x}",
            std::process::id(),
            nanos,
            counter
        ));
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        match builder.create(&dir) {
            Ok(()) => return Ok(dir),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err.into()),
        }
    }
    Err(EmulatorError::other(format!(
        "could not create private temporary directory with prefix {prefix}"
    )))
}
