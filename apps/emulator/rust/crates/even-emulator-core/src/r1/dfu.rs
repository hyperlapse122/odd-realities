//! Nordic Secure DFU protocol, init packet (.dat) codec and modeled DFU target.
//!
//! R1 DFU facts follow `knowledge/docs/protocols/firmware-ota.md` chapter 5:
//! - service 0000FE59-0000-1000-8000-00805F9B34FB
//! - control 8EC90001-..., packet 8EC90002-..., buttonless 8EC90003-...
//! - 20-byte packet slices; response [0x60][op][status][payload...], success 0x01
//! - opcodes CREATE 0x01, SET_PRN 0x02, CALC_CRC 0x03, EXECUTE 0x04,
//!   REQUEST_RECEIPT 0x05, SELECT 0x06
//! - standard CRC-32 (IEEE) over object bytes from 0.
//!
//! Firmware images are never bundled here; bytes are supplied at runtime.

use crate::crc::crc32_ieee_default;
use crate::errors::{EmulatorError, Result};
use crate::util::bytes_to_hex;
use serde_json::{Map, Value, json};

pub const DFU_SERVICE_UUID: &str = "0000fe59-0000-1000-8000-00805f9b34fb";
pub const DFU_CONTROL_UUID: &str = "8ec90001-f315-4f60-9fb8-838830daea50";
pub const DFU_PACKET_UUID: &str = "8ec90002-f315-4f60-9fb8-838830daea50";
pub const DFU_BUTTONLESS_UUID: &str = "8ec90003-f315-4f60-9fb8-838830daea50";

pub const OP_CREATE: u8 = 0x01;
pub const OP_SET_PRN: u8 = 0x02;
pub const OP_CALC_CRC: u8 = 0x03;
pub const OP_EXECUTE: u8 = 0x04;
pub const OP_REQUEST_RECEIPT: u8 = 0x05;
pub const OP_SELECT: u8 = 0x06;
pub const RESPONSE_CODE: u8 = 0x60;

pub const OBJECT_TYPE_INIT: u8 = 0x01;
pub const OBJECT_TYPE_COMMAND: u8 = 0x01;
pub const OBJECT_TYPE_DATA: u8 = 0x02;
pub const OBJECT_TYPES: &[(&str, u8)] = &[("init", 1), ("command", 1), ("data", 2)];

pub const STATUS_SUCCESS: u8 = 0x01;
pub const STATUS_OP_NOT_SUPPORTED: u8 = 0x02;
pub const STATUS_INVALID_PARAMETER: u8 = 0x03;
pub const STATUS_INSUFFICIENT_RESOURCES: u8 = 0x04;
pub const STATUS_INTERNAL_ERROR: u8 = 0x05;
pub const STATUS_INVALID_OBJECT: u8 = 0x06;
pub const STATUS_UNSUPPORTED_TYPE: u8 = 0x07;
pub const STATUS_OPERATION_NOT_PERMITTED: u8 = 0x08;

pub const PACKET_SIZE: usize = 20;
pub const PRN_INTERVAL: u16 = 12;

fn proto(msg: impl Into<String>) -> EmulatorError {
    EmulatorError::Protocol(msg.into())
}

fn protocol_message(err: &EmulatorError) -> String {
    match err {
        EmulatorError::Protocol(msg) => msg.clone(),
        other => other.to_string(),
    }
}

// ---------------------------------------------------------------------------
// Secure DFU packet codec

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DfuResponse {
    pub op: u8,
    pub status: u8,
    pub payload: Vec<u8>,
}

impl DfuResponse {
    pub fn ok(&self) -> bool {
        self.status == STATUS_SUCCESS
    }
    pub fn to_dict(&self) -> Value {
        json!({
            "op": self.op,
            "status": self.status,
            "ok": self.ok(),
            "payload": bytes_to_hex(&self.payload),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SelectResult {
    pub max_size: u32,
    pub offset: u32,
    pub crc: u32,
}

impl SelectResult {
    pub fn to_dict(&self) -> Value {
        json!({
            "max_size": self.max_size,
            "offset": self.offset,
            "crc": self.crc,
        })
    }
}

pub fn encode_response(op: u8, status: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(3 + payload.len());
    out.push(RESPONSE_CODE);
    out.push(op);
    out.push(status);
    out.extend_from_slice(payload);
    out
}

pub fn parse_response(data: &[u8]) -> Option<DfuResponse> {
    if data.len() < 3 || data[0] != RESPONSE_CODE {
        return None;
    }
    Some(DfuResponse {
        op: data[1],
        status: data[2],
        payload: data[3..].to_vec(),
    })
}

pub fn encode_create(obj_type: u8, size: u32) -> Vec<u8> {
    let mut out = vec![OP_CREATE, obj_type];
    out.extend_from_slice(&size.to_le_bytes());
    out
}

pub fn encode_select(obj_type: u8) -> Vec<u8> {
    vec![OP_SELECT, obj_type]
}

pub fn encode_set_prn(interval: u16) -> Vec<u8> {
    let mut out = vec![OP_SET_PRN];
    out.extend_from_slice(&interval.to_le_bytes());
    out
}

pub fn encode_calc_crc() -> Vec<u8> {
    vec![OP_CALC_CRC]
}

pub fn encode_execute() -> Vec<u8> {
    vec![OP_EXECUTE]
}

pub fn encode_request_receipt() -> Vec<u8> {
    vec![OP_REQUEST_RECEIPT]
}

pub fn enter_bootloader_payload() -> Vec<u8> {
    vec![0x01]
}

fn u32le(data: &[u8], off: usize) -> u32 {
    if off + 4 > data.len() {
        return 0;
    }
    u32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
}

pub trait ResponseSource {
    fn to_dfu_response(&self) -> Option<DfuResponse>;
}

impl ResponseSource for DfuResponse {
    fn to_dfu_response(&self) -> Option<DfuResponse> {
        Some(self.clone())
    }
}

impl ResponseSource for [u8] {
    fn to_dfu_response(&self) -> Option<DfuResponse> {
        parse_response(self)
    }
}

impl ResponseSource for Vec<u8> {
    fn to_dfu_response(&self) -> Option<DfuResponse> {
        parse_response(self)
    }
}

pub fn parse_select_response<R: ResponseSource + ?Sized>(resp: &R) -> Option<SelectResult> {
    let resp = resp.to_dfu_response()?;
    if !resp.ok() || resp.op != OP_SELECT || resp.payload.len() < 12 {
        return None;
    }
    Some(SelectResult {
        max_size: u32le(&resp.payload, 0),
        offset: u32le(&resp.payload, 4),
        crc: u32le(&resp.payload, 8),
    })
}

pub fn parse_calc_crc_response<R: ResponseSource + ?Sized>(resp: &R) -> Option<(u32, u32)> {
    let resp = resp.to_dfu_response()?;
    if !resp.ok() || resp.op != OP_CALC_CRC || resp.payload.len() < 8 {
        return None;
    }
    Some((u32le(&resp.payload, 0), u32le(&resp.payload, 4)))
}

pub fn parse_receipt<R: ResponseSource + ?Sized>(resp: &R) -> Option<(u32, u32)> {
    let resp = resp.to_dfu_response()?;
    if !resp.ok() || resp.payload.len() < 8 {
        return None;
    }
    Some((u32le(&resp.payload, 0), u32le(&resp.payload, 4)))
}

pub fn dfu_crc32(data: &[u8], length: Option<usize>) -> u32 {
    let raw = match length {
        Some(len) => &data[..len.min(data.len())],
        None => data,
    };
    crc32_ieee_default(raw)
}

pub fn packets(data: &[u8], start: usize, end: Option<usize>, packet_size: usize) -> Vec<Vec<u8>> {
    if packet_size == 0 {
        return Vec::new();
    }
    let end = end.map(|e| e.min(data.len())).unwrap_or(data.len());
    let mut out = Vec::new();
    let mut off = start;
    while off < end {
        let stop = end.min(off + packet_size);
        out.push(data[off..stop].to_vec());
        off += packet_size;
    }
    out
}

pub fn packets_default(data: &[u8]) -> Vec<Vec<u8>> {
    packets(data, 0, None, PACKET_SIZE)
}

// ---------------------------------------------------------------------------
// Protobuf init packet (.dat) parser/builder

#[derive(Debug, Clone, PartialEq, Eq)]
enum FieldValue {
    Uint(u128),
    Bytes(Vec<u8>),
}

#[derive(Debug, Clone)]
struct ProtoField {
    field_no: u64,
    wire_type: u8,
    value: FieldValue,
}

fn read_varint(buf: &[u8], pos: usize) -> Result<(u128, usize)> {
    let mut value: u128 = 0;
    let mut pos = pos;
    for index in 0..19u32 {
        if pos >= buf.len() {
            return Err(proto("truncated protobuf varint"));
        }
        let b = buf[pos];
        pos += 1;
        let low = (b & 0x7F) as u128;
        if index == 18 && low > 1 {
            return Err(proto("protobuf varint overflow"));
        }
        value |= low << (7 * index);
        if b & 0x80 == 0 {
            return Ok((value, pos));
        }
    }
    Err(proto("protobuf varint too long"))
}

fn write_varint(mut value: u64) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let b = (value & 0x7F) as u8;
        value >>= 7;
        if value != 0 {
            out.push(b | 0x80);
        } else {
            out.push(b);
            return out;
        }
    }
}

fn write_key(field_no: u64, wire_type: u8) -> Vec<u8> {
    write_varint((field_no << 3) | (wire_type as u64))
}

fn write_bytes_field(field_no: u64, data: &[u8]) -> Vec<u8> {
    let mut out = write_key(field_no, 2);
    out.extend_from_slice(&write_varint(data.len() as u64));
    out.extend_from_slice(data);
    out
}

fn write_uint_field(field_no: u64, value: i64) -> Vec<u8> {
    let mut out = write_key(field_no, 0);
    out.extend_from_slice(&write_varint(value as u64));
    out
}

fn parse_fields(buf: &[u8]) -> Result<Vec<ProtoField>> {
    let mut pos = 0usize;
    let mut fields = Vec::new();
    while pos < buf.len() {
        let (key, next) = read_varint(buf, pos)?;
        pos = next;
        let field_no = (key >> 3) as u64;
        let wire_type = (key & 0x07) as u8;
        if field_no == 0 {
            return Err(proto("invalid protobuf field number 0"));
        }
        let value = match wire_type {
            0 => {
                let (v, next) = read_varint(buf, pos)?;
                pos = next;
                FieldValue::Uint(v)
            }
            1 => {
                if buf.len() - pos < 8 {
                    return Err(proto("truncated fixed64"));
                }
                let v = buf[pos..pos + 8].to_vec();
                pos += 8;
                FieldValue::Bytes(v)
            }
            2 => {
                let (length, next) = read_varint(buf, pos)?;
                pos = next;
                let length = usize::try_from(length)
                    .map_err(|_| proto("length-delimited field too large"))?;
                if length > buf.len() - pos {
                    return Err(proto("truncated length-delimited field"));
                }
                let v = buf[pos..pos + length].to_vec();
                pos += length;
                FieldValue::Bytes(v)
            }
            5 => {
                if buf.len() - pos < 4 {
                    return Err(proto("truncated fixed32"));
                }
                let v = buf[pos..pos + 4].to_vec();
                pos += 4;
                FieldValue::Bytes(v)
            }
            other => {
                return Err(proto(format!("unsupported protobuf wire type {other}")));
            }
        };
        fields.push(ProtoField {
            field_no,
            wire_type,
            value,
        });
    }
    Ok(fields)
}

fn field_bytes(fields: &[ProtoField], field_no: u64) -> Option<Vec<u8>> {
    for f in fields {
        if f.field_no == field_no && f.wire_type == 2 {
            if let FieldValue::Bytes(v) = &f.value {
                return Some(v.clone());
            }
        }
    }
    None
}

fn field_varint(fields: &[ProtoField], field_no: u64, default: Option<i64>) -> Option<i64> {
    for f in fields {
        if f.field_no == field_no && f.wire_type == 0 {
            if let FieldValue::Uint(v) = f.value {
                return Some(v as i64);
            }
        }
    }
    default
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InitPacket {
    pub application_version: i64,
    pub hardware_version: i64,
    pub softdevice_firmware_ids: Vec<i64>,
    pub firmware_size: i64,
    pub fw_hash: Vec<u8>,
    pub hash_type: Option<i64>,
    pub signature: Vec<u8>,
    pub signed: bool,
    pub packet_type: Option<i64>,
    pub signature_type: Option<i64>,
    pub boot_validation_types: Vec<i64>,
    pub raw_size: usize,
}

impl InitPacket {
    pub fn to_dict(&self) -> Value {
        json!({
            "application_version": self.application_version,
            "hardware_version": self.hardware_version,
            "softdevice_firmware_ids": self.softdevice_firmware_ids,
            "firmware_size": self.firmware_size,
            "fw_hash": bytes_to_hex(&self.fw_hash),
            "hash_type": self.hash_type,
            "signature": bytes_to_hex(&self.signature),
            "signed": self.signed,
            "packet_type": self.packet_type,
            "signature_type": self.signature_type,
            "boot_validation_types": self.boot_validation_types,
            "raw_size": self.raw_size,
        })
    }
}

fn parse_packed_varints(buf: &[u8]) -> Result<Vec<i64>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < buf.len() {
        let (v, next) = read_varint(buf, pos)?;
        pos = next;
        out.push(v as i64);
    }
    Ok(out)
}

/// Parse an R1 Nordic Secure DFU protobuf init packet (application.dat).
pub fn parse_init_packet(data: &[u8]) -> Result<InitPacket> {
    let buf = data;
    if buf.is_empty() {
        return Err(proto("empty init packet"));
    }
    let outer = parse_fields(buf)?;
    // The .dat container wraps a signed packet in field 2; that packet holds
    // field 1 = command message, field 2 = 0, field 3 = signature.
    let wrapper_msg = field_bytes(&outer, 2);
    let (wrapper_fields, wrapper_msg) = match wrapper_msg {
        None => {
            // Tolerate a bare signed packet or command message without the wrapper.
            if field_bytes(&outer, 1).is_some() {
                (outer.clone(), buf.to_vec())
            } else {
                return Err(proto("init packet missing field 2 wrapper"));
            }
        }
        Some(msg) => {
            let fields = parse_fields(&msg)?;
            (fields, msg)
        }
    };
    let command_msg = field_bytes(&wrapper_fields, 1).unwrap_or_else(|| wrapper_msg.clone());
    let command_fields = parse_fields(&command_msg)?;
    let packet_type = field_varint(&command_fields, 1, None);
    let init_msg = field_bytes(&command_fields, 2).unwrap_or_else(|| command_msg.clone());
    let init_fields = parse_fields(&init_msg)?;

    let app_version = field_varint(&init_fields, 1, None);
    let hw_version = field_varint(&init_fields, 2, None);
    let (Some(app_version), Some(hw_version)) = (app_version, hw_version) else {
        return Err(proto(
            "init command missing applicationVersion/hardwareVersion",
        ));
    };

    let mut sd_ids: Vec<i64> = Vec::new();
    for f in &init_fields {
        if f.field_no == 3 {
            if f.wire_type == 2 {
                if let FieldValue::Bytes(v) = &f.value {
                    sd_ids.extend(parse_packed_varints(v)?);
                }
            } else if f.wire_type == 0 {
                if let FieldValue::Uint(v) = f.value {
                    sd_ids.push(v as i64);
                }
            }
        }
    }
    let firmware_size = field_varint(&init_fields, 7, Some(0)).unwrap_or(0);
    let mut hash_type = None;
    let mut fw_hash = Vec::new();
    if let Some(hash_msg) = field_bytes(&init_fields, 8) {
        let hash_fields = parse_fields(&hash_msg)?;
        hash_type = field_varint(&hash_fields, 1, None);
        fw_hash = field_bytes(&hash_fields, 2).unwrap_or_default();
    }
    let mut boot_validation_types = Vec::new();
    for field in &init_fields {
        if field.field_no == 10
            && field.wire_type == 2
            && let FieldValue::Bytes(data) = &field.value
            && let Some(kind) = field_varint(&parse_fields(data)?, 1, None)
        {
            boot_validation_types.push(kind);
        }
    }
    let signature_type = field_varint(&wrapper_fields, 2, None);
    let signature = field_bytes(&wrapper_fields, 3)
        .or_else(|| field_bytes(&outer, 3))
        .unwrap_or_default();
    let signed = !signature.is_empty();
    Ok(InitPacket {
        application_version: app_version,
        hardware_version: hw_version,
        softdevice_firmware_ids: sd_ids,
        firmware_size,
        fw_hash,
        hash_type,
        signature,
        signed,
        packet_type,
        signature_type,
        boot_validation_types,
        raw_size: buf.len(),
    })
}

#[derive(Debug, Clone)]
pub struct InitPacketConfig {
    pub application_version: i64,
    pub hardware_version: i64,
    pub softdevice_firmware_ids: Vec<i64>,
    pub firmware_size: i64,
    pub fw_hash: Option<Vec<u8>>,
    pub hash_type: i64,
    pub signature: Option<Vec<u8>>,
    pub signed: Option<bool>,
    pub packet_type: i64,
    pub signature_type: i64,
    pub include_layout_defaults: bool,
}

impl Default for InitPacketConfig {
    fn default() -> Self {
        Self {
            application_version: 3,
            hardware_version: 52,
            softdevice_firmware_ids: vec![256],
            firmware_size: 0,
            fw_hash: Some(vec![0; 32]),
            hash_type: 3,
            signature: Some(vec![0; 64]),
            signed: None,
            packet_type: 1,
            signature_type: 0,
            include_layout_defaults: true,
        }
    }
}

/// Build a synthetic protobuf .dat init packet matching the parsed layout.
pub fn build_init_packet(cfg: &InitPacketConfig) -> Vec<u8> {
    let mut init = Vec::new();
    init.extend_from_slice(&write_uint_field(1, cfg.application_version));
    init.extend_from_slice(&write_uint_field(2, cfg.hardware_version));
    let mut packed_sd = Vec::new();
    for id in &cfg.softdevice_firmware_ids {
        packed_sd.extend_from_slice(&write_varint(*id as u64));
    }
    if !packed_sd.is_empty() || cfg.include_layout_defaults {
        init.extend_from_slice(&write_bytes_field(3, &packed_sd));
    }
    if cfg.include_layout_defaults {
        for fn_no in [4u64, 5, 6] {
            init.extend_from_slice(&write_uint_field(fn_no, 0));
        }
    }
    if cfg.firmware_size != 0 || cfg.include_layout_defaults {
        init.extend_from_slice(&write_uint_field(7, cfg.firmware_size));
    }
    if let Some(fw_hash) = &cfg.fw_hash {
        if !fw_hash.is_empty() || cfg.include_layout_defaults {
            let mut hash_msg = write_uint_field(1, cfg.hash_type);
            hash_msg.extend_from_slice(&write_bytes_field(2, fw_hash));
            init.extend_from_slice(&write_bytes_field(8, &hash_msg));
        }
    }
    if cfg.include_layout_defaults {
        init.extend_from_slice(&write_uint_field(9, 0));
        let mut sig_cfg = write_uint_field(1, 1);
        sig_cfg.extend_from_slice(&write_bytes_field(2, &[]));
        init.extend_from_slice(&write_bytes_field(10, &sig_cfg));
    }
    let mut command = write_uint_field(1, cfg.packet_type);
    command.extend_from_slice(&write_bytes_field(2, &init));
    let mut wrapper = write_bytes_field(1, &command);
    wrapper.extend_from_slice(&write_uint_field(2, cfg.signature_type));
    let signed = cfg.signed.unwrap_or_else(|| cfg.signature.is_some());
    if signed {
        if let Some(signature) = &cfg.signature {
            wrapper.extend_from_slice(&write_bytes_field(3, signature));
        }
    }
    write_bytes_field(2, &wrapper)
}

/// Return a list of validation errors (empty list means valid).
pub fn validate_init_packet(
    packet: &InitPacket,
    firmware: Option<&[u8]>,
    require_signed: bool,
    expected_application_version: Option<i64>,
    expected_hardware_version: Option<i64>,
) -> Vec<String> {
    let mut errors = Vec::new();
    if let Some(expected) = expected_application_version {
        if packet.application_version != expected {
            errors.push(format!(
                "applicationVersion mismatch: {} != {}",
                packet.application_version, expected
            ));
        }
    }
    if let Some(expected) = expected_hardware_version {
        if packet.hardware_version != expected {
            errors.push(format!(
                "hardwareVersion mismatch: {} != {}",
                packet.hardware_version, expected
            ));
        }
    }
    if packet.application_version < 0 {
        errors.push("negative applicationVersion".to_string());
    }
    if packet.hardware_version < 0 {
        errors.push("negative hardwareVersion".to_string());
    }
    if packet.softdevice_firmware_ids.iter().any(|v| *v < 0) {
        errors.push("negative softdevice firmware id".to_string());
    }
    if packet.firmware_size <= 0 {
        errors.push("firmware_size must be positive".to_string());
    }
    if require_signed && !packet.signed {
        errors.push("init packet is not signed".to_string());
    }
    if packet.signed && packet.signature.len() != 64 {
        errors.push(format!("signature length {} != 64", packet.signature.len()));
    }
    if let Some(fw) = firmware {
        use sha2::{Digest, Sha256};
        if packet.hash_type != Some(3) || packet.fw_hash.len() != 32 {
            errors.push("expected Nordic SHA-256 firmware hash".to_string());
        } else if !packet.fw_hash.iter().eq(Sha256::digest(fw).iter().rev()) {
            errors.push("init packet firmware hash mismatch".to_string());
        }
        if packet.firmware_size > 0 && fw.len() as i64 != packet.firmware_size {
            errors.push(format!(
                "firmware size mismatch: actual {} != init packet {}",
                fw.len(),
                packet.firmware_size
            ));
        }
    }
    errors
}

pub fn validate_init_packet_bytes(
    data: &[u8],
    firmware: Option<&[u8]>,
    require_signed: bool,
    expected_application_version: Option<i64>,
    expected_hardware_version: Option<i64>,
) -> Vec<String> {
    let packet = match parse_init_packet(data) {
        Ok(p) => p,
        Err(err) => return vec![protocol_message(&err)],
    };
    validate_init_packet(
        &packet,
        firmware,
        require_signed,
        expected_application_version,
        expected_hardware_version,
    )
}

pub fn is_valid_init_packet(
    packet: &InitPacket,
    firmware: Option<&[u8]>,
    require_signed: bool,
    expected_application_version: Option<i64>,
    expected_hardware_version: Option<i64>,
) -> bool {
    validate_init_packet(
        packet,
        firmware,
        require_signed,
        expected_application_version,
        expected_hardware_version,
    )
    .is_empty()
}

pub fn is_valid_init_packet_bytes(
    data: &[u8],
    firmware: Option<&[u8]>,
    require_signed: bool,
    expected_application_version: Option<i64>,
    expected_hardware_version: Option<i64>,
) -> bool {
    validate_init_packet_bytes(
        data,
        firmware,
        require_signed,
        expected_application_version,
        expected_hardware_version,
    )
    .is_empty()
}

/// Inspect an init packet as the JSON dictionary used by CLI firmware inspect
/// (Python `InitPacket.to_dict()`).
pub fn inspect_init_packet(data: &[u8]) -> Result<Value> {
    Ok(parse_init_packet(data)?.to_dict())
}

// ---------------------------------------------------------------------------
// Modeled Secure DFU target state machine

/// Nordic Secure DFU bootloader-side state machine (deterministic).
///
/// Supports SELECT/CREATE/SET_PRN/packet writes/CALC_CRC/EXECUTE, PRN receipts,
/// init packet validation and firmware supplied at runtime.
#[derive(Debug, Clone)]
pub struct DfuTarget {
    pub max_size: i64,
    pub require_signed: bool,
    pub version: Option<String>,
    pub clock_ms: i64,
    pub firmware_expected: Option<Vec<u8>>,
    pub init_expected: Option<Vec<u8>>,
    pub prn: i64,
    pub last_type: Option<u8>,
    pub object_type: Option<u8>,
    pub object_declared_size: i64,
    pub object_data: Vec<u8>,
    pub packets_in_object: i64,
    pub committed_init: Vec<u8>,
    pub committed_firmware: Vec<u8>,
    pub init_packet: Option<InitPacket>,
    pub init_validated: bool,
    pub completed: bool,
    pub reboot_pending: bool,
    pub rebooted: bool,
    pub errors: Vec<String>,
    pub log: Vec<Value>,
}

impl Default for DfuTarget {
    fn default() -> Self {
        Self::new()
    }
}

impl DfuTarget {
    pub fn new() -> Self {
        let mut target = Self {
            max_size: 4096,
            require_signed: false,
            version: None,
            clock_ms: 0,
            firmware_expected: None,
            init_expected: None,
            prn: 0,
            last_type: None,
            object_type: None,
            object_declared_size: 0,
            object_data: Vec::new(),
            packets_in_object: 0,
            committed_init: Vec::new(),
            committed_firmware: Vec::new(),
            init_packet: None,
            init_validated: false,
            completed: false,
            reboot_pending: false,
            rebooted: false,
            errors: Vec::new(),
            log: Vec::new(),
        };
        target.reset();
        target
    }

    pub fn new_with(
        firmware: Option<Vec<u8>>,
        init_packet: Option<Vec<u8>>,
        max_size: i64,
        require_signed: bool,
        version: Option<String>,
        clock_ms: i64,
    ) -> Self {
        let mut target = Self {
            max_size,
            require_signed,
            version,
            clock_ms,
            firmware_expected: firmware,
            init_expected: init_packet,
            prn: 0,
            last_type: None,
            object_type: None,
            object_declared_size: 0,
            object_data: Vec::new(),
            packets_in_object: 0,
            committed_init: Vec::new(),
            committed_firmware: Vec::new(),
            init_packet: None,
            init_validated: false,
            completed: false,
            reboot_pending: false,
            rebooted: false,
            errors: Vec::new(),
            log: Vec::new(),
        };
        target.reset();
        target
    }

    pub fn reset(&mut self) {
        self.reset_with(true);
    }

    pub fn reset_with(&mut self, keep_expected: bool) {
        if !keep_expected {
            self.firmware_expected = None;
            self.init_expected = None;
        }
        self.prn = 0;
        self.last_type = None;
        self.object_type = None;
        self.object_declared_size = 0;
        self.object_data.clear();
        self.packets_in_object = 0;
        self.committed_init.clear();
        self.committed_firmware.clear();
        self.init_packet = None;
        self.init_validated = false;
        self.completed = false;
        self.reboot_pending = false;
        self.rebooted = false;
        self.errors.clear();
        self.log.clear();
    }

    pub fn set_expected_firmware(&mut self, firmware: Option<Vec<u8>>, version: Option<&str>) {
        self.firmware_expected = firmware;
        self.version = version.map(str::to_owned);
    }

    pub fn set_expected_init(&mut self, init_packet: Option<Vec<u8>>) {
        self.init_expected = init_packet;
    }

    pub fn expected_firmware_size(&self) -> Option<i64> {
        if let Some(pkt) = &self.init_packet {
            if pkt.firmware_size > 0 {
                return Some(pkt.firmware_size);
            }
        }
        self.firmware_expected.as_ref().map(|fw| fw.len() as i64)
    }

    fn log_event(&mut self, event: &str, data: Option<Map<String, Value>>) {
        let mut obj = Map::new();
        obj.insert("event".to_string(), Value::String(event.to_string()));
        if let Some(map) = data {
            for (k, v) in map {
                obj.insert(k, v);
            }
        }
        self.log.push(Value::Object(obj));
    }

    fn prefix_for_type(&self, obj_type: u8) -> Vec<u8> {
        let base = if obj_type == OBJECT_TYPE_INIT {
            &self.committed_init
        } else {
            &self.committed_firmware
        };
        let mut out = base.clone();
        if self.object_type == Some(obj_type) {
            out.extend_from_slice(&self.object_data);
        }
        out
    }

    fn crc_for(&self, obj_type: u8) -> (i64, u32) {
        let prefix = self.prefix_for_type(obj_type);
        (prefix.len() as i64, dfu_crc32(&prefix, None))
    }

    fn response(&mut self, op: u8, status: u8, payload: &[u8]) -> Vec<u8> {
        if status != STATUS_SUCCESS {
            self.errors.push(format!("{op}:{status}"));
        }
        let mut data = Map::new();
        data.insert("op".into(), json!(op));
        data.insert("status".into(), json!(status));
        data.insert("payload".into(), json!(bytes_to_hex(payload)));
        self.log_event("response", Some(data));
        encode_response(op, status, payload)
    }

    fn selected_type(&self) -> Option<u8> {
        self.object_type.or(self.last_type)
    }

    pub fn handle_control(&mut self, data: &[u8]) -> Vec<Vec<u8>> {
        let buf = data;
        if buf.is_empty() {
            return Vec::new();
        }
        let op = buf[0];
        match op {
            OP_SELECT => {
                let obj_type = if buf.len() >= 2 { buf[1] } else { 0 };
                if obj_type != OBJECT_TYPE_INIT && obj_type != OBJECT_TYPE_DATA {
                    return vec![self.response(OP_SELECT, STATUS_UNSUPPORTED_TYPE, &[])];
                }
                self.last_type = Some(obj_type);
                let (offset, crc) = self.crc_for(obj_type);
                let mut payload = Vec::new();
                payload.extend_from_slice(&(self.max_size as u32).to_le_bytes());
                payload.extend_from_slice(&(offset as u32).to_le_bytes());
                payload.extend_from_slice(&crc.to_le_bytes());
                vec![self.response(OP_SELECT, STATUS_SUCCESS, &payload)]
            }
            OP_CREATE => {
                if buf.len() < 6 {
                    return vec![self.response(OP_CREATE, STATUS_INVALID_PARAMETER, &[])];
                }
                let obj_type = buf[1];
                let size = u32le(buf, 2) as i64;
                if obj_type != OBJECT_TYPE_INIT && obj_type != OBJECT_TYPE_DATA {
                    return vec![self.response(OP_CREATE, STATUS_UNSUPPORTED_TYPE, &[])];
                }
                if size <= 0 || size > self.max_size {
                    return vec![self.response(OP_CREATE, STATUS_INVALID_PARAMETER, &[])];
                }
                if obj_type == OBJECT_TYPE_DATA && !self.init_validated {
                    return vec![self.response(OP_CREATE, STATUS_OPERATION_NOT_PERMITTED, &[])];
                }
                let expected = if obj_type == OBJECT_TYPE_DATA {
                    self.expected_firmware_size()
                } else {
                    None
                };
                if let Some(exp) = expected {
                    if self.committed_firmware.len() as i64 + size > exp {
                        return vec![self.response(OP_CREATE, STATUS_INVALID_PARAMETER, &[])];
                    }
                }
                self.last_type = Some(obj_type);
                self.object_type = Some(obj_type);
                self.object_declared_size = size;
                self.object_data.clear();
                self.packets_in_object = 0;
                let mut data = Map::new();
                data.insert("type".into(), json!(obj_type));
                data.insert("size".into(), json!(size));
                self.log_event("create", Some(data));
                vec![self.response(OP_CREATE, STATUS_SUCCESS, &[])]
            }
            OP_SET_PRN => {
                if buf.len() < 3 {
                    return vec![self.response(OP_SET_PRN, STATUS_INVALID_PARAMETER, &[])];
                }
                let interval = u16::from_le_bytes([buf[1], buf[2]]) as i64;
                self.prn = interval;
                self.packets_in_object = 0;
                let mut data = Map::new();
                data.insert("interval".into(), json!(interval));
                self.log_event("set_prn", Some(data));
                vec![self.response(OP_SET_PRN, STATUS_SUCCESS, &[])]
            }
            OP_CALC_CRC => {
                let Some(obj_type) = self.selected_type() else {
                    return vec![self.response(OP_CALC_CRC, STATUS_OPERATION_NOT_PERMITTED, &[])];
                };
                let (offset, crc) = self.crc_for(obj_type);
                let mut payload = Vec::new();
                payload.extend_from_slice(&(offset as u32).to_le_bytes());
                payload.extend_from_slice(&crc.to_le_bytes());
                let mut data = Map::new();
                data.insert("type".into(), json!(obj_type));
                data.insert("offset".into(), json!(offset));
                data.insert("crc".into(), json!(crc));
                self.log_event("calc_crc", Some(data));
                vec![self.response(OP_CALC_CRC, STATUS_SUCCESS, &payload)]
            }
            OP_REQUEST_RECEIPT => {
                let Some(obj_type) = self.selected_type() else {
                    return vec![self.response(
                        OP_REQUEST_RECEIPT,
                        STATUS_OPERATION_NOT_PERMITTED,
                        &[],
                    )];
                };
                let (offset, crc) = self.crc_for(obj_type);
                let mut payload = Vec::new();
                payload.extend_from_slice(&(offset as u32).to_le_bytes());
                payload.extend_from_slice(&crc.to_le_bytes());
                vec![self.response(OP_REQUEST_RECEIPT, STATUS_SUCCESS, &payload)]
            }
            OP_EXECUTE => self.handle_execute(),
            _ => vec![self.response(op, STATUS_OP_NOT_SUPPORTED, &[])],
        }
    }

    fn handle_execute(&mut self) -> Vec<Vec<u8>> {
        let Some(obj_type) = self.object_type else {
            // Idempotent EXECUTE for a completed object whose ACK was lost.
            if self.init_validated && self.completed {
                return vec![self.response(OP_EXECUTE, STATUS_SUCCESS, &[])];
            }
            if self.init_validated
                && self.last_type == Some(OBJECT_TYPE_INIT)
                && !self.committed_init.is_empty()
            {
                return vec![self.response(OP_EXECUTE, STATUS_SUCCESS, &[])];
            }
            return vec![self.response(OP_EXECUTE, STATUS_OPERATION_NOT_PERMITTED, &[])];
        };
        if self.object_data.len() as i64 != self.object_declared_size {
            return vec![self.response(OP_EXECUTE, STATUS_INVALID_OBJECT, &[])];
        }
        let data = self.object_data.clone();
        if obj_type == OBJECT_TYPE_INIT {
            if let Some(expected) = &self.init_expected {
                if &data != expected {
                    return vec![self.response(OP_EXECUTE, STATUS_INVALID_OBJECT, &[])];
                }
            }
            let packet = match parse_init_packet(&data) {
                Ok(pkt) => pkt,
                Err(err) => {
                    let mut info = Map::new();
                    info.insert("error".into(), json!(protocol_message(&err)));
                    self.log_event("init_parse_error", Some(info));
                    return vec![self.response(OP_EXECUTE, STATUS_INVALID_OBJECT, &[])];
                }
            };
            if self.require_signed && !packet.signed {
                let mut info = Map::new();
                info.insert("error".into(), json!("unsigned"));
                self.log_event("init_validation_error", Some(info));
                return vec![self.response(OP_EXECUTE, STATUS_INVALID_OBJECT, &[])];
            }
            if packet.signed && packet.signature.len() != 64 {
                return vec![self.response(OP_EXECUTE, STATUS_INVALID_OBJECT, &[])];
            }
            if let Some(fw) = &self.firmware_expected {
                if packet.firmware_size != fw.len() as i64 {
                    let mut info = Map::new();
                    info.insert("error".into(), json!("firmware size mismatch"));
                    self.log_event("init_validation_error", Some(info));
                    return vec![self.response(OP_EXECUTE, STATUS_INVALID_OBJECT, &[])];
                }
            }
            self.committed_init = data;
            let app_version = packet.application_version;
            self.init_packet = Some(packet);
            self.init_validated = true;
            self.object_type = None;
            self.object_data.clear();
            self.object_declared_size = 0;
            let mut info = Map::new();
            info.insert("application_version".into(), json!(app_version));
            self.log_event("init_executed", Some(info));
            return vec![self.response(OP_EXECUTE, STATUS_SUCCESS, &[])];
        }

        // Data object.
        if !self.init_validated {
            return vec![self.response(OP_EXECUTE, STATUS_OPERATION_NOT_PERMITTED, &[])];
        }
        let expected_size = self.expected_firmware_size();
        let new_len = self.committed_firmware.len() as i64 + data.len() as i64;
        if let Some(exp) = expected_size {
            if new_len > exp {
                return vec![self.response(OP_EXECUTE, STATUS_INVALID_OBJECT, &[])];
            }
        }
        self.committed_firmware.extend_from_slice(&data);
        self.object_type = None;
        self.object_data.clear();
        self.object_declared_size = 0;
        let mut info = Map::new();
        info.insert("total".into(), json!(self.committed_firmware.len()));
        self.log_event("data_executed", Some(info));
        let mut complete = false;
        if expected_size.is_none() {
            complete = true;
        } else if new_len == expected_size.unwrap() {
            if let Some(fw) = &self.firmware_expected {
                if self.committed_firmware != *fw {
                    self.errors.push("firmware content mismatch".to_string());
                    return vec![self.response(OP_EXECUTE, STATUS_INTERNAL_ERROR, &[])];
                }
            }
            complete = true;
        }
        if complete && !self.completed {
            self.completed = true;
            self.reboot_pending = true;
            // Both official init packets use application_version 3.
            let version = application_version(&self.committed_firmware)
                .map(str::to_owned)
                .or_else(|| self.version.clone());
            self.version = version.clone();
            let mut info = Map::new();
            info.insert(
                "version".into(),
                version.map(Value::String).unwrap_or(Value::Null),
            );
            info.insert("size".into(), json!(self.committed_firmware.len()));
            self.log_event("completed", Some(info));
        }
        vec![self.response(OP_EXECUTE, STATUS_SUCCESS, &[])]
    }

    pub fn handle_packet(&mut self, data: &[u8]) -> Vec<Vec<u8>> {
        let Some(obj_type) = self.object_type else {
            return Vec::new();
        };
        let remaining = self.object_declared_size - self.object_data.len() as i64;
        if remaining <= 0 || data.is_empty() {
            return Vec::new();
        }
        let take = data.len().min(remaining as usize);
        self.object_data.extend_from_slice(&data[..take]);
        self.packets_in_object += 1;
        let mut responses = Vec::new();
        if self.prn > 0 && self.packets_in_object % self.prn == 0 {
            let (offset, crc) = self.crc_for(obj_type);
            let mut payload = Vec::new();
            payload.extend_from_slice(&(offset as u32).to_le_bytes());
            payload.extend_from_slice(&crc.to_le_bytes());
            // PRN receipt uses op code 0x03 per firmware-ota.md chapter 5.
            responses.push(self.response(OP_CALC_CRC, STATUS_SUCCESS, &payload));
        }
        responses
    }

    pub fn progress(&self) -> f64 {
        let expected = self.expected_firmware_size();
        if self.init_packet.is_none() || !self.init_validated {
            let value = self.committed_init.len() as f64 * 0.05;
            return round_digits(value, 4);
        }
        match expected {
            None | Some(0) => {
                if self.completed {
                    1.0
                } else {
                    0.0
                }
            }
            Some(exp) => {
                let ratio = (self.committed_firmware.len() as f64 / exp as f64).min(1.0);
                round_digits(ratio, 6)
            }
        }
    }

    pub fn snapshot(&self) -> Value {
        let init_packet = self
            .init_packet
            .as_ref()
            .map(|p| p.to_dict())
            .unwrap_or(Value::Null);
        let firmware_crc32 = if self.committed_firmware.is_empty() {
            0u32
        } else {
            dfu_crc32(&self.committed_firmware, None)
        };
        json!({
            "active": !self.completed || self.reboot_pending,
            "prn": self.prn,
            "continue": self.init_validated,
            "object_type": self.object_type,
            "object_size": self.object_declared_size,
            "object_written": self.object_data.len(),
            "init_size": self.committed_init.len(),
            "init_validated": self.init_validated,
            "init_packet": init_packet,
            "firmware_offset": self.committed_firmware.len(),
            "firmware_size": self.expected_firmware_size(),
            "firmware_crc32": firmware_crc32,
            "progress": self.progress(),
            "completed": self.completed,
            "reboot_pending": self.reboot_pending,
            "rebooted": self.rebooted,
            "version": self.version,
            "errors": self.errors,
        })
    }
}

fn round_digits(value: f64, digits: i32) -> f64 {
    let factor = 10f64.powi(digits);
    (value * factor).round_ties_even() / factor
}

pub fn application_version(image: &[u8]) -> Option<&'static str> {
    match crate::g2::ota::sha256_hex(image).as_str() {
        "2cb544e05413dec300f1b6e490af722c7e68c9b308ba085dc6353b1344a7bc1c" => Some("2.5.0.0005"),
        "d3363ee5573ccd69204643229b06c0b6ecf7a0fd55f5dc8f4b2b5e0fc029d43c" => Some("2.5.1.0007"),
        _ => None,
    }
}
