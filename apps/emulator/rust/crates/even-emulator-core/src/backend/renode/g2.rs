//! Even G2 Renode executor adapter and runner (Apollo510B board model).

use super::monitor::parse_hex_token;
use super::process::RenodeProcess;
use super::readings::OtaTransfer;
use super::tail_chars;
use crate::backend::{BootProgress, BootStage, DeviceLogs, FrameSeq};
use crate::config::EmulatorConfig;
use crate::errors::{EmulatorError, Result};
use crate::g2::case::{CasePoll, CasePower};
use crate::g2::{DEFAULT_MIC_GAIN, apply_microphone_gain, microphone_gain};
use crate::render::LensCanvas;
use crate::state::DeviceEvent;
use crate::util::{json_bool, json_i64};
use crate::wire;
use serde_json::{Map, Value, json};
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const MSPI_BASE: u64 = 0x4006_0000;
const GPIO_INPUT_BASE: u64 = 0x4001_0800;
const NEMA_BASE: u64 = 0x4009_0000;
const IOM_BASE: u64 = 0x4005_0000;
const IOM_HOOK_DEV: u64 = 0xE00;
const IOM_HOOK_REG: u64 = 0xE04;
const IOM_HOOK_VAL: u64 = 0xE08;
const IOM_HOOK_READ: u64 = 0xE0C;
const IMU_IOM: u32 = 4;
const IMU_ADDR: u8 = 0x69;
const ALS_IOM: u32 = 2;
const ALS_ADDR: u8 = 0x45;
const TOUCH_IOM: u32 = 5;
const GLASSES_WORN_REPORT: [u8; 16] = {
    let mut report = [0; 16];
    report[0] = 2;
    report
};
const TOUCH_REPORT_WORD_OFF: u64 = 0xE20;
const TOUCH_REPORT_COMMIT_OFF: u64 = 0xE30;
const BLE_CONN_HANDLE: u16 = 0x0040;

// Phone address reported in the synthetic LE Connection Complete and G2's own public address
// from the modeled LE Read BD_ADDR command complete (both in HCI least-significant-octet-first
// order). Legacy SMP confirm values bind both addresses.
const BLE_PHONE_ADDR: [u8; 6] = [0x11, 0x22, 0x33, 0x44, 0x55, 0x66];
const BLE_G2_ADDR: [u8; 6] = [0x66, 0x55, 0x44, 0x33, 0x22, 0x11];
const BLE_PHONE_ADDR_TYPE: u8 = 0x00;
const BLE_G2_ADDR_TYPE: u8 = 0x00;
const BLE_ATT_MTU: u16 = 247;
// G2 phone wire: GATT service 5450 (profile_eus), characteristic 5401 value write handle
// 0x0842 feeds the firmware AA transport; notifications for 5402 arrive on handle 0x0844 after
// writing its CCCD (0x0845) to 0x0001.
const BLE_EUS_WRITE_HANDLE: u16 = 0x0842;
const BLE_EUS_NOTIFY_HANDLE: u16 = 0x0844;
const BLE_EUS_NOTIFY_CCCD_HANDLE: u16 = 0x0845;
// G2 2.5.0.14 characteristic declaration for 6450/6402 names value handle 0x0864.
const BLE_LEFT_MIC_HANDLE: u16 = 0x0864;
const BLE_LEFT_MIC_CCCD_HANDLE: u16 = 0x0865;
const BLE_OTA_WRITE_HANDLE: u16 = 0x0822;
// Service 7450 carries file traffic: writes on 7401, and replies to file commands on 7402.
const BLE_FILE_WRITE_HANDLE: u16 = 0x0882;
const BLE_FILE_NOTIFY_HANDLE: u16 = 0x0884;
const BLE_FILE_NOTIFY_CCCD_HANDLE: u16 = 0x0885;
const BLE_OTA_NOTIFY_HANDLE: u16 = 0x0824;
const BLE_OTA_NOTIFY_CCCD_HANDLE: u16 = 0x0825;
const CODEC_UART: usize = 3;
const UART3_BASE: u64 = 0x4003_C000;
const UART_BASES: [u64; 4] = [0x4003_9000, 0x4003_A000, 0x4003_B000, 0x4003_C000];
// GX8002 keyword hook in G2Uart: one write records a detection of the given LVP keyword event
// id, which the next VoiceEventQuery reports. GPIO29 is the codec's active-low interrupt.
const CODEC_KEYWORD_HOOK: u64 = 0xF0C;
const CODEC_INT_PIN: u32 = 29;
// LVP keyword table in firmware/codec.bin (2.5.0.14): hey_even event 100, hi_even event 101.
const HEY_EVEN_EVENT: u32 = 100;
const HI_EVEN_EVENT: u32 = 101;
const I2S0_BASE: u64 = 0x4020_8000;
const PDM0_BASE: u64 = 0x4020_1000;
// Emulator-only audio PCM hooks (same offsets in G2I2s and G2Pdm).
const AUDIO_HOOK_DATA: u64 = 0xF00;
const AUDIO_HOOK_CTRL: u64 = 0xF04;
const AUDIO_HOOK_INJECTED: u64 = 0xF08;
const AUDIO_HOOK_COMPLETIONS: u64 = 0xF0C;
const AUDIO_HOOK_BYTES_WRITTEN: u64 = 0xF10;
const AUDIO_HOOK_QUEUED: u64 = 0xF14;
const AUDIO_HOOK_FORMAT: u64 = 0xF18;
const AUDIO_HOOK_ACTIVE: u64 = 0xF1C;
const AUDIO_HOOK_ACTIVE_ADDR: u64 = 0xF20;
const AUDIO_HOOK_ACTIVE_COUNT: u64 = 0xF24;
// Firmware G2 2.5.0.14 audio diagnostics (main.bin base 0x438000, RAM 0x20000000+).
const FW_MIC_MONO_BUF: u64 = 0x2035_B788;
const FW_MIC_PACKET_SEQ: u64 = 0x2007_8D6C;
const ROM_STUB: &[u8] = &[
    0xdd, 0xf8, 0x00, 0xc0, 0x40, 0x20, 0x00, 0x04, 0x00, 0xeb, 0x83, 0x00, 0x05, 0xe0, 0x52, 0xf8,
    0x04, 0x3b, 0x40, 0xf8, 0x04, 0x3b, 0xac, 0xf1, 0x01, 0x0c, 0xbc, 0xf1, 0x00, 0x0f, 0xf6, 0xd1,
    0x00, 0x20, 0x70, 0x47,
];
const ROM_SIZE: usize = 0x20000;
const ROM_STUB_OFFSET: usize = 0xff20;
const NOR_SIZE: u64 = 32 * 1024 * 1024;
const KNOWN_MAIN_SHA256: &str = "5cb266685333d6dd69f0ca7c5c60b1a8592fe346a3ee8918e1335b8006e79904";

fn posix(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn ensure_nor_image(path: &Path, main: &Path) -> Result<()> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    if file.metadata()?.len() != NOR_SIZE {
        file.set_len(0)?;
        let chunk = vec![0xffu8; 1 << 20];
        for _ in 0..(NOR_SIZE as usize / chunk.len()) {
            file.write_all(&chunk)?;
        }
    }
    if crate::firmware::sha256_hex(&std::fs::read(main)?) == KNOWN_MAIN_SHA256 {
        install_cjk_fonts(&mut file)?;
    }
    Ok(())
}

fn install_cjk_fonts(file: &mut std::fs::File) -> Result<()> {
    use std::io::Write;
    let mut font = Vec::new();
    let compressed = include_bytes!("../../../fonts/lens-cjk.gz");
    flate2::read::GzDecoder::new(&compressed[..]).read_to_end(&mut font)?;
    let mut existing = vec![0; font.len()];
    // Only exact v1.0 images with erased expansion space are eligible for replacement.
    const OLD_LEN: usize = 3_261_400;
    for (slot, previous) in [
        (
            0x100000,
            "d40f68f50ec944e7fd378676d1eb96c3bceb1b155b28d0b546dd24ddca82270e",
        ),
        (
            0x700000,
            "a7bb9334249609d0d9066cd5e7198581795bf8d23056eb62520c8ef107d1b9d6",
        ),
    ] {
        file.seek(SeekFrom::Start(slot))?;
        file.read_exact(&mut existing)?;
        if existing[OLD_LEN..].iter().any(|&byte| byte != 0xff)
            || (existing[..OLD_LEN].iter().any(|&byte| byte != 0xff)
                && crate::firmware::sha256_hex(&existing[..OLD_LEN]) != previous)
        {
            continue;
        }
        if slot == 0x700000 {
            // Relocate the descriptor, bitmap, glyph table and character maps for slot two.
            for offset in [0x34, 0x40, 0x44, 0x48] {
                let ptr = &mut font[offset..offset + 4];
                let address = u32::from_le_bytes(ptr.try_into().unwrap());
                ptr.copy_from_slice(&(address + 0x600000).to_le_bytes());
            }
        }
        file.seek(SeekFrom::Start(slot))?;
        file.write_all(&font)?;
    }
    Ok(())
}

fn ensure_rom_image(path: &Path) -> Result<()> {
    let mut data = vec![0u8; ROM_SIZE];
    data[ROM_STUB_OFFSET..ROM_STUB_OFFSET + ROM_STUB.len()].copy_from_slice(ROM_STUB);
    std::fs::write(path, data)?;
    Ok(())
}

/// Extract the Apollo main image from an EVENOTA bundle into runtime storage.
pub fn extract_main_from_bundle(bundle_path: &Path, out_path: &Path) -> Result<PathBuf> {
    let data = std::fs::read(bundle_path)?;
    let main = crate::g2::ota::extract_main_from_bundle(&data)?;
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(out_path, &main)?;
    Ok(out_path.to_path_buf())
}

const G2_CAPTURE_FILES: [&str; 13] = [
    "uart1.txt",
    "uart2.bin",
    "uart3.bin",
    "nema_capture.log",
    "nema_cmdlists.bin",
    "mspi.log",
    "fb_a4.bin",
    "drawbuf_l8.bin",
    "fb_panel.bin",
    "em9305_capture.log",
    "i2c_hook.log",
    "touch_capture.log",
    "nema_trace.log",
];

fn remove_if_exists(path: &std::path::Path) {
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
}

fn clear_capture_files(dir: &std::path::Path) {
    for name in G2_CAPTURE_FILES {
        remove_if_exists(&dir.join(name));
    }
}

pub struct G2Runner {
    pub renode: PathBuf,
    pub main: PathBuf,
    pub out_dir: PathBuf,
    pub delay_patch: bool,
    pub rtc_start: u32,
    pub mips: u32,
    pub boot_script: PathBuf,
    pub proc: RefCell<Option<RenodeProcess>>,
    // GPIO156 strap for linked firmware. None retains the single-board peer model.
    left_lens: Option<bool>,
    virtual_time: f64,
    wall_start: Option<Instant>,
}

impl G2Runner {
    pub fn new(
        main: PathBuf,
        renode: PathBuf,
        out_dir: PathBuf,
        delay_patch: bool,
        boot_script: PathBuf,
    ) -> Self {
        Self {
            renode,
            main,
            out_dir,
            delay_patch,
            rtc_start: 789004800,
            mips: 200,
            boot_script,
            proc: RefCell::new(None),
            left_lens: None,
            virtual_time: 0.0,
            wall_start: None,
        }
    }

    fn run_script(&self) -> Result<String> {
        let mut vectors = [0u8; 8];
        let mut image = std::fs::File::open(&self.main)?;
        image.read_exact(&mut vectors)?;
        let sp = u32::from_le_bytes(vectors[..4].try_into().unwrap());
        let reset = u32::from_le_bytes(vectors[4..].try_into().unwrap());
        let pc = reset & !1;
        if sp >> 24 != 0x20
            || reset & 1 == 0
            || !(APP_BASE..APP_BASE + image.metadata()?.len()).contains(&u64::from(pc))
        {
            return Err(EmulatorError::protocol(
                "Invalid G2 application vector table",
            ));
        }
        let mut lines = vec![
            "# generated by even-emulator Rust Renode backend".to_string(),
            format!("$fw_main = \"{}\"", posix(&self.main)),
            format!(
                "$nor_image = \"{}\"",
                posix(&self.out_dir.join("nor_ff.bin"))
            ),
            format!("$rom_image = \"{}\"", posix(&self.out_dir.join("rom.bin"))),
            format!("$rtc_start = {}", self.rtc_start),
            format!("$mips = {}", self.mips),
            format!("$initial_sp = {sp:#x}"),
            format!("$reset_pc = {pc:#x}"),
        ];
        lines.push(format!("include @{}", posix(&self.boot_script)));
        if let Some(left) = self.left_lens {
            lines.push(format!(
                "sysbus WriteDoubleWord 0x40010810 {}",
                if left { 1 << 28 } else { 0 }
            ));
            lines.push("sysbus WriteDoubleWord 0x40039F14 1".to_string());
        }
        // Only 2.5.0.14 has the delay routines at these addresses.
        if self.delay_patch
            && crate::firmware::sha256_hex(&std::fs::read(&self.main)?) == KNOWN_MAIN_SHA256
        {
            lines.push("sysbus WriteDoubleWord 0x497598 0x47704770".to_string());
            // am_hal_stimer_compare_delta_set (0x4A44D8) spins reading STTMR until it is two
            // counts (61 us) past the previous compare against a silicon hazard the model does
            // not have. The routine computes the compare from its entry count either way, so
            // NOPing the two loop branches keeps the compare time. Test-only, with the delay
            // patch above.
            lines.push("sysbus WriteWord 0x4A44FE 0xBF00".to_string());
            lines.push("sysbus WriteWord 0x4A4508 0xBF00".to_string());
        }
        Ok(lines.join("\n") + "\n")
    }

    pub fn start(&mut self) -> Result<()> {
        std::fs::create_dir_all(&self.out_dir)?;
        clear_capture_files(&self.out_dir);
        remove_if_exists(&self.out_dir.join("renode.log"));
        ensure_nor_image(&self.out_dir.join("nor_ff.bin"), &self.main)?;
        ensure_rom_image(&self.out_dir.join("rom.bin"))?;
        let script = self.run_script()?;
        let env = vec![("G2_CAPTURE_OUT".to_string(), posix(&self.out_dir))];
        let mut proc = RenodeProcess::new(&self.renode, &script, &self.out_dir, &env, "g2")?;
        proc.start(&env, Duration::from_secs(45))?;
        proc.save_snapshot(&self.boot_snapshot())?;
        *self.proc.borrow_mut() = Some(proc);
        self.wall_start = Some(Instant::now());
        self.virtual_time = 0.0;
        Ok(())
    }

    pub fn is_running(&self) -> bool {
        self.proc
            .borrow_mut()
            .as_mut()
            .map(|p| p.is_running())
            .unwrap_or(false)
    }

    /// Whether `start` has launched Renode and `close` has not ended it. Says nothing about
    /// whether it still answers.
    fn is_launched(&self) -> bool {
        self.proc.borrow().is_some()
    }

    /// The emulation as the boot script left it, before any firmware ran.
    fn boot_snapshot(&self) -> PathBuf {
        self.out_dir.join("boot.save")
    }

    /// Returns the running Renode process to the state `start` left it in: memory, NOR,
    /// peripherals and virtual time as a new process has them, with new capture files.
    pub fn restore_boot_snapshot(&mut self) -> Result<()> {
        let snapshot = self.boot_snapshot();
        {
            let mut guard = self.proc.borrow_mut();
            let proc = guard
                .as_mut()
                .ok_or_else(|| EmulatorError::backend("G2 Renode monitor is not connected"))?;
            proc.load_snapshot(&snapshot, "g2")?;
        }
        clear_capture_files(&self.out_dir);
        self.wall_start = Some(Instant::now());
        self.virtual_time = 0.0;
        Ok(())
    }

    pub fn close(&mut self) {
        if let Some(mut proc) = self.proc.borrow_mut().take() {
            proc.stop();
        }
    }

    pub fn cmd(&self, command: &str, timeout: Option<Duration>) -> Result<String> {
        let mut guard = self.proc.borrow_mut();
        let proc = guard
            .as_mut()
            .ok_or_else(|| EmulatorError::backend("G2 Renode process is not running"))?;
        proc.cmd(command, timeout)
    }

    pub fn read_u32(&self, addr: u64) -> Result<u32> {
        let mut guard = self.proc.borrow_mut();
        let proc = guard
            .as_mut()
            .ok_or_else(|| EmulatorError::backend("G2 Renode process is not running"))?;
        proc.read_u32(addr)
    }

    pub fn write_u32(&self, addr: u64, value: u32) -> Result<()> {
        let mut guard = self.proc.borrow_mut();
        let proc = guard
            .as_mut()
            .ok_or_else(|| EmulatorError::backend("G2 Renode process is not running"))?;
        proc.write_u32(addr, value)
    }

    /// Virtual time of this runner. `RunFor` advances the paused machine by exactly the
    /// requested step, so tracking it avoids a monitor read on every slice.
    pub fn virtual_ms(&self) -> f64 {
        self.virtual_time * 1000.0
    }

    pub fn run_for(&mut self, seconds: f64) -> Result<()> {
        let step: f64 = 0.05;
        let mut remaining = seconds;
        while remaining > 1e-9 {
            let dt = step.min(remaining);
            self.cmd(
                &format!("emulation RunFor \"00:00:{dt:.6}\""),
                Some(Duration::from_secs(180)),
            )?;
            self.virtual_time += dt;
            remaining -= dt;
        }
        Ok(())
    }

    pub fn inject_uart(&mut self, index: usize, data: &[u8]) -> Result<()> {
        let base = *UART_BASES
            .get(index)
            .ok_or_else(|| EmulatorError::other(format!("invalid UART index {index}")))?;
        for b in data {
            self.write_u32(base + 0xFF0, u32::from(*b))?;
        }
        Ok(())
    }

    pub fn shell(&mut self, line: &str) -> Result<()> {
        let mut data = line.trim_end_matches(['\r', '\n']).as_bytes().to_vec();
        data.push(b'\r');
        self.inject_uart(1, &data)
    }

    pub fn set_pin_input(&mut self, pin: u32, high: bool) -> Result<()> {
        let bank = pin / 32;
        if bank >= 7 {
            return Err(EmulatorError::other("GPIO bank must be 0..6"));
        }
        let bit = pin % 32;
        let cur = self.read_u32(GPIO_INPUT_BASE + bank as u64 * 4)?;
        let next = if high {
            cur | (1u32 << bit)
        } else {
            cur & !(1u32 << bit)
        };
        self.write_u32(GPIO_INPUT_BASE + bank as u64 * 4, next)
    }

    pub fn set_gpio_input_bank(&mut self, bank: u32, bits: u32) -> Result<()> {
        if bank >= 7 {
            return Err(EmulatorError::other("GPIO bank must be 0..6"));
        }
        self.write_u32(GPIO_INPUT_BASE + bank as u64 * 4, bits)
    }

    /// Write a register in a modelled I2C device through the G2Iom emulator-only hook
    /// (per-IOM registers 0xE00..0xE0C) and return the device's readback value.
    pub fn i2c_hook_write(&mut self, iom: u32, dev: u8, reg: u32, value: u32) -> Result<u32> {
        if iom > 7 {
            return Err(EmulatorError::other("IOM index must be 0..7"));
        }
        let base = IOM_BASE + iom as u64 * 0x1000;
        self.write_u32(base + IOM_HOOK_DEV, dev as u32)?;
        self.write_u32(base + IOM_HOOK_REG, reg)?;
        self.write_u32(base + IOM_HOOK_VAL, value)?;
        self.read_u32(base + IOM_HOOK_READ)
    }

    pub fn i2c_hook_read(&mut self, iom: u32, dev: u8, reg: u32) -> Result<u32> {
        if iom > 7 {
            return Err(EmulatorError::other("IOM index must be 0..7"));
        }
        let base = IOM_BASE + iom as u64 * 0x1000;
        self.write_u32(base + IOM_HOOK_DEV, dev as u32)?;
        self.write_u32(base + IOM_HOOK_REG, reg)?;
        self.read_u32(base + IOM_HOOK_READ)
    }

    /// Inject a register value into the modelled ICM-45608 IMU (IOM4 address 0x69).
    pub fn write_imu_reg(&mut self, reg: u32, value: u32) -> Result<u32> {
        self.i2c_hook_write(IMU_IOM, IMU_ADDR, reg, value)
    }

    /// Inject a register value into the modelled OPT3007 ALS (IOM2 address 0x45).
    pub fn write_als_reg(&mut self, reg: u32, value: u32) -> Result<u32> {
        self.i2c_hook_write(ALS_IOM, ALS_ADDR, reg, value)
    }

    /// Inject raw bytes into the GX8002 codec UART3 RX FIFO (BUXX boundary).
    pub fn inject_codec(&mut self, data: &[u8]) -> Result<()> {
        self.inject_uart(CODEC_UART, data)
    }

    /// Stand in for the GX8002 keyword engine: record a detection of `event_id` in the codec
    /// model, then pulse the codec interrupt so the firmware queries it over UART3. Returns the
    /// codec's wake count after the detection.
    pub fn codec_keyword(&mut self, event_id: u32) -> Result<u32> {
        self.write_u32(UART3_BASE + CODEC_KEYWORD_HOOK, event_id)?;
        self.set_pin_input(CODEC_INT_PIN, false)?;
        self.run_for(0.005)?;
        self.set_pin_input(CODEC_INT_PIN, true)?;
        Ok(self.read_u32(UART3_BASE + CODEC_KEYWORD_HOOK)? & 0xFF)
    }

    /// Deliver a controller-to-host HCI packet through the firmware's modeled EM9305 transport.
    pub fn hci_inject(&self, packet: &[u8]) -> Result<()> {
        if packet.is_empty() || packet.len() > 256 {
            return Err(EmulatorError::protocol(
                "G2 HCI inject packet length must be 1..=256 bytes",
            ));
        }
        self.cmd(
            &format!(
                "sysbus.iom InjectHci \"{}\"",
                crate::util::bytes_to_hex(packet)
            ),
            None,
        )?;
        Ok(())
    }

    pub fn em9305_capture(&self) -> String {
        self.read_text("em9305_capture.log")
    }

    /// Queue a 16-byte CY8C4046 touch report in G2Iom (IOM5 addr 0x0C) and assert its active-low
    /// interrupt on GPIO27. Firmware reads it from register 3 through the real CY8C4046 path.
    pub fn enqueue_touch_report(&mut self, report: &[u8; 16]) -> Result<()> {
        let base = IOM_BASE + TOUCH_IOM as u64 * 0x1000;
        for (i, chunk) in report.chunks(4).enumerate() {
            let mut v: u32 = 0;
            for (j, b) in chunk.iter().enumerate() {
                v |= (*b as u32) << (8 * j);
            }
            self.write_u32(base + TOUCH_REPORT_WORD_OFF + i as u64 * 4, v)?;
        }
        self.write_u32(base + TOUCH_REPORT_COMMIT_OFF, 1)
    }

    /// Nema ring kicks so far. Every firmware draw goes through a kick, so an unchanged
    /// count means an unchanged framebuffer.
    pub fn nema_kicks(&self) -> Result<u32> {
        self.read_u32(NEMA_BASE + 0xFF4)
    }

    pub fn display_dump(&self) -> Result<()> {
        self.write_u32(NEMA_BASE + 0xFF0, 1)
    }

    fn read_text(&self, name: &str) -> String {
        std::fs::read_to_string(self.out_dir.join(name)).unwrap_or_default()
    }

    /// The last `bytes` of a growing capture file, without reading the rest.
    fn read_tail(&self, name: &str, bytes: u64) -> String {
        let read = || -> std::io::Result<Vec<u8>> {
            let mut file = std::fs::File::open(self.out_dir.join(name))?;
            let start = file.metadata()?.len().saturating_sub(bytes);
            file.seek(SeekFrom::Start(start))?;
            let mut tail = Vec::new();
            file.read_to_end(&mut tail)?;
            Ok(tail)
        };
        String::from_utf8_lossy(&read().unwrap_or_default()).into_owned()
    }

    fn read_status_words(&self, addresses: impl Iterator<Item = u64>) -> HashMap<u64, u32> {
        let addresses: Vec<_> = addresses.collect();
        let command = addresses
            .iter()
            .map(|addr| format!("sysbus ReadDoubleWord 0x{addr:x}"))
            .collect::<Vec<_>>()
            .join("; ");
        if let Ok(output) = self.cmd(&command, None) {
            let values = output
                .lines()
                .map(|line| u32::from_str_radix(line.trim().strip_prefix("0x")?, 16).ok())
                .collect::<Option<Vec<_>>>();
            if let Some(values) = values
                && values.len() == addresses.len()
            {
                return addresses.into_iter().zip(values).collect();
            }
        }
        // Recover individual values if the monitor reports an error in the batch.
        addresses
            .into_iter()
            .filter_map(|addr| self.read_u32(addr).ok().map(|value| (addr, value)))
            .collect()
    }

    pub fn peek_status(&self) -> Value {
        let uart1 = self.read_text("uart1.txt");
        let cap = self.read_text("em9305_capture.log");
        let fault = parse_fault(&uart1);
        let mut threads = Vec::new();
        for line in uart1.lines() {
            let t = line.trim();
            if let Some(rest) = t.strip_prefix("Thread ") {
                let parts: Vec<&str> = rest.split_whitespace().collect();
                if parts.len() >= 8
                    && let (Ok(id), Ok(prio), Ok(stack_size), Ok(min_free)) = (
                        parts[0].parse::<u32>(),
                        parts[3].parse::<u32>(),
                        parts[5].parse::<u32>(),
                        parts[6].parse::<u32>(),
                    )
                {
                    threads.push(json!({
                        "id": id,
                        "name": parts[1],
                        "state": parts[2],
                        "prio": prio,
                        "stack": parts[4],
                        "stack_size": stack_size,
                        "min_free": min_free,
                    }));
                }
            }
        }
        let vms_pre = self.virtual_ms();
        let i2s_regs = [
            ("datacfg", 0x040u64),
            ("iocfg", 0x044),
            ("ctl", 0x048),
            ("dmacfg", 0x200),
            ("rxdmatotcnt", 0x204),
            ("rxdmaaddr", 0x208),
            ("rxdmastat", 0x20C),
            ("dmaennextctrl", 0x21C),
            ("rxdmatotcntnext", 0x220),
            ("rxdmaaddrnext", 0x224),
            ("inten", 0x300),
            ("intstat", 0x304),
        ];
        let i2s_hooks = [
            ("injected_bytes", AUDIO_HOOK_INJECTED),
            ("completions", AUDIO_HOOK_COMPLETIONS),
            ("bytes_written", AUDIO_HOOK_BYTES_WRITTEN),
            ("queued_bytes", AUDIO_HOOK_QUEUED),
            ("format", AUDIO_HOOK_FORMAT),
            ("active", AUDIO_HOOK_ACTIVE),
            ("active_addr", AUDIO_HOOK_ACTIVE_ADDR),
            ("active_count", AUDIO_HOOK_ACTIVE_COUNT),
        ];
        let pdm_regs = [
            ("ctrl", 0x000u64),
            ("inten", 0x100),
            ("intstat", 0x104),
            ("dmacfg", 0x148),
            ("dmatargaddr", 0x154),
            ("dmastat", 0x158),
            ("dmatargaddrnext", 0x160),
            ("dmatotcountnext", 0x164),
            ("dmaennextctrl", 0x168),
            ("dmatotcount", 0x250),
        ];
        let pdm_hooks = [
            ("injected_bytes", AUDIO_HOOK_INJECTED),
            ("completions", AUDIO_HOOK_COMPLETIONS),
            ("bytes_written", AUDIO_HOOK_BYTES_WRITTEN),
            ("queued_bytes", AUDIO_HOOK_QUEUED),
            ("format", AUDIO_HOOK_FORMAT),
            ("active", AUDIO_HOOK_ACTIVE),
            ("active_addr", AUDIO_HOOK_ACTIVE_ADDR),
            ("active_count", AUDIO_HOOK_ACTIVE_COUNT),
        ];
        let mspi_regs = [
            ("starts", 0xF00u64),
            ("rx_words", 0xF04),
            ("tx_bytes", 0xF08),
            ("irq_raises", 0xF0C),
            ("last_instr", 0xF24),
            ("last_addr", 0xF28),
            ("last_ctrl", 0xF2C),
            ("last_rx_len", 0xF30),
            ("writes", 0xF34),
            ("erases", 0xF38),
            ("reads", 0xF3C),
        ];
        let addresses = [
            (I2S0_BASE, i2s_regs.as_slice()),
            (I2S0_BASE, i2s_hooks.as_slice()),
            (PDM0_BASE, pdm_regs.as_slice()),
            (PDM0_BASE, pdm_hooks.as_slice()),
            (MSPI_BASE, mspi_regs.as_slice()),
        ]
        .into_iter()
        .flat_map(|(base, regs)| regs.iter().map(move |&(_, off)| base + off))
        .chain([UART3_BASE + 0xF00, UART3_BASE + 0xF04, UART3_BASE + 0xF08])
        .chain((0..4).map(|i| FW_MIC_MONO_BUF + i * 4))
        .chain([FW_MIC_PACKET_SEQ, NEMA_BASE + 0xFF4, NEMA_BASE + 0xFF8]);
        let words = self.read_status_words(addresses);
        let read_audio = |base, off| words.get(&(base + off)).copied().unwrap_or(0);
        let mut audio_i2s_regs = Map::new();
        for (k, off) in i2s_regs {
            audio_i2s_regs.insert(
                k.into(),
                json!(format!("0x{:08x}", read_audio(I2S0_BASE, off))),
            );
        }
        let mut audio_i2s_hooks = Map::new();
        for (k, off) in i2s_hooks {
            audio_i2s_hooks.insert(k.into(), json!(read_audio(I2S0_BASE, off)));
        }
        let mut audio_pdm_regs = Map::new();
        for (k, off) in pdm_regs {
            audio_pdm_regs.insert(
                k.into(),
                json!(format!("0x{:08x}", read_audio(PDM0_BASE, off))),
            );
        }
        let mut audio_pdm_hooks = Map::new();
        for (k, off) in pdm_hooks {
            audio_pdm_hooks.insert(k.into(), json!(read_audio(PDM0_BASE, off)));
        }
        let codec_requests = read_audio(UART3_BASE, 0xF00);
        let codec_responses = read_audio(UART3_BASE, 0xF04);
        let codec_state = read_audio(UART3_BASE, 0xF08);
        let mut mono_bytes = Vec::new();
        for i in 0..4u64 {
            let w = read_audio(FW_MIC_MONO_BUF, i * 4);
            mono_bytes.extend_from_slice(&w.to_le_bytes());
        }
        let fw_pkt_seq = read_audio(FW_MIC_PACKET_SEQ, 0);
        let audio = json!({
            "i2s": {"irq": 44, "base": "0x40208000", "regs": audio_i2s_regs, "hooks": audio_i2s_hooks},
            "pdm": {"irq": 48, "base": "0x40201000", "regs": audio_pdm_regs, "hooks": audio_pdm_hooks},
            "gx8002": {
                "uart": 3,
                "requests": codec_requests,
                "responses": codec_responses,
                "state": codec_state,
                "dmic_open": (codec_state & 1) != 0,
                "i2s_output_on": (codec_state & 2) != 0,
            },
            "firmware": {
                "mic_packet_seq": fw_pkt_seq,
                "mono_pcm_hex": crate::util::bytes_to_hex(&mono_bytes),
                "mono_pcm_nonzero": mono_bytes.iter().any(|&b| b != 0),
            },
        });
        let kicks = read_audio(NEMA_BASE, 0xFF4);
        let lists = read_audio(NEMA_BASE, 0xFF8);
        let uart3_bytes = std::fs::metadata(self.out_dir.join("uart3.bin"))
            .map(|m| m.len())
            .unwrap_or(0);
        let nema_cmdlist_bytes = std::fs::metadata(self.out_dir.join("nema_cmdlists.bin"))
            .map(|m| m.len())
            .unwrap_or(0);
        let checkpoints = json!({
            "em9305_log": uart1.contains("EM9305 reset status"),
            "em9305_init": uart1.contains("am_devices_em9305_init"),
            "force_update": uart1.contains("Force update start"),
            "config_mode": uart1.contains("Entered Configuration Mode"),
            "active_state": uart1.contains("Enter active state"),
            "reset_ok": uart1.contains("EM9305 reset status = 0"),
            "trim_ok": uart1.contains("The trim value is already updated"),
            "ble_fw_version": uart1.contains("BLE FW Ver:"),
            "hci_reset_command": cap.contains("HCI_CMD opcode=0x0c03"),
            "hci_reset_complete": cap.contains("HCI_RSP 04 0e 04 01 03 0c 00"),
            "nvm_trim_read": cap.contains("NVM_RSP"),
            "firmware_banner": uart1.contains("Firmware name: product/s200/app"),
            "thread_list": uart1.contains("Thread Info") && !threads.is_empty(),
            "nema_command_lists": lists > 0,
            "codec_uart_tx": uart3_bytes > 0,
            "codec_dmic_open": uart1.contains("DMICOpen success"),
            "codec_i2s_output_on": uart1.contains("I2SOutputCtrl success: ON"),
            "codec_audio_check_pass": uart1.contains("codec audio check pass"),
            "i2s_dma_completions": audio["i2s"]["hooks"]["completions"].as_u64().unwrap_or(0) > 0,
            "pdm_dma_completions": audio["pdm"]["hooks"]["completions"].as_u64().unwrap_or(0) > 0,
            "fault": !fault.is_null(),
        });
        let pc = self
            .cmd("cpu PC", None)
            .ok()
            .and_then(|s| s.lines().last().map(|l| l.trim().to_string()));
        let ins = self
            .cmd("cpu ExecutedInstructions", None)
            .ok()
            .and_then(|s| s.lines().last().map(|l| l.trim().to_string()));
        let mut mspi = Map::new();
        for (k, off) in mspi_regs {
            if let Some(v) = words.get(&(MSPI_BASE + off)) {
                mspi.insert(k.to_string(), json!(v));
            }
        }
        let vms = vms_pre;
        let main_sha = std::fs::read(&self.main)
            .map(|d| crate::firmware::sha256_hex(&d))
            .unwrap_or_default();
        let uart1_log_lines: Vec<String> = uart1
            .lines()
            .map(|l| l.trim_end_matches('\r').to_string())
            .filter(|l| !l.trim().is_empty())
            .take(200)
            .collect();
        let wall = self
            .wall_start
            .map(|s| ((Instant::now() - s).as_secs_f64() * 100.0).round() / 100.0)
            .map(Value::from)
            .unwrap_or(Value::Null);
        let uart2_bytes = std::fs::metadata(self.out_dir.join("uart2.bin"))
            .map(|m| m.len())
            .unwrap_or(0);
        let cmdlist_sha = std::fs::read(self.out_dir.join("nema_cmdlists.bin"))
            .map(|d| crate::firmware::sha256_hex(&d))
            .unwrap_or_default();
        json!({
            "out_dir": posix(&self.out_dir),
            "renode": posix(&self.renode),
            "firmware": {
                "main": posix(&self.main),
                "main_sha256": main_sha,
                "expected_sha256": KNOWN_MAIN_SHA256,
            },
            "virtual_ms": vms,
            "wall_seconds": wall,
            "pc": pc,
            "executed_instructions": ins,
            "fault": fault,
            "threads": threads,
            "checkpoints": checkpoints,
            "mspi": mspi,
            "audio": audio,
            "uart1_bytes": uart1.len(),
            "uart1_tail": tail_chars(&uart1, 2000),
            "uart1_log_lines": uart1_log_lines,
            "uart2_bytes": uart2_bytes,
            "uart3_bytes": uart3_bytes,
            "nema": {"kicks": kicks, "lists": lists},
            "nema_cmdlist_bytes": nema_cmdlist_bytes,
            "nema_cmdlist_sha256": cmdlist_sha,
            "nema_capture_log": self.read_tail("nema_capture.log", 4000),
            "em9305_capture_log": tail_chars(&cap, 4000),
            "touch_capture_log": self.read_tail("touch_capture.log", 4000),
            "i2c_hook_log": self.read_tail("i2c_hook.log", 4000),
            "renode_log_tail": self.read_tail("renode.log", 1000),
        })
    }

    fn frame_files(&self) -> Value {
        let mut out = Map::new();
        for name in ["fb_a4.bin", "drawbuf_l8.bin", "fb_panel.bin"] {
            let p = self.out_dir.join(name);
            let Ok(data) = std::fs::read(&p) else {
                continue;
            };
            let non_empty = data.iter().any(|&b| b != 0);
            out.insert(
                name.to_string(),
                json!({
                    "path": posix(&p),
                    "size": data.len(),
                    "non_empty": !data.is_empty() && non_empty,
                    "sha256": crate::firmware::sha256_hex(&data),
                }),
            );
        }
        if out.is_empty() {
            Value::Null
        } else {
            Value::Object(out)
        }
    }

    pub fn capture_frame(&self) -> Value {
        let _ = self.display_dump();
        std::thread::sleep(Duration::from_millis(10));
        self.frame_files()
    }

    /// Snapshot capture metadata: framebuffer dump files, Nema command-list capture and
    /// whether rendered pixels came from the firmware or the diagnostic fallback canvas.
    pub fn capture_metadata(&self) -> Value {
        let frames = self.capture_frame();
        let fb_meta = frames
            .as_object()
            .and_then(|o| o.get("fb_a4.bin"))
            .cloned()
            .unwrap_or(Value::Null);
        let fb_non_empty = fb_meta
            .get("non_empty")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let fb_path = self.out_dir.join("fb_a4.bin");
        let fb_data = std::fs::read(&fb_path).unwrap_or_default();
        let fb_bytes = fb_data.len();
        let fb_zero_bytes = fb_data.iter().filter(|&&b| b == 0).count();
        let fb_nonzero_bytes = fb_bytes.saturating_sub(fb_zero_bytes);
        let fb_valid =
            fb_non_empty && fb_bytes >= crate::render::LENS_W * crate::render::LENS_H / 2;
        let source = if fb_valid {
            "framebuffer"
        } else {
            "diagnostic_canvas"
        };
        let fb_sha = fb_meta
            .get("sha256")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let cmdlist_path = self.out_dir.join("nema_cmdlists.bin");
        let cmdlist_bytes = std::fs::metadata(&cmdlist_path)
            .map(|m| m.len())
            .unwrap_or(0);
        let cmdlist_sha = std::fs::read(&cmdlist_path)
            .map(|d| crate::firmware::sha256_hex(&d))
            .unwrap_or_default();
        let kicks = self.read_u32(NEMA_BASE + 0xFF4).unwrap_or(0);
        let lists = self.read_u32(NEMA_BASE + 0xFF8).unwrap_or(0);
        json!({
            "source": source,
            "fb_a4_non_empty": fb_non_empty,
            "frame": {
                "source": source,
                "width": crate::render::LENS_W,
                "height": crate::render::LENS_H,
                "bpp": 4,
                "bytes": fb_bytes,
                "nonzero_bytes": fb_nonzero_bytes,
                "non_empty": fb_non_empty,
                "valid": fb_valid,
                "file": posix(&fb_path),
                "sha256": fb_sha,
            },
            "counters": {
                "nema_kicks": kicks,
                "nema_lists": lists,
                "fb_a4_bytes": fb_bytes,
                "fb_a4_nonzero_bytes": fb_nonzero_bytes,
                "cmdlist_bytes": cmdlist_bytes,
            },
            "frames": frames,
            "nema": {"kicks": kicks, "lists": lists},
            "cmdlist": {
                "path": posix(&cmdlist_path),
                "bytes": cmdlist_bytes,
                "sha256": cmdlist_sha,
                "present": cmdlist_bytes > 0,
            },
        })
    }
}

/// `Some(authorized)` when `notification` is a firmware DevCfg authentication reply
/// (SID 0x80, command 4), judged the way the phone app reads `auth_mgr.result`.
fn devcfg_auth_result(notification: &[u8]) -> Option<bool> {
    let frame = crate::g2::frame::parse_frame(notification).ok()?;
    if frame.sid != 0x80 {
        return None;
    }
    let devcfg = crate::g2::services::parse_devcfg(&frame.payload);
    if devcfg.get("command_id").and_then(Value::as_i64) != Some(4) {
        return None;
    }
    let result = devcfg
        .get("auth_mgr")
        .and_then(|a| a.get("result"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    Some(result == 0)
}

/// Keep the first value for each UART fault field as complete lines arrive.
#[derive(Default)]
struct UartFault {
    thread: Option<String>,
    pc: Option<String>,
    lr: Option<String>,
    causes: [Option<String>; 3],
}

impl UartFault {
    fn observe(&mut self, line: &str) {
        for (slot, marker) in [
            (&mut self.thread, "Fault on thread "),
            (&mut self.pc, "PC : "),
            (&mut self.lr, "LR : "),
        ] {
            if slot.is_none()
                && let Some((_, rest)) = line.split_once(marker)
            {
                *slot = Some(rest.split_whitespace().next().unwrap_or("").into());
            }
        }
        for (slot, marker) in self
            .causes
            .iter_mut()
            .zip(["Bus fault", "Usage fault", "Hard fault"])
        {
            if slot.is_none()
                && let Some(start) = line.find(marker)
            {
                *slot = Some(line[start..].trim().into());
            }
        }
    }

    fn status(&self) -> Value {
        let Some(thread) = &self.thread else {
            return Value::Null;
        };
        let cause = self.causes.iter().find_map(Option::as_deref);
        json!({"thread": thread, "pc": self.pc, "lr": self.lr, "cause": cause})
    }
}

fn parse_fault(uart1: &str) -> Value {
    let mut fault = UartFault::default();
    for line in uart1.lines() {
        fault.observe(line);
    }
    fault.status()
}

fn decode_renode_mic_bytes(value: &Value) -> Result<Vec<u8>> {
    match value {
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let n = item
                    .as_u64()
                    .or_else(|| item.as_i64().map(|v| (v & 0xff) as u64))
                    .unwrap_or(0);
                out.push((n & 0xff) as u8);
            }
            Ok(out)
        }
        Value::String(text) => {
            if let Some(rest) = text.strip_prefix("b64:") {
                crate::util::b64_or_hex(Some(&format!("b64:{rest}")))
            } else if let Some(rest) = text.strip_prefix("hex:") {
                crate::util::hex_to_bytes(rest)
            } else if let Ok(bytes) = crate::util::hex_to_bytes(text) {
                Ok(bytes)
            } else {
                crate::util::b64_or_hex(Some(&format!("b64:{}", text.trim())))
            }
        }
        Value::Object(obj) => {
            if let Some(v) = obj.get("data") {
                return decode_renode_mic_bytes(v);
            }
            if let Some(v) = obj.get("hex") {
                return match v {
                    Value::String(s) => crate::util::hex_to_bytes(s),
                    other => decode_renode_mic_bytes(other),
                };
            }
            if let Some(v) = obj.get("base64").or_else(|| obj.get("b64")) {
                return match v {
                    Value::String(s) => crate::util::b64_or_hex(Some(&format!("b64:{}", s.trim()))),
                    other => decode_renode_mic_bytes(other),
                };
            }
            if let Some(v) = obj.get("bytes").or_else(|| obj.get("$bytes")) {
                return decode_renode_mic_bytes(v);
            }
            Ok(Vec::new())
        }
        Value::Null => Ok(Vec::new()),
        other => decode_renode_mic_bytes(&Value::String(other.to_string())),
    }
}

fn extract_renode_mic_payload(
    payload: &Value,
    p: &Map<String, Value>,
) -> Result<(Vec<u8>, i32, String)> {
    let bytes = if let Some(v) = p
        .get("data")
        .or_else(|| p.get("pcm"))
        .or_else(|| p.get("payload"))
        .or_else(|| p.get("bytes"))
        .or_else(|| p.get("hex"))
        .or_else(|| p.get("base64"))
        .or_else(|| p.get("b64"))
    {
        decode_renode_mic_bytes(v)?
    } else if let Some(v) = p
        .get("frames")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
    {
        match v {
            Value::Object(obj) => {
                if let Some(d) = obj.get("data").or_else(|| obj.get("pcm")) {
                    decode_renode_mic_bytes(d)?
                } else if let Some(h) = obj.get("hex") {
                    decode_renode_mic_bytes(h)?
                } else {
                    Vec::new()
                }
            }
            other => decode_renode_mic_bytes(other)?,
        }
    } else if payload.is_string() {
        decode_renode_mic_bytes(payload)?
    } else {
        Vec::new()
    };
    let frame_obj = p.get("frame").and_then(Value::as_object);
    let fmt_raw = p
        .get("format")
        .or_else(|| p.get("frame_format"))
        .or_else(|| p.get("encoding"))
        .or_else(|| p.get("pcm_format"))
        .or_else(|| frame_obj.and_then(|o| o.get("format")))
        .or_else(|| frame_obj.and_then(|o| o.get("frame_format")))
        .or_else(|| frame_obj.and_then(|o| o.get("encoding")))
        .and_then(Value::as_str)
        .or_else(|| p.get("frame").and_then(Value::as_str))
        .unwrap_or("pcm16le");
    let fmt = fmt_raw
        .trim()
        .to_ascii_lowercase()
        .replace(['-', ' ', '/'], "_");
    let code = match fmt.as_str() {
        "" | "pcm" | "pcm16" | "pcm16_le" | "pcm16le" | "pcm_s16le" | "pcm_s16_le" | "s16"
        | "s16le" | "s16_le" | "s16le_mono" | "mono" | "mono16" | "mono16le" | "pcm16le_mono"
        | "mic" | "microphone" => 0,
        "stereo" | "stereo16" | "stereo16le" | "stereo_s16le" | "stereo_s16_le"
        | "s16le_stereo" | "pcm16_stereo" | "pcm16le_stereo" => 1,
        other => {
            return Err(EmulatorError::protocol(format!(
                "G2 Renode mic hardware path supports PCM s16le mono/stereo only; unsupported frame format {other:?}"
            )));
        }
    };
    Ok((
        bytes,
        code,
        if code == 0 {
            "pcm16le".into()
        } else {
            "stereo16le".into()
        },
    ))
}

#[derive(Clone, Copy, PartialEq)]
struct LensPower {
    percent: i64,
    charging: bool,
}

impl Default for LensPower {
    /// What the firmware makes of the board model's cell.
    fn default() -> Self {
        Self {
            percent: 84,
            charging: false,
        }
    }
}

pub struct G2ExecutorAdapter {
    pub config: EmulatorConfig,
    pub renode: PathBuf,
    pub run_dir: PathBuf,
    pub main_path: PathBuf,
    pub boot_path: Option<PathBuf>,
    pub bundle_path: Option<PathBuf>,
    pub runner: G2Runner,
    pub time_ms: i64,
    pub events: Vec<DeviceEvent>,
    left: Option<Box<Self>>,
    uart_link_offsets: [u64; 2],
    uart_log: LogTail,
    nema_log: LogTail,
    ble_capture_log: LogTail,
    /// The phone is connected to this lens.
    ble_phone_ready: bool,
    ota_check_at: Option<i64>,
    ota: OtaTransfer,
    /// Ring time of the last microphone packet the firmware sent.
    mic_packet_ms: Option<i64>,
    case_inserted: bool,
    case_poll: CasePoll,
    case_power: CasePower,
    mic_gain: i64,
    /// Set by the battery and charging injections; the PMIC then follows it instead of the case
    /// contacts alone.
    injected_power: Option<LensPower>,
    applied_power: Option<LensPower>,
    /// Injected percentage of the left lens when a board model stands in for its firmware, and the
    /// battery last given to that model.
    modeled_left_percent: Option<i64>,
    modeled_left_power: Option<LensPower>,
    ambient_lux: Option<i64>,
    head_pitch: Option<f64>,
    /// Last UART1 lines, newest last, for the diagnostic canvas.
    recent_uart: VecDeque<String>,
    uart_fault: UartFault,
    frame: RefCell<FrameState>,
    fb_dump: RefCell<FrameDump>,
    pub boot: BootProgress,
    ble_ready: bool,
    log_on_acked: bool,
    restart: Restart,
    /// Set by a restart until the pair has dropped the phone's link for it.
    restarted: bool,
    /// The firmware reset its Bluetooth controller, which holds no link after that.
    controller_reset: bool,
    /// Whether the last DevCfg authentication reply the firmware sent accepted the phone.
    authorized: bool,
}

/// Where the application image and its vector table start.
const APP_BASE: u64 = 0x438000;

/// How far a lens is after the firmware's own system reset.
#[derive(Clone, Copy, Default, PartialEq)]
enum Restart {
    #[default]
    None,
    /// The firmware reset the chip; nothing runs until the core gets its entry point.
    Requested,
    /// The firmware boots; the shell gets the log switch once Bluetooth is up.
    Booting,
    /// The shell got the log switch; the touchpad reports the glasses worn once it answers.
    LogSwitchSent,
}

#[derive(Default)]
struct FrameDump {
    file: Option<std::fs::File>,
    bytes: Vec<u8>,
}

impl FrameDump {
    fn read(&mut self, path: &Path) -> std::io::Result<&[u8]> {
        if self.file.is_none() {
            self.file = Some(std::fs::File::open(path)?);
        }
        let file = self.file.as_mut().unwrap();
        self.bytes.resize(FB4_BYTES, 0);
        file.seek(SeekFrom::Start(0))?;
        file.read_exact(&mut self.bytes)?;
        Ok(&self.bytes)
    }
}

/// Framebuffer cache keyed by the Nema kick count, so an unchanged frame costs one
/// monitor read instead of a dump.
#[derive(Default)]
struct FrameState {
    /// Kick count of the last full-length dump.
    kicks: Option<u32>,
    /// `None` until the firmware first draws.
    fb: Option<Vec<u8>>,
    /// The firmware closed the display. The panel is dark though the framebuffer keeps the
    /// last picture.
    display_off: bool,
    /// What the last `display`/`power` event said, so every change of `display_off` is
    /// reported, whichever path made it. A start does not reset it.
    reported_off: bool,
    seq: FrameSeq,
}

impl FrameState {
    fn needs_dump(&self, kicks: u32) -> bool {
        self.kicks != Some(kicks)
    }

    /// Take a `fb_a4.bin` dump made at `kicks` and return the counter. A short dump is not
    /// recorded, so the next call dumps again. An all-zero dump before the first firmware
    /// frame means the firmware has not drawn yet; after it, a cleared lens.
    fn record_dump(&mut self, kicks: u32, dump: &[u8]) -> u64 {
        let Some(fb) = dump.get(..FB4_BYTES) else {
            return self.counter();
        };
        self.kicks = Some(kicks);
        let drawn = fb.iter().any(|&b| b != 0);
        if self.fb.is_some() || drawn {
            // The firmware draws only into an open display. It also clears the framebuffer
            // when it closes the display, so a cleared lens leaves the display as it is.
            if drawn && self.fb.as_deref() != Some(fb) {
                self.display_off = false;
            }
            self.fb
                .get_or_insert_with(|| vec![0; FB4_BYTES])
                .copy_from_slice(fb);
            self.observe_shown();
        }
        self.counter()
    }

    /// The `frame_seq` counter: 0 while the firmware has not drawn since the last start, which
    /// means the diagnostic canvas shows. Once it draws, the counter is above any value from
    /// before the start, so a caller's old counter never matches a new frame.
    fn counter(&self) -> u64 {
        if self.fb.is_some() { self.seq.seq() } else { 0 }
    }

    /// A start: the firmware has not drawn and the display is on.
    fn restart(&mut self) {
        self.kicks = None;
        self.display_off = false;
        if self.fb.take().is_some() {
            self.seq.observe(&[]);
        }
    }

    /// Record the display opening or closing.
    fn set_display_on(&mut self, on: bool) {
        if self.display_off == on {
            self.display_off = !on;
            self.observe_shown();
        }
    }

    /// The display state to report when it changed since the last report.
    fn take_power_change(&mut self) -> Option<bool> {
        (self.display_off != self.reported_off).then(|| {
            self.reported_off = self.display_off;
            !self.display_off
        })
    }

    fn shown(&self) -> Option<&[u8]> {
        shown_frame(self.fb.as_deref(), self.display_off)
    }

    fn observe_shown(&mut self) {
        if let Some(shown) = shown_frame(self.fb.as_deref(), self.display_off) {
            self.seq.observe(shown);
        }
    }
}

/// What the lens shows once the firmware has drawn: its framebuffer, or nothing while the
/// display is off.
fn shown_frame(fb: Option<&[u8]>, display_off: bool) -> Option<&[u8]> {
    fb.map(|fb| if display_off { &DARK_LENS[..] } else { fb })
}

const FB4_BYTES: usize = crate::render::LENS_W * crate::render::LENS_H / 2;
static DARK_LENS: [u8; FB4_BYTES] = [0; FB4_BYTES];
const RECENT_UART_LINES: usize = 12;
/// Shell command that turns on the firmware's UART log, which is silent after boot. The
/// adapter reads display power from it, and it is the log the workbench shows.
const LOG_ON_COMMAND: &str = "AT^LOGTYPE UART -d/STORE_UART";
/// UART log lines that mark the display thread opening and closing the display.
const DISPLAY_OPEN_LOG: &str = "startup applicationID";
const DISPLAY_CLOSE_LOG: &str = "switch display close";
/// The UART1 model's note that the firmware asked for a system reset; not a firmware line.
const SYSTEM_RESET_LINE: &str = "[board] system reset";

/// Touchpad report that starts the firmware UI: a double click (CY8C4046 slider mask 0x08).
/// The shipped firmware idles after boot until the wearer wakes it, and its sync schedule
/// manager starts the dashboard on a double click once the slave lens (UART0) acknowledges.
const UI_START_GESTURE: [u8; 16] = [0, 0x08, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/// Silence after which the microphone stream counts as stopped. Packets come every 50 ms.
const MIC_SILENCE_MS: i64 = 500;
/// Device time between the fragments of one write. A phone sends several packets in one
/// connection event.
const FRAGMENT_INTERVAL_MS: i64 = 2;
const STAGE_POLL_MS: i64 = 100;
const BLE_READY_WAIT_MS: i64 = 3300;
const LOG_ON_WAIT_MS: i64 = 500;
const FIRST_FRAME_WAIT_MS: i64 = 2000;

/// A log the Renode process appends to, read from where the last read stopped. The file stays
/// open between reads, because opening one costs milliseconds on some hosts and the logs are
/// read after every slice. An open tail keeps reading the file it opened, so `start` and
/// `reboot`, which delete the logs for Renode to write new ones, replace every tail.
#[derive(Default)]
struct LogTail {
    file: Option<std::fs::File>,
    pos: u64,
}

impl LogTail {
    /// Complete lines appended since the last call.
    fn read_new_lines(&mut self, path: &Path) -> Vec<String> {
        use std::io::{Read, Seek, SeekFrom};
        if self.file.is_none() {
            self.file = std::fs::File::open(path).ok();
        }
        let Some(file) = self.file.as_mut() else {
            return Vec::new();
        };
        let len = file.metadata().map(|m| m.len()).unwrap_or(0);
        if len <= self.pos || file.seek(SeekFrom::Start(self.pos)).is_err() {
            return Vec::new();
        }
        let mut data = Vec::new();
        if file.read_to_end(&mut data).is_err() {
            return Vec::new();
        }
        let Some(end) = data.iter().rposition(|&b| b == b'\n') else {
            return Vec::new();
        };
        self.pos += end as u64 + 1;
        String::from_utf8_lossy(&data[..end])
            .lines()
            .map(|l| l.trim_end_matches('\r').to_string())
            .collect()
    }
}

/// Whether more fragments of the same `aa` message follow this one.
fn is_incomplete(frame: &[u8]) -> bool {
    frame.len() >= 8 && frame[0] == 0xaa && frame[5] < frame[4]
}

fn relay_uart(source: &G2Runner, target: &G2Runner, offset: &mut u64) -> Result<()> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = match std::fs::File::open(source.out_dir.join("uart0.bin")) {
        Ok(file) => file,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err.into()),
    };
    file.seek(SeekFrom::Start(*offset))?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    for chunk in bytes.chunks(512) {
        let response = target.cmd(
            &format!(
                "sysbus.uart0 ReceiveHex \"{}\"",
                crate::util::bytes_to_hex(chunk)
            ),
            None,
        )?;
        if !response.trim().is_empty() {
            return Err(EmulatorError::backend(format!(
                "G2 UART0 receive: {response}"
            )));
        }
        *offset += chunk.len() as u64;
    }
    Ok(())
}

impl G2ExecutorAdapter {
    pub fn new(config: &EmulatorConfig, renode: &Path, run_dir: &Path) -> Result<Self> {
        let fw = config.resolve_firmware();
        std::fs::create_dir_all(run_dir)?;
        let main_path = if let Some(p) = fw.g2_main.clone().filter(|p| p.is_file()) {
            p
        } else if let Some(bundle) = fw.g2_bundle.clone().filter(|p| p.is_file()) {
            extract_main_from_bundle(&bundle, &run_dir.join("g2_main.bin"))?
        } else {
            return Err(EmulatorError::FirmwareUnavailable {
                device: "G2".into(),
                searched: vec![],
            });
        };
        let assets = super::configured_assets_root(config.renode_assets.as_deref()).join("g2");
        let boot_script = assets.join("boot-main.resc");
        if !boot_script.is_file() {
            return Err(EmulatorError::backend(format!(
                "G2 Renode boot script missing: {}",
                boot_script.display()
            )));
        }
        let mut runner = G2Runner::new(
            main_path.clone(),
            renode.to_path_buf(),
            run_dir.to_path_buf(),
            config.g2_delay_patch,
            boot_script,
        );
        let left = if config.g2_dual_firmware {
            let mut left_config = config.clone();
            left_config.g2_dual_firmware = false;
            left_config.g2_start_ui = false;
            left_config.g2_main = Some(main_path.clone());
            let mut left = Self::new(&left_config, renode, &run_dir.join("left"))?;
            left.runner.left_lens = Some(true);
            runner.left_lens = Some(false);
            Some(Box::new(left))
        } else {
            None
        };
        Ok(Self {
            left,
            uart_link_offsets: [0; 2],
            config: config.clone(),
            renode: renode.to_path_buf(),
            run_dir: run_dir.to_path_buf(),
            main_path,
            boot_path: fw.g2_boot,
            bundle_path: fw.g2_bundle,
            runner,
            time_ms: 0,
            events: Vec::new(),
            uart_log: LogTail::default(),
            nema_log: LogTail::default(),
            ble_capture_log: LogTail::default(),
            ble_phone_ready: false,
            ota_check_at: None,
            ota: OtaTransfer::default(),
            mic_packet_ms: None,
            case_inserted: false,
            case_poll: CasePoll::default(),
            case_power: CasePower::default(),
            mic_gain: DEFAULT_MIC_GAIN,
            injected_power: None,
            applied_power: None,
            modeled_left_percent: None,
            modeled_left_power: None,
            ambient_lux: None,
            head_pitch: None,
            recent_uart: VecDeque::new(),
            uart_fault: UartFault::default(),
            frame: RefCell::default(),
            fb_dump: RefCell::default(),
            boot: BootProgress::default(),
            ble_ready: false,
            log_on_acked: false,
            restart: Restart::None,
            restarted: false,
            controller_reset: false,
            authorized: false,
        })
    }

    fn emit(&mut self, time_ms: i64, channel: &str, kind: &str, data: Value) {
        self.events.push(DeviceEvent {
            seq: 0,
            time_ms,
            device: "g2".into(),
            channel: channel.into(),
            kind: kind.into(),
            data,
        });
    }

    fn reset_state(&mut self) {
        self.uart_link_offsets = [0; 2];
        if let Some(left) = &mut self.left {
            left.reset_state();
        }
        self.uart_log = LogTail::default();
        self.nema_log = LogTail::default();
        self.ble_capture_log = LogTail::default();
        self.time_ms = 0;
        self.events.clear();
        self.ble_phone_ready = false;
        self.ota_check_at = None;
        self.ota = OtaTransfer::default();
        self.mic_packet_ms = None;
        self.case_inserted = false;
        self.case_poll = CasePoll::default();
        self.case_power = CasePower::default();
        self.mic_gain = DEFAULT_MIC_GAIN;
        self.injected_power = None;
        self.applied_power = None;
        self.modeled_left_percent = None;
        self.modeled_left_power = None;
        self.ambient_lux = None;
        self.head_pitch = None;
        self.recent_uart.clear();
        self.uart_fault = UartFault::default();
        self.ble_ready = false;
        self.log_on_acked = false;
        self.restart = Restart::None;
        self.restarted = false;
        self.controller_reset = false;
        self.authorized = false;
        self.frame.get_mut().restart();
        self.fb_dump.get_mut().file = None;
    }

    fn boot_firmware(&mut self) -> Result<()> {
        self.set_stage(BootStage::FirmwareBoot);
        let mut waited = 0;
        while (!self.ble_ready || self.left.as_ref().is_some_and(|left| !left.ble_ready))
            && waited < BLE_READY_WAIT_MS
        {
            self.run_firmware(STAGE_POLL_MS)?;
            waited += STAGE_POLL_MS;
        }
        if self.ble_ready {
            self.set_stage(BootStage::BleReady);
        }
        // Wait for the shell to acknowledge the log switch before any input arrives.
        self.runner.shell(LOG_ON_COMMAND)?;
        if let Some(left) = &mut self.left {
            left.runner.shell(LOG_ON_COMMAND)?;
        }
        let mut log_waited = 0;
        while !self.log_on_acked && log_waited < LOG_ON_WAIT_MS {
            self.run_firmware(STAGE_POLL_MS)?;
            log_waited += STAGE_POLL_MS;
        }
        self.runner.enqueue_touch_report(&GLASSES_WORN_REPORT)?;
        if let Some(left) = &mut self.left {
            left.runner.enqueue_touch_report(&GLASSES_WORN_REPORT)?;
        }
        if self.config.g2_start_ui {
            self.start_ui()?;
        }
        Ok(())
    }

    pub fn start(&mut self) -> Result<()> {
        self.reset_state();
        self.report_display_power();
        self.set_stage(BootStage::Launching);
        self.runner.start()?;
        if let Some(left) = &mut self.left {
            left.runner.start()?;
        }
        self.boot_firmware()
    }

    /// Boots the firmware again in the running Renode process from its boot snapshot, which
    /// looks to the firmware and to callers like a new process.
    pub fn reboot(&mut self) -> Result<()> {
        if !self.runner.is_running() {
            return self.start();
        }
        self.reset_state();
        self.report_display_power();
        self.set_stage(BootStage::Launching);
        self.runner.restore_boot_snapshot()?;
        if let Some(left) = &mut self.left {
            left.runner.restore_boot_snapshot()?;
        }
        self.boot_firmware()
    }

    /// Double click the touchpad and run until the first non-empty framebuffer, at most
    /// `FIRST_FRAME_WAIT_MS` virtual. The stage stays `UiStart` when no frame arrives.
    fn start_ui(&mut self) -> Result<()> {
        self.runner.enqueue_touch_report(&UI_START_GESTURE)?;
        self.set_stage(BootStage::UiStart);
        let mut waited = 0;
        while waited < FIRST_FRAME_WAIT_MS {
            self.run_firmware(STAGE_POLL_MS)?;
            waited += STAGE_POLL_MS;
            self.frame_seq()?;
            if self.frame.borrow().fb.is_some() {
                self.set_stage(BootStage::FirstFrame);
                break;
            }
        }
        Ok(())
    }

    fn set_stage(&mut self, stage: BootStage) {
        self.boot.set(stage);
        let mut data = json!({"stage": stage.as_str()});
        if stage == BootStage::UiStart {
            data["trigger"] = json!("double_click");
        }
        self.emit(self.time_ms, "boot", "boot_stage", data);
    }

    pub fn stop(&mut self) {
        if let Some(left) = &mut self.left {
            left.stop();
        }
        self.runner.close();
        self.boot.set(BootStage::Stopped);
    }

    fn collect_logs(&mut self) {
        for line in self
            .uart_log
            .read_new_lines(&self.run_dir.join("uart1.txt"))
        {
            if line.trim().is_empty() {
                continue;
            }
            if line == SYSTEM_RESET_LINE {
                self.restart = Restart::Requested;
                continue;
            }
            self.uart_fault.observe(&line);
            self.ble_ready |= line.contains("BLE FW Ver:");
            self.log_on_acked |= line.contains("log type set");
            let display = if line.contains(DISPLAY_CLOSE_LOG) {
                Some(false)
            } else if line.contains(DISPLAY_OPEN_LOG) {
                Some(true)
            } else {
                None
            };
            if let Some(on) = display {
                self.frame.get_mut().set_display_on(on);
                self.report_display_power();
            }
            if self.recent_uart.len() == RECENT_UART_LINES {
                self.recent_uart.pop_front();
            }
            self.recent_uart.push_back(line.clone());
            self.emit(self.time_ms, "uart", "uart1", json!({"line": line}));
        }
        for line in self
            .nema_log
            .read_new_lines(&self.run_dir.join("nema_capture.log"))
        {
            if !line.trim().is_empty() {
                self.emit(self.time_ms, "display", "nema", json!({"line": line}));
            }
        }
    }

    /// Runs a command of a board model, which prints nothing on success.
    fn set_board_input(&self, command: &str) -> Result<()> {
        let output = self.runner.cmd(&format!("sysbus.{command}"), None)?;
        if output.trim().is_empty() {
            Ok(())
        } else {
            Err(EmulatorError::backend(format!(
                "G2 board {command} returned {output:?}"
            )))
        }
    }

    /// Head pose and ambient light are shared by both lenses.
    fn set_board_input_on_both(&self, command: &str) -> Result<()> {
        self.set_board_input(command)?;
        match &self.left {
            Some(left) => left.set_board_input(command),
            None => Ok(()),
        }
    }

    fn set_head_pitch(&mut self, kind: &str, degrees: f64) -> Result<()> {
        if !(-90.0..=90.0).contains(&degrees) {
            return Err(EmulatorError::protocol(format!(
                "G2 {kind} angle must be from -90 to 90 degrees"
            )));
        }
        self.set_board_input_on_both(&format!("iom SetHeadPitch {degrees:.3}"))?;
        self.head_pitch = Some(degrees);
        self.emit(self.time_ms, "sensor", kind, json!({"pitch": degrees}));
        Ok(())
    }

    fn sync_power(&mut self) -> Result<()> {
        let telemetry = self.case_power.telemetry();
        if telemetry.is_some() || self.injected_power.is_some() {
            let injected = self.injected_power.unwrap_or_default();
            let power = LensPower {
                percent: telemetry.map_or(injected.percent, |(percent, _)| percent),
                charging: injected.charging || telemetry.is_some_and(|(_, powered)| powered),
            };
            let applied = self.applied_power;
            if applied.map(|applied| applied.percent) != Some(power.percent) {
                // The gauge follows a cell that charges, and starts again for any other change.
                let charges_on = power.charging
                    && applied.is_some_and(|applied| {
                        applied.charging && applied.percent + 1 == power.percent
                    });
                self.set_board_input(&format!("iom SetBattery {} {}", power.percent, !charges_on))?;
            }
            if applied.map(|applied| applied.charging) != Some(power.charging) {
                self.set_board_input(&format!("iom SetCharging {}", power.charging))?;
            }
            self.applied_power = Some(power);
        }
        if let Some(left) = &mut self.left {
            left.sync_power()?;
        } else if self.runner.left_lens.is_none()
            && let Some(right) = self.applied_power
        {
            // The modeled left lens shares the case and the charger with the right one.
            let left = LensPower {
                percent: self.modeled_left_percent.unwrap_or(right.percent),
                ..right
            };
            if self.modeled_left_power != Some(left) {
                self.set_board_input(&format!(
                    "uart0 SetPeerBattery {} {}",
                    left.percent, left.charging
                ))?;
                self.modeled_left_power = Some(left);
            }
        }
        Ok(())
    }

    /// What the board feeds the sensors: `null` until an injection or the case sets it.
    fn sensor_inputs(&self) -> Map<String, Value> {
        let right = self.applied_power;
        let left = match &self.left {
            Some(left) => left.applied_power,
            None => self.modeled_left_power,
        };
        let percent = |power: Option<LensPower>| power.map(|power| power.percent);
        let mut inputs = Map::new();
        inputs.insert(
            "battery".into(),
            json!({
                "right": percent(right),
                "left": percent(left),
                // The firmware reports the emptier lens.
                "soc": ([right, left].into_iter().filter_map(percent).min()),
            }),
        );
        inputs.insert(
            "charging".into(),
            json!(
                right
                    .zip(left)
                    .map(|(right, left)| right.charging && left.charging)
            ),
        );
        inputs.insert("imu".into(), json!({"angle": self.head_pitch}));
        inputs.insert("als".into(), json!({"lux": self.ambient_lux}));
        inputs
    }

    pub fn advance(&mut self, ms: i64) -> Result<()> {
        let mut remaining = ms.max(0);
        while remaining > 0 {
            let shared =
                self.case_inserted && self.left.as_ref().is_some_and(|left| left.case_inserted);
            let step = [
                self.case_power.next_telemetry_change_ms(),
                self.left
                    .as_ref()
                    .filter(|_| shared)
                    .and_then(|left| self.case_power.next_shared_change_ms(&left.case_power)),
                self.left
                    .as_ref()
                    .and_then(|left| left.case_power.next_telemetry_change_ms()),
            ]
            .into_iter()
            .flatten()
            .fold(remaining, i64::min);
            self.run_firmware(step)?;
            match &mut self.left {
                Some(left) if shared => self.case_power.advance_shared(&mut left.case_power, step),
                left => {
                    self.case_power.advance(step);
                    if let Some(left) = left {
                        left.case_power.advance(step);
                    }
                }
            }
            self.sync_power()?;
            remaining -= step;
        }
        Ok(())
    }

    fn run_firmware(&mut self, ms: i64) -> Result<()> {
        let ms = ms.max(0);
        self.sync_power()?;
        if let Some(left) = &mut self.left {
            // The lenses are separate processes, so a slice runs both at once and then exchanges
            // their UART bytes. The slice is short enough for firmware request/response timers.
            const SLICE_MS: usize = 20;
            for slice in (0..ms).step_by(SLICE_MS) {
                let duration = (ms - slice).min(SLICE_MS as i64);
                let right = &mut self.runner;
                let other = &mut *left;
                std::thread::scope(|scope| {
                    let other = scope.spawn(move || other.run_firmware(duration));
                    let ran = right.run_for(duration as f64 / 1000.0);
                    ran.and(other.join().expect("left lens thread"))
                })?;
                relay_uart(&self.runner, &left.runner, &mut self.uart_link_offsets[0])?;
                relay_uart(&left.runner, &self.runner, &mut self.uart_link_offsets[1])?;
            }
        } else if ms > 0 {
            self.runner.run_for(ms as f64 / 1000.0)?;
        }
        if ms > 0 {
            let vms = self.runner.virtual_ms() as i64;
            self.time_ms = if vms > 0 { vms } else { self.time_ms + ms };
        }
        self.collect_logs();
        self.follow_restart()?;
        self.drop_link_after_restart()
    }

    /// Takes a lens whose firmware reset the chip through its boot, while time runs on.
    fn follow_restart(&mut self) -> Result<()> {
        match self.restart {
            Restart::Requested => {
                // The bootloader, not the application, runs next while an update waits.
                if self.ota_check_at.is_some() {
                    return Ok(());
                }
                let entry = (
                    self.runner.read_u32(APP_BASE)?,
                    self.runner.read_u32(APP_BASE + 4)?,
                );
                self.reset_chip(APP_BASE, entry)?;
                self.restart = Restart::Booting;
                self.restarted = true;
            }
            Restart::Booting if self.ble_ready => {
                self.runner.shell(LOG_ON_COMMAND)?;
                self.restart = Restart::LogSwitchSent;
            }
            Restart::LogSwitchSent if self.log_on_acked => {
                self.runner.enqueue_touch_report(&GLASSES_WORN_REPORT)?;
                self.restart = Restart::None;
            }
            _ => {}
        }
        Ok(())
    }

    /// The phone keeps one link state for the pair, so a lens that restarts takes the other
    /// lens's link down with it.
    fn drop_link_after_restart(&mut self) -> Result<()> {
        if self.runner.left_lens == Some(true) {
            return Ok(());
        }
        let right = std::mem::take(&mut self.restarted);
        let left = self
            .left
            .as_mut()
            .is_some_and(|left| std::mem::take(&mut left.restarted));
        for (lens, restarted) in [("right", right), ("left", left)] {
            if restarted {
                self.emit(
                    self.time_ms,
                    "boot",
                    "reboot",
                    json!({"reason": "system_reset", "lens": lens}),
                );
            }
        }
        if right || left {
            self.authorized = false;
        }
        // The first lens to restart ends the link; the other one may already be booting.
        if right || left {
            self.end_phone_link(!right, !left)?;
        }
        Ok(())
    }

    /// A controller reset ends the phone link without a restart of the firmware.
    fn drop_link_after_controller_reset(&mut self) -> Result<()> {
        let right = std::mem::take(&mut self.controller_reset);
        let left = self
            .left
            .as_mut()
            .is_some_and(|left| std::mem::take(&mut left.controller_reset));
        if !(right || left) || !self.phone_linked() {
            return Ok(());
        }
        self.authorized = false;
        self.emit(
            self.time_ms,
            "ble",
            "phone_link_down",
            json!({"reason": "controller_reset", "lens": if right { "right" } else { "left" }}),
        );
        self.end_phone_link(!right, !left)
    }

    fn phone_linked(&self) -> bool {
        self.ble_phone_ready || self.left.as_ref().is_some_and(|left| left.ble_phone_ready)
    }

    /// Ends the link of both lenses. A lens that lost it by itself is not told.
    fn end_phone_link(&mut self, tell_right: bool, tell_left: bool) -> Result<()> {
        self.end_lens_link(tell_right)?;
        match &mut self.left {
            Some(left) => left.end_lens_link(tell_left),
            None => Ok(()),
        }
    }

    fn end_lens_link(&mut self, tell: bool) -> Result<()> {
        self.ota.abandoned();
        if !std::mem::take(&mut self.ble_phone_ready) || !tell {
            return Ok(());
        }
        let handle = BLE_CONN_HANDLE.to_le_bytes();
        // Disconnection Complete: the remote user ended the connection.
        self.runner
            .hci_inject(&[0x04, 0x05, 0x04, 0x00, handle[0], handle[1], 0x13])
    }

    /// The phone closed its connection to one lens, or to both without a `lens`.
    fn phone_disconnected(&mut self, payload: &Map<String, Value>) -> Result<()> {
        if payload.contains_key("lens") {
            self.input_lens(payload)?.end_lens_link(true)?;
        } else {
            self.end_phone_link(true, true)?;
        }
        if !self.ble_phone_ready {
            self.authorized = false;
        }
        // The firmware takes the end of the link before a phone can connect again.
        self.run_firmware(100)
    }

    /// Drain firmware BLE notifications produced during autonomous execution.
    pub fn pump_wire_out(&mut self) -> Result<()> {
        self.collect_pair_notifications()?;
        self.drop_link_after_controller_reset()?;
        if self.take_pending_update()? {
            self.inject("ota_reboot", &json!({"lens":"right"}))?;
        }
        if let Some(left) = &mut self.left
            && left.take_pending_update()?
        {
            self.inject("ota_reboot", &json!({"lens":"left"}))?;
        }
        Ok(())
    }

    fn take_pending_update(&mut self) -> Result<bool> {
        use crate::g2::ota;
        if self.ota_check_at.is_none_or(|at| at > self.time_ms) {
            return Ok(false);
        }
        // Auxiliary components also return UPDATING. Only the application
        // sets the bootloader's persistent update flag.
        let flag = self
            .runner
            .read_u32(ota::APOLLO_UPDATE_FLAG_ADDRESS.into())?;
        self.ota_check_at = None;
        Ok(flag == ota::UPDATE_FLAG)
    }

    fn collect_pair_notifications(&mut self) -> Result<Vec<(String, Vec<u8>)>> {
        let mut outgoing = self.collect_ble_notifications()?;
        if let Some(left) = &mut self.left {
            outgoing.extend(left.collect_ble_notifications()?);
            self.events.extend(
                left.events
                    .drain(..)
                    .filter(|event| event.kind == "wire_out"),
            );
        }
        Ok(outgoing)
    }

    pub fn inject(&mut self, kind: &str, payload: &Value) -> Result<Vec<(String, Vec<u8>)>> {
        let k = kind.trim().to_ascii_lowercase().replace('-', "_");
        let p = payload.as_object().cloned().unwrap_or_default();
        let get_i = |key: &str, default: i64| p.get(key).and_then(Value::as_i64).unwrap_or(default);
        let get_b =
            |key: &str, default: bool| p.get(key).and_then(Value::as_bool).unwrap_or(default);
        match k.as_str() {
            "pin" | "gpio" => {
                let pin = p
                    .get("pin")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EmulatorError::protocol("G2 inject pin requires numeric pin"))?;
                self.runner.set_pin_input(pin as u32, get_b("high", true))?;
            }
            "gpio_bank" | "bank" => {
                let bank = p
                    .get("bank")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EmulatorError::protocol("G2 inject gpio_bank requires bank"))?;
                self.runner
                    .set_gpio_input_bank(bank as u32, get_i("bits", 0) as u32)?;
            }
            "touch" | "touch_pin" => {
                if p.contains_key("action")
                    || p.contains_key("gesture")
                    || p.contains_key("mask")
                    || p.contains_key("hex")
                    || p.contains_key("diff_x")
                    || p.contains_key("diffx")
                {
                    self.inject_touch_gesture(&k, &p)?;
                } else {
                    let pin = get_i("pin", 27) as u32;
                    let high = get_b("high", true);
                    self.runner.set_pin_input(pin, high)?;
                    self.emit(
                        self.time_ms,
                        "input",
                        "touch_pin",
                        json!({"pin": pin, "high": high}),
                    );
                }
            }
            "gesture" | "touch_gesture" | "tap" | "click" | "double" | "double_tap"
            | "double_click" | "long" | "long_press" | "hold" | "click_then_long"
            | "tap_then_long" | "swipe" | "swipe_left" | "swipe_right" | "slide_left"
            | "slide_right" | "swipe_up" | "swipe_down" | "scroll_up" | "scroll_down" | "press"
            | "touch_down" | "release" | "touch_up" | "triple" | "triple_click" | "deca_click"
            | "touch_error" => {
                self.inject_touch_gesture(&k, &p)?;
            }
            "input" | "sinput" | "input_event" => {
                let dev = get_i("device", get_i("dev", 0));
                let ev = get_i("event", get_i("event_id", 1));
                let value = get_i("value", 0);
                let prefix = if k == "sinput"
                    || k == "input_event"
                        && p.get("display").and_then(Value::as_bool).unwrap_or(false)
                {
                    "sinput"
                } else {
                    "input"
                };
                let line = format!("{prefix} {dev} {ev} {value}");
                self.runner.shell(&line)?;
                self.emit(self.time_ms, "input", "firmware_input", json!({"command": line, "kind": if prefix == "sinput" {"sinput"} else {"input"}}));
            }
            "imu_reg" | "als_reg" | "i2c_reg" => {
                let (def_iom, def_dev) = match k.as_str() {
                    "imu_reg" => (IMU_IOM, IMU_ADDR as u64),
                    "als_reg" => (ALS_IOM, ALS_ADDR as u64),
                    _ => (0, 0),
                };
                let iom = payload
                    .get("iom")
                    .and_then(Value::as_u64)
                    .unwrap_or(def_iom as u64) as u32;
                let dev = payload
                    .get("addr")
                    .or_else(|| payload.get("device"))
                    .and_then(Value::as_u64)
                    .unwrap_or(def_dev) as u8;
                let reg = payload
                    .get("reg")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EmulatorError::protocol("G2 I2C inject requires reg"))?
                    as u32;
                if k == "i2c_reg" && !p.contains_key("value") {
                    let readback = self.input_lens(&p)?.runner.i2c_hook_read(iom, dev, reg)?;
                    self.emit(
                        self.time_ms,
                        "i2c",
                        "register_read",
                        json!({"iom": iom, "addr": dev, "reg": reg, "readback": readback}),
                    );
                    return Ok(Vec::new());
                }
                let value = payload
                    .get("value")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EmulatorError::protocol("G2 I2C inject requires value"))?
                    as u32;
                let readback = self.runner.i2c_hook_write(iom, dev, reg, value)?;
                self.emit(
                    self.time_ms,
                    "i2c",
                    "register_write",
                    json!({"iom": iom, "addr": dev, "reg": reg, "value": value, "readback": readback}),
                );
            }
            "als" | "light" | "ambient_light" => {
                let lux = p
                    .get("lux")
                    .or_else(|| p.get("light"))
                    .or_else(|| p.get("value"))
                    .and_then(json_i64)
                    .filter(|lux| (0..=4095).contains(lux))
                    .ok_or_else(|| EmulatorError::protocol("G2 als requires lux from 0 to 4095"))?;
                self.set_board_input_on_both(&format!("iom SetAmbientLight {lux}"))?;
                self.ambient_lux = Some(lux);
                self.emit(self.time_ms, "sensor", "als", json!({"lux": lux}));
            }
            "imu" | "imu_report" => {
                let pitch = p.get("pitch").and_then(Value::as_f64).ok_or_else(|| {
                    EmulatorError::protocol(
                        "G2 imu requires pitch in degrees; imu_reg writes raw sensor registers",
                    )
                })?;
                self.set_head_pitch("imu", pitch)?;
            }
            "head_up" | "headup" | "head_up_event" => {
                // The firmware wakes the dashboard strictly above its head-up angle setting.
                const PAST_THRESHOLD: f64 = 1.0;
                let angle = p.get("angle").and_then(Value::as_f64).unwrap_or(30.0);
                self.set_head_pitch("head_up", angle + PAST_THRESHOLD)?;
            }
            "head_down" | "headdown" | "head_down_event" => {
                let angle = p.get("angle").and_then(Value::as_f64).unwrap_or(-45.0);
                self.set_head_pitch("head_down", angle)?;
            }
            "battery" | "battery_update" => {
                let percent = |key: &str| match p.get(key).filter(|value| !value.is_null()) {
                    None => Ok(None),
                    Some(value) => json_i64(value)
                        .filter(|percent| (0..=100).contains(percent))
                        .map(Some)
                        .ok_or_else(|| {
                            EmulatorError::protocol(format!(
                                "G2 battery {key} must be a percentage from 0 to 100"
                            ))
                        }),
                };
                let soc = percent("soc")?;
                let right = percent("right")?.or(soc);
                let left = percent("left")?.or(soc);
                if right.is_none() && left.is_none() {
                    return Err(EmulatorError::protocol(
                        "G2 battery requires soc, left, or right",
                    ));
                }
                let charging = p.get("charging").map(|value| json_bool(value, false));
                self.inject_power(right, charging);
                match &mut self.left {
                    Some(lens) => lens.inject_power(left, charging),
                    None => self.modeled_left_percent = left.or(self.modeled_left_percent),
                }
                self.emit(
                    self.time_ms,
                    "sensor",
                    "battery",
                    json!({"right": right, "left": left, "charging": charging}),
                );
            }
            "charging" | "charge" => {
                let charging = p
                    .get("charging")
                    .or_else(|| p.get("value"))
                    .is_none_or(|value| json_bool(value, true));
                self.inject_power(None, Some(charging));
                if let Some(lens) = &mut self.left {
                    lens.inject_power(None, Some(charging));
                }
                self.emit(
                    self.time_ms,
                    "sensor",
                    "charging",
                    json!({"charging": charging}),
                );
            }
            "mic_gain" => {
                let gain = microphone_gain(payload).ok_or_else(|| {
                    EmulatorError::protocol("G2 mic gain requires an integer from 0 to 60")
                })?;
                self.mic_gain = gain;
                if let Some(left) = &mut self.left {
                    left.mic_gain = gain;
                }
                return Ok(Vec::new());
            }
            "mic" | "mic_pcm" | "mic_frame" | "audio_frame" => {
                let lens = if p.get("lens").and_then(Value::as_str) == Some("auto") {
                    if self.left.is_some() {
                        self.left
                            .as_deref_mut()
                            .expect("dual firmware has a left lens")
                    } else {
                        &mut *self
                    }
                } else {
                    self.input_lens(&p)?
                };
                lens.inject_mic(kind, payload, &p)?;
                if lens.runner.left_lens == Some(true) {
                    if let Some(mut event) = lens.events.pop() {
                        event.data["peer"] = json!("g2_l");
                        self.events.push(event);
                    }
                }
                self.run_firmware(20)?;
            }
            "codec_uart" | "codec_rx" | "uart3" => {
                let bytes = if let Some(hex) = p.get("hex").and_then(Value::as_str) {
                    crate::util::hex_to_bytes(hex)?
                } else {
                    p.get("text")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .as_bytes()
                        .to_vec()
                };
                self.runner.inject_codec(&bytes)?;
                let rx_fifo = self
                    .runner
                    .read_u32(UART_BASES[CODEC_UART] + 0xFFC)
                    .unwrap_or(0);
                self.emit(
                    self.time_ms,
                    "audio",
                    "codec_uart_rx",
                    json!({"bytes": bytes.len(), "rx_fifo": rx_fifo, "hex": crate::util::bytes_to_hex(&bytes)}),
                );
            }
            "hey_even" | "hi_even" | "wake" | "wake_word" | "evenai_wake" => {
                let keyword =
                    p.get("keyword")
                        .and_then(Value::as_str)
                        .unwrap_or(if k == "hi_even" {
                            "hi_even"
                        } else {
                            "hey_even"
                        });
                let event_id = match keyword {
                    "hey_even" => HEY_EVEN_EVENT,
                    "hi_even" => HI_EVEN_EVENT,
                    other => {
                        return Err(EmulatorError::protocol(format!(
                            "G2 wake word must be hey_even or hi_even, not {other:?}"
                        )));
                    }
                };
                let count = self.runner.codec_keyword(event_id)?;
                self.emit(
                    self.time_ms,
                    "audio",
                    "codec_keyword",
                    json!({"keyword": keyword, "event_id": event_id, "wake_count": count}),
                );
            }
            "case_lid" | "case" => {
                let lid_status = match p.get("event").and_then(Value::as_str) {
                    Some("open") => Some(1),
                    Some("close") => Some(0),
                    _ => p
                        .get("lid_status")
                        .and_then(Value::as_u64)
                        .filter(|value| *value <= 1),
                }
                .ok_or_else(|| EmulatorError::protocol("G2 case lid requires lid_status 0 or 1"))?;
                let status = CasePoll {
                    lid_status: lid_status as u8,
                    ..self.case_poll
                };
                // The case reports its lid only to the glasses docked in it.
                if self.case_inserted {
                    self.runner.inject_uart(2, &status.uart_packet())?;
                }
                self.case_poll = status;
                self.emit(
                    self.time_ms,
                    "case",
                    "lid",
                    json!({"lid_status": lid_status}),
                );
            }
            "case_insert" | "case_status_poll" => {
                let status = if k == "case_insert" {
                    CasePoll::parse_insert(payload)?
                } else {
                    CasePoll::parse(payload)?
                };
                if k == "case_insert" {
                    if self.input_lens(&p)?.runner.left_lens == Some(true) {
                        let lens = self.left.as_mut().expect("validated left lens");
                        if !lens.case_inserted {
                            lens.case_inserted = true;
                            if self.case_inserted {
                                lens.case_power.dock_with_budget(&status, &self.case_power);
                            } else {
                                lens.case_power.insert(&status);
                            }
                            let mut data = status.insertion_event();
                            data["lens"] = json!("left");
                            self.emit(self.time_ms, "case", "inserted", data);
                            self.case_poll = status;
                        }
                        self.run_firmware(20)?;
                        return self.collect_pair_notifications();
                    }
                }
                if k == "case_status_poll" || !self.case_inserted {
                    self.runner.inject_uart(2, &status.uart_packet())?;
                    self.case_poll = status;
                    if k == "case_insert" {
                        self.case_inserted = true;
                        if let Some(left) = self.left.as_ref().filter(|left| left.case_inserted) {
                            self.case_power.dock_with_budget(&status, &left.case_power);
                        } else {
                            self.case_power.insert(&status);
                        }
                        self.emit(self.time_ms, "case", "inserted", status.insertion_event());
                    }
                }
            }
            "case_remove" => {
                let lens = self.input_lens(&p)?;
                if lens.case_inserted {
                    lens.case_inserted = false;
                    lens.case_power.remove();
                    let mut data = json!({"modeled": true});
                    if lens.runner.left_lens == Some(true) {
                        data["lens"] = json!("left");
                    }
                    self.emit(self.time_ms, "case", "removed", data);
                }
            }
            "uart" => {
                let index = get_i("index", 1).max(0) as usize;
                let bytes = if let Some(hex) = p.get("hex").and_then(Value::as_str) {
                    crate::util::hex_to_bytes(hex)?
                } else {
                    p.get("text")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .as_bytes()
                        .to_vec()
                };
                self.runner.inject_uart(index, &bytes)?;
            }
            "shell" => {
                let line = p
                    .get("line")
                    .or_else(|| p.get("command"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                self.input_lens(&p)?.runner.shell(line)?;
            }
            "ota_reboot" => {
                self.install_pending_ota(&p)?;
                self.ble_phone_ready = false;
                if let Some(left) = &mut self.left {
                    left.ble_phone_ready = false;
                }
                self.authorized = false;
                self.emit(self.time_ms, "ota", "ota_reboot", payload.clone());
            }
            "phone_disconnected" => self.phone_disconnected(&p)?,
            "ota_storage_capture" => {
                self.input_lens(&p)?
                    .runner
                    .cmd("sysbus.mspi SaveOtaStorage", None)?;
            }
            "display_dump" => {
                self.runner.display_dump()?;
                return Ok(Vec::new());
            }
            "advance" => {
                self.advance(get_i("ms", 0))?;
                return self.collect_pair_notifications();
            }
            _ => {
                return Err(EmulatorError::backend(format!(
                    "G2 executor has no verified hardware hook for {kind:?}; supported: pin, gpio_bank, touch/touch_pin, gesture/tap/click/double/long/swipe/triple/press/release, input/sinput, als, imu, head_up, head_down, battery, charging, imu_reg, als_reg, i2c_reg, mic/mic_pcm/mic_frame/audio_frame, mic_gain, codec_uart/uart3, hey_even/hi_even, case_insert, case_remove, case_status_poll, case_lid, uart, shell, display_dump, advance"
                )));
            }
        }
        self.run_firmware(20)?;
        self.collect_pair_notifications()
    }

    fn install_pending_ota(&mut self, payload: &Map<String, Value>) -> Result<()> {
        self.input_lens(payload)?.reset_into_bootloader()?;
        let mut installed = false;
        let mut enabled = false;
        for _ in 0..1000 {
            // UART capture files append across reset. Keep both relay offsets
            // and advance the pair so the peer can answer during startup.
            self.run_firmware(10)?;
            let lens = self.input_lens(payload)?;
            installed |= lens
                .recent_uart
                .iter()
                .any(|line| line.contains("updata firmware success"));
            if lens.ble_ready && !enabled {
                lens.runner.shell(LOG_ON_COMMAND)?;
                enabled = true;
            }
            if installed
                && lens
                    .recent_uart
                    .iter()
                    .any(|line| line.contains("software version: V"))
                && lens
                    .runner
                    .read_u32(crate::g2::ota::APOLLO_UPDATE_FLAG_ADDRESS.into())?
                    == u32::MAX
            {
                if std::env::var("EVEN_G2_CAPTURE_INSTALL").as_deref() == Ok("1") {
                    let response = lens.runner.cmd("sysbus.mspi SaveOtaStorage", None)?;
                    if !response.trim().is_empty() {
                        return Err(EmulatorError::backend(format!("OTA capture: {response}")));
                    }
                }
                return Ok(());
            }
        }
        Err(EmulatorError::backend(
            "G2 bootloader did not confirm installation and startup",
        ))
    }

    fn reset_into_bootloader(&mut self) -> Result<()> {
        use crate::g2::ota;
        if self
            .runner
            .read_u32(ota::APOLLO_UPDATE_FLAG_ADDRESS.into())?
            != ota::UPDATE_FLAG
        {
            return Err(EmulatorError::backend("No staged G2 update"));
        }
        let path = self
            .bundle_path
            .as_ref()
            .ok_or_else(|| EmulatorError::backend("G2 OTA reset requires the original bundle"))?;
        let bundle = ota::parse_bundle_typed(&std::fs::read(path)?)?;
        let boot = &bundle.component_by_name("bootloader")?.payload;
        let sp = u32::from_le_bytes(boot[..4].try_into().unwrap());
        let pc = u32::from_le_bytes(boot[4..8].try_into().unwrap()) & !1;
        let vectors = (
            self.runner.read_u32(0x410000)?,
            self.runner.read_u32(0x410004)?,
        );
        if vectors == (u32::MAX, u32::MAX) || vectors == (0, 0) {
            let file = self.run_dir.join("ota-boot.bin");
            std::fs::write(&file, boot)?;
            let response = self.runner.cmd(
                &format!("sysbus LoadBinary @{} 0x410000", posix(&file)),
                None,
            )?;
            if !response.trim().is_empty() {
                return Err(EmulatorError::backend(format!(
                    "OTA bootloader: {response}"
                )));
            }
        } else if vectors != (sp, pc | 1) {
            return Err(EmulatorError::backend("Unexpected G2 bootloader vectors"));
        }
        self.reset_chip(0x410000, (sp, pc))
    }

    /// Resets the chip into the image whose vector table is at `base`, and forgets what the
    /// firmware had set up before. After the firmware's own reset the core has faulted on the
    /// empty vector table at address 0, and this second reset clears that.
    fn reset_chip(&mut self, base: u64, (sp, pc): (u32, u32)) -> Result<()> {
        self.collect_logs();
        for command in [
            "machine Reset".to_string(),
            format!("cpu VectorTableOffset {base:#x}"),
            format!("cpu SP {sp:#x}"),
            format!("cpu PC {:#x}", pc & !1),
        ] {
            let response = self.runner.cmd(&command, None)?;
            if !response.trim().is_empty() {
                return Err(EmulatorError::backend(format!("G2 reset: {response}")));
            }
        }
        if let Some(left) = self.runner.left_lens {
            self.runner
                .write_u32(0x40010810, if left { 1 << 28 } else { 0 })?;
            self.runner.write_u32(0x40039f14, 1)?;
        }
        self.collect_logs();
        self.restart = Restart::None;
        self.applied_power = None;
        self.ota_check_at = None;
        self.ble_phone_ready = false;
        self.authorized = false;
        self.ble_ready = false;
        self.log_on_acked = false;
        self.recent_uart.clear();
        self.uart_fault = UartFault::default();
        self.frame.get_mut().restart();
        self.frame.get_mut().set_display_on(false);
        self.report_display_power();
        self.fb_dump.get_mut().file = None;
        Ok(())
    }

    fn input_lens(&mut self, payload: &Map<String, Value>) -> Result<&mut Self> {
        match payload.get("lens").and_then(Value::as_str) {
            Some("left" | "g2_l") => self.left.as_deref_mut().ok_or_else(|| {
                EmulatorError::backend("G2 left firmware requires dual firmware mode")
            }),
            Some("right" | "g2_r") | None => Ok(self),
            Some(other) => Err(EmulatorError::protocol(format!(
                "unknown G2 lens {other:?}"
            ))),
        }
    }

    /// Changes the battery of this lens; `run_firmware` hands it to the PMIC model.
    fn inject_power(&mut self, percent: Option<i64>, charging: Option<bool>) {
        let power = self.injected_power.get_or_insert_default();
        power.percent = percent.unwrap_or(power.percent);
        power.charging = charging.unwrap_or(power.charging);
        if let Some(percent) = percent {
            self.case_power.set_lens_soc(percent as u8);
        }
    }

    fn inject_mic(&mut self, kind: &str, payload: &Value, p: &Map<String, Value>) -> Result<()> {
        let (mut bytes, format, format_name) = extract_renode_mic_payload(payload, p)?;
        if bytes.is_empty() {
            return Err(EmulatorError::protocol(
                "G2 mic inject requires non-empty PCM data (data/hex/base64/bytes)",
            ));
        }
        if bytes.len() % 2 != 0 {
            return Err(EmulatorError::backend(format!(
                "G2 mic inject requires PCM16LE data with even byte length; no verified hardware hook for {}-byte mic payload",
                bytes.len()
            )));
        }
        apply_microphone_gain(&mut bytes, self.mic_gain);
        let route_raw = p
            .get("path")
            .or_else(|| p.get("route"))
            .or_else(|| p.get("peripheral"))
            .and_then(Value::as_str)
            .unwrap_or("i2s")
            .trim()
            .to_ascii_lowercase();
        let (base, route) = match route_raw.as_str() {
            "pdm" | "pdm0" | "dmic" | "dmic_pdm" => (PDM0_BASE, "pdm0"),
            "i2s" | "i2s0" | "codec" | "gx8002" | "auto" | "" => (I2S0_BASE, "i2s0"),
            other => {
                return Err(EmulatorError::protocol(format!(
                    "G2 mic inject path must be i2s/i2s0 or pdm/pdm0, got {other:?}"
                )));
            }
        };
        if p.get("clear").and_then(Value::as_bool).unwrap_or(false) {
            self.runner.write_u32(base + AUDIO_HOOK_CTRL, 1)?;
        }
        self.runner
            .write_u32(base + AUDIO_HOOK_FORMAT, format as u32)?;
        let injected_before = self.runner.read_u32(base + AUDIO_HOOK_INJECTED)?;
        if bytes.len() > 512 {
            use base64::Engine;
            for chunk in bytes.chunks(768) {
                let mut padded = chunk.to_vec();
                padded.resize(chunk.len().next_multiple_of(4), 0);
                let encoded = base64::engine::general_purpose::STANDARD.encode(padded);
                self.runner
                    .cmd(&format!("sysbus.{route} PushPcmBase64 \"{encoded}\""), None)
                    .map_err(|_| EmulatorError::backend("Renode mic transfer failed"))?;
            }
        } else {
            let data_register = base + AUDIO_HOOK_DATA;
            let command = bytes
                .chunks(4)
                .map(|chunk| {
                    let mut word = [0; 4];
                    word[..chunk.len()].copy_from_slice(chunk);
                    let word = u32::from_le_bytes(word);
                    format!("sysbus WriteDoubleWord 0x{data_register:x} 0x{word:x}")
                })
                .collect::<Vec<_>>()
                .join("; ");
            self.runner.cmd(&command, None)?;
        }
        let injected = self.runner.read_u32(base + AUDIO_HOOK_INJECTED)?;
        if injected.wrapping_sub(injected_before) as usize != bytes.len().next_multiple_of(4) {
            return Err(EmulatorError::backend(
                "Renode did not queue the complete mic payload",
            ));
        }
        let queued = self.runner.read_u32(base + AUDIO_HOOK_QUEUED).unwrap_or(0);
        let completions = self
            .runner
            .read_u32(base + AUDIO_HOOK_COMPLETIONS)
            .unwrap_or(0);
        let bytes_written = self
            .runner
            .read_u32(base + AUDIO_HOOK_BYTES_WRITTEN)
            .unwrap_or(0);
        self.emit(
            self.time_ms,
            "audio",
            "mic_injected",
            json!({
                "kind": kind,
                "route": route,
                "format": format_name,
                "bytes": bytes.len(),
                "gain": self.mic_gain,
                "hardware": {
                    "base": if route == "pdm0" { "0x40201000" } else { "0x40208000" },
                    "injected_bytes": injected,
                    "queued_bytes": queued,
                    "completions": completions,
                    "bytes_written": bytes_written,
                },
            }),
        );
        Ok(())
    }

    fn inject_touch_gesture(&mut self, kind: &str, p: &Map<String, Value>) -> Result<()> {
        let raw_hex = p.get("hex").and_then(Value::as_str);
        let mut reports: Vec<[u8; 16]> = Vec::new();
        if let Some(hex) = raw_hex {
            let bytes = crate::util::hex_to_bytes(hex)?;
            if bytes.len() != 16 {
                return Err(EmulatorError::protocol(
                    "G2 touch hex report must be 16 bytes",
                ));
            }
            let mut r = [0u8; 16];
            r.copy_from_slice(&bytes);
            reports.push(r);
        } else {
            let action = if matches!(kind, "gesture" | "touch_gesture" | "touch" | "touch_pin") {
                p.get("action")
                    .or_else(|| p.get("gesture"))
                    .and_then(Value::as_str)
                    .unwrap_or("click")
                    .to_string()
            } else if kind == "swipe" {
                let dir = p
                    .get("direction")
                    .or_else(|| p.get("action"))
                    .and_then(Value::as_str)
                    .unwrap_or("left");
                match dir.to_ascii_lowercase().replace('-', "_").as_str() {
                    "right" | "swipe_right" | "slide_right" => "swipe_right".into(),
                    "up" | "swipe_up" | "scroll_up" => "swipe_up".into(),
                    "down" | "swipe_down" | "scroll_down" => "swipe_down".into(),
                    _ => "swipe_left".into(),
                }
            } else {
                kind.to_string()
            };
            let action = action.to_ascii_lowercase().replace('-', "_");
            let (mask, diffx, speed) = match action.as_str() {
                "click" | "tap" | "single" | "single_click" => (0x04u8, 1u8, 0u8),
                "double" | "double_tap" | "double_click" => (0x08, 0, 0),
                "long" | "long_press" | "hold" => (0x10, 0, 0),
                "click_then_long" | "tap_then_long" => (0x10, 2, 0),
                "press" | "touch_down" => (0x01, 0, 0),
                "release" | "touch_up" => (0x02, 0, 0),
                "slide_left" | "swipe_left" | "left" => (0x20, 0, 1),
                "slide_right" | "swipe_right" | "right" => (0x40, 0, 1),
                "swipe_up" | "scroll_up" | "up_roll" => (0x40, 0, 1),
                "swipe_down" | "scroll_down" | "down_roll" => (0x20, 0, 1),
                "deca_click" | "deca" => (0x04, 10, 0),
                "touch_error" | "error" | "invalid" => (0x80, 0, 0),
                "triple" | "triple_click" => {
                    let prox = p.get("prox").and_then(Value::as_u64).unwrap_or(0) as u8;
                    let speed = p.get("speed").and_then(Value::as_u64).unwrap_or(0) as u8;
                    let mut r = [0u8; 16];
                    r[0] = prox;
                    r[1] = 0x04;
                    r[2] = p
                        .get("diff_x")
                        .or_else(|| p.get("diffx"))
                        .and_then(Value::as_u64)
                        .unwrap_or(1) as u8;
                    r[3] = speed;
                    reports.push(r);
                    reports.push(r);
                    reports.push(r);
                    (0x04, 1, 0)
                }
                other => {
                    return Err(EmulatorError::protocol(format!(
                        "unknown G2 touch gesture {other:?}"
                    )));
                }
            };
            if action != "triple" && action != "triple_click" {
                let prox = p.get("prox").and_then(Value::as_u64).unwrap_or(0) as u8;
                let mask = p.get("mask").and_then(Value::as_u64).unwrap_or(mask as u64) as u8;
                let diffx = p
                    .get("diff_x")
                    .or_else(|| p.get("diffx"))
                    .and_then(Value::as_u64)
                    .unwrap_or(diffx as u64) as u8;
                let speed = p
                    .get("speed")
                    .and_then(Value::as_u64)
                    .unwrap_or(speed as u64) as u8;
                let mut r = [0u8; 16];
                r[0] = prox;
                r[1] = mask;
                r[2] = diffx;
                r[3] = speed;
                reports.push(r);
            }
        }
        let count = reports.len();
        for r in &reports {
            self.runner.enqueue_touch_report(r)?;
        }
        let first = reports.first().copied().unwrap_or([0u8; 16]);
        self.emit(
            self.time_ms,
            "input",
            "touch_gesture",
            json!({
                "kind": kind,
                "reports": count,
                "mask": first[1],
                "diff_x": first[2],
                "speed": first[3],
                "hex": crate::util::bytes_to_hex(&first),
            }),
        );
        Ok(())
    }

    /// The GATT writes that carry `data`: one per `aa` frame. Bytes that are no whole frame go out
    /// as they are, because a phone may write anything and the firmware judges it.
    fn split_phone_aa_frames(mut data: &[u8]) -> Vec<&[u8]> {
        let mut writes = Vec::new();
        while !data.is_empty() {
            let len = match data {
                [crate::g2::frame::MAGIC, _, _, len, total, serial, _, _, ..]
                    if *len > 0
                        && (1..=*total).contains(serial)
                        && data.len() >= 8 + *len as usize =>
                {
                    8 + *len as usize
                }
                _ => data.len(),
            };
            let (write, rest) = data.split_at(len);
            writes.push(write);
            data = rest;
        }
        writes
    }

    fn acl_att_packet(att: &[u8]) -> Vec<u8> {
        let l2cap_len = (att.len() as u16 + 4).to_le_bytes();
        let acl_len = l2cap_len;
        let mut packet = Vec::with_capacity(9 + att.len());
        packet.push(0x02); // HCI ACL data packet type
        // Controller-to-host ACL handle field with PB=0x2 (first automatically flushable).
        packet.extend_from_slice(&(BLE_CONN_HANDLE | 0x2000).to_le_bytes());
        packet.extend_from_slice(&acl_len);
        packet.extend_from_slice(&(att.len() as u16).to_le_bytes()); // L2CAP length
        packet.extend_from_slice(&0x0004u16.to_le_bytes()); // ATT fixed channel
        packet.extend_from_slice(att);
        packet
    }

    fn att_write(handle: u16, value: &[u8], command: bool) -> Vec<u8> {
        let mut att = Vec::with_capacity(3 + value.len());
        att.push(if command { 0x52 } else { 0x12 });
        att.extend_from_slice(&handle.to_le_bytes());
        att.extend_from_slice(value);
        Self::acl_att_packet(&att)
    }

    fn collect_ble_notifications(&mut self) -> Result<Vec<(String, Vec<u8>)>> {
        let mut out = Vec::new();
        // Process capture lines, driving the phone side of SMP when the firmware asks for a
        // security procedure. The firmware waits for a Pairing Request after its Security Request.
        for _ in 0..16 {
            let lines = self
                .ble_capture_log
                .read_new_lines(&self.run_dir.join("em9305_capture.log"));
            if lines.is_empty() {
                break;
            }
            let mut smp_seen = false;
            for line in &lines {
                if line.starts_with("HCI_CMD opcode=0x0c03") {
                    self.controller_reset = true;
                    continue;
                }
                let Some(hex) = line.strip_prefix("ACL_TX ") else {
                    continue;
                };
                let Ok(pkt) = crate::util::hex_to_bytes(hex.trim()) else {
                    continue;
                };
                // [0]=0x02 type, [1..3]=handle, [3..5]=dlen, [5..7]=l2cap len, [7..9]=CID, [9..]=payload.
                if pkt.len() < 10
                    || pkt[0] != 0x02
                    || usize::from(u16::from_le_bytes([pkt[3], pkt[4]])) != pkt.len() - 5
                    || usize::from(u16::from_le_bytes([pkt[5], pkt[6]])) != pkt.len() - 9
                {
                    continue;
                }
                let cid = u16::from_le_bytes([pkt[7], pkt[8]]);
                if cid == 0x0006 {
                    smp_seen = true;
                    self.respond_smp(&pkt[9..])?;
                    continue;
                }
                if cid != 0x0004 || pkt.len() < 12 {
                    continue;
                }
                let att = &pkt[9..];
                if !matches!(att[0], 0x1b | 0x1d) || att.len() < 3 {
                    continue;
                }
                let handle = u16::from_le_bytes([att[1], att[2]]);
                let value = att[3..].to_vec();
                let (channel, coordinates) = match (self.runner.left_lens, handle) {
                    (Some(true), BLE_LEFT_MIC_HANDLE) => {
                        ("g2_l", wire::GattCoordinates::g2_left_mic_notify())
                    }
                    (Some(true), BLE_EUS_NOTIFY_HANDLE) => {
                        ("g2_l", wire::GattCoordinates::g2_left_command_notify())
                    }
                    (_, BLE_EUS_NOTIFY_HANDLE) => {
                        ("g2_r", wire::GattCoordinates::g2_right_notify())
                    }
                    (Some(true), BLE_OTA_NOTIFY_HANDLE) => (
                        "g2_l_ota",
                        wire::GattCoordinates::for_outgoing("g2", "g2_l_ota", &value),
                    ),
                    (None | Some(false), BLE_OTA_NOTIFY_HANDLE) => (
                        "g2_r_ota",
                        wire::GattCoordinates::for_outgoing("g2", "g2_r_ota", &value),
                    ),
                    (Some(true), BLE_FILE_NOTIFY_HANDLE) => (
                        "g2_l_file",
                        wire::GattCoordinates::for_outgoing("g2", "g2_l_file", &value),
                    ),
                    (None | Some(false), BLE_FILE_NOTIFY_HANDLE) => (
                        "g2_r_file",
                        wire::GattCoordinates::for_outgoing("g2", "g2_r_file", &value),
                    ),
                    _ => continue,
                };
                if handle == BLE_LEFT_MIC_HANDLE && self.runner.left_lens == Some(true) {
                    self.mic_packet_ms = Some(self.time_ms);
                }
                if handle == BLE_OTA_NOTIFY_HANDLE
                    && let Some(ack) = crate::g2::ota::parse_ota_ack(&value)
                {
                    self.ota.acknowledged(&ack);
                    if self.config.g2_ota_reboot
                        && ack.opcode == crate::g2::ota::OP_END
                        && matches!(ack.status, 8 | 9)
                    {
                        self.ota_check_at = Some(self.time_ms + 1000);
                    }
                }
                let data = wire::wire_out_data(channel, &value, coordinates, None);
                self.emit(self.time_ms, "tx", "wire_out", data);
                if handle == BLE_EUS_NOTIFY_HANDLE
                    && let Some(authorized) = devcfg_auth_result(&value)
                {
                    self.authorized = authorized;
                }
                out.push((channel.to_string(), value));
            }
            if !smp_seen {
                break;
            }
        }
        Ok(out)
    }

    fn acl_smp_packet(smp: &[u8]) -> Vec<u8> {
        let acl_len = (smp.len() as u16 + 4).to_le_bytes();
        let l2cap_len = (smp.len() as u16).to_le_bytes();
        let mut packet = Vec::with_capacity(9 + smp.len());
        packet.push(0x02);
        packet.extend_from_slice(&(BLE_CONN_HANDLE | 0x2000).to_le_bytes());
        packet.extend_from_slice(&acl_len);
        packet.extend_from_slice(&l2cap_len);
        packet.extend_from_slice(&0x0006u16.to_le_bytes());
        packet.extend_from_slice(smp);
        packet
    }

    fn respond_smp(&mut self, smp: &[u8]) -> Result<()> {
        let Some(&op) = smp.first() else {
            return Ok(());
        };
        // Central Pairing Request: Just Works legacy pairing with bonding.
        const PAIRING_REQUEST: [u8; 7] = [0x01, 0x03, 0x00, 0x01, 0x10, 0x01, 0x01];
        const RANDOM: [u8; 16] = [
            0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e,
            0x0f, 0x10,
        ];
        match op {
            // Security Request from peripheral -> central Pairing Request.
            0x0b => {
                self.runner
                    .hci_inject(&Self::acl_smp_packet(&PAIRING_REQUEST))?;
            }
            // Pairing Response from peripheral -> initiator Pairing Confirm.
            0x02 if smp.len() >= 7 => {
                let confirm = super::smp::legacy_confirm(
                    &PAIRING_REQUEST,
                    &smp[..7],
                    BLE_PHONE_ADDR_TYPE,
                    BLE_PHONE_ADDR,
                    BLE_G2_ADDR_TYPE,
                    BLE_G2_ADDR,
                    RANDOM,
                );
                let mut pdu = Vec::with_capacity(17);
                pdu.push(0x03);
                // SMP transmits the 128-bit confirm value least-significant octet first.
                pdu.extend(confirm.iter().rev().copied());
                self.runner.hci_inject(&Self::acl_smp_packet(&pdu))?;
            }
            // Pairing Confirm from peripheral -> initiator Pairing Random.
            0x03 => {
                let mut pdu = Vec::with_capacity(17);
                pdu.push(0x04);
                pdu.extend_from_slice(&RANDOM);
                self.runner.hci_inject(&Self::acl_smp_packet(&pdu))?;
            }
            // Pairing Random from peripheral -> controller reports the link encrypted. The
            // firmware then distributes its LTK and completes its security procedure.
            0x04 => {
                let encrypted = [0x04, 0x08, 0x04, 0x00, 0x40, 0x00, 0x01];
                self.runner.hci_inject(&encrypted)?;
            }
            _ => {}
        }
        if self.runner.left_lens != Some(true) {
            self.run_firmware(100)?;
        }
        Ok(())
    }

    /// Connects the phone to the lens `left` names. The first link takes in both lenses, as the
    /// app connects the pair; a lens whose link ended alone comes back alone.
    fn setup_ble_phone_link(&mut self, left: bool) -> Result<()> {
        let first = !self.phone_linked();
        let link_right = first || !left;
        let link_left = first || left;
        // A lens that restarted hears nothing until its firmware is up again.
        let mut waited = 0;
        while (self.restart != Restart::None
            || self
                .left
                .as_ref()
                .is_some_and(|left| left.restart != Restart::None))
            && waited < BLE_READY_WAIT_MS + LOG_ON_WAIT_MS
        {
            self.run_firmware(STAGE_POLL_MS)?;
            waited += STAGE_POLL_MS;
        }
        // LE Connection Complete: slave role, public peer, handle 0x0040, supervision timeout etc.
        let conn_complete = [
            0x04,
            0x3e,
            0x13,
            0x01,
            0x00,
            0x40,
            0x00,
            0x01,
            BLE_PHONE_ADDR_TYPE,
            BLE_PHONE_ADDR[0],
            BLE_PHONE_ADDR[1],
            BLE_PHONE_ADDR[2],
            BLE_PHONE_ADDR[3],
            BLE_PHONE_ADDR[4],
            BLE_PHONE_ADDR[5],
            0x18,
            0x00,
            0x00,
            0x00,
            0xf4,
            0x01,
            0x00,
        ];
        self.inject_phone_packet(&conn_complete, link_right, link_left)?;
        self.run_firmware(300)?;

        // Phone ATT Exchange MTU Response (247) for the server-initiated Exchange MTU Request.
        let mtu = BLE_ATT_MTU.to_le_bytes();
        let mtu_rsp = Self::acl_att_packet(&[0x03, mtu[0], mtu[1]]);
        self.inject_phone_packet(&mtu_rsp, link_right, link_left)?;
        self.run_firmware(150)?;

        // Enable notifications on 5402 (CCCD handle 0x0845 -> 0x0001) with ATT Write Request.
        let cccd = Self::att_write(BLE_EUS_NOTIFY_CCCD_HANDLE, &[0x01, 0x00], false);
        self.inject_phone_packet(&cccd, link_right, link_left)?;
        if self.left.is_some() {
            self.run_firmware(50)?;
        }
        if let Some(left) = self.left.as_mut().filter(|_| link_left) {
            let mic_cccd = Self::att_write(BLE_LEFT_MIC_CCCD_HANDLE, &[0x01, 0x00], false);
            left.runner.hci_inject(&mic_cccd)?;
        }
        self.run_firmware(250)?;
        let ota_cccd = Self::att_write(BLE_OTA_NOTIFY_CCCD_HANDLE, &[0x01, 0x00], false);
        self.inject_phone_packet(&ota_cccd, link_right, link_left)?;
        self.run_firmware(250)?;
        let file_cccd = Self::att_write(BLE_FILE_NOTIFY_CCCD_HANDLE, &[0x01, 0x00], false);
        self.inject_phone_packet(&file_cccd, link_right, link_left)?;
        self.run_firmware(250)?;

        // Drain link-setup traffic before sending the first application write.
        self.pump_wire_out()?;
        if self.left.is_some() {
            for _ in 0..4 {
                self.run_firmware(100)?;
                self.pump_wire_out()?;
            }
        }
        // The resets of the boot before this link.
        if link_right {
            self.controller_reset = false;
            self.ble_phone_ready = true;
        }
        if let Some(left) = self.left.as_mut().filter(|_| link_left) {
            left.controller_reset = false;
            left.ble_phone_ready = true;
        }
        self.emit(
            self.time_ms,
            "ble",
            "phone_link_up",
            json!({
                "handle": format!("0x{BLE_CONN_HANDLE:04x}"),
                "att_mtu": BLE_ATT_MTU,
                "write_handle": format!("0x{BLE_EUS_WRITE_HANDLE:04x}"),
                "notify_handle": format!("0x{BLE_EUS_NOTIFY_HANDLE:04x}"),
                "cccd_enabled": true,
            }),
        );
        Ok(())
    }

    fn inject_phone_packet(&self, packet: &[u8], right: bool, left: bool) -> Result<()> {
        if right {
            self.runner.hci_inject(packet)?;
        }
        if let Some(left) = self.left.as_ref().filter(|_| left) {
            left.runner.hci_inject(packet)?;
        }
        Ok(())
    }

    /// Writes and runs the firmware until it had time to answer.
    pub fn send_wire(&mut self, channel: &str, data: &[u8]) -> Result<Vec<(String, Vec<u8>)>> {
        // Drop stale notifications so the reply reflects this write.
        let _ = self.collect_pair_notifications()?;
        let ota = channel.trim().to_ascii_lowercase().ends_with("_ota");
        self.write_wire(channel, data)?;
        let awaits_more = Self::split_phone_aa_frames(data)
            .last()
            .is_none_or(|frame| {
                is_incomplete(frame) && (!ota || frame[6] == crate::g2::ota::OTA_SID_BLOCK)
            });
        if !awaits_more {
            self.run_firmware(if ota { 20 } else { 500 })?;
        }
        self.collect_pair_notifications()
    }

    /// Hands each frame to the radio; the next advance runs the firmware on the last one.
    pub fn write_wire(&mut self, channel: &str, data: &[u8]) -> Result<()> {
        let ch = channel.trim().to_ascii_lowercase();
        let write_handle = match ch.as_str() {
            "g2_r" | "g2_l" | "phone" | "glasses" | "wire" | "5401" => BLE_EUS_WRITE_HANDLE,
            "g2_r_ota" => BLE_OTA_WRITE_HANDLE,
            "g2_l_ota" if self.left.is_some() => BLE_OTA_WRITE_HANDLE,
            "g2_r_file" => BLE_FILE_WRITE_HANDLE,
            "g2_l_file" if self.left.is_some() => BLE_FILE_WRITE_HANDLE,
            _ => {
                return Err(EmulatorError::protocol(format!(
                    "unsupported G2 phone wire channel {channel:?}"
                )));
            }
        };
        let frames = Self::split_phone_aa_frames(data);
        if frames.is_empty() {
            return Ok(());
        }
        let to_left = self.left.is_some() && ch.starts_with("g2_l");
        let linked = match &self.left {
            Some(left) if to_left => left.ble_phone_ready,
            _ => self.ble_phone_ready,
        };
        if !linked {
            self.setup_ble_phone_link(to_left)?;
        }
        for (index, frame) in frames.into_iter().enumerate() {
            if index > 0 {
                self.run_firmware(FRAGMENT_INTERVAL_MS)?;
            }
            let packet = Self::att_write(write_handle, frame, true);
            self.emit(
                self.time_ms,
                "ble",
                "phone_att_write",
                json!({
                    "channel": ch,
                    "handle": format!("0x{write_handle:04x}"),
                    "hex": crate::util::bytes_to_hex(frame),
                    "length": frame.len(),
                }),
            );
            if let Some(left) = self
                .left
                .as_ref()
                .filter(|_| matches!(ch.as_str(), "g2_l" | "g2_l_ota" | "g2_l_file"))
            {
                left.runner.hci_inject(&packet)?;
            } else {
                self.runner.hci_inject(&packet)?;
            }
            match ch.as_str() {
                "g2_r_ota" => self.ota.sent(frame),
                "g2_l_ota" => {
                    if let Some(left) = &mut self.left {
                        left.ota.sent(frame);
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn mic_streaming(&self) -> bool {
        self.left.as_ref().is_some_and(|left| {
            left.mic_packet_ms
                .is_some_and(|at| left.time_ms - at < MIC_SILENCE_MS)
        })
    }

    /// The update to show: the lens being written, else the right one.
    fn ota_json(&self) -> Value {
        let right = self.ota.to_json();
        match self.left.as_ref().map(|left| left.ota.to_json()) {
            Some(left) if left["active"] == true && right["active"] != true => left,
            _ => right,
        }
    }

    /// The part of `snapshot` the workbench polls, without a device round trip.
    pub fn readings(&self) -> Value {
        let mut out = self.sensor_inputs();
        out.insert("ota".into(), self.ota_json());
        out.insert(
            "mic".into(),
            json!({"gain": self.mic_gain, "streaming": self.mic_streaming()}),
        );
        Value::Object(out)
    }

    pub fn snapshot(&self) -> Value {
        let st = self.runner.peek_status();
        let capture = self.runner.capture_metadata();
        let frames = capture.get("frames").cloned().unwrap_or(Value::Null);
        let mut ins = st
            .get("executed_instructions")
            .cloned()
            .unwrap_or(Value::Null);
        if let Some(s) = ins.as_str() {
            let parsed = if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
                u64::from_str_radix(hex, 16).ok()
            } else if let Some(hex) = parse_hex_token(s) {
                Some(hex)
            } else {
                s.parse::<u64>().ok()
            };
            ins = parsed.map(Value::from).unwrap_or(Value::Null);
        }
        let mut out = json!({
            "device": "g2",
            "executes_firmware": true,
            "time_ms": self.time_ms,
            // A snapshot reads what it can from a device that no longer answers.
            "frame_seq": self.frame_seq().unwrap_or_else(|_| self.frame.borrow().counter()),
            "boot_stage": self.boot.get().as_str(),
            "ui_started": self.boot.get() == BootStage::FirstFrame,
            "display_on": !self.frame.borrow().display_off,
            "connected": self.phone_linked(),
            "auth": self.authorized,
            "case": {"in_case": u8::from(self.case_inserted), "lid_status": self.case_poll.lid_status, "power": self.case_power.snapshot()},
            "mic": {"gain": self.mic_gain, "streaming": self.mic_streaming()},
            "ota": self.ota_json(),
            "executor": {
                "backend": "renode",
                "pc": st.get("pc"),
                "executed_instructions": ins,
                "firmware_path": posix(&self.main_path),
                "bootloader_path": self.boot_path.as_ref().map(|p| posix(p)),
                "bundle_path": self.bundle_path.as_ref().map(|p| posix(p)),
                "out_dir": st.get("out_dir"),
                "checkpoints": st.get("checkpoints"),
                "threads": st.get("threads"),
                "fault": st.get("fault"),
                "mspi": st.get("mspi"),
                "audio": st.get("audio"),
                "frames": frames,
                "capture": capture,
                "nema": st.get("nema"),
                "nema_cmdlist_bytes": st.get("nema_cmdlist_bytes"),
                "nema_cmdlist_sha256": st.get("nema_cmdlist_sha256"),
                "renode_log_tail": st.get("renode_log_tail"),
                "uart_tail": st.get("uart1_tail"),
                "uart1_bytes": st.get("uart1_bytes"),
                "uart2_bytes": st.get("uart2_bytes"),
                "uart3_bytes": st.get("uart3_bytes"),
                "i2c_hook_log": st.get("i2c_hook_log"),
                "touch_capture_log": st.get("touch_capture_log"),
                "nema_capture_log": st.get("nema_capture_log"),
                "em9305_capture_log": st.get("em9305_capture_log"),
            },
            "pc": st.get("pc"),
            "threads": st.get("threads"),
            "fault": st.get("fault"),
            "checkpoints": st.get("checkpoints"),
            "uart_tail": st.get("uart1_tail"),
        });
        if let Some(out) = out.as_object_mut() {
            out.extend(self.sensor_inputs());
        }
        out
    }

    pub fn status(&self) -> Value {
        let running = self
            .runner
            .proc
            .borrow_mut()
            .as_mut()
            .map(|p| p.is_running())
            .unwrap_or(false);
        json!({
            "device": "g2",
            "running": running,
            "time_ms": self.time_ms,
            "backend": "renode",
            "executes_firmware": true,
            "firmware": posix(&self.main_path),
            "fault": self.uart_fault.status(),
            "boot_stage": self.boot.get().as_str(),
            "ui_started": self.boot.get() == BootStage::FirstFrame,
            "display_on": !self.frame.borrow().display_off,
            "connected": self.phone_linked(),
            "auth": self.authorized,
        })
    }

    /// See `Backend::frame_seq`. One monitor read when the Nema kick count is unchanged;
    /// otherwise a framebuffer dump. A Renode that no longer answers is an error, never the
    /// last frame it drew.
    pub fn frame_seq(&self) -> Result<u64> {
        let mut frame = self.frame.borrow_mut();
        if !self.runner.is_launched() {
            return Ok(frame.counter());
        }
        let kicks = self.runner.nema_kicks()?;
        if !frame.needs_dump(kicks) {
            return Ok(frame.counter());
        }
        self.runner.display_dump()?;
        let mut dump = self.fb_dump.borrow_mut();
        let bytes = dump.read(&self.run_dir.join("fb_a4.bin"))?;
        Ok(frame.record_dump(kicks, bytes))
    }

    pub(super) fn add_logs(&self, logs: &mut DeviceLogs) {
        logs.renode.push(self.run_dir.join("g2.log"));
        logs.firmware.push(self.run_dir.join("uart1.txt"));
        if let Some(left) = &self.left {
            left.add_logs(logs);
        }
    }

    /// See `Backend::check_alive`.
    pub fn check_alive(&self) -> Result<()> {
        self.runner.nema_kicks()?;
        match &self.left {
            Some(left) => left.check_alive(),
            None => Ok(()),
        }
    }

    fn lens_canvas(&self) -> Result<LensCanvas> {
        self.frame_seq()?;
        Ok(match self.frame.borrow().shown() {
            Some(fb) => LensCanvas::from_4bpp(fb),
            None => self.diagnostic_canvas(),
        })
    }

    /// Shown until the firmware draws. Built from state the adapter already holds.
    fn diagnostic_canvas(&self) -> LensCanvas {
        let mut canvas = LensCanvas::default();
        canvas.clear(0);
        canvas.draw_text(
            14,
            14,
            "EVEN G2 - EXECUTOR STATUS (DIAGNOSTIC)",
            15,
            2,
            None,
        );
        let name = self
            .main_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("main.bin");
        canvas.draw_text(
            14,
            42,
            &format!(
                "{} - {} ms virtual - no firmware framebuffer yet - {name}",
                self.boot.get().as_str(),
                self.time_ms
            ),
            12,
            1,
            None,
        );
        let mut y = 58;
        let fault = self.uart_fault.status();
        if !fault.is_null() {
            let text = format!("fault {} @ {}", fault["thread"], fault["pc"]);
            canvas.draw_text(14, y, &text, 14, 1, None);
            y += 14;
        }
        for line in &self.recent_uart {
            canvas.draw_text(14, y, line, 8, 1, Some(94));
            y += 12;
        }
        canvas
    }

    /// The firmware framebuffer as 576x288 4bpp, or the diagnostic canvas while the
    /// firmware has not drawn.
    pub fn frame_4bpp(&self) -> Result<Vec<u8>> {
        self.frame_seq()?;
        Ok(match self.frame.borrow().shown() {
            Some(fb) => fb.to_vec(),
            None => self.diagnostic_canvas().to_4bpp(),
        })
    }

    pub fn frame_png(&self, scale: usize) -> Result<Vec<u8>> {
        self.lens_canvas()?.to_png_default(scale.max(1))
    }

    pub fn drain_events(&mut self) -> Vec<DeviceEvent> {
        self.report_display_power();
        std::mem::take(&mut self.events)
    }

    /// Emits `display`/`power` when the display state changed since the last report: the log,
    /// a new picture (`frame_seq`) or a start can each change it.
    fn report_display_power(&mut self) {
        if let Some(on) = self.frame.get_mut().take_power_change() {
            self.emit(self.time_ms, "display", "power", json!({ "on": on }));
        }
    }

    pub fn list_files(&self) -> Vec<String> {
        let mut out = Vec::new();
        for name in [
            "uart1.txt",
            "em9305_capture.log",
            "i2c_hook.log",
            "touch_capture.log",
            "nema_capture.log",
            "nema_cmdlists.bin",
            "uart3.bin",
            "fb_a4.bin",
            "drawbuf_l8.bin",
            "fb_panel.bin",
            "nor_ff.bin",
            "rom.bin",
        ] {
            if self.run_dir.join(name).is_file() {
                out.push(format!("g2/{name}"));
            }
        }
        out
    }

    pub fn get_file(&self, path: &str) -> Option<Vec<u8>> {
        let prefix = path.strip_prefix("g2/")?;
        if prefix.contains('/') || prefix.contains('\\') || prefix.contains("..") {
            return None;
        }
        std::fs::read(self.run_dir.join(prefix)).ok()
    }
}

/// The payload keys `G2ExecutorAdapter::inject` reads for `kind`, or `None` for a kind it does
/// not take. `inject` ignores other keys, so a test scenario checks its payloads against this.
pub(super) fn payload_keys(kind: &str) -> Option<&'static [&'static str]> {
    Some(match kind {
        "pin" | "gpio" => &["pin", "high"],
        "gpio_bank" | "bank" => &["bank", "bits"],
        "touch" | "touch_pin" => &[
            "pin", "high", "action", "gesture", "hex", "mask", "prox", "diff_x", "diffx", "speed",
        ],
        "gesture" | "touch_gesture" => &[
            "action", "gesture", "hex", "mask", "prox", "diff_x", "diffx", "speed",
        ],
        "swipe" => &[
            "direction", "action", "hex", "mask", "prox", "diff_x", "diffx", "speed",
        ],
        "tap" | "click" | "double" | "double_tap" | "double_click" | "long" | "long_press"
        | "hold" | "click_then_long" | "tap_then_long" | "swipe_left" | "swipe_right"
        | "slide_left" | "slide_right" | "swipe_up" | "swipe_down" | "scroll_up"
        | "scroll_down" | "press" | "touch_down" | "release" | "touch_up" | "triple"
        | "triple_click" | "deca_click" | "touch_error" => {
            &["hex", "mask", "prox", "diff_x", "diffx", "speed"]
        }
        "input" | "sinput" | "input_event" => {
            &["device", "dev", "event", "event_id", "value", "display"]
        }
        "imu_reg" | "als_reg" | "i2c_reg" => &["iom", "addr", "device", "reg", "value"],
        "als" | "light" | "ambient_light" => &["lux", "light", "value"],
        "imu" | "imu_report" => &["pitch"],
        "head_up" | "headup" | "head_up_event" | "head_down" | "headdown" | "head_down_event" => {
            &["angle"]
        }
        "battery" | "battery_update" => &["soc", "left", "right", "charging"],
        "charging" | "charge" => &["charging", "value"],
        "mic_gain" => &["gain"],
        "mic" | "mic_pcm" | "mic_frame" | "audio_frame" => &[
            "lens", "data", "pcm", "payload", "bytes", "hex", "base64", "b64", "frames", "frame",
            "format", "frame_format", "encoding", "pcm_format", "path", "route", "peripheral",
            "clear",
        ],
        "codec_uart" | "codec_rx" | "uart3" => &["hex", "text"],
        "hey_even" | "hi_even" | "wake" | "wake_word" | "evenai_wake" => &["keyword"],
        "case_lid" | "case" => &["event", "lid_status"],
        "case_insert" => &[
            "soc", "charging", "lid_status", "positive_contact", "return_contact", "lens",
        ],
        "case_status_poll" => &["soc", "charging", "lid_status"],
        "case_remove" | "ota_reboot" | "phone_disconnected" | "ota_storage_capture" => &["lens"],
        "uart" => &["index", "hex", "text"],
        "shell" => &["line", "command", "lens"],
        "display_dump" => &[],
        "advance" => &["ms"],
        _ => return None,
    })
}

impl Drop for G2ExecutorAdapter {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn font_install_preserves_existing_nor_data() {
        use std::io::{Read, Seek, SeekFrom, Write};
        let dir = crate::util::create_private_temp_dir("g2-font-test").unwrap();
        let path = dir.join("nor.bin");
        let mut file = std::fs::File::create_new(&path).unwrap();
        file.write_all(&vec![0xff; 0xd00000]).unwrap();
        file.seek(SeekFrom::Start(0x100100)).unwrap();
        file.write_all(b"keep").unwrap();
        super::install_cjk_fonts(&mut file).unwrap();
        file.seek(SeekFrom::Start(0x100100)).unwrap();
        let mut bytes = [0; 4];
        file.read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, b"keep");
        file.seek(SeekFrom::Start(0x700034)).unwrap();
        file.read_exact(&mut bytes).unwrap();
        assert_eq!(u32::from_le_bytes(bytes), 0x80700040);
        drop(file);
        std::fs::remove_dir_all(dir).unwrap();
    }

    use super::{FB4_BYTES, FrameState, G2ExecutorAdapter, UartFault};
    use crate::backend::BootStage;
    use crate::config::EmulatorConfig;
    use serde_json::json;
    use std::path::Path;

    #[test]
    fn uart_fault_details_can_arrive_in_later_slices() {
        let mut fault = UartFault::default();
        fault.observe("Hard fault");
        assert!(fault.status().is_null());
        fault.observe("Fault on thread main");
        assert_eq!(
            fault.status(),
            json!({"thread": "main", "pc": null, "lr": null, "cause": "Hard fault"})
        );
        fault.observe("PC : 0x1234 LR : 0x5678");
        fault.observe("Bus fault at 0x90");
        fault.observe("Fault on thread other");
        fault.observe("PC : 0x4321");
        assert_eq!(
            fault.status(),
            json!({"thread": "main", "pc": "0x1234", "lr": "0x5678", "cause": "Bus fault at 0x90"})
        );
    }

    fn dump(byte: u8) -> Vec<u8> {
        vec![byte; FB4_BYTES]
    }

    #[test]
    fn an_all_zero_dump_is_no_frame_before_the_first_draw_and_a_cleared_lens_after() {
        let mut frame = FrameState::default();
        assert_eq!(
            frame.record_dump(1, &dump(0)),
            0,
            "firmware has not drawn yet"
        );
        assert_eq!(frame.fb, None);
        assert_eq!(frame.record_dump(2, &dump(0x5A)), 1);
        assert_eq!(
            frame.record_dump(3, &dump(0)),
            2,
            "a cleared lens is a new frame"
        );
        assert_eq!(frame.fb, Some(dump(0)));
    }

    #[test]
    fn a_closed_display_shows_a_dark_lens_until_the_firmware_opens_or_draws() {
        let mut frame = FrameState::default();
        frame.set_display_on(false);
        assert_eq!(frame.seq.seq(), 0, "no frame yet, so nothing to darken");
        frame.set_display_on(true);

        assert_eq!(frame.record_dump(1, &dump(0x5A)), 1);
        frame.set_display_on(false);
        frame.set_display_on(false);
        assert_eq!(frame.seq.seq(), 2, "the dark lens is a new frame");
        assert_eq!(frame.shown(), Some(&dump(0)[..]));
        assert_eq!(
            frame.fb,
            Some(dump(0x5A)),
            "the framebuffer keeps the picture"
        );

        frame.set_display_on(true);
        assert_eq!((frame.seq.seq(), frame.shown()), (3, Some(&dump(0x5A)[..])));

        frame.set_display_on(false);
        assert_eq!(
            frame.record_dump(2, &dump(0x5A)),
            4,
            "the same picture keeps it dark"
        );
        assert_eq!(
            frame.record_dump(3, &dump(0x33)),
            5,
            "a new picture means it is on"
        );
        assert_eq!(frame.shown(), Some(&dump(0x33)[..]));
    }

    #[test]
    fn after_a_start_the_counter_is_zero_until_the_firmware_draws_again() {
        let mut frame = FrameState::default();
        assert_eq!(frame.record_dump(1, &dump(0x5A)), 1);
        frame.restart();
        assert_eq!(frame.counter(), 0, "the diagnostic canvas shows again");
        assert_eq!(frame.record_dump(1, &dump(0)), 0, "nothing drawn yet");
        assert_eq!(
            frame.record_dump(2, &dump(0x5A)),
            3,
            "the same picture as before the start is a new frame"
        );
    }

    #[test]
    fn every_display_power_change_is_reported_once() {
        let mut frame = FrameState::default();
        assert_eq!(frame.take_power_change(), None, "starts on");
        frame.set_display_on(false);
        frame.set_display_on(false);
        assert_eq!(frame.take_power_change(), Some(false));
        assert_eq!(frame.take_power_change(), None, "already reported");

        frame.record_dump(1, &dump(0x5A));
        assert_eq!(
            frame.take_power_change(),
            Some(true),
            "a new picture opens the display without a log line"
        );

        frame.set_display_on(false);
        assert_eq!(frame.take_power_change(), Some(false));
        frame.record_dump(2, &dump(0));
        assert_eq!(
            frame.take_power_change(),
            None,
            "the firmware clears the framebuffer as it closes the display"
        );
        frame.display_off = false;
        assert_eq!(
            frame.take_power_change(),
            Some(true),
            "a start clears the flag and must report it"
        );
    }

    #[test]
    fn a_short_dump_is_retried_at_the_same_kick_count() {
        let mut frame = FrameState::default();
        assert_eq!(frame.record_dump(7, &dump(0x11)[..FB4_BYTES - 1]), 0);
        assert!(frame.needs_dump(7), "a short dump must not settle kick 7");
        assert_eq!(frame.record_dump(7, &dump(0x11)), 1);
        assert!(!frame.needs_dump(7));

        assert_eq!(frame.record_dump(8, &dump(0x22)[..FB4_BYTES - 1]), 1);
        assert_eq!(frame.shown(), Some(dump(0x11).as_slice()));
        assert!(frame.needs_dump(8));
        assert_eq!(frame.record_dump(8, &dump(0x22)), 2);
        assert_eq!(frame.shown(), Some(dump(0x22).as_slice()));
    }

    #[test]
    fn ui_started_waits_for_the_first_frame() {
        let dir = crate::util::create_private_temp_dir("even-g2-ui-started-test").unwrap();
        let main = dir.join("main.bin");
        std::fs::write(&main, [0u8; 4]).unwrap();
        let cfg = EmulatorConfig {
            g2_main: Some(main),
            ..Default::default()
        };
        // Never started, so no Renode process runs.
        let adapter = G2ExecutorAdapter::new(&cfg, Path::new("renode"), &dir.join("g2")).unwrap();
        let ui_started = |adapter: &G2ExecutorAdapter| {
            (
                adapter.status()["ui_started"].clone(),
                adapter.snapshot()["ui_started"].clone(),
            )
        };

        adapter.boot.set(BootStage::UiStart);
        assert_eq!(
            ui_started(&adapter),
            (json!(false), json!(false)),
            "the UI start command alone has drawn nothing"
        );
        adapter.boot.set(BootStage::FirstFrame);
        assert_eq!(ui_started(&adapter), (json!(true), json!(true)));

        drop(adapter);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
