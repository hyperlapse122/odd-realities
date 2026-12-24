//! The workbench's bridge token, kept across runs so a phone's pairing code stays valid.

use std::fs::{File, OpenOptions};
use std::io::Write as _;
use std::path::{Path, PathBuf};

const FILE_NAME: &str = "bridge-token";
/// Held while a workbench replaces the token, so racing starts store it once.
const LOCK_NAME: &str = "bridge-token.lock";

/// `$EVEN_EMULATOR_CONFIG_DIR`, else `even-emulator` under the platform config directory.
pub fn config_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("EVEN_EMULATOR_CONFIG_DIR").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    let home = std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    let base = if cfg!(target_os = "macos") {
        home?.join("Library/Application Support")
    } else {
        match std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
            Some(dir) => PathBuf::from(dir),
            None => home?.join(".config"),
        }
    };
    Some(base.join("even-emulator"))
}

/// The token stored in `dir`, or a new one written there with mode 0600. A file that does not
/// hold a valid token is replaced. When two workbenches start at once, both get the token the
/// first one stored.
pub fn load_or_create(dir: &Path) -> std::io::Result<String> {
    let path = dir.join(FILE_NAME);
    if let Some(token) = read_token(&path)? {
        return Ok(token);
    }
    std::fs::create_dir_all(dir)?;
    let lock = private_file(&dir.join(LOCK_NAME))?;
    lock.lock()?;
    if let Some(token) = read_token(&path)? {
        return Ok(token);
    }
    let token = even_emulator_bridge::generate_token();
    let partial = dir.join(format!("{FILE_NAME}.{}", std::process::id()));
    let mut file = private_file(&partial)?;
    file.write_all(token.as_bytes())?;
    file.sync_all()?;
    std::fs::rename(&partial, &path)?;
    Ok(token)
}

fn private_file(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

/// The valid token in `path`, made private to the user if it was not.
fn read_token(path: &Path) -> std::io::Result<Option<String>> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Ok(None);
    };
    let token = text.trim();
    if even_emulator_bridge::validate_token(token).is_err() {
        return Ok(None);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        if let Ok(meta) = std::fs::symlink_metadata(path)
            && meta.is_file()
            && meta.permissions().mode() & 0o777 != 0o600
        {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        }
    }
    Ok(Some(token.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "even-gpui-token-{name}-{}-{:?}",
            std::process::id(),
            std::time::SystemTime::now()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn token_survives_a_restart_and_is_private() {
        let dir = temp_dir("keep");
        let first = load_or_create(&dir).unwrap();
        let second = load_or_create(&dir).unwrap();
        assert_eq!(first, second);
        assert_eq!(
            even_emulator_bridge::pairing_code(&first),
            even_emulator_bridge::pairing_code(&second)
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(dir.join(FILE_NAME))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_stored_token_readable_by_others_is_made_private() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = temp_dir("open");
        let token = load_or_create(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(load_or_create(&dir).unwrap(), token);
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn workbenches_starting_at_once_share_one_token() {
        race(false);
    }

    #[test]
    fn workbenches_replacing_an_unusable_file_at_once_share_one_token() {
        race(true);
    }

    fn race(unusable_file: bool) {
        for round in 0..20 {
            let dir = temp_dir(&format!("race-{unusable_file}-{round}"));
            if unusable_file {
                std::fs::create_dir_all(&dir).unwrap();
                std::fs::write(dir.join(FILE_NAME), "not a token").unwrap();
            }
            let barrier = std::sync::Barrier::new(4);
            let tokens: Vec<String> = std::thread::scope(|scope| {
                let threads: Vec<_> = (0..4)
                    .map(|_| {
                        scope.spawn(|| {
                            barrier.wait();
                            load_or_create(&dir).unwrap()
                        })
                    })
                    .collect();
                threads.into_iter().map(|t| t.join().unwrap()).collect()
            });
            let stored = std::fs::read_to_string(dir.join(FILE_NAME)).unwrap();
            assert!(
                tokens.iter().all(|t| *t == stored),
                "round {round}: {tokens:?}"
            );
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn an_unusable_file_is_replaced() {
        let dir = temp_dir("bad");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(FILE_NAME), "  \n").unwrap();
        let token = load_or_create(&dir).unwrap();
        assert!(even_emulator_bridge::validate_token(&token).is_ok());
        assert_eq!(std::fs::read_to_string(dir.join(FILE_NAME)).unwrap(), token);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
