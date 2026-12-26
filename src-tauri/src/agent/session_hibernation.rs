//! Pure in-memory idle hibernation types, defaults, and eviction selection helpers.

use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// 默认空闲休眠 TTL（15 分钟）。
pub const DEFAULT_IDLE_HIBERNATION_TTL: Duration = Duration::from_secs(15 * 60);

/// 默认最大常驻子进程槽位数。
pub const DEFAULT_MAX_RESIDENT_SESSIONS: usize = 4;

/// 默认后台休眠扫描周期（30 秒）。
pub const DEFAULT_HIBERNATION_SWEEP_INTERVAL: Duration = Duration::from_secs(30);

/// 休眠策略配置。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionHibernationConfig {
    pub idle_ttl: Duration,
    pub max_resident_sessions: usize,
    pub sweep_interval: Duration,
}

impl Default for SessionHibernationConfig {
    fn default() -> Self {
        Self {
            idle_ttl: DEFAULT_IDLE_HIBERNATION_TTL,
            max_resident_sessions: DEFAULT_MAX_RESIDENT_SESSIONS,
            sweep_interval: DEFAULT_HIBERNATION_SWEEP_INTERVAL,
        }
    }
}

/// 休眠前从运行时句柄捕获的覆盖态快照，供后续透明唤醒还原。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HibernatedRuntimeSnapshot {
    pub mode_id: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub last_known_cwd: Option<String>,
}

/// 注册表中保留的休眠占位记录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HibernatedSessionEntry {
    pub project_id: i64,
    pub provider_session_id: String,
    pub hibernated_at: Instant,
    pub snapshot: HibernatedRuntimeSnapshot,
}

type ShutdownSignal = Arc<(Mutex<bool>, Condvar)>;

/// 追踪锁外执行旧句柄 `shutdown()` 的会话，与 `hibernated` 占位生命周期解耦。
#[derive(Debug, Default)]
pub(crate) struct PendingShutdowns {
    inner: Arc<Mutex<HashMap<i64, ShutdownSignal>>>,
}

impl PendingShutdowns {
    pub(crate) fn begin(&self, session_id: i64) -> ShutdownDoneGuard {
        let signal = Arc::new((Mutex::new(false), Condvar::new()));
        let mut map = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        map.insert(session_id, Arc::clone(&signal));
        ShutdownDoneGuard {
            pending: Arc::clone(&self.inner),
            session_id,
            signal,
        }
    }

    pub(crate) fn wait(&self, session_id: i64) {
        let signal = self
            .inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&session_id)
            .cloned();
        if let Some(signal) = signal {
            let (lock, cvar) = &*signal;
            let mut done = lock.lock().unwrap_or_else(|p| p.into_inner());
            while !*done {
                done = cvar.wait(done).unwrap_or_else(|p| p.into_inner());
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn contains(&self, session_id: i64) -> bool {
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .contains_key(&session_id)
    }
}

/// 保证锁外 `shutdown()` 无论正常返回还是 panic 都会清理记录并通知等待线程。
pub(crate) struct ShutdownDoneGuard {
    pending: Arc<Mutex<HashMap<i64, ShutdownSignal>>>,
    session_id: i64,
    signal: ShutdownSignal,
}

impl Drop for ShutdownDoneGuard {
    fn drop(&mut self) {
        {
            let mut map = self.pending.lock().unwrap_or_else(|p| p.into_inner());
            if map
                .get(&self.session_id)
                .is_some_and(|existing| Arc::ptr_eq(existing, &self.signal))
            {
                map.remove(&self.session_id);
            }
        }
        let (lock, cvar) = &*self.signal;
        let mut done = lock.lock().unwrap_or_else(|p| p.into_inner());
        *done = true;
        cvar.notify_all();
    }
}

/// 参与休眠淘汰筛选的单条常驻候选摘要。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct EvictionCandidate {
    pub(crate) session_id: i64,
    pub(crate) last_active_at: Instant,
}

/// 按先 TTL、后槽位上限（最旧 `last_active_at` 优先）选出需要淘汰的会话 id。
pub(crate) fn select_eviction_candidates(
    eligible: &[EvictionCandidate],
    resident_count: usize,
    now: Instant,
    config: SessionHibernationConfig,
) -> Vec<i64> {
    let mut expired = Vec::new();
    let mut active = Vec::new();
    for candidate in eligible {
        if now.saturating_duration_since(candidate.last_active_at) >= config.idle_ttl {
            expired.push(candidate);
        } else {
            active.push(candidate);
        }
    }
    expired.sort_by_key(|candidate| (candidate.last_active_at, candidate.session_id));
    let mut selected: Vec<i64> = expired
        .into_iter()
        .map(|candidate| candidate.session_id)
        .collect();

    let remaining_resident = resident_count.saturating_sub(selected.len());
    let overflow = remaining_resident.saturating_sub(config.max_resident_sessions);
    if overflow > 0 {
        active.sort_by_key(|candidate| (candidate.last_active_at, candidate.session_id));
        selected.extend(
            active
                .into_iter()
                .take(overflow)
                .map(|candidate| candidate.session_id),
        );
    }
    selected
}

#[cfg(test)]
pub(crate) fn has_registered_broadcaster_state(
    broadcaster: &super::agent_event_broadcaster::AgentEventBroadcaster,
    session_id: i64,
) -> (bool, bool) {
    let has_cursor = broadcaster
        .cursors
        .lock()
        .is_ok_and(|cursors| cursors.get(&session_id).is_some_and(|c| c.registered));
    let has_persistence = broadcaster
        .persistence
        .lock()
        .is_ok_and(|map| map.contains_key(&session_id));
    (has_cursor, has_persistence)
}
