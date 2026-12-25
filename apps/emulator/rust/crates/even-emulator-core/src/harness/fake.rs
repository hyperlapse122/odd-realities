//! Devices for the harness tests that need no Renode.

use super::command::Command;
use super::run::{Devices, Lens};
use serde_json::{Value, json};
use std::cell::{Cell, RefCell};

/// Devices that remember what they were told and answer from a scripted state.
#[derive(Default)]
pub(super) struct Fake {
    pub(super) sent: RefCell<Vec<Command>>,
    pub(super) advanced: RefCell<Vec<i64>>,
    pub(super) events: RefCell<Vec<Value>>,
    /// Device time when `g2.auth` turns true.
    pub(super) auth_at: i64,
    pub(super) lens: RefCell<Vec<u8>>,
    pub(super) undrawn: bool,
    pub(super) dead: Cell<bool>,
}

impl Fake {
    pub(super) fn now(&self) -> i64 {
        self.advanced.borrow().iter().sum()
    }

    pub(super) fn log(&self, event: Value) {
        let mut events = self.events.borrow_mut();
        let mut event = event;
        event["seq"] = json!(events.len() + 1);
        events.push(event);
    }

    pub(super) fn sent_kinds(&self) -> Vec<String> {
        self.sent
            .borrow()
            .iter()
            .filter_map(|sent| match sent {
                Command::Inject { kind, .. } => Some(kind.clone()),
                _ => None,
            })
            .collect()
    }
}

impl Devices for Fake {
    fn command(&self, command: &Command) -> Result<(), String> {
        self.sent.borrow_mut().push(command.clone());
        match command {
            Command::Inject { kind, .. } if kind == "gesture" => {
                self.log(json!({"channel": "input", "kind": "touch_gesture",
                                "data": {"line": "[1.2]SINGLE_CLICK(0) on"}}));
                Ok(())
            }
            Command::Inject { kind, .. } if kind == "ota_reboot" => Err("no update".into()),
            _ => Ok(()),
        }
    }

    fn advance(&self, ms: i64) -> Result<(), String> {
        self.advanced.borrow_mut().push(ms);
        Ok(())
    }

    fn snapshot(&self) -> Value {
        json!({"g2": {"auth": self.now() >= self.auth_at}})
    }

    fn events_since(&self, since: u64, limit: usize) -> Vec<Value> {
        let events = self.events.borrow();
        events
            .iter()
            .filter(|e| e["seq"].as_u64() > Some(since))
            .take(limit)
            .cloned()
            .collect()
    }

    fn last_event_seq(&self) -> u64 {
        self.events.borrow().len() as u64
    }

    fn lens(&self) -> Result<Lens, String> {
        self.check_alive()?;
        Ok(Lens {
            drawn: !self.undrawn,
            pixels: self.lens.borrow().clone(),
        })
    }

    fn check_alive(&self) -> Result<(), String> {
        match self.dead.get() {
            true => Err("no answer".into()),
            false => Ok(()),
        }
    }
}
