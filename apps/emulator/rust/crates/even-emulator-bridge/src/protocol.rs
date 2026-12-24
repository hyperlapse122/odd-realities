//! Client command parsing and server message encoding, matching
//! `parseClientMessage` and the server message shapes in `packages/protocol/src/transport`.

use crate::gatt::{self, Characteristic, MAX_MTU, MAX_WRITE_BYTES, MIN_MTU, PeerId};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Map, Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorCode {
    InvalidJson,
    InvalidMessage,
    InvalidRequestId,
    UnknownCommand,
    UnknownPeer,
    InvalidConnectionId,
    UnknownConnection,
    StaleConnection,
    ConnectionClosed,
    InvalidBase64,
    UnknownCharacteristic,
    CharacteristicNotAvailable,
    CharacteristicNotReadable,
    CharacteristicNotWritable,
    CharacteristicNotNotifiable,
    WriteTypeNotSupported,
    PayloadTooLarge,
    MtuExceeded,
    InvalidMtu,
    QueueOverflow,
    AttError,
    EmulatorError,
    InternalError,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidJson => "INVALID_JSON",
            Self::InvalidMessage => "INVALID_MESSAGE",
            Self::InvalidRequestId => "INVALID_REQUEST_ID",
            Self::UnknownCommand => "UNKNOWN_COMMAND",
            Self::UnknownPeer => "UNKNOWN_PEER",
            Self::InvalidConnectionId => "INVALID_CONNECTION_ID",
            Self::UnknownConnection => "UNKNOWN_CONNECTION",
            Self::StaleConnection => "STALE_CONNECTION",
            Self::ConnectionClosed => "CONNECTION_CLOSED",
            Self::InvalidBase64 => "INVALID_BASE64",
            Self::UnknownCharacteristic => "UNKNOWN_CHARACTERISTIC",
            Self::CharacteristicNotAvailable => "CHARACTERISTIC_NOT_AVAILABLE",
            Self::CharacteristicNotReadable => "CHARACTERISTIC_NOT_READABLE",
            Self::CharacteristicNotWritable => "CHARACTERISTIC_NOT_WRITABLE",
            Self::CharacteristicNotNotifiable => "CHARACTERISTIC_NOT_NOTIFIABLE",
            Self::WriteTypeNotSupported => "WRITE_TYPE_NOT_SUPPORTED",
            Self::PayloadTooLarge => "PAYLOAD_TOO_LARGE",
            Self::MtuExceeded => "MTU_EXCEEDED",
            Self::InvalidMtu => "INVALID_MTU",
            Self::QueueOverflow => "QUEUE_OVERFLOW",
            Self::AttError => "ATT_ERROR",
            Self::EmulatorError => "EMULATOR_ERROR",
            Self::InternalError => "INTERNAL_ERROR",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RequestId {
    Text(String),
    Number(u64),
}

impl RequestId {
    pub fn to_json(&self) -> Value {
        match self {
            Self::Text(text) => json!(text),
            Self::Number(number) => json!(number),
        }
    }
}

const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// A JSON number that JavaScript's `Number.isSafeInteger` accepts and that is not negative.
fn safe_non_negative_integer(value: &Value) -> Option<u64> {
    let number = value.as_number()?;
    if let Some(integer) = number.as_u64() {
        return (integer <= MAX_SAFE_INTEGER).then_some(integer);
    }
    let float = number.as_f64()?;
    (float.fract() == 0.0 && (0.0..=MAX_SAFE_INTEGER as f64).contains(&float))
        .then_some(float as u64)
}

fn parse_request_id(value: &Value) -> Option<RequestId> {
    if let Value::String(text) = value {
        let bytes = text.as_bytes();
        let valid = (1..=128).contains(&bytes.len())
            && bytes[0].is_ascii_alphanumeric()
            && bytes[1..]
                .iter()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'));
        return valid.then(|| RequestId::Text(text.clone()));
    }
    safe_non_negative_integer(value).map(RequestId::Number)
}

/// A connection id that matches `conn-<peer>-<generation>`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConnectionRef {
    pub id: String,
    pub peer: PeerId,
    pub generation: u32,
}

#[derive(Clone, Debug)]
pub enum Command {
    ScanStart,
    ScanStop,
    Connect {
        peer: PeerId,
    },
    Disconnect {
        connection: ConnectionRef,
    },
    Subscribe {
        connection: ConnectionRef,
        characteristic: &'static str,
        enable: bool,
    },
    Read {
        connection: ConnectionRef,
        characteristic: &'static str,
    },
    Write {
        connection: ConnectionRef,
        characteristic: &'static str,
        data: Vec<u8>,
        ota_frame_size: Option<usize>,
        with_response: bool,
    },
    RequestMtu {
        connection: ConnectionRef,
        mtu: u32,
    },
    /// Answered once the devices have run to `until_ms` on the bridge's clock.
    WaitClock {
        until_ms: i64,
    },
}

impl Command {
    pub fn name(&self) -> &'static str {
        match self {
            Self::ScanStart => "scan_start",
            Self::ScanStop => "scan_stop",
            Self::Connect { .. } => "connect",
            Self::Disconnect { .. } => "disconnect",
            Self::Subscribe { .. } => "subscribe",
            Self::Read { .. } => "read",
            Self::Write { .. } => "write",
            Self::RequestMtu { .. } => "request_mtu",
            Self::WaitClock { .. } => "wait_clock",
        }
    }

    pub fn connection(&self) -> Option<&ConnectionRef> {
        match self {
            Self::Disconnect { connection }
            | Self::Subscribe { connection, .. }
            | Self::Read { connection, .. }
            | Self::Write { connection, .. }
            | Self::RequestMtu { connection, .. } => Some(connection),
            Self::ScanStart | Self::ScanStop | Self::Connect { .. } | Self::WaitClock { .. } => {
                None
            }
        }
    }
}

#[derive(Clone, Debug)]
pub struct ClientCommand {
    pub request_id: RequestId,
    pub command: Command,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub code: ErrorCode,
    pub message: String,
    pub request_id: Option<RequestId>,
}

impl Failure {
    pub fn new(code: ErrorCode, message: impl Into<String>, request_id: Option<RequestId>) -> Self {
        Self {
            code,
            message: message.into(),
            request_id,
        }
    }
}

/// Canonical standard base64 with padding: decoding then re-encoding must give the input back.
pub fn decode_base64(text: &str) -> Option<Vec<u8>> {
    let bytes = STANDARD.decode(text).ok()?;
    (STANDARD.encode(&bytes) == text).then_some(bytes)
}

pub fn encode_base64(bytes: &[u8]) -> String {
    STANDARD.encode(bytes)
}

fn ota_block_frame_size(data: &[u8]) -> Option<usize> {
    use even_emulator_core::g2::ota;
    let sequence = *data.get(2)?;
    let control = ota::ota_control(ota::OP_BLOCK, &[], sequence).concat();
    let mut rest = data.strip_prefix(control.as_slice())?;
    let mut payload = Vec::new();
    while !rest.is_empty() {
        let len = usize::from(*rest.get(3)?);
        let end = ota::OTA_HEADER_SIZE + len;
        payload.extend_from_slice(rest.get(ota::OTA_HEADER_SIZE..end)?);
        if payload.len() > ota::OTA_BLOCK_BYTES + 2 {
            return None;
        }
        rest = &rest[end..];
    }
    if payload.len() <= 2 {
        return None;
    }
    payload.truncate(payload.len() - 2);
    let frames = ota::ota_block(&payload, sequence);
    if frames.concat() != data {
        return None;
    }
    frames.iter().map(Vec::len).max()
}

pub fn parse_client_text(text: &str) -> Result<ClientCommand, Failure> {
    let value: Value = serde_json::from_str(text)
        .map_err(|_| Failure::new(ErrorCode::InvalidJson, "message is not valid JSON", None))?;
    parse_client_message(&value)
}

pub fn parse_client_message(input: &Value) -> Result<ClientCommand, Failure> {
    let Value::Object(record) = input else {
        return Err(Failure::new(
            ErrorCode::InvalidMessage,
            "message must be a JSON object",
            None,
        ));
    };
    let raw_id = record
        .get("requestId")
        .or_else(|| record.get("id"))
        .unwrap_or(&Value::Null);
    let Some(request_id) = parse_request_id(raw_id) else {
        return Err(Failure::new(
            ErrorCode::InvalidRequestId,
            "requestId must be a non-empty identifier string or a non-negative safe integer",
            None,
        ));
    };
    let fail = |code, message: String| Failure::new(code, message, Some(request_id.clone()));
    let Some(kind) = record.get("type").and_then(Value::as_str) else {
        return Err(fail(
            ErrorCode::InvalidMessage,
            "message type must be a string".into(),
        ));
    };
    let command = match kind {
        "scan_start" => Command::ScanStart,
        "scan_stop" => Command::ScanStop,
        "connect" => {
            let peer = record
                .get("peer")
                .and_then(Value::as_str)
                .and_then(PeerId::parse);
            let Some(peer) = peer else {
                return Err(fail(
                    ErrorCode::UnknownPeer,
                    "peer must be g2_r, g2_l, or r1".into(),
                ));
            };
            Command::Connect { peer }
        }
        "disconnect" => Command::Disconnect {
            connection: connection_ref(record).map_err(|(code, message)| fail(code, message))?,
        },
        "subscribe" => {
            let connection =
                connection_ref(record).map_err(|(code, message)| fail(code, message))?;
            let characteristic =
                known_characteristic(record).map_err(|(code, message)| fail(code, message))?;
            if !characteristic.properties.notify {
                return Err(fail(
                    ErrorCode::CharacteristicNotNotifiable,
                    format!(
                        "characteristic {} does not support notifications",
                        characteristic.uuid
                    ),
                ));
            }
            let Some(enable) = record.get("enable").and_then(Value::as_bool) else {
                return Err(fail(
                    ErrorCode::InvalidMessage,
                    "enable must be a boolean".into(),
                ));
            };
            Command::Subscribe {
                connection,
                characteristic: characteristic.uuid,
                enable,
            }
        }
        "read" => {
            let connection =
                connection_ref(record).map_err(|(code, message)| fail(code, message))?;
            let characteristic =
                known_characteristic(record).map_err(|(code, message)| fail(code, message))?;
            Command::Read {
                connection,
                characteristic: characteristic.uuid,
            }
        }
        "write" => {
            let connection =
                connection_ref(record).map_err(|(code, message)| fail(code, message))?;
            let characteristic =
                known_characteristic(record).map_err(|(code, message)| fail(code, message))?;
            if !characteristic.properties.writable() {
                return Err(fail(
                    ErrorCode::CharacteristicNotWritable,
                    format!("characteristic {} is not writable", characteristic.uuid),
                ));
            }
            let Some(with_response) = record.get("withResponse").and_then(Value::as_bool) else {
                return Err(fail(
                    ErrorCode::InvalidMessage,
                    "withResponse must be a boolean".into(),
                ));
            };
            if !characteristic.properties.supports_write(with_response) {
                return Err(fail(
                    ErrorCode::WriteTypeNotSupported,
                    write_type_message(characteristic.uuid, with_response),
                ));
            }
            let Some(text) = record.get("data").and_then(Value::as_str) else {
                return Err(fail(
                    ErrorCode::InvalidBase64,
                    "data must be a base64 string".into(),
                ));
            };
            let Some(data) = decode_base64(text) else {
                return Err(fail(
                    ErrorCode::InvalidBase64,
                    "data is not valid canonical base64".into(),
                ));
            };
            let ota_frame_size = match record.get("otaBlock") {
                None => None,
                Some(Value::Bool(true))
                    if characteristic.uuid == gatt::uuid::G2_OTA_WRITE && !with_response =>
                {
                    Some(ota_block_frame_size(&data).ok_or_else(|| {
                        fail(ErrorCode::InvalidMessage, "invalid G2 OTA block".into())
                    })?)
                }
                _ => {
                    return Err(fail(
                        ErrorCode::InvalidMessage,
                        "invalid otaBlock write".into(),
                    ));
                }
            };
            if ota_frame_size.is_none() && data.len() > MAX_WRITE_BYTES {
                return Err(fail(
                    ErrorCode::PayloadTooLarge,
                    format!(
                        "write payload {} bytes exceeds maximum {MAX_WRITE_BYTES}",
                        data.len()
                    ),
                ));
            }
            Command::Write {
                connection,
                characteristic: characteristic.uuid,
                data,
                ota_frame_size,
                with_response,
            }
        }
        "request_mtu" => {
            let connection =
                connection_ref(record).map_err(|(code, message)| fail(code, message))?;
            let mtu = record
                .get("mtu")
                .and_then(safe_non_negative_integer)
                .filter(|mtu| (MIN_MTU as u64..=MAX_MTU as u64).contains(mtu));
            let Some(mtu) = mtu else {
                return Err(fail(
                    ErrorCode::InvalidMtu,
                    format!("mtu must be an integer in {MIN_MTU}..{MAX_MTU}"),
                ));
            };
            Command::RequestMtu {
                connection,
                mtu: mtu as u32,
            }
        }
        "wait_clock" => {
            let Some(until_ms) = record.get("untilMs").and_then(safe_non_negative_integer) else {
                return Err(fail(
                    ErrorCode::InvalidMessage,
                    "untilMs must be a non-negative integer".into(),
                ));
            };
            Command::WaitClock {
                until_ms: until_ms as i64,
            }
        }
        other => {
            return Err(fail(
                ErrorCode::UnknownCommand,
                format!("unknown command {other}"),
            ));
        }
    };
    Ok(ClientCommand {
        request_id,
        command,
    })
}

pub fn write_type_message(uuid: &str, with_response: bool) -> String {
    if with_response {
        format!("characteristic {uuid} does not support write with response")
    } else {
        format!("characteristic {uuid} does not support write without response")
    }
}

fn connection_ref(record: &Map<String, Value>) -> Result<ConnectionRef, (ErrorCode, String)> {
    record
        .get("connectionId")
        .and_then(Value::as_str)
        .and_then(|id| {
            gatt::parse_connection_id(id).map(|(peer, generation)| ConnectionRef {
                id: id.to_string(),
                peer,
                generation,
            })
        })
        .ok_or((
            ErrorCode::InvalidConnectionId,
            "connectionId is not a valid connection id".into(),
        ))
}

fn known_characteristic(
    record: &Map<String, Value>,
) -> Result<Characteristic, (ErrorCode, String)> {
    let Some(uuid) = record.get("characteristic").and_then(Value::as_str) else {
        return Err((
            ErrorCode::UnknownCharacteristic,
            "characteristic must be a GATT UUID string".into(),
        ));
    };
    gatt::find_characteristic(uuid).ok_or_else(|| {
        (
            ErrorCode::UnknownCharacteristic,
            format!("unknown characteristic {uuid}"),
        )
    })
}

pub fn error_message(request_id: Option<&RequestId>, code: ErrorCode, message: &str) -> Value {
    json!({
        "type": "error",
        "requestId": request_id.map_or(Value::Null, RequestId::to_json),
        "code": code.as_str(),
        "message": message,
    })
}

pub fn response(command: &str, request_id: &RequestId, result: Value) -> Value {
    json!({"type": "response", "command": command, "requestId": request_id.to_json(), "result": result})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(value: Value) -> ErrorCode {
        parse_client_message(&value).expect_err("should fail").code
    }

    #[test]
    fn request_ids_follow_the_contract() {
        assert!(
            parse_client_message(&json!({"type": "scan_start", "requestId": "scan-1"})).is_ok()
        );
        assert!(parse_client_message(&json!({"type": "scan_start", "id": 7})).is_ok());
        assert!(parse_client_message(&json!({"type": "scan_start", "requestId": 7.0})).is_ok());
        for bad in [
            json!(null),
            json!(""),
            json!(" has space"),
            json!("x".repeat(129)),
            json!(-1),
            json!(1.5),
        ] {
            assert_eq!(
                code(json!({"type": "scan_start", "requestId": bad})),
                ErrorCode::InvalidRequestId
            );
        }
        assert_eq!(
            code(json!({"type": "scan_start", "requestId": null, "id": 1})),
            ErrorCode::InvalidRequestId
        );
    }

    #[test]
    fn ota_batch_preserves_order_and_checks_every_frame() {
        use even_emulator_core::g2::ota;
        let mut frames = ota::ota_block(&[42; 4096], 255);
        let mut request = json!({"type":"write", "id":1, "connectionId":"conn-g2_r-1",
            "characteristic":gatt::uuid::G2_OTA_WRITE, "withResponse":false,
            "otaBlock":true, "data":encode_base64(&frames.concat())});
        assert!(parse_client_message(&request).is_ok());
        assert_eq!(ota_block_frame_size(&frames.concat()), Some(240));
        let mut plain = request.clone();
        plain.as_object_mut().unwrap().remove("otaBlock");
        assert_eq!(code(plain), ErrorCode::PayloadTooLarge);
        frames.swap(1, 2);
        request["data"] = json!(encode_base64(&frames.concat()));
        assert_eq!(code(request), ErrorCode::InvalidMessage);
        for len in [0, 4097] {
            assert_eq!(
                ota_block_frame_size(&ota::ota_block(&vec![0; len], 0).concat()),
                None
            );
        }
    }

    #[test]
    fn writes_are_checked_before_the_bridge_sees_them() {
        let conn = "conn-g2_r-1";
        assert_eq!(
            code(
                json!({"type": "write", "id": 1, "connectionId": conn, "characteristic": gatt::uuid::G2_CONTROL_WRITE, "data": "AQI=", "withResponse": true})
            ),
            ErrorCode::WriteTypeNotSupported
        );
        assert_eq!(
            code(
                json!({"type": "write", "id": 1, "connectionId": conn, "characteristic": gatt::uuid::G2_CONTROL_NOTIFY, "data": "AQI=", "withResponse": false})
            ),
            ErrorCode::CharacteristicNotWritable
        );
        assert_eq!(
            code(
                json!({"type": "write", "id": 1, "connectionId": conn, "characteristic": gatt::uuid::G2_CONTROL_WRITE, "data": "AQ=", "withResponse": false})
            ),
            ErrorCode::InvalidBase64
        );
        assert_eq!(
            code(json!({"type": "request_mtu", "id": 1, "connectionId": conn, "mtu": 518})),
            ErrorCode::InvalidMtu
        );
        assert_eq!(
            code(json!({"type": "nope", "id": 1})),
            ErrorCode::UnknownCommand
        );
    }

    #[test]
    fn base64_must_be_canonical() {
        assert_eq!(decode_base64("AQI="), Some(vec![1, 2]));
        assert_eq!(decode_base64(""), Some(vec![]));
        for bad in [
            "A", "AA", "AAA", "!!!!", "QQ=A", "AAAA===", "AB==", "AQ=", "A===", "====",
        ] {
            assert_eq!(decode_base64(bad), None, "{bad}");
        }
    }
}
