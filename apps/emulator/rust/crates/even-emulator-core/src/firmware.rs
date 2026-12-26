//! Firmware container inspection (EVENOTA bundle, Nordic DFU init packet, raw binary).

use crate::errors::Result;
use crate::util::bytes_to_hex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;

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

pub fn sha256_file(path: &Path) -> Result<String> {
    let data = std::fs::read(path)?;
    Ok(sha256_hex(&data))
}

pub fn inspect(path: &Path) -> Result<Value> {
    let data = std::fs::read(path)?;
    let mut out = json!({
        "path": path.to_string_lossy(),
        "size": data.len(),
        "sha256": sha256_hex(&data),
    });
    if data.starts_with(b"EVENOTA\0") {
        out["kind"] = json!("EVENOTA");
        out["bundle"] = crate::g2::ota::inspect_bundle(&data)?;
    } else if path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.ends_with(".dat"))
        .unwrap_or(false)
    {
        out["kind"] = json!("NordicDFUInitPacket");
        out["init"] = crate::r1::dfu::inspect_init_packet(&data)?;
    } else if path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.ends_with(".bin"))
        .unwrap_or(false)
    {
        out["kind"] = json!("raw-binary");
        if let Some(version) = crate::r1::dfu::application_version(&data) {
            out["version"] = json!(version);
        }
        let header = &data[..data.len().min(32)];
        out["header_hex"] = json!(bytes_to_hex(header));
        if data.len() >= 8 {
            let sp = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
            let reset = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
            out["vector_table"] = json!({
                "initial_sp": format!("0x{sp:08x}"),
                "reset": format!("0x{reset:08x}"),
            });
        }
    }
    Ok(out)
}
