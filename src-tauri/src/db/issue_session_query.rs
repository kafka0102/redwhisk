macro_rules! primary_order_clause {
    () => {
        "CASE WHEN agent_sessions.session_kind = 'subagent' THEN 1 ELSE 0 END ASC, \
         CASE agent_sessions.status WHEN 'running' THEN 0 WHEN 'stopped' THEN 1 WHEN 'crashed' THEN 2 ELSE 3 END ASC, \
         agent_sessions.started_at DESC, \
         agent_sessions.id DESC"
    };
}

pub const PRIMARY_SESSION_ORDER_SQL: &str = primary_order_clause!();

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
    issues.status_changed_at
 FROM issues"
);

#[cfg(test)]
#[path = "issue_session_query_tests.rs"]
mod tests;
