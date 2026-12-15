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
    agent_sessions.workflow_run_node_id
 FROM agent_sessions
 LEFT JOIN issues
   ON issues.id = agent_sessions.issue_id
  AND issues.project_id = agent_sessions.project_id
  AND issues.del = 0
 LEFT JOIN issue_external_refs AS refs
   ON refs.issue_id = issues.id
 INNER JOIN agent_profiles ON agent_profiles.id = agent_sessions.agent_profile_id";

pub(super) const ISSUE_SELECT_SQL: &str = concat!(
    "SELECT
    issues.id,
    issues.project_id,
    issues.title,
    issues.description,
    issues.status,
    (
        SELECT agent_sessions.id
        FROM agent_sessions
        WHERE agent_sessions.issue_id = issues.id
          AND agent_sessions.del = 0
        ORDER BY ",
    primary_order_clause!(),
    "
        LIMIT 1
    ) AS linked_session_id,
    (
        SELECT agent_sessions.status
        FROM agent_sessions
        WHERE agent_sessions.issue_id = issues.id
          AND agent_sessions.del = 0
        ORDER BY ",
    primary_order_clause!(),
    "
        LIMIT 1
    ) AS linked_session_status,
    (
        SELECT agent_sessions.attention
        FROM agent_sessions
        WHERE agent_sessions.issue_id = issues.id
          AND agent_sessions.del = 0
        ORDER BY ",
    primary_order_clause!(),
    "
        LIMIT 1
    ) AS linked_session_attention,
    (
        SELECT agent_sessions.log_path
        FROM agent_sessions
        WHERE agent_sessions.issue_id = issues.id
          AND agent_sessions.del = 0
        ORDER BY ",
    primary_order_clause!(),
    "
        LIMIT 1
    ) AS linked_session_log_path,
    (
        SELECT agent_sessions.latest_output
        FROM agent_sessions
        WHERE agent_sessions.issue_id = issues.id
          AND agent_sessions.del = 0
        ORDER BY ",
    primary_order_clause!(),
    "
        LIMIT 1
    ) AS linked_session_latest_output,
    (
        SELECT agent_sessions.agent_profile_id
        FROM agent_sessions
        WHERE agent_sessions.issue_id = issues.id
          AND agent_sessions.del = 0
        ORDER BY ",
    primary_order_clause!(),
    "
        LIMIT 1
    ) AS linked_session_agent_profile_id,
    (
        SELECT agent_sessions.display_mode
        FROM agent_sessions
        WHERE agent_sessions.issue_id = issues.id
          AND agent_sessions.del = 0
        ORDER BY ",
    primary_order_clause!(),
    "
        LIMIT 1
    ) AS linked_session_display_mode,
    (
        SELECT NULLIF(TRIM(agent_sessions.provider_session_id), '')
        FROM agent_sessions
        WHERE agent_sessions.issue_id = issues.id
          AND agent_sessions.del = 0
        ORDER BY ",
    primary_order_clause!(),
    "
        LIMIT 1
    ) AS linked_session_provider_session_id,
    (
        SELECT agent_profiles.agent_type
        FROM agent_sessions
        INNER JOIN agent_profiles
          ON agent_profiles.id = agent_sessions.agent_profile_id
        WHERE agent_sessions.issue_id = issues.id
          AND agent_sessions.del = 0
        ORDER BY ",
    primary_order_clause!(),
    "
        LIMIT 1
    ) AS linked_session_agent_type,
    issues.label_ids,
    issues.created_at,
    issues.updated_at,
    issues.number,
    issues.status_changed_at,
    issues.parent_issue_id,
    issues.stage
 FROM issues"
);

#[cfg(test)]
#[path = "issue_session_query_tests.rs"]
mod tests;
