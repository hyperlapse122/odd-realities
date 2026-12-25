//! The emulator test harness: one scenario definition, one runner and one report format,
//! shared by the unattended `even-emu test` and the attended `even-emu-gpui --attend`.

pub mod command;
mod evidence;
#[cfg(test)]
mod fake;
mod job;
pub mod report;
pub mod run;
pub mod scenario;
pub mod watchdog;

pub use evidence::Evidence;
pub use job::Job;
pub use report::{Mode, Report, Stop, Verdict};
pub use run::{Answer, Devices, Outcome, Run, Turn};
pub use scenario::{Scenario, ScenarioError, Source};

/// Prints a line on stderr. `eprintln!` panics once stderr is closed, and that must not end a
/// run.
pub fn say(line: impl std::fmt::Display) {
    use std::io::Write;
    let _ = writeln!(std::io::stderr(), "{line}");
}
