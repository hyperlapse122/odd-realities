//! Per-run token, its pairing code, and lockout after failed attempts.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{Duration, Instant};

pub const MAX_TOKEN_LENGTH: usize = 512;
pub const MAX_FAILURES: u32 = 5;
pub const LOCKOUT: Duration = Duration::from_secs(60);
/// Failures from every address together that lock out every address that has not paired yet,
/// until the window ends, so many addresses cannot share the work of guessing the 40-bit code.
pub const MAX_FAILURES_PER_WINDOW: u32 = 100;
const MAX_TRACKED_SOURCES: usize = 1024;
const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

pub fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("operating system random source");
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn validate_token(token: &str) -> Result<(), String> {
    if token.is_empty() || token.len() > MAX_TOKEN_LENGTH || token.chars().any(char::is_whitespace)
    {
        return Err(format!(
            "token must be a non-empty string of at most {MAX_TOKEN_LENGTH} non-whitespace characters"
        ));
    }
    Ok(())
}

/// Eight Crockford base32 characters (40 bits) taken from SHA-256 of the token, so a person can
/// type it. It authenticates like the token itself.
pub fn pairing_code(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    let bits = digest[..5]
        .iter()
        .fold(0u64, |acc, &b| (acc << 8) | u64::from(b));
    (0..8)
        .rev()
        .map(|i| CROCKFORD[((bits >> (i * 5)) & 0x1f) as usize] as char)
        .collect()
}

/// Uppercases, drops separators, and folds the look-alikes Crockford base32 allows (O to 0, I and L to 1).
fn normalize_code(candidate: &str) -> String {
    candidate
        .chars()
        .filter(|c| *c != '-' && *c != ' ')
        .map(|c| match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            other => other,
        })
        .collect()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Which secret a request proved it holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Proof {
    Code,
    Token,
}

pub struct Credentials {
    token: String,
    code: String,
}

impl Credentials {
    pub fn new(token: String) -> Self {
        let code = pairing_code(&token);
        Self { token, code }
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn code(&self) -> &str {
        &self.code
    }

    pub fn accepts(&self, candidate: &str) -> Option<Proof> {
        let token_matches = constant_time_eq(candidate.as_bytes(), self.token.as_bytes());
        let code_matches =
            constant_time_eq(normalize_code(candidate).as_bytes(), self.code.as_bytes());
        if token_matches {
            Some(Proof::Token)
        } else if code_matches {
            Some(Proof::Code)
        } else {
            None
        }
    }

    /// `Authorization: Bearer <secret>` and `?token=<secret>`: each one present must match, and
    /// at least one must be present. The proof is the weaker of the secrets presented.
    pub fn authorize(&self, authorization: Option<&str>, query: Option<&str>) -> Option<Proof> {
        let header = match authorization {
            None => None,
            Some(header) => {
                let (scheme, secret) = header.trim().split_once(char::is_whitespace)?;
                let secret = secret.trim_start();
                if !scheme.eq_ignore_ascii_case("bearer")
                    || secret.is_empty()
                    || secret.contains(char::is_whitespace)
                {
                    return None;
                }
                Some(self.accepts(secret)?)
            }
        };
        let values: Vec<String> = form_urlencoded::parse(query.unwrap_or("").as_bytes())
            .filter(|(key, _)| key == "token")
            .map(|(_, value)| value.into_owned())
            .collect();
        let query = match values.as_slice() {
            [] => None,
            [secret] => Some(self.accepts(secret)?),
            _ => return None,
        };
        match (header, query) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (one, other) => one.or(other),
        }
    }
}

#[derive(Default)]
struct Source {
    failures: u32,
    locked_until: Option<Instant>,
    /// Authenticated at least once this run. Such an address is exempt from the shared window,
    /// so failures from elsewhere cannot hold a paired phone out.
    paired: bool,
}

/// Five failed attempts from one address lock it out for a minute; success clears its count.
/// [`MAX_FAILURES_PER_WINDOW`] failures from all addresses within a minute lock out every
/// address that has not paired.
#[derive(Default)]
pub struct RateLimiter {
    sources: HashMap<IpAddr, Source>,
    window: Option<(Instant, u32)>,
}

impl RateLimiter {
    pub fn is_locked(&mut self, ip: IpAddr, now: Instant) -> bool {
        if self.window.is_some_and(|(start, _)| now >= start + LOCKOUT) {
            self.window = None;
        }
        let window_full = self
            .window
            .is_some_and(|(_, failures)| failures >= MAX_FAILURES_PER_WINDOW);
        let Some(source) = self.sources.get_mut(&ip) else {
            return window_full;
        };
        match source.locked_until {
            Some(until) if until > now => return true,
            Some(_) => source.locked_until = None,
            None => {}
        }
        window_full && !source.paired
    }

    fn make_room(&mut self, ip: IpAddr, now: Instant) -> bool {
        if self.sources.len() < MAX_TRACKED_SOURCES || self.sources.contains_key(&ip) {
            return true;
        }
        self.sources
            .retain(|_, s| s.paired || s.locked_until.is_some_and(|until| until > now));
        self.sources.len() < MAX_TRACKED_SOURCES
    }

    pub fn record_failure(&mut self, ip: IpAddr, now: Instant) {
        let (start, failures) = match self.window {
            Some((start, failures)) if now < start + LOCKOUT => (start, failures),
            _ => (now, 0),
        };
        self.window = Some((start, failures + 1));
        if !self.make_room(ip, now) {
            // Every tracked address is paired or locked out; the window still counts this one.
            return;
        }
        let entry = self.sources.entry(ip).or_default();
        entry.failures += 1;
        if entry.failures >= MAX_FAILURES {
            entry.failures = 0;
            entry.locked_until = Some(now + LOCKOUT);
        }
    }

    pub fn record_success(&mut self, ip: IpAddr, now: Instant) {
        if !self.make_room(ip, now) {
            return;
        }
        *self.sources.entry(ip).or_default() = Source {
            paired: true,
            ..Source::default()
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_code_is_eight_unambiguous_characters_and_typing_is_forgiving() {
        let credentials = Credentials::new("per-run-token".into());
        let code = credentials.code().to_string();
        assert_eq!(code.len(), 8);
        assert!(code.bytes().all(|b| CROCKFORD.contains(&b)));
        assert_eq!(credentials.accepts(&code), Some(Proof::Code));
        assert_eq!(credentials.accepts(&code.to_lowercase()), Some(Proof::Code));
        assert_eq!(
            credentials.accepts(&format!("{}-{}", &code[..4], &code[4..])),
            Some(Proof::Code)
        );
        let lookalike: String = code
            .chars()
            .map(|c| match c {
                '0' => 'O',
                '1' => 'l',
                other => other,
            })
            .collect();
        assert_eq!(credentials.accepts(&lookalike), Some(Proof::Code));
        assert_eq!(credentials.accepts("00000000"), None);
        assert_eq!(credentials.accepts("per-run-token"), Some(Proof::Token));
    }

    #[test]
    fn header_and_query_must_each_match_when_present() {
        let credentials = Credentials::new("secret".into());
        let code_query = format!("token={}", credentials.code());
        let token = Some(Proof::Token);
        assert_eq!(credentials.authorize(Some("Bearer secret"), None), token);
        assert_eq!(credentials.authorize(Some("bearer   secret "), None), token);
        assert_eq!(credentials.authorize(None, Some("token=secret")), token);
        assert_eq!(credentials.authorize(None, None), None);
        assert_eq!(credentials.authorize(Some("Basic secret"), None), None);
        assert_eq!(
            credentials.authorize(Some("Bearer secret"), Some("token=wrong")),
            None
        );
        assert_eq!(
            credentials.authorize(None, Some("token=secret&token=secret")),
            None
        );
        assert_eq!(
            credentials.authorize(None, Some(&code_query)),
            Some(Proof::Code)
        );
        assert_eq!(
            credentials.authorize(Some("Bearer secret"), Some(&code_query)),
            Some(Proof::Code)
        );
    }

    #[test]
    fn five_failures_lock_an_address_for_a_minute() {
        let ip: IpAddr = "192.0.2.7".parse().unwrap();
        let other: IpAddr = "192.0.2.8".parse().unwrap();
        let start = Instant::now();
        let mut limiter = RateLimiter::default();
        for _ in 0..4 {
            limiter.record_failure(ip, start);
        }
        assert!(!limiter.is_locked(ip, start));
        limiter.record_failure(ip, start);
        assert!(limiter.is_locked(ip, start));
        assert!(!limiter.is_locked(other, start));
        assert!(limiter.is_locked(ip, start + LOCKOUT - Duration::from_millis(1)));
        assert!(!limiter.is_locked(ip, start + LOCKOUT));
    }

    #[test]
    fn ipv6_addresses_in_one_prefix_are_locked_out_separately() {
        let start = Instant::now();
        let mut limiter = RateLimiter::default();
        let stale: IpAddr = "fe80::1".parse().unwrap();
        for _ in 0..MAX_FAILURES {
            limiter.record_failure(stale, start);
        }
        assert!(limiter.is_locked(stale, start));
        assert!(!limiter.is_locked("fe80::2".parse().unwrap(), start));
        assert!(!limiter.is_locked("2001:db8::1".parse().unwrap(), start));
    }

    #[test]
    fn failures_spread_over_many_sources_lock_everyone_for_the_window() {
        let start = Instant::now();
        let mut limiter = RateLimiter::default();
        for n in 0..MAX_FAILURES_PER_WINDOW {
            let ip = IpAddr::from([10, 0, (n / 256) as u8, (n % 256) as u8]);
            assert!(!limiter.is_locked(ip, start));
            limiter.record_failure(ip, start);
        }
        let fresh: IpAddr = "192.0.2.200".parse().unwrap();
        assert!(limiter.is_locked(fresh, start));
        assert!(!limiter.is_locked(fresh, start + LOCKOUT));
    }

    #[test]
    fn a_phone_still_pairs_when_stale_sources_fill_the_table() {
        let start = Instant::now();
        let mut limiter = RateLimiter::default();
        for n in 0..MAX_TRACKED_SOURCES {
            let ip = IpAddr::from([10, 1, (n / 256) as u8, (n % 256) as u8]);
            limiter.record_failure(ip, start);
        }
        let later = start + LOCKOUT;
        let phone: IpAddr = "192.0.2.60".parse().unwrap();
        limiter.record_success(phone, later);
        for n in 0..MAX_FAILURES_PER_WINDOW {
            limiter.record_failure(IpAddr::from([10, 2, 0, n as u8]), later);
        }
        assert!(!limiter.is_locked(phone, later));
    }

    #[test]
    fn a_paired_address_keeps_working_through_a_full_window() {
        let start = Instant::now();
        let mut limiter = RateLimiter::default();
        let phone: IpAddr = "192.0.2.50".parse().unwrap();
        limiter.record_success(phone, start);
        for n in 0..MAX_FAILURES_PER_WINDOW {
            limiter.record_failure(
                IpAddr::from([10, 0, (n / 256) as u8, (n % 256) as u8]),
                start,
            );
        }
        assert!(limiter.is_locked("192.0.2.51".parse().unwrap(), start));
        assert!(!limiter.is_locked(phone, start));
        for _ in 0..MAX_FAILURES {
            limiter.record_failure(phone, start);
        }
        assert!(
            limiter.is_locked(phone, start),
            "its own failures still lock it"
        );
    }

    #[test]
    fn the_source_table_stays_bounded_when_every_source_is_locked() {
        let start = Instant::now();
        let mut limiter = RateLimiter::default();
        for n in 0..(MAX_TRACKED_SOURCES as u32 + 10) {
            let ip = IpAddr::from(n.to_be_bytes());
            for _ in 0..MAX_FAILURES {
                limiter.record_failure(ip, start);
            }
        }
        assert_eq!(limiter.sources.len(), MAX_TRACKED_SOURCES);
    }
}
