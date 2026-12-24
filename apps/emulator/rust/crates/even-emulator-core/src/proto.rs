//! Schema-driven protobuf wire codec. The bundled schema covers a small verified subset.
//! An externally supplied schema can be selected for expanded interoperability tests.
//!
//! Binary (`bytes`) fields decode to a JSON array of byte values so values stay
//! unambiguous and round-trip through `encode_message`. Unknown fields are kept
//! under `_unknown` (their binary values are hex strings, matching the Python
//! implementation's JSON output).

use crate::errors::{EmulatorError, Result};
use crate::util::{json_bool, json_i64, json_u64, value_bytes};
use serde_json::{Map, Number, Value};
use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Debug, Clone)]
pub struct FieldDef {
    pub name: String,
    pub tag: u32,
    pub r#type: String,
    pub repeated: bool,
}

#[derive(Debug, Clone, Default)]
pub struct MessageDef {
    pub name: String,
    pub fields: Vec<FieldDef>,
    pub by_tag: HashMap<u32, usize>,
    pub by_name: HashMap<String, usize>,
}

impl MessageDef {
    pub fn field_by_tag(&self, tag: u32) -> Option<&FieldDef> {
        self.by_tag.get(&tag).map(|i| &self.fields[*i])
    }
    pub fn field_by_name(&self, name: &str) -> Option<&FieldDef> {
        self.by_name.get(name).map(|i| &self.fields[*i])
    }
}

#[derive(Debug, Default)]
pub struct Schema {
    pub messages: HashMap<String, MessageDef>,
    pub enums: HashMap<String, HashMap<i64, String>>,
}

impl Schema {
    pub fn parse() -> Result<Self> {
        let content = match std::env::var_os("ODD_EMULATOR_WIRE_SCHEMA") {
            Some(path) => std::fs::read_to_string(path)?,
            None => include_str!("wire-independent.json").to_owned(),
        };
        Self::from_json(&content)
    }

    pub fn from_json(content: &str) -> Result<Self> {
        #[derive(serde::Deserialize)]
        struct WireTable {
            messages: HashMap<String, Vec<(u32, String, String, bool)>>,
            enums: HashMap<String, HashMap<i64, String>>,
        }
        let WireTable {
            messages: raw,
            enums,
        } = serde_json::from_str(content)?;
        let mut messages = HashMap::new();
        for (class, entries) in raw {
            let fields = entries
                .into_iter()
                .map(|(tag, name, r#type, repeated)| FieldDef {
                    tag,
                    name,
                    r#type,
                    repeated,
                })
                .collect();
            let mut mdef = MessageDef {
                name: class.clone(),
                fields,
                by_tag: HashMap::new(),
                by_name: HashMap::new(),
            };
            for (i, f) in mdef.fields.iter().enumerate() {
                mdef.by_tag.insert(f.tag, i);
                mdef.by_name.insert(f.name.clone(), i);
            }
            messages.insert(class, mdef);
        }
        Ok(Self { messages, enums })
    }

    pub fn message(&self, name: &str) -> Option<&MessageDef> {
        self.messages.get(name)
    }

    pub fn enum_name(&self, r#enum: &str, value: i64) -> Option<&str> {
        self.enums
            .get(r#enum)
            .and_then(|m| m.get(&value))
            .map(|s| s.as_str())
    }

    pub fn enum_value(&self, r#enum: &str, name: &str) -> Option<i64> {
        self.enums
            .get(r#enum)
            .and_then(|m| m.iter().find(|(_, v)| v.as_str() == name).map(|(k, _)| *k))
    }
}

pub fn schema() -> &'static Schema {
    static SCHEMA: OnceLock<Schema> = OnceLock::new();
    SCHEMA.get_or_init(|| Schema::parse().expect("protobuf schema could not be loaded or parsed"))
}

fn varint_encode(mut n: u64, out: &mut Vec<u8>) {
    loop {
        let b = (n & 0x7f) as u8;
        n >>= 7;
        if n != 0 {
            out.push(b | 0x80);
        } else {
            out.push(b);
            return;
        }
    }
}

fn varint_decode(buf: &[u8], pos: &mut usize) -> Result<u64> {
    let mut val = 0u64;
    for index in 0..10u32 {
        if *pos >= buf.len() {
            return Err(EmulatorError::protocol("truncated varint"));
        }
        let b = buf[*pos];
        *pos += 1;
        let low = (b & 0x7f) as u64;
        if index == 9 && low > 1 {
            return Err(EmulatorError::protocol("varint overflow"));
        }
        val |= low << (7 * index);
        if b & 0x80 == 0 {
            return Ok(val);
        }
    }
    Err(EmulatorError::protocol("varint too long"))
}

fn scalar_kind(typ: &str, sch: &Schema) -> ScalarKind {
    if typ == "string" {
        return ScalarKind::String;
    }
    if typ == "bytes" || typ.starts_with("List<int") {
        return ScalarKind::Bytes;
    }
    if typ == "double" {
        return ScalarKind::Double;
    }
    if typ == "float" {
        return ScalarKind::Float;
    }
    if typ == "bool" {
        return ScalarKind::Bool;
    }
    if matches!(
        typ,
        "int" | "Int64" | "int64" | "uint32" | "sint32" | "uint64"
    ) {
        return ScalarKind::Int;
    }
    if sch.enums.contains_key(typ) {
        return ScalarKind::Enum(typ.to_string());
    }
    if sch.messages.contains_key(typ) {
        return ScalarKind::Message(typ.to_string());
    }
    // Unknown textual type: treat as generic discriminator from JSON shape.
    ScalarKind::Unknown
}

enum ScalarKind {
    String,
    Bytes,
    Double,
    Float,
    Bool,
    Int,
    Enum(String),
    Message(String),
    Unknown,
}

fn json_f64(value: &Value) -> f64 {
    value
        .as_f64()
        .or_else(|| value.as_str().and_then(|s| s.parse::<f64>().ok()))
        .unwrap_or(0.0)
}

fn encode_scalar(typ: &str, value: &Value, sch: &Schema) -> Result<Vec<u8>> {
    if value.is_null() {
        return Ok(Vec::new());
    }
    match scalar_kind(typ, sch) {
        ScalarKind::String => {
            let s = if let Value::String(s) = value {
                s.clone()
            } else {
                value.to_string()
            };
            let b = s.as_bytes();
            let mut out = Vec::new();
            varint_encode(b.len() as u64, &mut out);
            out.extend_from_slice(b);
            Ok(out)
        }
        ScalarKind::Bytes => {
            let b = value_bytes(value)?;
            let mut out = Vec::new();
            varint_encode(b.len() as u64, &mut out);
            out.extend_from_slice(&b);
            Ok(out)
        }
        ScalarKind::Double => Ok(json_f64(value).to_le_bytes().to_vec()),
        ScalarKind::Float => Ok((json_f64(value) as f32).to_le_bytes().to_vec()),
        ScalarKind::Bool => {
            let mut out = Vec::new();
            varint_encode(if json_bool(value, false) { 1 } else { 0 }, &mut out);
            Ok(out)
        }
        ScalarKind::Int | ScalarKind::Enum(_) => {
            let n = json_i64(value)
                .or_else(|| json_u64(value).map(|v| v as i64))
                .unwrap_or(0);
            let mut out = Vec::new();
            varint_encode(n as u64, &mut out);
            Ok(out)
        }
        ScalarKind::Message(typ_name) => {
            let b = match value {
                Value::String(s) if s.starts_with("hex:") || s.starts_with("b64:") => {
                    value_bytes(value)?
                }
                Value::Array(_) => value_bytes(value)?,
                Value::Object(_) => encode_message(value, Some(&typ_name), sch)?,
                other => {
                    return Err(EmulatorError::protocol(format!(
                        "message field expects object or bytes, got {other}"
                    )));
                }
            };
            let mut out = Vec::new();
            varint_encode(b.len() as u64, &mut out);
            out.extend_from_slice(&b);
            Ok(out)
        }
        ScalarKind::Unknown => match value {
            Value::Object(_) => encode_message(value, None, sch),
            Value::String(s) => encode_scalar("string", &Value::String(s.clone()), sch),
            Value::Array(items) => {
                let b: Vec<u8> = items
                    .iter()
                    .map(|v| json_i64(v).unwrap_or(0) as u8)
                    .collect();
                let mut out = Vec::new();
                varint_encode(b.len() as u64, &mut out);
                out.extend_from_slice(&b);
                Ok(out)
            }
            Value::Bool(_) => encode_scalar("int", value, sch),
            Value::Number(_) => encode_scalar("int", value, sch),
            Value::Null => Ok(Vec::new()),
        },
    }
}

fn guess_tag(name: &str) -> Result<u32> {
    Err(EmulatorError::protocol(format!(
        "numeric tag required for field {name:?} without schema message"
    )))
}

/// Encode a JSON object, keyed by field name or numeric tag. Explicit zeros are kept.
pub fn encode_message(value: &Value, message: Option<&str>, sch: &Schema) -> Result<Vec<u8>> {
    let Some(obj) = value.as_object() else {
        if value.is_null() {
            return Ok(Vec::new());
        }
        return Err(EmulatorError::protocol("encode_message expects an object"));
    };
    if let Some(name) = message {
        if sch.message(name).is_none() {
            return Err(EmulatorError::protocol(format!(
                "schema message unavailable: {name}"
            )));
        }
    }
    let mdef = message.and_then(|m| sch.message(m));
    struct Item<'a> {
        tag: u32,
        typ: String,
        repeated: bool,
        val: &'a Value,
    }
    let mut items: Vec<Item> = Vec::new();
    if let Some(mdef) = mdef {
        for (k, v) in obj {
            if v.is_null() {
                continue;
            }
            let fdef = if let Ok(tag_num) = k.parse::<u32>() {
                if let Some(f) = mdef.field_by_tag(tag_num) {
                    f.clone()
                } else {
                    FieldDef {
                        name: format!("field_{tag_num}"),
                        tag: tag_num,
                        r#type: "bytes".into(),
                        repeated: false,
                    }
                }
            } else if let Some(f) = mdef.field_by_name(k) {
                f.clone()
            } else {
                let tag = guess_tag(k)?;
                FieldDef {
                    name: k.clone(),
                    tag,
                    r#type: "bytes".into(),
                    repeated: false,
                }
            };
            items.push(Item {
                tag: fdef.tag,
                typ: fdef.r#type,
                repeated: fdef.repeated,
                val: v,
            });
        }
    } else {
        for (k, v) in obj {
            if v.is_null() {
                continue;
            }
            let tag = k.parse::<u32>().map_err(|_| {
                EmulatorError::protocol(format!("numeric tag required for key {k:?}"))
            })?;
            let typ = infer_type(v);
            items.push(Item {
                tag,
                typ: typ.to_string(),
                repeated: false,
                val: v,
            });
        }
    }
    items.sort_by_key(|i| i.tag);
    let mut out = Vec::new();
    for item in items {
        let values: Vec<&Value> = if item.repeated {
            match item.val {
                Value::Array(arr) => arr.iter().collect(),
                other => vec![other],
            }
        } else {
            vec![item.val]
        };
        for value in values {
            if value.is_null() {
                continue;
            }
            let body = encode_scalar(&item.typ, value, sch)?;
            let kind = scalar_kind(&item.typ, sch);
            let is_length_delimited = match &kind {
                ScalarKind::String | ScalarKind::Bytes | ScalarKind::Message(_) => true,
                ScalarKind::Enum(typ) => {
                    // Python's odd condition encodes enums as varint unless they are also messages.
                    !sch.messages.contains_key(typ)
                }
                ScalarKind::Unknown => matches!(value, Value::Object(_) | Value::Array(_)),
                _ => false,
            };
            let wire = match kind {
                ScalarKind::Double => 1u64,
                ScalarKind::Float => 5u64,
                ScalarKind::Enum(_) | ScalarKind::Int | ScalarKind::Bool => 0u64,
                ScalarKind::String | ScalarKind::Bytes | ScalarKind::Message(_) => 2u64,
                ScalarKind::Unknown => {
                    if is_length_delimited {
                        2
                    } else {
                        0
                    }
                }
            };
            varint_encode(((item.tag as u64) << 3) | wire, &mut out);
            // Enum varints must not include the length prefix produced by encode_scalar wrapper.
            if matches!(kind, ScalarKind::Enum(_)) && !sch.messages.contains_key(&item.typ) {
                let n = json_i64(value).unwrap_or(0);
                varint_encode(n as u64, &mut out);
            } else {
                out.extend_from_slice(&body);
            }
        }
    }
    Ok(out)
}

fn infer_type(v: &Value) -> &'static str {
    match v {
        Value::Bool(_) => "bool",
        Value::Number(n) if n.is_f64() => "double",
        Value::Number(_) => "int",
        Value::String(_) => "string",
        Value::Array(_) => "bytes",
        _ => "bytes",
    }
}

/// Decode protobuf bytes. Keys are schema field names when message is known, tags otherwise.
pub fn decode_message(
    data: &[u8],
    message: Option<&str>,
    sch: &Schema,
    preserve_unknown: bool,
) -> Result<Value> {
    if let Some(name) = message {
        if sch.message(name).is_none() {
            return Err(EmulatorError::protocol(format!(
                "schema message unavailable: {name}"
            )));
        }
    }
    let mdef = message.and_then(|m| sch.message(m));
    let mut result = Map::new();
    let mut unknown: Vec<Value> = Vec::new();
    let mut pos = 0usize;
    while pos < data.len() {
        let key = varint_decode(data, &mut pos)?;
        let tag = (key >> 3) as u32;
        let wire = (key & 7) as u8;
        let val: Vec<u8>;
        match wire {
            0 => {
                let v = varint_decode(data, &mut pos)?;
                val = v.to_le_bytes().to_vec();
            }
            1 => {
                if data.len() - pos < 8 {
                    return Err(EmulatorError::protocol("truncated fixed64"));
                }
                val = data[pos..pos + 8].to_vec();
                pos += 8;
            }
            2 => {
                let ln_u = varint_decode(data, &mut pos)?;
                let ln = usize::try_from(ln_u)
                    .map_err(|_| EmulatorError::protocol("length-delimited field too large"))?;
                if ln > data.len() - pos {
                    return Err(EmulatorError::protocol("truncated length-delimited field"));
                }
                val = data[pos..pos + ln].to_vec();
                pos += ln;
            }
            5 => {
                if data.len() - pos < 4 {
                    return Err(EmulatorError::protocol("truncated fixed32"));
                }
                val = data[pos..pos + 4].to_vec();
                pos += 4;
            }
            _ => {
                return Err(EmulatorError::protocol(format!(
                    "unsupported wire type {wire}"
                )));
            }
        }
        let fdef = mdef.and_then(|m| m.field_by_tag(tag));
        if fdef.is_none() && mdef.is_none() {
            let decoded = if wire == 0 {
                let mut arr = [0u8; 8];
                arr.copy_from_slice(&val[..8.min(val.len())]);
                Value::from(u64::from_le_bytes(arr))
            } else {
                Value::String(crate::util::bytes_to_hex(&val))
            };
            let key_str = tag.to_string();
            if let Some(prev) = result.get(&key_str).cloned() {
                if let Some(list) = result.get_mut(&key_str).and_then(|v| v.as_array_mut()) {
                    list.push(decoded);
                } else {
                    result.insert(key_str, Value::Array(vec![prev, decoded]));
                }
            } else {
                result.insert(key_str, decoded);
            }
            continue;
        }
        let Some(fdef) = fdef else {
            if preserve_unknown {
                let value = if wire == 0 {
                    let mut arr = [0u8; 8];
                    arr.copy_from_slice(&val[..8.min(val.len())]);
                    Value::from(u64::from_le_bytes(arr))
                } else {
                    Value::String(crate::util::bytes_to_hex(&val))
                };
                unknown.push(serde_json::json!({"tag": tag, "wire": wire, "value": value}));
            }
            continue;
        };
        let decoded = decode_value(fdef, wire, &val, sch)?;
        if fdef.repeated {
            match result.get_mut(&fdef.name).and_then(|v| v.as_array_mut()) {
                Some(arr) => arr.push(decoded),
                None => {
                    result.insert(fdef.name.clone(), Value::Array(vec![decoded]));
                }
            }
        } else {
            result.insert(fdef.name.clone(), decoded);
        }
    }
    if preserve_unknown && !unknown.is_empty() {
        result.insert("_unknown".into(), Value::Array(unknown));
    }
    Ok(Value::Object(result))
}

fn decode_value(fdef: &FieldDef, wire: u8, val: &[u8], sch: &Schema) -> Result<Value> {
    let typ = fdef.r#type.as_str();
    match scalar_kind(typ, sch) {
        ScalarKind::Double | ScalarKind::Float => {
            if wire == 1 && val.len() == 8 {
                let mut arr = [0u8; 8];
                arr.copy_from_slice(val);
                let f = f64::from_le_bytes(arr);
                Ok(Number::from_f64(f)
                    .map(Value::Number)
                    .unwrap_or(Value::Null))
            } else if wire == 5 && val.len() == 4 {
                let mut arr = [0u8; 4];
                arr.copy_from_slice(val);
                let f = f32::from_le_bytes(arr) as f64;
                Ok(Number::from_f64(f)
                    .map(Value::Number)
                    .unwrap_or(Value::Null))
            } else {
                Ok(Value::String(crate::util::bytes_to_hex(val)))
            }
        }
        ScalarKind::String => Ok(Value::String(String::from_utf8_lossy(val).into_owned())),
        ScalarKind::Bytes => Ok(Value::Array(val.iter().map(|b| Value::from(*b)).collect())),
        ScalarKind::Bool => Ok(Value::Bool(wire == 0 && u64_le(val) != 0)),
        ScalarKind::Message(typ_name) => {
            if wire == 2 {
                decode_message(val, Some(&typ_name), sch, true)
            } else {
                Ok(Value::String(crate::util::bytes_to_hex(val)))
            }
        }
        ScalarKind::Int => {
            if wire == 0 {
                Ok(Value::from(u64_le(val)))
            } else {
                Ok(Value::String(crate::util::bytes_to_hex(val)))
            }
        }
        ScalarKind::Enum(typ_name) => {
            let v = if wire == 0 { u64_le(val) as i64 } else { 0 };
            Ok(serde_json::json!({"value": v, "name": sch.enum_name(&typ_name, v)}))
        }
        ScalarKind::Unknown => Ok(Value::String(crate::util::bytes_to_hex(val))),
    }
}

fn u64_le(val: &[u8]) -> u64 {
    let mut arr = [0u8; 8];
    let n = val.len().min(8);
    arr[..n].copy_from_slice(&val[..n]);
    u64::from_le_bytes(arr)
}

/// Low-level encode: [(tag, kind, value)] where kind is varint|bytes|fixed64|fixed32.
pub fn encode_fields(fields: &[(u32, &str, Value)]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    for (tag, kind, value) in fields {
        match *kind {
            "varint" => {
                varint_encode((*tag as u64) << 3, &mut out);
                varint_encode(json_i64(value).unwrap_or(0) as u64, &mut out);
            }
            "bytes" => {
                let b = value_bytes(value)?;
                varint_encode(((*tag as u64) << 3) | 2, &mut out);
                varint_encode(b.len() as u64, &mut out);
                out.extend_from_slice(&b);
            }
            "fixed64" => {
                varint_encode(((*tag as u64) << 3) | 1, &mut out);
                let f = value.as_f64().unwrap_or(0.0);
                out.extend_from_slice(&f.to_le_bytes());
            }
            "fixed32" => {
                varint_encode(((*tag as u64) << 3) | 5, &mut out);
                let n = json_u64(value).unwrap_or(0) as u32;
                out.extend_from_slice(&n.to_le_bytes());
            }
            other => {
                return Err(EmulatorError::protocol(format!(
                    "unknown field kind {other}"
                )));
            }
        }
    }
    Ok(out)
}
