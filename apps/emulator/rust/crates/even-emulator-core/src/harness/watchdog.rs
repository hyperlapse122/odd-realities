//! A thread that ends a run the main thread cannot: a Renode call can block for minutes, so
//! the time limit and the signals are watched from outside it.

use super::report::Stop;
use std::sync::atomic::{AtomicUsize, Ordering};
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
pub struct Watchdog(Arc<Mutex<Budget>>);

impl Watchdog {
    /// Watches until `stop` has been called once: with `TimedOut` after `limit` of unpaused
    /// time, or with `Interrupted` once `signal` holds a signal number.
    pub fn start(
        limit: Duration,
        signal: Arc<AtomicUsize>,
        stop: impl FnOnce(Stop) + Send + 'static,
    ) -> Self {
        let watchdog = Self(Arc::new(Mutex::new(Budget {
            used: Duration::ZERO,
            since: Some(Instant::now()),
            timed: true,
        })));
        let budget = watchdog.clone();
        std::thread::Builder::new()
            .name("harness-watchdog".into())
            .spawn(move || {
                loop {
                    let number = signal.load(Ordering::SeqCst);
                    if number != 0 {
                        return stop(Stop::Interrupted(number as i32));
                    }
                    let expired = {
                        let budget = budget.lock();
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
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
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

    /// The run has its result: no more time limit. Signals are still watched.
    pub fn disarm(&self) {
        self.lock().timed = false;
    }
}

/// Passes a signal this process got on to a child it started.
pub fn forward_signal(pid: u32, signal: i32) {
    #[cfg(unix)]
    {
        unsafe extern "C" {
            fn kill(pid: i32, signal: i32) -> i32;
        }
        if let Ok(pid) = i32::try_from(pid) {
            unsafe { kill(pid, signal) };
        }
    }
    #[cfg(not(unix))]
    let _ = (pid, signal);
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
    use std::sync::mpsc;

    const HANG: Duration = Duration::from_secs(60);

    fn watch(limit: Duration) -> (Watchdog, Arc<AtomicUsize>, mpsc::Receiver<Stop>) {
        let signal = Arc::new(AtomicUsize::new(0));
        let (send, stopped) = mpsc::channel();
        let watchdog = Watchdog::start(limit, signal.clone(), move |stop| {
            let _ = send.send(stop);
        });
        (watchdog, signal, stopped)
    }

    #[test]
    fn stops_after_the_limit_counting_only_unpaused_time() {
        let limit = Duration::from_millis(300);
        let (watchdog, _signal, stopped) = watch(limit);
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
        let (watchdog, signal, stopped) = watch(Duration::from_millis(100));
        watchdog.disarm();
        watchdog.pause();
        assert_eq!(
            stopped.recv_timeout(Duration::from_millis(300)),
            Err(mpsc::RecvTimeoutError::Timeout),
        );
        signal.store(15, Ordering::SeqCst);
        assert_eq!(stopped.recv_timeout(HANG), Ok(Stop::Interrupted(15)));
    }
}
