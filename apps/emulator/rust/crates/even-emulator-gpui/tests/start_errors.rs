//! The workbench reports a Renode start-script error as a failed start. This file is its own
//! test binary because it points EVEN_RENODE_ASSETS at a broken copy of the board models.

use even_emulator_core::backend::renode::assets_root;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::util::create_private_temp_dir;
use even_emulator_gpui::host::{
    BridgeMode, DEFAULT_SLICE_MS, HostConfig, HostEvent, HostHandle, Lifecycle,
};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), target).unwrap();
        }
    }
}

#[test]
fn a_board_model_that_does_not_compile_fails_the_workbench_start() {
    let cache = std::env::var_os("EVEN_FIRMWARE_CACHE")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("HOME").unwrap()).join(".cache/odd-realities/firmware")
        });
    let app = cache.join("r1/2.5.0.0005/application.bin");
    let required = std::env::var_os("EVEN_REQUIRE_RENODE").is_some();
    if !app.is_file() || EmulatorConfig::default().find_renode().is_none() {
        assert!(!required, "Renode or the R1 firmware is missing");
        eprintln!("skipping: Renode or the R1 firmware is missing");
        return;
    }
    let assets = create_private_temp_dir("even-gpui-broken-assets").unwrap();
    copy_dir(&assets_root(), &assets);
    let board = assets.join("r1").join("R1_Board.cs");
    let mut source = std::fs::read_to_string(&board).unwrap();
    source.push_str(
        "\nnamespace Broken { public class Model { int Value() { return \"text\"; } } }\n",
    );
    std::fs::write(&board, source).unwrap();
    // SAFETY: this test binary runs this one test, so no other thread reads the environment yet.
    unsafe { std::env::set_var("EVEN_RENODE_ASSETS", &assets) };
    let empty = create_private_temp_dir("even-gpui-no-firmware").unwrap();

    let (_host, mut events) = HostHandle::spawn(HostConfig {
        emulator: EmulatorConfig {
            firmware_dir: Some(empty.clone()),
            r1_app: Some(app),
            ..EmulatorConfig::default()
        },
        bridge: BridgeMode::Off,
        slice_ms: DEFAULT_SLICE_MS,
        realtime: false,
    });
    let deadline = Instant::now() + Duration::from_secs(180);
    let outcome = loop {
        assert!(
            Instant::now() < deadline,
            "the workbench never left Booting"
        );
        match events.try_recv() {
            Ok(HostEvent::Lifecycle(Lifecycle::Failed(message))) => break Err(message),
            Ok(HostEvent::Lifecycle(Lifecycle::Ready(_))) => break Ok(()),
            Ok(_) => {}
            Err(_) => std::thread::sleep(Duration::from_millis(20)),
        }
    };
    let _ = std::fs::remove_dir_all(&assets);
    let _ = std::fs::remove_dir_all(&empty);
    let message = outcome.expect_err("the workbench reported the devices ready");
    assert!(
        message.contains("R1_Board.cs") && message.contains("CS0029"),
        "the workbench error does not carry the compiler error: {message}"
    );
}
