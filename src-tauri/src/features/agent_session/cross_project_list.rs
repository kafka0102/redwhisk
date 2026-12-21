use std::path::Path;

use rusqlite::Connection;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::agent_session::{
    AgentSessionListItem, AgentSessionListResponse, AgentSessionStatus,
};
use crate::types::errors::CommandError;

use super::commands::open_initialized_agent_session_database;
use super::service::{
    agent_session_database_error, current_epoch_millis, project_completion_capabilities,
    AgentSessionRuntimeListResult, AgentSessionService,
};

const AGENT_SESSION_COMPLETED_LIST_LIMIT: usize = 50;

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
        let (can_complete_clean_for_project, can_complete_agent_commit_for_project) =
            project_completion_capabilities(&project.repo_path);

        if !is_running_only {
            super::storage_cleanup::prune_and_cleanup_project_sessions(
                &self.agent_session_repository,
                self.issue_repository.connection(),
                effective_data_dir,
                project_id,
                AGENT_SESSION_COMPLETED_LIST_LIMIT,
                current_epoch_millis()?,
            )
            .map_err(agent_session_database_error)?;
        }

        let mut rows = self
            .agent_session_repository
            .list_by_project_id_with_status(project_id, status)
            .map_err(agent_session_database_error)?;

        for row in rows.iter_mut() {
            if row.status == AgentSessionStatus::Running {
                row.attention = self.reconcile_running_session_attention_for_row(row)?;
            }
        }

        rows.sort_by(|left, right| {
            right
                .list_inserted_at
                .cmp(&left.list_inserted_at)
                .then_with(|| right.session_id.cmp(&left.session_id))
        });

        let now = current_epoch_millis()?;

        let projection_ctx = super::issue_sessions::ListItemProjectionContext {
            project_name: &project.name,
            repo_path: &project.repo_path,
            effective_data_dir,
            can_complete_clean_for_project,
            can_complete_agent_commit_for_project,
            now_ms: now,
            skip_completed_fs_checks: is_running_only,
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
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionRuntimeListResult, CommandError> {
        let service = AgentSessionService::new(
            IssueRepository::new(connection),
            ProjectRepository::new(connection),
            AgentProfileRepository::new(connection),
            AgentSessionRepository::new(connection),
        );
        service.reconcile_unrecoverable_running_sessions(
            project_id,
            pty_sessions,
            agent_registry,
        )?;

        let response = service.list_agent_sessions_in_dir_for_status_with_registry(
            Some(data_dir),
            project_id,
            status.as_ref(),
            Some(agent_registry),
        )?;
        let pruned_runtime_session_ids =
            service.runtime_session_ids_to_cleanup(project_id, &agent_registry.session_ids())?;

        Ok(AgentSessionRuntimeListResult {
            response,
            pruned_runtime_session_ids,
        })
    }

    pub(super) fn list_monitored_agent_sessions_on_connection(
        connection: &Connection,
        data_dir: &Path,
        pty_sessions: &PtySessionManager,
        agent_registry: &AgentSessionRegistry,
    ) -> Result<AgentSessionListResponse, CommandError> {
        let service = AgentSessionService::new(
            IssueRepository::new(connection),
            ProjectRepository::new(connection),
            AgentProfileRepository::new(connection),
            AgentSessionRepository::new(connection),
        );
        let projects = service
            .project_repository
            .list_recent()
            .map_err(agent_session_database_error)?;
        let mut sessions = Vec::new();

        for project in projects {
            service.reconcile_unrecoverable_running_sessions(
                project.id,
                pty_sessions,
                agent_registry,
            )?;
            sessions.extend(
                service
                    .list_agent_sessions_in_dir_for_status_with_registry(
                        Some(data_dir),
                        project.id,
                        None,
                        Some(agent_registry),
                    )?
                    .sessions,
            );
        }

        sessions.sort_by(|left, right| {
            right
                .last_active_at
                .cmp(&left.last_active_at)
                .then_with(|| right.session_id.cmp(&left.session_id))
        });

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

    /// 按作用域查询 Agent Session 列表并同步运行态状态：
    /// - `Some(project_id)` 复用单项目逻辑，项目不存在时返回 `ProjectNotFound`；
    /// - `None` 聚合全部未移除项目，并按 `list_inserted_at DESC, session_id DESC` 全局排序。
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
            .open()
            .map_err(CommandError::from)?;
        MigrationRunner::default()
            .run(&database.connection)
            .map_err(agent_session_database_error)?;
        Self::list_agent_sessions_for_scope_on_connection(
            &database.connection,
            data_dir,
            project_id,
            status,
            pty_sessions,
            agent_registry,
        )
    }

    fn list_agent_sessions_for_scope_on_connection(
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

        let service = AgentSessionService::new(
            IssueRepository::new(connection),
            ProjectRepository::new(connection),
            AgentProfileRepository::new(connection),
            AgentSessionRepository::new(connection),
        );
        let projects = service
            .project_repository
            .list_recent()
            .map_err(agent_session_database_error)?;
        let registered_session_ids = agent_registry.session_ids();

        let mut project_ids = Vec::with_capacity(projects.len());
        let mut ordered_sessions: Vec<(i64, AgentSessionListItem)> = Vec::new();

        for project in projects {
            project_ids.push(project.id);
            service.reconcile_unrecoverable_running_sessions(
                project.id,
                pty_sessions,
                agent_registry,
            )?;
            ordered_sessions.extend(
                service.list_agent_sessions_with_order_for_status_with_registry(
                    Some(data_dir),
                    project.id,
                    status.as_ref(),
                    Some(agent_registry),
                )?,
            );
        }

        let mut pruned_runtime_session_ids = service
            .agent_session_repository
            .list_runtime_cleanup_candidates_for_projects(&project_ids, &registered_session_ids)
            .map_err(agent_session_database_error)?;

        ordered_sessions.sort_by(|left, right| {
            right
                .0
                .cmp(&left.0)
                .then_with(|| right.1.session_id.cmp(&left.1.session_id))
        });
        pruned_runtime_session_ids.sort_unstable();
        pruned_runtime_session_ids.dedup();

        let sessions = ordered_sessions.into_iter().map(|(_, item)| item).collect();

        Ok(AgentSessionRuntimeListResult {
            response: AgentSessionListResponse { sessions },
            pruned_runtime_session_ids,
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
