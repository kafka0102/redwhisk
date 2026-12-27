//! Shared timer coordinator for `TurnCompleted` grace finalization.
//!
//! Replaces per-turn OS `thread::spawn` + `sleep` with a single lazily bound
//! token on `StreamFlushScheduler`. On expiration, due entries are drained
//! under lock and dispatched off the scheduler thread (via
//! `tauri::async_runtime::spawn_blocking` in production) so SQLite never runs
//! on the scheduler thread.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

use tauri::AppHandle;

use crate::agent::broadcaster_control_events::{
    emit_session_list_changed, AgentSessionListChangedPayload,
};
use crate::agent::broadcaster_persistence::BroadcasterDbPool;
use crate::agent::stream_flush_scheduler::{
    global_stream_flush_scheduler, FlushTimerToken, StreamFlushScheduler,
};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::local_data_path::redwhisk_data_dir;

/// Grace duration after normal turn completion before finalizing `is_turn_running`.
pub const TURN_GRACE_MS: i64 = 3000;
/// Extra buffer after `TURN_GRACE_MS` so CAS runs strictly past the grace boundary.
const TURN_GRACE_FINALIZE_BUFFER_MS: u64 = 1000;
const TURN_GRACE_FINALIZE_DELAY: Duration =
    Duration::from_millis((TURN_GRACE_MS as u64) + TURN_GRACE_FINALIZE_BUFFER_MS);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TurnGraceTask {
    pub(crate) project_id: i64,
    pub(crate) session_id: i64,
    pub(crate) expected_turn_ended_at: i64,
}

#[derive(Debug, Clone, Copy)]
struct PendingTurnGrace {
    due_at: Instant,
    project_id: i64,
    expected_turn_ended_at: i64,
}

type GraceDispatcher = Arc<dyn Fn(Box<dyn FnOnce() + Send>) + Send + Sync>;
type GraceFinalizer = Arc<dyn Fn(TurnGraceTask) + Send + Sync>;

struct GraceRegistrationGuard {
    scheduler: Arc<StreamFlushScheduler>,
    token: FlushTimerToken,
}

impl Drop for GraceRegistrationGuard {
    fn drop(&mut self) {
        self.scheduler.unregister(self.token);
    }
}

struct GraceTimerBinding {
    scheduler: Arc<StreamFlushScheduler>,
    token: FlushTimerToken,
    _guard: Arc<GraceRegistrationGuard>,
}

struct TurnGraceRuntime {
    delay: Duration,
    dispatcher: GraceDispatcher,
    finalizer: GraceFinalizer,
}

#[derive(Clone)]
enum GraceBindingSlot {
    Strong(Arc<OnceLock<Arc<GraceTimerBinding>>>),
    Weak(Weak<OnceLock<Arc<GraceTimerBinding>>>),
}

impl Default for GraceBindingSlot {
    fn default() -> Self {
        Self::Strong(Arc::new(OnceLock::new()))
    }
}

impl GraceBindingSlot {
    fn downgrade(&self) -> Self {
        match self {
            Self::Strong(slot) => Self::Weak(Arc::downgrade(slot)),
            Self::Weak(weak) => Self::Weak(Weak::clone(weak)),
        }
    }

    fn upgrade(&self) -> Option<Arc<OnceLock<Arc<GraceTimerBinding>>>> {
        match self {
            Self::Strong(slot) => Some(Arc::clone(slot)),
            Self::Weak(weak) => weak.upgrade(),
        }
    }
}

/// Per-broadcaster turn grace timer backed by a single `StreamFlushScheduler` entry.
#[derive(Clone, Default)]
pub(crate) struct BroadcasterTurnGrace {
    pending: Arc<Mutex<HashMap<i64, PendingTurnGrace>>>,
    scheduler: Arc<OnceLock<Weak<StreamFlushScheduler>>>,
    runtime: Arc<OnceLock<TurnGraceRuntime>>,
    binding: GraceBindingSlot,
}

impl BroadcasterTurnGrace {
    pub(super) fn bind_scheduler(&self, scheduler: &Arc<StreamFlushScheduler>) {
        let _ = self.scheduler.set(Arc::downgrade(scheduler));
    }

    pub(super) fn clone_weak(&self) -> Self {
        Self {
            pending: Arc::clone(&self.pending),
            scheduler: Arc::clone(&self.scheduler),
            runtime: Arc::clone(&self.runtime),
            binding: self.binding.downgrade(),
        }
    }

    pub(super) fn bind_broadcaster_target(
        &self,
        app_handle: &Arc<OnceLock<AppHandle>>,
        db_pool: &Arc<BroadcasterDbPool>,
    ) {
        self.runtime.get_or_init(|| {
            let app_handle = Arc::clone(app_handle);
            let db_pool = Arc::clone(db_pool);
            TurnGraceRuntime {
                delay: TURN_GRACE_FINALIZE_DELAY,
                dispatcher: Arc::new(|job| {
                    let _ = tauri::async_runtime::spawn_blocking(job);
                }),
                finalizer: Arc::new(move |task| {
                    finalize_turn_after_grace_with(&app_handle, &db_pool, task);
                }),
            }
        });
    }

    #[cfg(test)]
    pub(crate) fn new_with_runtime(
        scheduler: Arc<StreamFlushScheduler>,
        delay: Duration,
        dispatcher: GraceDispatcher,
        finalizer: GraceFinalizer,
    ) -> Self {
        let grace = Self::default();
        let _ = grace.scheduler.set(Arc::downgrade(&scheduler));
        let _ = grace.runtime.set(TurnGraceRuntime {
            delay,
            dispatcher,
            finalizer,
        });
        grace
    }

    pub(crate) fn schedule(
        &self,
        session_id: i64,
        project_id: i64,
        expected_turn_ended_at: i64,
        now: Instant,
    ) {
        let Some(binding) = self.ensure_binding() else {
            return;
        };
        let delay = self
            .runtime
            .get()
            .map_or(TURN_GRACE_FINALIZE_DELAY, |runtime| runtime.delay);
        let due_at = now + delay;
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        pending.insert(
            session_id,
            PendingTurnGrace {
                due_at,
                project_id,
                expected_turn_ended_at,
            },
        );
        sync_deadline_locked(&binding, earliest_deadline(&pending));
    }

    pub(crate) fn cancel(&self, session_id: i64) {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        if pending.remove(&session_id).is_none() {
            return;
        }
        if let Some(binding) = self.binding.upgrade().and_then(|slot| slot.get().cloned()) {
            sync_deadline_locked(&binding, earliest_deadline(&pending));
        }
    }

    #[cfg(test)]
    pub(crate) fn has_pending(&self, session_id: i64) -> bool {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(&session_id)
    }

    fn ensure_binding(&self) -> Option<Arc<GraceTimerBinding>> {
        let slot = self.binding.upgrade()?;
        if let Some(existing) = slot.get() {
            return Some(Arc::clone(existing));
        }
        let scheduler = self
            .scheduler
            .get_or_init(|| Arc::downgrade(global_stream_flush_scheduler()))
            .upgrade()?;
        let binding = slot.get_or_init(|| {
            let guard_slot: Arc<OnceLock<Weak<GraceRegistrationGuard>>> = Arc::new(OnceLock::new());
            let token_slot: Arc<OnceLock<FlushTimerToken>> = Arc::new(OnceLock::new());
            let guard_for_cb = Arc::clone(&guard_slot);
            let token_for_cb = Arc::clone(&token_slot);
            let scheduler_weak = Arc::downgrade(&scheduler);
            let pending = Arc::clone(&self.pending);
            let runtime = Arc::clone(&self.runtime);

            let token = scheduler.register(Arc::new(move || {
                let Some(_alive) = guard_for_cb.get().and_then(Weak::upgrade) else {
                    return;
                };
                let (Some(scheduler), Some(&token)) =
                    (scheduler_weak.upgrade(), token_for_cb.get())
                else {
                    return;
                };
                on_turn_grace_timer_fired(&scheduler, token, &pending, &runtime, Instant::now());
            }));
            let _ = token_slot.set(token);
            let guard = Arc::new(GraceRegistrationGuard {
                scheduler: Arc::clone(&scheduler),
                token,
            });
            let _ = guard_slot.set(Arc::downgrade(&guard));

            Arc::new(GraceTimerBinding {
                scheduler,
                token,
                _guard: guard,
            })
        });
        Some(Arc::clone(binding))
    }
}

fn earliest_deadline(pending: &HashMap<i64, PendingTurnGrace>) -> Option<Instant> {
    pending.values().map(|entry| entry.due_at).min()
}

fn sync_deadline_locked(binding: &GraceTimerBinding, deadline: Option<Instant>) {
    sync_token_deadline(&binding.scheduler, binding.token, deadline);
}

fn sync_token_deadline(
    scheduler: &StreamFlushScheduler,
    token: FlushTimerToken,
    deadline: Option<Instant>,
) {
    match deadline {
        Some(due) => {
            scheduler.cancel(token);
            scheduler.schedule_at(token, due);
        }
        None => scheduler.cancel(token),
    }
}

fn on_turn_grace_timer_fired(
    scheduler: &StreamFlushScheduler,
    token: FlushTimerToken,
    pending: &Mutex<HashMap<i64, PendingTurnGrace>>,
    runtime: &OnceLock<TurnGraceRuntime>,
    now: Instant,
) {
    let due_tasks = {
        let mut guard = pending.lock().unwrap_or_else(|e| e.into_inner());
        let mut due = Vec::new();
        guard.retain(|&session_id, entry| {
            if entry.due_at <= now {
                due.push(TurnGraceTask {
                    project_id: entry.project_id,
                    session_id,
                    expected_turn_ended_at: entry.expected_turn_ended_at,
                });
                false
            } else {
                true
            }
        });
        sync_token_deadline(scheduler, token, earliest_deadline(&guard));
        due
    };
    if due_tasks.is_empty() {
        return;
    }
    let Some(runtime) = runtime.get() else {
        return;
    };
    for task in due_tasks {
        let finalizer = Arc::clone(&runtime.finalizer);
        (runtime.dispatcher)(Box::new(move || finalizer(task)));
    }
}

fn finalize_turn_after_grace_with_result<E>(
    result: Result<bool, E>,
    task: TurnGraceTask,
    emit_list_changed: impl FnOnce(AgentSessionListChangedPayload),
) {
    if result.unwrap_or(false) {
        emit_list_changed(AgentSessionListChangedPayload {
            project_id: task.project_id,
            session_id: Some(task.session_id),
            reason: "turn_grace_finalized",
        });
    }
}

/// Finalize a turn after its grace window expires via CAS; broadcasts global
/// `agent-session-list-changed` when the turn transitions to idle.
fn finalize_turn_after_grace_with(
    app_handle: &OnceLock<AppHandle>,
    db_pool: &BroadcasterDbPool,
    task: TurnGraceTask,
) {
    let Some(app_handle) = app_handle.get() else {
        return;
    };
    let Ok(data_dir) = redwhisk_data_dir(app_handle) else {
        return;
    };
    let result = db_pool.with_connection(&data_dir, |conn| {
        AgentSessionRepository::new(conn)
            .finalize_turn_after_grace(task.session_id, task.expected_turn_ended_at)
    });
    finalize_turn_after_grace_with_result(result, task, |payload| {
        emit_session_list_changed(app_handle, payload);
    });
}

#[cfg(test)]
#[path = "broadcaster_turn_grace_tests.rs"]
mod tests;
