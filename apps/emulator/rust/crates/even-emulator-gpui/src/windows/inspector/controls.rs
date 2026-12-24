//! The injection controls: the sensor levels, switches and one-shot events each device offers.

use super::Device;
use crate::model;
use serde_json::{Value, json};

/// What a control injects: the injection kind and its payload.
pub(super) type Injection = (&'static str, Value);

/// A sensor level a slider sets. The level is injected when the slider is released.
pub(super) struct Level {
    pub(super) id: &'static str,
    pub(super) device: Device,
    pub(super) label: &'static str,
    pub(super) min: f32,
    pub(super) max: f32,
    pub(super) step: f32,
    pub(super) initial: f32,
    pub(super) decimals: usize,
    pub(super) unit: &'static str,
    /// Where the device's snapshot reports the current level.
    pub(super) reads: &'static [&'static str],
    pub(super) inject: fn(f32) -> Injection,
}

impl Level {
    pub(super) fn format(&self, value: f32) -> String {
        format!("{:.*}{}", self.decimals, value, self.unit)
    }
}

/// An on/off state a switch sets as soon as it is toggled.
pub(super) struct Toggle {
    pub(super) id: &'static str,
    pub(super) device: Device,
    pub(super) label: &'static str,
    pub(super) reads: &'static [&'static str],
    pub(super) inject: fn(bool) -> Injection,
}

/// A one-shot event a button sends.
pub(super) struct Trigger {
    pub(super) id: &'static str,
    pub(super) device: Device,
    pub(super) label: &'static str,
    pub(super) inject: fn() -> Injection,
}

pub(super) const LEVELS: [Level; 10] = [
    Level {
        id: "g2-light",
        device: Device::G2,
        label: "Ambient light",
        min: 0.,
        max: 4000.,
        step: 50.,
        initial: 100.,
        decimals: 0,
        unit: " lux",
        reads: &["als", "lux"],
        inject: |lux| ("als", json!({ "lux": lux.round() as i64 })),
    },
    Level {
        id: "g2-battery",
        device: Device::G2,
        label: "Battery",
        min: 0.,
        max: 100.,
        step: 1.,
        initial: 84.,
        decimals: 0,
        unit: "%",
        reads: &["battery", "soc"],
        inject: |level| {
            let level = level.round() as i64;
            (
                "battery",
                json!({ "left": level, "right": level, "soc": level }),
            )
        },
    },
    Level {
        id: "g2-pitch",
        device: Device::G2,
        label: "IMU pitch",
        min: -90.,
        max: 90.,
        step: 1.,
        initial: 0.,
        decimals: 0,
        unit: "°",
        reads: &["imu", "angle"],
        inject: |pitch| ("imu", json!({ "pitch": pitch })),
    },
    Level {
        id: "g2-mic-gain",
        device: Device::G2,
        label: "Mic gain",
        min: 0.,
        max: 60.,
        step: 1.,
        initial: 30.,
        decimals: 0,
        unit: "",
        reads: &["mic", "gain"],
        inject: |gain| ("mic_gain", json!({ "gain": gain.round() as i64 })),
    },
    Level {
        id: "r1-battery",
        device: Device::R1,
        label: "Battery",
        min: 0.,
        max: 100.,
        step: 1.,
        initial: 80.,
        decimals: 0,
        unit: "%",
        reads: &["battery"],
        inject: |level| ("battery", json!({ "percent": level.round() as i64 })),
    },
    Level {
        id: "r1-heart-rate",
        device: Device::R1,
        label: "Heart rate",
        min: 30.,
        max: 220.,
        step: 1.,
        initial: 72.,
        decimals: 0,
        unit: " bpm",
        reads: &["vitals", "hr"],
        inject: |bpm| ("set_hr", json!({ "value": bpm.round() as i64 })),
    },
    Level {
        id: "r1-blood-oxygen",
        device: Device::R1,
        label: "Blood oxygen",
        min: 70.,
        max: 100.,
        step: 1.,
        initial: 98.,
        decimals: 0,
        unit: "%",
        reads: &["vitals", "spo2"],
        inject: |percent| ("set_spo2", json!({ "value": percent.round() as i64 })),
    },
    Level {
        id: "r1-hrv",
        device: Device::R1,
        label: "HRV",
        min: 0.,
        max: 200.,
        step: 1.,
        initial: 45.,
        decimals: 0,
        unit: " ms",
        reads: &["vitals", "hrv"],
        inject: |ms| ("set_hrv", json!({ "value": ms.round() as i64 })),
    },
    Level {
        id: "r1-temperature",
        device: Device::R1,
        label: "Temperature",
        min: 30.,
        max: 42.,
        step: 0.1,
        initial: 36.6,
        decimals: 1,
        unit: " °C",
        reads: &["vitals", "temp"],
        inject: |celsius| {
            let celsius = (f64::from(celsius) * 10.).round() / 10.;
            ("set_temp", json!({ "value": celsius }))
        },
    },
    Level {
        id: "r1-steps",
        device: Device::R1,
        label: "Steps",
        min: 0.,
        max: 20000.,
        step: 100.,
        initial: 1000.,
        decimals: 0,
        unit: "",
        reads: &["steps"],
        inject: |steps| ("set_steps", json!({ "value": steps.round() as i64 })),
    },
];

pub(super) const TOGGLES: [Toggle; 3] = [
    Toggle {
        id: "g2-case-lid",
        device: Device::G2,
        label: "Case lid open",
        reads: &["case", "lid_status"],
        inject: |open| ("case_lid", json!({ "lid_status": u8::from(open) })),
    },
    Toggle {
        id: "g2-charging",
        device: Device::G2,
        label: "Charging",
        reads: &["charging"],
        inject: |on| ("charging", json!({ "charging": on })),
    },
    Toggle {
        id: "r1-charging",
        device: Device::R1,
        label: "Charging",
        reads: &["charging"],
        inject: |on| ("charging", json!({ "charging": on })),
    },
];

pub(super) const TRIGGERS: [Trigger; 7] = [
    Trigger {
        id: "g2-head-up",
        device: Device::G2,
        label: "Head up",
        inject: || ("head_up", json!({ "angle": 30 })),
    },
    Trigger {
        id: "g2-head-down",
        device: Device::G2,
        label: "Head down",
        inject: || ("head_down", json!({ "angle": -45 })),
    },
    Trigger {
        id: "g2-mic-frame",
        device: Device::G2,
        label: "Mic frame",
        inject: || ("mic_pcm", json!({ "data": mic_tone_hex(), "lens": "auto" })),
    },
    Trigger {
        id: "g2-hey-even",
        device: Device::G2,
        label: "Hey Even",
        inject: || {
            (
                "hey_even",
                json!({ "trigger_source": 1, "display_layer": 1 }),
            )
        },
    },
    Trigger {
        id: "r1-sleep-start",
        device: Device::R1,
        label: "Start sleep",
        inject: || ("sleep_start", json!({})),
    },
    Trigger {
        id: "r1-sleep-end",
        device: Device::R1,
        label: "End sleep",
        inject: || ("sleep_end", json!({})),
    },
    Trigger {
        id: "r1-dfu-mode",
        device: Device::R1,
        label: "Enter DFU mode",
        inject: || ("dfu_mode", json!({})),
    },
];

/// 10 ms of a 1 kHz tone, 16 kHz PCM16LE mono: Renode feeds it to the firmware's I2S path.
fn mic_tone_hex() -> String {
    let samples: Vec<u8> = (0..160)
        .flat_map(|i| {
            let phase = i as f64 * std::f64::consts::TAU * 1000. / 16000.;
            ((phase.sin() * 8000.) as i16).to_le_bytes()
        })
        .collect();
    model::hex_encode(&samples)
}
