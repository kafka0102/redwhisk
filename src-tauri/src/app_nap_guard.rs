use std::sync::{Arc, Mutex};

const APP_NAP_ACTIVITY_REASON: &str = "RedWhisk active agent session";

/// Platform backend for preventing macOS App Nap during active agent workloads.
pub trait AppNapBackend: Send + Sync {
    fn begin_activity(&self, reason: &str) -> Option<Box<dyn Send + 'static>>;
    fn end_activity(&self, token: Box<dyn Send + 'static>);
}

#[cfg(not(target_os = "macos"))]
#[derive(Default)]
struct NoopAppNapBackend;

#[cfg(not(target_os = "macos"))]
impl AppNapBackend for NoopAppNapBackend {
    fn begin_activity(&self, _reason: &str) -> Option<Box<dyn Send + 'static>> {
        None
    }

    fn end_activity(&self, _token: Box<dyn Send + 'static>) {}
}

#[cfg(target_os = "macos")]
mod macos {
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_foundation::{NSActivityOptions, NSObjectProtocol, NSProcessInfo, NSString};

    use super::AppNapBackend;

    struct SendableActivityToken(Option<Retained<ProtocolObject<dyn NSObjectProtocol>>>);

    // SAFETY: NSProcessInfo activity tokens are opaque NSObject handles returned
    // by beginActivityWithOptions_reason and passed back to endActivity, which
    // may be paired across threads.
    unsafe impl Send for SendableActivityToken {}

    impl SendableActivityToken {
        fn end(&mut self) {
            if let Some(activity) = self.0.take() {
                let process_info = NSProcessInfo::processInfo();
                // SAFETY: `activity` came from `beginActivityWithOptions_reason`
                // on the current process and is released at most once via `take`.
                unsafe {
                    process_info.endActivity(&activity);
                }
            }
        }
    }

    impl Drop for SendableActivityToken {
        fn drop(&mut self) {
            self.end();
        }
    }

    #[derive(Default)]
    pub(super) struct MacOsAppNapBackend;

    impl AppNapBackend for MacOsAppNapBackend {
        fn begin_activity(&self, reason: &str) -> Option<Box<dyn Send + 'static>> {
            let process_info = NSProcessInfo::processInfo();
            let ns_reason = NSString::from_str(reason);
            let activity = process_info.beginActivityWithOptions_reason(
                NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
                &ns_reason,
            );
            Some(Box::new(SendableActivityToken(Some(activity))))
        }

        fn end_activity(&self, token: Box<dyn Send + 'static>) {
            // Dropping SendableActivityToken invokes endActivity exactly once.
            drop(token);
        }
    }
}

struct AppNapGuardInner {
    backend: Arc<dyn AppNapBackend>,
    activity: Mutex<Option<Box<dyn Send + 'static>>>,
}

impl Drop for AppNapGuardInner {
    fn drop(&mut self) {
        let token = self
            .activity
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(token) = token {
            self.backend.end_activity(token);
        }
    }
}

/// Demand-driven guard that holds a single process activity token while active workloads run.
#[derive(Clone)]
pub struct AppNapGuard {
    inner: Arc<AppNapGuardInner>,
}

impl Default for AppNapGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl AppNapGuard {
    pub fn new() -> Self {
        #[cfg(target_os = "macos")]
        let backend: Arc<dyn AppNapBackend> = Arc::new(macos::MacOsAppNapBackend);
        #[cfg(not(target_os = "macos"))]
        let backend: Arc<dyn AppNapBackend> = Arc::new(NoopAppNapBackend);
        Self::with_backend(backend)
    }

    pub fn with_backend(backend: Arc<dyn AppNapBackend>) -> Self {
        Self {
            inner: Arc::new(AppNapGuardInner {
                backend,
                activity: Mutex::new(None),
            }),
        }
    }

    /// Idempotently toggles App Nap prevention and returns the resulting active state.
    pub fn set_active(&self, active: bool) -> bool {
        let mut guard = self
            .inner
            .activity
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if active {
            if guard.is_none() {
                *guard = self.inner.backend.begin_activity(APP_NAP_ACTIVITY_REASON);
            }
            guard.is_some()
        } else {
            if let Some(token) = guard.take() {
                self.inner.backend.end_activity(token);
            }
            false
        }
    }

    pub fn is_active(&self) -> bool {
        self.inner
            .activity
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_some()
    }

    pub fn release(&self) {
        let _ = self.set_active(false);
    }
}

#[cfg(test)]
#[path = "app_nap_guard_tests.rs"]
mod tests;
