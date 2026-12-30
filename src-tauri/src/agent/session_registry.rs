//! 运行中的结构化 agent 会话句柄注册表。
//!
//! 镜像 `PtySessionManager` 的 Clone + Arc 模式：Tauri 命令层通过
//! `AppState.agent_sessions` 拿到 `AgentSessionRegistry`（Clone 廉价，
//! 内部状态共享），按 `session_id` 取回 `Arc<dyn AgentSessionHandle>`。
//!
//! 锁序约定：任何需要持多把锁的操作均严格遵循 `sessions` → `starting` →
//! `hibernated` → `pending_shutdowns` 单向加锁，且绝不在持锁期间调用任何
//! `handle.*()` 或外部回调。

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use super::session_handle::AgentSessionHandle;
use super::session_hibernation::{
    select_eviction_candidates, EvictionCandidate, HibernatedRuntimeSnapshot,
    HibernatedSessionEntry, PendingShutdowns, SessionHibernationConfig,
};

/// 结构化 agent 会话注册表。Clone 共享底层 `Arc` 状态。
#[derive(Clone, Default)]
pub struct AgentSessionRegistry {
    store: Arc<AgentSessionStore>,
}

struct AgentSessionStore {
    sessions: Mutex<HashMap<i64, RegisteredSession>>,
    /// 已写入 DB（`running`）但尚未 register 真实 handle 的 session id。
    starting: Mutex<HashSet<i64>>,
    /// 纯内存透明休眠占位：保持 `contains()` 为 `true` 并保留运行时覆盖态快照。
    hibernated: Mutex<HashMap<i64, HibernatedSessionEntry>>,
    /// 锁外执行中的旧句柄 `shutdown()` 信号表（叶子锁，独立于 `hibernated`）。
    pending_shutdowns: PendingShutdowns,
    hibernation: SessionHibernationConfig,
}

/// 注册表里一条运行中的会话记录：句柄 + 归属项目 + 最近活跃时间。
struct RegisteredSession {
    project_id: i64,
    handle: Arc<dyn AgentSessionHandle>,
    last_active_at: Instant,
}

struct EvictionRecord {
    session_id: i64,
    project_id: i64,
    provider_session_id: String,
    handle: Arc<dyn AgentSessionHandle>,
    last_active_at: Instant,
}

impl Default for AgentSessionStore {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            starting: Mutex::new(HashSet::new()),
            hibernated: Mutex::new(HashMap::new()),
            pending_shutdowns: PendingShutdowns::default(),
            hibernation: SessionHibernationConfig::default(),
        }
    }
}

impl AgentSessionRegistry {
    pub fn new() -> Self {
        Self::with_hibernation_config(SessionHibernationConfig::default())
    }

    pub fn with_hibernation_config(config: SessionHibernationConfig) -> Self {
        Self {
            store: Arc::new(AgentSessionStore {
                sessions: Mutex::new(HashMap::new()),
                starting: Mutex::new(HashSet::new()),
                hibernated: Mutex::new(HashMap::new()),
                pending_shutdowns: PendingShutdowns::default(),
                hibernation: config,
            }),
        }
    }

    /// 注册一个运行中的会话句柄，并登记其项目归属。若同 id 已存在不同句柄，
    /// 返回被覆盖的旧句柄（在锁外供调用方执行 `shutdown`）；同 `Arc` 返回 `None`。
    ///
    /// 注册成功后同步清除 `starting` 与 `hibernated` 占位。
    pub fn register(
        &self,
        project_id: i64,
        session_id: i64,
        handle: Arc<dyn AgentSessionHandle>,
    ) -> Option<Arc<dyn AgentSessionHandle>> {
        let previous = self.store.sessions.lock().ok().and_then(|mut sessions| {
            let next = RegisteredSession {
                project_id,
                handle: Arc::clone(&handle),
                last_active_at: Instant::now(),
            };
            let prev = sessions.insert(session_id, next);
            if let Ok(mut starting) = self.store.starting.lock() {
                starting.remove(&session_id);
            }
            if let Ok(mut hibernated) = self.store.hibernated.lock() {
                hibernated.remove(&session_id);
            }
            prev
        });
        previous
            .map(|entry| entry.handle)
            .filter(|old| !Arc::ptr_eq(old, &handle))
    }

    /// 注销会话句柄并返回（供调用方执行 `shutdown`）。
    ///
    /// 同时清除可能残留的 `starting` 与 `hibernated` 占位。
    pub fn unregister(&self, session_id: i64) -> Option<Arc<dyn AgentSessionHandle>> {
        let removed = self.store.sessions.lock().ok().and_then(|mut sessions| {
            let entry = sessions.remove(&session_id);
            if let Ok(mut starting) = self.store.starting.lock() {
                starting.remove(&session_id);
            }
            if let Ok(mut hibernated) = self.store.hibernated.lock() {
                hibernated.remove(&session_id);
            }
            entry.map(|record| record.handle)
        });
        removed
    }

    /// 取回运行中的会话句柄。
    pub fn get(&self, session_id: i64) -> Option<Arc<dyn AgentSessionHandle>> {
        self.store.sessions.lock().ok().and_then(|sessions| {
            sessions
                .get(&session_id)
                .map(|entry| Arc::clone(&entry.handle))
        })
    }

    /// 关闭归属指定项目的全部结构化会话与休眠占位：逐个 `shutdown` 真实句柄并摘除。
    /// 返回本次关闭的 session id（去重、升序）。
    pub fn shutdown_project(&self, project_id: i64) -> Vec<i64> {
        let (closed_handles, mut closed_ids): (Vec<Arc<dyn AgentSessionHandle>>, Vec<i64>) =
            match self.store.sessions.lock() {
                Ok(mut sessions) => {
                    let live_ids: Vec<i64> = sessions
                        .iter()
                        .filter(|(_, entry)| entry.project_id == project_id)
                        .map(|(session_id, _)| *session_id)
                        .collect();
                    let mut handles = Vec::with_capacity(live_ids.len());
                    let mut ids = live_ids.clone();
                    for session_id in live_ids {
                        if let Some(entry) = sessions.remove(&session_id) {
                            handles.push(entry.handle);
                        }
                    }
                    if let Ok(mut hibernated) = self.store.hibernated.lock() {
                        let hib_ids: Vec<i64> = hibernated
                            .iter()
                            .filter(|(_, entry)| entry.project_id == project_id)
                            .map(|(session_id, _)| *session_id)
                            .collect();
                        for session_id in hib_ids {
                            hibernated.remove(&session_id);
                            ids.push(session_id);
                        }
                    }
                    (handles, ids)
                }
                Err(_) => (Vec::new(), Vec::new()),
            };
        for handle in &closed_handles {
            handle.shutdown();
        }
        closed_ids.sort_unstable();
        closed_ids.dedup();
        closed_ids
    }

    /// 当前仍持有结构化句柄的项目 id（去重、升序）。
    pub fn registered_project_ids(&self) -> Vec<i64> {
        let Ok(sessions) = self.store.sessions.lock() else {
            return Vec::new();
        };
        let mut project_ids: Vec<i64> = sessions.values().map(|entry| entry.project_id).collect();
        project_ids.sort_unstable();
        project_ids.dedup();
        project_ids
    }

    /// Returns the pending permission count for a live session handle without holding registry locks.
    pub fn pending_permission_count(&self, session_id: i64) -> usize {
        self.get(session_id)
            .map(|handle| handle.pending_permission_count())
            .unwrap_or(0)
    }

    /// Returns whether any live session handle currently has pending permissions without holding registry locks.
    pub fn has_any_pending_permissions(&self) -> bool {
        let handles: Vec<Arc<dyn AgentSessionHandle>> = self
            .store
            .sessions
            .lock()
            .map(|sessions| {
                sessions
                    .values()
                    .map(|entry| Arc::clone(&entry.handle))
                    .collect()
            })
            .unwrap_or_default();
        handles
            .into_iter()
            .any(|handle| handle.pending_permission_count() > 0)
    }

    /// 判断指定会话是否仍由本注册表管理（覆盖 `sessions | starting | hibernated`）。
    pub fn contains(&self, session_id: i64) -> bool {
        let Ok(sessions) = self.store.sessions.lock() else {
            return false;
        };
        let in_sessions = sessions.contains_key(&session_id);
        let in_starting = self
            .store
            .starting
            .lock()
            .is_ok_and(|starting| starting.contains(&session_id));
        let in_hibernated = self
            .store
            .hibernated
            .lock()
            .is_ok_and(|hibernated| hibernated.contains_key(&session_id));
        in_sessions || in_starting || in_hibernated
    }

    /// 标记 session 为"启动中"：DB 已写入 `running`，但 handle 尚未 register。
    pub fn mark_starting(&self, session_id: i64) {
        if let Ok(mut starting) = self.store.starting.lock() {
            starting.insert(session_id);
        }
    }

    /// 清除"启动中"标记（启动失败或无需标记时调用）。
    pub fn unmark_starting(&self, session_id: i64) {
        if let Ok(mut starting) = self.store.starting.lock() {
            starting.remove(&session_id);
        }
    }

    /// 返回当前已注册真实句柄与休眠占位的 session id 快照（排除 `starting`）。
    pub fn session_ids(&self) -> Vec<i64> {
        let Ok(sessions) = self.store.sessions.lock() else {
            return Vec::new();
        };
        let mut ids: HashSet<i64> = sessions.keys().copied().collect();
        if let Ok(hibernated) = self.store.hibernated.lock() {
            ids.extend(hibernated.keys().copied());
        }
        let mut sorted: Vec<i64> = ids.into_iter().collect();
        sorted.sort_unstable();
        sorted
    }

    pub fn touch_activity(&self, session_id: i64) {
        self.touch_activity_at(session_id, Instant::now());
    }

    pub fn touch_activity_at(&self, session_id: i64, at: Instant) {
        if let Ok(mut sessions) = self.store.sessions.lock() {
            if let Some(entry) = sessions.get_mut(&session_id) {
                entry.last_active_at = at;
            }
        }
    }

    pub fn is_hibernated(&self, session_id: i64) -> bool {
        self.store
            .hibernated
            .lock()
            .is_ok_and(|hibernated| hibernated.contains_key(&session_id))
    }

    pub fn hibernated_snapshot(&self, session_id: i64) -> Option<HibernatedRuntimeSnapshot> {
        self.store
            .hibernated
            .lock()
            .ok()
            .and_then(|hibernated| hibernated.get(&session_id).map(|e| e.snapshot.clone()))
    }

    pub fn take_hibernated(&self, session_id: i64) -> Option<HibernatedSessionEntry> {
        self.store
            .hibernated
            .lock()
            .ok()
            .and_then(|mut hibernated| hibernated.remove(&session_id))
    }

    /// 若指定会话正在执行淘汰后的旧句柄 `shutdown()`，在释放注册表锁后等待其完成。
    pub fn wait_for_hibernated_shutdown(&self, session_id: i64) {
        self.store.pending_shutdowns.wait(session_id);
    }

    /// 淘汰空闲超时及超常驻槽位上限的会话，保留休眠占位并严格锁外 `shutdown()`。
    pub fn evict_idle_and_overflow_at(
        &self,
        now: Instant,
        can_resume: impl Fn(i64) -> Option<String>,
    ) -> Vec<i64> {
        let snapshot: Vec<(i64, i64, Arc<dyn AgentSessionHandle>, Instant)> = self
            .store
            .sessions
            .lock()
            .map(|sessions| {
                sessions
                    .iter()
                    .map(|(session_id, entry)| {
                        (
                            *session_id,
                            entry.project_id,
                            Arc::clone(&entry.handle),
                            entry.last_active_at,
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();

        let mut resident_count = 0usize;
        let mut eligible = Vec::new();
        let mut records: HashMap<i64, EvictionRecord> = HashMap::new();
        for (session_id, project_id, handle, last_active_at) in snapshot {
            if !handle.has_resident_process() {
                continue;
            }
            resident_count += 1;
            let Some(provider_session_id) = can_resume(session_id)
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty())
            else {
                continue;
            };
            if !handle.is_idle_for_hibernation() {
                continue;
            }
            eligible.push(EvictionCandidate {
                session_id,
                last_active_at,
            });
            records.insert(
                session_id,
                EvictionRecord {
                    session_id,
                    project_id,
                    provider_session_id,
                    handle,
                    last_active_at,
                },
            );
        }

        let selected =
            select_eviction_candidates(&eligible, resident_count, now, self.store.hibernation);
        let mut evicted = Vec::new();
        for session_id in selected {
            let Some(record) = records.remove(&session_id) else {
                continue;
            };
            if !record.handle.is_idle_for_hibernation() {
                continue;
            }
            let runtime_snapshot = record.handle.hibernation_snapshot();
            let done_guard = match (self.store.sessions.lock(), self.store.hibernated.lock()) {
                (Ok(mut sessions), Ok(mut hibernated)) => {
                    let unchanged = sessions.get(&record.session_id).is_some_and(|entry| {
                        Arc::ptr_eq(&entry.handle, &record.handle)
                            && entry.last_active_at == record.last_active_at
                    });
                    if unchanged {
                        sessions.remove(&record.session_id);
                        hibernated.insert(
                            record.session_id,
                            HibernatedSessionEntry {
                                project_id: record.project_id,
                                provider_session_id: record.provider_session_id,
                                hibernated_at: now,
                                snapshot: runtime_snapshot,
                            },
                        );
                        Some(self.store.pending_shutdowns.begin(record.session_id))
                    } else {
                        None
                    }
                }
                _ => None,
            };
            if let Some(_done_guard) = done_guard {
                record.handle.shutdown();
                evicted.push(record.session_id);
            }
        }
        evicted
    }
}

/// 测试支撑：供 registry 自身与 `app_state` 的单元测试复用的句柄替身。
#[cfg(test)]
pub(crate) mod test_support {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
    use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
    use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};

    /// 只记录 `shutdown` 调用次数的句柄替身：其余方法为空实现。
    pub(crate) struct RecordingStubHandle {
        shutdown_count: AtomicUsize,
        on_shutdown: std::sync::Mutex<Option<Box<dyn Fn() + Send>>>,
    }

    impl RecordingStubHandle {
        pub(crate) fn new() -> Self {
            Self {
                shutdown_count: AtomicUsize::new(0),
                on_shutdown: std::sync::Mutex::new(None),
            }
        }

        pub(crate) fn with_on_shutdown(on_shutdown: impl Fn() + Send + 'static) -> Self {
            Self {
                shutdown_count: AtomicUsize::new(0),
                on_shutdown: std::sync::Mutex::new(Some(Box::new(on_shutdown))),
            }
        }

        pub(crate) fn shutdown_count(&self) -> usize {
            self.shutdown_count.load(Ordering::Acquire)
        }
    }

    impl AgentSessionHandle for RecordingStubHandle {
        fn send_message(
            &self,
            _text: String,
            _attachments: Vec<AgentMessageAttachment>,
        ) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn cancel_turn(&self) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn respond_permission(
            &self,
            _request_id: &str,
            _decision: AgentPermissionDecision,
        ) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_model(&self, _model_id: String) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_effort(&self, _effort: Option<String>) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_mode(&self, _mode_id: &str) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
            Ok(Vec::new())
        }
        fn list_modes(&self) -> Vec<AgentMode> {
            Vec::new()
        }
        fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
            Ok(Vec::new())
        }
        fn shutdown(&self) {
            self.shutdown_count.fetch_add(1, Ordering::AcqRel);
            if let Ok(guard) = self.on_shutdown.lock() {
                if let Some(callback) = guard.as_ref() {
                    callback();
                }
            }
        }
        fn thread_id(&self) -> Option<String> {
            None
        }
    }
}

#[cfg(test)]
#[path = "session_registry_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "session_hibernation_tests.rs"]
mod session_hibernation_tests;

#[cfg(test)]
#[path = "session_hibernation_recheck_tests.rs"]
mod session_hibernation_recheck_tests;
