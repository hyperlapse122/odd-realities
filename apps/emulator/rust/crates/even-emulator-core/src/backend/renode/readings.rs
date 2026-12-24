//! Values the workbench shows, taken only from what the firmware itself reported.

use crate::g2::ota::{self, OtaAck};
use crate::r1::frame;
use serde_json::{Value, json};

const MODULE_SYSTEM: u8 = 1;
const MODULE_HEALTH: u8 = 2;
/// Offset of the newest value in a daily report: count, timezone, base time and value time
/// come first.
const DAILY_LATEST: usize = 11;

/// The newest values the ring firmware sent or logged. `None` until it reports one.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct RingReadings {
    battery: Option<u8>,
    charging: Option<bool>,
    wear: Option<bool>,
    hr: Option<u8>,
    spo2: Option<u8>,
    hrv: Option<u16>,
    steps: Option<u32>,
    temp_milli_c: Option<i32>,
}

impl RingReadings {
    pub(crate) fn notification(&mut self, raw: &[u8]) {
        let Ok(frame) = frame::decode_lenient_struct(raw, Some("firmware")) else {
            return;
        };
        let data = &frame.payload;
        match (frame.module, frame.cmd, frame.sub) {
            (MODULE_SYSTEM, 0, 1) => {
                self.battery = data.first().copied().or(self.battery);
                match data.get(1) {
                    Some(1) => self.charging = Some(true),
                    Some(2) => self.charging = Some(false),
                    _ => {}
                }
            }
            (MODULE_SYSTEM, 0, 3) => match data.first() {
                Some(1) => self.wear = Some(false),
                Some(3) => self.wear = Some(true),
                _ => {}
            },
            (MODULE_HEALTH, 1, 1) => self.hr = nonzero(data, DAILY_LATEST).or(self.hr),
            (MODULE_HEALTH, 2, 1) => self.spo2 = nonzero(data, DAILY_LATEST).or(self.spo2),
            (MODULE_HEALTH, 4, 1) => {
                if let Some(&[lo, hi]) = data.get(DAILY_LATEST..DAILY_LATEST + 2) {
                    self.hrv = Some(u16::from_le_bytes([lo, hi]));
                }
            }
            (MODULE_HEALTH, 5, 2) => {
                if let Some(&[a, b, c, d]) = data.get(6..10) {
                    self.steps = Some(u32::from_le_bytes([a, b, c, d]));
                }
            }
            _ => {}
        }
    }

    pub(crate) fn log(&mut self, line: &str) {
        // `battery:84, voltage:4110, status:0, type:0`, from boot on; the phone gets it only on a
        // change.
        if line.contains(", voltage:")
            && let Some(percent) = number_after(line, "battery:")
        {
            self.battery = Some(percent);
        }
        if let Some(worn) = number_after::<u8>(line, "wear_status:") {
            self.wear = Some(worn != 0);
        }
        if line.contains("all_kcal:")
            && let Some(steps) = number_after(line, "steps:")
        {
            self.steps = Some(steps);
        }
        if line.contains("[TEMP] result")
            && let Some(temp) = number_after(line, "min0=")
        {
            self.temp_milli_c = Some(temp);
        }
    }

    pub(crate) fn to_json(&self) -> Value {
        json!({
            "battery": self.battery,
            "charging": self.charging,
            "wear": self.wear,
            "steps": self.steps,
            "vitals": {
                "hr": self.hr,
                "spo2": self.spo2,
                "hrv": self.hrv,
                "temp": self.temp_milli_c.map(|milli| f64::from(milli) / 1000.0),
            },
        })
    }
}

fn nonzero(data: &[u8], at: usize) -> Option<u8> {
    data.get(at).copied().filter(|value| *value != 0)
}

fn number_after<T: std::str::FromStr>(line: &str, key: &str) -> Option<T> {
    let rest = line[line.find(key)? + key.len()..].trim_start();
    let end = rest
        .find(|c: char| !c.is_ascii_digit() && c != '-')
        .unwrap_or(rest.len());
    rest[..end].parse().ok()
}

/// A G2 update as the phone's writes and the firmware's acknowledgements show it.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct OtaTransfer {
    active: bool,
    size: u64,
    received: u64,
    last_status: Option<u8>,
}

impl OtaTransfer {
    pub(crate) fn sent(&mut self, frame: &[u8]) {
        if frame.len() >= 21
            && frame[6] == ota::OTA_SID_CONTROL
            && frame[8] == ota::OP_FILE_CHECK
            && let Ok(size) = <[u8; 4]>::try_from(&frame[17..21])
        {
            self.size = u32::from_le_bytes(size).into();
            self.received = 0;
        }
    }

    pub(crate) fn acknowledged(&mut self, ack: &OtaAck) {
        self.last_status = Some(ack.status);
        match ack.opcode {
            ota::OP_BEGIN if ack.ok() => {
                *self = Self {
                    active: true,
                    last_status: self.last_status,
                    ..Self::default()
                }
            }
            ota::OP_BLOCK if ack.ok() => {
                self.received = (self.received + ota::OTA_BLOCK_BYTES as u64).min(self.size);
            }
            ota::OP_END => {
                self.active = false;
                if !ota::OTA_END_OK.contains(&ack.status) {
                    self.received = 0;
                }
            }
            _ => {}
        }
    }

    /// The phone left: the firmware drops an update that has not ended.
    pub(crate) fn abandoned(&mut self) {
        if std::mem::take(&mut self.active) {
            self.received = 0;
        }
    }

    pub(crate) fn to_json(&self) -> Value {
        json!({
            "active": self.active,
            "progress": (self.received * 100).checked_div(self.size).unwrap_or(0),
            "last_status": self.last_status,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(module: u8, cmd: u8, sub: u8, payload: &str) -> Vec<u8> {
        let payload = crate::util::hex_to_bytes(payload).unwrap();
        frame::encode_v2(module, cmd, sub, &payload, 1, 2, "firmware").unwrap()
    }

    /// Payloads captured from the R1 2.5.0.0005 firmware.
    #[test]
    fn ring_readings_come_from_firmware_reports_and_logs() {
        let mut ring = RingReadings::default();
        assert!(ring.to_json()["battery"].is_null());
        ring.log("R1LOGS|3|[RING]battery:84, voltage:4110, status:0, type:0");
        assert_eq!(ring.to_json()["battery"], 84);
        ring.notification(&report(1, 0, 1, "1f010100000000"));
        ring.notification(&report(1, 0, 3, "03"));
        ring.notification(&report(2, 1, 1, "00e001808fffff0000000048000000000000"));
        ring.notification(&report(2, 2, 1, "00e001808fffff000000006000000000"));
        ring.notification(&report(2, 4, 1, "00e001808fffff000000004000000000000000"));
        ring.log("R1LOGS|3|[TEMP] result cnt=2 min0=30500 max0=30500");
        ring.log("R1LOGS|3|all_kcal:12, steps:4321, act:3");
        assert_eq!(
            ring.to_json(),
            json!({"battery": 31, "charging": true, "wear": true, "steps": 4321,
                "vitals": {"hr": 72, "spo2": 96, "hrv": 64, "temp": 30.5}})
        );
        ring.log("R1LOGS|3|wear_status:0");
        assert_eq!(ring.to_json()["wear"], false);
        ring.notification(&report(1, 0, 1, "54020100000000"));
        assert_eq!(ring.to_json()["charging"], false);
    }

    #[test]
    fn ota_progress_follows_acknowledged_blocks_and_drops_on_a_rejected_image() {
        let mut transfer = OtaTransfer::default();
        let ack = |opcode, status| OtaAck {
            opcode,
            status,
            ..OtaAck::default()
        };
        let mut header = [0u8; 128];
        header[8..12].copy_from_slice(&(4 * ota::OTA_BLOCK_BYTES as u32).to_le_bytes());
        transfer.acknowledged(&ack(ota::OP_BEGIN, 0));
        for frame in ota::ota_file_check(&header, 2).unwrap() {
            transfer.sent(&frame);
        }
        transfer.acknowledged(&ack(ota::OP_FILE_CHECK, 0));
        transfer.acknowledged(&ack(ota::OP_BLOCK, 0));
        assert_eq!(transfer.to_json()["progress"], 25);
        assert_eq!(transfer.to_json()["active"], true);
        let mut complete = transfer.clone();
        for _ in 0..3 {
            complete.acknowledged(&ack(ota::OP_BLOCK, 0));
        }
        complete.acknowledged(&ack(ota::OP_END, 9));
        assert_eq!(
            complete.to_json(),
            json!({"active": false, "progress": 100, "last_status": 9})
        );
        transfer.acknowledged(&ack(ota::OP_END, 7));
        assert_eq!(
            transfer.to_json(),
            json!({"active": false, "progress": 0, "last_status": 7})
        );
    }
}
