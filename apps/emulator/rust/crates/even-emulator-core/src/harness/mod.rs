//! The emulator test harness: one scenario definition, one runner and one report format,
//! shared by the unattended `even-emu test` and the attended `even-emu-gpui --attend`.

pub mod command;
pub mod evidence;
pub mod job;
pub mod report;
pub mod run;
pub mod scenario;
pub mod watchdog;

pub use evidence::Evidence;
pub use job::Job;
pub use report::{Mode, Report, Stop, Verdict};
pub use run::{Answer, Devices, Outcome, Run, Turn};
pub use scenario::{Scenario, ScenarioError, Source};
