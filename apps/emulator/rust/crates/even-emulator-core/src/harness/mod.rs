//! The emulator test harness: one scenario definition, one runner and one report format,
//! shared by the unattended `even-emu test` and the attended `even-emu-gpui --attend`.

mod command;
mod evidence;
#[cfg(test)]
mod fake;
mod job;
mod report;
mod run;
mod scenario;
mod signal;
mod watchdog;

pub use command::{Command, Device, Target, Variant, Word};
pub use evidence::Evidence;
pub use job::{Job, Started};
pub use report::{Firmware, Image, Mode, Report, Saved, SavedFiles, Stop, Verdict, aggregate};
pub use run::{Answer, Devices, Lens, Outcome, Rejected, Run, StepResult, Turn, run_unattended};
pub use scenario::{Scenario, ScenarioError, Source};
pub use signal::{Signal, Signals};
pub use watchdog::{Watchdog, exit_now};

/// Prints a line on stderr. `eprintln!` panics once stderr is closed, and that must not end a
/// run.
pub fn say(line: impl std::fmt::Display) {
    use std::io::Write;
    let _ = writeln!(std::io::stderr(), "{line}");
}
