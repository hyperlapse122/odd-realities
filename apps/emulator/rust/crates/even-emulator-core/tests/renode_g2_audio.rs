//! G2 Renode audio/mic hardware-boundary verification on the shipped 2.5.0.14 firmware.
//!
//! Covers the GX8002 BUXX UART3 responder, Apollo510 I2S0 two-stage RX DMA consuming injected
//! PCM into the firmware's own capture buffers, firmware LC3/raw-mic packet processing evidence
//! (decoded mono buffer, packet sequence counter, logs), PDM0 DMA readback, and the
//! mic/mic_pcm/mic_frame/audio_frame adapter inject aliases (hex/base64/bytes + format).
//! Tests skip cleanly when Renode or the shipped G2 bundle is unavailable.

use even_emulator_core::backend::renode::g2::G2ExecutorAdapter;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::util::{bytes_to_hex, create_private_temp_dir, hex_to_bytes};
use serde_json::{Value, json};
use std::path::PathBuf;

mod common;

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = if (crc & 1) != 0 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn buxx_requests(data: &[u8]) -> Vec<(u8, u8)> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos + 14 <= data.len() {
        if &data[pos..pos + 4] != b"BUXX" {
            pos += 1;
            continue;
        }
        let nr = data[pos + 4];
        let typ = data[pos + 5];
        let len = u16::from_le_bytes([data[pos + 8], data[pos + 9]]) as usize;
        let total = 14 + len;
        if pos + total > data.len() || len > 64 {
            break;
        }
        let hcrc = u32::from_le_bytes([
            data[pos + 10],
            data[pos + 11],
            data[pos + 12],
            data[pos + 13],
        ]);
        if hcrc == crc32(&data[pos..pos + 10]) {
            out.push((nr, typ));
        }
        pos += total;
    }
    out
}

fn last_mic_event(adapter: &G2ExecutorAdapter) -> Value {
    adapter
        .events
        .iter()
        .rev()
        .find(|e| e.kind == "mic_injected")
        .map(|e| e.data.clone())
        .expect("mic_injected event")
}

fn status_audio(adapter: &G2ExecutorAdapter) -> Value {
    adapter
        .runner
        .peek_status()
        .get("audio")
        .cloned()
        .unwrap_or(Value::Null)
}

fn pcm_mono_pattern(samples: usize) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(samples * 2);
    for i in 0..samples {
        let v = (((i * 997) % 2048) as i32 - 1024) * 2; // even signed 16-bit values
        let s = v as i16;
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    bytes
}

struct AdapterGuard {
    adapter: Option<G2ExecutorAdapter>,
    run_dir: PathBuf,
}

impl AdapterGuard {
    fn new(adapter: G2ExecutorAdapter, run_dir: PathBuf) -> Self {
        Self {
            adapter: Some(adapter),
            run_dir,
        }
    }
    fn get(&mut self) -> &mut G2ExecutorAdapter {
        self.adapter.as_mut().expect("adapter present")
    }
}

impl Drop for AdapterGuard {
    fn drop(&mut self) {
        if let Some(mut adapter) = self.adapter.take() {
            adapter.stop();
        }
        let _ = std::fs::remove_dir_all(&self.run_dir);
    }
}

#[test]
fn g2_audio_i2s_pdm_mic_injection_firmware_consumption() {
    let Some(bundle) = common::g2_bundle_fixture("G2 audio Renode test") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail("G2 audio Renode test: renode executable not found");
        return;
    };
    let run_dir = create_private_temp_dir("even-g2-audio").expect("temp dir");
    let mut adapter = G2ExecutorAdapter::new(&cfg, &renode, &run_dir).expect("create adapter");
    adapter.start().expect("start G2 Renode backend");
    let mut guard = AdapterGuard::new(adapter, run_dir.clone());

    guard
        .get()
        .inject("shell", &json!({"line": "AT^LOGTYPE UART -d/STORE_UART"}))
        .expect("enable UART logs");
    common::wait_until(guard.get(), "G2 audio UART log switch", 1000, 50, |_| {
        std::fs::read_to_string(run_dir.join("uart1.txt"))
            .unwrap_or_default()
            .contains("log type set")
    });
    guard
        .get()
        .inject("shell", &json!({"line": "codec open"}))
        .expect("codec open shell command");
    // The UART logs are cheap to read and the status read is not, so the status is read only
    // once the codec answered.
    common::wait_until(guard.get(), "G2 codec open responses", 2000, 50, |adapter| {
        let uart1 = std::fs::read_to_string(run_dir.join("uart1.txt")).unwrap_or_default();
        let uart3 = std::fs::read(run_dir.join("uart3.bin")).unwrap_or_default();
        uart1.contains("DMICOpen success")
            && uart1.contains("I2SOutputCtrl success: ON")
            && uart3.starts_with(b"BUXX")
            && {
                let audio = status_audio(adapter);
                audio["i2s"]["regs"]["datacfg"] == "0x7f0801a2"
                    && audio["i2s"]["hooks"]["completions"].as_u64().unwrap_or(0) > 0
            }
    });

    let uart3 = std::fs::read(run_dir.join("uart3.bin")).unwrap_or_default();
    assert_eq!(
        &uart3[..4.min(uart3.len())],
        b"BUXX",
        "uart3 capture is not BUXX framed"
    );
    let requests = buxx_requests(&uart3);
    assert!(
        requests.iter().any(|&(nr, typ)| nr == 0x0C && typ == 1),
        "missing DMICOpen BUXX request in {uart3:?}"
    );
    assert!(
        requests.iter().any(|&(nr, typ)| nr == 0x0F && typ == 1),
        "missing I2SOutputCtrl BUXX request in {uart3:?}"
    );
    let uart1 = std::fs::read_to_string(run_dir.join("uart1.txt")).unwrap_or_default();
    assert!(
        uart1.contains("DMICOpen success") && uart1.contains("I2SOutputCtrl success: ON"),
        "codec host did not observe UART3 BUXX responses: {uart1}"
    );

    let audio0 = status_audio(guard.get());
    assert_eq!(
        audio0["gx8002"]["dmic_open"], true,
        "GX8002 DMICOpen state missing: {audio0}"
    );
    assert_eq!(
        audio0["gx8002"]["i2s_output_on"], true,
        "GX8002 I2S output state missing: {audio0}"
    );
    assert!(
        audio0["gx8002"]["requests"].as_u64().unwrap_or(0) >= 2
            && audio0["gx8002"]["responses"].as_u64().unwrap_or(0) >= 2,
        "GX8002 BUXX request/response counters missing: {audio0}"
    );

    assert_eq!(
        audio0["i2s"]["regs"]["datacfg"], "0x7f0801a2",
        "unexpected I2SDATACFG readback: {audio0}"
    );
    assert_eq!(
        audio0["i2s"]["regs"]["ctl"], "0x00000010",
        "I2S RXEN not enabled: {audio0}"
    );
    assert_eq!(
        audio0["i2s"]["regs"]["dmacfg"], "0x01000023",
        "unexpected I2S DMACFG readback: {audio0}"
    );
    let i2s_completions0 = audio0["i2s"]["hooks"]["completions"].as_u64().unwrap_or(0);
    let i2s_written0 = audio0["i2s"]["hooks"]["bytes_written"]
        .as_u64()
        .unwrap_or(0);
    let i2s_injected0 = audio0["i2s"]["hooks"]["injected_bytes"]
        .as_u64()
        .unwrap_or(0);
    let fw_seq0 = audio0["firmware"]["mic_packet_seq"].as_u64().unwrap_or(0);
    assert!(
        i2s_completions0 > 0,
        "I2S DMA completions missing: {audio0}"
    );
    assert!(i2s_written0 > 0, "I2S DMA bytes_written missing: {audio0}");

    let clear = true;
    guard
        .get()
        .inject(
            "mic",
            &json!({"hex": "00000400", "format": "pcm16le", "clear": clear}),
        )
        .expect("mic hex inject");
    let ev = last_mic_event(guard.get());
    assert_eq!(ev["route"], "i2s0");
    assert_eq!(ev["format"], "pcm16le");
    assert_eq!(ev["bytes"], 4);
    assert_eq!(ev["hardware"]["queued_bytes"], 4);

    guard
        .get()
        .inject(
            "mic_frame",
            &json!({"data": "b64:AAQABA==", "frame_format": "pcm16le", "clear": clear}),
        )
        .expect("mic_frame base64 inject");
    let ev = last_mic_event(guard.get());
    assert_eq!(ev["bytes"], 4);
    assert_eq!(ev["format"], "pcm16le");

    guard
        .get()
        .inject(
            "audio_frame",
            &json!({"data": [0, 4, 0, 4], "encoding": "stereo16le", "clear": clear}),
        )
        .expect("audio_frame bytes inject");
    let ev = last_mic_event(guard.get());
    assert_eq!(ev["bytes"], 4);
    assert_eq!(ev["format"], "stereo16le");

    let pcm = pcm_mono_pattern(1600); // 3200 bytes = 2 x 1600-byte I2S DMA buffers
    guard
        .get()
        .inject("mic_gain", &json!({"gain": 60}))
        .unwrap();
    guard
        .get()
        .inject(
            "mic_pcm",
            &json!({"data": pcm, "format": "pcm16le", "clear": clear}),
        )
        .expect("mic_pcm hardware inject");
    let ev = last_mic_event(guard.get());
    assert_eq!(ev["bytes"], 3200);
    assert_eq!(ev["route"], "i2s0");
    assert_eq!(ev["gain"], 60);
    let full_mono: Vec<_> = pcm_mono_pattern(1600)
        .chunks_exact(2)
        .flat_map(|sample| (i16::from_le_bytes([sample[0], sample[1]]) * 2).to_le_bytes())
        .collect();
    let prefix0 = &full_mono[..8];
    let prefix1 = &full_mono[800 * 2..800 * 2 + 8];
    let mut audio1 = status_audio(guard.get());
    let mut matched = false;
    for _ in 0..20 {
        let mono_hex = audio1["firmware"]["mono_pcm_hex"].as_str().unwrap_or("");
        let mono = hex_to_bytes(mono_hex).unwrap_or_default();
        if mono.len() >= 8 && (&mono[..8] == prefix0 || &mono[..8] == prefix1) {
            matched = true;
            break;
        }
        guard
            .get()
            .advance(10)
            .expect("poll I2S DMA/firmware processing");
        audio1 = status_audio(guard.get());
    }
    let mono_hex = audio1["firmware"]["mono_pcm_hex"].as_str().unwrap_or("");
    assert!(
        matched,
        "firmware decoded mono PCM never matched injected I2S samples: got {mono_hex}, expected {} or {}; audio={audio1}",
        bytes_to_hex(prefix0),
        bytes_to_hex(prefix1)
    );
    guard
        .get()
        .inject("mic_gain", &json!({"gain": 30}))
        .unwrap();
    let i2s_completions1 = audio1["i2s"]["hooks"]["completions"].as_u64().unwrap_or(0);
    let i2s_written1 = audio1["i2s"]["hooks"]["bytes_written"]
        .as_u64()
        .unwrap_or(0);
    let i2s_injected1 = audio1["i2s"]["hooks"]["injected_bytes"]
        .as_u64()
        .unwrap_or(0);
    let fw_seq1 = audio1["firmware"]["mic_packet_seq"].as_u64().unwrap_or(0);
    assert!(
        i2s_injected1 >= i2s_injected0 + 3212,
        "I2S injected byte counter did not advance: {audio1}"
    );
    assert!(
        i2s_completions1 > i2s_completions0 && i2s_written1 >= i2s_written0 + 3200,
        "I2S DMA did not consume the two injected buffers: {audio1}"
    );
    assert!(
        fw_seq1 > fw_seq0,
        "firmware LC3/raw-mic packet sequence did not advance: {audio1}"
    );
    assert_eq!(
        audio1["firmware"]["mono_pcm_nonzero"], true,
        "firmware mono PCM buffer is zero: {audio1}"
    );

    common::wait_until(guard.get(), "G2 codec audio check pass", 3000, 50, |_| {
        std::fs::read_to_string(run_dir.join("uart1.txt"))
            .unwrap_or_default()
            .contains("codec audio check pass")
    });
    let uart1 = std::fs::read_to_string(run_dir.join("uart1.txt")).unwrap_or_default();
    assert!(
        uart1.contains("codec audio check pass"),
        "firmware audio check did not pass: {uart1}"
    );
    let st = guard.get().runner.peek_status();
    assert_eq!(st["checkpoints"]["codec_dmic_open"], true);
    assert_eq!(st["checkpoints"]["codec_i2s_output_on"], true);
    assert_eq!(st["checkpoints"]["codec_audio_check_pass"], true);
    assert!(
        st["fault"].is_null(),
        "firmware faulted during audio test: {}",
        st["fault"]
    );

    guard
        .get()
        .inject("shell", &json!({"line": "pdm open"}))
        .expect("pdm open shell command");
    common::wait_until(guard.get(), "G2 PDM init and DMA", 1000, 25, |adapter| {
        let audio = status_audio(adapter);
        std::fs::read_to_string(run_dir.join("uart1.txt"))
            .unwrap_or_default()
            .contains("PDM init")
            && audio["pdm"]["hooks"]["completions"].as_u64().unwrap_or(0) > 0
    });
    let pdm0 = status_audio(guard.get());
    assert_eq!(
        pdm0["pdm"]["regs"]["ctrl"], "0x000000f5",
        "PDM CTRL readback: {pdm0}"
    );
    assert_eq!(
        pdm0["pdm"]["regs"]["dmacfg"], "0x00000801",
        "PDM DMACFG readback: {pdm0}"
    );
    assert_eq!(
        pdm0["pdm"]["regs"]["inten"], "0x00000018",
        "PDM INTEN readback: {pdm0}"
    );
    let uart1 = std::fs::read_to_string(run_dir.join("uart1.txt")).unwrap_or_default();
    assert!(
        uart1.contains("PDM init"),
        "firmware PDM init log missing: {uart1}"
    );
    let pdm_comp0 = pdm0["pdm"]["hooks"]["completions"].as_u64().unwrap_or(0);
    let pdm_written0 = pdm0["pdm"]["hooks"]["bytes_written"].as_u64().unwrap_or(0);
    let pdm_injected0 = pdm0["pdm"]["hooks"]["injected_bytes"].as_u64().unwrap_or(0);
    assert!(
        pdm_comp0 > 0 && pdm_written0 > 0,
        "PDM DMA did not run: {pdm0}"
    );
    let pdm_pcm = pcm_mono_pattern(160);
    guard
        .get()
        .inject(
            "mic_pcm",
            &json!({"path": "pdm", "data": pdm_pcm, "format": "pcm16le", "clear": true}),
        )
        .expect("pdm mic_pcm inject");
    let ev = last_mic_event(guard.get());
    assert_eq!(ev["route"], "pdm0");
    assert_eq!(ev["bytes"], 320);
    common::wait_until(guard.get(), "G2 PDM DMA consumes injected PCM", 500, 10, |adapter| {
        let audio = status_audio(adapter);
        audio["pdm"]["hooks"]["injected_bytes"].as_u64().unwrap_or(0) >= pdm_injected0 + 320
            && audio["pdm"]["hooks"]["completions"].as_u64().unwrap_or(0) > pdm_comp0
            && audio["pdm"]["hooks"]["bytes_written"].as_u64().unwrap_or(0) >= pdm_written0 + 640
    });
    let pdm1 = status_audio(guard.get());
    assert!(
        pdm1["pdm"]["hooks"]["injected_bytes"].as_u64().unwrap_or(0) >= pdm_injected0 + 320,
        "PDM injected counter did not advance: {pdm1}"
    );
    assert!(
        pdm1["pdm"]["hooks"]["completions"].as_u64().unwrap_or(0) > pdm_comp0
            && pdm1["pdm"]["hooks"]["bytes_written"].as_u64().unwrap_or(0) >= pdm_written0 + 640,
        "PDM DMA did not consume injected PCM: {pdm1}"
    );
    assert!(
        pdm1["fault"].is_null(),
        "firmware faulted during PDM test: {pdm1}"
    );

    guard.get().stop();
}
