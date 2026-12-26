//! The two signals that end a run.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    Interrupt,
    Terminate,
}

impl Signal {
    const ALL: [Self; 2] = [Self::Interrupt, Self::Terminate];

    pub const fn number(self) -> i32 {
        match self {
            Self::Interrupt => signal_hook::consts::SIGINT,
            Self::Terminate => signal_hook::consts::SIGTERM,
        }
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Interrupt => "SIGINT",
            Self::Terminate => "SIGTERM",
        }
    }

    /// Passes the signal on to a child this process started.
    pub fn send(self, child: &std::process::Child) {
        #[cfg(unix)]
        {
            unsafe extern "C" {
                fn kill(pid: i32, signal: i32) -> i32;
            }
            if let Ok(pid) = i32::try_from(child.id()) {
                unsafe { kill(pid, self.number()) };
            }
        }
        #[cfg(not(unix))]
        let _ = child;
    }
}

/// The signal that arrived last, if one did.
#[derive(Clone, Default)]
pub struct Signals(Arc<AtomicUsize>);

impl Signals {
    /// From here on a signal no longer ends this process on its own.
    pub fn watch() -> std::io::Result<Self> {
        let signals = Self::default();
        for signal in Signal::ALL {
            let number = signal.number();
            signal_hook::flag::register_usize(number, signals.0.clone(), number as usize)?;
        }
        Ok(signals)
    }

    pub fn arrived(&self) -> Option<Signal> {
        let number = self.0.load(Ordering::SeqCst);
        Signal::ALL
            .into_iter()
            .find(|signal| signal.number() as usize == number)
    }

    #[cfg(test)]
    pub(super) fn raise(&self, signal: Signal) {
        self.0.store(signal.number() as usize, Ordering::SeqCst);
    }
}
