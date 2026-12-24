//! Canonical wire-event metadata of the Renode backend.

use crate::util::bytes_to_hex;
use serde_json::{Value, json};

pub const G2_CONTROL_SERVICE: &str = "5450";
pub const G2_CONTROL_WRITE: &str = "5401";
pub const G2_CONTROL_NOTIFY: &str = "5402";
pub const G2_RENDER_SERVICE: &str = "6450";
pub const G2_MIC_NOTIFY: &str = "6402";
pub const G2_FILE_SERVICE: &str = "7450";
pub const G2_FILE_WRITE: &str = "7401";
pub const G2_FILE_NOTIFY: &str = "7402";
pub const G2_OTA_SERVICE: &str = "1001";
pub const G2_OTA_WRITE: &str = "0001";
pub const G2_OTA_NOTIFY: &str = "0002";
pub const R1_MAIN_SERVICE: &str = "BAE80001";
pub const R1_MAIN_WRITE: &str = "BAE80012";
pub const R1_MAIN_NOTIFY: &str = "BAE80013";
pub const R1_DFU_SERVICE: &str = "FE59";
pub const R1_DFU_CONTROL: &str = "8EC90001";
pub const R1_DFU_PACKET: &str = "8EC90002";
pub const R1_DFU_BUTTONLESS: &str = "8EC90003";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GattCoordinates {
    pub device: &'static str,
    pub peer: &'static str,
    pub service: &'static str,
    pub characteristic: &'static str,
}

impl GattCoordinates {
    pub const fn g2_right_notify() -> Self {
        Self {
            device: "g2",
            peer: "g2_r",
            service: G2_CONTROL_SERVICE,
            characteristic: G2_CONTROL_NOTIFY,
        }
    }

    pub const fn g2_left_command_notify() -> Self {
        Self {
            device: "g2",
            peer: "g2_l",
            service: G2_CONTROL_SERVICE,
            characteristic: G2_CONTROL_NOTIFY,
        }
    }

    pub const fn g2_left_mic_notify() -> Self {
        Self {
            device: "g2",
            peer: "g2_l",
            service: G2_RENDER_SERVICE,
            characteristic: G2_MIC_NOTIFY,
        }
    }

    const fn g2_ota(peer: &'static str, characteristic: &'static str) -> Self {
        Self {
            device: "g2",
            peer,
            service: G2_OTA_SERVICE,
            characteristic,
        }
    }

    /// `g2_r_file` / `g2_l_file`: the G2 file service (7450) of one side.
    fn g2_file_channel(channel: &str, characteristic: &'static str) -> Option<Self> {
        let peer = match channel {
            "g2_r_file" => "g2_r",
            "g2_l_file" => "g2_l",
            _ => return None,
        };
        Some(Self {
            device: "g2",
            peer,
            service: G2_FILE_SERVICE,
            characteristic,
        })
    }

    /// `g2_r_ota` / `g2_l_ota`: the G2 OTA data service (1001) of one side.
    fn g2_ota_channel(channel: &str, characteristic: &'static str) -> Option<Self> {
        match channel {
            "g2_r_ota" => Some(Self::g2_ota("g2_r", characteristic)),
            "g2_l_ota" => Some(Self::g2_ota("g2_l", characteristic)),
            _ => None,
        }
    }

    pub const fn r1_main_notify() -> Self {
        Self {
            device: "r1",
            peer: "r1",
            service: R1_MAIN_SERVICE,
            characteristic: R1_MAIN_NOTIFY,
        }
    }

    pub const fn r1_dfu_control_notify() -> Self {
        Self {
            device: "r1",
            peer: "r1",
            service: R1_DFU_SERVICE,
            characteristic: R1_DFU_CONTROL,
        }
    }

    pub const fn r1_dfu_packet_notify() -> Self {
        Self {
            device: "r1",
            peer: "r1",
            service: R1_DFU_SERVICE,
            characteristic: R1_DFU_PACKET,
        }
    }

    pub const fn r1_dfu_buttonless_notify() -> Self {
        Self {
            device: "r1",
            peer: "r1",
            service: R1_DFU_SERVICE,
            characteristic: R1_DFU_BUTTONLESS,
        }
    }

    pub const fn g2_right_write() -> Self {
        Self {
            device: "g2",
            peer: "g2_r",
            service: G2_CONTROL_SERVICE,
            characteristic: G2_CONTROL_WRITE,
        }
    }

    pub const fn g2_left_write() -> Self {
        Self {
            device: "g2",
            peer: "g2_l",
            service: G2_CONTROL_SERVICE,
            characteristic: G2_CONTROL_WRITE,
        }
    }

    pub const fn r1_main_write() -> Self {
        Self {
            device: "r1",
            peer: "r1",
            service: R1_MAIN_SERVICE,
            characteristic: R1_MAIN_WRITE,
        }
    }

    /// Resolve incoming write coordinates from the transport route and the raw
    /// frame itself. Unframed G2 L microphone packets use the raw mic marker
    /// (0xCC/0xCD), never frame length.
    pub fn for_incoming(device: &str, channel: &str, raw: &[u8]) -> Self {
        let channel = channel.trim().to_ascii_lowercase();
        let device = device.trim().to_ascii_lowercase();
        if channel.contains("dfu") || channel.contains("8ec900") || channel == "buttonless" {
            if channel.contains("8ec90003") || channel.contains("buttonless") {
                return Self::r1_dfu_buttonless_notify();
            }
            if channel.contains("8ec90002")
                || matches!(channel.as_str(), "packet" | "dfu_packet" | "dfu-packet")
            {
                return Self::r1_dfu_packet_notify();
            }
            return Self::r1_dfu_control_notify();
        }
        if device.starts_with("r1")
            || device == "ring"
            || channel == "r1"
            || channel.starts_with("bae800")
        {
            return Self::r1_main_write();
        }
        if let Some(ota) = Self::g2_ota_channel(&channel, G2_OTA_WRITE) {
            return ota;
        }
        if let Some(file) = Self::g2_file_channel(&channel, G2_FILE_WRITE) {
            return file;
        }
        let is_left = matches!(channel.as_str(), "g2_l" | "g2_left" | "g2l" | "left");
        if is_left {
            if matches!(raw.first(), Some(0xCC | 0xCD)) {
                return Self::g2_left_mic_notify();
            }
            return Self::g2_left_write();
        }
        Self::g2_right_write()
    }

    /// Resolve outgoing frame coordinates from the transport route and the raw
    /// frame itself. G2 L microphone frames are identified by the raw mic marker
    /// (0xCC/0xCD), never by frame length.
    pub fn for_outgoing(device: &str, channel: &str, raw: &[u8]) -> Self {
        let channel = channel.trim().to_ascii_lowercase();
        let device = device.trim().to_ascii_lowercase();
        if channel.contains("dfu") || channel.contains("8ec900") || channel == "buttonless" {
            if channel.contains("8ec90003") || channel.contains("buttonless") {
                return Self::r1_dfu_buttonless_notify();
            }
            if channel.contains("8ec90002")
                || matches!(channel.as_str(), "packet" | "dfu_packet" | "dfu-packet")
            {
                return Self::r1_dfu_packet_notify();
            }
            return Self::r1_dfu_control_notify();
        }
        if device.starts_with("r1")
            || device == "ring"
            || channel == "r1"
            || channel.starts_with("bae800")
        {
            return Self::r1_main_notify();
        }
        if let Some(ota) = Self::g2_ota_channel(&channel, G2_OTA_NOTIFY) {
            return ota;
        }
        if let Some(file) = Self::g2_file_channel(&channel, G2_FILE_NOTIFY) {
            return file;
        }
        let is_left = matches!(channel.as_str(), "g2_l" | "g2_left" | "g2l" | "left");
        if is_left {
            if matches!(raw.first(), Some(0xCC | 0xCD)) {
                return Self::g2_left_mic_notify();
            }
            return Self::g2_left_command_notify();
        }
        Self::g2_right_notify()
    }
}

fn wire_data(channel: &str, raw: &[u8], coordinates: GattCoordinates) -> Value {
    json!({
        "channel": channel,
        "peer": coordinates.peer,
        "service": coordinates.service,
        "characteristic": coordinates.characteristic,
        "length": raw.len(),
        "hex": bytes_to_hex(raw),
    })
}

pub fn wire_out_data(
    channel: &str,
    raw: &[u8],
    coordinates: GattCoordinates,
    reason: Option<&str>,
) -> Value {
    let mut data = wire_data(channel, raw, coordinates);
    if let Some(reason) = reason
        && let Some(obj) = data.as_object_mut()
    {
        obj.insert("reason".into(), json!(reason));
    }
    data
}

pub fn wire_in_data(channel: &str, raw: &[u8], coordinates: GattCoordinates) -> Value {
    wire_data(channel, raw, coordinates)
}
