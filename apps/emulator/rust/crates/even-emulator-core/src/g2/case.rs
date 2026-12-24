use crate::errors::{EmulatorError, Result};
use serde_json::{Value, json};

#[derive(Clone, Copy)]
pub(crate) struct CasePoll {
    pub soc: u8,
    pub charging: bool,
    pub lid_status: u8,
    pub contacts: [bool; 2],
}

impl Default for CasePoll {
    fn default() -> Self {
        Self {
            soc: 100,
            charging: false,
            lid_status: 0,
            contacts: [true; 2],
        }
    }
}

impl CasePoll {
    pub fn parse(payload: &Value) -> Result<Self> {
        let soc = payload
            .get("soc")
            .and_then(Value::as_u64)
            .filter(|soc| *soc <= 100)
            .ok_or_else(|| {
                EmulatorError::protocol("G2 case poll requires soc between 0 and 100")
            })?;
        let charging = payload
            .get("charging")
            .and_then(Value::as_bool)
            .ok_or_else(|| EmulatorError::protocol("G2 case poll requires boolean charging"))?;
        let lid_status = payload
            .get("lid_status")
            .and_then(Value::as_u64)
            .filter(|status| *status <= 1)
            .ok_or_else(|| EmulatorError::protocol("G2 case poll requires lid_status 0 or 1"))?;
        Ok(Self {
            soc: soc as u8,
            charging,
            lid_status: lid_status as u8,
            contacts: [true; 2],
        })
    }

    pub fn parse_insert(payload: &Value) -> Result<Self> {
        let mut status = Self::parse(payload)?;
        for (index, field) in ["positive_contact", "return_contact"]
            .into_iter()
            .enumerate()
        {
            if let Some(value) = payload.get(field) {
                status.contacts[index] = value.as_bool().ok_or_else(|| {
                    EmulatorError::protocol(format!("G2 case insert requires boolean {field}"))
                })?;
            }
        }
        Ok(status)
    }

    pub fn insertion_event(&self) -> Value {
        json!({
            "modeled": true,
            "soc": self.soc,
            "charging": self.charging,
            "lid_status": self.lid_status,
        })
    }

    pub fn uart_packet(&self) -> [u8; 7] {
        // Box 1.2.57 command 0x13 uses the sum of the payload, 0x7D and packet length.
        let mut poll = [
            0x13,
            0,
            1,
            1,
            self.soc | (u8::from(self.charging) << 7),
            1 + self.lid_status,
            0,
        ];
        poll[6] = poll[..6]
            .iter()
            .fold(0x7D_u8 + poll.len() as u8, |sum, byte| {
                sum.wrapping_add(*byte)
            });
        poll
    }
}

const UNITS_PER_PERCENT: u64 = 1000;
const FULL: u64 = 100 * UNITS_PER_PERCENT;

pub(crate) struct CasePower {
    contacts: [bool; 2],
    case_units: u64,
    lens_units: u64,
    initialized: bool,
}

impl Default for CasePower {
    fn default() -> Self {
        Self {
            contacts: [false; 2],
            case_units: FULL,
            lens_units: 84 * UNITS_PER_PERCENT,
            initialized: false,
        }
    }
}

impl CasePower {
    pub fn insert(&mut self, status: &CasePoll) {
        self.dock(status.soc, status.contacts);
    }

    pub fn dock(&mut self, soc: u8, contacts: [bool; 2]) {
        self.contacts = contacts;
        self.case_units = u64::from(soc) * UNITS_PER_PERCENT;
        self.initialized = true;
    }

    pub fn remove(&mut self) {
        self.contacts = [false; 2];
    }

    pub fn set_lens_soc(&mut self, soc: u8) {
        self.lens_units = u64::from(soc.min(100)) * UNITS_PER_PERCENT;
    }

    pub fn telemetry(&self) -> Option<(i64, bool)> {
        self.initialized.then_some((
            (self.lens_units / UNITS_PER_PERCENT) as i64,
            self.connected() && self.case_units > 0,
        ))
    }

    fn connected(&self) -> bool {
        self.contacts == [true; 2]
    }

    pub fn next_telemetry_change_ms(&self) -> Option<i64> {
        self.telemetry().and_then(|(percent, powered)| {
            let remainder = self.lens_units % UNITS_PER_PERCENT;
            if powered {
                let until_full_percent = if percent == 100 {
                    self.case_units
                } else {
                    UNITS_PER_PERCENT - remainder
                };
                Some(self.case_units.min(until_full_percent) as i64)
            } else {
                (percent > 0).then_some((remainder + 1) as i64)
            }
        })
    }

    pub fn advance(&mut self, ms: i64) {
        if !self.initialized {
            return;
        }
        let elapsed = ms.max(0) as u64;
        let powered_ms = if self.connected() {
            elapsed.min(self.case_units)
        } else {
            0
        };
        self.case_units -= powered_ms;
        self.transfer(elapsed, powered_ms);
    }

    pub fn dock_with_budget(&mut self, status: &CasePoll, occupied: &Self) {
        self.insert(status);
        self.case_units = occupied.case_units;
    }

    pub fn next_shared_change_ms(&self, left: &Self) -> Option<i64> {
        if self.connected() && left.connected() && self.case_units > 0 {
            return Some(self.case_units.div_ceil(2) as i64);
        }
        None
    }

    pub fn advance_shared(&mut self, left: &mut Self, ms: i64) {
        let elapsed = ms as u64;
        let (right_ms, left_ms) = match (self.connected(), left.connected()) {
            (true, true) => (
                elapsed.min(self.case_units.div_ceil(2)),
                elapsed.min(self.case_units / 2),
            ),
            (true, false) => (elapsed.min(self.case_units), 0),
            (false, true) => (0, elapsed.min(self.case_units)),
            (false, false) => (0, 0),
        };
        self.case_units -= right_ms + left_ms;
        left.case_units = self.case_units;
        self.transfer(elapsed, right_ms);
        left.transfer(elapsed, left_ms);
    }

    fn transfer(&mut self, elapsed: u64, powered_ms: u64) {
        self.lens_units = (self.lens_units + powered_ms)
            .min(FULL)
            .saturating_sub(elapsed - powered_ms);
    }

    pub fn snapshot(&self) -> Value {
        json!({
            "modeled": true,
            "contacts": {"positive": self.contacts[0], "return": self.contacts[1]},
            "delivering": self.connected() && self.case_units > 0,
            "case_charge_units": self.case_units,
            "right_lens_charge_units": self.lens_units,
            "units_per_percent": UNITS_PER_PERCENT,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn charge_limits_and_split_advances() {
        let run = |steps: &[i64]| {
            let mut power = CasePower::default();
            power.dock(50, [true; 2]);
            for &ms in steps {
                power.advance(ms);
            }
            power
        };
        let full = run(&[20_000]);
        assert_eq!(full.lens_units, FULL);
        assert_eq!(full.case_units, 30_000);

        let empty = run(&[200_000]);
        assert_eq!(empty.case_units, 0);
        assert_eq!(empty.lens_units, 0);
        assert_eq!(empty.snapshot(), run(&[16_000, 35_000, 149_000]).snapshot());
    }

    #[test]
    fn shared_budget_gives_the_last_unit_to_the_right_lens() {
        let run = |steps: &[i64]| {
            let mut right = CasePower::default();
            let mut left = CasePower::default();
            right.dock(1, [true; 2]);
            right.advance(1);
            left.dock_with_budget(
                &CasePoll {
                    soc: 100,
                    charging: false,
                    lid_status: 0,
                    contacts: [true; 2],
                },
                &right,
            );
            for &step in steps {
                right.advance_shared(&mut left, step);
            }
            assert_eq!((right.case_units, left.case_units), (0, 0));
            (right.lens_units, left.lens_units)
        };

        assert_eq!(run(&[500]), (84_501, 84_498));
        assert_eq!(run(&[499, 1]), run(&[500]));
    }

    #[test]
    fn insertion_validates_contact_fields() {
        let mut payload = json!({"soc": 0, "charging": false, "lid_status": 0});
        assert_eq!(
            CasePoll::parse_insert(&payload).unwrap().contacts,
            [true; 2]
        );
        for field in ["positive_contact", "return_contact"] {
            payload[field] = json!(0);
            assert!(CasePoll::parse_insert(&payload).is_err());
            payload.as_object_mut().unwrap().remove(field);
        }
    }
}
