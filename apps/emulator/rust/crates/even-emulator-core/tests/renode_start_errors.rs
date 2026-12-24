//! A Renode start script that fails must fail start(). This file is its own test binary
//! because it points EVEN_RENODE_ASSETS at a broken copy of the board models.

use even_emulator_core::backend::renode::assets_root;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::session::EmulatorSession;
use even_emulator_core::util::create_private_temp_dir;
use std::path::Path;

mod common;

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

/// When the R1 board model did not compile, Renode never created the machine, yet start()
/// succeeded: the ring produced no output and nothing reported why.
#[test]
fn a_board_model_that_does_not_compile_fails_start_with_the_compiler_error() {
    let context = "a_board_model_that_does_not_compile_fails_start_with_the_compiler_error";
    let Some(app) = common::r1_app_fixture(context) else {
        return;
    };
    let assets = create_private_temp_dir("even-broken-assets").unwrap();
    copy_dir(&assets_root(), &assets);
    let board = assets.join("r1").join("R1_Board.cs");
    let mut source = std::fs::read_to_string(&board).unwrap();
    source.push_str(
        "\nnamespace Broken { public class Model { int Value() { return \"text\"; } } }\n",
    );
    std::fs::write(&board, source).unwrap();
    // SAFETY: this test binary runs this one test, so no other thread reads the environment.
    unsafe { std::env::set_var("EVEN_RENODE_ASSETS", &assets) };

    let cfg = EmulatorConfig {
        r1_app: Some(app),
        r1_dat: common::r1_dat_if_present(),
        ..Default::default()
    };
    if cfg.find_renode().is_none() {
        common::skip_or_fail(format!("{context}: renode executable not found"));
        return;
    }
    let session = EmulatorSession::new(cfg).expect("create Renode session");
    let outcome = session.start();
    session.stop();
    let _ = std::fs::remove_dir_all(&assets);
    let err = outcome.expect_err("start with an R1 board model that does not compile");
    let message = err.to_string();
    assert!(
        message.contains("R1_Board.cs") && message.contains("CS0029"),
        "start error does not carry the compiler error: {message}"
    );
}
