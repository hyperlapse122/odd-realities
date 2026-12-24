use even_emulator_core::config::EmulatorConfig;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Command, Stdio};

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_even-emu")
}

#[path = "../../even-emulator-core/tests/common/mod.rs"]
mod common;

/// `even-emu` pointed at the firmware `config` names, and at nothing else.
fn emu(config: &EmulatorConfig) -> Command {
    let mut command = Command::new(bin());
    for (name, path) in [
        ("EVEN_G2_BUNDLE", &config.g2_bundle),
        ("EVEN_R1_APP", &config.r1_app),
        ("EVEN_R1_DAT", &config.r1_dat),
    ] {
        if let Some(path) = path {
            command.env(name, path);
        }
    }
    if config.g2_delay_patch {
        command.env("EVEN_G2_DELAY_PATCH", "1");
    }
    command
}

fn run(args: &[&str]) -> std::process::Output {
    Command::new(bin())
        .args(args)
        .output()
        .expect("run even-emu")
}

#[test]
#[cfg(not(feature = "full-schema-tests"))]
fn doctor_reports_independent_schema_and_scenarios() {
    if std::env::var_os("ODD_EMULATOR_WIRE_SCHEMA").is_some() {
        return;
    }
    let out = run(&["doctor"]);
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let data: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(data["schema"]["ok"], true);
    assert_eq!(data["schema"]["messages"], 16);
    assert_eq!(data["scenarios"].as_array().unwrap().len(), 6);
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn doctor_reports_schema_and_scenarios() {
    let out = run(&["doctor"]);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let data: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(data["schema"]["ok"], true);
    assert_eq!(data["schema"]["messages"], 362);
    assert_eq!(data["scenarios"].as_array().unwrap().len(), 6);
}

#[test]
fn the_backend_option_is_rejected() {
    let out = run(&["--backend", "renode", "doctor"]);
    assert!(!out.status.success());
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        stderr.contains("unexpected argument '--backend'"),
        "{stderr}"
    );
}

#[test]
fn features_lists_services_and_commands() {
    let Some(config) = common::r1_config("CLI features") else {
        return;
    };
    let out = emu(&config).arg("features").output().expect("run even-emu");
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let data: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(data["backend"], "renode");
    let services = data["features"]["g2"]["sid_map"]["services"]
        .as_array()
        .unwrap();
    assert!(services.iter().any(|s| s["name"] == "EvenHub"));
    let commands = data["features"]["r1"]["command_names"].as_array().unwrap();
    assert!(commands.iter().any(|c| c["name"] == "heartRateMeasure"));
    assert!(commands.iter().any(|c| c["name"] == "otaStart"));
}

#[test]
fn stdio_roundtrip() {
    let Some(config) = common::r1_config("CLI stdio") else {
        return;
    };
    let mut child = emu(&config)
        .arg("stdio")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    {
        let stdin = child.stdin.as_mut().unwrap();
        writeln!(stdin, "{}", json!({"id": 1, "method": "status"})).unwrap();
        writeln!(
            stdin,
            "{}",
            json!({"id": 2, "method": "advance", "params": {"ms": 50}})
        )
        .unwrap();
        writeln!(stdin, "{}", json!({"id": 3, "method": "shutdown"})).unwrap();
    }
    let out = child.wait_with_output().unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let lines: Vec<Value> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines[0]["id"], 1);
    assert_eq!(lines[0]["ok"], true);
    assert_eq!(lines[0]["result"]["backend"], "renode");
    assert_eq!(lines.last().unwrap()["result"]["shutdown"], true);
}

#[test]
fn firmware_inspect_raw_binary() {
    let path = std::env::temp_dir().join(format!("even-cli-fw-{}.bin", std::process::id()));
    std::fs::write(&path, vec![0u8; 64]).unwrap();
    let out = run(&["firmware", "inspect", path.to_str().unwrap()]);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let data: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(data["size"], 64);
    assert_eq!(data["kind"], "raw-binary");
    let _ = std::fs::remove_file(path);
}

#[test]
fn r1_send_returns_firmware_variant_response() {
    let Some(config) = common::r1_config("CLI send") else {
        return;
    };
    // The ring answers nothing before pairAuth, so that is the one command a single send can use.
    let out = emu(&config)
        .args([
            "send",
            "--mode",
            "r1",
            "--r1-module",
            "system",
            "--r1-cmd",
            "0",
            "--r1-sub",
            "pairAuth",
            "--payload",
            "01",
            "--status",
            "0",
            "--serial",
            "4660",
        ])
        .output()
        .expect("run even-emu");
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let data: Value = serde_json::from_slice(&out.stdout).unwrap();
    let outgoing = data["result"]["outgoing"].as_array().unwrap();
    let replies: Vec<&Value> = outgoing
        .iter()
        .filter(|item| item["decoded"]["serial"] == 4660)
        .map(|item| &item["decoded"])
        .collect();
    assert_eq!(replies.len(), 1, "{outgoing:?}");
    assert_eq!(replies[0]["command"], "pairAuth");
    assert_eq!(replies[0]["payload_hex"], "00");
    assert_eq!(replies[0]["status"], 3);
}

fn http_request(port: u16, method: &str, path: &str, body: Option<&str>) -> (u16, String, Vec<u8>) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    let body_bytes = body.unwrap_or("").as_bytes();
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body_bytes.len()
    );
    stream.write_all(request.as_bytes()).unwrap();
    stream.write_all(body_bytes).unwrap();
    let mut response = Vec::new();
    stream.read_to_end(&mut response).unwrap();
    let split = response.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    let head = String::from_utf8_lossy(&response[..split]).to_string();
    let status = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    let content_type = head
        .lines()
        .find_map(|l| l.strip_prefix("Content-Type: "))
        .unwrap_or("")
        .to_string();
    (status, content_type, response[split + 4..].to_vec())
}

#[test]
fn http_server_status_frame_and_command() {
    let Some(config) = common::both_config("CLI HTTP API") else {
        return;
    };
    let mut child = emu(&config)
        .args(["serve", "--headless", "--port", "0"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let info: Value = serde_json::from_str(line.trim()).unwrap();
    let url = info["url"].as_str().unwrap();
    let port: u16 = url
        .rsplit(':')
        .next()
        .unwrap()
        .trim_end_matches('/')
        .parse()
        .unwrap();

    let (code, ct, body) = http_request(port, "GET", "/api/status", None);
    assert_eq!(code, 200);
    assert!(ct.contains("application/json"));
    let status: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(status["backend"], "renode");
    assert_eq!(status["executes_firmware"], true);

    let (code, ct, png) = http_request(port, "GET", "/api/frame.png?device=g2", None);
    assert_eq!(code, 200);
    assert_eq!(ct, "image/png");
    assert!(png.starts_with(b"\x89PNG"));

    let (code, _, body) = http_request(port, "POST", "/api/advance", Some(r#"{"ms":250}"#));
    assert_eq!(code, 200);
    let advanced: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(advanced["ok"], true);

    let (code, _, body) = http_request(
        port,
        "POST",
        "/api/command",
        Some(r#"{"method":"schema_messages","params":{}}"#),
    );
    assert_eq!(code, 200);
    let res: Value = serde_json::from_slice(&body).unwrap();
    assert!(
        res["result"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m == "DevCfgDataPackage")
    );

    let (code, _, body) = http_request(
        port,
        "POST",
        "/api/r1/cmd",
        Some(
            r#"{"module":"system","cmd":0,"sub":"pairAuth","payload":"01","status":2,"serial":1}"#,
        ),
    );
    assert_eq!(code, 200);
    let res: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(res["ok"], true);
    assert!(!res["result"]["outgoing"].as_array().unwrap().is_empty());

    let (code, _, body) = http_request(
        port,
        "POST",
        "/api/g2/message",
        Some(
            r#"{"sid":"0x80","message":"DevCfgDataPackage","fields":{"commandId":4,"magicRandom":1,"authMgr":{"secAuth":true,"phoneType":4}}}"#,
        ),
    );
    assert_eq!(code, 200);
    let res: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(res["ok"], true);
    assert_eq!(res["result"]["payload_hex"], "080410011a0408011004");

    let (code, _, body) = http_request(port, "GET", "/api/events?since=0&limit=1", None);
    assert_eq!(code, 200);
    let first_page: Value = serde_json::from_slice(&body).unwrap();
    let first_seq = first_page["events"][0]["seq"].as_u64().unwrap();
    assert_eq!(first_page["last_seq"], first_seq);

    let next_path = format!("/api/events?since={first_seq}&limit=1");
    let (code, _, body) = http_request(port, "GET", &next_path, None);
    assert_eq!(code, 200);
    let second_page: Value = serde_json::from_slice(&body).unwrap();
    assert!(second_page["events"][0]["seq"].as_u64().unwrap() > first_seq);
    assert_eq!(
        second_page["last_seq"],
        second_page["events"][0]["seq"].as_u64().unwrap()
    );

    let (code, _, body) = http_request(port, "GET", "/api/events?device=r1&since=0&limit=1", None);
    assert_eq!(code, 200);
    let r1_page: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        r1_page["last_seq"],
        r1_page["events"][0]["seq"].as_u64().unwrap()
    );

    let _ = child.kill();
    let _ = child.wait();
}

#[test]
fn http_headed_static_workbench() {
    let Some(config) = common::r1_config("CLI workbench") else {
        return;
    };
    let mut child = emu(&config)
        .args(["serve", "--port", "0"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let info: Value = serde_json::from_str(line.trim()).unwrap();
    assert_eq!(info["mode"], "headed");
    let url = info["url"].as_str().unwrap();
    let port: u16 = url
        .rsplit(':')
        .next()
        .unwrap()
        .trim_end_matches('/')
        .parse()
        .unwrap();

    let (code, ct, body) = http_request(port, "GET", "/", None);
    assert_eq!(code, 200);
    assert!(ct.contains("text/html"));
    assert!(String::from_utf8_lossy(&body).contains("Even Emulator"));

    let (code, ct, body) = http_request(port, "GET", "/static/app.js", None);
    assert_eq!(code, 200);
    assert!(ct.contains("javascript"));
    assert!(String::from_utf8_lossy(&body).contains("/api/status"));

    let (code, _, body) = http_request(port, "GET", "/api/scenarios", None);
    assert_eq!(code, 200);
    let scenarios: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(scenarios["scenarios"].as_array().unwrap().len(), 6);

    let _ = child.kill();
    let _ = child.wait();
}

#[test]
fn http_hardening_malformed_paths_and_bounds() {
    let Some(config) = common::both_config("CLI HTTP hardening") else {
        return;
    };
    let mut child = emu(&config)
        .args(["serve", "--headless", "--port", "0"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let info: Value = serde_json::from_str(line.trim()).unwrap();
    let port: u16 = info["url"]
        .as_str()
        .unwrap()
        .rsplit(':')
        .next()
        .unwrap()
        .trim_end_matches('/')
        .parse()
        .unwrap();

    // Multibyte percent sequence must not panic the server thread.
    let (code, _, _) = http_request(port, "GET", "/api/%aé", None);
    assert!(code == 400 || code == 404, "unexpected status {code}");
    let (code, _, _) = http_request(port, "GET", "/api/schema/message?message=%aé", None);
    assert!(code == 400 || code == 200, "unexpected status {code}");

    let (code, _, body) = http_request(port, "GET", "/api/frame.png?scale=17", None);
    assert_eq!(code, 400, "{}", String::from_utf8_lossy(&body));
    let (code, _, body) = http_request(port, "POST", "/api/advance", Some(r#"{"ms":86400001}"#));
    assert_eq!(code, 400, "{}", String::from_utf8_lossy(&body));
    let (code, _, body) = http_request(
        port,
        "POST",
        "/api/r1/send",
        Some(r#"{"module":"system","cmd":0,"sub":"pairAuth","serial":70000}"#),
    );
    assert_eq!(code, 400, "{}", String::from_utf8_lossy(&body));

    // Malformed protobuf frame sent through the wire must return an error/OK, never panic.
    let (code, _, _) = http_request(
        port,
        "POST",
        "/api/g2/send",
        Some(r#"{"sid":128,"payload":"80808080808080808080808080808080"}"#),
    );
    assert_eq!(code, 200);
    let (code, _, _) = http_request(port, "GET", "/api/status", None);
    assert_eq!(code, 200);

    let _ = child.kill();
    let _ = child.wait();
}

#[test]
fn stdio_malformed_protobuf_does_not_kill_agent() {
    let Some(config) = common::g2_config("CLI malformed protobuf") else {
        return;
    };
    let mut child = emu(&config)
        .arg("stdio")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    {
        let stdin = child.stdin.as_mut().unwrap();
        writeln!(
            stdin,
            "{}",
            json!({"id": 1, "method": "g2_send", "params": {"sid": 128, "payload": "80".repeat(24)}})
        )
        .unwrap();
        writeln!(stdin, "{}", json!({"id": 2, "method": "status"})).unwrap();
        writeln!(stdin, "{}", json!({"id": 3, "method": "shutdown"})).unwrap();
    }
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let lines: Vec<Value> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines[0]["id"], 1);
    assert_eq!(lines[1]["id"], 2);
    assert_eq!(lines[1]["ok"], true);
    assert_eq!(lines[2]["result"]["shutdown"], true);
}

#[test]
fn bridge_shuts_down_cleanly_on_a_hangup_sent_right_after_startup() {
    let evidence = std::env::temp_dir().join(format!("even-emu-hup-{}.json", std::process::id()));
    let _ = std::fs::remove_file(&evidence);
    let Some(config) = common::r1_config("CLI bridge hangup") else {
        return;
    };
    let mut child = emu(&config)
        .args(["bridge", "--port", "0", "--evidence-file"])
        .arg(&evidence)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn even-emu bridge");
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let startup: Value = serde_json::from_str(&line).unwrap();
    assert!(startup["port"].as_u64().is_some(), "{line}");
    let killed = Command::new("kill")
        .args(["-HUP", &child.id().to_string()])
        .status()
        .unwrap();
    assert!(killed.success());
    let status = child.wait().unwrap();
    assert!(
        status.success(),
        "exited with {status}, not a clean shutdown"
    );
    assert!(evidence.exists());
    std::fs::remove_file(&evidence).unwrap();
}

fn copy_dir(from: &std::path::Path, to: &std::path::Path) {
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

/// A board model that does not compile must make the CLI fail with the compiler's message,
/// not print a status for a ring that never booted.
#[test]
fn renode_start_script_errors_fail_the_command() {
    use even_emulator_core::util::create_private_temp_dir;
    let cache = std::env::var_os("EVEN_FIRMWARE_CACHE")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| {
            std::path::PathBuf::from(std::env::var_os("HOME").unwrap())
                .join(".cache/odd-realities/firmware")
        });
    let app = cache.join("r1/2.5.0.0005/application.bin");
    let required = std::env::var_os("EVEN_REQUIRE_RENODE").is_some();
    if !app.is_file() || EmulatorConfig::default().find_renode().is_none() {
        assert!(!required, "Renode or the R1 firmware is missing");
        eprintln!("skipping: Renode or the R1 firmware is missing");
        return;
    }
    let assets = create_private_temp_dir("even-cli-broken-assets").unwrap();
    copy_dir(&even_emulator_core::backend::renode::assets_root(), &assets);
    let board = assets.join("r1").join("R1_Board.cs");
    let mut source = std::fs::read_to_string(&board).unwrap();
    source.push_str(
        "\nnamespace Broken { public class Model { int Value() { return \"text\"; } } }\n",
    );
    std::fs::write(&board, source).unwrap();
    let empty = create_private_temp_dir("even-cli-no-firmware").unwrap();

    let out = Command::new(bin())
        .arg("--firmware-dir")
        .arg(&empty)
        .arg("--r1-app")
        .arg(&app)
        .arg("info")
        .env("EVEN_RENODE_ASSETS", &assets)
        .output()
        .expect("run even-emu");
    let _ = std::fs::remove_dir_all(&assets);
    let _ = std::fs::remove_dir_all(&empty);
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        !out.status.success(),
        "info succeeded with a broken board model: {}",
        String::from_utf8_lossy(&out.stdout)
    );
    assert!(
        stderr.contains("R1_Board.cs") && stderr.contains("CS0029"),
        "the CLI error does not carry the compiler error: {stderr}"
    );
}
