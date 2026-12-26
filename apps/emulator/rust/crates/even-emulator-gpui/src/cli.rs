//! Command line and environment configuration for the headed workbench.

use crate::host::BridgeMode;
use crate::token_store;
use even_emulator_core::config::EmulatorConfig;
use serde_json::Value;
use std::path::PathBuf;

pub fn usage() -> &'static str {
    "Usage: even-emu-gpui [OPTIONS]\n\
\n\
Headed GPUI workbench for the Even G2/R1 emulator\n\
\n\
Options:\n\
      --config <JSON|PATH>             JSON config string or path parsed with EmulatorConfig::from_json\n\
      --firmware-dir <DIR>             Firmware directory\n\
      --g2-bundle <FILE>               G2 bundle firmware path\n\
      --g2-boot <FILE>                 G2 bootloader firmware path\n\
      --g2-main <FILE>                 G2 main firmware path\n\
      --r1-app <FILE>                  R1 application firmware path\n\
      --r1-dat <FILE>                  R1 DFU init packet path\n\
      --renode <PATH>                  Renode executable path\n\
      --seed <I64>                     Deterministic seed\n\
      --storage-dir <DIR>              Persistent storage directory\n\
      --bridge <lan|loopback|off>      Phone app bridge (default: lan, with a pairing code kept across runs)\n\
      --bridge-port <PORT>             Bridge port (default: 47811, or a free port when taken)\n\
      --attend <SCENARIO>              Run a test scenario with a person, without the phone bridge\n\
      --out <DIR>                      With --attend: result folder\n\
      --timeout <SECONDS>              With --attend: limit on the automatic steps\n\
  -h, --help                           Show this help\n\
  -V, --version                        Show version\n"
}

#[derive(Debug, Clone, Default)]
pub struct Args {
    pub config: Option<String>,
    pub firmware_dir: Option<PathBuf>,
    pub g2_bundle: Option<PathBuf>,
    pub g2_boot: Option<PathBuf>,
    pub g2_main: Option<PathBuf>,
    pub r1_app: Option<PathBuf>,
    pub r1_dat: Option<PathBuf>,
    pub renode: Option<PathBuf>,
    pub seed: Option<i64>,
    pub storage_dir: Option<PathBuf>,
    pub bridge: Option<BridgeChoice>,
    pub bridge_port: Option<u16>,
    pub attend: Option<String>,
    pub out: Option<PathBuf>,
    pub timeout: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BridgeChoice {
    Lan,
    Loopback,
    Off,
}

impl Args {
    pub fn parse() -> Result<Self, String> {
        Self::parse_from(std::env::args().skip(1))
    }

    pub fn parse_from<I, S>(args: I) -> Result<Self, String>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let argv: Vec<String> = args
            .into_iter()
            .map(|arg| arg.as_ref().to_string())
            .collect();
        let mut parsed = Args::default();
        let mut index = 0usize;
        while index < argv.len() {
            let raw = argv[index].clone();
            if raw == "--help" || raw == "-h" {
                return Err(usage().to_string());
            }
            if raw == "--version" || raw == "-V" {
                return Err(format!("even-emu-gpui {}", env!("CARGO_PKG_VERSION")));
            }
            let (flag, inline_value) = match raw.split_once('=') {
                Some((flag, value)) => (flag.to_string(), Some(value.to_string())),
                None => (raw, None),
            };
            let mut take_value = |name: &str| -> Result<String, String> {
                if let Some(value) = inline_value.clone() {
                    return Ok(value);
                }
                index += 1;
                argv.get(index)
                    .cloned()
                    .ok_or_else(|| format!("missing value for {name}"))
            };
            match flag.as_str() {
                "--config" => parsed.config = Some(take_value("--config")?),
                "--firmware-dir" => {
                    parsed.firmware_dir = Some(PathBuf::from(take_value("--firmware-dir")?))
                }
                "--g2-bundle" => parsed.g2_bundle = Some(PathBuf::from(take_value("--g2-bundle")?)),
                "--g2-boot" => parsed.g2_boot = Some(PathBuf::from(take_value("--g2-boot")?)),
                "--g2-main" => parsed.g2_main = Some(PathBuf::from(take_value("--g2-main")?)),
                "--r1-app" => parsed.r1_app = Some(PathBuf::from(take_value("--r1-app")?)),
                "--r1-dat" => parsed.r1_dat = Some(PathBuf::from(take_value("--r1-dat")?)),
                "--renode" => parsed.renode = Some(PathBuf::from(take_value("--renode")?)),
                "--seed" => {
                    let value = take_value("--seed")?;
                    parsed.seed =
                        Some(value.parse::<i64>().map_err(|_| {
                            format!("invalid --seed {value:?}; expected an integer")
                        })?);
                }
                "--storage-dir" => {
                    parsed.storage_dir = Some(PathBuf::from(take_value("--storage-dir")?))
                }
                "--bridge" => {
                    let value = take_value("--bridge")?;
                    parsed.bridge = Some(match value.as_str() {
                        "lan" => BridgeChoice::Lan,
                        "loopback" => BridgeChoice::Loopback,
                        "off" => BridgeChoice::Off,
                        _ => {
                            return Err(format!(
                                "invalid --bridge {value:?}; expected lan, loopback, or off"
                            ));
                        }
                    });
                }
                "--bridge-port" => {
                    let value = take_value("--bridge-port")?;
                    parsed.bridge_port = Some(value.parse::<u16>().map_err(|_| {
                        format!("invalid --bridge-port {value:?}; expected 0-65535")
                    })?);
                }
                "--attend" => parsed.attend = Some(take_value("--attend")?),
                "--out" => parsed.out = Some(PathBuf::from(take_value("--out")?)),
                "--timeout" => {
                    let value = take_value("--timeout")?;
                    parsed.timeout =
                        Some(value.parse().ok().filter(|s| *s > 0).ok_or_else(|| {
                            format!("invalid --timeout {value:?}; expected seconds above 0")
                        })?);
                }
                other => {
                    return Err(format!("unrecognized argument {other:?}\n\n{}", usage()));
                }
            }
            index += 1;
        }
        if parsed.attend.is_none() && (parsed.out.is_some() || parsed.timeout.is_some()) {
            return Err("--out and --timeout need --attend".into());
        }
        if parsed.attend.is_some() && parsed.bridge.is_some_and(|b| b != BridgeChoice::Off) {
            return Err("--attend runs without the phone bridge".into());
        }
        Ok(parsed)
    }
}

fn expand_home(path: &str) -> PathBuf {
    if let Some(rest) = path.strip_prefix("~/")
        && let Ok(home) = std::env::var("HOME")
    {
        return PathBuf::from(home).join(rest);
    }
    PathBuf::from(path)
}

pub fn load_config_json(spec: &str) -> Result<Value, String> {
    let text = if spec.trim_start().starts_with('{') {
        spec.to_string()
    } else {
        let path = expand_home(spec.trim());
        std::fs::read_to_string(&path)
            .map_err(|e| format!("Could not read config file {}: {e}", path.display()))?
    };
    serde_json::from_str(&text).map_err(|e| format!("Invalid --config JSON: {e}"))
}

/// Pure config resolution used by `resolve_config` and unit tests.
///
/// `base` is normally `EmulatorConfig::from_env()`.
pub fn resolve_config_with(
    args: &Args,
    base: EmulatorConfig,
    config_json: Option<&Value>,
) -> EmulatorConfig {
    let mut config = match config_json {
        Some(value) => EmulatorConfig::from_json(value),
        None => base,
    };
    if let Some(v) = &args.firmware_dir {
        config.firmware_dir = Some(v.clone());
    }
    if let Some(v) = &args.g2_bundle {
        config.g2_bundle = Some(v.clone());
    }
    if let Some(v) = &args.g2_boot {
        config.g2_boot = Some(v.clone());
    }
    if let Some(v) = &args.g2_main {
        config.g2_main = Some(v.clone());
    }
    if let Some(v) = &args.r1_app {
        config.r1_app = Some(v.clone());
    }
    if let Some(v) = &args.r1_dat {
        config.r1_dat = Some(v.clone());
    }
    if let Some(v) = &args.renode {
        config.renode = Some(v.clone());
    }
    if let Some(v) = args.seed {
        config.seed = v;
    }
    if let Some(v) = &args.storage_dir {
        config.storage_dir = Some(v.clone());
    }
    config
}

/// The bridge the workbench serves. LAN mode reuses the token stored in the config directory so
/// a phone's pairing code survives restarts; loopback keeps a per-run token.
pub fn bridge_mode(args: &Args) -> Result<BridgeMode, String> {
    let port = args.bridge_port;
    match args.bridge.unwrap_or(BridgeChoice::Lan) {
        BridgeChoice::Off => Ok(BridgeMode::Off),
        BridgeChoice::Loopback => Ok(BridgeMode::Loopback { port }),
        BridgeChoice::Lan => {
            let dir = token_store::config_dir()
                .ok_or("no config directory for the bridge token; set EVEN_EMULATOR_CONFIG_DIR")?;
            let token = token_store::load_or_create(&dir).map_err(|err| {
                format!(
                    "could not keep the bridge token in {}: {err}",
                    dir.display()
                )
            })?;
            Ok(BridgeMode::Lan { token, port })
        }
    }
}

pub fn resolve_config(args: &Args) -> Result<EmulatorConfig, String> {
    let config_json = match &args.config {
        Some(spec) => Some(load_config_json(spec)?),
        None => None,
    };
    Ok(resolve_config_with(
        args,
        EmulatorConfig::from_env(),
        config_json.as_ref(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(extra: &[&str]) -> Args {
        Args::parse_from(extra).expect("valid args")
    }

    #[test]
    fn supports_inline_option_values() {
        assert_eq!(args(&["--seed=17"]).seed, Some(17));
    }

    #[test]
    fn rejects_unknown_options_and_bad_values() {
        let err = Args::parse_from(["--backend", "renode"]).unwrap_err();
        assert!(
            err.starts_with("unrecognized argument \"--backend\""),
            "{err}"
        );
        assert!(Args::parse_from(["--unknown"]).is_err());
        assert!(Args::parse_from(["--bridge", "wifi"]).is_err());
        assert!(Args::parse_from(["--bridge-port", "70000"]).is_err());
    }

    #[test]
    fn bridge_defaults_to_lan_and_loopback_needs_no_token() {
        assert_eq!(args(&[]).bridge, None);
        let parsed = args(&["--bridge", "loopback", "--bridge-port=0"]);
        assert_eq!(
            bridge_mode(&parsed),
            Ok(BridgeMode::Loopback { port: Some(0) })
        );
        assert_eq!(bridge_mode(&args(&["--bridge=off"])), Ok(BridgeMode::Off));
    }

    #[test]
    fn firmware_paths_are_applied() {
        let config = resolve_config_with(
            &args(&["--g2-main", "/tmp/main.bin"]),
            EmulatorConfig::default(),
            None,
        );
        assert_eq!(
            config.g2_main.as_deref(),
            Some(std::path::Path::new("/tmp/main.bin"))
        );
    }

    #[test]
    fn attend_takes_no_phone_bridge_and_owns_its_options() {
        let parsed = args(&["--attend", "g2_boot_touch", "--out", "o", "--timeout", "5"]);
        assert_eq!(parsed.attend.as_deref(), Some("g2_boot_touch"));
        assert_eq!(parsed.timeout, Some(5));
        assert!(Args::parse_from(["--attend", "x", "--bridge", "lan"]).is_err());
        assert!(Args::parse_from(["--attend", "x", "--timeout", "0"]).is_err());
        assert!(Args::parse_from(["--out", "o"]).is_err());
    }

    #[test]
    fn config_json_is_applied() {
        let json = serde_json::json!({
            "seed": 42,
            "g2Main": "/tmp/g2-main.bin"
        });
        let config = resolve_config_with(&args(&[]), EmulatorConfig::default(), Some(&json));
        assert_eq!(config.seed, 42);
        assert_eq!(
            config.g2_main.as_deref(),
            Some(std::path::Path::new("/tmp/g2-main.bin"))
        );
    }

    #[test]
    fn cli_overrides_config_json() {
        let json = serde_json::json!({"seed": 7});
        let config = resolve_config_with(
            &args(&["--seed", "9"]),
            EmulatorConfig::default(),
            Some(&json),
        );
        assert_eq!(config.seed, 9);
    }
}
