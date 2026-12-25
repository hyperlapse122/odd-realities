//! `even-emu test`: the unattended mode of the test harness. It never reads stdin.

use clap::Args;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::harness::report::aggregate;
use even_emulator_core::harness::run::run_unattended;
use even_emulator_core::harness::scenario::{Source, bless};
use even_emulator_core::harness::watchdog::{Watchdog, exit_now, forward_signal};
use even_emulator_core::harness::{Evidence, Job, Mode, Run, Stop};
use even_emulator_core::session::{EmulatorSession, SCENARIO_FILES};
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, mpsc};
use std::time::Duration;

const COULD_NOT_RUN: i32 = 2;
/// How long stopping Renode may take once the result is written.
const STOP_LIMIT: Duration = Duration::from_secs(10);

#[derive(Args)]
pub struct TestArgs {
    /// A bundled scenario name or a scenario file
    #[arg(required_unless_present = "all", conflicts_with = "all")]
    scenario: Option<String>,
    /// Every bundled scenario, each in its own process
    #[arg(long)]
    all: bool,
    /// Seconds before the run fails; the scenario's own limit otherwise
    #[arg(long, value_parser = clap::value_parser!(u64).range(1..))]
    timeout: Option<u64>,
    /// Result folder (with --all, one folder per scenario inside it)
    #[arg(long)]
    out: Option<PathBuf>,
    /// Record the lens reference hashes for this firmware version if everything else passes
    #[arg(long)]
    bless: bool,
}

/// SIGINT and SIGTERM, as the number of the signal that arrived.
fn watch_signals() -> std::io::Result<Arc<AtomicUsize>> {
    let signal = Arc::new(AtomicUsize::new(0));
    for number in [signal_hook::consts::SIGINT, signal_hook::consts::SIGTERM] {
        signal_hook::flag::register_usize(number, signal.clone(), number as usize)?;
    }
    Ok(signal)
}

pub fn run(config: EmulatorConfig, args: &TestArgs) -> i32 {
    let signal = match watch_signals() {
        Ok(signal) => signal,
        Err(err) => {
            eprintln!("cannot watch for signals: {err}");
            return COULD_NOT_RUN;
        }
    };
    match &args.scenario {
        Some(scenario) => run_one(config, args, scenario, signal),
        None => run_all(config, args, &signal),
    }
}

/// Validates every scenario, then runs each in a child process, so one that stalls or times
/// out does not take the rest with it.
fn run_all(config: EmulatorConfig, args: &TestArgs, signal: &AtomicUsize) -> i32 {
    for (name, _) in SCENARIO_FILES {
        let source = Source::Bundled((*name).to_string());
        if let Err(err) = source.load() {
            eprintln!("{name}: {err}");
            return COULD_NOT_RUN;
        }
    }
    drop(config);
    // The child gets this command line with `--all` and `--out` replaced.
    let mut shared: Vec<OsString> = Vec::new();
    let mut words = std::env::args_os().skip(1);
    while let Some(word) = words.next() {
        match word.to_str() {
            Some("--all") => {}
            Some("--out") => drop(words.next()),
            Some(text) if text.starts_with("--out=") => {}
            _ => shared.push(word),
        }
    }
    let program = match std::env::current_exe() {
        Ok(program) => program,
        Err(err) => {
            eprintln!("cannot find even-emu: {err}");
            return COULD_NOT_RUN;
        }
    };
    let mut codes = Vec::new();
    let mut names = Vec::new();
    for (name, _) in SCENARIO_FILES {
        let mut command = std::process::Command::new(&program);
        command.args(&shared).arg(name);
        if let Some(out) = &args.out {
            command.arg("--out").arg(out.join(name));
        }
        command.stdin(std::process::Stdio::null());
        let status = command.spawn().and_then(|mut child| {
            let mut forwarded = false;
            loop {
                if let Some(status) = child.try_wait()? {
                    return Ok(status);
                }
                let number = signal.load(Ordering::SeqCst);
                if number != 0 && !forwarded {
                    forwarded = true;
                    forward_signal(child.id(), number as i32);
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        });
        let code = match status {
            Ok(status) => status.code().unwrap_or(COULD_NOT_RUN),
            Err(err) => {
                eprintln!("{name}: cannot run: {err}");
                COULD_NOT_RUN
            }
        };
        codes.push(code);
        names.push(*name);
        let number = signal.load(Ordering::SeqCst);
        if number != 0 {
            codes.push(128 + number as i32);
            break;
        }
    }
    println!("\nexit codes:");
    for (name, code) in names.iter().zip(&codes) {
        println!("  {code:<3} {name}");
    }
    aggregate(&codes)
}

/// Prints the result, stops the devices and ends the process.
fn report_and_exit(
    evidence: &Evidence,
    stop: Option<Stop>,
    session: Option<Arc<EmulatorSession>>,
) -> ! {
    let verdict = evidence.conclude(stop);
    if let Some(session) = session {
        let (done, stopped) = mpsc::channel();
        std::thread::spawn(move || {
            session.stop();
            let _ = done.send(());
        });
        // A stalled Renode is left to the lifeline its supervisor holds.
        let _ = stopped.recv_timeout(STOP_LIMIT);
    }
    exit_now(verdict.exit_code())
}

fn run_one(
    config: EmulatorConfig,
    args: &TestArgs,
    argument: &str,
    signal: Arc<AtomicUsize>,
) -> i32 {
    let source = Source::resolve(argument);
    let job = match Job::load(source, config, args.timeout, args.out.clone()) {
        Ok(job) => job,
        Err(err) => {
            eprintln!("{argument}: {err}");
            return COULD_NOT_RUN;
        }
    };
    let (evidence, mut run) = match job.open(Mode::Unattended, args.bless) {
        Ok(opened) => opened,
        Err(err) => {
            eprintln!("cannot write {}: {err}", job.folder.display());
            return COULD_NOT_RUN;
        }
    };
    let watchdog = {
        let evidence = evidence.clone();
        Watchdog::start(job.timeout, signal.clone(), move |stop| {
            report_and_exit(&evidence, Some(stop), None)
        })
    };
    let could_not_run =
        |why: String| report_and_exit(&evidence, Some(Stop::CouldNotRun(why)), None);
    if let Some(why) = job.blocker() {
        could_not_run(why);
    }
    let session = match EmulatorSession::new(job.config.clone()) {
        Ok(session) => Arc::new(session),
        Err(err) => could_not_run(format!("the devices did not start: {err}")),
    };
    evidence.attach(session.logs());
    if let Err(err) = session.start() {
        // The logs of the failed boot go away with the session.
        let why = format!("the devices did not start: {err}");
        report_and_exit(&evidence, Some(Stop::CouldNotRun(why)), Some(session));
    }
    session.set_scenario_base(evidence.folder());
    evidence.capture(session.as_ref());

    let mut shown = None;
    let mut progress = |run: &Run| {
        evidence.progress(run);
        if run.current() != shown {
            shown = run.current();
            evidence.capture(session.as_ref());
            if let Some(index) = shown {
                let id = &run.results()[index].id;
                eprintln!("{} {}/{} {id}", job.source.id(), index + 1, run.len());
            }
        }
    };
    progress(&run);
    run_unattended(&mut run, session.as_ref(), progress);
    watchdog.disarm();

    let number = signal.load(Ordering::SeqCst);
    let stop = (number != 0).then_some(Stop::Interrupted(number as i32));
    if args.bless
        && let Err(err) = record(&job, &evidence, &run, stop.clone())
    {
        eprintln!("--bless wrote nothing: {err}");
    }
    report_and_exit(&evidence, stop, Some(session.clone()))
}

/// Writes the lens hashes into the scenario file, only for a run that passed.
fn record(job: &Job, evidence: &Evidence, run: &Run, stop: Option<Stop>) -> Result<(), String> {
    let report = evidence.report();
    if evidence.finish(stop).exit_code() != 0 {
        return Err("the run did not pass".into());
    }
    let Some(version) = report.firmware.lens_version() else {
        return Err("the G2 firmware version is unknown".into());
    };
    if run.blessed().is_empty() {
        return Err("the scenario has no look step".into());
    }
    let file = job.source.file();
    let text = std::fs::read_to_string(&file).map_err(|e| e.to_string())?;
    let text = bless(&text, &version, run.blessed()).map_err(|e| e.to_string())?;
    std::fs::write(&file, text).map_err(|e| e.to_string())?;
    eprintln!("blessed {version} in {}", file.display());
    Ok(())
}
