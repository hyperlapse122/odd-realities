//! `even-emu test`: the unattended mode of the test harness. It never reads stdin.

use clap::Args;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::harness::{
    Evidence, Job, Mode, Run, Signals, Source, Started, Stop, Verdict, aggregate, exit_now,
    run_unattended, say,
};
use even_emulator_core::session::{EmulatorSession, SCENARIO_FILES};
use std::ffi::OsString;
use std::io::Write as _;
use std::path::PathBuf;
use std::sync::{Arc, mpsc};
use std::time::Duration;

const COULD_NOT_RUN: i32 = Verdict::CouldNotRun.exit_code();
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

pub fn run(config: EmulatorConfig, args: &TestArgs) -> i32 {
    match &args.scenario {
        Some(scenario) => run_one(config, args, scenario),
        None => {
            // The children read the settings from their own command line.
            drop(config);
            run_all(args)
        }
    }
}

/// Validates every scenario, then runs each in a child process, so one that stalls or times
/// out does not take the rest with it.
fn run_all(args: &TestArgs) -> i32 {
    let signals = match Signals::watch() {
        Ok(signals) => signals,
        Err(err) => {
            say(format!("cannot watch signals: {err}"));
            return COULD_NOT_RUN;
        }
    };
    for (name, _) in SCENARIO_FILES {
        let source = Source::Bundled((*name).to_string());
        if let Err(err) = source.load() {
            say(format!("{name}: {err}"));
            return COULD_NOT_RUN;
        }
    }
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
            say(format!("cannot find even-emu: {err}"));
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
                if let Some(signal) = signals.arrived()
                    && !forwarded
                {
                    forwarded = true;
                    signal.send(&child);
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        });
        let code = match status {
            Ok(status) => status.code().unwrap_or(COULD_NOT_RUN),
            Err(err) => {
                say(format!("{name}: cannot run: {err}"));
                COULD_NOT_RUN
            }
        };
        codes.push(code);
        names.push(*name);
        if let Some(signal) = signals.arrived() {
            codes.push(Verdict::Interrupted(signal).exit_code());
            break;
        }
    }
    let mut summary = String::from("\nexit codes:\n");
    for (name, code) in names.iter().zip(&codes) {
        summary.push_str(&format!("  {code:<3} {name}\n"));
    }
    let _ = std::io::stdout().write_all(summary.as_bytes());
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

fn run_one(config: EmulatorConfig, args: &TestArgs, argument: &str) -> i32 {
    let source = Source::resolve(argument);
    let job = match Job::load(source, config, args.timeout, args.out.clone()) {
        Ok(job) => job,
        Err(err) => {
            say(format!("{argument}: {err}"));
            return COULD_NOT_RUN;
        }
    };
    let started = job.start(Mode::Unattended, args.bless, |verdict| {
        exit_now(verdict.exit_code())
    });
    let Started {
        evidence,
        mut run,
        watchdog,
    } = match started {
        Ok(started) => started,
        Err(verdict) => return verdict.exit_code(),
    };
    let did_not_start = |err| {
        Some(Stop::CouldNotRun(format!(
            "the devices did not start: {err}"
        )))
    };
    let session = match EmulatorSession::new(job.config.clone()) {
        Ok(session) => Arc::new(session),
        Err(err) => report_and_exit(&evidence, did_not_start(err), None),
    };
    evidence.attach(session.logs());
    if let Err(err) = session.start() {
        // The logs of the failed boot go away with the session.
        report_and_exit(&evidence, did_not_start(err), Some(session));
    }
    session.set_scenario_base(evidence.folder());

    let progress = |run: &Run| {
        if evidence.record(run, session.as_ref())
            && let Some(index) = run.current()
        {
            let id = &run.results()[index].id;
            let total = run.step_count();
            say(format!("{} {}/{total} {id}", job.source.id(), index + 1));
        }
    };
    progress(&run);
    run_unattended(&mut run, session.as_ref(), progress);
    report_and_exit(&evidence, watchdog.disarm(), Some(session.clone()))
}
