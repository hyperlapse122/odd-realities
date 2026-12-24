//! `even-emu-gpui`: boots the emulated G2 and R1 and opens the device window.

use even_emulator_gpui::cli::{self, Args};
use even_emulator_gpui::host::{DEFAULT_SLICE_MS, HostConfig};

fn main() {
    let args = match Args::parse() {
        Ok(args) => args,
        Err(message) if message.starts_with("Usage:") || message.starts_with("even-emu-gpui ") => {
            println!("{message}");
            std::process::exit(0);
        }
        Err(message) => {
            eprintln!("even-emu-gpui: {message}");
            std::process::exit(2);
        }
    };
    let config = cli::resolve_config(&args).and_then(|emulator| {
        Ok(HostConfig {
            emulator,
            bridge: cli::bridge_mode(&args)?,
            slice_ms: DEFAULT_SLICE_MS,
            realtime: true,
        })
    });
    let config = match config {
        Ok(config) => config,
        Err(message) => {
            eprintln!("even-emu-gpui: {message}");
            std::process::exit(2);
        }
    };
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(move |cx| even_emulator_gpui::run(config, cx));
}
