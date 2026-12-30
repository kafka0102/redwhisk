use std::path::Path;

use rusqlite::params;

use super::log_path_lexical::is_completed_standalone_session_lexical;
use super::service::{
    agent_session_database_error, current_epoch_millis, project_completion_capabilities,
    turn_still_running_by_grace, AgentSessionService,
};
use super::session_log_latest_output::latest_output_from_session_log_for_status;
use super::startup_model_display::resolve_projected_startup_model_display_name;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::{agent_session_list_row_from_row, AgentSessionListRow};
use crate::db::issue_session_query::{AGENT_SESSION_LIST_SELECT_SQL, PRIMARY_SESSION_ORDER_SQL};
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::types::agent_session::{AgentSessionListItem, AgentSessionStatus};
use crate::types::agent_session_multi::{
    IssueSharedWorktreeInfo, ListIssueAgentSessionsInput, ListIssueAgentSessionsResponse,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::IssueStatus;

pub(super) struct ListItemProjectionContext<'a> {
    pub project_name: &'a str,
    pub effective_data_dir: Option<&'a Path>,
    pub can_complete_clean_for_project: bool,
    pub can_complete_agent_commit_for_project: bool,
    pub now_ms: i64,
    pub skip_completed_fs_checks: bool,
    pub skip_latest_output_disk_read: bool,
    pub agent_registry: Option<&'a AgentSessionRegistry>,
}

pub(super) fn project_agent_session_list_item(
    row: AgentSessionListRow,
    ctx: &ListItemProjectionContext<'_>,
) -> AgentSessionListItem {
    let is_session_running = row.status == AgentSessionStatus::Running;
    let latest_output = row.latest_output.or_else(|| {
        if ctx.skip_latest_output_disk_read || is_session_running {
            None
        } else {
            latest_output_from_session_log_for_status(&row.log_path, true)
        }
    });
    let can_complete_clean = ctx.can_complete_clean_for_project
        && is_session_running
        && row.issue_status == Some(IssueStatus::Review);
    let can_complete_agent_commit = ctx.can_complete_agent_commit_for_project
        && is_session_running
        && row.issue_status == Some(IssueStatus::Review);
    let original_session_unavailable_reason = if ctx.skip_completed_fs_checks {
        None
    } else {
        let is_completed_standalone = ctx.effective_data_dir.is_some_and(|dir| {
            is_completed_standalone_session_lexical(
                dir,
                row.status.clone(),
                row.issue_id,
                &row.log_path,
            )
        });
        super::original_session::compute_original_session_db_unavailable_reason(
            row.issue_status.as_ref(),
            is_completed_standalone,
            &row.agent_type,
            row.provider_session_id.as_deref(),
        )
    };

    let startup_model_display_name = resolve_projected_startup_model_display_name(
        row.startup_model_display_name.as_deref(),
        row.startup_model.as_deref(),
        &row.agent_type,
        is_session_running,
        row.session_id,
        ctx.agent_registry,
    );

    AgentSessionListItem {
        session_id: row.session_id,
        number: row.number,
        project_id: row.project_id,
        project_name: ctx.project_name.to_string(),
        issue_id: row.issue_id,
        issue_number: row.issue_number,
        issue_title: row.issue_title,
        issue_status: row.issue_status,
        issue_source: row.issue_source,
        issue_external_provider: row.issue_external_provider,
        agent_profile_id: row.agent_profile_id,
        agent_profile_name: row.agent_profile_name,
        can_complete_clean,
        can_complete_agent_commit,
        title: row.title,
        agent_type: row.agent_type,
        display_mode: row.display_mode,
        status: row.status,
        attention: row.attention,
        is_turn_running: is_session_running
            && row.is_turn_running
            && turn_still_running_by_grace(row.turn_ended_at, ctx.now_ms),
        pending_permission_count: Some(if is_session_running {
            ctx.agent_registry
                .map(|registry| registry.pending_permission_count(row.session_id))
                .unwrap_or(0)
        } else {
            0
        }),
        workspace_mode: row.workspace_mode,
        working_dir: row.working_dir,
        workspace_path: row.workspace_path,
        origin_branch: row.origin_branch,
        target_branch: row.target_branch,
        workspace_branch: row.workspace_branch,
        worktree_owner: row.worktree_owner,
        log_path: row.log_path,
        runtime_log_path: row.runtime_log_path,
        latest_output,
        workflow_skill_name: row.workflow_skill_name,
        last_active_at: row.last_active_at,
        started_at: row.started_at,
        closed_at: row.closed_at,
        processing_ms: row.processing_ms,
        last_output_at: row.last_output_at,
        startup_model: row.startup_model,
        startup_model_display_name,
        token_input: row.token_input,
        token_output: row.token_output,
        token_cache: row.token_cache,
        provider_session_id: row.provider_session_id,
        original_session_unavailable_reason,
        session_kind: row.session_kind,
        parent_session_id: row.parent_session_id,
        workflow_run_node_id: row.workflow_run_node_id,
    }
}

impl<'connection> AgentSessionService<'connection> {
    pub fn list_issue_agent_sessions(
        &self,
        data_dir: Option<&Path>,
        input: ListIssueAgentSessionsInput,
    ) -> Result<ListIssueAgentSessionsResponse, CommandError> {
        let inferred_dir = self
            .issue_repository
            .connection()
            .path()
            .filter(|path| !path.is_empty())
            .and_then(|path| Path::new(path).parent());
        let effective_data_dir = data_dir.or(inferred_dir);

        let project = self.project_by_id(input.project_id)?;
        let issue = self
            .issue_repository
            .find_by_id(input.issue_id)
            .map_err(agent_session_database_error)?
            .ok_or_else(|| {
                CommandError::new(CommandErrorCode::IssueNotFound, "Issue not found.")
                    .with_reason("issueNotFound")
                    .with_detail(ErrorDetail::new("Issue").with_value("issueId", input.issue_id))
            })?;

        if issue.project_id != input.project_id {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Issue does not belong to this project.",
            )
            .with_reason("issueNotInProject")
            .with_detail(ErrorDetail::new("Issue").with_value("issueId", input.issue_id))
            .with_detail(ErrorDetail::new("Project").with_value("projectId", input.project_id)));
        }

        let (can_complete_clean_for_project, can_complete_agent_commit_for_project) =
            project_completion_capabilities(&project.repo_path);
        let now_ms = current_epoch_millis()?;

        let sql = format!(
            "{AGENT_SESSION_LIST_SELECT_SQL}
             WHERE agent_sessions.project_id = ?1
               AND agent_sessions.issue_id = ?2
               AND (?3 = 1 OR agent_sessions.del = 0)
               AND (?4 = 1 OR agent_sessions.status != 'closed')
             ORDER BY {PRIMARY_SESSION_ORDER_SQL}"
        );
        let connection = self.issue_repository.connection();
        let mut statement = connection
            .prepare(&sql)
            .map_err(agent_session_database_error)?;
        let include_deleted_flag = i64::from(input.include_deleted);
        let include_closed_flag = i64::from(input.include_closed);
        let rows = statement
            .query_map(
                params![
                    input.project_id,
                    input.issue_id,
                    include_deleted_flag,
                    include_closed_flag
                ],
                agent_session_list_row_from_row,
            )
            .map_err(agent_session_database_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(agent_session_database_error)?;

        let projection_ctx = ListItemProjectionContext {
            project_name: &project.name,
            effective_data_dir,
            can_complete_clean_for_project,
            can_complete_agent_commit_for_project,
            now_ms,
            skip_completed_fs_checks: false,
            skip_latest_output_disk_read: false,
            agent_registry: None,
        };
        let sessions = rows
            .into_iter()
            .map(|row| project_agent_session_list_item(row, &projection_ctx))
            .collect();

        let refcount_repo = WorktreeRefcountRepository::new(connection);
        let shared_worktree = refcount_repo
            .find_latest_by_issue_id(input.project_id, input.issue_id)
            .map_err(agent_session_database_error)?
            .map(|record| {
                let active_session_ids = refcount_repo
                    .list_active_session_ids(record.id)
                    .map_err(agent_session_database_error)?;
                Ok::<_, CommandError>(IssueSharedWorktreeInfo {
                    workspace_path: record.workspace_path,
                    workspace_branch: record.workspace_branch.unwrap_or_default(),
                    target_branch: record.target_branch,
                    worktree_owner: record.worktree_owner,
                    ref_count: record.ref_count,
                    status: record.status,
                    active_session_ids,
                })
            })
            .transpose()?;

        Ok(ListIssueAgentSessionsResponse {
            sessions,
            shared_worktree,
        })
    }
}
