use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Instant;

use tauri::AppHandle;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::stream_delta_throttle::StreamDeltaThrottler;
use crate::agent::stream_flush_scheduler::{
    global_stream_flush_scheduler, FlushTimerToken, StreamFlushScheduler,
};
use crate::types::agent_session_stream::AgentStreamEvent;
#[cfg(test)]
use crate::types::agent_session_stream::AgentStreamEventEnvelope;

#[cfg(test)]
pub(super) type TestEnvelopeSink = Arc<dyn Fn(AgentStreamEventEnvelope) + Send + Sync>;

#[derive(Debug, Default)]
pub(super) struct SessionEmitLocks {
    locks: Mutex<HashMap<i64, Weak<Mutex<()>>>>,
}

impl SessionEmitLocks {
    pub(super) fn lock_for(&self, session_id: i64) -> Arc<Mutex<()>> {
        let mut guard = self.locks.lock().unwrap_or_else(|err| err.into_inner());
        guard.retain(|_, weak| weak.strong_count() > 0);
        if let Some(existing) = guard.get(&session_id).and_then(Weak::upgrade) {
            return existing;
        }
        let lock = Arc::new(Mutex::new(()));
        guard.insert(session_id, Arc::downgrade(&lock));
        lock
    }

    pub(super) fn prune_dead(&self) {
        if let Ok(mut guard) = self.locks.lock() {
            guard.retain(|_, weak| weak.strong_count() > 0);
        }
    }

    #[cfg(test)]
    pub(super) fn existing_for(&self, session_id: i64) -> Option<Arc<Mutex<()>>> {
        self.locks
            .lock()
            .ok()
            .and_then(|guard| guard.get(&session_id).and_then(Weak::upgrade))
    }

    #[cfg(test)]
    pub(super) fn entry_count(&self) -> usize {
        self.locks.lock().map(|guard| guard.len()).unwrap_or(0)
    }
}

struct ThrottleRegistrationGuard {
    scheduler: Arc<StreamFlushScheduler>,
    token: FlushTimerToken,
}

impl Drop for ThrottleRegistrationGuard {
    fn drop(&mut self) {
        self.scheduler.unregister(self.token);
    }
}

#[derive(Clone)]
enum SchedulerHandle {
    Strong(Arc<StreamFlushScheduler>),
    Weak(Weak<StreamFlushScheduler>),
}

impl SchedulerHandle {
    fn with_scheduler(&self, f: impl FnOnce(&StreamFlushScheduler)) {
        match self {
            Self::Strong(scheduler) => f(scheduler),
            Self::Weak(weak) => {
                if let Some(scheduler) = weak.upgrade() {
                    f(&scheduler);
                }
            }
        }
    }
}

#[derive(Clone)]
struct TimerBinding {
    scheduler: SchedulerHandle,
    token: FlushTimerToken,
    _guard: Option<Arc<ThrottleRegistrationGuard>>,
}

/// `AgentEventBroadcaster` 的定时尾帧刷出协调器与 per-session 发射序列化锁。
#[derive(Clone, Default)]
pub(super) struct BroadcasterThrottleTimer {
    pub(super) emit_locks: Arc<SessionEmitLocks>,
    binding: Arc<OnceLock<TimerBinding>>,
    #[cfg(test)]
    pub(super) test_sink: Arc<OnceLock<TestEnvelopeSink>>,
}

impl BroadcasterThrottleTimer {
    pub(super) fn bind_scheduler(
        &self,
        broadcaster: &AgentEventBroadcaster,
        scheduler: Arc<StreamFlushScheduler>,
    ) {
        self.binding.get_or_init(|| {
            let callback_target: Arc<OnceLock<AgentEventBroadcaster>> = Arc::new(OnceLock::new());
            let guard_slot: Arc<OnceLock<Weak<ThrottleRegistrationGuard>>> =
                Arc::new(OnceLock::new());
            let target_for_cb = Arc::clone(&callback_target);
            let guard_for_cb = Arc::clone(&guard_slot);
            let token = scheduler.register(Arc::new(move || {
                let Some(_alive) = guard_for_cb.get().and_then(Weak::upgrade) else {
                    return;
                };
                if let Some(target) = target_for_cb.get() {
                    on_timer_flush(target);
                }
            }));
            let guard = Arc::new(ThrottleRegistrationGuard {
                scheduler: Arc::clone(&scheduler),
                token,
            });
            let _ = guard_slot.set(Arc::downgrade(&guard));
            let mut cb_broadcaster = broadcaster.clone();
            let cb_binding = TimerBinding {
                scheduler: SchedulerHandle::Weak(Arc::downgrade(&scheduler)),
                token,
                _guard: None,
            };
            cb_broadcaster.throttle_timer = BroadcasterThrottleTimer {
                emit_locks: Arc::clone(&self.emit_locks),
                binding: Arc::new(OnceLock::from(cb_binding)),
                #[cfg(test)]
                test_sink: Arc::clone(&self.test_sink),
            };
            cb_broadcaster.turn_grace = broadcaster.turn_grace.clone_weak();
            let _ = callback_target.set(cb_broadcaster);
            TimerBinding {
                scheduler: SchedulerHandle::Strong(scheduler),
                token,
                _guard: Some(guard),
            }
        });
    }

    pub(super) fn sync_deadline(&self, deadline: Option<Instant>) {
        let Some(binding) = self.binding.get() else {
            return;
        };
        binding
            .scheduler
            .with_scheduler(|scheduler| match deadline {
                Some(due) => scheduler.schedule_at(binding.token, due),
                None => scheduler.cancel(binding.token),
            });
    }

    pub(super) fn sync_from(&self, delta_throttler: &Mutex<StreamDeltaThrottler>) {
        if let Ok(throttler) = delta_throttler.lock() {
            self.sync_deadline(throttler.next_due_deadline());
        }
    }

    pub(super) fn has_emit_target(&self, app_handle: &OnceLock<AppHandle>) -> bool {
        if app_handle.get().is_some() {
            return true;
        }
        #[cfg(test)]
        {
            self.test_sink.get().is_some()
        }
        #[cfg(not(test))]
        {
            false
        }
    }

    #[cfg(test)]
    pub(super) fn emit_to_test_sink(&self, envelope: &AgentStreamEventEnvelope) {
        if let Some(sink) = self.test_sink.get() {
            sink(envelope.clone());
        }
    }
}

pub(super) fn emit_throttled_stream_event(
    broadcaster: &AgentEventBroadcaster,
    project_id: i64,
    session_id: i64,
    event: AgentStreamEvent,
    now_ms: i64,
) {
    if broadcaster.throttle_timer.binding.get().is_none() {
        broadcaster
            .throttle_timer
            .bind_scheduler(broadcaster, Arc::clone(global_stream_flush_scheduler()));
    }
    let lock = broadcaster.throttle_timer.emit_locks.lock_for(session_id);
    let _guard = lock.lock();
    if let Ok(mut cursors) = broadcaster.cursors.lock() {
        if let Some(cursor) = cursors.get_mut(&session_id) {
            cursor.project_id = Some(project_id);
        }
    }
    let prepared = broadcaster.prepare_stream_events(session_id, event, now_ms, Instant::now());
    broadcaster
        .throttle_timer
        .sync_from(&broadcaster.delta_throttler);
    for item in prepared {
        broadcaster.emit_prepared_stream_event(project_id, session_id, item);
    }
}

pub(super) fn flush_throttled_on_unregister(broadcaster: &AgentEventBroadcaster, session_id: i64) {
    let project_id = broadcaster
        .cursors
        .lock()
        .ok()
        .and_then(|c| c.get(&session_id).and_then(|cur| cur.project_id));
    let Ok(mut throttler) = broadcaster.delta_throttler.lock() else {
        return;
    };
    let flushed = throttler.flush_session(session_id);
    broadcaster
        .throttle_timer
        .sync_deadline(throttler.next_due_deadline());
    drop(throttler);
    if !broadcaster.has_emit_target() {
        return;
    }
    if let Some(pid) = project_id {
        for ev in flushed {
            broadcaster.emit_prepared_stream_event(pid, session_id, ev);
        }
    }
}

pub(super) fn on_timer_flush(broadcaster: &AgentEventBroadcaster) {
    let Ok(due_sids) = broadcaster
        .delta_throttler
        .lock()
        .map(|throttler| throttler.due_sessions(Instant::now()))
    else {
        return;
    };
    for sid in due_sids {
        let emit_lock = broadcaster.throttle_timer.emit_locks.lock_for(sid);
        let _emit_guard = emit_lock.lock();
        let target_pid = broadcaster.cursors.lock().ok().and_then(|c| {
            c.get(&sid)
                .filter(|cur| cur.registered)
                .and_then(|cur| cur.project_id)
        });
        let Ok(mut throttler) = broadcaster.delta_throttler.lock() else {
            continue;
        };
        let flushed = throttler.flush_due_for_session(sid, Instant::now());
        drop(throttler);
        if let Some(pid) = target_pid {
            for ev in flushed {
                broadcaster.emit_prepared_stream_event(pid, sid, ev);
            }
        }
    }
    broadcaster.throttle_timer.emit_locks.prune_dead();
    broadcaster
        .throttle_timer
        .sync_from(&broadcaster.delta_throttler);
}

#[cfg(test)]
#[path = "broadcaster_throttle_timer_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "broadcaster_throttle_timer_edge_tests.rs"]
mod edge_tests;
