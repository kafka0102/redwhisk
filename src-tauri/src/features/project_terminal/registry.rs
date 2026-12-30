use std::collections::HashMap;
use std::hash::Hash;
use std::path::Path;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};

use crate::agent::pty_session_manager::PtySessionManager;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::project_terminal::ProjectTerminalSummary;
use crate::types::project_terminal_config::ProjectTerminalConfig;

use super::service::{project_terminal_persistence_error, TEMPORARY_PROJECT_TERMINAL_CONFIG_ID};

pub(super) const MAX_INACTIVE_TERMINALS: usize = 64;

#[derive(Clone)]
pub struct ProjectTerminalRegistry {
    next_session_id: Arc<AtomicI64>,
    access_seq: Arc<AtomicU64>,
    pub(super) sessions: Arc<Mutex<HashMap<i64, ProjectTerminalSession>>>,
    project_locks: Arc<Mutex<HashMap<i64, Weak<Mutex<()>>>>>,
    config_locks: Arc<Mutex<HashMap<(i64, i64), Weak<Mutex<()>>>>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProjectTerminalSession {
    pub(super) project_id: i64,
    pub(super) config_id: i64,
    pub(super) agent_session_id: Option<i64>,
    pub(super) name: String,
    pub(super) log_path: String,
    pub(super) is_active: bool,
    pub(super) last_access_seq: u64,
}
impl Default for ProjectTerminalRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl ProjectTerminalRegistry {
    pub fn new() -> Self {
        Self {
            next_session_id: Arc::new(AtomicI64::new(-1)),
            access_seq: Arc::new(AtomicU64::new(0)),
            sessions: Arc::new(Mutex::new(HashMap::new())),
            project_locks: Arc::new(Mutex::new(HashMap::new())),
            config_locks: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn next_access_seq(&self) -> u64 {
        self.access_seq.fetch_add(1, Ordering::Relaxed) + 1
    }

    pub(super) fn allocate_session_id(&self) -> i64 {
        self.next_session_id.fetch_sub(1, Ordering::SeqCst)
    }

    pub(super) fn insert(
        &self,
        session_id: i64,
        mut session: ProjectTerminalSession,
    ) -> Result<(), CommandError> {
        session.last_access_seq = self.next_access_seq();
        self.sessions
            .lock()
            .map_err(|_| {
                project_terminal_persistence_error("Project Terminal 保存失败。")
                    .with_reason("saveFailed")
            })?
            .insert(session_id, session);
        Ok(())
    }

    pub(super) fn find(
        &self,
        project_id: i64,
        session_id: i64,
    ) -> Result<ProjectTerminalSession, CommandError> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| persistence_query_error())?;
        let session = sessions
            .get_mut(&session_id)
            .filter(|session| session.project_id == project_id)
            .ok_or_else(|| {
                CommandError::new(
                    CommandErrorCode::ProjectTerminalValidationFailed,
                    "Project Terminal 不存在。",
                )
                .with_reason("terminalNotFound")
                .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id))
                .with_detail(
                    ErrorDetail::new("ProjectTerminal").with_value("sessionId", session_id),
                )
            })?;
        session.last_access_seq = self.next_access_seq();
        Ok(session.clone())
    }

    pub(super) fn sessions_by_config_id(
        &self,
        project_id: i64,
        config_id: i64,
    ) -> Result<Vec<(i64, ProjectTerminalSession)>, CommandError> {
        let session = self
            .sessions
            .lock()
            .map_err(|_| {
                project_terminal_persistence_error("Project Terminal 查询失败。")
                    .with_reason("queryFailed")
            })?
            .iter()
            .filter(|(_, session)| {
                session.project_id == project_id && session.config_id == config_id
            })
            .map(|(session_id, session)| (*session_id, session.clone()))
            .collect();

        Ok(session)
    }

    pub(super) fn rename_session(
        &self,
        project_id: i64,
        config_id: i64,
        name: &str,
    ) -> Result<(), CommandError> {
        let mut sessions = self.sessions.lock().map_err(|_| {
            project_terminal_persistence_error("Project Terminal 保存失败。")
                .with_reason("saveFailed")
        })?;
        for (_, session) in sessions.iter_mut().filter(|(_, session)| {
            session.project_id == project_id && session.config_id == config_id
        }) {
            session.name = name.to_string();
        }

        Ok(())
    }

    pub(super) fn remove_sessions_by_config_id(
        &self,
        project_id: i64,
        config_id: i64,
    ) -> Result<Vec<(i64, ProjectTerminalSession)>, CommandError> {
        let mut sessions = self.sessions.lock().map_err(|_| {
            project_terminal_persistence_error("Project Terminal 删除失败。")
                .with_reason("deleteFailed")
        })?;
        let session_ids = sessions
            .iter()
            .filter(|(_, session)| {
                session.project_id == project_id && session.config_id == config_id
            })
            .map(|(session_id, _)| *session_id)
            .collect::<Vec<_>>();
        let removed = session_ids
            .into_iter()
            .filter_map(|session_id| {
                sessions
                    .remove(&session_id)
                    .map(|session| (session_id, session))
            })
            .collect();

        Ok(removed)
    }

    pub(crate) fn has_temporary_sessions_for_agent_session(&self, agent_session_id: i64) -> bool {
        let Ok(sessions) = self.sessions.lock() else {
            return false;
        };
        sessions.values().any(|session| {
            session.config_id == TEMPORARY_PROJECT_TERMINAL_CONFIG_ID
                && session.agent_session_id == Some(agent_session_id)
        })
    }

    pub(super) fn remove_temporary_sessions_for_agent_session(
        &self,
        agent_session_id: i64,
    ) -> Vec<(i64, ProjectTerminalSession)> {
        let Ok(mut sessions) = self.sessions.lock() else {
            return Vec::new();
        };
        let mut session_ids: Vec<i64> = sessions
            .iter()
            .filter(|(_, session)| {
                session.config_id == TEMPORARY_PROJECT_TERMINAL_CONFIG_ID
                    && session.agent_session_id == Some(agent_session_id)
            })
            .map(|(session_id, _)| *session_id)
            .collect();
        session_ids.sort_unstable();
        session_ids
            .into_iter()
            .filter_map(|session_id| {
                sessions
                    .remove(&session_id)
                    .map(|session| (session_id, session))
            })
            .collect()
    }

    pub(super) fn active_temporary_session_ids(
        &self,
        project_id: i64,
        pty_sessions: &PtySessionManager,
    ) -> Result<Vec<i64>, CommandError> {
        let sessions = self.sessions.lock().map_err(|_| {
            CommandError::new(
                CommandErrorCode::ProjectTerminalPersistenceFailed,
                "Failed to query project terminals.",
            )
            .with_reason("queryFailed")
        })?;
        let mut ids: Vec<i64> = sessions
            .iter()
            .filter(|(session_id, session)| {
                session.project_id == project_id
                    && session.config_id == TEMPORARY_PROJECT_TERMINAL_CONFIG_ID
                    && session.is_active
                    && pty_sessions.contains(**session_id)
            })
            .map(|(session_id, _)| *session_id)
            .collect();
        ids.sort_unstable();
        Ok(ids)
    }

    pub(super) fn mark_inactive(&self, session_id: i64) {
        let Ok(mut sessions) = self.sessions.lock() else {
            return;
        };
        let Some((project_id, config_id)) = sessions.get_mut(&session_id).map(|session| {
            session.is_active = false;
            session.last_access_seq = self.next_access_seq();
            (session.project_id, session.config_id)
        }) else {
            return;
        };

        if config_id > 0 {
            sessions.retain(|&id, session| {
                id == session_id
                    || session.is_active
                    || session.project_id != project_id
                    || session.config_id != config_id
            });
        }

        loop {
            let inactive_count = sessions.values().filter(|s| !s.is_active).count();
            if inactive_count <= MAX_INACTIVE_TERMINALS {
                break;
            }
            let Some(victim_id) = sessions
                .iter()
                .filter(|(_, s)| !s.is_active)
                .min_by_key(|(id, s)| (s.last_access_seq, **id))
                .map(|(id, _)| *id)
            else {
                break;
            };
            sessions.remove(&victim_id);
        }
    }

    pub(crate) fn remove_project(&self, project_id: i64) -> Vec<ProjectTerminalSession> {
        let removed = if let Ok(mut sessions) = self.sessions.lock() {
            let ids: Vec<i64> = sessions
                .iter()
                .filter(|(_, session)| session.project_id == project_id)
                .map(|(id, _)| *id)
                .collect();
            ids.into_iter()
                .filter_map(|id| sessions.remove(&id))
                .collect()
        } else {
            Vec::new()
        };
        self.prune_dead_locks();
        removed
    }

    pub(crate) fn clear_all(&self) -> Vec<ProjectTerminalSession> {
        let removed = if let Ok(mut sessions) = self.sessions.lock() {
            sessions.drain().map(|(_, session)| session).collect()
        } else {
            Vec::new()
        };
        self.prune_dead_locks();
        removed
    }

    fn prune_dead_locks(&self) {
        if let Ok(mut locks) = self.project_locks.lock() {
            locks.retain(|_, weak| weak.strong_count() > 0);
        }
        if let Ok(mut locks) = self.config_locks.lock() {
            locks.retain(|_, weak| weak.strong_count() > 0);
        }
    }

    #[cfg(test)]
    pub(crate) fn register_for_test_session(
        &self,
        project_id: i64,
        config_id: i64,
        is_active: bool,
    ) -> i64 {
        let sid = self.allocate_session_id();
        self.insert(
            sid,
            ProjectTerminalSession {
                project_id,
                config_id,
                agent_session_id: (config_id == TEMPORARY_PROJECT_TERMINAL_CONFIG_ID).then_some(1),
                name: format!("test-term-{sid}"),
                log_path: String::new(),
                is_active,
                last_access_seq: 0,
            },
        )
        .expect("insert test terminal session");
        sid
    }

    #[cfg(test)]
    pub(crate) fn set_test_session_agent(&self, sid: i64, agent_session_id: Option<i64>) {
        let mut sessions = self.sessions.lock().expect("lock");
        sessions.get_mut(&sid).expect("s").agent_session_id = agent_session_id;
    }

    #[cfg(test)]
    pub(crate) fn session_count(&self) -> usize {
        self.sessions.lock().map(|guard| guard.len()).unwrap_or(0)
    }

    #[cfg(test)]
    pub(crate) fn contains_session(&self, session_id: i64) -> bool {
        self.sessions
            .lock()
            .map(|guard| guard.contains_key(&session_id))
            .unwrap_or(false)
    }

    #[cfg(test)]
    pub(crate) fn project_lock_table_len(&self) -> usize {
        self.project_locks
            .lock()
            .map(|guard| guard.len())
            .unwrap_or(0)
    }

    #[cfg(test)]
    pub(crate) fn config_lock_table_len(&self) -> usize {
        self.config_locks
            .lock()
            .map(|guard| guard.len())
            .unwrap_or(0)
    }

    pub(super) fn remove(
        &self,
        project_id: i64,
        session_id: i64,
    ) -> Result<ProjectTerminalSession, CommandError> {
        let mut sessions = self.sessions.lock().map_err(|_| {
            project_terminal_persistence_error("Project Terminal 删除失败。")
                .with_reason("deleteFailed")
        })?;
        let session = sessions.get(&session_id).cloned().ok_or_else(|| {
            CommandError::new(
                CommandErrorCode::ProjectTerminalValidationFailed,
                "Project Terminal 不存在。",
            )
            .with_reason("terminalNotFound")
            .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id))
            .with_detail(ErrorDetail::new("ProjectTerminal").with_value("sessionId", session_id))
        })?;

        if session.project_id != project_id {
            return Err(CommandError::new(
                CommandErrorCode::ProjectTerminalValidationFailed,
                "Project Terminal 不属于当前 Project。",
            )
            .with_reason("terminalNotInProject")
            .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id))
            .with_detail(ErrorDetail::new("ProjectTerminal").with_value("sessionId", session_id)));
        }

        sessions.remove(&session_id);

        Ok(session)
    }

    pub(super) fn with_config_lock<T>(
        &self,
        project_id: i64,
        config_id: i64,
        action: impl FnOnce() -> Result<T, CommandError>,
    ) -> Result<T, CommandError> {
        let lock = acquire_weak_lock(&self.config_locks, (project_id, config_id))?;
        let _guard = lock.lock().map_err(|_| {
            project_terminal_persistence_error("Project Terminal 保存失败。")
                .with_reason("saveFailed")
        })?;
        action()
    }

    pub(super) fn with_project_lock<T>(
        &self,
        project_id: i64,
        action: impl FnOnce() -> Result<T, CommandError>,
    ) -> Result<T, CommandError> {
        let lock = acquire_weak_lock(&self.project_locks, project_id)?;
        let _guard = lock.lock().map_err(|_| {
            project_terminal_persistence_error("Project Terminal 保存失败。")
                .with_reason("saveFailed")
        })?;
        action()
    }
}

fn persistence_query_error() -> CommandError {
    CommandError::new(
        CommandErrorCode::ProjectTerminalPersistenceFailed,
        "Failed to query project terminal.",
    )
    .with_reason("queryFailed")
}

fn persistence_save_error() -> CommandError {
    CommandError::new(
        CommandErrorCode::ProjectTerminalPersistenceFailed,
        "Failed to save project terminal.",
    )
    .with_reason("saveFailed")
}

fn acquire_weak_lock<K: Eq + Hash>(
    table: &Mutex<HashMap<K, Weak<Mutex<()>>>>,
    key: K,
) -> Result<Arc<Mutex<()>>, CommandError> {
    let mut locks = table.lock().map_err(|_| persistence_save_error())?;
    locks.retain(|_, weak| weak.strong_count() > 0);
    if let Some(existing) = locks.get(&key).and_then(Weak::upgrade) {
        return Ok(existing);
    }
    let lock = Arc::new(Mutex::new(()));
    locks.insert(key, Arc::downgrade(&lock));
    Ok(lock)
}
pub(super) fn project_terminal_summary(
    config: ProjectTerminalConfig,
    session: Option<(i64, ProjectTerminalSession)>,
    pty_sessions: &PtySessionManager,
) -> ProjectTerminalSummary {
    let session_id = match session {
        Some((session_id, session)) if session.is_active && pty_sessions.contains(session_id) => {
            session_id
        }
        _ => 0,
    };

    ProjectTerminalSummary {
        config_id: config.id,
        session_id,
        name: config.name,
        working_dir: config.working_dir,
        launch_command: config.launch_command,
    }
}

pub(super) fn preferred_project_terminal_session(
    sessions: Vec<(i64, ProjectTerminalSession)>,
    pty_sessions: &PtySessionManager,
) -> Option<(i64, ProjectTerminalSession)> {
    sessions
        .iter()
        .find(|(session_id, session)| session.is_active && pty_sessions.contains(*session_id))
        .cloned()
        .or_else(|| sessions.into_iter().next())
}

pub(super) fn final_path_segment(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or(path)
        .to_string()
}
