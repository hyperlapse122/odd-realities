//! Renode process lifecycle: script launch, monitor connection, log capture, cleanup.
//!
//! Renode runs under a `/bin/sh` supervisor that leads its own process group. The
//! supervisor holds the read end of a pipe whose write end only this process owns
//! (`lifeline`). When this process exits for any reason, SIGKILL included, the kernel
//! closes that write end, the supervisor reads EOF and kills the whole group, so no
//! Renode outlives its parent.

use super::monitor::{MonitorClient, parse_hex_token};
use crate::errors::{EmulatorError, Result};
use std::fs::File;
use std::io::Read;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::{Duration, Instant};

/// `$1..` is the Renode command line. fd 3 keeps the lifeline because a background list
/// in a non-interactive shell gets /dev/null as stdin. The watcher sends TERM to Renode
/// on EOF, then KILL to the group; when Renode exits on its own the group is killed too.
const SUPERVISOR: &str = r#"exec 3<&0
"$@" </dev/null 3<&- &
child=$!
( read -r _ <&3; kill -s TERM "$child" 2>/dev/null; sleep 3; kill -s KILL -- "-$$" 2>/dev/null ) &
exec 3<&-
wait "$child"
kill -s KILL -- "-$$" 2>/dev/null
"#;

const SCRIPT_DONE: &str = "even_start_script_done";
const SCRIPT_DONE_VALUE: &str = "complete";
/// Compiling the board models alone takes several seconds on a loaded host.
const SCRIPT_TIMEOUT: Duration = Duration::from_secs(180);

fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        // CSI sequences end at their first letter.
        for c in chars.by_ref() {
            if c.is_ascii_alphabetic() {
                break;
            }
        }
    }
    out
}

/// A monitor port held for one Renode process. A port read from a closed listener is free
/// again at once, so two Renode processes starting together, in this process or in another
/// test process, could both be given it. Each holder keeps an exclusive `flock` on a file
/// named after the port, which the kernel drops when the holder exits.
///
/// The holder removes the file while it still holds the lock. A process that opened the file
/// before that gets the lock on a file no longer at the path, so a lease counts only while its
/// file is the one at the path.
struct PortLease {
    port: u16,
    path: PathBuf,
    _lock: File,
}

impl Drop for PortLease {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn ports_dir() -> PathBuf {
    std::env::temp_dir().join("even-renode-ports")
}

/// Locks the file at `path`: Some while no one else holds it and it is still at the path.
fn lock_current(path: &Path) -> Result<Option<File>> {
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    lock_if_current(lock, path)
}

/// Locks `lock`, opened from `path`: Some while no one else holds it and it is still at the path.
fn lock_if_current(lock: File, path: &Path) -> Result<Option<File>> {
    if !super::try_flock(&lock)? {
        return Ok(None);
    }
    Ok(same_file(&lock, path).then_some(lock))
}

#[cfg(unix)]
fn same_file(file: &File, path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (file.metadata(), std::fs::metadata(path)) {
        (Ok(open), Ok(named)) => open.dev() == named.dev() && open.ino() == named.ino(),
        _ => false,
    }
}

#[cfg(not(unix))]
fn same_file(_file: &File, _path: &Path) -> bool {
    true
}

/// Removes the files of leases whose holders exited without dropping them, such as a test
/// process that a signal ended.
fn sweep_abandoned(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for path in entries.flatten().map(|entry| entry.path()) {
        if path.extension().is_some_and(|ext| ext == "lock")
            && let Ok(Some(_lock)) = lock_current(&path)
        {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn lease_port() -> Result<PortLease> {
    let dir = ports_dir();
    std::fs::create_dir_all(&dir)?;
    sweep_abandoned(&dir);
    for _ in 0..64 {
        let port = TcpListener::bind("127.0.0.1:0")?.local_addr()?.port();
        let path = dir.join(format!("{port}.lock"));
        if let Some(lock) = lock_current(&path)? {
            return Ok(PortLease {
                port,
                path,
                _lock: lock,
            });
        }
    }
    Err(EmulatorError::other("no free port for the Renode monitor"))
}

pub struct RenodeProcess {
    pub renode: PathBuf,
    pub run_dir: PathBuf,
    pub name: String,
    pub script: PathBuf,
    pub log_path: PathBuf,
    pub port: u16,
    _port_lease: PortLease,
    child: Option<Child>,
    lifeline: Option<ChildStdin>,
    monitor: Option<MonitorClient>,
    log_pos: u64,
}

impl RenodeProcess {
    pub fn new(
        renode: &Path,
        script_text: &str,
        run_dir: &Path,
        env_extra: &[(String, String)],
        name: &str,
    ) -> Result<Self> {
        std::fs::create_dir_all(run_dir)?;
        let script = run_dir.join(format!("{name}.resc"));
        // Renode stops a script at its first failing line, so the marker is set only when every
        // line, board-model compiles included, succeeded.
        std::fs::write(
            &script,
            format!("{script_text}\n${SCRIPT_DONE} = \"{SCRIPT_DONE_VALUE}\"\n"),
        )?;
        let log_path = run_dir.join(format!("{name}.log"));
        let lease = lease_port()?;
        let proc = Self {
            renode: renode.to_path_buf(),
            run_dir: run_dir.to_path_buf(),
            name: name.to_string(),
            script,
            log_path,
            port: lease.port,
            _port_lease: lease,
            child: None,
            lifeline: None,
            monitor: None,
            log_pos: 0,
        };
        let _ = env_extra;
        Ok(proc)
    }

    pub fn start(&mut self, env_extra: &[(String, String)], connect_wait: Duration) -> Result<()> {
        let log = File::create(&self.log_path)?;
        let err = log.try_clone()?;
        let mut cmd = Command::new("/bin/sh");
        cmd.arg("-c")
            .arg(SUPERVISOR)
            .arg("even-renode-supervisor")
            .arg(&self.renode)
            .arg("--disable-xwt")
            .arg("--port")
            .arg(self.port.to_string())
            .current_dir(&self.run_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::from(log))
            .stderr(Stdio::from(err));
        for (k, v) in env_extra {
            cmd.env(k, v);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn().map_err(|e| {
            EmulatorError::other(format!(
                "failed to launch Renode {}: {e}",
                self.renode.display()
            ))
        })?;
        self.lifeline = child.stdin.take();
        self.child = Some(child);
        let mut alive = || {
            self.child
                .as_mut()
                .map(|c| c.try_wait().ok().flatten().is_none())
                .unwrap_or(false)
        };
        let monitor = MonitorClient::connect(
            "127.0.0.1",
            self.port,
            Duration::from_secs(60),
            connect_wait,
            &mut alive,
        )?;
        self.monitor = Some(monitor);
        self.run_script()
    }

    /// Runs the start script through the monitor, so its errors come back as the reply. A
    /// script that stops early, such as on a board model that does not compile, leaves no
    /// machine to run; that is a start error carrying Renode's message.
    fn run_script(&mut self) -> Result<()> {
        let output = self.cmd(
            &format!("include @{}", self.script.to_string_lossy()),
            Some(SCRIPT_TIMEOUT),
        )?;
        let marker = self.cmd(&format!("echo ${SCRIPT_DONE}"), None)?;
        if marker.lines().any(|line| line.trim() == SCRIPT_DONE_VALUE) {
            return Ok(());
        }
        Err(EmulatorError::backend(format!(
            "Renode {} start script {} failed: {}",
            self.name,
            self.script.display(),
            strip_ansi(&output).trim()
        )))
    }

    pub fn is_running(&mut self) -> bool {
        match self.child.as_mut() {
            Some(c) => c.try_wait().ok().flatten().is_none(),
            None => false,
        }
    }

    pub fn stop(&mut self) {
        if let Some(mon) = self.monitor.as_mut() {
            let _ = mon.command("quit", Some(Duration::from_secs(3)));
        }
        self.monitor = None;
        // Closing the lifeline makes the supervisor TERM Renode, then KILL the group.
        self.lifeline = None;
        if let Some(mut child) = self.child.take() {
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline && child.try_wait().ok().flatten().is_none() {
                std::thread::sleep(Duration::from_millis(50));
            }
            if child.try_wait().ok().flatten().is_none() {
                kill_group(child.id());
                let _ = child.wait();
            }
        }
    }

    pub fn cmd(&mut self, command: &str, timeout: Option<Duration>) -> Result<String> {
        let mon = self.monitor.as_mut().ok_or_else(|| {
            EmulatorError::backend(format!("Renode {} monitor is not connected", self.name))
        })?;
        mon.command(command, timeout)
    }

    pub fn run_for(&mut self, seconds: f64) -> Result<()> {
        // A Renode that exits closes the monitor, so this only bounds a loaded host.
        let timeout = Duration::from_secs_f64(180.0 + seconds * 200.0);
        self.cmd(
            &format!("emulation RunFor \"00:00:{seconds:.6}\""),
            Some(timeout),
        )?;
        Ok(())
    }

    /// Saves the whole emulation to `path`. Taken before the first `RunFor`, it is the state a
    /// new Renode process reaches after loading the boot script.
    pub fn save_snapshot(&mut self, path: &Path) -> Result<()> {
        let out = self.cmd(
            &format!("Save @{}", posix_path(path)),
            Some(Duration::from_secs(60)),
        )?;
        snapshot_result("save", path, &out)
    }

    /// Replaces the emulation with the one saved at `path` and selects `machine` again, which
    /// restores memory, peripheral state and virtual time as they were when it was saved.
    pub fn load_snapshot(&mut self, path: &Path, machine: &str) -> Result<()> {
        let out = self.cmd(
            &format!("Load @{}", posix_path(path)),
            Some(Duration::from_secs(60)),
        )?;
        snapshot_result("load", path, &out)?;
        self.cmd(&format!("mach set \"{machine}\""), None)?;
        Ok(())
    }

    pub fn read_u32(&mut self, addr: u64) -> Result<u32> {
        let out = self.cmd(&format!("sysbus ReadDoubleWord 0x{addr:x}"), None)?;
        parse_hex_token(&out).map(|v| v as u32).ok_or_else(|| {
            EmulatorError::other(format!("cannot parse read at 0x{addr:x}: {out:?}"))
        })
    }

    pub fn write_u32(&mut self, addr: u64, value: u32) -> Result<()> {
        self.cmd(
            &format!("sysbus WriteDoubleWord 0x{addr:x} 0x{:x}", value),
            None,
        )?;
        Ok(())
    }

    pub fn log_all(&self) -> String {
        std::fs::read_to_string(&self.log_path).unwrap_or_default()
    }

    pub fn log_delta(&mut self) -> String {
        let path = &self.log_path;
        let Ok(meta) = std::fs::metadata(path) else {
            return String::new();
        };
        if meta.len() <= self.log_pos {
            return String::new();
        }
        let mut file = match File::open(path) {
            Ok(f) => f,
            Err(_) => return String::new(),
        };
        use std::io::{Seek, SeekFrom};
        let _ = file.seek(SeekFrom::Start(self.log_pos));
        let mut data = Vec::new();
        let _ = file.read_to_end(&mut data);
        self.log_pos += data.len() as u64;
        String::from_utf8_lossy(&data).to_string()
    }
}

fn posix_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

/// The monitor answers a failed `Save` or `Load` with text, not an error.
fn snapshot_result(action: &str, path: &Path, out: &str) -> Result<()> {
    if out.contains("rror") || out.contains("did not match") {
        return Err(EmulatorError::backend(format!(
            "Renode snapshot {action} {} failed: {}",
            path.display(),
            out.trim()
        )));
    }
    Ok(())
}

#[cfg(unix)]
fn kill_group(pgid: u32) {
    unsafe extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    const SIGKILL: i32 = 9;
    unsafe {
        kill(-(pgid as i32), SIGKILL);
    }
}

#[cfg(not(unix))]
fn kill_group(_pgid: u32) {}

/// Whether `pid` names a live process (one owned by another user counts as live).
#[cfg(unix)]
pub(crate) fn pid_alive(pid: u32) -> bool {
    unsafe extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    let Ok(pid) = i32::try_from(pid) else {
        return false;
    };
    if pid <= 0 {
        return false;
    }
    if unsafe { kill(pid, 0) } == 0 {
        return true;
    }
    std::io::Error::last_os_error().kind() == std::io::ErrorKind::PermissionDenied
}

#[cfg(not(unix))]
pub(crate) fn pid_alive(_pid: u32) -> bool {
    true
}

impl Drop for RenodeProcess {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_leased_port_is_not_handed_out_again_until_dropped() {
        let leases: Vec<PortLease> = (0..20).map(|_| lease_port().unwrap()).collect();
        let distinct: std::collections::BTreeSet<u16> = leases.iter().map(|l| l.port).collect();
        assert_eq!(distinct.len(), leases.len());
        let port = leases[0].port;
        let path = ports_dir().join(format!("{port}.lock"));
        let again = std::fs::File::open(&path).unwrap();
        assert!(!super::super::try_flock(&again).unwrap(), "lease {port} is held");
        drop(leases);
        assert!(!path.exists(), "the lease file of {port} outlived the lease");
        assert!(
            !same_file(&again, &path),
            "a file opened before the release still counts as the lease of {port}"
        );
    }

    #[test]
    fn a_lease_removes_the_files_of_holders_that_exited() {
        // Port 1 is never handed out from the ephemeral range, so no live lease uses this name.
        let left = ports_dir().join("1.lock");
        std::fs::create_dir_all(ports_dir()).unwrap();
        std::fs::write(&left, "").unwrap();
        let _lease = lease_port().unwrap();
        assert!(!left.exists(), "an abandoned lease file was kept");
    }

    #[test]
    fn a_lock_on_a_removed_lease_file_does_not_count_as_a_lease() {
        struct RemoveOnDrop(PathBuf);
        impl Drop for RemoveOnDrop {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let dir = RemoveOnDrop(
            std::env::temp_dir().join(format!("even-lease-race-{}", std::process::id())),
        );
        std::fs::create_dir_all(&dir.0).unwrap();
        let path = dir.0.join("47000.lock");
        // A waiter opened the lease file of a holder that then released the lease: the holder
        // removed the file and dropped its lock.
        let stale = std::fs::File::create(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        // Another process leases the same port, on a new file at the path.
        let current = lock_current(&path).unwrap().expect("the new lease file is free");
        // The waiter's flock now succeeds, but on the removed file.
        let waiter = lock_if_current(stale, &path).unwrap();
        assert!(waiter.is_none(), "two holders of one port");
        drop(current);
    }
}
