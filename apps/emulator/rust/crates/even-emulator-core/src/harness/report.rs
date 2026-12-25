//! The report both modes write. The verdict is computed from the step outcomes and how the
//! run ended; nothing sets it.

use super::run::{Outcome, StepResult};
use super::scenario::{Source, bless};
use super::signal::Signal;
use crate::config::EmulatorConfig;
use crate::firmware::sha256_hex;
use crate::g2::ota::parse_bundle_typed;
use crate::r1::dfu::application_version;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Unattended,
    Attended,
}

impl Mode {
    pub fn label(self) -> &'static str {
        match self {
            Mode::Unattended => "unattended",
            Mode::Attended => "attended",
        }
    }
}

/// Why a run ended without reaching its last step on its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Stop {
    CouldNotRun(String),
    TimedOut(Duration),
    Interrupted(Signal),
    /// The person closed the window.
    Closed,
    /// A bless run passed, but its lens references could not be written.
    NotRecorded(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Passed,
    Failed,
    Incomplete,
    Interrupted(Signal),
    CouldNotRun,
}

impl Verdict {
    pub const fn exit_code(self) -> i32 {
        match self {
            Verdict::Passed => 0,
            Verdict::Failed => 1,
            Verdict::CouldNotRun => 2,
            Verdict::Incomplete => 3,
            Verdict::Interrupted(signal) => 128 + signal.number(),
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Verdict::Passed => "passed",
            Verdict::Failed => "failed",
            Verdict::CouldNotRun => "could_not_run",
            Verdict::Incomplete => "incomplete",
            Verdict::Interrupted(_) => "interrupted",
        }
    }
}

/// The exit code for several scenarios, from the codes of each: an interrupt wins, then a
/// failure, then one that could not run, then an incomplete one.
pub fn aggregate(codes: &[i32]) -> i32 {
    let rank = |code: i32| match code {
        0 => 0,
        3 => 1,
        2 => 2,
        code if code >= 128 => 4,
        _ => 3,
    };
    codes.iter().copied().max_by_key(|c| rank(*c)).unwrap_or(2)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Image {
    /// `None` for an image that names no version and is not a known release.
    pub version: Option<String>,
    pub sha256: String,
    pub file: PathBuf,
}

/// The firmware a run executes, read from the files before anything boots.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Firmware {
    pub g2: Option<Image>,
    pub r1: Option<Image>,
}

impl Firmware {
    pub fn of(config: &EmulatorConfig) -> Self {
        let files = config.resolve_firmware();
        let read = |path: &Path| std::fs::read(path).ok();
        let bundle = files.g2_bundle.as_deref().and_then(|path| {
            let bytes = read(path)?;
            Some((path, sha256_hex(&bytes), parse_bundle_typed(&bytes).ok()?))
        });
        // A main image given on its own is what runs, whatever a bundle beside it holds.
        let g2 = match files.g2_main.as_deref() {
            Some(main) => read(main).map(|bytes| {
                let sha256 = sha256_hex(&bytes);
                let version = bundle
                    .as_ref()
                    .filter(|(_, _, b)| {
                        b.main_component()
                            .is_some_and(|c| sha256_hex(&c.payload) == sha256)
                    })
                    .map(|(_, _, b)| b.version.clone());
                Image {
                    version,
                    sha256,
                    file: main.to_path_buf(),
                }
            }),
            None => bundle.map(|(path, sha256, bundle)| Image {
                version: Some(bundle.version),
                sha256,
                file: path.to_path_buf(),
            }),
        };
        let r1 = files.r1_app.as_deref().and_then(|path| {
            let bytes = read(path)?;
            Some(Image {
                version: application_version(&bytes).map(str::to_string),
                sha256: sha256_hex(&bytes),
                file: path.to_path_buf(),
            })
        });
        Self { g2, r1 }
    }

    /// The version lens references are keyed by.
    pub fn lens_version(&self) -> Option<String> {
        self.g2.as_ref()?.version.clone()
    }

    fn to_json(&self) -> Value {
        let image = |image: &Option<Image>| {
            image.as_ref().map(|i| {
                json!({
                    "version": i.version.as_deref().unwrap_or("unknown"),
                    "sha256": i.sha256,
                    "file": i.file.to_string_lossy(),
                })
            })
        };
        json!({"g2": image(&self.g2), "r1": image(&self.r1)})
    }
}

fn quote(word: &str) -> String {
    let plain = !word.is_empty()
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_./-=:+".contains(c));
    if plain {
        word.to_string()
    } else {
        format!("'{}'", word.replace('\'', r"'\''"))
    }
}

/// Settings `EmulatorConfig` takes from the environment that no flag carries.
const CARRIED_ENV: [&str; 5] = [
    "EVEN_G2_DELAY_PATCH",
    "EVEN_G2_DUAL_FIRMWARE",
    "EVEN_G2_OTA_REBOOT",
    "EVEN_G2_START_UI",
    "EVEN_EMULATOR_MIPS",
];

/// A command that runs the same scenario on the same firmware again, pasted at the
/// repository root.
pub fn repro(mode: Mode, source: &Source, config: &EmulatorConfig, timeout: Duration) -> String {
    let mut words: Vec<String> = Vec::new();
    for name in CARRIED_ENV {
        if let Ok(value) = std::env::var(name)
            && !value.is_empty()
        {
            words.push(format!("{name}={}", quote(&value)));
        }
    }
    let package = match mode {
        Mode::Unattended => "even-emulator-cli",
        Mode::Attended => "even-emulator-gpui",
    };
    words.extend(["cargo", "run", "-q", "-p", package, "--"].map(String::from));
    let files = config.resolve_firmware();
    let absolute = |path: &Path| {
        std::path::absolute(path)
            .unwrap_or_else(|_| path.to_path_buf())
            .to_string_lossy()
            .into_owned()
    };
    let renode = config.find_renode();
    let paths = [
        ("--g2-bundle", &files.g2_bundle),
        ("--g2-boot", &files.g2_boot),
        ("--g2-main", &files.g2_main),
        ("--r1-app", &files.r1_app),
        ("--r1-dat", &files.r1_dat),
        ("--renode", &renode),
        ("--storage-dir", &config.storage_dir),
    ];
    for (flag, path) in paths {
        if let Some(path) = path {
            words.push(flag.into());
            words.push(quote(&absolute(path)));
        }
    }
    words.extend(["--seed".into(), config.seed.to_string()]);
    let scenario = match source {
        Source::Bundled(name) => name.clone(),
        Source::File(path) => path.to_string_lossy().into_owned(),
    };
    let flag = match mode {
        Mode::Unattended => "test",
        Mode::Attended => "--attend",
    };
    words.extend([flag.into(), quote(&scenario), "--timeout".into()]);
    words.push(timeout.as_secs().to_string());
    words.join(" ")
}

/// When a file in the result folder was last saved. A run that was cut short cannot ask the
/// devices anything, so its files can be older than its end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Saved {
    /// After the last step the run reached.
    Final,
    /// When the step that was cut short began.
    StepStart,
    /// Before that step; reading it later failed or did not finish.
    Earlier,
}

impl Saved {
    fn label(self) -> &'static str {
        match self {
            Saved::Final => "final",
            Saved::StepStart => "step_start",
            Saved::Earlier => "earlier",
        }
    }
}

/// `None` for a file that was not saved.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SavedFiles {
    pub events: Option<Saved>,
    pub snapshot: Option<Saved>,
    pub lens: Option<Saved>,
}

#[derive(Debug, Clone)]
pub struct Report {
    pub source: Source,
    pub name: String,
    pub mode: Mode,
    /// Looks record the lens hash as the new reference instead of comparing it.
    pub bless: bool,
    pub steps: Vec<StepResult>,
    pub stop: Option<Stop>,
    pub firmware: Firmware,
    pub repro: String,
    pub elapsed: Duration,
    pub saved: SavedFiles,
}

impl Report {
    fn any_failed(&self) -> bool {
        self.steps
            .iter()
            .any(|step| matches!(step.outcome, Outcome::Failed(_)))
    }

    pub fn verdict(&self) -> Verdict {
        match &self.stop {
            Some(Stop::CouldNotRun(_)) => Verdict::CouldNotRun,
            Some(Stop::TimedOut(_) | Stop::NotRecorded(_)) => Verdict::Failed,
            _ if self.any_failed() => Verdict::Failed,
            Some(Stop::Interrupted(signal)) => Verdict::Interrupted(*signal),
            _ if !self.steps.is_empty() && self.steps.iter().all(|s| s.outcome.is_pass()) => {
                Verdict::Passed
            }
            _ => Verdict::Incomplete,
        }
    }

    /// Why the verdict is not a pass, in one line.
    pub fn reason(&self) -> Option<String> {
        match &self.stop {
            Some(Stop::CouldNotRun(why)) => return Some(why.clone()),
            Some(Stop::TimedOut(limit)) => {
                return Some(format!("no result within {} s", limit.as_secs()));
            }
            Some(Stop::Interrupted(signal)) => {
                return Some(format!("interrupted by {}", signal.name()));
            }
            Some(Stop::Closed) if self.verdict() != Verdict::Passed => {
                return Some("the window was closed before the run finished".into());
            }
            Some(Stop::NotRecorded(why)) => {
                return Some(format!("the lens references were not recorded: {why}"));
            }
            _ => {}
        }
        self.steps.iter().find_map(|step| match &step.outcome {
            Outcome::Failed(detail) => Some(format!("step {}: {detail}", step.id)),
            Outcome::Skipped => Some(format!("step {} was skipped", step.id)),
            Outcome::Unconfirmed(detail) => Some(format!("step {}: {detail}", step.id)),
            Outcome::Passed | Outcome::Recorded(_) | Outcome::NotRun => None,
        })
    }

    /// How many steps ended with each outcome label, leaving out labels no step has.
    pub fn tally(&self) -> Vec<(&'static str, usize)> {
        let mut tally: Vec<(&'static str, usize)> = Vec::new();
        for step in &self.steps {
            let label = step.outcome.label();
            match tally.iter_mut().find(|(seen, _)| *seen == label) {
                Some((_, count)) => *count += 1,
                None => tally.push((label, 1)),
            }
        }
        tally
    }

    /// Writes the lens hashes the run recorded into its scenario file. The text is what was
    /// done.
    pub(super) fn write_references(&self) -> Result<String, String> {
        let hashes: BTreeMap<String, String> = self
            .steps
            .iter()
            .filter_map(|step| match &step.outcome {
                Outcome::Recorded(hash) => Some((step.id.clone(), hash.clone())),
                _ => None,
            })
            .collect();
        if hashes.is_empty() {
            return Ok("nothing to record: the scenario has no look step".into());
        }
        let version = self
            .firmware
            .lens_version()
            .ok_or("the G2 firmware version is unknown")?;
        let file = self.source.file();
        let failed = |e: std::io::Error| format!("{}: {e}", file.display());
        let text = std::fs::read_to_string(&file).map_err(failed)?;
        let text = bless(&text, &version, &hashes).map_err(|e| e.to_string())?;
        std::fs::write(&file, text).map_err(failed)?;
        Ok(format!(
            "recorded the lens references for {version} in {}",
            file.display()
        ))
    }

    pub fn to_json(&self, finished: bool) -> Value {
        let verdict = self.verdict();
        json!({
            "schema_version": 1,
            "scenario": {
                "id": self.source.id(),
                "name": self.name,
                "source": self.source.file().display().to_string(),
            },
            "mode": self.mode.label(),
            "bless": self.bless,
            "verdict": if finished { verdict.label() } else { "unfinished" },
            "exit_code": finished.then(|| verdict.exit_code()),
            "reason": finished.then(|| self.reason()).flatten(),
            "steps": self.steps.iter().map(|s| json!({
                "id": s.id,
                "op": s.op,
                "outcome": s.outcome.label(),
                "recorded": matches!(s.outcome, Outcome::Recorded(_)),
                "detail": s.outcome.detail(),
            })).collect::<Vec<_>>(),
            "firmware": self.firmware.to_json(),
            "repro": self.repro,
            "elapsed_ms": self.elapsed.as_millis() as u64,
            "evidence": {
                "events": self.saved.events.map(Saved::label),
                "snapshot": self.saved.snapshot.map(Saved::label),
                "lens": self.saved.lens.map(Saved::label),
            },
        })
    }

    /// The text a command prints when the run ends.
    pub fn summary(&self, folder: &Path) -> String {
        let mut out = String::new();
        for step in &self.steps {
            let word = match step.outcome {
                Outcome::Recorded(_) => "recorded",
                _ => step.outcome.label(),
            };
            out.push_str(&format!("  {word:<11} {}", step.id));
            if let Some(detail) = step.outcome.detail() {
                out.push_str(&format!(": {detail}"));
            }
            out.push('\n');
        }
        out.push_str(&format!(
            "{} {}",
            self.verdict().label().to_uppercase(),
            self.source.id()
        ));
        if let Some(reason) = self.reason() {
            out.push_str(&format!(" ({reason})"));
        }
        if self.bless {
            out.push_str("\nbless run: looks were not compared");
        }
        out.push_str(&format!(
            "\nresults: {}\nrepro: {}",
            folder.display(),
            self.repro
        ));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(outcomes: &[Outcome], stop: Option<Stop>) -> Report {
        Report {
            source: Source::Bundled("t".into()),
            name: "t".into(),
            mode: Mode::Unattended,
            bless: false,
            steps: outcomes
                .iter()
                .enumerate()
                .map(|(i, outcome)| StepResult {
                    id: i.to_string(),
                    op: "expect".into(),
                    outcome: outcome.clone(),
                })
                .collect(),
            stop,
            firmware: Firmware::default(),
            repro: String::new(),
            elapsed: Duration::ZERO,
            saved: SavedFiles::default(),
        }
    }

    #[test]
    fn only_every_step_passing_is_a_pass() {
        use Outcome::*;
        let failed = Failed("x".into());
        let cases: [(&[Outcome], Option<Stop>, i32); 14] = [
            (&[Passed, Passed], None, 0),
            (&[Passed, Recorded("x".into())], None, 0),
            (&[Passed], Some(Stop::NotRecorded("x".into())), 1),
            (&[Passed, Skipped], None, 3),
            (&[Passed, Unconfirmed("x".into())], None, 3),
            (&[Passed, NotRun], Some(Stop::Closed), 3),
            (&[], None, 3),
            (&[Skipped, failed.clone(), NotRun], None, 1),
            (
                &[Passed, NotRun],
                Some(Stop::TimedOut(Duration::from_secs(1))),
                1,
            ),
            (&[NotRun], Some(Stop::CouldNotRun("x".into())), 2),
            (
                &[Passed, NotRun],
                Some(Stop::Interrupted(Signal::Interrupt)),
                130,
            ),
            (
                &[Passed, NotRun],
                Some(Stop::Interrupted(Signal::Terminate)),
                143,
            ),
            (
                &[failed, NotRun],
                Some(Stop::Interrupted(Signal::Interrupt)),
                1,
            ),
            (&[Passed, Passed], Some(Stop::Closed), 0),
        ];
        for (outcomes, stop, code) in cases {
            let report = report(outcomes, stop.clone());
            assert_eq!(report.verdict().exit_code(), code, "{outcomes:?} {stop:?}");
        }
    }

    #[test]
    fn several_scenarios_report_the_worst_exit_code() {
        assert_eq!(aggregate(&[0, 0]), 0);
        assert_eq!(aggregate(&[0, 3]), 3);
        assert_eq!(aggregate(&[3, 2, 0]), 2);
        assert_eq!(aggregate(&[2, 1, 3]), 1);
        assert_eq!(aggregate(&[1, 143]), 143);
        assert_eq!(aggregate(&[]), 2);
    }

    #[test]
    fn repro_words_are_quoted_for_a_shell() {
        assert_eq!(quote("/a/b-1.bin"), "/a/b-1.bin");
        assert_eq!(quote("/a b/it's"), r"'/a b/it'\''s'");
    }
}
