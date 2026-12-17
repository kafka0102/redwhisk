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
    agent_session_database_error, AgentSessionRuntimeListResult, AgentSessionService,
};

impl AgentSessionService<'_> {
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

        let response = service.list_agent_sessions_in_dir_for_status(
            Some(data_dir),
            project_id,
            status.as_ref(),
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
                    .list_agent_sessions_in_dir(Some(data_dir), project.id)?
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
            ordered_sessions.extend(service.list_agent_sessions_with_order_for_status(
                Some(data_dir),
                project.id,
                status.as_ref(),
            )?);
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
