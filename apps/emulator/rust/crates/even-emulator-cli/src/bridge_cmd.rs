//! `even-emu bridge`: one emulator session behind the raw-GATT WebSocket bridge.

use clap::Args;
use even_emulator_bridge::{Bind, Bridge, BridgeConfig, Clock};
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::errors::EmulatorError;
use even_emulator_core::session::EmulatorSession;
use serde_json::{Value, json};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const EVIDENCE_INTERVAL: Duration = Duration::from_millis(250);
const EVIDENCE_EVENTS: usize = 5_000;
const FORCE_EXIT_AFTER: Duration = Duration::from_secs(1);

#[derive(Args)]
pub struct BridgeArgs {
    /// Listen on every interface and advertise `_even-emu._tcp` over DNS-SD (default: 127.0.0.1 only)
    #[arg(long)]
    lan: bool,
    /// WebSocket port; 0 picks a free port [default: 47811, or a free port when it is taken]
    #[arg(long)]
    port: Option<u16>,
    /// Fixed token instead of a per-run one
    #[arg(long)]
    token: Option<String>,
    /// Pump interval in milliseconds (1..1000)
    #[arg(long, default_value_t = 10)]
    pump_ms: u64,
    /// Logical-clock advance per pump tick in milliseconds (1..1000)
    #[arg(long, default_value_t = 10)]
    pump_step_ms: u32,
    /// Drop notifications larger than the connection ATT MTU minus 3 bytes
    #[arg(long)]
    strict_notification_mtu: bool,
    /// Bounded write queue per connection (1..1024)
    #[arg(long, default_value_t = 64)]
    max_write_queue: usize,
    /// Emulator event log page size (1..2000)
    #[arg(long, default_value_t = 500)]
    event_page_size: usize,
    #[arg(long)]
    g2_delay_patch: bool,
    /// Write read-only status/snapshot/event JSON here every 250 ms and on shutdown (never the token)
    #[arg(long)]
    evidence_file: Option<PathBuf>,
    /// Capture only the initial and final snapshots during long transfers.
    #[arg(long, requires = "evidence_file")]
    evidence_endpoints_only: bool,
}

fn evidence(bridge: &Bridge, session: &EmulatorSession) -> Value {
    let startup = bridge.startup();
    json!({
        "url": startup.url,
        "port": startup.port,
        "emulator": startup.emulator.to_json(),
        "status": session.status(),
        "snapshot": session.snapshot(),
        "lastEventSeq": session.last_event_seq(),
        "events": session.events_since(0, None, EVIDENCE_EVENTS),
        "commands": bridge.commands().iter().map(|record| record.to_json()).collect::<Vec<_>>(),
    })
}

fn write_evidence(path: &Path, value: &Value) -> Result<(), EmulatorError> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent)?;
    }
    let mut temporary = path.as_os_str().to_owned();
    temporary.push(".tmp");
    std::fs::write(
        &temporary,
        format!("{}\n", serde_json::to_string_pretty(value)?),
    )?;
    std::fs::rename(&temporary, path)?;
    Ok(())
}

/// The first SIGINT, SIGTERM or SIGHUP starts a clean shutdown. One Ctrl-C can arrive twice,
/// from the terminal and from a wrapper that forwards it, so only a signal at least
/// [`FORCE_EXIT_AFTER`] after the first exits at once.
fn watch_signals(shutdown: Arc<AtomicBool>) -> std::io::Result<()> {
    use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
    let mut signals = signal_hook::iterator::Signals::new([SIGINT, SIGTERM, SIGHUP])?;
    std::thread::Builder::new()
        .name("even-emu-signals".into())
        .spawn(move || {
            let mut first: Option<Instant> = None;
            for _ in signals.forever() {
                match first {
                    None => {
                        first = Some(Instant::now());
                        shutdown.store(true, Ordering::SeqCst);
                    }
                    Some(at) if at.elapsed() >= FORCE_EXIT_AFTER => std::process::exit(130),
                    Some(_) => {}
                }
            }
        })?;
    Ok(())
}

pub fn run(mut config: EmulatorConfig, args: &BridgeArgs) -> Result<(), EmulatorError> {
    // Before anything a wrapper can react to, so a signal sent right after the startup line
    // still shuts down cleanly.
    let shutdown = Arc::new(AtomicBool::new(false));
    watch_signals(Arc::clone(&shutdown))?;
    if args.g2_delay_patch {
        config.g2_delay_patch = true;
    }
    let session = Arc::new(EmulatorSession::new(config)?);
    session.start()?;
    let bridge_config = BridgeConfig {
        bind: if args.lan { Bind::Lan } else { Bind::Loopback },
        port: args.port,
        token: args.token.clone(),
        clock: Clock::Bridge {
            interval: Duration::from_millis(args.pump_ms),
            step_ms: args.pump_step_ms,
        },
        strict_notification_mtu: args.strict_notification_mtu,
        max_write_queue: args.max_write_queue,
        event_page_size: args.event_page_size,
        service_support: None,
    };
    let mut bridge = match Bridge::start(Arc::clone(&session), bridge_config) {
        Ok(bridge) => bridge,
        Err(err) => {
            session.stop();
            return Err(EmulatorError::other(err.to_string()));
        }
    };
    let flush = |bridge: &Bridge| match &args.evidence_file {
        Some(path) => write_evidence(path, &evidence(bridge, &session)),
        None => Ok(()),
    };
    flush(&bridge)?;
    let mut stdout = std::io::stdout();
    writeln!(stdout, "{}", bridge.startup().to_json())?;
    stdout.flush()?;

    let mut next_flush = Instant::now() + EVIDENCE_INTERVAL;
    while !shutdown.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(20));
        if !args.evidence_endpoints_only && Instant::now() >= next_flush {
            next_flush += EVIDENCE_INTERVAL;
            let _ = flush(&bridge);
        }
    }
    let _ = flush(&bridge);
    bridge.close();
    session.stop();
    Ok(())
}
