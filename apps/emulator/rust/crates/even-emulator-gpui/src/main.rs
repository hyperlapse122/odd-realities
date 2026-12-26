//! `even-emu-gpui`: boots the emulated G2 and R1 and opens the device window.

use even_emulator_core::harness::{Job, Source, Verdict, exit_now};
use even_emulator_gpui::attend::Setup;
use even_emulator_gpui::cli::{self, Args};
use even_emulator_gpui::host::{BridgeMode, DEFAULT_SLICE_MS, HostConfig};
use std::sync::Arc;

/// Bad arguments and a scenario that does not load.
const COULD_NOT_RUN: i32 = Verdict::CouldNotRun.exit_code();

fn main() {
    let args = match Args::parse() {
        Ok(args) => args,
        Err(message) if message.starts_with("Usage:") || message.starts_with("even-emu-gpui ") => {
            println!("{message}");
            std::process::exit(0);
        }
        Err(message) => {
            eprintln!("even-emu-gpui: {message}");
            std::process::exit(COULD_NOT_RUN);
        }
    };
    let config = cli::resolve_config(&args).and_then(|emulator| {
        Ok(HostConfig {
            emulator,
            bridge: match args.attend {
                Some(_) => BridgeMode::Off,
                None => cli::bridge_mode(&args)?,
            },
            slice_ms: DEFAULT_SLICE_MS,
            realtime: true,
        })
    });
    let config = match config {
        Ok(config) => config,
        Err(message) => {
            eprintln!("even-emu-gpui: {message}");
            std::process::exit(COULD_NOT_RUN);
        }
    };
    let attended = args.attend.as_deref().map(|scenario| {
        let source = Source::resolve(scenario);
        let job = Job::load(
            source,
            config.emulator.clone(),
            args.timeout,
            args.out.clone(),
        );
        match job {
            Ok(job) => Setup::new(job, Arc::new(|verdict| exit_now(verdict.exit_code())))
                .unwrap_or_else(|verdict| std::process::exit(verdict.exit_code())),
            Err(err) => {
                eprintln!("even-emu-gpui: {scenario}: {err}");
                std::process::exit(COULD_NOT_RUN);
            }
        }
    });
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(move |cx| even_emulator_gpui::run(config, attended, cx));
}
