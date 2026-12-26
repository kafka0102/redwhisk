//! Background idle hibernation reaper worker and single-sweep coordinator.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, Weak};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::agent::session_hibernation::DEFAULT_HIBERNATION_SWEEP_INTERVAL;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::{open_initialized, DatabaseConfig};
use crate::types::agent_session::AgentSessionStatus;

/// Background worker handle that periodically sweeps idle resident sessions.
#[derive(Clone, Default)]
pub struct SessionHibernationWorkerHandle {
    inner: Arc<WorkerState>,
}

#[derive(Default)]
struct WorkerState {
    shutdown: AtomicBool,
    wake_seq: Mutex<u64>,
    wake_cv: Condvar,
    thread: Mutex<Option<JoinHandle<()>>>,
}

fn active_workers() -> &'static Mutex<Vec<Weak<WorkerState>>> {
    static WORKERS: OnceLock<Mutex<Vec<Weak<WorkerState>>>> = OnceLock::new();
    WORKERS.get_or_init(|| Mutex::new(Vec::new()))
}

fn notify_worker_state(state: &WorkerState) {
    if let Ok(mut seq) = state.wake_seq.lock() {
        *seq = seq.wrapping_add(1);
        state.wake_cv.notify_all();
    }
}

fn register_active_worker(state: &Arc<WorkerState>) {
    if let Ok(mut workers) = active_workers().lock() {
        workers.retain(|weak| weak.strong_count() > 0);
        workers.push(Arc::downgrade(state));
    }
}

pub(crate) fn notify_active_hibernation_workers() {
    let targets: Vec<Arc<WorkerState>> = match active_workers().lock() {
        Ok(mut workers) => {
            let mut live = Vec::new();
            workers.retain(|weak| {
                if let Some(state) = weak.upgrade() {
                    live.push(state);
                    true
                } else {
                    false
                }
            });
            live
        }
        Err(_) => return,
    };
    for state in targets {
        notify_worker_state(&state);
    }
}

impl SessionHibernationWorkerHandle {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn start(&self, data_dir: PathBuf, agent_sessions: AgentSessionRegistry) {
        self.start_with_interval(data_dir, agent_sessions, DEFAULT_HIBERNATION_SWEEP_INTERVAL);
    }

    pub(crate) fn start_with_interval(
        &self,
        data_dir: PathBuf,
        agent_sessions: AgentSessionRegistry,
        sweep_interval: Duration,
    ) {
        let mut guard = self.inner.thread.lock().unwrap_or_else(|p| p.into_inner());
        if guard.is_some() {
            return;
        }
        self.inner.shutdown.store(false, Ordering::Release);
        let state = Arc::clone(&self.inner);
        register_active_worker(&state);
        let handle = thread::spawn(move || {
            worker_loop(state, data_dir, agent_sessions, sweep_interval);
        });
        *guard = Some(handle);
    }

    pub fn notify(&self) {
        notify_worker_state(&self.inner);
    }

    pub fn shutdown(&self) {
        self.inner.shutdown.store(true, Ordering::Release);
        self.notify();
        if let Ok(mut guard) = self.inner.thread.lock() {
            if let Some(handle) = guard.take() {
                let _ = handle.join();
            }
        }
        if let Ok(mut workers) = active_workers().lock() {
            workers.retain(|weak| {
                weak.upgrade()
                    .is_some_and(|arc| !Arc::ptr_eq(&arc, &self.inner))
            });
        }
    }
}

fn worker_loop(
    state: Arc<WorkerState>,
    data_dir: PathBuf,
    agent_sessions: AgentSessionRegistry,
    sweep_interval: Duration,
) {
    let mut seen_seq = 0u64;
    while !state.shutdown.load(Ordering::Acquire) {
        sweep_hibernation_once(&data_dir, &agent_sessions, Instant::now());
        let guard = state.wake_seq.lock().unwrap_or_else(|p| p.into_inner());
        if *guard != seen_seq {
            seen_seq = *guard;
            continue;
        }
        let (next_guard, _) = state
            .wake_cv
            .wait_timeout(guard, sweep_interval)
            .unwrap_or_else(|p| p.into_inner());
        seen_seq = *next_guard;
    }
}

pub(crate) fn sweep_hibernation_once(
    data_dir: &Path,
    agent_sessions: &AgentSessionRegistry,
    now: Instant,
) -> Vec<i64> {
    if agent_sessions.session_ids().is_empty() {
        return Vec::new();
    }
    let Ok(db) = open_initialized(&DatabaseConfig::new(data_dir)) else {
        return Vec::new();
    };
    let repo = AgentSessionRepository::new(&db.connection);
    agent_sessions.evict_idle_and_overflow_at(now, |session_id| {
        resolve_resumable_provider_session_id(&repo, session_id)
    })
}

fn resolve_resumable_provider_session_id(
    repo: &AgentSessionRepository<'_>,
    session_id: i64,
) -> Option<String> {
    let session = repo.find_by_id(session_id).ok()??;
    if session.status != AgentSessionStatus::Running {
        return None;
    }
    let provider_session_id = session
        .provider_session_id
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())?;
    if repo.is_turn_in_progress(session_id).unwrap_or(true) {
        return None;
    }
    Some(provider_session_id)
}
