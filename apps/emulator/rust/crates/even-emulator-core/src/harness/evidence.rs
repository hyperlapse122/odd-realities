//! The result folder. It is written as the run goes, because a stalled Renode cannot be
//! asked anything afterwards, and it is the only writer of the folder. Device calls happen
//! outside its lock, so a watchdog can always finish the report.

use super::report::{Report, Stop, Verdict};
use super::run::{Devices, Outcome, Run};
use serde_json::Value;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

const EVENT_PAGE: usize = 1_000;
/// Every file a run writes, so an earlier run's leftovers cannot pass for this one's.
const FILES: [&str; 7] = [
    "report.json",
    "events.jsonl",
    "snapshot.json",
    "lens.png",
    "lens.4bpp",
    "renode.log",
    "firmware.log",
];

struct Inner {
    folder: PathBuf,
    report: Report,
    run_dir: Option<PathBuf>,
    current: Option<usize>,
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

fn warn(what: &str, result: std::io::Result<()>) {
    if let Err(err) = result {
        eprintln!("harness: cannot write {what}: {err}");
    }
}

impl Inner {
    fn write_report(&mut self) {
        self.report.elapsed = self.started.elapsed();
        let json = self.report.to_json(self.verdict.is_some());
        let text = format!("{json:#}\n");
        warn(
            "report.json",
            write(&self.folder, "report.json", text.as_bytes()),
        );
    }

    /// Renode's own output and the G2 firmware's UART log. R1 firmware logs are events.
    fn copy_logs(&self) {
        let Some(run_dir) = &self.run_dir else { return };
        let collect = |files: &[&str]| {
            let mut out = Vec::new();
            for file in files {
                if let Ok(bytes) = std::fs::read(run_dir.join(file)) {
                    out.extend(format!("==> {file} <==\n").into_bytes());
                    out.extend(bytes);
                    out.push(b'\n');
                }
            }
            out
        };
        for (name, files) in [
            (
                "renode.log",
                &["g2/g2.log", "g2/left/g2.log", "r1/r1.log"][..],
            ),
            ("firmware.log", &["g2/uart1.txt", "g2/left/uart1.txt"][..]),
        ] {
            warn(name, write(&self.folder, name, &collect(files)));
        }
    }
}

impl Evidence {
    pub fn create(folder: &Path, report: Report) -> std::io::Result<Self> {
        std::fs::create_dir_all(folder)?;
        let folder = folder.canonicalize()?;
        for name in FILES {
            match std::fs::remove_file(folder.join(name)) {
                Err(err) if err.kind() != std::io::ErrorKind::NotFound => return Err(err),
                _ => {}
            }
        }
        let evidence = Self(Arc::new(Mutex::new(Inner {
            folder,
            report,
            run_dir: None,
            current: None,
            event_cursor: 0,
            verdict: None,
            started: Instant::now(),
            summarized: false,
        })));
        evidence.lock().write_report();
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

    /// Where the running devices keep their logs.
    pub fn attach(&self, run_dir: PathBuf) {
        self.lock().run_dir = Some(run_dir);
    }

    /// Records the step outcomes so far, without asking the devices anything.
    pub fn progress(&self, run: &Run) {
        let mut inner = self.lock();
        if inner.verdict.is_none() {
            inner.report.steps = run.results();
            inner.current = run.current();
        }
    }

    /// Saves the new events, the snapshot and the lens.
    pub fn capture(&self, devices: &dyn Devices) {
        let mut since = self.lock().event_cursor;
        let mut lines = Vec::new();
        loop {
            let page = devices.events_since(since, EVENT_PAGE);
            for event in &page {
                lines.extend(format!("{event}\n").into_bytes());
            }
            match page.last().and_then(|e| e["seq"].as_u64()) {
                Some(last) if last > since => since = last,
                _ => break,
            }
        }
        let snapshot: Value = devices.snapshot();
        let has_g2 = snapshot["g2"].is_object();
        let lens = has_g2.then(|| (devices.lens().ok(), devices.lens_png().ok()));

        let mut inner = self.lock();
        if inner.verdict.is_some() {
            return;
        }
        let folder = inner.folder.clone();
        let appended = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(folder.join("events.jsonl"))
            .and_then(|mut file| file.write_all(&lines));
        warn("events.jsonl", appended);
        inner.event_cursor = since;
        warn(
            "snapshot.json",
            write(
                &folder,
                "snapshot.json",
                format!("{snapshot:#}\n").as_bytes(),
            ),
        );
        if let Some((pixels, png)) = lens {
            if let Some(pixels) = pixels {
                warn("lens.4bpp", write(&folder, "lens.4bpp", &pixels));
            }
            if let Some(png) = png {
                warn("lens.png", write(&folder, "lens.png", &png));
            }
        }
        inner.write_report();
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

    /// Writes the final report. The first call decides the verdict; later calls return it.
    pub fn finish(&self, stop: Option<Stop>) -> Verdict {
        let mut inner = self.lock();
        if let Some(verdict) = inner.verdict {
            return verdict;
        }
        if let Some(Stop::TimedOut(limit)) = &stop
            && let Some(step) = inner.current.and_then(|i| inner.report.steps.get_mut(i))
        {
            step.outcome = Outcome::Failed(format!("timed out after {} s", limit.as_secs()));
        }
        inner.report.stop = stop;
        let verdict = inner.report.verdict();
        inner.verdict = Some(verdict);
        inner.copy_logs();
        inner.write_report();
        verdict
    }
}
