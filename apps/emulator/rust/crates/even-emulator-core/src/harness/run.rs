//! The state machine that runs one scenario. It knows nothing about people, windows or the
//! host clock: a driver asks `turn` what is next, calls `work` for the automatic part and
//! `answer` for the rest. Both modes drive this one machine with the same device time.

use super::scenario::{Action, Check, Scenario, Step};
use crate::firmware::sha256_hex;
use crate::input::DeviceInput;
use crate::session::EmulatorSession;
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// Device time one `work` call runs at most. Both modes use it, so the firmware sees the
/// same sequence of advances and draws the same frames.
pub const UNIT_MS: i64 = 1_000;
/// How often a waiting check looks again.
const POLL_MS: i64 = 50;
const RING_READY_MS: i64 = 5_000;
const EVENT_PAGE: usize = 1_000;

/// What the runner needs from the devices.
pub trait Devices {
    /// Runs one `scenario_run` op other than `advance`.
    fn command(&self, step: &Value) -> Result<(), String>;
    fn advance(&self, ms: i64) -> Result<(), String>;
    fn snapshot(&self) -> Value;
    /// Events after sequence number `since`, oldest first, at most `limit`.
    fn events_since(&self, since: u64, limit: usize) -> Vec<Value>;
    fn last_event_seq(&self) -> u64;
    /// The G2 lens as it is now; an error when it cannot be read, never an earlier frame.
    fn lens(&self) -> Result<Lens, String>;
    fn lens_png(&self) -> Result<Vec<u8>, String>;
    /// An error when a device has died. State the emulator keeps itself, events included,
    /// still reads as it was then.
    fn check_alive(&self) -> Result<(), String>;
}

pub struct Lens {
    /// The firmware has drawn since it last started. Until then the pixels are a diagnostic
    /// canvas of the emulator's.
    pub drawn: bool,
    /// 576x288, 4 bits per pixel.
    pub pixels: Vec<u8>,
}

impl Devices for EmulatorSession {
    fn command(&self, step: &Value) -> Result<(), String> {
        self.scenario_command(step).map_err(|e| e.to_string())
    }

    fn advance(&self, ms: i64) -> Result<(), String> {
        self.advance_ms(ms).map(drop).map_err(|e| e.to_string())
    }

    fn snapshot(&self) -> Value {
        EmulatorSession::snapshot(self)
    }

    fn events_since(&self, since: u64, limit: usize) -> Vec<Value> {
        EmulatorSession::events_since(self, since, None, limit)
    }

    fn last_event_seq(&self) -> u64 {
        EmulatorSession::last_event_seq(self)
    }

    fn lens(&self) -> Result<Lens, String> {
        let frame = self.frame_since("g2", 0).map_err(|e| e.to_string())?;
        Ok(Lens {
            drawn: frame.seq != 0,
            pixels: frame.fb4.ok_or("the G2 returned no frame")?,
        })
    }

    fn lens_png(&self) -> Result<Vec<u8>, String> {
        self.screenshot_png("g2", 1).map_err(|e| e.to_string())
    }

    fn check_alive(&self) -> Result<(), String> {
        EmulatorSession::check_alive(self).map_err(|e| e.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Passed,
    Failed(String),
    Skipped,
    /// Nothing to compare with, so neither passed nor failed.
    Unconfirmed(String),
    NotRun,
}

impl Outcome {
    pub fn label(&self) -> &'static str {
        match self {
            Outcome::Passed => "passed",
            Outcome::Failed(_) => "failed",
            Outcome::Skipped => "skipped",
            Outcome::Unconfirmed(_) => "unconfirmed",
            Outcome::NotRun => "not_run",
        }
    }

    pub fn detail(&self) -> Option<&str> {
        match self {
            Outcome::Failed(detail) | Outcome::Unconfirmed(detail) => Some(detail),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepResult {
    pub id: String,
    pub op: String,
    pub outcome: Outcome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Turn<'a> {
    /// Call `work`.
    Work,
    NeedsInput {
        input: DeviceInput,
        ask: &'a str,
    },
    NeedsLook {
        ask: &'a str,
    },
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Input(DeviceInput),
    Matches,
    Differs,
    /// A look with nobody watching: the comparison alone decides.
    MachineOnly,
    Skip,
}

/// An answer the current step did not ask for. Nothing reached the devices.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rejected {
    OtherInput { asked: DeviceInput },
    NotAsked,
}

#[derive(Debug)]
pub struct Run {
    steps: Vec<Step>,
    outcomes: Vec<Outcome>,
    next: usize,
    lens_version: Option<String>,
    bless: bool,
    blessed: BTreeMap<String, String>,
    /// Event sequence when the latest command or input was sent.
    mark: u64,
    /// The latest input was skipped, so the checks on its effect are too.
    cause_skipped: bool,
    /// Device time the current step has used.
    waited: i64,
    ring_opening: bool,
    ring_ready: bool,
}

impl Run {
    pub fn new(scenario: &Scenario, lens_version: Option<String>, bless: bool) -> Self {
        Self {
            outcomes: vec![Outcome::NotRun; scenario.steps.len()],
            steps: scenario.steps.clone(),
            next: 0,
            lens_version,
            bless,
            blessed: BTreeMap::new(),
            mark: 0,
            cause_skipped: false,
            waited: 0,
            ring_opening: false,
            ring_ready: false,
        }
    }

    fn done(&self) -> bool {
        self.next >= self.steps.len()
            || self
                .next
                .checked_sub(1)
                .is_some_and(|last| matches!(self.outcomes[last], Outcome::Failed(_)))
    }

    /// Index of the step in progress.
    pub fn current(&self) -> Option<usize> {
        (!self.done()).then_some(self.next)
    }

    pub fn len(&self) -> usize {
        self.steps.len()
    }

    pub fn is_empty(&self) -> bool {
        self.steps.is_empty()
    }

    pub fn results(&self) -> Vec<StepResult> {
        self.steps
            .iter()
            .zip(&self.outcomes)
            .map(|(step, outcome)| StepResult {
                id: step.id.clone(),
                op: step.action.op().to_string(),
                outcome: outcome.clone(),
            })
            .collect()
    }

    /// Reference hashes `--bless` recorded, keyed by step id.
    pub fn blessed(&self) -> &BTreeMap<String, String> {
        &self.blessed
    }

    pub fn turn(&self) -> Turn<'_> {
        if self.done() {
            return Turn::Done;
        }
        match &self.steps[self.next].action {
            Action::Operate { input, ask } if !needs_ring(*input) || self.ring_ready => {
                Turn::NeedsInput { input: *input, ask }
            }
            Action::Look { ask, .. } => Turn::NeedsLook { ask },
            _ => Turn::Work,
        }
    }

    /// Records how the current step ended. No step passes on a dead device: a check could
    /// have read state from before it died.
    fn finish(&mut self, outcome: Outcome, devices: &dyn Devices) {
        self.outcomes[self.next] = match outcome {
            Outcome::Passed | Outcome::Unconfirmed(_) => devices
                .check_alive()
                .map_or_else(Outcome::Failed, |()| outcome),
            _ => outcome,
        };
        self.next += 1;
        self.waited = 0;
        self.ring_opening = false;
        self.ring_ready = false;
    }

    fn settle(&mut self, result: Result<(), String>, devices: &dyn Devices) {
        let outcome = result.map_or_else(Outcome::Failed, |()| Outcome::Passed);
        self.finish(outcome, devices);
    }

    fn new_cause(&mut self, devices: &dyn Devices) {
        self.mark = devices.last_event_seq();
        self.cause_skipped = false;
    }

    /// Does the next piece of automatic work, at most `UNIT_MS` of device time. A no-op
    /// unless `turn` is `Work`.
    pub fn work(&mut self, devices: &dyn Devices) {
        if self.turn() != Turn::Work {
            return;
        }
        match self.steps[self.next].action.clone() {
            Action::Do { op, json } => {
                if op != "screenshot" {
                    self.new_cause(devices);
                }
                let result = devices.command(&json);
                self.settle(result, devices);
            }
            Action::Advance { ms } => {
                let chunk = (ms - self.waited).min(UNIT_MS);
                match devices.advance(chunk) {
                    Ok(()) => {
                        self.waited += chunk;
                        if self.waited >= ms {
                            self.finish(Outcome::Passed, devices);
                        }
                    }
                    Err(e) => self.finish(Outcome::Failed(e), devices),
                }
            }
            Action::Operate { .. } => {
                if let Err(e) = self.open_ring(devices) {
                    self.finish(Outcome::Failed(e), devices);
                }
            }
            Action::Expect { check, within_ms } => {
                if self.cause_skipped {
                    return self.finish(Outcome::Skipped, devices);
                }
                match evaluate(&check, self.mark, devices) {
                    Ok(()) => self.finish(Outcome::Passed, devices),
                    Err(seen) if self.waited >= within_ms => self.finish(
                        Outcome::Failed(format!("{seen} after {within_ms} ms of device time")),
                        devices,
                    ),
                    Err(_) => {
                        let chunk = (within_ms - self.waited).min(POLL_MS);
                        match devices.advance(chunk) {
                            Ok(()) => self.waited += chunk,
                            Err(e) => self.finish(Outcome::Failed(e), devices),
                        }
                    }
                }
            }
            Action::Look { .. } => {}
        }
    }

    /// The firmware drops ring touches until its touch service is open, which it never does
    /// on its own. Opens it, then waits for the firmware's enable flag.
    fn open_ring(&mut self, devices: &dyn Devices) -> Result<(), String> {
        let enabled = devices.snapshot()["r1"]["executor"]["shim"]["touch"]["enabled"] == 1;
        if enabled {
            self.ring_ready = true;
        } else if !self.ring_opening {
            self.ring_opening = true;
            devices.command(
                &json!({"op": "inject", "device": "r1", "kind": "touch_init", "payload": {"enable": 1}}),
            )?;
        } else if self.waited < RING_READY_MS {
            devices.advance(POLL_MS)?;
            self.waited += POLL_MS;
        } else {
            return Err(format!(
                "the ring's touch service did not open within {RING_READY_MS} ms of device time"
            ));
        }
        Ok(())
    }

    /// Whether the current step takes `answer`, without touching the devices.
    pub fn check(&self, answer: Answer) -> Result<(), Rejected> {
        match (self.turn(), answer) {
            (Turn::NeedsInput { input: asked, .. }, Answer::Input(got)) if got != asked => {
                Err(Rejected::OtherInput { asked })
            }
            (Turn::NeedsInput { .. }, Answer::Input(_) | Answer::Skip)
            | (
                Turn::NeedsLook { .. },
                Answer::Matches | Answer::Differs | Answer::MachineOnly | Answer::Skip,
            ) => Ok(()),
            _ => Err(Rejected::NotAsked),
        }
    }

    pub fn answer(&mut self, answer: Answer, devices: &dyn Devices) -> Result<(), Rejected> {
        self.check(answer)?;
        match (self.turn(), answer) {
            (Turn::NeedsInput { .. }, Answer::Input(got)) => {
                self.new_cause(devices);
                let (device, kind, payload) = got.injection();
                let result = devices.command(
                    &json!({"op": "inject", "device": device, "kind": kind, "payload": payload}),
                );
                self.settle(result, devices);
            }
            (Turn::NeedsInput { .. }, Answer::Skip) => {
                self.cause_skipped = true;
                self.finish(Outcome::Skipped, devices);
            }
            (Turn::NeedsLook { .. }, Answer::Skip) => self.finish(Outcome::Skipped, devices),
            _ => {
                let outcome = self.judge(answer, devices);
                self.finish(outcome, devices);
            }
        }
        Ok(())
    }

    /// A person's "matches" never overrides the comparison, and "differs" never yields to it.
    fn judge(&mut self, answer: Answer, devices: &dyn Devices) -> Outcome {
        let step = &self.steps[self.next];
        let Action::Look { lens, .. } = &step.action else {
            return Outcome::Failed("not a look step".into());
        };
        let lens_now = match devices.lens() {
            Ok(lens) if lens.drawn => lens,
            Ok(_) => return Outcome::Failed("the firmware has not drawn yet".into()),
            Err(e) => return Outcome::Failed(format!("cannot read the lens: {e}")),
        };
        let actual = sha256_hex(&lens_now.pixels);
        let version = self.lens_version.as_deref();
        let expected = version.and_then(|v| lens.get(v));
        if answer == Answer::Differs {
            let machine = match expected {
                Some(expected) if *expected == actual => "matched",
                Some(_) => "also differed",
                None => "had no reference",
            };
            return Outcome::Failed(format!(
                "the person saw a different lens; the comparison {machine} (actual {actual})"
            ));
        }
        let Some(version) = version else {
            return Outcome::Unconfirmed(format!(
                "the G2 firmware version is unknown; actual {actual}"
            ));
        };
        if self.bless {
            // The display is off, or the firmware has just cleared it.
            if lens_now.pixels.iter().all(|byte| *byte == 0) {
                return Outcome::Failed(
                    "the lens is blank, so there is no reference to record".into(),
                );
            }
            self.blessed.insert(step.id.clone(), actual);
            return Outcome::Passed;
        }
        match expected {
            Some(expected) if *expected == actual => Outcome::Passed,
            Some(expected) => Outcome::Failed(format!(
                "lens differs: expected {expected}, actual {actual}"
            )),
            None => Outcome::Unconfirmed(format!(
                "no reference for G2 firmware {version}; actual {actual}"
            )),
        }
    }
}

fn needs_ring(input: DeviceInput) -> bool {
    matches!(input, DeviceInput::Ring(_))
}

/// `Err` says what was there instead.
fn evaluate(check: &Check, mark: u64, devices: &dyn Devices) -> Result<(), String> {
    match check {
        Check::State { path, equals } => {
            let snapshot = devices.snapshot();
            let seen = path
                .split('.')
                .try_fold(&snapshot, |value, key| match value {
                    Value::Array(items) => key.parse::<usize>().ok().and_then(|i| items.get(i)),
                    _ => value.get(key),
                });
            match seen {
                Some(seen) if seen == equals => Ok(()),
                Some(seen) => Err(format!("expected {path} = {equals}, got {seen}")),
                None => Err(format!(
                    "expected {path} = {equals}, but there is no {path}"
                )),
            }
        }
        Check::Event(wanted) => {
            let mut since = mark;
            loop {
                let page = devices.events_since(since, EVENT_PAGE);
                let wanted = Value::Object(wanted.clone());
                if page.iter().any(|event| contains(event, &wanted)) {
                    return Ok(());
                }
                match page.last().and_then(|event| event["seq"].as_u64()) {
                    Some(last) if last > since => since = last,
                    _ => return Err(format!("no event matching {wanted}")),
                }
            }
        }
    }
}

/// Whether `value` holds everything in `wanted`; extra object keys are fine.
fn contains(value: &Value, wanted: &Value) -> bool {
    match wanted {
        Value::Object(wanted) => wanted
            .iter()
            .all(|(key, inner)| value.get(key).is_some_and(|v| contains(v, inner))),
        _ => value == wanted,
    }
}

/// Drives `run` with nobody watching: requested inputs are injected and looks are decided by
/// the comparison. `progress` is called after every unit.
pub fn run_unattended(run: &mut Run, devices: &dyn Devices, mut progress: impl FnMut(&Run)) {
    loop {
        let answer = match run.turn() {
            Turn::Done => return,
            Turn::Work => None,
            Turn::NeedsInput { input, .. } => Some(Answer::Input(input)),
            Turn::NeedsLook { .. } => Some(Answer::MachineOnly),
        };
        match answer {
            None => run.work(devices),
            Some(answer) => {
                // The answer is the one the turn asked for.
                let _ = run.answer(answer, devices);
            }
        }
        progress(run);
    }
}

#[cfg(test)]
pub(super) mod tests;
