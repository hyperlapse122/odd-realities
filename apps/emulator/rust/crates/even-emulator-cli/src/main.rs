//! even-emu command line surface: headless CLI, HTTP API/SSE server and stdio agent protocol.

mod bridge_cmd;
mod server;
mod test_cmd;

use clap::{Args, Parser, Subcommand};
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::errors::EmulatorError;
use even_emulator_core::session::{EmulatorSession, scenario_catalog};
use even_emulator_core::util::b64_or_hex;
use serde_json::{Value, json};
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Parser)]
#[command(
    name = "even-emu",
    version,
    about = "Even G2/R1 firmware emulator (headless and headed)",
    long_about = "Even G2/R1 firmware emulator. Executes the supplied original firmware on Renode boards."
)]
struct Cli {
    #[arg(long, global = true)]
    firmware_dir: Option<PathBuf>,
    #[arg(long, global = true)]
    g2_bundle: Option<PathBuf>,
    #[arg(long, global = true)]
    g2_boot: Option<PathBuf>,
    #[arg(long, global = true)]
    g2_main: Option<PathBuf>,
    #[arg(long, global = true)]
    r1_app: Option<PathBuf>,
    #[arg(long, global = true)]
    r1_dat: Option<PathBuf>,
    #[arg(long, global = true)]
    renode: Option<PathBuf>,
    #[arg(long, global = true)]
    seed: Option<i64>,
    #[arg(long, global = true)]
    storage_dir: Option<PathBuf>,
    #[command(subcommand)]
    cmd: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Check runtime, firmware paths and schema
    Doctor,
    /// Print status and capabilities
    Info,
    /// Print feature catalog
    Features,
    /// List bundled scenarios
    Scenarios,
    /// Run headless for a duration or scenario
    Run(RunArgs),
    /// Run a test scenario unattended and judge it: exit 0 passed, 1 failed, 2 could not
    /// run, 3 incomplete, 130/143 interrupted
    Test(test_cmd::TestArgs),
    /// Send a wire frame, G2 protobuf message or R1 v2 command
    Send(SendArgs),
    /// Inject a physical/hardware input
    Inject(InjectArgs),
    /// Save lens framebuffer as PNG
    Screenshot(ScreenshotArgs),
    /// Serve headless API or headed web workbench
    Serve(ServeArgs),
    /// JSON-lines agent protocol over stdin/stdout
    Stdio,
    /// Serve the raw-GATT WebSocket bridge (docs/gatt-bridge.md) until SIGINT/SIGTERM
    Bridge(bridge_cmd::BridgeArgs),
    /// Export event log JSON
    ExportLog(ExportLogArgs),
    /// Inspect firmware containers
    Firmware(FirmwareArgs),
}

#[derive(Args)]
struct RunArgs {
    #[arg(long, default_value_t = 1.0)]
    seconds: f64,
    #[arg(long, default_value_t = 1)]
    steps: i64,
    #[arg(long, default_value_t = 0.0)]
    step_delay: f64,
    #[arg(long)]
    scenario: Option<PathBuf>,
    #[arg(long)]
    scenario_name: Option<String>,
    #[arg(long)]
    out: Option<PathBuf>,
    #[arg(long, default_value = "g2")]
    frame_device: String,
    #[arg(long, default_value_t = 1)]
    scale: usize,
    #[arg(long, default_value_t = 2000)]
    event_limit: usize,
}

#[derive(Args)]
struct SendArgs {
    #[arg(long, value_parser = ["auto", "wire", "g2", "message", "r1"], default_value = "auto")]
    mode: String,
    #[arg(long, default_value = "g2")]
    device: String,
    #[arg(long, default_value = "g2_r")]
    channel: String,
    #[arg(long, default_value = "")]
    data: String,
    #[arg(long)]
    sid: Option<String>,
    #[arg(long, default_value = "")]
    payload: String,
    #[arg(long, default_value_t = 0)]
    flags: u64,
    #[arg(long)]
    sync_id: Option<u64>,
    #[arg(long, default_value_t = 247)]
    mtu: usize,
    #[arg(long)]
    message: Option<String>,
    #[arg(long, default_value = "{}")]
    fields: String,
    #[arg(long)]
    r1_module: Option<String>,
    #[arg(long)]
    r1_cmd: Option<String>,
    #[arg(long)]
    r1_sub: Option<String>,
    #[arg(long, default_value_t = 0)]
    status: u8,
    #[arg(long, default_value_t = 1)]
    serial: u16,
    #[arg(long, default_value = "firmware", value_parser = ["firmware", "app"])]
    variant: String,
}

#[derive(Args)]
struct InjectArgs {
    #[arg(long, default_value = "g2")]
    device: String,
    #[arg(long)]
    kind: String,
    #[arg(long, default_value = "{}")]
    payload: String,
}

#[derive(Args)]
struct ScreenshotArgs {
    #[arg(long, default_value = "g2")]
    device: String,
    #[arg(long, default_value = "frame.png")]
    out: PathBuf,
    #[arg(long, default_value_t = 1)]
    scale: usize,
    #[arg(long, default_value_t = 0.0)]
    seconds: f64,
}

#[derive(Args)]
struct ServeArgs {
    #[arg(long, default_value = "127.0.0.1")]
    host: String,
    #[arg(long, default_value_t = 8765)]
    port: u16,
    #[arg(long)]
    headless: bool,
    #[arg(long)]
    open: bool,
    #[arg(long)]
    verbose: bool,
}

#[derive(Args)]
struct ExportLogArgs {
    #[arg(long, default_value = "events.json")]
    out: Option<PathBuf>,
    #[arg(long, default_value_t = 0)]
    since: u64,
    #[arg(long)]
    device: Option<String>,
    #[arg(long, default_value_t = 100000)]
    limit: usize,
}

#[derive(Args)]
struct FirmwareArgs {
    #[command(subcommand)]
    cmd: FirmwareCommands,
}

#[derive(Subcommand)]
enum FirmwareCommands {
    /// Inspect a firmware image, EVENOTA bundle or Nordic DFU init packet
    Inspect { path: PathBuf },
}

fn apply_cli(cli: &Cli) -> EmulatorConfig {
    let mut config = EmulatorConfig::from_env();
    if let Some(v) = &cli.firmware_dir {
        config.firmware_dir = Some(v.clone());
    }
    if let Some(v) = &cli.g2_bundle {
        config.g2_bundle = Some(v.clone());
    }
    if let Some(v) = &cli.g2_boot {
        config.g2_boot = Some(v.clone());
    }
    if let Some(v) = &cli.g2_main {
        config.g2_main = Some(v.clone());
    }
    if let Some(v) = &cli.r1_app {
        config.r1_app = Some(v.clone());
    }
    if let Some(v) = &cli.r1_dat {
        config.r1_dat = Some(v.clone());
    }
    if let Some(v) = &cli.renode {
        config.renode = Some(v.clone());
    }
    if let Some(v) = cli.seed {
        config.seed = v;
    }
    if let Some(v) = &cli.storage_dir {
        config.storage_dir = Some(v.clone());
    }
    config
}

fn parse_json_arg(text: &str) -> Result<Value, EmulatorError> {
    if text.is_empty() {
        return Ok(json!({}));
    }
    if let Some(file) = text.strip_prefix('@') {
        let raw = std::fs::read_to_string(file)?;
        return Ok(serde_json::from_str(&raw)?);
    }
    Ok(serde_json::from_str(text)?)
}

fn parse_sid_arg(text: &str) -> Value {
    if let Some(hex) = text.strip_prefix("0x").or_else(|| text.strip_prefix("0X")) {
        if let Ok(v) = u32::from_str_radix(hex, 16) {
            return Value::from(v);
        }
    } else if let Ok(v) = text.parse::<u32>() {
        return Value::from(v);
    }
    Value::String(text.to_string())
}

fn cmd_run(session: &EmulatorSession, args: &RunArgs) -> Result<Value, EmulatorError> {
    session.start()?;
    if let Some(out) = &args.out {
        session.set_scenario_base(out.clone());
    }
    let scenario = if let Some(path) = &args.scenario {
        let raw = std::fs::read_to_string(path)?;
        Some(serde_json::from_str::<Value>(&raw)?)
    } else if let Some(name) = &args.scenario_name {
        let file = if name.ends_with(".json") {
            name.clone()
        } else {
            format!("{name}.json")
        };
        let catalog = scenario_catalog();
        let exists = catalog
            .iter()
            .any(|item| item.get("file").and_then(|v| v.as_str()) == Some(file.as_str()));
        if !exists {
            return Err(EmulatorError::protocol(format!(
                "unknown scenario {name:?}"
            )));
        }
        return finish_scenario(session, &session.run_scenario_file(&file)?, args);
    } else {
        None
    };
    let res = if let Some(scenario) = scenario {
        session.scenario_run(&scenario)?
    } else {
        let steps = args.steps.max(1);
        let step_ms = ((args.seconds * 1000.0) / steps as f64).round() as i64;
        for _ in 0..steps {
            session.advance(step_ms)?;
            if args.step_delay > 0.0 {
                std::thread::sleep(std::time::Duration::from_secs_f64(args.step_delay));
            }
        }
        json!({
            "snapshot": session.snapshot(),
            "events": session.events_since(0, None, args.event_limit),
        })
    };
    finish_scenario(session, &res, args)
}

fn finish_scenario(
    session: &EmulatorSession,
    res: &Value,
    args: &RunArgs,
) -> Result<Value, EmulatorError> {
    if let Some(out) = &args.out {
        std::fs::create_dir_all(out)?;
        let snapshot = res
            .get("snapshot")
            .cloned()
            .unwrap_or_else(|| session.snapshot());
        std::fs::write(out.join("result.json"), serde_json::to_string_pretty(res)?)?;
        std::fs::write(
            out.join("snapshot.json"),
            serde_json::to_string_pretty(&snapshot)?,
        )?;
        std::fs::write(
            out.join("frame.png"),
            session.screenshot_png(&args.frame_device, args.scale)?,
        )?;
        std::fs::write(
            out.join("frame.4bpp"),
            session.screenshot_4bpp(&args.frame_device)?,
        )?;
        std::fs::write(
            out.join("events.json"),
            serde_json::to_string_pretty(&session.events_since(0, None, 100000))?,
        )?;
        return Ok(Value::String(out.to_string_lossy().to_string()));
    }
    Ok(res.clone())
}

fn cmd_send(session: &EmulatorSession, args: &SendArgs) -> Result<Value, EmulatorError> {
    session.start()?;
    let result = if args.mode == "wire" {
        let data = b64_or_hex(Some(&args.data))?;
        session.send_wire(&args.device, &args.channel, &data)?
    } else if let Some(message) = &args.message {
        let fields = parse_json_arg(&args.fields)?;
        let sid_value = args.sid.as_ref().map(|s| parse_sid_arg(s));
        session.g2_message(
            message,
            &fields,
            sid_value.as_ref(),
            args.flags,
            args.sync_id,
            args.mtu,
            &args.channel,
        )?
    } else if args.mode == "r1" || args.r1_module.is_some() {
        let module = args
            .r1_module
            .clone()
            .map(Value::String)
            .ok_or_else(|| EmulatorError::protocol("--r1-module is required for R1 send"))?;
        let cmd = args
            .r1_cmd
            .clone()
            .map(Value::String)
            .unwrap_or_else(|| json!(0));
        let sub = args
            .r1_sub
            .clone()
            .map(Value::String)
            .unwrap_or_else(|| json!(0));
        session.r1_send(
            &module,
            &cmd,
            &sub,
            Some(args.payload.as_str()),
            args.status,
            args.serial,
            &args.variant,
            "r1",
        )?
    } else if args.mode == "g2" || args.mode == "message" || args.sid.is_some() {
        let sid = args
            .sid
            .clone()
            .map(|s| parse_sid_arg(&s))
            .ok_or_else(|| EmulatorError::protocol("--sid is required for G2 send"))?;
        session.g2_send(
            &sid,
            Some(args.payload.as_str()),
            args.flags,
            args.sync_id,
            args.mtu,
            &args.channel,
        )?
    } else {
        return Err(EmulatorError::protocol(
            "specify --mode wire, --sid/--payload, --message/--fields, or --r1-module/--r1-cmd/--r1-sub",
        ));
    };
    Ok(json!({"result": result, "snapshot": session.snapshot()}))
}

fn cmd_serve(config: EmulatorConfig, args: &ServeArgs) -> Result<(), EmulatorError> {
    let mut config = config;
    config.host = args.host.clone();
    config.port = args.port;
    let session = Arc::new(EmulatorSession::new(config)?);
    session.start()?;
    let headed = !args.headless;
    let server = server::serve(Arc::clone(&session), &args.host, args.port, headed)?;
    let url = format!("http://{}:{}/", args.host, server.addr.port());
    println!(
        "{}",
        json!({"url": url, "mode": if headed { "headed" } else { "headless" }, "pid": std::process::id()})
    );
    let _ = std::io::stdout().flush();
    if args.open && headed {
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        let _ = std::process::Command::new(opener)
            .arg(&url)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
    let shutdown = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let signal_shutdown = Arc::clone(&shutdown);
    let _ = signal_hook::flag::register(signal_hook::consts::SIGINT, signal_shutdown);
    let signal_shutdown = Arc::clone(&shutdown);
    let _ = signal_hook::flag::register(signal_hook::consts::SIGTERM, signal_shutdown);
    while !shutdown.load(std::sync::atomic::Ordering::SeqCst) {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    session.stop();
    Ok(())
}

fn cmd_stdio(session: &EmulatorSession) -> Result<(), EmulatorError> {
    session.start()?;
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(line) => line,
            Err(_) => break,
        };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let req: std::result::Result<Value, _> = serde_json::from_str(line);
        let id = req
            .as_ref()
            .ok()
            .and_then(|v| v.get("id").cloned())
            .unwrap_or(Value::Null);
        match req {
            Ok(req) => {
                let method = req
                    .get("method")
                    .and_then(|v| v.as_str())
                    .unwrap_or("status");
                if method == "shutdown" {
                    let _ = writeln!(
                        stdout,
                        "{}",
                        json!({"id": id, "ok": true, "result": {"shutdown": true}})
                    );
                    let _ = stdout.flush();
                    break;
                }
                let params = req.get("params").cloned().unwrap_or(json!({}));
                match session.command(method, &params) {
                    Ok(result) => {
                        let _ = writeln!(
                            stdout,
                            "{}",
                            json!({"id": id, "ok": true, "result": result})
                        );
                    }
                    Err(err) => {
                        let _ = writeln!(
                            stdout,
                            "{}",
                            json!({"id": id, "ok": false, "error": err.kind(), "message": err.to_string()})
                        );
                    }
                }
            }
            Err(err) => {
                let _ = writeln!(
                    stdout,
                    "{}",
                    json!({"id": Value::Null, "ok": false, "error": "ProtocolError", "message": err.to_string()})
                );
            }
        }
        let _ = stdout.flush();
    }
    session.stop();
    Ok(())
}

fn main() {
    let cli = Cli::parse();
    let config = apply_cli(&cli);
    if let Commands::Test(args) = &cli.cmd {
        std::process::exit(test_cmd::run(config, args));
    }
    let outcome: Result<Value, EmulatorError> = (|| match &cli.cmd {
        Commands::Firmware(FirmwareArgs {
            cmd: FirmwareCommands::Inspect { path },
        }) => even_emulator_core::firmware::inspect(path),
        Commands::Doctor => Ok(even_emulator_core::session::doctor_report(&config)),
        Commands::Info => {
            let session = EmulatorSession::new(config)?;
            session.start()?;
            let out = json!({"status": session.status(), "capabilities": session.capabilities()});
            session.stop();
            Ok(out)
        }
        Commands::Features => {
            let session = EmulatorSession::new(config)?;
            session.start()?;
            let cap = session.backend_capabilities();
            let out = json!({"backend": cap.name, "features": session.features()});
            session.stop();
            Ok(out)
        }
        Commands::Scenarios => Ok(json!({"scenarios": scenario_catalog()})),
        Commands::Run(args) => {
            let session = EmulatorSession::new(config)?;
            let out = cmd_run(&session, args);
            session.stop();
            out
        }
        Commands::Test(_) => unreachable!("handled before the other commands"),
        Commands::Send(args) => {
            let session = EmulatorSession::new(config)?;
            let out = cmd_send(&session, args);
            session.stop();
            out
        }
        Commands::Inject(args) => {
            let session = EmulatorSession::new(config)?;
            session.start()?;
            let payload = parse_json_arg(&args.payload)?;
            let result = session.inject(&args.device, &args.kind, payload)?;
            let out = json!({"result": result, "snapshot": session.snapshot()});
            session.stop();
            Ok(out)
        }
        Commands::Screenshot(args) => {
            let session = EmulatorSession::new(config)?;
            session.start()?;
            if args.seconds > 0.0 {
                session.advance((args.seconds * 1000.0) as i64)?;
            }
            let png = session.screenshot_png(&args.device, args.scale)?;
            if let Some(parent) = args.out.parent()
                && !parent.as_os_str().is_empty()
            {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&args.out, png)?;
            session.stop();
            Ok(Value::String(args.out.to_string_lossy().to_string()))
        }
        Commands::Serve(args) => {
            cmd_serve(config, args)?;
            Ok(json!({"stopped": true}))
        }
        Commands::Stdio => {
            let session = EmulatorSession::new(config)?;
            cmd_stdio(&session)?;
            Ok(json!({"stopped": true}))
        }
        Commands::Bridge(args) => {
            bridge_cmd::run(config, args)?;
            Ok(json!({"stopped": true}))
        }
        Commands::ExportLog(args) => {
            let session = EmulatorSession::new(config)?;
            session.start()?;
            let events = session.events_since(args.since, args.device.as_deref(), args.limit);
            session.stop();
            let payload = json!({"events": events, "last_seq": events.last().and_then(|e| e.get("seq")).cloned().unwrap_or(json!(0))});
            if let Some(out) = &args.out {
                std::fs::write(out, serde_json::to_string_pretty(&payload)?)?;
                Ok(Value::String(out.to_string_lossy().to_string()))
            } else {
                Ok(payload)
            }
        }
    })();
    let silent = matches!(
        cli.cmd,
        Commands::Serve(_) | Commands::Stdio | Commands::Bridge(_)
    );
    match outcome {
        Ok(value) => {
            if silent {
                return;
            }
            if let Value::String(text) = &value {
                println!("{text}");
            } else {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&value).unwrap_or_else(|_| "{}".into())
                );
            }
        }
        Err(err) => {
            eprintln!(
                "{}",
                json!({"error": err.kind(), "message": err.to_string()})
            );
            std::process::exit(2);
        }
    }
}
