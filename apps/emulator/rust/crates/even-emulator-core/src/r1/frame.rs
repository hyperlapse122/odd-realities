//! Even R1 v2 frame codec, command mapping and legacy 15-byte fallback.
//!
//! Wire facts follow `knowledge/docs/protocols/communication.md` section 4 and
//! `knowledge/docs/firmware/r1-protocol-handlers.md`:
//!
//! - outer transfer: `[0x00][crc32 4][model 12B + payload]`
//!   - app variant: IEEE CRC-32 over the model, big-endian
//!   - firmware variant: custom CRC-32C (MSB-first poly 0x1EDC6F41, init 0),
//!     little-endian
//! - model: `[0x64][moduleWire][0x64][serial u16 LE][status][cmdWire][subWire]`
//!   `[length u16 LE = 12 + payload][crc16 u16 LE] + payload`
//!   - CRC-16/IBM reflected poly 0xA001, init 0xFFFF, CRC field zeroed during
//!     calculation.
//!
//! JSON representation note: frame and health JSON dictionaries that contain
//! byte payloads use lowercase hex strings in explicit `*_hex` fields (and
//! `payload` is a hex string in `decode_frame`'s JSON summary). Raw payloads
//! passed to and returned by Rust functions remain `Vec<u8>`.

use crate::crc::{crc16_modbus, crc32_ieee_default, crc32c_default};
use crate::errors::{EmulatorError, Result};
use crate::util::{bytes_to_hex, json_i64};
use serde_json::{Value, json};
use std::sync::LazyLock;

pub const FRAME_MARKER: u8 = 0x00;
pub const VERSION: u8 = 0x64;
pub const HEADER_SIZE: usize = 12;
pub const OUTER_SIZE: usize = 5;
pub const LEGACY_HEADER_SIZE: usize = 15;
pub const VARIANTS: [&str; 2] = ["firmware", "app"];

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Module {
    System = 0,
    Health = 1,
    Sport = 2,
    Testable = 3,
}

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cmd {
    System = 0,
    HeartRate = 1,
    Spo2 = 2,
    Temperature = 3,
    Hrv = 4,
    Activity = 5,
    Sleep = 6,
    SportRunCtrl = 7,
    SportRunData = 8,
    Vivo = 9,
    SportState = 10,
    HealthSetting = 11,
}

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SubCmd {
    DeviceStatus = 0,
    DeviceInfo = 1,
    WearStatus = 2,
    UserInfo = 3,
    SystemTime = 4,
    TouchStatus = 5,
    TouchSwitch = 6,
    PairAuth = 7,
    OtaStart = 8,
    AdvStart = 9,
    GetAlgoKeyStatus = 10,
    SetAlgoKey = 11,
    HealthSettingsStatus = 12,
    SystemSettingsStatus = 13,
    DeviceSn = 14,
    NvRecover = 15,
    PowerControl = 16,
    PairDelete = 17,
    PacketAck = 18,
    HeartbeatPack = 19,
    RingGlassesHeartbeatPack = 20,
    RingGlassesShakeHands = 21,
    RemoveRingNotify = 22,
    DeleteRingInfo = 23,
    Daily = 24,
    Point = 25,
    AllDayActivity = 26,
    Measure = 27,
    ForceAwake = 28,
    SleepReportReady = 29,
    ReportEnable = 30,
    SportRunStart = 31,
    SportRunStop = 32,
    SportRunData = 33,
    SportState = 34,
    VivoState = 35,
    HrvTestOpen = 36,
    HeartRateTestOpen = 37,
    HeartRateTestClose = 38,
    Spo2TestOpen = 39,
    VivoTestOpen = 40,
    HeartbeatV2 = 41,
    ReportTime = 42,
}

pub const SUB_NAMES: &[(u8, &str)] = &[
    (0, "deviceStatus"),
    (1, "deviceInfo"),
    (2, "wearStatus"),
    (3, "userInfo"),
    (4, "systemTime"),
    (5, "touchStatus"),
    (6, "touchSwitch"),
    (7, "pairAuth"),
    (8, "otaStart"),
    (9, "advStart"),
    (10, "getAlgoKeyStatus"),
    (11, "setAlgoKey"),
    (12, "healthSettingsStatus"),
    (13, "systemSettingsStatus"),
    (14, "deviceSn"),
    (15, "nvRecover"),
    (16, "powerControl"),
    (17, "pairDelete"),
    (18, "packetAck"),
    (19, "heartbeatPack"),
    (20, "ringGlassesHeartbeatPack"),
    (21, "ringGlassesShakeHands"),
    (22, "removeRingNotify"),
    (23, "deleteRingInfo"),
    (24, "daily"),
    (25, "point"),
    (26, "allDayActivity"),
    (27, "measure"),
    (28, "forceAwake"),
    (29, "sleepReportReady"),
    (30, "reportEnable"),
    (31, "sportRunStart"),
    (32, "sportRunStop"),
    (33, "sportRunData"),
    (34, "sportState"),
    (35, "vivoState"),
    (36, "hrvTestOpen"),
    (37, "heartRateTestOpen"),
    (38, "heartRateTestClose"),
    (39, "spo2TestOpen"),
    (40, "vivoTestOpen"),
    (41, "heartbeatV2"),
    (42, "reportTime"),
];

/// Ordinal -> wire mappings from gomore.md section 1 / `BleRing1SubCmd.subCmd()`.
pub const MODULE_WIRE_TABLE: &[(i64, u8)] = &[(0, 1), (1, 2), (2, 3)];

pub fn module_wire(module_ordinal: i64) -> u8 {
    match module_ordinal {
        0 => 1,
        1 => 2,
        2 => 3,
        _ => 127,
    }
}

pub fn cmd_wire(cmd_ordinal: i64) -> u8 {
    match cmd_ordinal {
        0..=8 => cmd_ordinal as u8,
        9 => 8,
        10 => 9,
        11 => 127,
        _ => 127,
    }
}

/// Wire sub-command table keyed by (cmd ordinal, sub ordinal) -> wire sub.
pub const SUB_WIRE_TABLE: &[(i64, &[(i64, u8)])] = &[
    (
        0,
        &[
            (0, 1),
            (1, 2),
            (2, 3),
            (3, 4),
            (4, 5),
            (5, 6),
            (6, 7),
            (7, 8),
            (8, 9),
            (9, 10),
            (10, 11),
            (11, 12),
            (12, 14),
            (13, 15),
            (14, 16),
            (15, 17),
            (16, 18),
            (17, 19),
            (18, 126),
            (19, 127),
            (20, 128),
            (21, 129),
            (22, 130),
            (23, 132),
            (41, 133),
            (42, 134),
        ],
    ),
    (1, &[(24, 1), (25, 2), (27, 3), (37, 4), (38, 5)]),
    (2, &[(24, 1), (25, 2), (27, 3), (39, 4)]),
    (3, &[(24, 1), (25, 2), (27, 3)]),
    (4, &[(24, 1), (25, 2), (27, 3), (36, 4)]),
    (5, &[(24, 1), (26, 2)]),
    (6, &[(24, 1), (28, 2), (29, 3)]),
    (7, &[(31, 0), (32, 1)]),
    (8, &[(33, 0)]),
    (9, &[(35, 1), (40, 2)]),
    (10, &[(34, 0)]),
];

fn sub_table_for(cmd_ordinal: i64) -> &'static [(i64, u8)] {
    SUB_WIRE_TABLE
        .iter()
        .find(|(cmd, _)| *cmd == cmd_ordinal)
        .map(|(_, table)| *table)
        .unwrap_or(&[])
}

pub fn sub_wire(cmd_ordinal: i64, sub_ordinal: i64) -> Option<u8> {
    sub_table_for(cmd_ordinal)
        .iter()
        .find(|(sub, _)| *sub == sub_ordinal)
        .map(|(_, wire)| *wire)
}

pub fn sub_ordinal(cmd_ordinal: i64, wire_sub: i64) -> Option<i64> {
    sub_table_for(cmd_ordinal)
        .iter()
        .find(|(_, wire)| *wire as i64 == wire_sub)
        .map(|(ordinal, _)| *ordinal)
}

pub fn sub_name(cmd_ordinal: i64, wire_sub: i64) -> String {
    if let Some(ordinal) = sub_ordinal(cmd_ordinal, wire_sub) {
        if let Some((_, name)) = SUB_NAMES.iter().find(|(o, _)| *o as i64 == ordinal) {
            return (*name).to_string();
        }
    }
    format!("sub#{wire_sub}")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandSpec {
    pub name: String,
    pub module: i64,
    pub cmd: i64,
    pub sub: i64,
    pub module_wire: u8,
    pub cmd_wire: u8,
    pub sub_wire: u8,
}

impl CommandSpec {
    pub fn to_dict(&self) -> Value {
        json!({
            "name": self.name,
            "module": self.module,
            "cmd": self.cmd,
            "sub": self.sub,
            "module_wire": self.module_wire,
            "cmd_wire": self.cmd_wire,
            "sub_wire": self.sub_wire,
        })
    }
}

const HEALTH_COMMANDS: &[(&str, i64, i64)] = &[
    ("heartRateDaily", 1, 24),
    ("heartRatePoint", 1, 25),
    ("heartRateMeasure", 1, 27),
    ("heartRateTestOpen", 1, 37),
    ("heartRateTestClose", 1, 38),
    ("spo2Daily", 2, 24),
    ("spo2Point", 2, 25),
    ("spo2Measure", 2, 27),
    ("spo2TestOpen", 2, 39),
    ("temperatureDaily", 3, 24),
    ("temperaturePoint", 3, 25),
    ("temperatureMeasure", 3, 27),
    ("hrvDaily", 4, 24),
    ("hrvPoint", 4, 25),
    ("hrvMeasure", 4, 27),
    ("hrvTestOpen", 4, 36),
    ("activityDaily", 5, 24),
    ("activityAllDay", 5, 26),
    ("sleepDaily", 6, 24),
    ("sleepForceAwake", 6, 28),
    ("sleepReportReady", 6, 29),
    ("vivoState", 9, 35),
    ("vivoTestOpen", 9, 40),
];

const SPORT_COMMANDS: &[(&str, i64, i64)] = &[
    ("sportRunStart", 7, 31),
    ("sportRunStop", 7, 32),
    ("sportRunData", 8, 33),
    ("sportState", 10, 34),
];

fn push_command(
    list: &mut Vec<CommandSpec>,
    name: &str,
    module_ord: i64,
    cmd_ord: i64,
    sub_ord: i64,
) {
    let mw = module_wire(module_ord);
    let cw = cmd_wire(cmd_ord);
    let Some(sw) = sub_wire(cmd_ord, sub_ord) else {
        return;
    };
    list.push(CommandSpec {
        name: name.to_string(),
        module: module_ord,
        cmd: cmd_ord,
        sub: sub_ord,
        module_wire: mw,
        cmd_wire: cw,
        sub_wire: sw,
    });
}

/// Canonical command table in Python `COMMANDS` insertion order.
static COMMANDS: LazyLock<Vec<CommandSpec>> = LazyLock::new(|| {
    let mut list = Vec::new();
    for &(sub_ord, _) in sub_table_for(0) {
        let name = SUB_NAMES
            .iter()
            .find(|(o, _)| *o as i64 == sub_ord)
            .map(|(_, n)| *n)
            .unwrap_or("");
        let name = if name == "advStart" {
            "linkToGlasses"
        } else {
            name
        };
        push_command(&mut list, name, 0, 0, sub_ord);
    }
    for &(name, cmd_ord, sub_ord) in HEALTH_COMMANDS {
        push_command(&mut list, name, 1, cmd_ord, sub_ord);
    }
    for &(name, cmd_ord, sub_ord) in SPORT_COMMANDS {
        push_command(&mut list, name, 2, cmd_ord, sub_ord);
    }
    // Report-enable is health cmdWire 0x7F / subWire 1 (healthSetting cmdWire table absent).
    list.push(CommandSpec {
        name: "reportEnable".to_string(),
        module: 1,
        cmd: 11,
        sub: 30,
        module_wire: 2,
        cmd_wire: 0x7F,
        sub_wire: 1,
    });
    list
});

pub fn commands() -> &'static [CommandSpec] {
    &COMMANDS
}

pub fn command_spec(
    module_ordinal: i64,
    cmd_ordinal: i64,
    sub_ordinal: i64,
) -> Result<CommandSpec> {
    let mw = module_wire(module_ordinal);
    let cw = cmd_wire(cmd_ordinal);
    let Some(sw) = sub_wire(cmd_ordinal, sub_ordinal) else {
        return Err(EmulatorError::protocol(format!(
            "unmapped R1 command ordinal module={module_ordinal} cmd={cmd_ordinal} sub={sub_ordinal}"
        )));
    };
    if let Some(spec) = commands()
        .iter()
        .find(|sp| sp.module_wire == mw && sp.cmd_wire == cw && sp.sub_wire == sw)
    {
        return Ok(spec.clone());
    }
    Ok(CommandSpec {
        name: format!("cmd{cmd_ordinal}_{sub_ordinal}"),
        module: module_ordinal,
        cmd: cmd_ordinal,
        sub: sub_ordinal,
        module_wire: mw,
        cmd_wire: cw,
        sub_wire: sw,
    })
}

pub fn resolve_command(
    module_wire_value: u8,
    cmd_wire_value: u8,
    sub_wire_value: u8,
) -> Option<&'static CommandSpec> {
    commands().iter().find(|sp| {
        sp.module_wire == module_wire_value
            && sp.cmd_wire == cmd_wire_value
            && sp.sub_wire == sub_wire_value
    })
}

// Status byte helpers: bit0 ack(1)/notify(0), bit1 set(1)/get(0), bits2..3 ack error code.
pub const STATUS_NOTIFY: u8 = 0x00;
pub const STATUS_GET: u8 = 0x00;
pub const STATUS_SET: u8 = 0x02;
pub const STATUS_ACK_OK: u8 = 0x03;
pub const STATUS_ACK_ERROR: u8 = 0x07;

pub fn make_status(ack: bool, is_set: bool, error: u8) -> u8 {
    (if ack { 1 } else { 0 }) | (if is_set { 2 } else { 0 }) | ((error & 0x3) << 2)
}

pub fn is_ack(status: u8) -> bool {
    status & 0x01 != 0
}

pub fn is_set(status: u8) -> bool {
    status & 0x02 != 0
}

pub fn is_notify(status: u8) -> bool {
    !is_ack(status)
}

pub fn is_get(status: u8) -> bool {
    !is_set(status)
}

pub fn error_code(status: u8) -> u8 {
    (status >> 2) & 0x03
}

pub fn is_ok(status: u8) -> bool {
    error_code(status) == 0
}

pub fn ack_status(error: u8) -> u8 {
    make_status(true, true, error)
}

pub fn error_status(error: u8) -> u8 {
    ack_status(error)
}

/// Deterministic notification serial counter (wraps at u16).
#[derive(Debug, Clone)]
pub struct SerialCounter {
    value: u16,
}

impl SerialCounter {
    pub fn new(start: u16) -> Self {
        Self { value: start }
    }
    pub fn next(&mut self) -> u16 {
        let value = self.value;
        self.value = self.value.wrapping_add(1);
        value
    }
    pub fn peek(&self) -> u16 {
        self.value
    }
    pub fn reset(&mut self, start: u16) {
        self.value = start;
    }
}

impl Default for SerialCounter {
    fn default() -> Self {
        Self::new(1)
    }
}

#[derive(Debug, Clone)]
pub struct R1Frame {
    pub module: u8,
    pub cmd: u8,
    pub sub: u8,
    pub payload: Vec<u8>,
    pub serial: u16,
    pub status: u8,
    pub version: u8,
    pub module_version: u8,
    pub declared_length: u16,
    pub crc16: u16,
    pub crc32: u32,
    pub variant: String,
    pub crc16_ok: bool,
}

impl Default for R1Frame {
    fn default() -> Self {
        Self {
            module: 1,
            cmd: 0,
            sub: 0,
            payload: Vec::new(),
            serial: 0,
            status: 0,
            version: VERSION,
            module_version: VERSION,
            declared_length: HEADER_SIZE as u16,
            crc16: 0,
            crc32: 0,
            variant: "firmware".to_string(),
            crc16_ok: true,
        }
    }
}

impl R1Frame {
    pub fn payload_len(&self) -> i32 {
        self.declared_length as i32 - HEADER_SIZE as i32
    }
    pub fn ack(&self) -> bool {
        is_ack(self.status)
    }
    pub fn set(&self) -> bool {
        is_set(self.status)
    }
    pub fn ok(&self) -> bool {
        is_ok(self.status)
    }
    pub fn command(&self) -> Option<&'static CommandSpec> {
        resolve_command(self.module, self.cmd, self.sub)
    }
    pub fn command_name(&self) -> String {
        if let Some(spec) = self.command() {
            return spec.name.clone();
        }
        if self.module == 1 && self.cmd == 0 {
            return sub_name(0, self.sub as i64);
        }
        format!("m{}c{}s{}", self.module, self.cmd, self.sub)
    }
    pub fn summary(&self) -> Value {
        json!({
            "module": self.module,
            "cmd": self.cmd,
            "sub": self.sub,
            "serial": self.serial,
            "status": self.status,
            "ack": self.ack(),
            "set": self.set(),
            "ok": self.ok(),
            "length": self.declared_length,
            "payload_len": self.payload.len(),
            "variant": self.variant,
            "command": self.command_name(),
        })
    }
    /// JSON-safe decoded frame dictionary (extends `summary()` with raw header
    /// fields and hex payloads).
    pub fn to_json(&self) -> Value {
        let mut out = self.summary();
        if let Some(obj) = out.as_object_mut() {
            obj.insert("version".into(), json!(self.version));
            obj.insert("module_version".into(), json!(self.module_version));
            obj.insert("declared_length".into(), json!(self.declared_length));
            obj.insert("crc16".into(), json!(self.crc16));
            obj.insert("crc32".into(), json!(self.crc32));
            obj.insert("crc16_ok".into(), json!(self.crc16_ok));
            obj.insert("payload_hex".into(), json!(bytes_to_hex(&self.payload)));
            obj.insert("payload".into(), json!(bytes_to_hex(&self.payload)));
        }
        out
    }
}

pub fn compute_model_crc16(model_without_crc: &[u8]) -> Result<u16> {
    if model_without_crc.len() < HEADER_SIZE {
        return Err(EmulatorError::protocol("model shorter than 12 bytes"));
    }
    let mut buf = model_without_crc.to_vec();
    buf[10] = 0;
    buf[11] = 0;
    Ok(crc16_modbus(&buf, 0xFFFF))
}

pub fn encode_model(
    module: u8,
    cmd: u8,
    sub: u8,
    payload: &[u8],
    serial: u16,
    status: u8,
) -> Result<Vec<u8>> {
    encode_model_with(module, cmd, sub, payload, serial, status, VERSION, VERSION)
}

#[allow(clippy::too_many_arguments)]
pub fn encode_model_with(
    module: u8,
    cmd: u8,
    sub: u8,
    payload: &[u8],
    serial: u16,
    status: u8,
    version: u8,
    module_version: u8,
) -> Result<Vec<u8>> {
    let total = HEADER_SIZE + payload.len();
    if total > 0xFFFF {
        return Err(EmulatorError::protocol("R1 model payload too large"));
    }
    let mut model = vec![0u8; total];
    model[0] = version;
    model[1] = module;
    model[2] = module_version;
    model[3] = (serial & 0xFF) as u8;
    model[4] = (serial >> 8) as u8;
    model[5] = status;
    model[6] = cmd;
    model[7] = sub;
    model[8] = (total & 0xFF) as u8;
    model[9] = ((total >> 8) & 0xFF) as u8;
    model[12..].copy_from_slice(payload);
    let c16 = compute_model_crc16(&model)?;
    model[10] = (c16 & 0xFF) as u8;
    model[11] = (c16 >> 8) as u8;
    Ok(model)
}

pub fn normalize_variant(variant: &str) -> Result<String> {
    match variant.to_ascii_lowercase().as_str() {
        "firmware" | "fw" | "crc32c" | "dfu" => Ok("firmware".to_string()),
        "app" | "ieee" | "crc32" => Ok("app".to_string()),
        _ => Err(EmulatorError::protocol(format!(
            "unknown R1 frame variant: {variant:?}"
        ))),
    }
}

pub fn encode_frame(model: &[u8], variant: &str) -> Result<Vec<u8>> {
    let variant = normalize_variant(variant)?;
    let mut out = Vec::with_capacity(OUTER_SIZE + model.len());
    out.push(FRAME_MARKER);
    if variant == "app" {
        let crc = crc32_ieee_default(model);
        out.extend_from_slice(&crc.to_be_bytes());
    } else {
        let crc = crc32c_default(model);
        out.extend_from_slice(&crc.to_le_bytes());
    }
    out.extend_from_slice(model);
    Ok(out)
}

/// Encode a v2 frame using wire-level module/cmd/sub bytes.
pub fn encode_v2(
    module: u8,
    cmd: u8,
    sub: u8,
    payload: &[u8],
    serial: u16,
    status: u8,
    variant: &str,
) -> Result<Vec<u8>> {
    let model = encode_model(module, cmd, sub, payload, serial, status)?;
    encode_frame(&model, variant)
}

pub fn encode_v2_with(
    module: u8,
    cmd: u8,
    sub: u8,
    payload: &[u8],
    serial: u16,
    status: u8,
    variant: &str,
    version: u8,
    module_version: u8,
) -> Result<Vec<u8>> {
    let model = encode_model_with(
        module,
        cmd,
        sub,
        payload,
        serial,
        status,
        version,
        module_version,
    )?;
    encode_frame(&model, variant)
}

/// Encode a v2 frame using command-table ordinals.
pub fn encode_command(
    module_ordinal: i64,
    cmd_ordinal: i64,
    sub_ordinal: i64,
    payload: &[u8],
    serial: u16,
    status: u8,
    variant: &str,
) -> Result<Vec<u8>> {
    let spec = command_spec(module_ordinal, cmd_ordinal, sub_ordinal)?;
    encode_v2(
        spec.module_wire,
        spec.cmd_wire,
        spec.sub_wire,
        payload,
        serial,
        status,
        variant,
    )
}

pub fn encode_ack(
    request: &R1Frame,
    payload: &[u8],
    error: u8,
    variant: &str,
    serial: Option<u16>,
) -> Result<Vec<u8>> {
    let st = make_status(true, true, error);
    let ser = serial.unwrap_or(request.serial);
    encode_v2(
        request.module,
        request.cmd,
        request.sub,
        payload,
        ser,
        st,
        variant,
    )
}

pub fn encode_notification(
    module: u8,
    cmd: u8,
    sub: u8,
    payload: &[u8],
    serial: u16,
    status: u8,
    variant: &str,
) -> Result<Vec<u8>> {
    encode_v2(module, cmd, sub, payload, serial, status, variant)
}

/// Decode a v2 frame structurally with configurable strictness.
pub fn decode_frame_struct(
    data: &[u8],
    variant: Option<&str>,
    verify_model_crc: bool,
    verify_length: bool,
) -> Result<R1Frame> {
    if data.len() < OUTER_SIZE + HEADER_SIZE {
        return Err(EmulatorError::protocol("frame too short"));
    }
    if data[0] != FRAME_MARKER {
        return Err(EmulatorError::protocol("missing 0x00 frame marker"));
    }
    let candidates: Vec<String> = match variant {
        Some(v) => vec![normalize_variant(v)?],
        None => VARIANTS.iter().map(|v| (*v).to_string()).collect(),
    };
    let outer = &data[1..5];
    let model = &data[OUTER_SIZE..];
    let mut matched_variant: Option<String> = None;
    let mut matched_crc: u32 = 0;
    for cand in &candidates {
        if cand == "app" {
            let crc = crc32_ieee_default(model);
            if outer == crc.to_be_bytes() {
                matched_variant = Some(cand.clone());
                matched_crc = crc;
                break;
            }
        } else {
            let crc = crc32c_default(model);
            if outer == crc.to_le_bytes() {
                matched_variant = Some(cand.clone());
                matched_crc = crc;
                break;
            }
        }
    }
    let Some(matched_variant) = matched_variant else {
        return Err(EmulatorError::protocol("outer CRC mismatch"));
    };
    if model.len() < HEADER_SIZE {
        return Err(EmulatorError::protocol("model shorter than 12 bytes"));
    }
    if model[0] != VERSION {
        return Err(EmulatorError::protocol(format!(
            "unsupported R1 model version 0x{:02x}",
            model[0]
        )));
    }
    if model[2] < VERSION {
        return Err(EmulatorError::protocol(format!(
            "unsupported R1 module version 0x{:02x}",
            model[2]
        )));
    }
    if !matches!(model[1], 0 | 1 | 2 | 3 | 0x7F) {
        return Err(EmulatorError::protocol(format!(
            "invalid R1 module wire byte 0x{:02x}",
            model[1]
        )));
    }
    let declared = u16::from_le_bytes([model[8], model[9]]);
    if verify_length && declared as usize != model.len() {
        return Err(EmulatorError::protocol(format!(
            "model length mismatch: declared {declared}, actual {}",
            model.len()
        )));
    }
    let stored_crc16 = u16::from_le_bytes([model[10], model[11]]);
    let mut crc16_ok = true;
    if verify_model_crc {
        let mut calc_buf = model.to_vec();
        calc_buf[10] = 0;
        calc_buf[11] = 0;
        let calc = crc16_modbus(&calc_buf, 0xFFFF);
        crc16_ok = calc == stored_crc16;
        if !crc16_ok {
            return Err(EmulatorError::protocol(format!(
                "model CRC16 mismatch: stored 0x{stored_crc16:04x}, calc 0x{calc:04x}"
            )));
        }
    }
    if verify_length && (declared as usize) < HEADER_SIZE {
        return Err(EmulatorError::protocol("invalid declared model length"));
    }
    let payload_len = declared.saturating_sub(HEADER_SIZE as u16) as usize;
    let end = (HEADER_SIZE + payload_len).min(model.len());
    let payload = if HEADER_SIZE <= model.len() {
        model[HEADER_SIZE..end].to_vec()
    } else {
        Vec::new()
    };
    if verify_length && payload.len() != payload_len {
        return Err(EmulatorError::protocol("payload truncated"));
    }
    Ok(R1Frame {
        module: model[1],
        cmd: model[6],
        sub: model[7],
        payload,
        serial: u16::from_le_bytes([model[3], model[4]]),
        status: model[5],
        version: model[0],
        module_version: model[2],
        declared_length: declared,
        crc16: stored_crc16,
        crc32: matched_crc,
        variant: matched_variant,
        crc16_ok,
    })
}

/// Decode a v2 frame strictly and return its JSON-safe summary dictionary.
pub fn decode_frame(raw: &[u8]) -> Result<Value> {
    Ok(decode_frame_struct(raw, None, true, true)?.to_json())
}

pub fn decode_lenient_struct(data: &[u8], variant: Option<&str>) -> Result<R1Frame> {
    decode_frame_struct(data, variant, false, false)
}

pub fn decode_lenient(data: &[u8], variant: Option<&str>) -> Result<R1Frame> {
    decode_lenient_struct(data, variant)
}

// Legacy 15-byte header (decoder fallback only; no trailing CRC).
#[derive(Debug, Clone)]
pub struct LegacyFrame {
    pub hash: Vec<u8>,
    pub seq_group: u8,
    pub seq: u8,
    pub flags: u16,
    pub cmd: u8,
    pub sub: u8,
    pub payload: Vec<u8>,
    pub v2: bool,
}

impl Default for LegacyFrame {
    fn default() -> Self {
        Self {
            hash: vec![0, 0, 0, 0],
            seq_group: 1,
            seq: 0,
            flags: 0,
            cmd: 0,
            sub: 0,
            payload: Vec::new(),
            v2: false,
        }
    }
}

impl LegacyFrame {
    pub fn seq_group(&self) -> u8 {
        self.seq_group
    }
    pub fn to_dict(&self) -> Value {
        json!({
            "v2": false,
            "hash": bytes_to_hex(&self.hash),
            "seq_group": self.seq_group,
            "seq": self.seq,
            "flags": self.flags,
            "cmd": self.cmd,
            "sub": self.sub,
            "payload": bytes_to_hex(&self.payload),
        })
    }
}

pub fn encode_legacy(
    cmd: u8,
    sub: u8,
    payload: &[u8],
    seq: u8,
    flags: u16,
    seq_group: u8,
    hash: &[u8],
) -> Result<Vec<u8>> {
    if hash.len() != 4 {
        return Err(EmulatorError::protocol("legacy hash must be 4 bytes"));
    }
    let mut out = vec![0u8; LEGACY_HEADER_SIZE + payload.len()];
    out[0] = 0x00;
    out[1..5].copy_from_slice(hash);
    out[5] = VERSION;
    out[6] = seq_group;
    out[7] = VERSION;
    out[8] = seq;
    out[9] = ((flags >> 8) & 0xFF) as u8;
    out[10] = (flags & 0xFF) as u8;
    out[11] = 0x00;
    out[12] = cmd;
    out[13] = sub;
    out[14] = 0x00;
    out[15..].copy_from_slice(payload);
    Ok(out)
}

pub fn decode_legacy(data: &[u8]) -> Result<LegacyFrame> {
    if data.len() < LEGACY_HEADER_SIZE {
        return Err(EmulatorError::protocol("legacy frame too short"));
    }
    if data[0] != 0x00 || data[5] != VERSION || data[7] != VERSION || data[11] != 0 || data[14] != 0
    {
        return Err(EmulatorError::protocol("not a legacy 15-byte R1 frame"));
    }
    Ok(LegacyFrame {
        hash: data[1..5].to_vec(),
        seq_group: data[6],
        seq: data[8],
        flags: u16::from_be_bytes([data[9], data[10]]),
        cmd: data[12],
        sub: data[13],
        payload: data[15..].to_vec(),
        v2: false,
    })
}

#[derive(Debug, Clone)]
pub enum DecodedFrame {
    V2(R1Frame),
    Legacy(LegacyFrame),
}

/// Decode v2 strictly; fall back to the legacy 15-byte decoder.
pub fn decode(data: &[u8], variant: Option<&str>, allow_legacy: bool) -> Result<DecodedFrame> {
    match decode_frame_struct(data, variant, true, true) {
        Ok(fr) => Ok(DecodedFrame::V2(fr)),
        Err(v2_error) => {
            if allow_legacy {
                if let Ok(legacy) = decode_legacy(data) {
                    return Ok(DecodedFrame::Legacy(legacy));
                }
            }
            Err(v2_error)
        }
    }
}

fn normalize_token(text: &str) -> String {
    text.trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| *c != '_' && *c != '-')
        .collect()
}

fn value_to_int(value: &Value, what: &str) -> Result<i64> {
    if let Some(v) = json_i64(value) {
        return Ok(v);
    }
    Err(EmulatorError::protocol(format!(
        "invalid R1 {what} {value}"
    )))
}

/// Resolve module/cmd/sub arguments (names, aliases, decimals or hex-ish
/// numbers) like Python `EmulatorSession._resolve_r1_command`.
pub fn resolve_args(module: &Value, cmd: &Value, sub: &Value) -> Result<(u8, u8, u8)> {
    let module_names = [
        ("system", 0i64),
        ("health", 1),
        ("sport", 2),
        ("testable", 3),
    ];
    let cmd_names = [
        ("system", 0i64),
        ("heartrate", 1),
        ("hr", 1),
        ("spo2", 2),
        ("temperature", 3),
        ("temp", 3),
        ("hrv", 4),
        ("activity", 5),
        ("sleep", 6),
        ("sportrunctrl", 7),
        ("sportrundata", 8),
        ("vivo", 9),
        ("sportstate", 10),
        ("healthsetting", 11),
    ];
    let lookup = |table: &[(&str, i64)], key: &str| -> Option<i64> {
        table.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
    };
    let mut implied_cmd: Option<i64> = None;
    let module_ord: i64;
    match module {
        Value::String(text) => {
            let mkey = normalize_token(text);
            if let Some(v) = lookup(&module_names, &mkey) {
                module_ord = v;
            } else if mkey != "system" && lookup(&cmd_names, &mkey).is_some() {
                let cmd_val = lookup(&cmd_names, &mkey).unwrap();
                module_ord = if (mkey.starts_with("sport") && mkey != "sportstate")
                    || mkey == "sportstate"
                {
                    2
                } else {
                    1
                };
                implied_cmd = Some(cmd_val);
            } else if !mkey.is_empty() && mkey.chars().all(|c| c.is_ascii_digit()) {
                module_ord = mkey
                    .parse::<i64>()
                    .map_err(|_| EmulatorError::protocol(format!("unknown R1 module {module}")))?;
            } else {
                return Err(EmulatorError::protocol(format!(
                    "unknown R1 module {module}"
                )));
            }
        }
        other => {
            module_ord = value_to_int(other, "module")?;
        }
    }

    let cmd_ord: i64;
    match cmd {
        Value::String(text) => {
            let ckey = normalize_token(text);
            if ckey.is_empty() && implied_cmd.is_some() {
                cmd_ord = implied_cmd.unwrap();
            } else if let Some(v) = lookup(&cmd_names, &ckey) {
                cmd_ord = v;
            } else if !ckey.is_empty() && ckey.chars().all(|c| c.is_ascii_digit()) {
                cmd_ord = ckey
                    .parse::<i64>()
                    .map_err(|_| EmulatorError::protocol(format!("unknown R1 cmd {cmd}")))?;
            } else {
                return Err(EmulatorError::protocol(format!("unknown R1 cmd {cmd}")));
            }
        }
        other => {
            let cmd_int = value_to_int(other, "cmd")?;
            cmd_ord = if implied_cmd.is_some() && cmd_int == 0 {
                implied_cmd.unwrap()
            } else {
                cmd_int
            };
        }
    }

    let sub_ord: i64;
    match sub {
        Value::String(text) => {
            let skey = normalize_token(text);
            let mut sub_names: std::collections::HashMap<String, i64> = SUB_NAMES
                .iter()
                .map(|(ord, name)| (name.to_ascii_lowercase(), *ord as i64))
                .collect();
            sub_names.insert("linktoglasses".to_string(), 9);
            if let Some(v) = sub_names.get(&skey) {
                sub_ord = *v;
            } else if !skey.is_empty() && skey.chars().all(|c| c.is_ascii_digit()) {
                sub_ord = skey
                    .parse::<i64>()
                    .map_err(|_| EmulatorError::protocol(format!("unknown R1 sub {sub}")))?;
            } else {
                let matches = commands()
                    .iter()
                    .find(|sp| sp.name.to_ascii_lowercase() == skey);
                if let Some(sp) = matches {
                    return Ok((sp.module_wire, sp.cmd_wire, sp.sub_wire));
                }
                return Err(EmulatorError::protocol(format!("unknown R1 sub {sub}")));
            }
        }
        other => {
            sub_ord = value_to_int(other, "sub")?;
        }
    }

    // Direct command-name lookup also covers commands whose ordinal table is special.
    if let Some(sp) = commands()
        .iter()
        .find(|sp| sp.module == module_ord && sp.cmd == cmd_ord && sp.sub == sub_ord)
    {
        return Ok((sp.module_wire, sp.cmd_wire, sp.sub_wire));
    }
    let spec = command_spec(module_ord, cmd_ord, sub_ord)?;
    Ok((spec.module_wire, spec.cmd_wire, spec.sub_wire))
}

/// Catalog of canonical R1 commands as a JSON array (used by session/features).
pub fn command_catalog_json() -> Result<Value> {
    Ok(Value::Array(
        commands().iter().map(|sp| sp.to_dict()).collect(),
    ))
}
