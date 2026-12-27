use std::collections::HashMap;
use std::path::Path;

use rusqlite::Connection;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_cross_project_query::{
    list_active_project_sessions_with_status, list_monitored_agent_sessions_global,
    CrossProjectSessionListRow,
};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::types::agent_session::{
    AgentSessionListItem, AgentSessionListResponse, AgentSessionStatus,
};
use crate::types::errors::CommandError;
use crate::types::issue::IssueStatus;

use super::commands::open_initialized_agent_session_database;
use super::service::{
    agent_session_database_error, current_epoch_millis, project_completion_capabilities,
    AgentSessionRuntimeListResult, AgentSessionService,
};

const MONITORED_RECENT_SESSION_LIMIT: usize = 3;

fn project_cross_project_rows(
    entries: Vec<CrossProjectSessionListRow>,
    effective_data_dir: Option<&Path>,
    now_ms: i64,
    skip_completed_fs_checks: bool,
    skip_latest_output_disk_read: bool,
    agent_registry: Option<&AgentSessionRegistry>,
) -> Vec<AgentSessionListItem> {
    let mut capabilities_by_project: HashMap<i64, (bool, bool)> = HashMap::new();
    entries
        .into_iter()
        .map(|entry| {
            let needs_completion_caps = entry.row.status == AgentSessionStatus::Running
                && entry.row.issue_status == Some(IssueStatus::Review);
            let (can_complete_clean_for_project, can_complete_agent_commit_for_project) =
                if needs_completion_caps {
                    *capabilities_by_project
                        .entry(entry.row.project_id)
                        .or_insert_with(|| {
                            project_completion_capabilities(&entry.project_repo_path)
                        })
                } else {
                    (false, false)
                };
            let projection_ctx = super::issue_sessions::ListItemProjectionContext {
                project_name: &entry.project_name,
                effective_data_dir,
                can_complete_clean_for_project,
                can_complete_agent_commit_for_project,
                now_ms,
                skip_completed_fs_checks,
                skip_latest_output_disk_read,
                agent_registry,
            };
            super::issue_sessions::project_agent_session_list_item(entry.row, &projection_ctx)
        })
        .collect()
}

impl AgentSessionService<'_> {
    pub(super) fn list_agent_sessions_in_dir(
        &self,
        data_dir: Option<&Path>,
        project_id: i64,
    ) -> Result<AgentSessionListResponse, CommandError> {
        self.list_agent_sessions_in_dir_for_status_with_registry(data_dir, project_id, None, None)
    }

    pub(super) fn list_agent_sessions_in_dir_for_status_with_registry(
        &self,
        data_dir: Option<&Path>,
        project_id: i64,
        status: Option<&AgentSessionStatus>,
        agent_registry: Option<&AgentSessionRegistry>,
    ) -> Result<AgentSessionListResponse, CommandError> {
        let sessions = self
            .list_agent_sessions_with_order_for_status_with_registry(
                data_dir,
                project_id,
                status,
                agent_registry,
            )?
            .into_iter()
            .map(|(_, item)| item)
            .collect();
        Ok(AgentSessionListResponse { sessions })
    }

    #[cfg(test)]
    pub(super) fn list_agent_sessions_with_order(
        &self,
        data_dir: Option<&Path>,
        project_id: i64,
    ) -> Result<Vec<(i64, AgentSessionListItem)>, CommandError> {
        self.list_agent_sessions_with_order_for_status_with_registry(
            data_dir, project_id, None, None,
        )
    }

    pub(super) fn list_agent_sessions_with_order_for_status_with_registry(
        &self,
        data_dir: Option<&Path>,
        project_id: i64,
        status: Option<&AgentSessionStatus>,
        agent_registry: Option<&AgentSessionRegistry>,
    ) -> Result<Vec<(i64, AgentSessionListItem)>, CommandError> {
        let inferred_dir = self
            .issue_repository
            .connection()
            .path()
            .filter(|path| !path.is_empty())
            .and_then(|path| Path::new(path).parent());
        let effective_data_dir = data_dir.or(inferred_dir);
        let project = self.project_by_id(project_id)?;
        let is_running_only = matches!(status, Some(AgentSessionStatus::Running));
        let mut rows = self
            .agent_session_repository
            .list_by_project_id_with_status(project_id, status)
            .map_err(agent_session_database_error)?;

        let has_running_review = rows.iter().any(|row| {
            row.status == AgentSessionStatus::Running
                && row.issue_status == Some(IssueStatus::Review)
        });
        let (can_complete_clean_for_project, can_complete_agent_commit_for_project) =
            if has_running_review {
                project_completion_capabilities(&project.repo_path)
            } else {
                (false, false)
            };

        rows.sort_by(|left, right| {
            right
                .list_inserted_at
                .cmp(&left.list_inserted_at)
                .then_with(|| right.session_id.cmp(&left.session_id))
        });

        let now = current_epoch_millis()?;

        let projection_ctx = super::issue_sessions::ListItemProjectionContext {
            project_name: &project.name,
            effective_data_dir,
            can_complete_clean_for_project,
            can_complete_agent_commit_for_project,
            now_ms: now,
            skip_completed_fs_checks: is_running_only,
            skip_latest_output_disk_read: false,
            agent_registry,
        };

        let sessions = rows
            .into_iter()
            .map(|row| {
                let list_inserted_at = row.list_inserted_at;
                let item =
                    super::issue_sessions::project_agent_session_list_item(row, &projection_ctx);
                (list_inserted_at, item)
            })
            .collect();

        Ok(sessions)
    }

    pub(super) fn list_agent_sessions_on_connection(
        connection: &Connection,
        data_dir: &Path,
        project_id: i64,
        status: Option<AgentSessionStatus>,
        _pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionRuntimeListResult, CommandError> {
        let service = AgentSessionService::new(
            IssueRepository::new(connection),
            ProjectRepository::new(connection),
            AgentProfileRepository::new(connection),
            AgentSessionRepository::new(connection),
        );
        let response = service.list_agent_sessions_in_dir_for_status_with_registry(
            Some(data_dir),
            project_id,
            status.as_ref(),
            Some(agent_registry),
        )?;

        Ok(AgentSessionRuntimeListResult {
            response,
            pruned_runtime_session_ids: Vec::new(),
        })
    }

    pub(super) fn list_monitored_agent_sessions_on_connection(
        connection: &Connection,
        data_dir: &Path,
        _pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionListResponse, CommandError> {
        let entries =
            list_monitored_agent_sessions_global(connection, MONITORED_RECENT_SESSION_LIMIT)
                .map_err(agent_session_database_error)?;
        let now_ms = current_epoch_millis()?;
        let sessions = project_cross_project_rows(
            entries,
            Some(data_dir),
            now_ms,
            true,
            true,
            Some(agent_registry),
        );

        Ok(AgentSessionListResponse { sessions })
    }

    pub(crate) fn list_monitored_agent_sessions_in_initialized_data_dir(
        data_dir: impl AsRef<Path>,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionListResponse, CommandError> {
        let data_dir = data_dir.as_ref();
        let database = open_initialized_agent_session_database(data_dir)?;
        Self::list_monitored_agent_sessions_on_connection(
            &database.connection,
            data_dir,
            pty_sessions,
            agent_registry,
        )
    }

    /// 供已走 `prepare_agent_session_data_dir` 的命令热路径调用，跳过重复全量迁移。
    pub(crate) fn list_agent_sessions_for_scope_in_initialized_data_dir(
        data_dir: impl AsRef<Path>,
        project_id: Option<i64>,
        status: Option<AgentSessionStatus>,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionRuntimeListResult, CommandError> {
        let data_dir = data_dir.as_ref();
        let database = open_initialized_agent_session_database(data_dir)?;
        Self::list_agent_sessions_for_scope_on_connection(
            &database.connection,
            data_dir,
            project_id,
            status,
            pty_sessions,
            agent_registry,
        )
    }

    /// 按作用域只读查询 Agent Session 列表：
    /// - `Some(project_id)` 复用单项目逻辑，项目不存在时返回 `ProjectNotFound`；
    /// - `None` 通过单条 SQL 聚合全部未移除项目（含 `hidden_in_all = 1`），并按 `list_inserted_at DESC, session_id DESC` 全局排序。
    pub fn list_agent_sessions_for_scope_in_data_dir(
        data_dir: impl AsRef<Path>,
        project_id: Option<i64>,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionRuntimeListResult, CommandError> {
        Self::list_agent_sessions_for_scope_in_data_dir_with_status(
            data_dir,
            project_id,
            None,
            pty_sessions,
            agent_registry,
        )
    }

    pub fn list_agent_sessions_for_scope_in_data_dir_with_status(
        data_dir: impl AsRef<Path>,
        project_id: Option<i64>,
        status: Option<AgentSessionStatus>,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionRuntimeListResult, CommandError> {
        let data_dir = data_dir.as_ref();
        let database = DatabaseConfig::new(data_dir)
            .open_or_migrate_with(CommandError::from, agent_session_database_error)?;
        Self::list_agent_sessions_for_scope_on_connection(
            &database.connection,
            data_dir,
            project_id,
            status,
            pty_sessions,
            agent_registry,
        )
    }

    pub(super) fn list_agent_sessions_for_scope_on_connection(
        connection: &Connection,
        data_dir: &Path,
        project_id: Option<i64>,
        status: Option<AgentSessionStatus>,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionRuntimeListResult, CommandError> {
        if let Some(project_id) = project_id {
            return Self::list_agent_sessions_on_connection(
                connection,
                data_dir,
                project_id,
                status,
                pty_sessions,
                agent_registry,
            );
        }

        let is_running_only = matches!(status, Some(AgentSessionStatus::Running));
        let entries = list_active_project_sessions_with_status(connection, status.as_ref())
            .map_err(agent_session_database_error)?;
        let now_ms = current_epoch_millis()?;
        let sessions = project_cross_project_rows(
            entries,
            Some(data_dir),
            now_ms,
            is_running_only,
            false,
            Some(agent_registry),
        );

        Ok(AgentSessionRuntimeListResult {
            response: AgentSessionListResponse { sessions },
            pruned_runtime_session_ids: Vec::new(),
        })
    }
}

/// 变更页 running 检测与单窗口筛选共用：按 `status` 过滤列表，不传则返回全量。
#[cfg(test)]
pub(super) fn filter_sessions_by_status(
    mut response: AgentSessionListResponse,
    status: Option<AgentSessionStatus>,
) -> AgentSessionListResponse {
    if let Some(status) = status {
        response.sessions.retain(|session| session.status == status);
    }
    response
}
