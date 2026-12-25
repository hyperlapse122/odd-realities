//! Renode monitor TCP client (telnet prompt protocol), ported from the Python executor.

use crate::errors::{EmulatorError, Result};
use std::io::{ErrorKind, Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

pub fn strip_telnet(buf: &[u8]) -> Vec<u8> {
    const IAC: u8 = 0xFF;
    let mut out = Vec::with_capacity(buf.len());
    let mut i = 0usize;
    let n = buf.len();
    while i < n {
        let b = buf[i];
        if b != IAC {
            out.push(b);
            i += 1;
        } else if i + 1 < n && buf[i + 1] == IAC {
            out.push(IAC);
            i += 2;
        } else if i + 1 < n && buf[i + 1] == 250 {
            let mut j = None;
            for k in i..n.saturating_sub(1) {
                if buf[k] == IAC && buf[k + 1] == 240 {
                    j = Some(k);
                    break;
                }
            }
            i = match j {
                Some(k) => k + 2,
                None => n,
            };
        } else {
            i += 3;
        }
    }
    strip_ansi(&out)
}

fn strip_ansi(buf: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(buf.len());
    let mut i = 0usize;
    while i < buf.len() {
        if buf[i] == 0x1b && i + 1 < buf.len() && buf[i + 1] == b'[' {
            i += 2;
            while i < buf.len() {
                let c = buf[i];
                i += 1;
                if c.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(buf[i]);
            i += 1;
        }
    }
    out
}

fn prompt_start_at_end(clean: &[u8]) -> Option<usize> {
    // Matches rb"\(([^()\r\n]{1,64})\) $" at the end of the buffer.
    if !clean.ends_with(b" ") {
        return None;
    }
    let mut end = clean.len() - 1;
    if end == 0 || clean[end - 1] != b')' {
        return None;
    }
    end -= 1; // index of ')'
    let mut start = end;
    while start > 0 {
        start -= 1;
        let c = clean[start];
        if c == b'(' {
            let len = end - start - 1;
            if (1..=64).contains(&len)
                && clean[start + 1..end]
                    .iter()
                    .all(|&b| b != b'(' && b != b')' && b != b'\r' && b != b'\n')
            {
                return Some(start);
            }
            return None;
        }
        if c == b')' || c == b'\r' || c == b'\n' || end - start > 64 {
            return None;
        }
    }
    None
}

pub struct MonitorClient {
    stream: TcpStream,
    timeout: Duration,
}

impl MonitorClient {
    pub fn connect(
        host: &str,
        port: u16,
        timeout: Duration,
        wait: Duration,
        alive: &mut dyn FnMut() -> bool,
    ) -> Result<Self> {
        let deadline = Instant::now() + wait;
        let mut last_err = String::from("not attempted");
        while Instant::now() < deadline {
            if !alive() {
                return Err(EmulatorError::other(
                    "Renode exited before the monitor port opened",
                ));
            }
            match TcpStream::connect_timeout(
                &format!("{host}:{port}")
                    .parse()
                    .map_err(|e| EmulatorError::other(format!("bad monitor address: {e}")))?,
                Duration::from_secs(2),
            ) {
                Ok(stream) => {
                    let _ = stream.set_read_timeout(Some(timeout));
                    let _ = stream.set_write_timeout(Some(timeout));
                    let mut client = Self { stream, timeout };
                    client.read_prompt(deadline.saturating_duration_since(Instant::now()), None)?;
                    return Ok(client);
                }
                Err(e) => {
                    last_err = e.to_string();
                    std::thread::sleep(Duration::from_millis(250));
                }
            }
        }
        Err(EmulatorError::other(format!(
            "monitor port {port} not reachable: {last_err}"
        )))
    }

    fn read_prompt(&mut self, timeout: Duration, after: Option<&[u8]>) -> Result<String> {
        let deadline = Instant::now() + timeout;
        let mut buf: Vec<u8> = Vec::new();
        let _ = self
            .stream
            .set_read_timeout(Some(Duration::from_millis(500)));
        while Instant::now() < deadline {
            let mut chunk = [0u8; 65536];
            match self.stream.read(&mut chunk) {
                Ok(0) => return Err(EmulatorError::other("monitor closed the connection")),
                Ok(n) => {
                    buf.extend_from_slice(&chunk[..n]);
                    let clean = strip_telnet(&buf);
                    let start = if let Some(after) = after {
                        match rfind_bytes(&clean, after) {
                            Some(i) => i,
                            None => continue,
                        }
                    } else {
                        0
                    };
                    if let Some(_p) = prompt_start_at_end(&clean[start..]) {
                        return Ok(String::from_utf8_lossy(&clean[start..]).to_string());
                    }
                }
                // `Interrupted` is not a failure: see `an_interrupted_read_keeps_waiting_for_the_prompt`.
                Err(e)
                    if matches!(
                        e.kind(),
                        ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted
                    ) =>
                {
                    continue;
                }
                Err(e) => return Err(EmulatorError::other(format!("monitor read error: {e}"))),
            }
        }
        let clean = strip_telnet(&buf);
        let tail = String::from_utf8_lossy(&clean[clean.len().saturating_sub(400)..]);
        Err(EmulatorError::other(format!(
            "Renode monitor timeout after {:.1}s waiting for prompt{}; received {} bytes ending {tail:?}",
            timeout.as_secs_f64(),
            after
                .map(|cmd| format!(" of {:?}", String::from_utf8_lossy(cmd)))
                .unwrap_or_default(),
            clean.len(),
        )))
    }

    fn drain(&mut self) {
        let _ = self.stream.set_nonblocking(true);
        let mut chunk = [0u8; 65536];
        loop {
            match self.stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(_) => continue,
                Err(_) => break,
            }
        }
        let _ = self.stream.set_nonblocking(false);
        let _ = self
            .stream
            .set_read_timeout(Some(Duration::from_millis(500)));
    }

    pub fn command(&mut self, cmd: &str, timeout: Option<Duration>) -> Result<String> {
        self.drain();
        self.stream
            .write_all(format!("{cmd}\n").as_bytes())
            .map_err(|e| EmulatorError::other(format!("monitor write error: {e}")))?;
        let trimmed = cmd.trim().as_bytes().to_vec();
        let raw = self.read_prompt(timeout.unwrap_or(self.timeout), Some(&trimmed))?;
        let mut out = raw.replace('\r', "");
        if let Some(p) = prompt_start_at_end(out.as_bytes()) {
            out.truncate(p);
        }
        let mut lines: Vec<&str> = out.split('\n').collect();
        if let Some(first) = lines.first() {
            if first.trim() == cmd.trim() {
                lines.remove(0);
            }
        }
        Ok(lines.join("\n").trim().to_string())
    }

    pub fn read_u32(&mut self, addr: u64) -> Result<u32> {
        let out = self.command(&format!("sysbus ReadDoubleWord 0x{addr:x}"), None)?;
        parse_hex_token(&out).map(|v| v as u32).ok_or_else(|| {
            EmulatorError::other(format!("cannot parse read at 0x{addr:x}: {out:?}"))
        })
    }

    pub fn write_u32(&mut self, addr: u64, value: u32) -> Result<()> {
        self.command(
            &format!(
                "sysbus WriteDoubleWord 0x{addr:x} 0x{:x}",
                value & 0xffff_ffff
            ),
            None,
        )?;
        Ok(())
    }
}

fn rfind_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).rposition(|w| w == needle)
}

pub fn parse_hex_token(text: &str) -> Option<u64> {
    let idx = text.find("0x").or_else(|| text.find("0X"))?;
    let rest = &text[idx + 2..];
    let end = rest
        .find(|c: char| !c.is_ascii_hexdigit())
        .unwrap_or(rest.len());
    if end == 0 {
        return None;
    }
    u64::from_str_radix(&rest[..end], 16).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn startup_budget_includes_the_first_prompt() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            std::thread::sleep(Duration::from_millis(5200));
            let _ = socket.write_all(b"(monitor) ");
        });
        let result = MonitorClient::connect(
            "127.0.0.1",
            port,
            Duration::from_secs(1),
            Duration::from_secs(10),
            &mut || true,
        );
        server.join().unwrap();
        result.unwrap();
    }

    /// Linux fails a read on a socket that has a timeout with `EINTR` after a stop and a
    /// continue, with no signal handler involved.
    #[cfg(target_os = "linux")]
    #[test]
    fn an_interrupted_read_keeps_waiting_for_the_prompt() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            std::thread::sleep(Duration::from_millis(200));
            let pid = std::process::id();
            let status = std::process::Command::new("/bin/sh")
                .arg("-c")
                .arg(format!("kill -STOP {pid}; sleep 0.1; kill -CONT {pid}"))
                .status()
                .unwrap();
            assert!(status.success());
            std::thread::sleep(Duration::from_millis(200));
            let _ = socket.write_all(b"(monitor) ");
        });
        let result = MonitorClient::connect(
            "127.0.0.1",
            port,
            Duration::from_secs(1),
            Duration::from_secs(10),
            &mut || true,
        );
        server.join().unwrap();
        result.unwrap();
    }
}
