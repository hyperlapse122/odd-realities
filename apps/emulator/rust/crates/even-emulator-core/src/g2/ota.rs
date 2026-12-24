//! G2 firmware container (EVENOTA), BLE OTA envelope and EFS file service.
//!
//! Port of `even_emulator/g2/ota.py`. All routines parse caller-supplied bytes
//! at runtime; no firmware images or component bytes are embedded here.

use crate::crc::{crc16_ccitt_false_default, crc32_ieee_default};
use crate::errors::{EmulatorError, Result};
use crate::util::bytes_to_json;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Component as PathComponent, Path, PathBuf};

/// Python's `OtaError`/`ProtocolError` maps onto the crate protocol error.
pub type OtaError = EmulatorError;
pub type OtaException = EmulatorError;

// ---- EVENOTA container ----------------------------------------------------

pub const EVENOTA_MAGIC: &[u8] = b"EVENOTA\0";
pub const EVENOTA_TRAILER: &[u8] = &[
    b'e', b'v', b'e', b'n', b'o', b't', b'a', 0, 0, 0, 0, 0, 0, 0, 0, 0,
];
pub const COMPONENT_HEADER_SIZE: usize = 128;
pub const EXPECTED_COMPONENTS: [&str; 6] = [
    "firmware/codec.bin",
    "firmware/ble_em9305.bin",
    "firmware/touch.bin",
    "firmware/box.bin",
    "ota/s200_bootloader.bin",
    "ota/s200_firmware_ota.bin",
];
pub const EXPECTED_TYPES: [u32; 6] = [4, 5, 3, 6, 1, 0];
pub const APOLLO_BOOTLOADER_BASE: u32 = 0x0041_0000;
pub const APOLLO_APPLICATION_BASE: u32 = 0x0043_8000;
pub const APOLLO_UPDATE_FLAG_ADDRESS: u32 = 0x007F_E000;
pub const UPDATE_FLAG: u32 = 0x5555_5555;
pub const VERSION: &str = "2.5.1.12";
pub const PREVIOUS_VERSION: &str = "2.5.0.14";
pub const PREVIOUS_BUNDLE_SHA256: &str =
    "f6a55cd1826634830cf054897c9e8dbfa56705054db7e71bafaef1af608b652e";
pub const PREVIOUS_MAIN_SHA256: &str =
    "9cdff7b287143c97ab47defa8f39a13b9aa5899c0b2847420770861d28ebffd9";
pub const PREVIOUS_MAIN_SIZE: usize = 3_808_116;
pub const BUNDLE_SHA256: &str = "1d839251ef2e765e5a67c6316e7154860a2c60978ef3fa3710488d1a2c5ba5ce";
pub const MAIN_SHA256: &str = "f2941280beab41f7b3ca0f17b6943910c42492767f963a1805d136f2fba82767";
pub const MAIN_SIZE: usize = 3_844_116;

pub fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub fn crc32(data: &[u8]) -> u32 {
    crc32_ieee_default(data)
}

pub fn crc32c(data: &[u8]) -> u32 {
    crate::crc::crc32c_default(data)
}

fn u32le(data: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        data[offset],
        data[offset + 1],
        data[offset + 2],
        data[offset + 3],
    ])
}

fn u32be(data: &[u8], offset: usize) -> u32 {
    u32::from_be_bytes([
        data[offset],
        data[offset + 1],
        data[offset + 2],
        data[offset + 3],
    ])
}

fn cstring(data: &[u8], offset: usize, max_len: usize) -> String {
    let end = (offset + max_len).min(data.len());
    let chunk = &data[offset.min(data.len())..end];
    let cut = chunk.iter().position(|b| *b == 0).unwrap_or(chunk.len());
    decode_ascii_replace(&chunk[..cut])
}

fn decode_ascii_replace(data: &[u8]) -> String {
    data.iter()
        .map(|b| if *b < 0x80 { *b as char } else { '\u{FFFD}' })
        .collect()
}

fn latin1(data: &[u8]) -> String {
    data.iter().map(|b| *b as char).collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MainInfo {
    pub declared_total_size: u32,
    pub flags: u8,
    pub crc32: u32,
    pub firmware_data_type: u32,
    pub run_base: u32,
    pub installed_image_size: u32,
    pub installed_image_end: u32,
    pub initial_stack_pointer: u32,
    pub reset_handler: u32,
    pub crc_check_enabled: bool,
}

impl MainInfo {
    pub fn to_json(&self) -> Value {
        json!({
            "declared_total_size": self.declared_total_size,
            "flags": self.flags,
            "crc32": self.crc32,
            "firmware_data_type": self.firmware_data_type,
            "run_base": self.run_base,
            "installed_image_size": self.installed_image_size,
            "installed_image_end": self.installed_image_end,
            "initial_stack_pointer": self.initial_stack_pointer,
            "reset_handler": self.reset_handler,
            "crc_check_enabled": self.crc_check_enabled,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Component {
    pub index: usize,
    pub entry_id: u32,
    pub type_id: u32,
    pub name: String,
    pub offset: usize,
    pub payload_size: usize,
    pub crc32c: u32,
    pub header: Vec<u8>,
    pub payload: Vec<u8>,
    pub main: Option<MainInfo>,
    pub bootloader_run_base: Option<u32>,
    pub case_image_size: Option<u32>,
}

impl Component {
    pub fn stored_size(&self) -> usize {
        self.header.len() + self.payload.len()
    }

    pub fn to_json(&self) -> Value {
        json!({
            "index": self.index,
            "entry_id": self.entry_id,
            "type_id": self.type_id,
            "name": self.name,
            "offset": self.offset,
            "payload_size": self.payload_size,
            "crc32c": format!("0x{:x}", self.crc32c),
            "main": self.main.as_ref().map(|m| m.to_json()),
            "bootloader_run_base": self.bootloader_run_base,
            "case_image_size": self.case_image_size,
        })
    }
}

#[derive(Debug, Clone)]
pub struct Bundle {
    pub version: String,
    pub bytes: Vec<u8>,
    pub sha256: String,
    pub components: Vec<Component>,
    pub main: Option<MainInfo>,
    pub case_image_size: Option<u32>,
    pub case_version: String,
    pub build_date: String,
    pub build_time: String,
    pub image_name: String,
}

impl Bundle {
    fn alias_name(name: &str) -> &str {
        match name {
            "main" | "firmware" => "ota/s200_firmware_ota.bin",
            "bootloader" | "boot" => "ota/s200_bootloader.bin",
            "codec" => "firmware/codec.bin",
            "ble" | "ble_em9305" => "firmware/ble_em9305.bin",
            "touch" => "firmware/touch.bin",
            "box" | "case" => "firmware/box.bin",
            other => other,
        }
    }

    pub fn component_by_name(&self, selector: &str) -> Result<&Component> {
        let target = Self::alias_name(selector);
        for comp in &self.components {
            if comp.name == target || comp.name.ends_with(&format!("/{target}")) {
                return Ok(comp);
            }
        }
        Err(EmulatorError::protocol(format!(
            "component {selector:?} not found"
        )))
    }

    pub fn component_by_int(&self, selector: i64) -> Result<&Component> {
        for comp in &self.components {
            if comp.index as i64 == selector
                || comp.type_id as i64 == selector
                || comp.entry_id as i64 == selector
            {
                return Ok(comp);
            }
        }
        let alias = match selector {
            0 => Some("main"),
            1 => Some("bootloader"),
            3 => Some("touch"),
            4 => Some("codec"),
            5 => Some("ble_em9305"),
            6 => Some("box"),
            _ => None,
        };
        if let Some(alias) = alias {
            return self.component_by_name(alias);
        }
        Err(EmulatorError::protocol(format!(
            "component {selector} not found"
        )))
    }

    pub fn component(&self, selector: &str) -> Result<&Component> {
        if let Ok(n) = selector.parse::<i64>() {
            self.component_by_int(n)
        } else {
            self.component_by_name(selector)
        }
    }

    pub fn payload(&self, selector: &str) -> Result<&[u8]> {
        Ok(&self.component(selector)?.payload)
    }

    pub fn main_component(&self) -> Option<&Component> {
        self.components
            .iter()
            .find(|c| c.type_id == 0 && c.main.is_some())
    }

    pub fn to_json(&self) -> Value {
        json!({
            "version": self.version,
            "image_name": self.image_name,
            "build_date": self.build_date,
            "build_time": self.build_time,
            "sha256": self.sha256,
            "components": self.components.iter().map(|c| c.to_json()).collect::<Vec<_>>(),
        })
    }
}

pub fn parse_main_preamble(payload: &[u8]) -> Result<MainInfo> {
    if payload.len() < 0x28 {
        return Err(EmulatorError::protocol("Apollo main preamble truncated"));
    }
    let size_and_flags = u32le(payload, 0);
    let declared = size_and_flags & 0x00FF_FFFF;
    let flags = ((size_and_flags >> 24) & 0xFF) as u8;
    if declared as usize != payload.len() {
        return Err(EmulatorError::protocol(format!(
            "Apollo main declared {declared} bytes, actual {}",
            payload.len()
        )));
    }
    if flags != 0x04 {
        return Err(EmulatorError::protocol(format!(
            "Apollo main flags {flags:02x} != 04"
        )));
    }
    for off in [0x08usize, 0x0C, 0x18, 0x1C] {
        if u32le(payload, off) != 0 {
            return Err(EmulatorError::protocol(format!(
                "Apollo main reserved word @{off:02x} not zero"
            )));
        }
    }
    let stored_crc = u32le(payload, 4);
    let calc_crc = crc32_ieee_default(&payload[8..]);
    if stored_crc != calc_crc {
        return Err(EmulatorError::protocol(format!(
            "Apollo main inner CRC-32 mismatch stored={stored_crc:08x} calc={calc_crc:08x}"
        )));
    }
    let data_type = u32le(payload, 0x10);
    if data_type != 0xCB {
        return Err(EmulatorError::protocol(format!(
            "Apollo main data type {data_type:x} != CB"
        )));
    }
    let run_base = u32le(payload, 0x14);
    if run_base != APOLLO_APPLICATION_BASE {
        return Err(EmulatorError::protocol(format!(
            "Apollo main runBase {run_base:08x} unexpected"
        )));
    }
    let installed_size = (payload.len() - 0x20) as u64;
    let installed_end = run_base as u64 + installed_size;
    if installed_size == 0 || installed_end > APOLLO_UPDATE_FLAG_ADDRESS as u64 {
        return Err(EmulatorError::protocol(
            "Apollo main ends beyond update flag",
        ));
    }
    let sp = u32le(payload, 0x20);
    let reset = u32le(payload, 0x24);
    let reset_addr = reset & !1;
    if (sp & 0xFF00_0000) != 0x2000_0000
        || (reset & 1) != 1
        || reset_addr < run_base
        || reset_addr as u64 >= installed_end
    {
        return Err(EmulatorError::protocol("Apollo main vector implausible"));
    }
    Ok(MainInfo {
        declared_total_size: declared,
        flags,
        crc32: stored_crc,
        firmware_data_type: data_type,
        run_base,
        installed_image_size: installed_size as u32,
        installed_image_end: installed_end as u32,
        initial_stack_pointer: sp,
        reset_handler: reset,
        crc_check_enabled: size_and_flags & (1 << 26) != 0,
    })
}

pub fn parse_apollo_main(payload: &[u8]) -> Result<MainInfo> {
    parse_main_preamble(payload)
}

fn parse_digits(text: &[char], pos: &mut usize, min: usize, max: usize) -> Option<String> {
    let start = *pos;
    while *pos < text.len() && text[*pos].is_ascii_digit() {
        *pos += 1;
    }
    let len = *pos - start;
    if len < min || len > max {
        return None;
    }
    Some(text[start..*pos].iter().collect())
}

fn find_bundle_version(text: &str) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let needle: Vec<char> = "s200_v".chars().collect();
    let mut i = 0usize;
    while i + needle.len() <= chars.len() {
        if chars[i..i + needle.len()] == needle[..] {
            let mut pos = i + needle.len();
            let mut parts = Vec::new();
            let mut ok = true;
            for part in 0..4 {
                if part > 0 {
                    if pos < chars.len() && chars[pos] == '.' {
                        pos += 1;
                    } else {
                        ok = false;
                        break;
                    }
                }
                match parse_digits(&chars, &mut pos, 1, usize::MAX) {
                    Some(s) => parts.push(s),
                    None => {
                        ok = false;
                        break;
                    }
                }
            }
            if ok {
                return Some(parts.join("."));
            }
        }
        i += 1;
    }
    None
}

fn find_case_version(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    for i in 0..chars.len() {
        if chars[i] != '1' && chars[i] != '2' {
            continue;
        }
        if i > 0 && chars[i - 1].is_ascii_digit() {
            continue;
        }
        let mut pos = i;
        let mut parts = Vec::new();
        parts.push(chars[pos].to_string());
        pos += 1;
        let mut ok = true;
        for _ in 0..2 {
            if pos < chars.len() && chars[pos] == '.' {
                pos += 1;
            } else {
                ok = false;
                break;
            }
            match parse_digits(&chars, &mut pos, 1, 3) {
                Some(s) => parts.push(s),
                None => {
                    ok = false;
                    break;
                }
            }
        }
        if !ok {
            continue;
        }
        if pos < chars.len() && chars[pos].is_ascii_digit() {
            continue;
        }
        return parts.join(".");
    }
    "Unknown".to_string()
}

fn parse_case(payload: &[u8]) -> Result<(u32, String)> {
    if payload.len() < 0x28 || &payload[..4] != b"EVEN" {
        return Err(EmulatorError::protocol(
            "Charging-case component missing EVEN wrapper",
        ));
    }
    let image_size = u32be(payload, 8);
    let stored_sum = u32be(payload, 12);
    if image_size as usize != payload.len() - 0x20 {
        return Err(EmulatorError::protocol(
            "Charging-case wrapper size mismatch",
        ));
    }
    let raw = &payload[0x20..];
    let mut total: u32 = 0;
    let mut i = 0usize;
    while i + 4 <= raw.len() {
        total = total.wrapping_add(u32be(raw, i));
        i += 4;
    }
    if total != stored_sum {
        return Err(EmulatorError::protocol("Charging-case checksum mismatch"));
    }
    if raw.len() < 8 {
        return Err(EmulatorError::protocol("Charging-case image truncated"));
    }
    let sp = u32le(raw, 0);
    let reset = u32le(raw, 4);
    if (sp & 0xFF00_0000) != 0x2000_0000 || (reset & 1) != 1 {
        return Err(EmulatorError::protocol("Charging-case vector implausible"));
    }
    let text = latin1(&raw[..raw.len().min(0x10000)]);
    let version = find_case_version(&text);
    Ok((image_size, version))
}

/// Parse and verify an EVENOTA bundle into typed structures.
pub fn parse_bundle_typed(data: &[u8]) -> Result<Bundle> {
    if !data.starts_with(EVENOTA_MAGIC) {
        return Err(EmulatorError::protocol("Not an EVENOTA firmware bundle"));
    }
    if data.len() < 0x40 {
        return Err(EmulatorError::protocol("EVENOTA header truncated"));
    }
    let count = u32le(data, 8) as usize;
    if count != 5 && count != 6 {
        return Err(EmulatorError::protocol(format!(
            "Expected 5 or 6 G2 components, got {count}"
        )));
    }
    let expected_names: Vec<&str> = if count == 6 {
        EXPECTED_COMPONENTS.to_vec()
    } else {
        EXPECTED_COMPONENTS
            .iter()
            .copied()
            .filter(|n| *n != "ota/s200_bootloader.bin")
            .collect()
    };
    let expected_types: Vec<u32> = if count == 6 {
        EXPECTED_TYPES.to_vec()
    } else {
        EXPECTED_TYPES.iter().copied().filter(|t| *t != 1).collect()
    };
    let toc_end = 0x40 + count * 16;
    let first_offset = toc_end + 16;
    if first_offset > data.len() || &data[toc_end..toc_end + 16] != EVENOTA_TRAILER {
        return Err(EmulatorError::protocol(
            "EVENOTA TOC trailer missing/corrupt",
        ));
    }
    let mut expected_offset = first_offset;
    let mut components = Vec::with_capacity(count);
    for index in 0..count {
        let toc = 0x40 + index * 16;
        let entry_id = u32le(data, toc);
        let offset = u32le(data, toc + 4) as usize;
        let stored_size = u32le(data, toc + 8) as usize;
        let toc_crc = u32le(data, toc + 12);
        if offset < toc_end
            || offset + stored_size > data.len()
            || offset + COMPONENT_HEADER_SIZE > data.len()
        {
            return Err(EmulatorError::protocol(format!(
                "Component {} outside bundle",
                index + 1
            )));
        }
        if offset != expected_offset {
            return Err(EmulatorError::protocol(format!(
                "Component {} not contiguous",
                index + 1
            )));
        }
        let payload_size = u32le(data, offset + 8) as usize;
        let echoed_crc = u32le(data, offset + 12);
        let type_id = u32le(data, offset + 0x24);
        let name = cstring(data, offset + 48, 80);
        if stored_size != payload_size + COMPONENT_HEADER_SIZE {
            return Err(EmulatorError::protocol(format!(
                "Component {} inconsistent size",
                if name.is_empty() {
                    index.to_string()
                } else {
                    name.clone()
                }
            )));
        }
        if name != expected_names[index] || type_id != expected_types[index] {
            return Err(EmulatorError::protocol(format!(
                "Unexpected G2 component topology at entry {}: {name} type={type_id}",
                index + 1
            )));
        }
        let header = data[offset..offset + COMPONENT_HEADER_SIZE].to_vec();
        let payload = data
            [offset + COMPONENT_HEADER_SIZE..offset + COMPONENT_HEADER_SIZE + payload_size]
            .to_vec();
        if payload.len() != payload_size {
            return Err(EmulatorError::protocol(format!(
                "Component {name} truncated"
            )));
        }
        let calc_crc = crc32c(&payload);
        if calc_crc != toc_crc || calc_crc != echoed_crc {
            return Err(EmulatorError::protocol(format!(
                "{name} failed CRC-32C: calc={calc_crc:08x} toc={toc_crc:08x} hdr={echoed_crc:08x}"
            )));
        }
        let mut main = None;
        let mut boot_base = None;
        let mut case_size = None;
        if type_id == 0 {
            main = Some(parse_main_preamble(&payload)?);
        } else if type_id == 1 {
            if payload.len() < 8 {
                return Err(EmulatorError::protocol("Bootloader truncated"));
            }
            let sp = u32le(&payload, 0);
            let reset = u32le(&payload, 4);
            let end = APOLLO_BOOTLOADER_BASE as u64 + payload.len() as u64;
            let reset_addr = reset & !1;
            if end > APOLLO_APPLICATION_BASE as u64
                || (sp & 0xFF00_0000) != 0x2000_0000
                || (reset & 1) != 1
                || reset_addr < APOLLO_BOOTLOADER_BASE
                || reset_addr as u64 >= end
            {
                return Err(EmulatorError::protocol(
                    "Apollo bootloader vector/region implausible",
                ));
            }
            boot_base = Some(APOLLO_BOOTLOADER_BASE);
        } else if type_id == 6 {
            let (size, _) = parse_case(&payload)?;
            case_size = Some(size);
        }
        components.push(Component {
            index,
            entry_id,
            type_id,
            name,
            offset,
            payload_size,
            crc32c: calc_crc,
            header,
            payload,
            main,
            bootloader_run_base: boot_base,
            case_image_size: case_size,
        });
        expected_offset = offset + stored_size;
    }
    if expected_offset != data.len() {
        return Err(EmulatorError::protocol(
            "EVENOTA table does not close at EOF",
        ));
    }
    let main_comp = components
        .iter()
        .find(|c| c.type_id == 0)
        .ok_or_else(|| EmulatorError::protocol("Missing Apollo main component"))?;
    let main_info = main_comp
        .main
        .clone()
        .ok_or_else(|| EmulatorError::protocol("Missing Apollo main component"))?;
    let case_comp = components
        .iter()
        .find(|c| c.type_id == 6)
        .ok_or_else(|| EmulatorError::protocol("Missing charging-case component"))?;
    let (case_size, case_version) = parse_case(&case_comp.payload)?;
    let head_text = latin1(&data[..data.len().min(0x400)]);
    let version = find_bundle_version(&head_text).unwrap_or_else(|| "Unknown".to_string());
    Ok(Bundle {
        version,
        sha256: sha256_hex(data),
        bytes: data.to_vec(),
        components,
        main: Some(main_info),
        case_image_size: Some(case_size),
        case_version,
        build_date: cstring(data, 0x10, 16),
        build_time: cstring(data, 0x20, 16),
        image_name: cstring(data, 0x30, 16),
    })
}

/// Parse an EVENOTA bundle and return the JSON shape the firmware inspector
/// expects.
pub fn parse_bundle(data: &[u8]) -> Result<Value> {
    Ok(parse_bundle_typed(data)?.to_json())
}

pub fn inspect_bundle(data: &[u8]) -> Result<Value> {
    parse_bundle(data)
}

pub fn parse_evenota(data: &[u8]) -> Result<Value> {
    parse_bundle(data)
}

pub fn verify_bundle(data: &[u8]) -> Result<Value> {
    parse_bundle(data)
}

pub fn assert_pinned_latest(bundle: &Bundle) -> Result<()> {
    assert_pinned(bundle, VERSION)
}

pub fn assert_pinned(bundle: &Bundle, version: &str) -> Result<()> {
    let (bundle_hash, main_hash, main_size) = match version {
        VERSION => (BUNDLE_SHA256, MAIN_SHA256, MAIN_SIZE),
        PREVIOUS_VERSION => (
            PREVIOUS_BUNDLE_SHA256,
            PREVIOUS_MAIN_SHA256,
            PREVIOUS_MAIN_SIZE,
        ),
        _ => return Err(EmulatorError::protocol("Unknown G2 firmware version")),
    };
    if bundle.version != version {
        return Err(EmulatorError::protocol(format!(
            "Bundle version {} != pinned {version}",
            bundle.version
        )));
    }
    if bundle.sha256 != bundle_hash || sha256_hex(&bundle.bytes) != bundle_hash {
        return Err(EmulatorError::protocol("Bundle SHA-256 not pinned"));
    }
    if bundle.components != parse_bundle_typed(&bundle.bytes)?.components {
        return Err(EmulatorError::protocol("Component differs from pinned bundle"));
    }
    if bundle.components.len() != 6 {
        return Err(EmulatorError::protocol(
            "Pinned bundle requires 6 components",
        ));
    }
    let main = bundle
        .main_component()
        .ok_or_else(|| EmulatorError::protocol("Missing Apollo main component"))?;
    if main.payload.len() != main_size {
        return Err(EmulatorError::protocol("Main component size mismatch"));
    }
    if sha256_hex(&main.payload) != main_hash {
        return Err(EmulatorError::protocol("Main component SHA-256 not pinned"));
    }
    Ok(())
}

pub fn extract_component_from_bundle(
    bundle: &Bundle,
    selector: &str,
    out_path: Option<&Path>,
) -> Result<Vec<u8>> {
    let comp = bundle.component(selector)?;
    if let Some(path) = out_path {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(path, &comp.payload)?;
    }
    Ok(comp.payload.clone())
}

pub fn extract_component(data: &[u8], selector: &str, out_path: Option<&Path>) -> Result<Vec<u8>> {
    let bundle = parse_bundle_typed(data)?;
    extract_component_from_bundle(&bundle, selector, out_path)
}

pub fn extract_all(data: &[u8], out_dir: &Path) -> Result<BTreeMap<String, PathBuf>> {
    let bundle = parse_bundle_typed(data)?;
    std::fs::create_dir_all(out_dir)?;
    let root = std::fs::canonicalize(out_dir).unwrap_or_else(|_| out_dir.to_path_buf());
    let mut written = BTreeMap::new();
    for comp in &bundle.components {
        let rel = Path::new(&comp.name);
        if !rel
            .components()
            .all(|c| matches!(c, PathComponent::Normal(_)))
        {
            return Err(EmulatorError::protocol(format!(
                "component path escapes destination: {}",
                comp.name
            )));
        }
        let target = root.join(rel);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&target, &comp.payload)?;
        written.insert(comp.name.clone(), target);
    }
    Ok(written)
}

/// Return the main image with its 32-byte OTA preamble stripped.
pub fn extract_main_from_bundle(data: &[u8]) -> Result<Vec<u8>> {
    let bundle = parse_bundle_typed(data)?;
    let comp = bundle
        .main_component()
        .or_else(|| bundle.components.iter().find(|c| c.main.is_some()))
        .ok_or_else(|| EmulatorError::protocol("EVENOTA bundle has no main firmware component"))?;
    if comp.payload.len() > 32 {
        Ok(comp.payload[32..].to_vec())
    } else {
        Ok(comp.payload.clone())
    }
}

// ---- BLE OTA AA-0x21 envelope --------------------------------------------

pub const OTA_SID_CONTROL: u8 = 0xC0;
pub const OTA_SID_BLOCK: u8 = 0xC1;
pub const OTA_SID_HEARTBEAT: u8 = 0x80;
pub const OTA_BLOCK_BYTES: usize = 4096;
pub const OTA_FRAG_BYTES: usize = 232;
pub const OTA_HEADER_SIZE: usize = 8;
pub const OTA_HEARTBEAT_PAYLOAD: [u8; 6] = [0x08, 0x0E, 0x10, 0x26, 0x6A, 0x00];

pub const OP_BEGIN: u8 = 0x00;
pub const OP_FILE_CHECK: u8 = 0x01;
pub const OP_BLOCK: u8 = 0x02;
pub const OP_END: u8 = 0x03;
pub const OP_NOTIFY: u8 = 0x04;

pub const OTA_STATUS: &[(u8, &str)] = &[
    (0, "SUCCESS"),
    (1, "HEADER_ERR"),
    (2, "PATH_ERR"),
    (3, "CRC_ERR"),
    (4, "TIMEOUT"),
    (5, "NO_RESOURCES"),
    (6, "FLASH_WRITE_ERR"),
    (7, "CHECK_FAIL"),
    (8, "UPDATING"),
    (9, "SYS_RESTART"),
    (10, "FAIL"),
];
pub const OTA_END_OK: [u8; 3] = [0, 8, 9];

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OtaAck {
    pub sequence: u8,
    pub sid: u8,
    pub flag: u8,
    pub opcode: u8,
    pub status: u8,
}

impl OtaAck {
    pub fn ok(&self) -> bool {
        self.status == 0
    }
    pub fn to_json(&self) -> Value {
        json!({
            "sequence": self.sequence,
            "sid": self.sid,
            "flag": self.flag,
            "opcode": self.opcode,
            "status": self.status,
        })
    }
}

pub fn ota_envelope(sid: u8, payload: &[u8], seq: u8) -> Vec<Vec<u8>> {
    let crc = crc16_ccitt_false_default(payload);
    let mut body = payload.to_vec();
    body.push((crc & 0xFF) as u8);
    body.push(((crc >> 8) & 0xFF) as u8);
    let total = ((body.len() + OTA_FRAG_BYTES - 1) / OTA_FRAG_BYTES).max(1);
    let mut frames = Vec::with_capacity(total);
    for i in 0..total {
        let start = i * OTA_FRAG_BYTES;
        let chunk = &body[start..(start + OTA_FRAG_BYTES).min(body.len())];
        let header = [
            0xAA,
            0x21,
            seq,
            (chunk.len() & 0xFF) as u8,
            (total & 0xFF) as u8,
            ((i + 1) & 0xFF) as u8,
            sid,
            0x00,
        ];
        let mut frame = Vec::with_capacity(header.len() + chunk.len());
        frame.extend_from_slice(&header);
        frame.extend_from_slice(chunk);
        frames.push(frame);
    }
    frames
}

pub fn envelope(sid: u8, payload: &[u8], seq: u8) -> Vec<Vec<u8>> {
    ota_envelope(sid, payload, seq)
}

pub fn ota_control(opcode: u8, data: &[u8], seq: u8) -> Vec<Vec<u8>> {
    let mut payload = vec![opcode];
    payload.extend_from_slice(data);
    ota_envelope(OTA_SID_CONTROL, &payload, seq)
}

pub fn ota_begin(seq: u8) -> Vec<Vec<u8>> {
    ota_control(OP_BEGIN, &[], seq)
}

pub fn ota_file_check(header: &[u8], seq: u8) -> Result<Vec<Vec<u8>>> {
    if header.len() != COMPONENT_HEADER_SIZE {
        return Err(EmulatorError::protocol(
            "component header must be 128 bytes",
        ));
    }
    Ok(ota_control(OP_FILE_CHECK, header, seq))
}

pub fn ota_end(seq: u8) -> Vec<Vec<u8>> {
    ota_control(OP_END, &[], seq)
}

pub fn ota_block(block: &[u8], seq: u8) -> Vec<Vec<u8>> {
    let mut out = ota_control(OP_BLOCK, &[], seq);
    out.extend(ota_envelope(OTA_SID_BLOCK, block, seq));
    out
}

pub fn ota_heartbeat(seq: u8) -> Vec<Vec<u8>> {
    ota_envelope(OTA_SID_HEARTBEAT, &OTA_HEARTBEAT_PAYLOAD, seq)
}

pub fn ota_ack_frame(seq: u8, sid: u8, opcode: u8, status: u8, flag: u8) -> Vec<u8> {
    let payload = [opcode, status];
    let crc = crc16_ccitt_false_default(&payload);
    vec![
        0xAA,
        0x12,
        seq,
        4,
        1,
        1,
        sid,
        flag,
        payload[0],
        payload[1],
        (crc & 0xFF) as u8,
        ((crc >> 8) & 0xFF) as u8,
    ]
}

pub fn parse_ota_ack(frame: &[u8]) -> Option<OtaAck> {
    if frame.len() < 10 {
        return None;
    }
    if frame[0] != 0xAA || frame[1] != 0x12 {
        return None;
    }
    let payload_len = frame[3] as i32 - 2;
    if payload_len < 2 {
        return None;
    }
    Some(OtaAck {
        sequence: frame[2],
        sid: frame[6],
        flag: frame[7],
        opcode: frame[8],
        status: frame[9],
    })
}

pub fn iter_ota_blocks(data: &[u8], block_size: usize) -> Result<Vec<(usize, usize, Vec<u8>)>> {
    if block_size == 0 {
        return Err(EmulatorError::protocol("block_size must be > 0"));
    }
    let total = if data.is_empty() {
        0
    } else {
        (data.len() + block_size - 1) / block_size
    };
    let mut out = Vec::with_capacity(total);
    for index in 0..total {
        let start = index * block_size;
        let end = (start + block_size).min(data.len());
        out.push((index, total, data[start..end].to_vec()));
    }
    Ok(out)
}

pub fn ota_component_verify(header: &[u8], payload: &[u8]) -> (bool, &'static str) {
    if header.len() != COMPONENT_HEADER_SIZE {
        return (false, "header");
    }
    let payload_size = u32le(header, 8) as usize;
    let expected_crc = u32le(header, 12);
    if payload.len() != payload_size {
        return (false, "size");
    }
    if crc32c(payload) != expected_crc {
        return (false, "crc");
    }
    (true, "ok")
}

// ---- EFS file service ------------------------------------------------------

pub const EFS_SEND_START: u8 = 0;
pub const EFS_SEND_DATA: u8 = 1;
pub const EFS_SEND_RESULT_CHECK: u8 = 2;
pub const EFS_EXPORT_START: u8 = 0;
pub const EFS_EXPORT_DATA: u8 = 1;
pub const EFS_EXPORT_RESULT_CHECK: u8 = 2;
pub const EFS_EXPORT_CANCEL: u8 = 3;
pub const EFS_CHUNK_SIZE: usize = 4096;
pub const EFS_START_SIZE: usize = 93;

pub const EFS_RSP: &[(u8, &str)] = &[
    (0, "SUCCESS"),
    (1, "START_ERR"),
    (2, "DATA_CRC_ERR"),
    (3, "FLASH_WRITE_ERR"),
    (4, "TIMEOUT"),
    (5, "NO_RESOURCES"),
    (6, "RESULT_CHECK_FAIL"),
    (7, "FAIL"),
    (8, "CANCEL"),
];

pub const EFS_FILE_TYPES: &[(u8, &str)] = &[
    (0, "notification_json_whitelist"),
    (1, "android_msg_json_notification"),
    (2, "export_only_2"),
    (3, "tracepoint_file"),
    (170, "other_file"),
];

pub const EFS_NOTIFICATION_PATH: &str = "user/notify_whitelist.json";
pub const EFS_NOTIFICATION_LIMIT: u32 = 0x2136;

pub fn efs_default_path(file_type: i64, explicit_path: Option<&str>) -> String {
    let _ = file_type;
    if let Some(path) = explicit_path {
        if !path.is_empty() {
            return path.to_string();
        }
    }
    EFS_NOTIFICATION_PATH.to_string()
}

pub fn efs_crc(data: &[u8]) -> u32 {
    crc32c(data)
}

/// Port of Python `build_efs_start(file_type, data=None, *, file_size=None,
/// crc=None, path=None)`. Omitted keyword arguments are `None`.
pub fn build_efs_start(
    file_type: i64,
    data: Option<&[u8]>,
    file_size: Option<u32>,
    crc: Option<u32>,
    path: Option<&str>,
) -> Vec<u8> {
    let data = data.unwrap_or(&[]);
    let file_size = file_size.unwrap_or(data.len() as u32);
    let crc = crc.unwrap_or_else(|| efs_crc(data));
    let resolved = efs_default_path(file_type, path);
    let mut out = vec![0u8; EFS_START_SIZE];
    out[0] = EFS_SEND_START;
    out[1..5].copy_from_slice(&(file_type as u32).to_le_bytes());
    out[5..9].copy_from_slice(&file_size.to_le_bytes());
    out[9..13].copy_from_slice(&crc.to_le_bytes());
    let encoded: Vec<u8> = resolved
        .chars()
        .map(|ch| if (ch as u32) < 128 { ch as u8 } else { b'?' })
        .take(79)
        .collect();
    out[13..13 + encoded.len()].copy_from_slice(&encoded);
    out
}

pub fn build_start_payload(
    file_type: i64,
    data: Option<&[u8]>,
    file_size: Option<u32>,
    crc: Option<u32>,
    path: Option<&str>,
) -> Vec<u8> {
    build_efs_start(file_type, data, file_size, crc, path)
}

pub fn parse_efs_start(payload: &[u8]) -> Result<Value> {
    if payload.len() < EFS_START_SIZE {
        return Err(EmulatorError::protocol(
            "EFS START payload shorter than 93 bytes",
        ));
    }
    let cid = payload[0];
    let file_type = u32le(payload, 1);
    let file_size = u32le(payload, 5);
    let crc = u32le(payload, 9);
    let raw_path = &payload[13..93];
    let cut = raw_path
        .iter()
        .position(|b| *b == 0)
        .unwrap_or(raw_path.len());
    let path = decode_ascii_replace(&raw_path[..cut]);
    Ok(json!({
        "cid": cid,
        "file_type": file_type,
        "file_size": file_size,
        "crc": crc,
        "path": path,
    }))
}

pub fn parse_start_payload(payload: &[u8]) -> Result<Value> {
    parse_efs_start(payload)
}

pub fn build_efs_send_data_header() -> Vec<u8> {
    vec![EFS_SEND_DATA]
}

pub fn build_efs_result_check() -> Vec<u8> {
    vec![EFS_SEND_RESULT_CHECK]
}

pub fn efs_chunks(data: &[u8], chunk_size: usize) -> Result<Vec<Vec<u8>>> {
    if chunk_size == 0 {
        return Err(EmulatorError::protocol("chunk_size must be > 0"));
    }
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < data.len() {
        let end = (i + chunk_size).min(data.len());
        out.push(data[i..end].to_vec());
        i = end;
    }
    Ok(out)
}

pub fn chunks(data: &[u8], chunk_size: usize) -> Result<Vec<Vec<u8>>> {
    efs_chunks(data, chunk_size)
}

pub fn build_efs_export_command(cid: u8, data: &[u8]) -> Vec<u8> {
    let mut out = vec![cid];
    out.extend_from_slice(data);
    out
}

pub fn build_export_start_payload(cid: u8, data: &[u8]) -> Vec<u8> {
    build_efs_export_command(cid, data)
}

pub fn parse_efs_send_response(payload: &[u8]) -> Option<Value> {
    if payload.len() < 2 {
        return None;
    }
    Some(json!({
        "cid": payload[0],
        "rsp": payload[1],
        "ok": payload[1] == 0,
        "extra": bytes_to_json(&payload[2..]),
    }))
}

pub fn parse_efs_export_response(payload: &[u8]) -> Option<Value> {
    parse_efs_send_response(payload)
}

pub fn efs_response(cid: u8, rsp: u8, extra: &[u8]) -> Vec<u8> {
    let mut out = vec![cid, rsp];
    out.extend_from_slice(extra);
    out
}
