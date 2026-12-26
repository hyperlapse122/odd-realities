//! The result folder. It is written as the run goes, because a stalled Renode cannot be
//! asked anything afterwards, and it is the only writer of the folder. Device calls happen
//! outside its lock, so a watchdog can always finish the report.

use super::report::{Report, Saved, SavedFiles, Stop, Verdict};
use super::run::{Devices, Outcome, Run};
use super::say;
use crate::backend::DeviceLogs;
use crate::render::LensCanvas;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

/// Every file a run writes besides its screenshots, so an earlier run's leftovers cannot pass
/// for this one's.
const FILES: [&str; 7] = [
    "report.json",
    "events.jsonl",
    "snapshot.json",
    "lens.png",
    "lens.4bpp",
    "renode.log",
    "firmware.log",
];

/// Where a run stood: the step in progress, or `None` once it reached its end.
type Position = Option<usize>;

/// Where the run stood when each file was last saved.
#[derive(Default)]
struct SavedAt {
    events: Option<Position>,
    snapshot: Option<Position>,
    lens: Option<Position>,
}

struct Inner {
    folder: PathBuf,
    report: Report,
    logs: Option<DeviceLogs>,
    position: Position,
    /// The position `record` last captured at.
    captured: Option<Position>,
    saved: SavedAt,
    event_cursor: u64,
    verdict: Option<Verdict>,
    started: Instant,
    summarized: bool,
}

#[derive(Clone)]
pub struct Evidence(Arc<Mutex<Inner>>);

fn write(folder: &Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = folder.join(format!("{name}.tmp"));
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(tmp, folder.join(name))
}

/// Whether it was written.
fn written(what: &str, result: std::io::Result<()>) -> bool {
    if let Err(err) = &result {
        say(format!("harness: cannot write {what}: {err}"));
    }
    result.is_ok()
}

/// Removes `name` from `folder`. A name that leads out of the folder is left alone: the
/// screenshot step refuses to write there.
fn remove_leftover(folder: &Path, name: &Path) -> std::io::Result<()> {
    let path = folder.join(name);
    let inside = path
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .is_some_and(|parent| parent.starts_with(folder));
    if !inside {
        return Ok(());
    }
    match std::fs::remove_file(path) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}

impl Inner {
    fn write_report(&mut self) -> std::io::Result<()> {
        self.report.elapsed = self.started.elapsed();
        let position = self.position;
        let age = |at: Option<Position>| {
            at.map(|at| match at {
                None => Saved::Final,
                Some(_) if at == position => Saved::StepStart,
                Some(_) => Saved::Earlier,
            })
        };
        self.report.saved = SavedFiles {
            events: age(self.saved.events),
            snapshot: age(self.saved.snapshot),
            lens: age(self.saved.lens),
        };
        let json = self.report.to_json(self.verdict.is_some());
        let text = format!("{json:#}\n");
        write(&self.folder, "report.json", text.as_bytes())
    }

    fn copy_logs(&self) {
        let Some(logs) = &self.logs else { return };
        for (name, files) in [
            ("renode.log", &logs.renode),
            ("firmware.log", &logs.firmware),
        ] {
            let mut out = Vec::new();
            for file in files {
                out.extend(format!("==> {} <==\n", file.display()).into_bytes());
                match std::fs::read(file) {
                    Ok(bytes) => out.extend(bytes),
                    Err(err) => out.extend(format!("no log: {err}").into_bytes()),
                }
                out.push(b'\n');
            }
            written(name, write(&self.folder, name, &out));
        }
    }
}

impl Evidence {
    /// `screenshots` are the files the scenario saves, relative to `folder`.
    pub fn create<'a>(
        folder: &Path,
        report: Report,
        screenshots: impl Iterator<Item = &'a Path>,
    ) -> std::io::Result<Self> {
        std::fs::create_dir_all(folder)?;
        let folder = folder.canonicalize()?;
        for name in FILES.iter().map(Path::new).chain(screenshots) {
            remove_leftover(&folder, name)?;
        }
        let evidence = Self(Arc::new(Mutex::new(Inner {
            folder,
            report,
            logs: None,
            position: Some(0),
            captured: None,
            saved: SavedAt::default(),
            event_cursor: 0,
            verdict: None,
            started: Instant::now(),
            summarized: false,
        })));
        evidence.lock().write_report()?;
        Ok(evidence)
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn folder(&self) -> PathBuf {
        self.lock().folder.clone()
    }

    pub fn report(&self) -> Report {
        self.lock().report.clone()
    }

    /// The logs `finish` copies. They must still exist then.
    pub fn attach(&self, logs: DeviceLogs) {
        self.lock().logs = Some(logs);
    }

    /// Records the step outcomes so far and, when the run has moved to another step, what the
    /// devices show. Returns whether it moved.
    pub fn record(&self, run: &Run, devices: &dyn Devices) -> bool {
        let moved = {
            let mut inner = self.lock();
            if inner.verdict.is_none() {
                inner.report.steps = run.results();
                inner.position = run.current();
            }
            inner.captured.replace(run.current()) != Some(run.current())
        };
        if moved {
            self.capture(run.current(), devices);
        }
        moved
    }

    /// Saves the new events, the snapshot and the lens.
    fn capture(&self, position: Position, devices: &dyn Devices) {
        let events = devices.all_events_since(self.lock().event_cursor);
        let lines: String = events.iter().map(|event| format!("{event}\n")).collect();
        let snapshot = devices.snapshot();
        // Before the firmware draws, the lens is a diagnostic canvas of the emulator's.
        let lens = snapshot["g2"]
            .is_object()
            .then(|| devices.lens().ok())
            .flatten()
            .filter(|lens| lens.drawn);

        let mut inner = self.lock();
        if inner.verdict.is_some() {
            return;
        }
        let folder = inner.folder.clone();
        let appended = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(folder.join("events.jsonl"))
            .and_then(|mut file| file.write_all(lines.as_bytes()));
        if written("events.jsonl", appended) {
            inner.saved.events = Some(position);
        }
        if let Some(last) = events.last().and_then(|event| event["seq"].as_u64()) {
            inner.event_cursor = last;
        }
        let snapshot = format!("{snapshot:#}\n");
        if written(
            "snapshot.json",
            write(&folder, "snapshot.json", snapshot.as_bytes()),
        ) {
            inner.saved.snapshot = Some(position);
        }
        if let Some(lens) = lens {
            let png = LensCanvas::from_4bpp(&lens.pixels)
                .to_png_default(1)
                .map_err(std::io::Error::other)
                .and_then(|png| write(&folder, "lens.png", &png));
            let raw = write(&folder, "lens.4bpp", &lens.pixels);
            if written("lens.4bpp", raw) & written("lens.png", png) {
                inner.saved.lens = Some(position);
            }
        }
        written("report.json", inner.write_report());
    }

    /// `finish`, then prints the summary once. Another thread that concludes meanwhile waits
    /// for the print, so neither ends the process halfway through it.
    pub fn conclude(&self, stop: Option<Stop>) -> Verdict {
        let verdict = self.finish(stop);
        let mut inner = self.lock();
        if !inner.summarized {
            inner.summarized = true;
            let summary = inner.report.summary(&inner.folder);
            // A closed stdout must not turn a result into a panic.
            let _ = writeln!(std::io::stdout(), "{summary}");
        }
        verdict
    }

    /// Writes the final report, and the lens references of a bless run that passed. The first
    /// call decides the verdict; later calls return it.
    pub fn finish(&self, stop: Option<Stop>) -> Verdict {
        let mut inner = self.lock();
        if let Some(verdict) = inner.verdict {
            return verdict;
        }
        // Before the first `record` the devices are still booting, and no step has begun.
        if let Some(Stop::TimedOut(limit)) = &stop
            && inner.captured.is_some()
            && let Some(step) = inner.position.and_then(|i| inner.report.steps.get_mut(i))
        {
            step.outcome = Outcome::Failed(format!("timed out after {} s", limit.as_secs()));
        }
        inner.report.stop = stop;
        if inner.report.bless && inner.report.verdict() == Verdict::Passed {
            match inner.report.write_references() {
                Ok(done) => say(done),
                Err(why) => {
                    let why = format!("the lens references were not recorded: {why}");
                    inner.report.stop = Some(Stop::NotRecorded(why));
                }
            }
        }
        inner.verdict = Some(inner.report.verdict());
        inner.copy_logs();
        if let Err(err) = inner.write_report() {
            let why = format!("the report was not written: {err}");
            say(format!("harness: {why}"));
            // A pass that left no report is not one.
            if inner.report.verdict() == Verdict::Passed {
                inner.report.stop = Some(Stop::NotRecorded(why));
            }
        }
        let verdict = inner.report.verdict();
        inner.verdict = Some(verdict);
        verdict
    }
}

#[cfg(test)]
mod tests;
