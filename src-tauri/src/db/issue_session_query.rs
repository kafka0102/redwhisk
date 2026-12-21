use rusqlite::types::Value;

use crate::types::issue::{issue_status_from_str, IssueStatus, IssueStatusTotals};

pub(super) const BOARD_LANE_STATUSES: [IssueStatus; 7] = [
    IssueStatus::Planning,
    IssueStatus::Backlog,
    IssueStatus::Running,
    IssueStatus::Review,
    IssueStatus::Blocked,
    IssueStatus::Completed,
    IssueStatus::Cancelled,
];

pub(super) fn add_status_count(
    totals: &mut IssueStatusTotals,
    status: &str,
    count: i64,
) -> rusqlite::Result<()> {
    match issue_status_from_str(status)? {
        IssueStatus::Planning => totals.planning = count,
        IssueStatus::Backlog => totals.backlog = count,
        IssueStatus::Running => totals.running = count,
        IssueStatus::Review => totals.review = count,
        IssueStatus::Blocked => totals.blocked = count,
        IssueStatus::Completed => totals.completed = count,
        IssueStatus::Cancelled => totals.cancelled = count,
    }
    Ok(())
}

macro_rules! primary_order_clause {
    () => {
        "CASE WHEN agent_sessions.session_kind = 'subagent' THEN 1 ELSE 0 END ASC, \
         CASE agent_sessions.status WHEN 'running' THEN 0 WHEN 'stopped' THEN 1 WHEN 'crashed' THEN 2 ELSE 3 END ASC, \
         agent_sessions.started_at DESC, \
         agent_sessions.id DESC"
    };
}

pub const PRIMARY_SESSION_ORDER_SQL: &str = primary_order_clause!();

pub(crate) const AGENT_SESSION_LIST_SELECT_SQL: &str = "SELECT
    agent_sessions.id,
    agent_sessions.number,
    agent_sessions.project_id,
    agent_sessions.issue_id,
    issues.number AS issue_number,
    issues.title,
    issues.status,
    agent_sessions.agent_profile_id,
    agent_profiles.name,
    agent_sessions.title,
    agent_profiles.agent_type,
    agent_sessions.status,
    agent_sessions.attention,
    agent_sessions.is_turn_running,
    agent_sessions.workspace_mode,
    agent_sessions.working_dir,
    agent_sessions.workspace_path,
    agent_sessions.origin_branch,
    agent_sessions.workspace_branch,
    agent_sessions.worktree_owner,
    agent_sessions.log_path,
    agent_sessions.latest_output,
    agent_sessions.workflow_skill_name,
    COALESCE(agent_sessions.list_inserted_at, agent_sessions.started_at),
    agent_sessions.last_active_at,
    agent_sessions.started_at,
    agent_sessions.closed_at,
    agent_sessions.turn_ended_at,
    agent_sessions.turn_started_at,
    agent_sessions.processing_ms,
    agent_sessions.last_output_at,
    agent_sessions.display_mode,
    agent_sessions.startup_model,
    agent_sessions.token_input,
    agent_sessions.token_output,
    agent_sessions.token_cache,
    agent_sessions.runtime_log_path,
    agent_sessions.provider_session_id,
    issues.source AS issue_source,
    refs.provider AS issue_external_provider,
    agent_sessions.target_branch AS target_branch,
    agent_sessions.session_kind,
    agent_sessions.parent_session_id,
    agent_sessions.workflow_run_node_id,
    agent_sessions.startup_model_display_name
 FROM agent_sessions
 LEFT JOIN issues
   ON issues.id = agent_sessions.issue_id
  AND issues.project_id = agent_sessions.project_id
  AND issues.del = 0
 LEFT JOIN issue_external_refs AS refs
   ON refs.issue_id = issues.id
 INNER JOIN agent_profiles ON agent_profiles.id = agent_sessions.agent_profile_id";

pub(super) const ISSUE_SOURCE_VISIBILITY_SQL: &str =
    " AND projects.issue_source_mode IN ('mixed', issues.source)";

pub(super) fn append_issue_list_where(
    sql: &mut String,
    bindings: &mut Vec<Value>,
    project_id: i64,
    source_filter: Option<&str>,
    status: Option<&str>,
) {
    bindings.push(Value::Integer(project_id));
    sql.push_str(" WHERE issues.project_id = ?1 AND issues.del = 0");
    sql.push_str(ISSUE_SOURCE_VISIBILITY_SQL);
    if let Some(source) = source_filter {
        let idx = bindings.len() + 1;
        sql.push_str(&format!(" AND issues.source = ?{idx}"));
        bindings.push(Value::Text(source.to_string()));
    }
    if let Some(status) = status {
        let idx = bindings.len() + 1;
        sql.push_str(&format!(" AND issues.status = ?{idx}"));
        bindings.push(Value::Text(status.to_string()));
    }
}

pub(super) fn append_issue_list_page(
    sql: &mut String,
    bindings: &mut Vec<Value>,
    limit: Option<i64>,
    offset: Option<i64>,
) {
    sql.push_str(" ORDER BY issues.status_changed_at DESC, issues.created_at DESC, issues.id DESC");
    match (limit, offset) {
        (Some(limit), offset) => {
            let idx = bindings.len() + 1;
            sql.push_str(&format!(" LIMIT ?{idx}"));
            bindings.push(Value::Integer(limit.max(0)));
            if let Some(offset) = offset {
                let offset_idx = bindings.len() + 1;
                sql.push_str(&format!(" OFFSET ?{offset_idx}"));
                bindings.push(Value::Integer(offset.max(0)));
            }
        }
        (None, Some(offset)) => {
            let offset_idx = bindings.len() + 1;
            sql.push_str(&format!(" LIMIT -1 OFFSET ?{offset_idx}"));
            bindings.push(Value::Integer(offset.max(0)));
        }
        (None, None) => {}
    }
}

pub(super) const ISSUE_SELECT_SQL: &str = concat!(
    "SELECT
    issues.id,
    issues.project_id,
    issues.title,
    issues.description,
    issues.status,
    primary_session.id AS linked_session_id,
    primary_session.status AS linked_session_status,
    primary_session.attention AS linked_session_attention,
    primary_session.log_path AS linked_session_log_path,
    primary_session.latest_output AS linked_session_latest_output,
    primary_session.agent_profile_id AS linked_session_agent_profile_id,
    primary_session.display_mode AS linked_session_display_mode,
    NULLIF(TRIM(primary_session.provider_session_id), '') AS linked_session_provider_session_id,
    primary_profile.agent_type AS linked_session_agent_type,
    issues.label_ids,
    issues.created_at,
    issues.updated_at,
    issues.number,
    issues.status_changed_at,
    issues.parent_issue_id,
    issues.stage
 FROM issues
 INNER JOIN projects
   ON projects.id = issues.project_id
 LEFT JOIN agent_sessions AS primary_session
   ON primary_session.id = (
       SELECT agent_sessions.id
       FROM agent_sessions
       WHERE agent_sessions.issue_id = issues.id
         AND agent_sessions.del = 0
       ORDER BY ",
    primary_order_clause!(),
    "
       LIMIT 1
   )
 LEFT JOIN agent_profiles AS primary_profile
   ON primary_profile.id = primary_session.agent_profile_id"
);

#[cfg(test)]
#[path = "issue_session_query_tests.rs"]
mod tests;
