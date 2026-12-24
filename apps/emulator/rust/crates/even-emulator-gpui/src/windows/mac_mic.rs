use std::fs::File;
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

pub const FIXTURE_ENV: &str = "EVEN_EMULATOR_MIC_PCM_FIXTURE";
const DEVICE_ENV: &str = "EVEN_EMULATOR_MIC_DEVICE";
const RECORD_SECONDS: usize = 5;
const MAX_BYTES: usize = RECORD_SECONDS * 16_000 * 2;

pub fn fixture(path: &Path) -> Result<Vec<u8>, String> {
    if !path.is_file() {
        return Err(format!(
            "Mic fixture is not a regular file: {}",
            path.display()
        ));
    }
    let pcm = File::open(path)
        .and_then(|file| read_pcm(file))
        .map_err(|err| format!("Could not read mic fixture: {err}"))?;
    validate(pcm)
}

fn read_pcm(input: impl Read) -> io::Result<Vec<u8>> {
    let mut pcm = Vec::new();
    input.take((MAX_BYTES + 1) as u64).read_to_end(&mut pcm)?;
    Ok(pcm)
}

fn validate(mut pcm: Vec<u8>) -> Result<Vec<u8>, String> {
    if pcm.is_empty() || pcm.len() % 2 != 0 || pcm.len() > MAX_BYTES {
        return Err(
            "Mic audio must contain whole 16-bit samples and at most five seconds of PCM.".into(),
        );
    }
    pcm.resize(pcm.len().next_multiple_of(4), 0);
    Ok(pcm)
}

pub fn capture(stop: Receiver<()>) -> Result<Vec<u8>, String> {
    let device = std::env::var(DEVICE_ENV).unwrap_or_else(|_| "default".into());
    if device != "default" && device.parse::<u32>().is_err() {
        return Err(format!(
            "{DEVICE_ENV} must be an audio device index or default."
        ));
    }
    let mut child = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "avfoundation",
            "-i",
        ])
        .arg(format!(":{device}"))
        .args([
            "-t",
            &RECORD_SECONDS.to_string(),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            "-f",
            "s16le",
            "pipe:1",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| format!("Could not start ffmpeg: {err}"))?;
    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let pcm = thread::spawn(move || read_pcm(stdout));
    let errors = thread::spawn(move || {
        let mut message = Vec::new();
        (&mut stderr).take(4096).read_to_end(&mut message)?;
        io::copy(&mut stderr, &mut io::sink())?;
        Ok::<_, io::Error>(message)
    });

    let mut deadline = Instant::now() + Duration::from_secs((RECORD_SECONDS + 5) as u64);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => {}
            Err(err) => break Err(format!("Could not check ffmpeg: {err}")),
        }
        if Instant::now() >= deadline {
            break Err("Mac mic capture timed out.".into());
        }
        match stop.recv_timeout(Duration::from_millis(25)) {
            Ok(()) => {
                if let Some(mut pipe) = stdin.take() {
                    let _ = pipe.write_all(b"q");
                    deadline = deadline.min(Instant::now() + Duration::from_secs(2));
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break Err("Mac mic capture cancelled.".into()),
        }
    };
    if status.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let pcm = pcm
        .join()
        .map_err(|_| "Could not collect mic audio.")?
        .map_err(|err| format!("Could not read mic audio: {err}"))?;
    let errors = errors.join().ok().and_then(Result::ok).unwrap_or_default();
    if !status?.success() {
        return Err(format!(
            "ffmpeg mic capture failed: {}",
            String::from_utf8_lossy(&errors).trim()
        ));
    }
    validate(pcm)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_fixture_sample_alignment_and_limit() {
        let path =
            std::env::temp_dir().join(format!("even-mic-fixture-{}.pcm", std::process::id()));
        std::fs::write(&path, [0x34, 0x12, 0x00, 0x80, 0xff, 0x7f]).unwrap();
        assert_eq!(
            fixture(&path).unwrap(),
            [0x34, 0x12, 0x00, 0x80, 0xff, 0x7f, 0, 0]
        );
        std::fs::write(&path, vec![0; MAX_BYTES + 2]).unwrap();
        assert!(fixture(&path).is_err());
        std::fs::write(&path, [0xff]).unwrap();
        assert!(fixture(&path).is_err());
        std::fs::remove_file(path).unwrap();
    }
}
