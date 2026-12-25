//! The commands a scenario sends to the devices, as the `scenario_run` op each one is.

use crate::backend::renode::check_injection;
use crate::input::DeviceInput;
use crate::session::{MAX_ADVANCE_MS, MAX_SCREENSHOT_SCALE};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Device {
    G2,
    R1,
}

impl Device {
    pub fn name(self) -> &'static str {
        match self {
            Self::G2 => "g2",
            Self::R1 => "r1",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    G2,
    R1,
    All,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Variant {
    Firmware,
    App,
}

/// A command word or number, as `send` accepts both.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Word {
    Number(u16),
    Name(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Reset {
        #[serde(skip_serializing_if = "Option::is_none")]
        device: Option<Target>,
    },
    Advance {
        ms: u32,
    },
    Inject {
        device: Device,
        kind: String,
        #[serde(default)]
        payload: Map<String, Value>,
    },
    G2Send {
        sid: Word,
        #[serde(skip_serializing_if = "Option::is_none")]
        payload: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        flags: Option<u8>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sync_id: Option<u8>,
        #[serde(skip_serializing_if = "Option::is_none")]
        mtu: Option<u16>,
    },
    G2Message {
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        sid: Option<Word>,
        #[serde(default)]
        fields: Map<String, Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        flags: Option<u8>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sync_id: Option<u8>,
    },
    R1Send {
        module: Word,
        cmd: Word,
        sub: Word,
        #[serde(skip_serializing_if = "Option::is_none")]
        payload: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        status: Option<u8>,
        #[serde(skip_serializing_if = "Option::is_none")]
        serial: Option<u16>,
        #[serde(skip_serializing_if = "Option::is_none")]
        variant: Option<Variant>,
    },
    Screenshot {
        #[serde(skip_serializing_if = "Option::is_none")]
        device: Option<Device>,
        path: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        scale: Option<usize>,
    },
}

impl From<DeviceInput> for Command {
    fn from(input: DeviceInput) -> Self {
        let (device, kind, payload) = input.injection();
        let Value::Object(payload) = payload else {
            unreachable!("an injection payload is an object");
        };
        Self::Inject {
            device: if device == "r1" {
                Device::R1
            } else {
                Device::G2
            },
            kind: kind.into(),
            payload,
        }
    }
}

impl Command {
    /// The op name in scenario files and reports.
    pub fn op(&self) -> &'static str {
        match self {
            Self::Reset { .. } => "reset",
            Self::Advance { .. } => "advance",
            Self::Inject { .. } => "inject",
            Self::G2Send { .. } => "g2_send",
            Self::G2Message { .. } => "g2_message",
            Self::R1Send { .. } => "r1_send",
            Self::Screenshot { .. } => "screenshot",
        }
    }

    /// The one device this command needs; `None` when it takes whatever runs.
    pub fn device(&self) -> Option<Device> {
        match self {
            Self::Reset { device } => match device {
                Some(Target::G2) => Some(Device::G2),
                Some(Target::R1) => Some(Device::R1),
                Some(Target::All) | None => None,
            },
            Self::Advance { .. } => None,
            Self::Inject { device, .. } => Some(*device),
            Self::G2Send { .. } | Self::G2Message { .. } => Some(Device::G2),
            Self::R1Send { .. } => Some(Device::R1),
            Self::Screenshot { device, .. } => Some(device.unwrap_or(Device::G2)),
        }
    }

    /// As a step of a `scenario_run` request.
    pub fn to_json(&self) -> Value {
        serde_json::to_value(self).expect("a command is plain JSON")
    }

    /// What the types cannot say.
    pub(super) fn validate(&self) -> Result<(), String> {
        match self {
            Self::Advance { ms } if i64::from(*ms) > MAX_ADVANCE_MS => {
                Err(format!("\"ms\" exceeds {MAX_ADVANCE_MS}"))
            }
            Self::Inject {
                device,
                kind,
                payload,
            } => check_injection(device.name(), kind, payload),
            Self::G2Message { message, .. } if message.trim().is_empty() => {
                Err("\"message\" must not be empty".into())
            }
            Self::Screenshot { path, .. } if path.trim().is_empty() => {
                Err("\"path\" must not be empty".into())
            }
            Self::Screenshot {
                scale: Some(scale), ..
            } if !(1..=MAX_SCREENSHOT_SCALE).contains(scale) => {
                Err(format!("\"scale\" must be 1..={MAX_SCREENSHOT_SCALE}"))
            }
            _ => Ok(()),
        }
    }
}
