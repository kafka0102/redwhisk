use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use super::{AppNapBackend, AppNapGuard};

struct FakeActivityToken {
    id: usize,
    dropped_ids: Arc<Mutex<Vec<usize>>>,
}

impl Drop for FakeActivityToken {
    fn drop(&mut self) {
        self.dropped_ids.lock().expect("dropped_ids").push(self.id);
    }
}

struct FakeAppNapBackend {
    begin_calls: AtomicUsize,
    end_calls: AtomicUsize,
    reasons: Mutex<Vec<String>>,
    dropped_ids: Arc<Mutex<Vec<usize>>>,
}

impl FakeAppNapBackend {
    fn new() -> Self {
        Self {
            begin_calls: AtomicUsize::new(0),
            end_calls: AtomicUsize::new(0),
            reasons: Mutex::new(Vec::new()),
            dropped_ids: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

impl AppNapBackend for FakeAppNapBackend {
    fn begin_activity(&self, reason: &str) -> Option<Box<dyn Send + 'static>> {
        let id = self.begin_calls.fetch_add(1, Ordering::SeqCst) + 1;
        self.reasons.lock().expect("reasons").push(reason.into());
        Some(Box::new(FakeActivityToken {
            id,
            dropped_ids: Arc::clone(&self.dropped_ids),
        }))
    }

    fn end_activity(&self, token: Box<dyn Send + 'static>) {
        self.end_calls.fetch_add(1, Ordering::SeqCst);
        drop(token);
    }
}

#[test]
fn app_nap_guard_transitions_are_idempotent() {
    let backend = Arc::new(FakeAppNapBackend::new());
    let guard = AppNapGuard::with_backend(Arc::clone(&backend) as Arc<dyn AppNapBackend>);

    assert!(!guard.is_active());
    assert!(!guard.set_active(false));
    assert_eq!(backend.begin_calls.load(Ordering::SeqCst), 0);
    assert_eq!(backend.end_calls.load(Ordering::SeqCst), 0);

    assert!(guard.set_active(true));
    assert!(guard.is_active());
    assert_eq!(backend.begin_calls.load(Ordering::SeqCst), 1);
    assert_eq!(backend.end_calls.load(Ordering::SeqCst), 0);

    assert!(guard.set_active(true));
    assert!(guard.is_active());
    assert_eq!(backend.begin_calls.load(Ordering::SeqCst), 1);
    assert_eq!(backend.end_calls.load(Ordering::SeqCst), 0);

    assert!(!guard.set_active(false));
    assert!(!guard.is_active());
    assert_eq!(backend.begin_calls.load(Ordering::SeqCst), 1);
    assert_eq!(backend.end_calls.load(Ordering::SeqCst), 1);
    assert_eq!(*backend.dropped_ids.lock().expect("dropped_ids"), vec![1]);

    assert!(!guard.set_active(false));
    assert_eq!(backend.end_calls.load(Ordering::SeqCst), 1);
}

#[test]
fn app_nap_guard_releases_activity_on_last_drop() {
    let backend = Arc::new(FakeAppNapBackend::new());
    let guard = AppNapGuard::with_backend(Arc::clone(&backend) as Arc<dyn AppNapBackend>);
    assert!(guard.set_active(true));

    let clone = guard.clone();
    drop(guard);
    assert_eq!(backend.end_calls.load(Ordering::SeqCst), 0);

    drop(clone);
    assert_eq!(backend.end_calls.load(Ordering::SeqCst), 1);
    assert_eq!(*backend.dropped_ids.lock().expect("dropped_ids"), vec![1]);
}

#[test]
fn app_nap_guard_release_is_idempotent() {
    let backend = Arc::new(FakeAppNapBackend::new());
    let guard = AppNapGuard::with_backend(Arc::clone(&backend) as Arc<dyn AppNapBackend>);
    assert!(guard.set_active(true));

    guard.release();
    guard.release();
    assert!(!guard.is_active());
    assert_eq!(backend.end_calls.load(Ordering::SeqCst), 1);
}

#[test]
fn tauri_conf_disables_main_window_background_throttling() {
    let raw = include_str!("../tauri.conf.json");
    let conf: serde_json::Value = serde_json::from_str(raw).expect("parse tauri.conf.json");
    let value = conf["app"]["windows"][0]["backgroundThrottling"].as_str();
    assert_eq!(value, Some("disabled"));
}
