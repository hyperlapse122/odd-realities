//! Even R1 Renode executor adapter (nRF52840-class board with SoftDevice SVC shim).

use super::monitor::parse_hex_token;
use super::process::RenodeProcess;
use super::readings::RingReadings;
use super::{monitor_hex_arg, monitor_quoted_text, tail_chars};
use crate::config::EmulatorConfig;
use crate::errors::{EmulatorError, Result};
use crate::r1::dfu::{self, DfuTarget};
use crate::render::LensCanvas;
use crate::state::DeviceEvent;
use crate::util::{json_bool, json_i64};
use crate::wire;
use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::VecDeque;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

fn posix(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn parse_number(text: &str) -> Option<u64> {
    let token = text.split_whitespace().last()?.trim();
    if let Some(hex) = token
        .strip_prefix("0x")
        .or_else(|| token.strip_prefix("0X"))
    {
        u64::from_str_radix(hex, 16).ok()
    } else {
        token.parse::<u64>().ok().or_else(|| parse_hex_token(text))
    }
}

fn payload_bytes(value: &Value) -> Option<Vec<u8>> {
    match value {
        Value::Null => None,
        Value::String(text) => {
            if let Some(rest) = text.strip_prefix("b64:") {
                use base64::Engine;
                return base64::engine::general_purpose::STANDARD.decode(rest).ok();
            }
            if let Some(rest) = text.strip_prefix("hex:") {
                return crate::util::hex_to_bytes(rest).ok();
            }
            match crate::util::hex_to_bytes(text) {
                Ok(bytes) => Some(bytes),
                Err(_) => Some(text.as_bytes().to_vec()),
            }
        }
        Value::Array(items) => Some(
            items
                .iter()
                .map(|item| {
                    let n = item
                        .as_i64()
                        .or_else(|| item.as_u64().map(|v| v as i64))
                        .unwrap_or(0);
                    (n & 0xff) as u8
                })
                .collect(),
        ),
        Value::Object(map) => {
            if let Some(Value::String(hex)) = map.get("hex").or_else(|| map.get("$bytes")) {
                crate::util::hex_to_bytes(hex).ok()
            } else if let Some(Value::String(b64)) = map.get("b64") {
                use base64::Engine;
                base64::engine::general_purpose::STANDARD.decode(b64).ok()
            } else {
                None
            }
        }
        _ => None,
    }
}

fn first_payload<'a>(payload: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    let map = payload.as_object()?;
    keys.iter().find_map(|key| map.get(*key))
}

fn raw_ble_hex(id: u16, params_len: u16, patch: &[(usize, u8)]) -> String {
    let mut evt = vec![0u8; 4 + params_len as usize];
    evt[0] = (id & 0xff) as u8;
    evt[1] = (id >> 8) as u8;
    evt[2] = (params_len & 0xff) as u8;
    evt[3] = (params_len >> 8) as u8;
    for (offset, value) in patch {
        if *offset < evt.len() {
            evt[*offset] = *value;
        }
    }
    crate::util::bytes_to_hex(&evt)
}

fn sec_params_request_hex() -> String {
    raw_ble_hex(0x13, 0x30, &[(6, 1), (8, 1)])
}

// Raw IQS coordinates map to the firmware's calibrated panel range. The
// default center is about 90 after the driver's division by roughly 5.333.
const TOUCH_SIGNAL: u16 = 400;
const TOUCH_CENTER: u16 = 480;
const TOUCH_LOW: u16 = 240;
const TOUCH_HIGH: u16 = 800;

fn resolve_touch_gesture(raw: &str, direction: Option<&str>) -> Option<&'static str> {
    let mut norm = raw.trim().to_ascii_lowercase().replace(['-', ' '], "_");
    if norm == "swipe" {
        let dir = direction.unwrap_or("up").trim().to_ascii_lowercase();
        norm = match dir.as_str() {
            "down" | "slider_down" | "slide_down" | "decrease" => "swipe_down".to_string(),
            _ => "swipe_up".to_string(),
        };
    }
    Some(match norm.as_str() {
        "tap" | "single" | "single_tap" | "single_click" | "click" | "one_tap" | "touch_tap" => {
            "tap"
        }
        "double" | "double_tap" | "double_click" | "tap_double" | "twice" => "double",
        "triple" | "triple_tap" | "triple_click" | "tap_triple" | "three_tap" => "triple",
        "long" | "long_press" | "hold" | "press_long" | "long_hold" => "long",
        "tap_long" | "tap_long_press" | "long_tap" | "long_tap_press" | "click_then_long"
        | "tap_then_long" => "tap_long",
        "swipe_up" | "slide_up" | "slider_up" | "up_swipe" | "swipe_u" | "scroll_up" => "swipe_up",
        "swipe_down" | "slide_down" | "slider_down" | "down_swipe" | "swipe_d" | "scroll_down" => {
            "swipe_down"
        }
        "press" | "down" | "touch_down" | "finger_down" | "touch_press" | "touch_start" => "press",
        "release" | "up" | "touch_up" | "finger_up" | "touch_release" | "touch_end" | "lift" => {
            "release"
        }
        _ => return None,
    })
}

fn parse_hvx_notification(body: &str) -> Option<(String, u16)> {
    if !body.contains("hvx") {
        return None;
    }
    let mut handle = None;
    let mut data = None;
    for part in body.split('|') {
        if let Some(value) = part.strip_prefix("handle=") {
            let value = value.trim();
            let hex = value
                .strip_prefix("0x")
                .or_else(|| value.strip_prefix("0X"))
                .unwrap_or(value);
            handle = u16::from_str_radix(hex, 16).ok();
        }
        if let Some(value) = part.strip_prefix("data=") {
            data = Some(value.trim().to_ascii_lowercase());
        }
    }
    Some((data?, handle?))
}

/// How a boot starts the firmware.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Boot {
    /// A new Renode process on the boot script.
    NewProcess,
    /// The boot snapshot, as a new process has it.
    PowerOn,
    /// The boot snapshot with RAM, GPREGRET and RESETREAS carried over, as after SYSRESETREQ.
    SoftReset,
}

/// Resets during one boot after which the boot fails instead of trying again.
const MAX_RESETS_PER_BOOT: u32 = 3;
const GPREGRET: u32 = 0x4000_051C;
/// `BOOTLOADER_DFU_GPREGRET` with `BOOTLOADER_DFU_START`, which the nRF5 bootloader reads.
const DFU_START_GPREGRET: u32 = 0xB1;

/// Where the R1 application's vector table sits, after the SoftDevice.
const APP_BASE: u32 = 0x27000;
/// The application region ends where the storage the firmware keeps in flash begins.
const APP_END: u32 = 0xD1000;
const UNKNOWN_VERSION: &str = "unknown";

/// An application a completed DFU installed, and the version the update carried.
struct InstalledApplication {
    path: PathBuf,
    version: String,
}

#[derive(serde::Deserialize, serde::Serialize)]
struct StoredApplication {
    version: String,
    image: Vec<u8>,
}

// The Renode storage lock serializes writes within a storage directory.
fn replace_file(path: &Path, bytes: &[u8]) -> Result<()> {
    let staging = path.with_extension(format!(
        "{}.pending",
        path.extension().unwrap_or_default().to_string_lossy()
    ));
    match std::fs::remove_file(&staging) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(err.into()),
    }
    let mut file = std::fs::File::create_new(&staging)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&staging, path)?;
    #[cfg(unix)]
    if let Some(dir) = path.parent() {
        std::fs::File::open(dir)?.sync_all()?;
    }
    Ok(())
}

/// The initial stack pointer and the reset handler of an application image, when its vector
/// table points into RAM and into the image at `APP_BASE`.
fn application_entry(image: &[u8]) -> Option<(u32, u32)> {
    let word = |i: usize| Some(u32::from_le_bytes(image.get(i..i + 4)?.try_into().ok()?));
    let (sp, reset) = (word(0)?, word(4)?);
    let end = APP_BASE.checked_add(u32::try_from(image.len()).ok()?)?;
    let pc = reset & !1;
    (end <= APP_END
        && (0x2000_0000..=0x2004_0000).contains(&sp)
        && reset & 1 == 1
        && (APP_BASE..end).contains(&pc))
    .then_some((sp, pc))
}

fn dfu_channel_kind(channel: &str) -> Option<&'static str> {
    let ch = channel.trim().to_ascii_lowercase();
    if ch.is_empty() {
        return None;
    }
    if ch.contains("8ec90003") || ch.contains("buttonless") {
        return Some("buttonless");
    }
    if ch.contains("8ec90001")
        || matches!(
            ch.as_str(),
            "control" | "dfu_control" | "dfu-control" | "control_point"
        )
    {
        return Some("control");
    }
    if ch.contains("8ec90002") || matches!(ch.as_str(), "packet" | "dfu_packet" | "dfu-packet") {
        return Some("packet");
    }
    if ch.contains("fe59")
        || matches!(
            ch.as_str(),
            "dfu" | "r1_dfu" | "r1-dfu" | "dfutarg" | "dfu_targ" | "ota"
        )
    {
        return Some("dfu");
    }
    None
}

#[derive(Clone, Copy, Default)]
struct RingBattery {
    /// `None` is the board model's cell, 84 %.
    percent: Option<u8>,
    charging: bool,
}

/// SAADC result for a cell voltage the firmware turns into `percent`. The firmware interpolates in
/// these curves (2.5.0.0005, `0x9e83e` and `0x9ea1e`), 5 % per step; on the charger it first divides
/// the voltage by 1.053.
fn battery_code(percent: u8, charging: bool) -> u32 {
    const DISCHARGE_MV: [u32; 21] = [
        3350, 3609, 3653, 3677, 3703, 3721, 3739, 3755, 3774, 3796, 3821, 3852, 3889, 3926, 3967,
        4026, 4070, 4120, 4172, 4232, 4310,
    ];
    const CHARGE_MV: [u32; 21] = [
        3350, 3784, 3809, 3845, 3871, 3885, 3898, 3913, 3933, 3956, 3983, 4013, 4043, 4074, 4121,
        4167, 4211, 4261, 4318, 4330, 4350,
    ];
    let curve = if charging { CHARGE_MV } else { DISCHARGE_MV };
    let step = usize::from(percent.min(100) / 5);
    let within = u32::from(percent.min(100) % 5);
    let next = curve[(step + 1).min(20)];
    // Rounded up at each step because the firmware truncates.
    let mut millivolts = curve[step] + ((next - curve[step]) * within).div_ceil(5);
    if charging {
        millivolts = (millivolts * 1053).div_ceil(1000);
    }
    (millivolts * 499_000).div_ceil(872_788)
}

pub struct R1ExecutorAdapter {
    pub config: EmulatorConfig,
    pub renode: PathBuf,
    pub run_dir: PathBuf,
    pub app_path: PathBuf,
    configured_version: &'static str,
    release251: bool,
    pub dat_path: Option<PathBuf>,
    pub proc: RefCell<Option<RenodeProcess>>,
    pub time_ms: i64,
    pub events: Vec<DeviceEvent>,
    ble_connected: bool,
    dfu_target: DfuTarget,
    dfu_init_expected: Option<Vec<u8>>,
    dfu_firmware_expected: Option<Vec<u8>>,
    dfu_version: Option<String>,
    pub dfu_active: bool,
    pub dfu_mode: String,
    pub dfu_completed: bool,
    pub dfu_rebooted: bool,
    dfu_reason: Option<String>,
    unsent_dfu_mode: Option<(i64, Value)>,
    firmware_dfu_evidence: Vec<String>,
    firmware_halted: bool,
    /// The application a completed DFU installed, which every later firmware reboot boots
    /// instead of the configured one.
    dfu_application: Option<InstalledApplication>,
    buttonless_subscribed: bool,
    security_wait_seen: bool,
    security_driven: bool,
    security_complete: bool,
    /// The firmware's touch service, which drops touch while closed. Paired glasses open it;
    /// nothing pairs with the emulated ring, so the first gesture after each boot opens it.
    /// `Some` once a gesture or a client opened or closed it since the boot.
    touch_open: Option<bool>,
    pending_hvx: VecDeque<(String, u16)>,
    readings: RingReadings,
    /// The cell and the charger an injection set. A firmware restart keeps them; a session reset
    /// returns to the board model's defaults.
    battery: RingBattery,
    device_name: String,
    /// Set while a boot waits for the firmware to settle, so a reset then restarts the boot
    /// loop instead of nesting another boot.
    booting: bool,
    reset_while_booting: bool,
}

impl R1ExecutorAdapter {
    pub fn new(config: &EmulatorConfig, renode: &Path, run_dir: &Path) -> Result<Self> {
        let fw = config.resolve_firmware();
        let app_path = fw.r1_app.filter(|p| p.is_file()).ok_or_else(|| {
            EmulatorError::FirmwareUnavailable {
                device: "R1".into(),
                searched: vec![],
            }
        })?;
        std::fs::create_dir_all(run_dir)?;
        let dat_path = fw.r1_dat;
        let firmware_expected = std::fs::read(&app_path).ok();
        let init_expected = dat_path.as_ref().and_then(|p| std::fs::read(p).ok());
        let configured_version = firmware_expected
            .as_deref()
            .and_then(dfu::application_version)
            .unwrap_or(UNKNOWN_VERSION);
        // The current application version is not a version for the next DFU payload.
        let version: Option<String> = None;
        let dfu_target = DfuTarget::new_with(
            firmware_expected.clone(),
            init_expected.clone(),
            4096,
            false,
            version.clone(),
            0,
        );
        Ok(Self {
            config: config.clone(),
            renode: renode.to_path_buf(),
            run_dir: run_dir.to_path_buf(),
            app_path,
            configured_version,
            release251: false,
            dat_path,
            proc: RefCell::new(None),
            time_ms: 0,
            events: Vec::new(),
            ble_connected: false,
            dfu_target,
            dfu_init_expected: init_expected,
            dfu_firmware_expected: firmware_expected,
            dfu_version: version,
            dfu_active: false,
            dfu_mode: "app".to_string(),
            dfu_completed: false,
            dfu_rebooted: false,
            dfu_reason: None,
            unsent_dfu_mode: None,
            firmware_dfu_evidence: Vec::new(),
            firmware_halted: false,
            dfu_application: None,
            buttonless_subscribed: false,
            security_wait_seen: false,
            security_driven: false,
            security_complete: false,
            touch_open: None,
            pending_hvx: VecDeque::new(),
            readings: RingReadings::default(),
            battery: RingBattery::default(),
            device_name: String::new(),
            booting: false,
            reset_while_booting: false,
        })
    }

    fn script(&mut self) -> Result<String> {
        let dir = super::configured_assets_root(self.config.renode_assets.as_deref()).join("r1");
        for name in ["R1_Board.cs", "R1_Shim.cs", "r1_nrf52840.repl"] {
            let p = dir.join(name);
            if !p.is_file() {
                return Err(EmulatorError::backend(format!(
                    "R1 Renode asset missing: {}",
                    p.display()
                )));
            }
        }
        let path = self
            .dfu_application
            .as_ref()
            .map_or(&self.app_path, |app| &app.path);
        let image = std::fs::read(path)?;
        let (sp, pc) = application_entry(&image)
            .ok_or_else(|| EmulatorError::backend("invalid R1 application vectors"))?;
        self.release251 = dfu::application_version(&image) == Some("2.5.1.0007");
        let lines = vec![
            format!("include @{}", posix(&dir.join("R1_Board.cs"))),
            format!("include @{}", posix(&dir.join("R1_Shim.cs"))),
            "mach create \"r1\"".to_string(),
            format!(
                "machine LoadPlatformDescription @{}",
                posix(&dir.join("r1_nrf52840.repl"))
            ),
            format!("sysbus LoadBinary @{} 0x{APP_BASE:x}", posix(path)),
            if self.release251 {
                "sysbus.shim SelectRelease251".to_string()
            } else {
                String::new()
            },
            "sysbus.shim Install".to_string(),
            format!("cpu VectorTableOffset 0x{APP_BASE:x}"),
            format!("cpu SP 0x{sp:x}"),
            format!("cpu PC 0x{pc:x}"),
            "emulation SetAdvanceImmediately true".to_string(),
            "logLevel 3".to_string(),
        ];
        Ok(lines.join("\n") + "\n")
    }

    fn reset_state(&mut self) {
        self.ble_connected = false;
        self.time_ms = 0;
        self.events.clear();
        self.dfu_active = false;
        self.dfu_mode = "app".to_string();
        self.dfu_completed = false;
        self.dfu_rebooted = false;
        self.dfu_reason = None;
        self.firmware_dfu_evidence.clear();
        self.firmware_halted = false;
        self.buttonless_subscribed = false;
        self.security_wait_seen = false;
        self.security_driven = false;
        self.security_complete = false;
        self.touch_open = None;
        self.pending_hvx.clear();
        self.unsent_dfu_mode = None;
        self.readings = RingReadings::default();
        self.rebuild_dfu_target();
    }

    fn wait_for_boot_ready(&mut self) -> Result<()> {
        let mut waited = 0;
        while waited < 3000 {
            self.advance(50)?;
            waited += 50;
            if self.reset_while_booting {
                // The boot loop will start a fresh attempt.
                return Ok(());
            }
            let status = self.shim_json();
            let name = status["deviceName"].as_str().unwrap_or("");
            self.device_name = name.to_string();
            let svc = &status["svcCounts"];
            let actions = status["firmwareActionsCompleted"].as_u64().unwrap_or(0);
            // The boot is settled when FreeRTOS reaches its tickless WFE loop.
            let pc = self
                .cmd("cpu PC")
                .ok()
                .and_then(|text| parse_number(&text))
                .unwrap_or(0);
            if name.starts_with("EVEN R1_")
                && svc["0x60"].as_u64().unwrap_or(0) >= 1
                && svc["0xAA"].as_u64().unwrap_or(0) >= 5
                && actions >= 2
                && (if self.release251 {
                    0x9BE50..=0x9BE54
                } else {
                    0x9AC20..=0x9AC24
                })
                .contains(&pc)
            {
                return Ok(());
            }
        }
        Err(EmulatorError::backend(
            "R1 firmware did not reach boot-ready state within 3000 ms of device time",
        ))
    }

    fn stored_application_path(&self) -> Option<PathBuf> {
        self.config.storage_dir.as_ref()?;
        Some(self.run_dir.join("installed-application.json"))
    }

    fn restore_installed_application(&mut self) -> Result<()> {
        self.dfu_application = None;
        let Some(path) = self.stored_application_path() else {
            return Ok(());
        };
        let record = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice::<StoredApplication>(&bytes)?,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(err.into()),
        };
        if record.version.is_empty() || application_entry(&record.image).is_none() {
            return Err(EmulatorError::backend(format!(
                "{} does not contain a valid R1 application and version",
                path.display()
            )));
        }
        self.stage_application(&record.image, record.version)
    }

    fn stage_application(&mut self, image: &[u8], version: String) -> Result<()> {
        let path = self.run_dir.join("dfu_application.bin");
        replace_file(&path, image)?;
        self.dfu_application = Some(InstalledApplication { path, version });
        Ok(())
    }

    pub fn start(&mut self) -> Result<()> {
        self.battery = RingBattery::default();
        self.restore_installed_application()?;
        self.boot(Boot::NewProcess)
    }

    /// Starts a new Renode process on the boot script and saves the boot snapshot.
    fn launch(&mut self) -> Result<()> {
        self.reset_state();
        let script = self.script()?;
        let mut env = vec![(
            "R1_FLASH_FILE".to_string(),
            posix(&self.run_dir.join("flash.bin")),
        )];
        for key in [
            "R1_TRACE_BB",
            "R1_TRACE_TWIM",
            "R1_TRACE_SENSOR",
            "R1_TRACE_GH3",
            "R1_BB_NOOP",
        ] {
            if let Ok(val) = std::env::var(key) {
                env.push((key.to_string(), val));
            }
        }
        let mut proc = RenodeProcess::new(&self.renode, &script, &self.run_dir, &env, "r1")?;
        proc.start(&env, Duration::from_secs(30))?;
        proc.save_snapshot(&self.boot_snapshot())?;
        *self.proc.borrow_mut() = Some(proc);
        Ok(())
    }

    /// The emulation as the boot script left it, before any firmware ran.
    fn boot_snapshot(&self) -> PathBuf {
        self.run_dir.join("boot.save")
    }

    /// Boots the firmware again from the boot snapshot, which looks to the firmware like a new
    /// process over the same flash file, and reports the reboot. Starts a new process when
    /// Renode is not running.
    pub fn reboot(&mut self) -> Result<()> {
        self.battery = RingBattery::default();
        let had_installed_application = self.dfu_application.is_some();
        self.restore_installed_application()?;
        // A nonpersistent reset restores the configured image and its shim profile.
        let boot = if had_installed_application && self.dfu_application.is_none() {
            Boot::NewProcess
        } else {
            Boot::PowerOn
        };
        self.boot(boot)?;
        let version = self.firmware_version();
        self.emit(
            self.time_ms,
            "dfu",
            "reboot",
            json!({"reason": "reset", "version": version}),
        );
        Ok(())
    }

    /// Boots the application and waits for it to settle. A firmware reset during the boot
    /// boots it again as a soft reset, up to `MAX_RESETS_PER_BOOT` times; the events and ring
    /// time of each attempt are kept.
    fn boot(&mut self, mut kind: Boot) -> Result<()> {
        let mut earlier = Vec::new();
        let mut elapsed = 0;
        for _ in 0..=MAX_RESETS_PER_BOOT {
            self.boot_once(kind)?;
            for event in &mut self.events {
                event.time_ms += elapsed;
            }
            earlier.append(&mut self.events);
            if !self.reset_while_booting {
                self.events = earlier;
                self.time_ms += elapsed;
                return Ok(());
            }
            elapsed += self.time_ms;
            let version = self.firmware_version();
            self.events = earlier;
            self.emit(
                elapsed,
                "dfu",
                "reboot",
                json!({"reason": "system_reset", "version": version}),
            );
            earlier = std::mem::take(&mut self.events);
            kind = Boot::SoftReset;
        }
        self.events = earlier;
        self.time_ms = elapsed;
        Err(EmulatorError::backend(format!(
            "R1 firmware reset {} times during boot",
            MAX_RESETS_PER_BOOT + 1
        )))
    }

    /// One boot: a new process, or the boot snapshot loaded in the running one with what a
    /// soft reset keeps carried over, then the DFU-installed application, then the wait.
    fn boot_once(&mut self, kind: Boot) -> Result<()> {
        let running = kind != Boot::NewProcess && self.is_running();
        let soft = running && kind == Boot::SoftReset;
        if soft {
            self.cmd("sysbus.power HoldForSoftReset")?;
        }
        if running {
            self.reset_state();
            let snapshot = self.boot_snapshot();
            self.proc
                .borrow_mut()
                .as_mut()
                .ok_or_else(|| EmulatorError::backend("R1 Renode monitor is not connected"))?
                .load_snapshot(&snapshot, "r1")?;
        } else {
            self.stop();
            self.launch()?;
        }
        if soft {
            self.cmd("sysbus.power ApplySoftReset")?;
        }
        self.apply_battery()?;
        if let Some(app) = self.dfu_application.as_ref().map(|app| app.path.clone()) {
            let image = std::fs::read(&app)?;
            let (sp, pc) = application_entry(&image).ok_or_else(|| {
                EmulatorError::backend(format!("{} is not an R1 application", app.display()))
            })?;
            self.cmd(&format!(
                "sysbus LoadBinary @{} 0x{APP_BASE:x}",
                posix(&app)
            ))?;
            self.cmd(&format!("cpu SP 0x{sp:x}"))?;
            self.cmd(&format!("cpu PC 0x{pc:x}"))?;
        }
        self.reset_while_booting = false;
        self.booting = true;
        let ready = self.wait_for_boot_ready();
        self.booting = false;
        ready
    }

    /// Hands the cell and the charger to the board: the converter result on AIN5, the charger's
    /// active-low status line P1.01, and the charger state in the PMIC.
    fn apply_battery(&mut self) -> Result<()> {
        let RingBattery { percent, charging } = self.battery;
        let code = battery_code(percent.unwrap_or(84), charging);
        for command in [
            format!("sysbus.shim SetCharging {charging}"),
            format!("sysbus.saadc BatteryCode {code}"),
        ] {
            let output = self.cmd(&command)?;
            if !output.trim().is_empty() {
                return Err(EmulatorError::backend(format!(
                    "R1 board {command} returned {output:?}"
                )));
            }
        }
        Ok(())
    }

    /// Boots the application again, keeping the events so far and running ring time on from
    /// now. The reboot drops the phone's link.
    fn boot_keeping_history(&mut self, kind: Boot) -> Result<()> {
        let reset_at = self.time_ms;
        let mut events = std::mem::take(&mut self.events);
        let booted = self.boot(kind);
        for event in &mut self.events {
            event.time_ms += reset_at;
        }
        events.append(&mut self.events);
        self.events = events;
        self.time_ms += reset_at;
        booted
    }

    fn running_application_path(&self) -> &Path {
        self.dfu_application
            .as_ref()
            .map_or(self.app_path.as_path(), |app| app.path.as_path())
    }

    /// The version of the application that runs: the one a completed DFU installed, or else
    /// the configured one.
    fn firmware_version(&self) -> String {
        self.dfu_application
            .as_ref()
            .map_or(self.configured_version, |app| app.version.as_str())
            .to_string()
    }

    fn rebuild_dfu_target(&mut self) {
        self.dfu_target = DfuTarget::new_with(
            self.dfu_firmware_expected.clone(),
            self.dfu_init_expected.clone(),
            4096,
            false,
            self.dfu_version.clone(),
            self.time_ms,
        );
    }

    fn enter_dfu_mode(&mut self, reason: &str) {
        self.dfu_active = true;
        self.dfu_mode = "bootloader".to_string();
        self.dfu_completed = false;
        self.dfu_rebooted = false;
        self.dfu_reason = Some(reason.to_string());
        self.rebuild_dfu_target();
        self.dfu_target.reset();
        let evidence = self.firmware_dfu_evidence.clone();
        self.unsent_dfu_mode = Some((
            self.time_ms,
            json!({
                "mode": "bootloader",
                "reason": reason,
                "firmware_evidence": evidence,
                "bootloader_present": false,
            }),
        ));
    }

    /// The bridge closes the ring's link on this event, so it follows the notifications the
    /// firmware sent before it shut down.
    fn emit_dfu_mode(&mut self) {
        if let Some((time_ms, data)) = self.unsent_dfu_mode.take() {
            self.emit(time_ms, "dfu", "dfu_mode", data);
        }
    }

    pub fn is_running(&self) -> bool {
        self.proc
            .borrow_mut()
            .as_mut()
            .is_some_and(|p| p.is_running())
    }

    pub fn stop(&mut self) {
        if let Some(mut proc) = self.proc.borrow_mut().take() {
            proc.stop();
        }
    }

    fn emit(&mut self, time_ms: i64, channel: &str, kind: &str, data: Value) {
        self.events.push(DeviceEvent {
            seq: 0,
            time_ms,
            device: "r1".into(),
            channel: channel.into(),
            kind: kind.into(),
            data,
        });
    }

    /// See `Backend::check_alive`.
    pub fn check_alive(&self) -> Result<()> {
        self.cmd("cpu PC").map(drop)
    }

    fn cmd(&self, command: &str) -> Result<String> {
        let mut guard = self.proc.borrow_mut();
        let proc = guard
            .as_mut()
            .ok_or_else(|| EmulatorError::backend("R1 Renode monitor is not connected"))?;
        proc.cmd(command, None)
    }

    fn run_seconds(&self, seconds: f64) -> Result<()> {
        let mut guard = self.proc.borrow_mut();
        let proc = guard
            .as_mut()
            .ok_or_else(|| EmulatorError::backend("R1 Renode monitor is not connected"))?;
        proc.run_for(seconds)
    }

    pub fn advance(&mut self, ms: i64) -> Result<()> {
        if self.proc.borrow().is_none() {
            return Err(EmulatorError::backend("R1 Renode monitor is not connected"));
        }
        let ms = ms.max(0);
        if self.firmware_halted || self.dfu_mode == "bootloader" {
            // The app firmware requested bootloader entry and reset into the board's stand-in
            // MBR. The shipped package has no bootloader image; virtual DFU time is advanced
            // without running Renode.
            self.time_ms += ms;
            return Ok(());
        }
        if ms > 0 {
            self.run_seconds(ms as f64 / 1000.0)?;
            self.time_ms += ms;
        }
        self.collect_logs()?;
        Ok(())
    }

    /// Advances in 10 ms steps until the firmware logs a line matching `reply` after this call
    /// began, for at most `timeout_ms`. A log from an earlier request does not count.
    fn advance_for_reply(&mut self, timeout_ms: i64, reply: impl Fn(&str) -> bool) -> Result<()> {
        let before = self.events.len();
        self.advance_until(timeout_ms, 10, |s| {
            s.events[before.min(s.events.len())..]
                .iter()
                .any(|event| event.data["message"].as_str().is_some_and(&reply))
        })
    }

    fn advance_until(
        &mut self,
        timeout_ms: i64,
        step_ms: i64,
        mut ready: impl FnMut(&Self) -> bool,
    ) -> Result<()> {
        let mut waited = 0;
        loop {
            if ready(self) || waited >= timeout_ms {
                return Ok(());
            }
            self.advance(step_ms)?;
            waited += step_ms;
        }
    }

    fn pump_firmware(&mut self, total_ms: i64, stop_on_bootloader: bool) -> Result<()> {
        if self.firmware_halted || self.dfu_mode == "bootloader" {
            self.time_ms += total_ms.max(0);
            return Ok(());
        }
        let mut remaining = total_ms.max(0);
        while remaining > 0 {
            if self.firmware_halted || self.dfu_mode == "bootloader" {
                self.time_ms += remaining;
                break;
            }
            let chunk = remaining.min(5);
            self.run_seconds(chunk as f64 / 1000.0)?;
            self.time_ms += chunk;
            remaining -= chunk;
            self.collect_logs()?;
            if stop_on_bootloader && (self.firmware_halted || self.dfu_mode == "bootloader") {
                self.time_ms += remaining;
                break;
            }
        }
        Ok(())
    }

    fn touch_callback_count(&self) -> i64 {
        self.cmd("sysbus.shim GetTouchCallbackCount")
            .ok()
            .and_then(|s| parse_number(&s))
            .map(|v| v as i64)
            .unwrap_or(0)
    }

    fn touch_frame(&mut self, active: bool, coord: u16, signal: u16) -> Result<()> {
        let before = self.touch_callback_count();
        self.cmd(&format!(
            "sysbus.shim InjectTouchFrame {} {} {}",
            if active { 1 } else { 0 },
            coord,
            signal
        ))?;
        let mut processed = false;
        for _ in 0..6 {
            self.run_seconds(0.02)?;
            self.time_ms += 20;
            self.collect_logs()?;
            if self.touch_callback_count() > before {
                processed = true;
                break;
            }
        }
        if !processed {
            return Err(EmulatorError::backend(format!(
                "R1 touch frame active={active} coord={coord} did not reach the firmware gesture callback"
            )));
        }
        // The driver switches SENSE to high after handling the low assertion.
        // Return RDY high so its next low edge raises EVENTS_PORT again.
        self.cmd("sysbus.shim ReleaseTouchRdy")?;
        self.run_seconds(0.01)?;
        self.time_ms += 10;
        self.collect_logs()?;
        Ok(())
    }

    /// Opens or closes the firmware's touch service through its own AT command.
    fn set_touch_service(&mut self, open: bool) -> Result<()> {
        let status = self.shim_json();
        let actions_before = status["firmwareActionsCompleted"].as_u64().unwrap_or(0);
        let events_before = self.events.len();
        self.cmd(&format!(
            "sysbus.shim InjectTouchInit {}",
            if open { 1 } else { 0 }
        ))?;
        let timeout = if open { 2500 } else { 500 };
        self.advance_until(timeout, 20, |s| {
            let status = s.shim_json();
            let actions = status["firmwareActionsCompleted"].as_u64().unwrap_or(0);
            if actions < actions_before + 2 {
                return false;
            }
            if !open {
                return status["touch"]["enabled"].as_u64().unwrap_or(1) == 0;
            }
            let new_logs: Vec<&str> = s
                .events
                .iter()
                .skip(events_before)
                .filter_map(|event| event.data["message"].as_str())
                .collect();
            // The firmware logs the open before it raises its enable flag, and a frame
            // injected between the two is dropped.
            status["touch"]["enabled"].as_u64() == Some(1)
                && new_logs
                    .iter()
                    .any(|message| message.contains("IQS7211E_Init"))
                && new_logs
                    .iter()
                    .any(|message| message.contains("service_touch_open"))
        })?;
        self.touch_open = Some(open);
        Ok(())
    }

    fn touch_play(&mut self, gesture: &str, coord: u16, signal: u16) -> Result<()> {
        if self.touch_open.is_none() {
            self.set_touch_service(true)?;
        }
        match gesture {
            "press" => self.touch_frame(true, coord, signal)?,
            "release" => self.touch_frame(false, coord, signal)?,
            "tap" => {
                self.touch_frame(true, coord, signal)?;
                self.advance(200)?;
                self.touch_frame(false, coord, signal)?;
            }
            "double" => {
                for i in 0..2 {
                    self.touch_frame(true, coord, signal)?;
                    self.advance(40)?;
                    self.touch_frame(false, coord, signal)?;
                    if i == 0 {
                        self.advance(100)?;
                    }
                }
            }
            "triple" => {
                for i in 0..3 {
                    self.touch_frame(true, coord, signal)?;
                    self.advance(200)?;
                    self.touch_frame(false, coord, signal)?;
                    if i < 2 {
                        self.advance(360)?;
                    }
                }
            }
            "long" => {
                self.touch_frame(true, coord, signal)?;
                self.advance(600)?;
                self.touch_frame(true, coord, signal)?;
                self.advance(30)?;
                self.touch_frame(false, coord, signal)?;
            }
            "tap_long" => {
                self.touch_frame(true, coord, signal)?;
                self.advance(40)?;
                self.touch_frame(false, coord, signal)?;
                self.advance(100)?;
                self.touch_frame(true, coord, signal)?;
                self.advance(600)?;
                self.touch_frame(true, coord, signal)?;
                self.advance(30)?;
                self.touch_frame(false, coord, signal)?;
            }
            "swipe_up" => {
                self.touch_frame(true, TOUCH_HIGH, signal)?;
                self.advance(100)?;
                self.touch_frame(true, TOUCH_CENTER, signal)?;
                self.advance(20)?;
                self.touch_frame(false, TOUCH_LOW, signal)?;
            }
            "swipe_down" => {
                self.touch_frame(true, TOUCH_LOW, signal)?;
                self.advance(100)?;
                self.touch_frame(true, TOUCH_CENTER, signal)?;
                self.advance(20)?;
                self.touch_frame(false, TOUCH_HIGH, signal)?;
            }
            _ => {
                return Err(EmulatorError::backend(format!(
                    "unknown R1 touch gesture {gesture:?}"
                )));
            }
        }
        Ok(())
    }

    fn connect_and_subscribe(&mut self) -> Result<()> {
        if !self.ble_connected {
            self.cmd("sysbus.shim InjectConnected 0")?;
            self.advance_for_reply(100, |message| message.contains("Connected"))?;
            // Host subscribes to the phone notify characteristic (BAE80013, value handle 0x0013).
            self.cmd("sysbus.shim InjectSubscribe 0 0x0013")?;
            self.advance_for_reply(100, |message| {
                message.contains("is_eus_notification_enabled")
            })?;
            self.ble_connected = true;
        }
        Ok(())
    }

    fn collect_logs(&mut self) -> Result<()> {
        if self.proc.borrow().is_none() {
            return Ok(());
        }
        let raw = self.cmd("sysbus.shim DrainLogs")?;
        let mut entered_bootloader = false;
        let mut system_reset = false;
        let mut evidence_added = false;
        for line in raw.lines() {
            let Some(tag_pos) = line.find("R1LOG") else {
                continue;
            };
            let rest = &line[tag_pos..];
            let Some(bar) = rest.find('|') else {
                continue;
            };
            let tag = rest[..bar].trim().to_string();
            if !matches!(tag.as_str(), "R1LOG" | "R1LOGS" | "R1LOGB") {
                continue;
            }
            let body = rest[bar + 1..].to_string();
            if tag == "R1LOGS" && body == "system_reset" {
                system_reset = true;
                continue;
            }
            self.readings.log(&body);
            if let Some((hex, handle)) = parse_hvx_notification(&body) {
                self.pending_hvx.push_back((hex, handle));
            }
            if body.contains("pair auth: wait PM_EVT_CONN_SEC_SUCCEEDED") {
                self.security_wait_seen = true;
            }
            if body.contains("pair auth: security succeeded, report success") {
                self.security_complete = true;
            }
            let dfu_log = body.contains("Device is preparing to enter bootloader mode.")
                || body.contains("Device will enter bootloader mode.")
                || body.contains("[power] DFU enter")
                || body.contains("Shutdown complete.");
            if dfu_log {
                if !self.firmware_dfu_evidence.iter().any(|line| line == &body) {
                    self.firmware_dfu_evidence.push(body.clone());
                    evidence_added = true;
                }
                if body.contains("Shutdown complete.") {
                    entered_bootloader = true;
                }
            }
            let full_line = rest.trim().to_string();
            let data = json!({"line": full_line, "tag": tag, "message": body});
            self.emit(self.time_ms, "log", &tag.to_ascii_lowercase(), data);
        }
        if entered_bootloader {
            self.firmware_halted = true;
        }
        if entered_bootloader && !self.dfu_active && !self.dfu_completed {
            self.enter_dfu_mode("firmware-buttonless");
        } else if evidence_added && self.firmware_halted && !self.dfu_active && !self.dfu_completed
        {
            self.enter_dfu_mode("firmware-dfu-request");
        }
        // A reset on the way into DFU belongs to the bootloader model, which is already running.
        if system_reset && !self.firmware_halted && self.dfu_mode != "bootloader" {
            if self.gpregret_requests_dfu() {
                // The nRF5 bootloader starts DFU instead of the application.
                self.firmware_halted = true;
                self.enter_dfu_mode("firmware-gpregret");
            } else if self.booting {
                self.reset_while_booting = true;
            } else {
                self.restart_after_system_reset()?;
            }
        }
        Ok(())
    }

    /// The firmware reset the core with SYSRESETREQ. An nRF52840 boots its application again
    /// with flash, RAM and GPREGRET intact, so the boot snapshot boots it over the same flash
    /// file with RAM and those registers carried over. Ring time runs on from the reset, plus
    /// the boot, and the reboot drops the phone's link.
    fn restart_after_system_reset(&mut self) -> Result<()> {
        // The boot loads a snapshot over the shim, with the notifications sent before the reset.
        self.finish_notifications()?;
        let version = self.firmware_version();
        self.emit(
            self.time_ms,
            "dfu",
            "reboot",
            json!({"reason": "system_reset", "version": version}),
        );
        self.boot_keeping_history(Boot::SoftReset)
    }

    /// GPREGRET holds the nRF5 bootloader's DFU start value (`0xB1`).
    fn gpregret_requests_dfu(&self) -> bool {
        self.cmd(&format!("sysbus ReadDoubleWord 0x{GPREGRET:x}"))
            .ok()
            .and_then(|text| parse_number(&text))
            .is_some_and(|value| value as u32 & DFU_START_GPREGRET == DFU_START_GPREGRET)
    }

    fn shim_json(&self) -> Value {
        let Ok(raw) = self.cmd("sysbus.shim GetStatusJson") else {
            return json!({});
        };
        let Some(start) = raw.find('{') else {
            return json!({});
        };
        let Some(end) = raw.rfind('}') else {
            return json!({});
        };
        if end <= start {
            return json!({});
        }
        serde_json::from_str(&raw[start..=end]).unwrap_or_else(|_| json!({}))
    }

    fn drain_notifications(&self) -> Result<Vec<String>> {
        let raw = self.cmd("sysbus.shim DrainNotifications")?;
        let mut out = Vec::new();
        for line in raw.lines() {
            let s = line.trim();
            if s.len() >= 4 && s.len() % 2 == 0 && s.chars().all(|c| c.is_ascii_hexdigit()) {
                out.push(s.to_ascii_lowercase());
            }
        }
        Ok(out)
    }

    /// Sends the notifications the firmware raised on its own while time advanced.
    pub fn pump_notifications(&mut self) -> Result<()> {
        if !self.pending_hvx.is_empty() {
            self.finish_notifications()?;
        }
        Ok(())
    }

    fn finish_notifications(&mut self) -> Result<Vec<(String, Vec<u8>)>> {
        self.finish_notifications_with_fallback(wire::GattCoordinates::r1_main_notify())
    }

    fn finish_notifications_with_fallback(
        &mut self,
        fallback: wire::GattCoordinates,
    ) -> Result<Vec<(String, Vec<u8>)>> {
        let mut out = Vec::new();
        for h in self.drain_notifications()? {
            let Ok(raw) = crate::util::hex_to_bytes(&h) else {
                continue;
            };
            self.readings.notification(&raw);
            let coords = self.take_hvx_coordinates(&h).unwrap_or(fallback);
            let channel = if coords.service == wire::R1_DFU_SERVICE
                && coords.characteristic == wire::R1_DFU_BUTTONLESS
            {
                "dfu_buttonless"
            } else if coords.service == wire::R1_DFU_SERVICE {
                "dfu_control"
            } else {
                "r1"
            };
            let data = wire::wire_out_data(channel, &raw, coords, None);
            self.emit(self.time_ms, "tx", "wire_out", data);
            out.push(("r1".to_string(), raw));
        }
        self.emit_dfu_mode();
        Ok(out)
    }

    fn take_hvx_coordinates(&mut self, hex: &str) -> Option<wire::GattCoordinates> {
        let idx = self.pending_hvx.iter().position(|(h, _)| h == hex)?;
        let (_, handle) = self.pending_hvx.remove(idx)?;
        match handle {
            0x0013 => Some(wire::GattCoordinates::r1_main_notify()),
            0x0F10 => Some(wire::GattCoordinates::r1_dfu_buttonless_notify()),
            _ => None,
        }
    }

    fn finish_dfu_responses(&mut self, responses: Vec<Vec<u8>>) -> Result<Vec<(String, Vec<u8>)>> {
        self.emit_dfu_mode();
        let mut out = Vec::new();
        for resp in &responses {
            let data = wire::wire_out_data(
                "dfu_control",
                resp,
                wire::GattCoordinates::r1_dfu_control_notify(),
                None,
            );
            self.emit(self.time_ms, "tx", "wire_out", data);
            out.push(("r1".to_string(), resp.clone()));
        }
        self.apply_dfu_completion(&responses)?;
        Ok(out)
    }

    /// After the last EXECUTE the bootloader activates the received application and boots it,
    /// through the same path as a firmware reset. An image with no entry point in the
    /// application region cannot boot, so the core stays in the bootloader's stand-in.
    fn apply_dfu_completion(&mut self, responses: &[Vec<u8>]) -> Result<()> {
        if !self.dfu_target.completed || self.dfu_completed {
            return Ok(());
        }
        if !responses
            .iter()
            .any(|r| r.len() >= 3 && r[1] == dfu::OP_EXECUTE && r[2] == dfu::STATUS_SUCCESS)
        {
            return Ok(());
        }
        // EXECUTE confirms the modeled transfer, before any application boot.
        self.dfu_completed = true;
        let new_version = self
            .dfu_target
            .version
            .clone()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| UNKNOWN_VERSION.to_string());
        let image = self.dfu_target.committed_firmware.clone();
        if application_entry(&image).is_none() {
            self.emit(
                self.time_ms,
                "dfu",
                "reboot",
                json!({
                    "version": new_version, "size": image.len(),
                    "bootloader_present": false, "booted": false,
                }),
            );
            return Ok(());
        }
        self.stage_application(&image, new_version.clone())?;
        // The boot clears the DFU state; the finished transfer stays on record.
        let target = self.dfu_target.clone();
        let reason = self.dfu_reason.clone();
        if let Err(error) = self.boot_keeping_history(Boot::NewProcess) {
            self.emit(
                self.time_ms,
                "dfu",
                "reboot",
                json!({
                    "version": new_version, "size": image.len(),
                    "bootloader_present": false, "booted": false,
                }),
            );
            return Err(error);
        }
        self.emit(
            self.time_ms,
            "dfu",
            "reboot",
            json!({
                "version": new_version, "size": image.len(),
                "bootloader_present": false, "booted": true,
            }),
        );
        self.dfu_version = Some(new_version.clone());
        if let Some(path) = self.stored_application_path() {
            let record = StoredApplication {
                version: new_version,
                image,
            };
            replace_file(&path, &serde_json::to_vec(&record)?)?;
        }
        self.dfu_target = target;
        self.dfu_target.reboot_pending = false;
        self.dfu_target.rebooted = true;
        self.dfu_reason = reason;
        self.dfu_completed = true;
        self.dfu_rebooted = true;
        Ok(())
    }

    fn process_dfu_raw(&mut self, data: &[u8]) -> Result<Vec<(String, Vec<u8>)>> {
        if data.is_empty() {
            return Ok(Vec::new());
        }
        let responses = if data.len() <= 6 && matches!(data[0], 1..=6) {
            self.dfu_target.handle_control(data)
        } else {
            self.dfu_target.handle_packet(data)
        };
        self.finish_dfu_responses(responses)
    }

    fn drive_firmware_buttonless(&mut self, data: &[u8]) -> Result<()> {
        self.connect_and_subscribe()?;
        if !self.buttonless_subscribed {
            self.cmd("sysbus.shim InjectSubscribe 0 0x0F10")?;
            self.buttonless_subscribed = true;
        }
        let hex = crate::util::bytes_to_hex(data);
        self.cmd(&format!("sysbus.shim InjectGattWrite 0 0x0F10 \"{hex}\""))?;
        self.pump_firmware(500, true)?;
        self.collect_logs()?;
        if self.dfu_mode != "bootloader"
            && self.firmware_dfu_evidence.iter().any(|line| {
                line.contains("Device is preparing")
                    || line.contains("Device will enter")
                    || line.contains("DFU enter")
            })
        {
            self.firmware_halted = true;
            self.enter_dfu_mode("firmware-buttonless");
        }
        Ok(())
    }

    fn send_dfu_wire(&mut self, kind: &str, data: &[u8]) -> Result<Vec<(String, Vec<u8>)>> {
        match kind {
            "buttonless" => {
                if self.dfu_mode != "bootloader" {
                    self.drive_firmware_buttonless(data)?;
                }
                self.finish_notifications_with_fallback(
                    wire::GattCoordinates::r1_dfu_buttonless_notify(),
                )
            }
            "dfu" => {
                if self.dfu_mode != "bootloader" {
                    if data == [0x01] {
                        self.drive_firmware_buttonless(data)?;
                        return self.finish_notifications_with_fallback(
                            wire::GattCoordinates::r1_dfu_buttonless_notify(),
                        );
                    }
                    if !data.is_empty() && matches!(data[0], 1..=6) && data.len() <= 6 {
                        self.enter_dfu_mode("dfu-service");
                        return self.process_dfu_raw(data);
                    }
                    return Ok(Vec::new());
                }
                self.process_dfu_raw(data)
            }
            "control" | "packet" => {
                if self.dfu_mode != "bootloader" {
                    self.enter_dfu_mode("dfu-control");
                }
                let responses = if kind == "control" {
                    self.dfu_target.handle_control(data)
                } else {
                    self.dfu_target.handle_packet(data)
                };
                self.finish_dfu_responses(responses)
            }
            _ => Ok(Vec::new()),
        }
    }

    pub fn send_wire(&mut self, channel: &str, data: &[u8]) -> Result<Vec<(String, Vec<u8>)>> {
        if self.proc.borrow().is_none() {
            return Err(EmulatorError::backend("R1 Renode monitor is not connected"));
        }
        if let Some(kind) = dfu_channel_kind(channel) {
            return self.send_dfu_wire(kind, data);
        }
        if self.firmware_halted || self.dfu_mode == "bootloader" {
            return Err(EmulatorError::backend(
                "R1 application firmware is in DFU bootloader mode; use a dfu_control/dfu_packet channel",
            ));
        }
        self.connect_and_subscribe()?;
        let hex = crate::util::bytes_to_hex(data);
        self.cmd(&format!("sysbus.shim InjectGattWrite 0 0x12 \"{hex}\""))?;
        // A reply can span several notifications, and nothing marks its last one, so the
        // firmware gets the whole window. The ring idles through most of it, which Renode
        // skips, so the window costs little host time.
        self.run_seconds(0.15)?;
        self.time_ms += 150;
        self.collect_logs()?;
        if self.security_wait_seen && !self.security_driven {
            self.security_driven = true;
            let sec_evt = sec_params_request_hex();
            self.cmd(&format!("sysbus.shim InjectRawBle \"{sec_evt}\""))?;
            self.run_seconds(0.15)?;
            self.time_ms += 150;
            self.collect_logs()?;
        }
        self.finish_notifications()
    }

    fn apply_runtime_dfu_payload(&mut self, payload: &Value) {
        if let Some(init_val) =
            first_payload(payload, &["init", "init_packet", "dat"]).and_then(payload_bytes)
        {
            self.dfu_init_expected = Some(init_val.clone());
            if self.dfu_active {
                self.dfu_target.set_expected_init(Some(init_val));
            }
        }
        if let Some(fw_val) =
            first_payload(payload, &["firmware", "app", "bin"]).and_then(payload_bytes)
        {
            self.dfu_firmware_expected = Some(fw_val.clone());
            self.dfu_version = None;
            if self.dfu_active {
                self.dfu_target
                    .set_expected_firmware(Some(fw_val), self.dfu_version.as_deref());
            }
        }
        for key in ["version", "firmware_version"] {
            if let Some(Value::String(text)) = first_payload(payload, &[key]) {
                self.dfu_version = Some(text.clone());
                if self.dfu_active {
                    self.dfu_target
                        .set_expected_firmware(self.dfu_firmware_expected.clone(), Some(text));
                }
            }
        }
    }

    pub fn inject(&mut self, kind: &str, payload: &Value) -> Result<Vec<(String, Vec<u8>)>> {
        if self.proc.borrow().is_none() {
            return Err(EmulatorError::backend("R1 Renode monitor is not connected"));
        }
        let k = kind.trim().to_ascii_lowercase().replace('-', "_");
        let p = payload.as_object().cloned().unwrap_or_default();
        let get_i = |key: &str, default: i64| {
            p.get(key)
                .and_then(|value| {
                    value
                        .as_i64()
                        .or_else(|| value.as_str().and_then(parse_number).map(|n| n as i64))
                })
                .unwrap_or(default)
        };
        let direction = p
            .get("direction")
            .or_else(|| p.get("dir"))
            .and_then(Value::as_str);
        let touch_wrapper = matches!(k.as_str(), "touch" | "gesture" | "touch_gesture");
        if touch_wrapper || resolve_touch_gesture(&k, direction).is_some() {
            let raw = if touch_wrapper {
                p.get("gesture")
                    .or_else(|| p.get("name"))
                    .or_else(|| p.get("action"))
                    .or_else(|| p.get("state"))
                    .or_else(|| p.get("type"))
                    .and_then(Value::as_str)
                    .unwrap_or("tap")
            } else {
                k.as_str()
            };
            let gesture = resolve_touch_gesture(raw, direction).ok_or_else(|| {
                EmulatorError::backend(format!(
                    "R1 executor has no touch gesture mapping for {raw:?}"
                ))
            })?;
            let coord = get_i("coord", TOUCH_CENTER as i64).clamp(0, 0xFFFF) as u16;
            let signal = get_i("signal", TOUCH_SIGNAL as i64).clamp(0, 0xFFFF) as u16;
            self.touch_play(gesture, coord, signal)?;
            return self.finish_notifications();
        }
        match k.as_str() {
            "connected" | "connect" | "bonded" => {
                self.connect_and_subscribe()?;
            }
            // The phone closed its connection. The bootloader keeps its own link.
            "phone_disconnected" => {
                if self.ble_connected && self.dfu_mode != "bootloader" {
                    return self.inject("disconnected", &json!({}));
                }
            }
            "disconnected" | "disconnect" => {
                let reason = get_i("reason", 0x13);
                self.cmd(&format!("sysbus.shim InjectDisconnected 0 {reason}"))?;
                self.ble_connected = false;
                self.buttonless_subscribed = false;
                self.security_wait_seen = false;
                self.security_driven = false;
                self.security_complete = false;
            }
            "mtu" => {
                let mtu = get_i("mtu", 247);
                self.cmd(&format!("sysbus.shim InjectMtu 0 {mtu}"))?;
            }
            "adv_timeout" => {
                self.cmd("sysbus.shim InjectAdvertisingTimeout")?;
            }
            "advance" => {
                self.advance(get_i("ms", 0))?;
                return self.finish_notifications();
            }
            "gatt_write" => {
                let handle = get_i("handle", 0);
                let raw_hex = p.get("hex").and_then(Value::as_str).unwrap_or("");
                let hex = monitor_hex_arg(raw_hex, "R1 gatt_write hex")?;
                self.cmd(&format!("sysbus.shim InjectGattWrite 0 {handle} \"{hex}\""))?;
                self.pump_firmware(150, true)?;
                self.collect_logs()?;
                return self.finish_notifications();
            }
            "ble_evt" => {
                let raw_hex = p.get("hex").and_then(Value::as_str).unwrap_or("");
                let hex = monitor_hex_arg(raw_hex, "R1 ble_evt hex")?;
                self.cmd(&format!("sysbus.shim InjectRawBle \"{hex}\""))?;
                self.pump_firmware(120, true)?;
                self.collect_logs()?;
                return self.finish_notifications();
            }
            "subscribe" => {
                let handle = get_i("handle", get_i("value_handle", 0x0013));
                self.cmd(&format!("sysbus.shim InjectSubscribe 0 {handle}"))?;
                if handle == 0x0F10 {
                    self.buttonless_subscribed = true;
                }
            }
            "init_packet" | "dfu_init" | "set_init_packet" => {
                if let Some(bytes) =
                    first_payload(payload, &["data", "init_packet", "dat", "packet", "value"])
                        .and_then(payload_bytes)
                {
                    self.dfu_init_expected = Some(bytes.clone());
                    if self.dfu_active {
                        self.dfu_target.set_expected_init(Some(bytes));
                    }
                }
                return Ok(Vec::new());
            }
            "firmware" | "dfu_firmware" | "set_firmware" | "app_firmware" => {
                if let Some(fw) =
                    first_payload(payload, &["data", "firmware", "app", "bin", "value"])
                        .and_then(payload_bytes)
                {
                    self.dfu_firmware_expected = Some(fw.clone());
                    self.dfu_version = None;
                    if let Some(version) = p.get("version").and_then(Value::as_str) {
                        self.dfu_version = Some(version.to_string());
                    }
                    if self.dfu_active {
                        self.dfu_target
                            .set_expected_firmware(Some(fw), self.dfu_version.as_deref());
                    }
                }
                return Ok(Vec::new());
            }
            "dfu_mode" | "dfu" => {
                self.apply_runtime_dfu_payload(payload);
                self.enter_dfu_mode("inject");
                return Ok(Vec::new());
            }
            "buttonless" | "dfu_buttonless" | "enter_bootloader" => {
                let bytes = first_payload(payload, &["data", "hex", "payload"])
                    .and_then(payload_bytes)
                    .unwrap_or_else(dfu::enter_bootloader_payload);
                let out = self.send_dfu_wire("buttonless", &bytes)?;
                return Ok(out);
            }
            "gh3_push" => {
                let raw_hex = p
                    .get("hex")
                    .and_then(Value::as_str)
                    .ok_or_else(|| EmulatorError::backend("gh3_push requires hex"))?;
                let hex = monitor_hex_arg(raw_hex, "R1 gh3_push hex")?;
                self.cmd(&format!("sysbus.shim Gh3PushWords \"{hex}\""))?;
            }
            "gh3_wear" => {
                let state = get_i(
                    "value",
                    if p.get("worn")
                        .map(|v| v.as_bool() == Some(false))
                        .unwrap_or(false)
                    {
                        0
                    } else {
                        1
                    },
                );
                self.cmd(&format!("sysbus.shim Gh3SetWear {state}"))?;
            }
            "gxt_temp" => {
                let milli = get_i("milli_c", get_i("value", 36500));
                self.cmd(&format!("sysbus.shim SetGxtTemperature {milli}"))?;
            }
            "set_hr" | "hr" | "heart_rate" | "set_heart_rate" => {
                let v = get_i("value", get_i("hr", get_i("bpm", 72)));
                self.cmd(&format!("sysbus.shim SetInjectedHr {v}"))?;
            }
            "set_spo2" | "spo2" | "blood_oxygen" | "set_blood_oxygen" => {
                let v = get_i("value", get_i("spo2", 96));
                self.cmd(&format!("sysbus.shim SetInjectedSpo2 {v}"))?;
            }
            "set_hrv" | "hrv" => {
                let v = get_i("value", get_i("hrv", 64));
                self.cmd(&format!("sysbus.shim SetInjectedHrv {v}"))?;
            }
            "touch_init" | "enable_touch" => {
                let on = if p.get("enable").is_some() {
                    get_i("enable", 1) != 0
                } else {
                    get_i("value", 1) != 0
                };
                self.set_touch_service(on)?;
                return self.finish_notifications();
            }
            "at" | "at_cmd" => {
                let raw_cmd = p.get("cmd").and_then(Value::as_str).unwrap_or("AT^TEMP");
                let cmd = monitor_quoted_text(raw_cmd, "R1 AT command")?;
                self.cmd(&format!("sysbus.shim InjectAt \"{cmd}\""))?;
            }
            "set_temp" | "temp" | "temperature" | "skin_temperature" => {
                let milli = if let Some(v) = p
                    .get("milli_c")
                    .or_else(|| p.get("temperature_milli_c"))
                    .and_then(Value::as_i64)
                {
                    v
                } else if let Some(v) = p.get("value_milli").and_then(Value::as_i64) {
                    v
                } else if let Some(v) = p.get("temp_c").or_else(|| p.get("temperature")) {
                    let c = v
                        .as_f64()
                        .or_else(|| v.as_i64().map(|i| i as f64))
                        .unwrap_or(36.5);
                    (c * 1000.0).round() as i64
                } else if let Some(v) = p.get("value") {
                    let c = v
                        .as_f64()
                        .or_else(|| v.as_i64().map(|i| i as f64))
                        .unwrap_or(36.5);
                    if c <= 100.0 {
                        (c * 1000.0).round() as i64
                    } else {
                        c.round() as i64
                    }
                } else {
                    36500
                };
                self.cmd(&format!("sysbus.shim SetInjectedTemp {milli}"))?;
            }
            "set_steps" | "steps" => {
                if let Some(delta) = p.get("delta").and_then(Value::as_i64) {
                    self.cmd(&format!("sysbus.shim AddInjectedSteps {delta}"))?;
                } else {
                    let value = p
                        .get("value")
                        .or_else(|| p.get("steps"))
                        .and_then(Value::as_i64)
                        .unwrap_or(0)
                        .max(0);
                    self.cmd(&format!("sysbus.shim SetInjectedSteps {value}"))?;
                }
            }
            "start_wear" | "wear_on" | "wear_start" | "startwear" | "wear" | "stop_wear"
            | "wear_off" | "wear_stop" | "stopwear" => {
                let worn = if k.starts_with("stop") || k.contains("off") {
                    false
                } else if let Some(v) = p.get("worn") {
                    v.as_bool()
                        .unwrap_or_else(|| v.as_i64().map(|i| i != 0).unwrap_or(true))
                } else if let Some(v) = p.get("value") {
                    v.as_bool()
                        .unwrap_or_else(|| v.as_i64().map(|i| i != 0).unwrap_or(true))
                } else {
                    true
                };
                self.cmd(&format!(
                    "sysbus.shim SetInjectedWear {}",
                    if worn { 1 } else { 0 }
                ))?;
            }
            "battery" | "battery_update" => {
                let percent = ["percent", "battery", "soc", "value"]
                    .into_iter()
                    .find_map(|key| p.get(key))
                    .and_then(json_i64)
                    .and_then(|percent| u8::try_from(percent).ok())
                    .filter(|percent| *percent <= 100)
                    .ok_or_else(|| {
                        EmulatorError::protocol("R1 battery requires percent from 0 to 100")
                    })?;
                self.battery.percent = Some(percent);
                if let Some(value) = p.get("charging") {
                    self.battery.charging = json_bool(value, false);
                }
                self.apply_battery()?;
                self.emit_battery();
            }
            "charging" | "charge" => {
                self.battery.charging = p
                    .get("charging")
                    .or_else(|| p.get("value"))
                    .is_none_or(|value| json_bool(value, true));
                self.apply_battery()?;
                self.emit_battery();
            }
            "sleep_start" | "start_sleep" | "sleep_session" | "sleep" | "sleep_end"
            | "end_sleep" | "stop_sleep" => {
                let end = matches!(k.as_str(), "sleep_end" | "end_sleep" | "stop_sleep")
                    || (k == "sleep"
                        && matches!(
                            p.get("action")
                                .and_then(Value::as_str)
                                .unwrap_or("start")
                                .to_ascii_lowercase()
                                .as_str(),
                            "end" | "stop" | "finish"
                        ));
                if end {
                    self.cmd("sysbus.shim InjectSleepEnd")?;
                } else {
                    self.cmd("sysbus.shim InjectSleepStart")?;
                }
            }
            _ => {
                return Err(EmulatorError::backend(format!(
                    "R1 executor has no hardware injection hook for {kind:?} in this board model"
                )));
            }
        }
        if !self.firmware_halted && self.dfu_mode != "bootloader" {
            self.run_seconds(0.03)?;
            self.time_ms += 30;
            self.collect_logs()?;
        }
        self.finish_notifications()
    }

    fn emit_battery(&mut self) {
        let RingBattery { percent, charging } = self.battery;
        self.emit(
            self.time_ms,
            "sensor",
            "battery",
            json!({"percent": percent, "charging": charging}),
        );
    }

    /// The part of `snapshot` the workbench polls, without the shim status and log dumps.
    pub fn readings(&self) -> Value {
        let mut out = self.readings.to_json();
        out["connected"] = json!(self.ble_connected);
        out["deviceName"] = json!(self.device_name);
        out["executor"] = json!({
            "backend": "renode",
            "pc": self.cmd("cpu PC").ok().and_then(|s| parse_hex_token(&s)),
            "firmware_path": posix(self.running_application_path()),
        });
        out["dfu"] = json!({
            "active": self.dfu_active,
            "completed": self.dfu_completed,
            "progress": self.dfu_target.snapshot()["progress"],
        });
        out
    }

    pub fn snapshot(&self) -> Value {
        let shim = self.shim_json();
        let pc = self
            .cmd("cpu PC")
            .ok()
            .and_then(|s| parse_hex_token(&s))
            .map(Value::from)
            .unwrap_or(Value::Null);
        let ins = self
            .cmd("cpu ExecutedInstructions")
            .ok()
            .and_then(|s| parse_number(&s))
            .map(Value::from)
            .unwrap_or(Value::Null);
        let log_tail = self
            .proc
            .borrow()
            .as_ref()
            .map(|p| p.log_all())
            .unwrap_or_default();
        let device_name = shim.get("deviceName").cloned().unwrap_or(json!(""));
        let notifications = shim.get("notifications").cloned().unwrap_or(json!([]));
        let svc_counts = shim.get("svcCounts").cloned().unwrap_or(json!({}));
        let target_snap = self.dfu_target.snapshot();
        let dfu_active = self.dfu_active || (self.dfu_target.init_validated && !self.dfu_completed);
        let target_progress = target_snap.get("progress").cloned().unwrap_or(json!(0.0));
        let version = target_snap
            .get("version")
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
            .or_else(|| self.dfu_version.clone())
            .unwrap_or_else(|| {
                if dfu_active {
                    UNKNOWN_VERSION.to_string()
                } else {
                    self.firmware_version()
                }
            });
        let firmware_entered_bootloader = self.firmware_dfu_evidence.iter().any(|line| {
            line.contains("Device is preparing")
                || line.contains("Device will enter")
                || line.contains("DFU enter")
                || line.contains("Shutdown complete")
        });
        let dfu_info = json!({
            "active": dfu_active,
            "mode": self.dfu_mode,
            "progress": if dfu_active || self.dfu_completed { target_progress } else { json!(0.0) },
            "completed": self.dfu_completed,
            "rebooted": self.dfu_rebooted,
            "version": version,
            "available": self.dfu_firmware_expected.is_some() || self.dfu_init_expected.is_some(),
            "expected_init_size": self.dfu_init_expected.as_ref().map(|v| v.len()),
            "expected_firmware_size": self.dfu_firmware_expected.as_ref().map(|v| v.len()),
            "reason": self.dfu_reason,
            "firmware_entered_bootloader": firmware_entered_bootloader,
            "firmware_evidence": self.firmware_dfu_evidence,
            "bootloader_present": false,
            "bootloader_model": "modeled FE59/control+packet (shipped package has no bootloader image)",
            "target": target_snap,
        });
        let mut out = json!({
            "device": "r1",
            "executes_firmware": true,
            "time_ms": self.time_ms,
            "executor": {
                "backend": "renode",
                "pc": pc,
                "executed_instructions": ins,
                "shim": shim,
                "firmware_path": posix(self.running_application_path()),
                "init_packet_path": if self.dfu_application.is_none() { self.dat_path.as_ref().map(|p| posix(p)) } else { None },
                "renode_log_tail": tail_chars(&log_tail, 4000),
            },
            "connected": self.ble_connected,
            "deviceName": device_name,
            "notifications": notifications,
            "svcCounts": svc_counts,
            "security": {
                "complete": self.security_complete,
                "params_reply_calls": svc_counts.get("0x7F").cloned().unwrap_or(json!(0)),
                "sec_info_reply_calls": svc_counts.get("0x86").cloned().unwrap_or(json!(0)),
            },
            "dfu": dfu_info,
            "firmware": {
                "version": self.firmware_version(),
            },
        });
        if let (Some(out), Value::Object(readings)) = (out.as_object_mut(), self.readings.to_json())
        {
            out.extend(readings);
        }
        out
    }

    pub fn status(&self) -> Value {
        let running = self
            .proc
            .borrow_mut()
            .as_mut()
            .map(|p| p.is_running())
            .unwrap_or(false);
        json!({
            "device": "r1",
            "running": running,
            "time_ms": self.time_ms,
            "backend": "renode",
            "executes_firmware": true,
            "firmware": posix(self.running_application_path()),
            "dfu_mode": self.dfu_mode,
            "dfu_active": self.dfu_active,
        })
    }

    pub fn diagnostic_canvas(&self) -> LensCanvas {
        let mut canvas = LensCanvas::default();
        canvas.clear(0);
        canvas.draw_text(
            14,
            14,
            "EVEN R1 - EXECUTOR STATUS (DIAGNOSTIC)",
            15,
            2,
            None,
        );
        let snap = self.snapshot();
        let pc = snap["executor"]["pc"]
            .as_u64()
            .map(|v| format!("0x{v:x}"))
            .unwrap_or_else(|| "-".into());
        canvas.draw_text(14, 42, &format!("PC {pc}"), 12, 1, None);
        let name = snap["deviceName"].as_str().unwrap_or("-");
        let svc_len = snap["svcCounts"].as_object().map(|o| o.len()).unwrap_or(0);
        canvas.draw_text(14, 58, &format!("name {name}  svc {svc_len}"), 12, 1, None);
        canvas
    }

    pub fn frame_png(&self, scale: usize) -> Result<Vec<u8>> {
        self.diagnostic_canvas().to_png_default(scale.max(1))
    }

    pub fn frame_4bpp(&self) -> Result<Vec<u8>> {
        Ok(self.diagnostic_canvas().to_4bpp())
    }

    pub fn drain_events(&mut self) -> Vec<DeviceEvent> {
        self.emit_dfu_mode();
        std::mem::take(&mut self.events)
    }

    pub fn list_files(&self) -> Vec<String> {
        let mut out = Vec::new();
        for name in ["flash.bin", "r1.log"] {
            if self.run_dir.join(name).is_file() {
                out.push(format!("r1/{name}"));
            }
        }
        out
    }

    pub fn get_file(&self, path: &str) -> Option<Vec<u8>> {
        let prefix = path.strip_prefix("r1/")?;
        if prefix.contains('/') || prefix.contains('\\') || prefix.contains("..") {
            return None;
        }
        std::fs::read(self.run_dir.join(prefix)).ok()
    }
}

/// The payload keys `R1ExecutorAdapter::inject` reads for `kind`, or `None` for a kind it does
/// not take. `inject` ignores other keys, so a test scenario checks its payloads against this.
pub(super) fn payload_keys(kind: &str) -> Option<&'static [&'static str]> {
    Some(match kind {
        "touch" | "gesture" | "touch_gesture" => &[
            "gesture", "name", "action", "state", "type", "direction", "dir", "coord", "signal",
        ],
        _ if resolve_touch_gesture(kind, None).is_some() => {
            &["direction", "dir", "coord", "signal"]
        }
        "connected" | "connect" | "bonded" | "phone_disconnected" | "adv_timeout" => &[],
        "disconnected" | "disconnect" => &["reason"],
        "mtu" => &["mtu"],
        "advance" => &["ms"],
        "gatt_write" => &["handle", "hex"],
        "ble_evt" | "gh3_push" => &["hex"],
        "subscribe" => &["handle", "value_handle"],
        "init_packet" | "dfu_init" | "set_init_packet" => {
            &["data", "init_packet", "dat", "packet", "value"]
        }
        "firmware" | "dfu_firmware" | "set_firmware" | "app_firmware" => {
            &["data", "firmware", "app", "bin", "value", "version"]
        }
        "dfu_mode" | "dfu" => &[
            "init", "init_packet", "dat", "firmware", "app", "bin", "version", "firmware_version",
        ],
        "buttonless" | "dfu_buttonless" | "enter_bootloader" => &["data", "hex", "payload"],
        "gh3_wear" => &["value", "worn"],
        "gxt_temp" => &["milli_c", "value"],
        "set_hr" | "hr" | "heart_rate" | "set_heart_rate" => &["value", "hr", "bpm"],
        "set_spo2" | "spo2" | "blood_oxygen" | "set_blood_oxygen" => &["value", "spo2"],
        "set_hrv" | "hrv" => &["value", "hrv"],
        "touch_init" | "enable_touch" => &["enable", "value"],
        "at" | "at_cmd" => &["cmd"],
        "set_temp" | "temp" | "temperature" | "skin_temperature" => &[
            "milli_c", "temperature_milli_c", "value_milli", "temp_c", "temperature", "value",
        ],
        "set_steps" | "steps" => &["delta", "value", "steps"],
        "start_wear" | "wear_on" | "wear_start" | "startwear" | "wear" | "stop_wear"
        | "wear_off" | "wear_stop" | "stopwear" => &["worn", "value"],
        "battery" | "battery_update" => &["percent", "battery", "soc", "value", "charging"],
        "charging" | "charge" => &["charging", "value"],
        "sleep" => &["action"],
        "sleep_start" | "start_sleep" | "sleep_session" | "sleep_end" | "end_sleep"
        | "stop_sleep" => &[],
        _ => return None,
    })
}

impl Drop for R1ExecutorAdapter {
    fn drop(&mut self) {
        self.stop();
    }
}

// Keep config referenced for parity with the Python adapter.
#[allow(dead_code)]
fn _config_ref(a: &R1ExecutorAdapter) -> &EmulatorConfig {
    &a.config
}
