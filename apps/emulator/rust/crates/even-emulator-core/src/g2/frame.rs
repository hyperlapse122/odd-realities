//! Even G2 AA framing, CRC-16/CCITT-FALSE, fragmentation and reassembly.
//!
//! Port of `even_emulator/g2/frame.py`. The wire layout is the 8-byte AA
//! header followed by a payload fragment and, on the last packet only, a
//! CRC-16/CCITT-FALSE over the complete reassembled payload appended
//! little-endian.

use crate::crc::crc16_ccitt_false_default;
use crate::errors::{EmulatorError, Result};
use crate::util::{bytes_to_hex_json, bytes_to_json};
use serde_json::{Value, json};
use std::collections::HashMap;

pub const MAGIC: u8 = 0xAA;
pub const HEADER_SIZE: usize = 8;
pub const CRC_SIZE: usize = 2;
pub const MAX_WIRE_PAYLOAD: usize = 253;
pub const PHONE_SOURCE: u8 = 1;
pub const GLASSES_SOURCE: u8 = 2;
pub const PHONE_DEST: u8 = 2;
pub const GLASSES_DEST: u8 = 1;
pub const PHONE_TO_GLASSES: u8 = (PHONE_DEST << 4) | PHONE_SOURCE; // 0x21
pub const GLASSES_TO_PHONE: u8 = (GLASSES_DEST << 4) | GLASSES_SOURCE; // 0x12

pub const FLAG_NOTIFY: u8 = 0x01;
pub const FLAG_RESULT_SHIFT: u8 = 1;
pub const FLAG_RESULT_MASK: u8 = 0x0F;
pub const FLAG_SYNC_BOTH: u8 = 0x20;
pub const FLAG_VERSION_SHIFT: u8 = 6;
pub const FLAG_VERSION_MASK: u8 = 0x03;

/// Firmware error codes used in the result nibble.
pub const ERROR_CODES: &[(u8, &str)] = &[
    (0, "SUCCESS"),
    (1, "CRC"),
    (2, "PKT_LOST"),
    (3, "TIMEOUT"),
    (4, "NO_RESOURCES"),
    (5, "PB_ERROR"),
    (6, "NULL"),
    (7, "FAIL"),
    (8, "NOT_SUPPORT"),
    (9, "SUPPORT"),
    (10, "HEAD_ID"),
    (11, "INVALID_LENGTH"),
    (12, "INVALID_SDID"),
    (13, "DUPLICATE_PACKET"),
    (90, "RING_CONNECT_TIMEOUT"),
];

pub fn error_code_name(code: u8) -> Option<&'static str> {
    ERROR_CODES
        .iter()
        .find(|(value, _)| *value == code)
        .map(|(_, name)| *name)
}

pub fn crc16(data: &[u8]) -> u16 {
    crc16_ccitt_false_default(data)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrameFlags {
    pub notify: bool,
    pub result_code: u8,
    pub sync_both: bool,
    pub version: u8,
}

impl Default for FrameFlags {
    fn default() -> Self {
        Self {
            notify: false,
            result_code: 0,
            sync_both: true,
            version: 0,
        }
    }
}

impl FrameFlags {
    pub fn new(notify: bool, result_code: u8, sync_both: bool, version: u8) -> Self {
        Self {
            notify,
            result_code,
            sync_both,
            version,
        }
    }

    pub fn encode(&self) -> u8 {
        encode_flags(self.notify, self.result_code, self.sync_both, self.version)
    }

    pub fn decode(flags: u8) -> Self {
        Self {
            notify: flags & FLAG_NOTIFY != 0,
            result_code: (flags >> FLAG_RESULT_SHIFT) & FLAG_RESULT_MASK,
            sync_both: flags & FLAG_SYNC_BOTH != 0,
            version: (flags >> FLAG_VERSION_SHIFT) & FLAG_VERSION_MASK,
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "notify": self.notify,
            "result_code": self.result_code,
            "sync_both": self.sync_both,
            "version": self.version,
        })
    }
}

pub fn encode_flags(notify: bool, result_code: u8, sync_both: bool, version: u8) -> u8 {
    let mut flags: u8 = 0;
    if notify {
        flags |= FLAG_NOTIFY;
    }
    flags |= (result_code & FLAG_RESULT_MASK) << FLAG_RESULT_SHIFT;
    if sync_both {
        flags |= FLAG_SYNC_BOTH;
    }
    flags |= (version & FLAG_VERSION_MASK) << FLAG_VERSION_SHIFT;
    flags
}

pub fn decode_flags(flags: u8) -> FrameFlags {
    FrameFlags::decode(flags)
}

pub fn set_result_code(flags: u8, result_code: u8) -> u8 {
    (flags & 0xE1) | ((result_code & FLAG_RESULT_MASK) << FLAG_RESULT_SHIFT)
}

/// Coerce raw flags byte into a FrameFlags value (matching `_coerce_flags`).
fn coerce_flags(flags: u8) -> FrameFlags {
    FrameFlags::decode(flags)
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Frame {
    pub magic: u8,
    pub dest: u8,
    pub src: u8,
    pub sync_id: u8,
    pub packet_len: u16,
    pub total: u16,
    pub serial: u16,
    pub sid: u8,
    pub flags: u8,
    pub notify: bool,
    pub result_code: u8,
    pub sync_both: bool,
    pub version: u8,
    pub payload: Vec<u8>,
    pub crc: Option<u16>,
    pub raw: Vec<u8>,
}

impl Frame {
    pub fn source_id(&self) -> u8 {
        self.src
    }
    pub fn destination_id(&self) -> u8 {
        self.dest
    }
    pub fn service_id(&self) -> u8 {
        self.sid
    }
    pub fn packet_total_num(&self) -> u16 {
        self.total
    }
    pub fn packet_serial_num(&self) -> u16 {
        self.serial
    }
    pub fn to_json(&self) -> Value {
        json!({
            "magic": self.magic,
            "dest": self.dest,
            "src": self.src,
            "sync_id": self.sync_id,
            "packet_len": self.packet_len,
            "total": self.total,
            "serial": self.serial,
            "sid": self.sid,
            "flags": self.flags,
            "notify": self.notify,
            "result_code": self.result_code,
            "sync_both": self.sync_both,
            "version": self.version,
            "payload": bytes_to_hex_json(&self.payload),
            "crc": self.crc,
        })
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Message {
    pub sid: u8,
    pub sync_id: u8,
    pub payload: Vec<u8>,
    pub notify: bool,
    pub result_code: u8,
    pub src: u8,
    pub dst: u8,
    pub crc_ok: bool,
    pub packet_count: usize,
    pub flags: u8,
    pub crc: Option<u16>,
}

impl Message {
    pub fn service_id(&self) -> u8 {
        self.sid
    }
    pub fn source_id(&self) -> u8 {
        self.src
    }
    pub fn destination_id(&self) -> u8 {
        self.dst
    }
    pub fn sync_both(&self) -> bool {
        self.flags & FLAG_SYNC_BOTH != 0
    }
    pub fn version(&self) -> u8 {
        (self.flags >> FLAG_VERSION_SHIFT) & FLAG_VERSION_MASK
    }
    /// JSON representation using the crate convention of byte arrays for payloads.
    pub fn to_json(&self) -> Value {
        json!({
            "sid": self.sid,
            "sync_id": self.sync_id,
            "notify": self.notify,
            "result_code": self.result_code,
            "src": self.src,
            "dst": self.dst,
            "crc_ok": self.crc_ok,
            "packet_count": self.packet_count,
            "payload": bytes_to_json(&self.payload),
        })
    }
}

/// Return `(start, end)` ranges using the official G2 fragmentation rule.
pub fn split_payload(payload: &[u8], mtu: usize) -> Vec<(usize, usize)> {
    let mtu = mtu.max(23);
    let max_payload = mtu.saturating_sub(15).clamp(1, MAX_WIRE_PAYLOAD);
    let threshold = mtu
        .saturating_sub(17)
        .min(MAX_WIRE_PAYLOAD - CRC_SIZE)
        .max(1)
        .min(max_payload);
    let mut ranges = Vec::new();
    let mut offset = 0usize;
    let size = payload.len();
    while offset < size {
        let remaining = size - offset;
        let chunk = if remaining <= threshold {
            remaining
        } else {
            (remaining - threshold).clamp(2, max_payload)
        };
        ranges.push((offset, offset + chunk));
        offset += chunk;
    }
    ranges
}

/// Split payload into AA wire frames.
pub fn encode_frame(
    payload: &[u8],
    sid: u8,
    flags: u8,
    mtu: usize,
    sync_id: u8,
    src: u8,
    dest: u8,
) -> Vec<Vec<u8>> {
    if payload.is_empty() {
        return Vec::new();
    }
    let parsed = coerce_flags(flags);
    let value = parsed.encode();
    let ranges = split_payload(payload, mtu);
    let total = ranges.len();
    let crc = crc16(payload);
    let mut out = Vec::with_capacity(total);
    for (index, (start, end)) in ranges.iter().enumerate() {
        let serial = index + 1;
        let last = serial == total;
        let chunk = &payload[*start..*end];
        let packet_len = chunk.len() + if last { CRC_SIZE } else { 0 };
        let header = [
            MAGIC,
            ((dest & 0x0F) << 4) | (src & 0x0F),
            sync_id,
            (packet_len & 0xFF) as u8,
            (total & 0xFF) as u8,
            (serial & 0xFF) as u8,
            sid,
            value,
        ];
        let mut raw = Vec::with_capacity(HEADER_SIZE + packet_len);
        raw.extend_from_slice(&header);
        raw.extend_from_slice(chunk);
        if last {
            raw.push((crc & 0xFF) as u8);
            raw.push(((crc >> 8) & 0xFF) as u8);
        }
        out.push(raw);
    }
    out
}

/// Encode with explicit semantic flag bits (mirrors the keyword overrides on
/// `encode_frame`).
#[allow(clippy::too_many_arguments)]
pub fn encode_frame_semantic(
    payload: &[u8],
    sid: u8,
    flags: u8,
    mtu: usize,
    sync_id: u8,
    src: u8,
    dest: u8,
    notify: Option<bool>,
    result_code: Option<u8>,
    sync_both: Option<bool>,
    version: Option<u8>,
) -> Vec<Vec<u8>> {
    let mut parsed = coerce_flags(flags);
    if notify.is_some() || result_code.is_some() || sync_both.is_some() || version.is_some() {
        parsed = FrameFlags {
            notify: notify.unwrap_or(parsed.notify),
            result_code: result_code.unwrap_or(parsed.result_code),
            sync_both: sync_both.unwrap_or(parsed.sync_both),
            version: version.unwrap_or(parsed.version),
        };
    }
    encode_frame(payload, sid, parsed.encode(), mtu, sync_id, src, dest)
}

pub fn encode_frames(
    payload: &[u8],
    sid: u8,
    flags: u8,
    mtu: usize,
    sync_id: u8,
    src: u8,
    dest: u8,
) -> Vec<Vec<u8>> {
    encode_frame(payload, sid, flags, mtu, sync_id, src, dest)
}

pub fn encode_single(
    payload: &[u8],
    sid: u8,
    flags: u8,
    mtu: usize,
    sync_id: u8,
    src: u8,
    dest: u8,
) -> Result<Vec<u8>> {
    encode_frame(payload, sid, flags, mtu, sync_id, src, dest)
        .into_iter()
        .next()
        .ok_or_else(|| EmulatorError::protocol("empty payload"))
}

fn parse_frame_inner(data: &[u8]) -> Option<Frame> {
    if data.len() < HEADER_SIZE || data[0] != MAGIC {
        return None;
    }
    let b1 = data[1];
    let sync_id = data[2];
    let packet_len = data[3];
    let total = data[4];
    let serial = data[5];
    let sid = data[6];
    let flags = data[7];
    if total == 0 || serial == 0 || serial > total {
        return None;
    }
    if data.len() < HEADER_SIZE + packet_len as usize {
        return None;
    }
    let last = serial == total;
    let payload_len = if last {
        if packet_len < CRC_SIZE as u8 {
            return None;
        }
        packet_len as usize - CRC_SIZE
    } else {
        packet_len as usize
    };
    let payload = data[HEADER_SIZE..HEADER_SIZE + payload_len].to_vec();
    let crc = if last {
        let at = HEADER_SIZE + payload_len;
        Some(u16::from(data[at]) | (u16::from(data[at + 1]) << 8))
    } else {
        None
    };
    let d = decode_flags(flags);
    Some(Frame {
        magic: MAGIC,
        dest: (b1 >> 4) & 0x0F,
        src: b1 & 0x0F,
        sync_id,
        packet_len: packet_len as u16,
        total: total as u16,
        serial: serial as u16,
        sid,
        flags,
        notify: d.notify,
        result_code: d.result_code,
        sync_both: d.sync_both,
        version: d.version,
        payload,
        crc,
        raw: data.to_vec(),
    })
}

/// Parse a single AA frame. Mirrors Python `parse_frame` except malformed
/// input is reported as a protocol error (use `parse_frame_opt` for Option).
pub fn parse_frame(data: &[u8]) -> Result<Frame> {
    parse_frame_inner(data).ok_or_else(|| EmulatorError::protocol("invalid G2 frame"))
}

pub fn parse_frame_opt(data: &[u8]) -> Option<Frame> {
    parse_frame_inner(data)
}

pub fn decode_frame(data: &[u8]) -> Result<Frame> {
    parse_frame(data)
}

/// Parse one frame, or a concatenation of complete frames.
pub fn parse_frames(data: &[u8]) -> Result<Vec<Frame>> {
    let mut frames = Vec::new();
    let mut pos = 0usize;
    while pos + HEADER_SIZE <= data.len() {
        if data[pos] != MAGIC {
            break;
        }
        let packet_len = data[pos + 3] as usize;
        let end = pos + HEADER_SIZE + packet_len;
        if end > data.len() {
            break;
        }
        let Some(frame) = parse_frame_inner(&data[pos..end]) else {
            break;
        };
        frames.push(frame);
        pos = end;
    }
    Ok(frames)
}

#[derive(Debug, Clone, Default)]
struct Partial {
    total: u16,
    chunks: HashMap<u16, Vec<u8>>,
    last_crc: Option<u16>,
    notify: bool,
    result_code: u8,
    flags: u8,
    src: u8,
    dst: u8,
    #[allow(dead_code)]
    first_ms: Option<i64>,
    updated_ms: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct G2Reassembler {
    pub max_slots: usize,
    pub timeout_ms: i64,
    pending: HashMap<(u8, u8, u8, u8), Partial>,
    pub dropped_bad_frames: u64,
    pub dropped_bad_crc: u64,
    pub dropped_duplicate_frames: u64,
    pub dropped_slots: u64,
    pub expired_count: u64,
    pub last_error: Option<String>,
    last_time_ms: i64,
}

impl Default for G2Reassembler {
    fn default() -> Self {
        Self::new(Self::MAX_SLOTS, Self::TIMEOUT_MS)
    }
}

impl G2Reassembler {
    pub const MAX_SLOTS: usize = 4;
    pub const TIMEOUT_MS: i64 = 1500;

    pub fn new(max_slots: usize, timeout_ms: i64) -> Self {
        Self {
            max_slots,
            timeout_ms,
            pending: HashMap::new(),
            dropped_bad_frames: 0,
            dropped_bad_crc: 0,
            dropped_duplicate_frames: 0,
            dropped_slots: 0,
            expired_count: 0,
            last_error: None,
            last_time_ms: 0,
        }
    }

    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    pub fn clear(&mut self) {
        self.pending.clear();
    }

    pub fn expire(&mut self, now_ms: i64) -> usize {
        let expired: Vec<(u8, u8, u8, u8)> = self
            .pending
            .iter()
            .filter(|(_, p)| {
                p.updated_ms
                    .map(|u| now_ms - u >= self.timeout_ms)
                    .unwrap_or(false)
            })
            .map(|(k, _)| *k)
            .collect();
        for key in &expired {
            self.pending.remove(key);
        }
        self.expired_count += expired.len() as u64;
        expired.len()
    }

    pub fn feed(&mut self, raw: &[u8], time_ms: Option<i64>) -> Option<Message> {
        self.feed_with_now(raw, time_ms, None)
    }

    /// Feed a raw frame with the Python `feed(raw, time_ms=..., now_ms=...)`
    /// argument precedence.
    pub fn feed_with_now(
        &mut self,
        raw: &[u8],
        time_ms: Option<i64>,
        now_ms: Option<i64>,
    ) -> Option<Message> {
        let now = if let Some(t) = time_ms {
            self.last_time_ms = t;
            self.expire(self.last_time_ms);
            t
        } else if let Some(n) = now_ms {
            self.last_time_ms = n;
            self.expire(self.last_time_ms);
            n
        } else {
            self.last_time_ms
        };
        let Some(frame) = parse_frame_inner(raw) else {
            self.dropped_bad_frames += 1;
            self.last_error = Some("bad_frame".into());
            return None;
        };
        let key = (frame.src, frame.dest, frame.sync_id, frame.sid);
        if frame.total == 1 {
            let computed = crc16(&frame.payload);
            let ok = frame.crc == Some(computed);
            if !ok {
                self.dropped_bad_crc += 1;
                self.last_error = Some("bad_crc".into());
            }
            return Some(Message {
                sid: frame.sid,
                sync_id: frame.sync_id,
                payload: frame.payload,
                notify: frame.notify,
                result_code: frame.result_code,
                src: frame.src,
                dst: frame.dest,
                crc_ok: ok,
                packet_count: 1,
                flags: frame.flags,
                crc: frame.crc,
            });
        }
        if let Some(p) = self.pending.get(&key) {
            if p.total != frame.total {
                self.pending.remove(&key);
            }
        }
        if !self.pending.contains_key(&key) {
            if self.pending.len() >= self.max_slots {
                self.dropped_slots += 1;
                self.last_error = Some("no_resources".into());
                return None;
            }
            self.pending.insert(
                key,
                Partial {
                    total: frame.total,
                    notify: frame.notify,
                    result_code: frame.result_code,
                    flags: frame.flags,
                    src: frame.src,
                    dst: frame.dest,
                    first_ms: Some(now),
                    updated_ms: Some(now),
                    ..Default::default()
                },
            );
        }
        let partial = self.pending.get_mut(&key).unwrap();
        if partial.chunks.contains_key(&frame.serial) {
            self.dropped_duplicate_frames += 1;
            partial.updated_ms = Some(now);
            return None;
        }
        partial.chunks.insert(frame.serial, frame.payload.clone());
        partial.updated_ms = Some(now);
        partial.notify = partial.notify || frame.notify;
        if frame.serial == frame.total {
            partial.last_crc = frame.crc;
        }
        if partial.chunks.len() < partial.total as usize || partial.last_crc.is_none() {
            return None;
        }
        if (1..=partial.total).any(|i| !partial.chunks.contains_key(&i)) {
            return None;
        }
        let partial = self.pending.remove(&key).unwrap();
        let mut payload = Vec::new();
        for i in 1..=partial.total {
            if let Some(chunk) = partial.chunks.get(&i) {
                payload.extend_from_slice(chunk);
            }
        }
        let ok = crc16(&payload) == partial.last_crc.unwrap_or(0);
        if !ok {
            self.dropped_bad_crc += 1;
            self.last_error = Some("bad_crc".into());
        }
        Some(Message {
            sid: frame.sid,
            sync_id: frame.sync_id,
            payload,
            notify: partial.notify,
            result_code: partial.result_code,
            src: partial.src,
            dst: partial.dst,
            crc_ok: ok,
            packet_count: partial.total as usize,
            flags: partial.flags,
            crc: partial.last_crc,
        })
    }

    pub fn push(&mut self, raw: &[u8], time_ms: Option<i64>) -> Option<Message> {
        self.feed(raw, time_ms)
    }
}

pub type Reassembler = G2Reassembler;
