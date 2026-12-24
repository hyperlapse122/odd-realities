//! DNS-SD advertisement of a LAN bridge as `_even-emu._tcp.local.`. The TXT record never carries
//! the token or pairing code.

use crate::state::EmulatorMetadata;
use mdns_sd::{ServiceDaemon, ServiceInfo};

pub const SERVICE_TYPE: &str = "_even-emu._tcp.local.";

pub struct Advertisement {
    daemon: ServiceDaemon,
    fullname: String,
    pub instance: String,
}

/// The host's name without a trailing `.local`, for the instance name and the A/AAAA records.
pub fn short_hostname() -> String {
    let name = gethostname::gethostname().to_string_lossy().into_owned();
    let trimmed = name.trim_end_matches('.');
    let short = trimmed.strip_suffix(".local").unwrap_or(trimmed);
    if short.is_empty() {
        "even-emulator".into()
    } else {
        short.to_string()
    }
}

pub fn txt_record(metadata: &EmulatorMetadata) -> Vec<(&'static str, String)> {
    vec![
        ("v", "1".into()),
        ("path", "/".into()),
        ("backend", metadata.backend.clone()),
        (
            "fw",
            if metadata.executes_firmware { "1" } else { "0" }.into(),
        ),
        ("peers", "g2_r,g2_l,r1".into()),
        ("auth", "code".into()),
    ]
}

impl Advertisement {
    pub fn start(port: u16, metadata: &EmulatorMetadata) -> Result<Self, mdns_sd::Error> {
        let host = short_hostname();
        let instance = format!("Even Emulator ({host})");
        let properties = txt_record(metadata);
        let info = ServiceInfo::new(
            SERVICE_TYPE,
            &instance,
            &format!("{host}.local."),
            (),
            port,
            properties.as_slice(),
        )?
        .enable_addr_auto();
        let fullname = info.get_fullname().to_string();
        let daemon = ServiceDaemon::new()?;
        if let Err(err) = daemon.register(info) {
            let _ = daemon.shutdown();
            return Err(err);
        }
        Ok(Self {
            daemon,
            fullname,
            instance,
        })
    }

    /// Sends the goodbye packets, then stops the responder thread.
    pub fn stop(self) {
        if let Ok(done) = self.daemon.unregister(&self.fullname) {
            let _ = done.recv_timeout(std::time::Duration::from_millis(500));
        }
        if let Ok(done) = self.daemon.shutdown() {
            let _ = done.recv_timeout(std::time::Duration::from_millis(500));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn txt_record_carries_exactly_the_contract_keys() {
        let metadata = EmulatorMetadata {
            backend: "renode".into(),
            executes_firmware: true,
            dual_g2: false,
        };
        let record = txt_record(&metadata);
        let record: Vec<(&str, &str)> = record
            .iter()
            .map(|(key, value)| (*key, value.as_str()))
            .collect();
        assert_eq!(
            record,
            [
                ("v", "1"),
                ("path", "/"),
                ("backend", "renode"),
                ("fw", "1"),
                ("peers", "g2_r,g2_l,r1"),
                ("auth", "code"),
            ]
        );
    }
}
