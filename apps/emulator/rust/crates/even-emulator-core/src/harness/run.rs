//! The state machine that runs one scenario. It knows nothing about people, windows or the
//! host clock: a driver asks `turn` what is next, calls `work` for the automatic part and
//! `answer` for the rest. Both modes drive this one machine with the same device time.

use super::command::Command;
use super::scenario::{Action, Check, Scenario, Step};
use crate::firmware::sha256_hex;
use crate::input::DeviceInput;
use crate::session::EmulatorSession;
use serde_json::Value;

/// Device time one `work` call runs at most. Both modes use it, so the firmware sees the
/// same sequence of advances and draws the same frames.
const UNIT_MS: i64 = 1_000;
/// How often a waiting check looks again.
const POLL_MS: i64 = 50;
const EVENT_PAGE: usize = 1_000;

/// What the runner needs from the devices.
pub trait Devices {
    /// Runs one command other than `Advance`, which goes through `advance` in units.
    fn command(&self, command: &Command) -> Result<(), String>;
    fn advance(&self, ms: i64) -> Result<(), String>;
    fn snapshot(&self) -> Value;
    /// Events after sequence number `since`, oldest first, at most `limit`.
    fn events_since(&self, since: u64, limit: usize) -> Vec<Value>;
    fn last_event_seq(&self) -> u64;
    /// Every event after `since`, oldest first.
    fn all_events_since(&self, mut since: u64) -> Vec<Value> {
        let mut events = Vec::new();
        loop {
            let page = self.events_since(since, EVENT_PAGE);
            let last = page.last().and_then(|event| event["seq"].as_u64());
            events.extend(page);
            match last {
                Some(last) if last > since => since = last,
                _ => return events,
            }
        }
    }
    /// The G2 lens as it is now; an error when it cannot be read, never an earlier frame.
    fn lens(&self) -> Result<Lens, String>;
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
    fn command(&self, command: &Command) -> Result<(), String> {
        self.scenario_command(command).map_err(|e| e.to_string())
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

    fn check_alive(&self) -> Result<(), String> {
        EmulatorSession::check_alive(self).map_err(|e| e.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Passed,
    /// The lens hash a bless run took as the new reference, compared with nothing.
    Recorded(String),
    Failed(String),
    Skipped,
    /// Nothing to compare with, so neither passed nor failed.
    Unconfirmed(String),
    NotRun,
}

impl Outcome {
    pub fn label(&self) -> &'static str {
        match self {
            Outcome::Passed | Outcome::Recorded(_) => "passed",
            Outcome::Failed(_) => "failed",
            Outcome::Skipped => "skipped",
            Outcome::Unconfirmed(_) => "unconfirmed",
            Outcome::NotRun => "not_run",
        }
    }

    pub fn detail(&self) -> Option<String> {
        match self {
            Outcome::Recorded(hash) => Some(format!("recorded {hash}; not compared")),
            Outcome::Failed(detail) | Outcome::Unconfirmed(detail) => Some(detail.clone()),
            Outcome::Passed | Outcome::Skipped | Outcome::NotRun => None,
        }
    }

    pub fn is_pass(&self) -> bool {
        matches!(self, Outcome::Passed | Outcome::Recorded(_))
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
    /// Event sequence when the latest command or input was sent.
    mark: u64,
    /// The latest input was skipped, so the checks on its effect are too.
    cause_skipped: bool,
    /// Device time the current step has used.
    waited: i64,
}

impl Run {
    pub fn new(scenario: &Scenario, lens_version: Option<String>, bless: bool) -> Self {
        Self {
            outcomes: vec![Outcome::NotRun; scenario.steps.len()],
            steps: scenario.steps.clone(),
            next: 0,
            lens_version,
            bless,
            mark: 0,
            cause_skipped: false,
            waited: 0,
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

    pub fn step_count(&self) -> usize {
        self.steps.len()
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

    pub fn turn(&self) -> Turn<'_> {
        if self.done() {
            return Turn::Done;
        }
        match &self.steps[self.next].action {
            Action::Operate { input, ask } => Turn::NeedsInput { input: *input, ask },
            Action::Look { ask, .. } => Turn::NeedsLook { ask },
            _ => Turn::Work,
        }
    }

    /// Records how the current step ended. No step passes on a dead device: a check could
    /// have read state from before it died.
    fn finish(&mut self, outcome: Outcome, devices: &dyn Devices) {
        self.outcomes[self.next] = match outcome {
            Outcome::Passed | Outcome::Recorded(_) | Outcome::Unconfirmed(_) => devices
                .check_alive()
                .map_or_else(Outcome::Failed, |()| outcome),
            _ => outcome,
        };
        self.next += 1;
        self.waited = 0;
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
            Action::Do(Command::Advance { ms }) => {
                let ms = i64::from(ms);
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
            Action::Do(command) => {
                if !matches!(command, Command::Screenshot { .. }) {
                    self.new_cause(devices);
                }
                let result = devices.command(&command);
                self.settle(result, devices);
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
            Action::Operate { .. } | Action::Look { .. } => {}
        }
    }

    /// Whether the current step takes `answer`, without touching the devices.
    pub fn accepts(&self, answer: Answer) -> Result<(), Rejected> {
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
        self.accepts(answer)?;
        match (self.turn(), answer) {
            (Turn::NeedsInput { .. }, Answer::Input(got)) => {
                self.new_cause(devices);
                let result = devices.command(&got.into());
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
    fn judge(&self, answer: Answer, devices: &dyn Devices) -> Outcome {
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
            return Outcome::Recorded(actual);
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
        Check::Event { fields, text } => {
            let wanted = Value::Object(fields.clone());
            let found = devices.all_events_since(mark).iter().any(|event| {
                holds(event, &wanted) && text.as_deref().is_none_or(|t| mentions(event, t))
            });
            if found {
                return Ok(());
            }
            Err(match text {
                Some(text) => format!("no event matching {wanted} that contains {text:?}"),
                None => format!("no event matching {wanted}"),
            })
        }
    }
}

/// Whether `value` holds everything in `wanted`; extra object keys are fine.
fn holds(value: &Value, wanted: &Value) -> bool {
    match wanted {
        Value::Object(wanted) => wanted
            .iter()
            .all(|(key, inner)| value.get(key).is_some_and(|v| holds(v, inner))),
        _ => value == wanted,
    }
}

/// Whether any string in `value` contains `text`.
fn mentions(value: &Value, text: &str) -> bool {
    match value {
        Value::String(string) => string.contains(text),
        Value::Array(items) => items.iter().any(|item| mentions(item, text)),
        Value::Object(map) => map.values().any(|item| mentions(item, text)),
        _ => false,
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
mod tests;
