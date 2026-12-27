//! Session log GC global throttle slot and active log path provider wiring.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime};

use crate::db::connection::{is_data_dir_initialized, open_initialized, DatabaseConfig};

use super::{resolve_safe_path, run_session_log_gc_with, SessionLogBudgetConfig};

pub type ActiveLogPathsProvider = Arc<dyn Fn() -> HashSet<PathBuf> + Send + Sync>;

#[derive(Default)]
pub(crate) struct GcThrottleState {
    in_flight: HashSet<PathBuf>,
    last_started_at: HashMap<PathBuf, Instant>,
}

pub(crate) struct GcSlotGuard<'a> {
    state: &'a Mutex<GcThrottleState>,
    key: PathBuf,
}

impl Drop for GcSlotGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.in_flight.remove(&self.key);
        }
    }
}

pub(crate) fn global_gc_throttle() -> &'static Mutex<GcThrottleState> {
    static STATE: OnceLock<Mutex<GcThrottleState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(GcThrottleState::default()))
}

fn global_active_log_paths_provider() -> &'static RwLock<Option<ActiveLogPathsProvider>> {
    static PROVIDER: OnceLock<RwLock<Option<ActiveLogPathsProvider>>> = OnceLock::new();
    PROVIDER.get_or_init(|| RwLock::new(None))
}

pub fn register_active_log_paths_provider(provider: ActiveLogPathsProvider) {
    if let Ok(mut guard) = global_active_log_paths_provider().write() {
        *guard = Some(provider);
    }
}

#[cfg(test)]
pub(crate) fn replace_active_log_paths_provider_for_test(
    provider: Option<ActiveLogPathsProvider>,
) -> Option<ActiveLogPathsProvider> {
    let mut guard = global_active_log_paths_provider()
        .write()
        .unwrap_or_else(|err| err.into_inner());
    std::mem::replace(&mut *guard, provider)
}

fn collect_active_log_paths() -> HashSet<PathBuf> {
    // 先克隆 Arc 并释放读锁，避免持锁执行回调引发重入或阻塞。
    let provider = global_active_log_paths_provider()
        .read()
        .ok()
        .and_then(|guard| guard.clone());
    provider.map_or_else(HashSet::new, |collect| collect())
}

fn normalize_data_dir_key(data_dir: &Path) -> PathBuf {
    resolve_safe_path(data_dir).unwrap_or_else(|| data_dir.to_path_buf())
}

pub(crate) fn try_acquire_gc_slot<'a>(
    state: &'a Mutex<GcThrottleState>,
    data_dir: &Path,
    interval: Duration,
    now: Instant,
) -> Option<GcSlotGuard<'a>> {
    let key = normalize_data_dir_key(data_dir);
    let mut guard = state.lock().ok()?;
    if guard.in_flight.contains(&key) {
        return None;
    }
    if guard
        .last_started_at
        .get(&key)
        .is_some_and(|last| now.saturating_duration_since(*last) < interval)
    {
        return None;
    }
    guard.in_flight.insert(key.clone());
    guard.last_started_at.insert(key.clone(), now);
    Some(GcSlotGuard { state, key })
}

fn run_session_log_gc_in_data_dir_unlocked(data_dir: &Path, config: SessionLogBudgetConfig) {
    let Ok(db) = open_initialized(&DatabaseConfig::new(data_dir)) else {
        return;
    };
    let active_log_paths = collect_active_log_paths();
    let _ = run_session_log_gc_with(
        data_dir,
        &db.connection,
        &active_log_paths,
        config,
        SystemTime::now(),
    );
}

pub fn run_session_log_gc_in_data_dir(data_dir: &Path, config: SessionLogBudgetConfig) {
    let Some(_slot) = try_acquire_gc_slot(
        global_gc_throttle(),
        data_dir,
        config.gc_throttle_interval,
        Instant::now(),
    ) else {
        return;
    };
    run_session_log_gc_in_data_dir_unlocked(data_dir, config);
}

pub(crate) fn spawn_session_log_gc_throttled(
    data_dir: &Path,
    config: SessionLogBudgetConfig,
) -> Option<JoinHandle<()>> {
    if !is_data_dir_initialized(data_dir) {
        return None;
    }
    let slot = try_acquire_gc_slot(
        global_gc_throttle(),
        data_dir,
        config.gc_throttle_interval,
        Instant::now(),
    )?;
    let dir = data_dir.to_path_buf();
    thread::Builder::new()
        .name("session-log-gc".to_string())
        .spawn(move || {
            let _slot = slot;
            run_session_log_gc_in_data_dir_unlocked(&dir, config);
        })
        .ok()
}

pub(crate) fn schedule_session_log_gc_throttled(data_dir: &Path) {
    let _ = spawn_session_log_gc_throttled(data_dir, SessionLogBudgetConfig::default());
}
