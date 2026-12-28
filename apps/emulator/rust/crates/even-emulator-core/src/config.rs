//! Boundary parsing for paths and options. Firmware is never fetched or bundled.
//!
//! Firmware resolution order: explicit paths (`g2_bundle`, `r1_app`, ...), then
//! `firmware_dir`. Only when neither names any firmware does the shared cache
//! (`firmware_cache`) supply `<cache>/g2/<newest version>/bundle.bin` and
//! `<cache>/r1/<newest version>/application.{bin,dat}`. `from_env` points the cache at
//! `$EVEN_FIRMWARE_CACHE`, else `~/.cache/odd-realities/firmware`, the directory the
//! `knowledge/tools/update/fetch_firmware.py` downloader fills.

use crate::errors::{EmulatorError, Result};
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

pub const DEFAULT_HOST: &str = "127.0.0.1";
pub const DEFAULT_PORT: u16 = 8765;

pub fn repo_root() -> PathBuf {
    if let Ok(env) = std::env::var("EVEN_EMULATOR_REPO")
        && !env.is_empty()
    {
        return PathBuf::from(env);
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let candidate = manifest.join("../../../../..");
    if let Ok(p) = candidate.canonicalize()
        && p.join("knowledge").is_dir()
    {
        return p;
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

pub fn knowledge_dir() -> PathBuf {
    if let Ok(env) = std::env::var("EVEN_KNOWLEDGE_DIR")
        && !env.is_empty()
    {
        return PathBuf::from(env);
    }
    repo_root().join("knowledge")
}

#[derive(Debug, Clone, Default)]
pub struct FirmwareSet {
    pub g2_bundle: Option<PathBuf>,
    pub g2_boot: Option<PathBuf>,
    pub g2_main: Option<PathBuf>,
    pub r1_app: Option<PathBuf>,
    pub r1_dat: Option<PathBuf>,
}

impl FirmwareSet {
    pub fn has_g2(&self) -> bool {
        self.g2_bundle
            .as_ref()
            .map(|p| p.is_file())
            .unwrap_or(false)
            || self.g2_main.as_ref().map(|p| p.is_file()).unwrap_or(false)
    }
    pub fn has_r1(&self) -> bool {
        self.r1_app.as_ref().map(|p| p.is_file()).unwrap_or(false)
    }
    pub fn resolved_json(&self) -> Value {
        serde_json::json!({
            "g2_bundle": self.g2_bundle.as_ref().map(|p| p.to_string_lossy().to_string()),
            "g2_boot": self.g2_boot.as_ref().map(|p| p.to_string_lossy().to_string()),
            "g2_main": self.g2_main.as_ref().map(|p| p.to_string_lossy().to_string()),
            "r1_app": self.r1_app.as_ref().map(|p| p.to_string_lossy().to_string()),
            "r1_dat": self.r1_dat.as_ref().map(|p| p.to_string_lossy().to_string()),
        })
    }
}

#[derive(Debug, Clone)]
pub struct EmulatorConfig {
    pub firmware_dir: Option<PathBuf>,
    /// Versioned download cache used when no firmware path is given. `Default` leaves it
    /// unset so a default config never touches the host.
    pub firmware_cache: Option<PathBuf>,
    pub g2_bundle: Option<PathBuf>,
    pub g2_boot: Option<PathBuf>,
    pub g2_main: Option<PathBuf>,
    pub r1_app: Option<PathBuf>,
    pub r1_dat: Option<PathBuf>,
    pub renode: Option<PathBuf>,
    pub renode_assets: Option<PathBuf>,
    pub storage_dir: Option<PathBuf>,
    pub host: String,
    pub port: u16,
    pub seed: i64,
    pub speed_mips: i64,
    /// Emulation-only speed patches for tests: `am_hal_delay_us` returns at once and the
    /// STIMER compare-delta spin loops are NOPed. Off keeps the firmware instruction stream.
    pub g2_delay_patch: bool,
    /// Start the G2 firmware UI during `start()` so the lens draws. Off leaves the firmware
    /// idle after boot, as glasses are until the wearer wakes them.
    pub g2_start_ui: bool,
    pub g2_dual_firmware: bool,
    pub g2_ota_reboot: bool,
}

impl Default for EmulatorConfig {
    fn default() -> Self {
        Self {
            firmware_dir: None,
            firmware_cache: None,
            g2_bundle: None,
            g2_boot: None,
            g2_main: None,
            r1_app: None,
            r1_dat: None,
            renode: None,
            renode_assets: None,
            storage_dir: None,
            host: DEFAULT_HOST.to_string(),
            port: DEFAULT_PORT,
            seed: 1,
            speed_mips: 150,
            g2_delay_patch: false,
            g2_start_ui: true,
            g2_dual_firmware: false,
            g2_ota_reboot: false,
        }
    }
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var(name).ok().filter(|s| !s.is_empty()).map(|s| {
        if let Some(rest) = s.strip_prefix("~/")
            && let Ok(home) = std::env::var("HOME")
        {
            return PathBuf::from(home).join(rest);
        }
        PathBuf::from(s)
    })
}

impl EmulatorConfig {
    pub fn from_env() -> Self {
        let mut config = Self {
            firmware_dir: env_path("EVEN_FIRMWARE_DIR"),
            firmware_cache: env_path("EVEN_FIRMWARE_CACHE").or_else(|| {
                env_path("HOME").map(|home| home.join(".cache/odd-realities/firmware"))
            }),
            g2_bundle: env_path("EVEN_G2_BUNDLE"),
            g2_boot: env_path("EVEN_G2_BOOT"),
            g2_main: env_path("EVEN_G2_MAIN"),
            r1_app: env_path("EVEN_R1_APP"),
            r1_dat: env_path("EVEN_R1_DAT"),
            renode: env_path("RENODE"),
            ..Self::default()
        };
        config.storage_dir = env_path("EVEN_EMULATOR_STORAGE");
        if let Ok(v) = std::env::var("EVEN_EMULATOR_HOST")
            && !v.is_empty()
        {
            config.host = v;
        }
        if let Ok(v) = std::env::var("EVEN_EMULATOR_PORT")
            && let Ok(p) = v.parse()
        {
            config.port = p;
        }
        if let Ok(v) = std::env::var("EVEN_EMULATOR_SEED")
            && let Ok(s) = v.parse()
        {
            config.seed = s;
        }
        if let Ok(v) = std::env::var("EVEN_EMULATOR_MIPS")
            && let Ok(s) = v.parse()
        {
            config.speed_mips = s;
        }
        if let Ok(v) = std::env::var("EVEN_G2_DELAY_PATCH") {
            config.g2_delay_patch = matches!(v.as_str(), "1" | "true" | "yes");
        }
        if let Ok(v) = std::env::var("EVEN_G2_DUAL_FIRMWARE") {
            config.g2_dual_firmware = matches!(v.as_str(), "1" | "true" | "yes");
        }
        if let Ok(v) = std::env::var("EVEN_G2_OTA_REBOOT") {
            config.g2_ota_reboot = matches!(v.as_str(), "1" | "true" | "yes");
        }
        if let Ok(v) = std::env::var("EVEN_G2_START_UI") {
            config.g2_start_ui = !matches!(v.as_str(), "0" | "false" | "no");
        }
        config
    }

    pub fn from_json(value: &Value) -> Self {
        let mut config = Self::from_env();
        let Some(obj) = value.as_object() else {
            return config;
        };
        let path = |key: &str| {
            obj.get(key)
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
        };
        if let Some(v) = path("firmwareDir") {
            config.firmware_dir = Some(v);
        }
        if let Some(v) = path("firmware_dir") {
            config.firmware_dir = Some(v);
        }
        if let Some(v) = path("g2Bundle") {
            config.g2_bundle = Some(v);
        }
        if let Some(v) = path("g2_bundle") {
            config.g2_bundle = Some(v);
        }
        if let Some(v) = path("g2Boot") {
            config.g2_boot = Some(v);
        }
        if let Some(v) = path("g2Main") {
            config.g2_main = Some(v);
        }
        if let Some(v) = path("r1App") {
            config.r1_app = Some(v);
        }
        if let Some(v) = path("r1_app") {
            config.r1_app = Some(v);
        }
        if let Some(v) = path("r1Dat") {
            config.r1_dat = Some(v);
        }
        if let Some(v) = path("renode") {
            config.renode = Some(v);
        }
        if let Some(v) = path("renodeAssets") {
            config.renode_assets = Some(v);
        }
        if let Some(v) = path("storageDir").or_else(|| path("storage_dir")) {
            config.storage_dir = Some(v);
        }
        if let Some(v) = obj.get("seed").and_then(|v| v.as_i64()) {
            config.seed = v;
        }
        if let Some(v) = obj.get("g2DualFirmware").and_then(|v| v.as_bool()) {
            config.g2_dual_firmware = v;
        }
        if let Some(v) = obj.get("g2OtaReboot").and_then(|v| v.as_bool()) {
            config.g2_ota_reboot = v;
        }
        if let Some(v) = obj.get("g2DelayPatch").and_then(|v| v.as_bool()) {
            config.g2_delay_patch = v;
        }
        if let Some(v) = obj.get("g2StartUi").and_then(|v| v.as_bool()) {
            config.g2_start_ui = v;
        }
        config
    }

    pub fn to_json(&self) -> Value {
        let mut map = Map::new();
        map.insert(
            "firmware_dir".into(),
            self.firmware_dir
                .as_ref()
                .map(|p| Value::String(p.to_string_lossy().into()))
                .unwrap_or(Value::Null),
        );
        map.insert(
            "firmware_cache".into(),
            self.firmware_cache
                .as_ref()
                .map(|p| Value::String(p.to_string_lossy().into()))
                .unwrap_or(Value::Null),
        );
        map.insert(
            "g2_bundle".into(),
            self.g2_bundle
                .as_ref()
                .map(|p| Value::String(p.to_string_lossy().into()))
                .unwrap_or(Value::Null),
        );
        map.insert(
            "g2_boot".into(),
            self.g2_boot
                .as_ref()
                .map(|p| Value::String(p.to_string_lossy().into()))
                .unwrap_or(Value::Null),
        );
        map.insert(
            "g2_main".into(),
            self.g2_main
                .as_ref()
                .map(|p| Value::String(p.to_string_lossy().into()))
                .unwrap_or(Value::Null),
        );
        map.insert(
            "r1_app".into(),
            self.r1_app
                .as_ref()
                .map(|p| Value::String(p.to_string_lossy().into()))
                .unwrap_or(Value::Null),
        );
        map.insert(
            "r1_dat".into(),
            self.r1_dat
                .as_ref()
                .map(|p| Value::String(p.to_string_lossy().into()))
                .unwrap_or(Value::Null),
        );
        map.insert(
            "storage_dir".into(),
            self.storage_dir
                .as_ref()
                .map(|p| Value::String(p.to_string_lossy().into()))
                .unwrap_or(Value::Null),
        );
        map.insert("host".into(), Value::String(self.host.clone()));
        map.insert("port".into(), Value::from(self.port));
        map.insert("seed".into(), Value::from(self.seed));
        map.insert("speed_mips".into(), Value::from(self.speed_mips));
        Value::Object(map)
    }

    /// Resolve firmware paths: explicit paths, then `firmware_dir`, then (only when nothing
    /// was named) the newest cached version. Never accesses network or git.
    pub fn resolve_firmware(&self) -> FirmwareSet {
        let mut fw = FirmwareSet {
            g2_bundle: self.g2_bundle.clone(),
            g2_boot: self.g2_boot.clone(),
            g2_main: self.g2_main.clone(),
            r1_app: self.r1_app.clone(),
            r1_dat: self.r1_dat.clone(),
        };
        if let Some(dir) = &self.firmware_dir {
            let find_first = |names: &[&str]| -> Option<PathBuf> {
                names.iter().map(|n| dir.join(n)).find(|p| p.is_file())
            };
            if fw.g2_bundle.is_none() {
                fw.g2_bundle = find_first(&["bundle.bin", "g2/bundle.bin"])
                    .or_else(|| newest_cached(dir, "g2", "bundle.bin"));
            }
            if fw.g2_boot.is_none() {
                fw.g2_boot = find_first(&["s200_bootloader.bin", "g2/s200_bootloader.bin"]);
            }
            if fw.g2_main.is_none() && !self.g2_ota_reboot {
                fw.g2_main = find_first(&[
                    "main.bin",
                    "s200_main_app.bin",
                    "g2/main.bin",
                    "g2/s200_main_app.bin",
                ]);
            }
            if fw.r1_app.is_none() {
                fw.r1_app = find_first(&["application.bin", "r1/application.bin"])
                    .or_else(|| newest_cached(dir, "r1", "application.bin"));
            }
            if fw.r1_dat.is_none() {
                // An incomplete release must never borrow another release's init packet.
                fw.r1_dat = fw
                    .r1_app
                    .as_ref()
                    .map(|app| app.with_file_name("application.dat"))
                    .filter(|path| path.is_file());
            }
        }
        if self.names_firmware() {
            return fw;
        }
        if let Some(cache) = &self.firmware_cache {
            fw.g2_bundle = newest_cached(cache, "g2", "bundle.bin");
            if let Some(dir) = newest_cached(cache, "r1", "application.bin")
                .as_deref()
                .and_then(Path::parent)
            {
                fw.r1_app = Some(dir.join("application.bin"));
                fw.r1_dat = Some(dir.join("application.dat")).filter(|p| p.is_file());
            }
        }
        fw
    }

    fn names_firmware(&self) -> bool {
        self.firmware_dir.is_some()
            || self.g2_bundle.is_some()
            || self.g2_boot.is_some()
            || self.g2_main.is_some()
            || self.r1_app.is_some()
            || self.r1_dat.is_some()
    }

    fn searched(&self, explicit: Option<&PathBuf>) -> Vec<String> {
        [
            self.firmware_dir.as_ref(),
            explicit,
            self.firmware_cache.as_ref(),
        ]
        .into_iter()
        .flatten()
        .map(|p| p.to_string_lossy().to_string())
        .collect()
    }

    pub fn require_firmware(&self, device: &str) -> Result<FirmwareSet> {
        let fw = self.resolve_firmware();
        if device == "g2" && !fw.has_g2() {
            return Err(EmulatorError::FirmwareUnavailable {
                device: "G2".into(),
                searched: self.searched(self.g2_bundle.as_ref()),
            });
        }
        if device == "r1" && !fw.has_r1() {
            return Err(EmulatorError::FirmwareUnavailable {
                device: "R1".into(),
                searched: self.searched(self.r1_app.as_ref()),
            });
        }
        Ok(fw)
    }

    /// Renode lookup order: `renode` config, `$RENODE`, `$EVEN_RENODE`, `renode` on `PATH`,
    /// then `~/.cache/even-renode.app` and the repo-local installs.
    pub fn find_renode(&self) -> Option<PathBuf> {
        let mut candidates: Vec<PathBuf> = self.renode.iter().cloned().collect();
        candidates.extend(["RENODE", "EVEN_RENODE"].into_iter().filter_map(env_path));
        if let Some(paths) = std::env::var_os("PATH") {
            candidates.extend(std::env::split_paths(&paths).map(|dir| dir.join("renode")));
        }
        if let Some(home) = env_path("HOME") {
            candidates.push(home.join(".cache/even-renode.app/Contents/MacOS/renode"));
        }
        candidates.push(repo_root().join(".renode/renode"));
        candidates.push(repo_root().join("apps/emulator/.renode/renode"));
        candidates.into_iter().find(|p| is_executable(p))
    }
}

/// `<cache>/<device>/<version>/<file>` for the highest dotted-numeric version holding `file`.
fn newest_cached(cache: &Path, device: &str, file: &str) -> Option<PathBuf> {
    std::fs::read_dir(cache.join(device))
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_str()?.to_string();
            let version = name
                .split('.')
                .map(|part| part.parse::<u64>().ok())
                .collect::<Option<Vec<u64>>>()?;
            let path = entry.path().join(file);
            path.is_file().then_some((version, path))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, path)| path)
}

fn is_executable(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}
