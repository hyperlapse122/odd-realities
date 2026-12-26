//! A thread that ends a run the main thread cannot: a Renode call can block for minutes, so
//! the time limit and the signals are watched from outside it.

use super::report::Stop;
use super::signal::Signals;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

const TICK: Duration = Duration::from_millis(20);

struct Budget {
    used: Duration,
    /// When the clock last started; `None` while paused.
    since: Option<Instant>,
    timed: bool,
}

impl Budget {
    fn used(&self) -> Duration {
        self.used + self.since.map_or(Duration::ZERO, |since| since.elapsed())
    }
}

#[derive(Clone)]
pub struct Watchdog {
    budget: Arc<Mutex<Budget>>,
    signals: Signals,
}

impl Watchdog {
    /// Watches until `stop` has been called once: with `TimedOut` after `limit` of unpaused
    /// time, or with `Interrupted` once a signal has arrived.
    pub fn start(
        limit: Duration,
        signals: Signals,
        stop: impl FnOnce(Stop) + Send + 'static,
    ) -> Self {
        let watchdog = Self {
            budget: Arc::new(Mutex::new(Budget {
                used: Duration::ZERO,
                since: Some(Instant::now()),
                timed: true,
            })),
            signals,
        };
        let watched = watchdog.clone();
        std::thread::Builder::new()
            .name("harness-watchdog".into())
            .spawn(move || {
                loop {
                    if let Some(signal) = watched.signals.arrived() {
                        return stop(Stop::Interrupted(signal));
                    }
                    let expired = {
                        let budget = watched.lock();
                        budget.timed && budget.used() >= limit
                    };
                    if expired {
                        return stop(Stop::TimedOut(limit));
                    }
                    std::thread::sleep(TICK);
                }
            })
            .expect("spawn the watchdog thread");
        watchdog
    }

    fn lock(&self) -> MutexGuard<'_, Budget> {
        self.budget.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Stops counting, while a person is being waited for.
    pub fn pause(&self) {
        let mut budget = self.lock();
        budget.used = budget.used();
        budget.since = None;
    }

    pub fn resume(&self) {
        let mut budget = self.lock();
        budget.since.get_or_insert_with(Instant::now);
    }

    /// The run has reached its end: no more time limit. Signals are still watched; one that
    /// has already arrived is how the run ended.
    pub fn disarm(&self) -> Option<Stop> {
        self.lock().timed = false;
        self.signals.arrived().map(Stop::Interrupted)
    }
}

/// Ends the process from any thread. It runs no destructors, which could block on the same
/// stalled Renode; the supervisor kills Renode when the lifeline pipe closes.
pub fn exit_now(code: i32) -> ! {
    use std::io::Write;
    let _ = std::io::stdout().flush();
    let _ = std::io::stderr().flush();
    #[cfg(unix)]
    {
        unsafe extern "C" {
            fn _exit(code: i32) -> !;
        }
        unsafe { _exit(code) }
    }
    #[cfg(not(unix))]
    std::process::exit(code)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::signal::Signal;
    use std::sync::mpsc;

    const HANG: Duration = Duration::from_secs(60);

    fn watch(limit: Duration) -> (Watchdog, Signals, mpsc::Receiver<Stop>) {
        let signals = Signals::default();
        let (send, stopped) = mpsc::channel();
        let watchdog = Watchdog::start(limit, signals.clone(), move |stop| {
            let _ = send.send(stop);
        });
        (watchdog, signals, stopped)
    }

    #[test]
    fn stops_after_the_limit_counting_only_unpaused_time() {
        let limit = Duration::from_millis(300);
        let (watchdog, _signals, stopped) = watch(limit);
        watchdog.pause();
        assert_eq!(
            stopped.recv_timeout(limit * 2),
            Err(mpsc::RecvTimeoutError::Timeout),
            "time spent waiting for a person counted"
        );
        watchdog.resume();
        assert_eq!(stopped.recv_timeout(HANG), Ok(Stop::TimedOut(limit)));
    }

    #[test]
    fn a_signal_stops_it_even_when_disarmed_and_paused() {
        let (watchdog, signals, stopped) = watch(Duration::from_millis(100));
        assert_eq!(watchdog.disarm(), None);
        watchdog.pause();
        assert_eq!(
            stopped.recv_timeout(Duration::from_millis(300)),
            Err(mpsc::RecvTimeoutError::Timeout),
        );
        signals.raise(Signal::Terminate);
        let interrupted = Stop::Interrupted(Signal::Terminate);
        assert_eq!(stopped.recv_timeout(HANG), Ok(interrupted.clone()));
        assert_eq!(watchdog.disarm(), Some(interrupted));
    }
}
