//! ACP 流式会话共享发射与定时尾帧刷出协调器（恒定锁序：`emit_lock -> state -> scheduler -> 释放 state -> emit -> 释放 emit_lock`，回调仅持 `Weak`）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Instant;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::stream_flush_scheduler::{
    global_stream_flush_scheduler, FlushTimerToken, StreamFlushScheduler,
};
use crate::types::agent_session_stream::AgentStreamEvent;

/// 可由 `AcpSessionEmitter` 驱动定时刷出与停机兜底刷出的会话状态契约。
pub(crate) trait AcpFlushState: Send + 'static {
    fn flush_due_events(&mut self, now: Instant) -> (Vec<AgentStreamEvent>, Option<Instant>);
    fn flush_pending_events(&mut self, now: Instant) -> Vec<AgentStreamEvent>;
}

struct FlushGuard {
    scheduler: Arc<StreamFlushScheduler>,
    token: FlushTimerToken,
}

impl Drop for FlushGuard {
    fn drop(&mut self) {
        self.scheduler.unregister(self.token);
    }
}

struct AcpSessionEmitterInner<S> {
    state: Arc<Mutex<S>>,
    emit_lock: Arc<Mutex<()>>,
    broadcaster: AgentEventBroadcaster,
    project_id: i64,
    session_id: i64,
    stopped: Arc<AtomicBool>,
    scheduler: Arc<StreamFlushScheduler>,
    guard: Mutex<Option<Arc<FlushGuard>>>,
    #[cfg(test)]
    event_log: Option<Arc<Mutex<Vec<AgentStreamEvent>>>>,
}

impl<S> AcpSessionEmitterInner<S> {
    fn lock_emit(&self) -> std::sync::MutexGuard<'_, ()> {
        self.emit_lock.lock().unwrap_or_else(|err| err.into_inner())
    }

    fn sync_and_emit(&self, next_due: Option<Instant>, events: Vec<AgentStreamEvent>) {
        sync_deadline(self, next_due);
        emit_batch_locked(self, events);
    }
}

/// 跨线程保序发射与定时刷出句柄（`Clone` 廉价，内部共享 `Arc`）。
pub(crate) struct AcpSessionEmitter<S> {
    inner: Arc<AcpSessionEmitterInner<S>>,
}

/// 编译期证明调用方正持有 `emit_lock` 的作用域守卫。
pub(crate) struct EmitLockGuard<'a> {
    _guard: std::sync::MutexGuard<'a, ()>,
}

impl<S> Clone for AcpSessionEmitter<S> {
    fn clone(&self) -> Self {
        Self {
            inner: Arc::clone(&self.inner),
        }
    }
}

impl<S: AcpFlushState> AcpSessionEmitter<S> {
    pub(crate) fn new(
        state: Arc<Mutex<S>>,
        broadcaster: AgentEventBroadcaster,
        project_id: i64,
        session_id: i64,
        #[cfg(test)] event_log: Option<Arc<Mutex<Vec<AgentStreamEvent>>>>,
    ) -> Self {
        Self::with_scheduler(
            state,
            broadcaster,
            project_id,
            session_id,
            Arc::clone(global_stream_flush_scheduler()),
            #[cfg(test)]
            event_log,
        )
    }

    pub(crate) fn with_scheduler(
        state: Arc<Mutex<S>>,
        broadcaster: AgentEventBroadcaster,
        project_id: i64,
        session_id: i64,
        scheduler: Arc<StreamFlushScheduler>,
        #[cfg(test)] event_log: Option<Arc<Mutex<Vec<AgentStreamEvent>>>>,
    ) -> Self {
        let inner = Arc::new(AcpSessionEmitterInner {
            state,
            emit_lock: Arc::new(Mutex::new(())),
            broadcaster,
            project_id,
            session_id,
            stopped: Arc::new(AtomicBool::new(false)),
            scheduler: Arc::clone(&scheduler),
            guard: Mutex::new(None),
            #[cfg(test)]
            event_log,
        });
        let guard_slot: Arc<OnceLock<Weak<FlushGuard>>> = Arc::new(OnceLock::new());
        let weak_guard_slot = Arc::clone(&guard_slot);
        let weak_inner = Arc::downgrade(&inner);
        let token = scheduler.register(Arc::new(move || {
            let Some(_alive_guard) = weak_guard_slot.get().and_then(Weak::upgrade) else {
                return;
            };
            if let Some(strong_inner) = weak_inner.upgrade() {
                on_timer_flush_inner(&strong_inner);
            }
        }));
        let guard = Arc::new(FlushGuard { scheduler, token });
        let _ = guard_slot.set(Arc::downgrade(&guard));
        if let Ok(mut slot) = inner.guard.lock() {
            *slot = Some(guard);
        }
        Self { inner }
    }

    pub(crate) fn run_and_emit<F>(&self, f: F)
    where
        F: FnOnce(&mut S) -> (Vec<AgentStreamEvent>, Option<Instant>),
    {
        let _ = self.run_and_emit_with(|state| {
            let (events, next_due) = f(state);
            (events, next_due, ())
        });
    }

    pub(crate) fn run_and_emit_with<R, F>(&self, f: F) -> Option<R>
    where
        F: FnOnce(&mut S) -> (Vec<AgentStreamEvent>, Option<Instant>, R),
    {
        let _emit_guard = self.inner.lock_emit();
        let (events, next_due, out) = {
            let Ok(mut state_guard) = self.inner.state.lock() else {
                return None;
            };
            f(&mut state_guard)
        };
        self.inner.sync_and_emit(next_due, events);
        Some(out)
    }

    pub(crate) fn emit_event(&self, event: AgentStreamEvent) {
        self.emit_events(vec![event]);
    }

    pub(crate) fn emit_events(&self, events: Vec<AgentStreamEvent>) {
        if events.is_empty() {
            return;
        }
        let _emit_guard = self.inner.lock_emit();
        emit_batch_locked(&self.inner, events);
    }

    pub(crate) fn lock_emit(&self) -> EmitLockGuard<'_> {
        EmitLockGuard {
            _guard: self.inner.lock_emit(),
        }
    }

    pub(crate) fn sync_and_emit_with_guard(
        &self,
        _guard: &EmitLockGuard<'_>,
        next_due: Option<Instant>,
        events: Vec<AgentStreamEvent>,
    ) {
        self.inner.sync_and_emit(next_due, events);
    }

    pub(crate) fn stop_and_flush(&self) {
        self.stop_and_flush_with(|state, now| state.flush_pending_events(now));
    }

    pub(crate) fn stop_and_flush_with<F>(&self, f: F)
    where
        F: FnOnce(&mut S, Instant) -> Vec<AgentStreamEvent>,
    {
        self.inner.stopped.store(true, Ordering::SeqCst);
        drop(self.inner.guard.lock().ok().and_then(|mut s| s.take()));
        let _emit_guard = self.inner.lock_emit();
        let events = {
            let Ok(mut state_guard) = self.inner.state.lock() else {
                return;
            };
            f(&mut state_guard, Instant::now())
        };
        emit_batch_locked(&self.inner, events);
    }
}

fn on_timer_flush_inner<S: AcpFlushState>(inner: &AcpSessionEmitterInner<S>) {
    let _emit_guard = inner.lock_emit();
    if inner.stopped.load(Ordering::SeqCst) {
        return;
    }
    let (events, next_due) = {
        let Ok(mut state_guard) = inner.state.lock() else {
            return;
        };
        state_guard.flush_due_events(Instant::now())
    };
    inner.sync_and_emit(next_due, events);
}

fn sync_deadline<S>(inner: &AcpSessionEmitterInner<S>, next_due: Option<Instant>) {
    if inner.stopped.load(Ordering::SeqCst) {
        return;
    }
    if let Some(token) = inner
        .guard
        .lock()
        .ok()
        .and_then(|s| s.as_ref().map(|g| g.token))
    {
        match next_due {
            Some(deadline) => inner.scheduler.schedule_at(token, deadline),
            None => inner.scheduler.cancel(token),
        }
    }
}

fn emit_batch_locked<S>(inner: &AcpSessionEmitterInner<S>, events: Vec<AgentStreamEvent>) {
    for event in events {
        #[cfg(test)]
        if let Some(ref log) = inner.event_log {
            if let Ok(mut guard) = log.lock() {
                guard.push(event.clone());
            }
        }
        inner
            .broadcaster
            .emit_stream_event(inner.project_id, inner.session_id, event);
    }
}

#[cfg(test)]
#[path = "acp_session_flush_tests.rs"]
mod tests;
