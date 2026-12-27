use rusqlite::params;

use super::{assert_plan, explain_plan_details, open_migrated_db};
use crate::db::issue_session_query::AGENT_SESSION_LIST_SELECT_SQL;

#[test]
fn migration_0088_explain_query_plan_covers_all_target_queries() {
    let conn = open_migrated_db();

    assert_plan(
        &conn,
        "find_latest_session_by_issue_id",
        "SELECT id FROM agent_sessions WHERE issue_id = ?1 ORDER BY id DESC LIMIT 1",
        params![10],
        "idx_agent_sessions_issue_id_desc",
        true,
    );
    assert_plan(
        &conn,
        "find_latest_worktree_session_by_issue_id",
        "SELECT id FROM agent_sessions WHERE issue_id = ?1 AND workspace_mode = 'worktree' ORDER BY id DESC LIMIT 1",
        params![10],
        "idx_agent_sessions_issue_worktree_id_desc",
        true,
    );
    assert_plan(
        &conn,
        "list_running_by_project_id",
        "SELECT id FROM agent_sessions WHERE project_id = ?1 AND status = 'running' AND del = 0 ORDER BY last_active_at DESC, started_at DESC, id DESC",
        params![1],
        "idx_agent_sessions_project_running_active",
        true,
    );
    assert_plan(
        &conn,
        "list_by_project_id_with_status(None)",
        &format!(
            "{AGENT_SESSION_LIST_SELECT_SQL}
             WHERE agent_sessions.project_id = ?1
               AND agent_sessions.del = 0
             ORDER BY agent_sessions.list_inserted_at DESC, agent_sessions.id DESC"
        ),
        params![1],
        "idx_agent_sessions_project_id_list_inserted_at",
        true,
    );
    assert_plan(
        &conn,
        "find_running_tui_session_by_provider_id",
        "SELECT agent_sessions.id
         FROM agent_sessions
         JOIN agent_profiles ON agent_profiles.id = agent_sessions.agent_profile_id
         WHERE agent_sessions.provider_session_id = ?1
           AND agent_sessions.status = 'running'
           AND agent_sessions.display_mode = 'tui'
           AND agent_sessions.del = 0
           AND agent_profiles.agent_type IN ('codex', 'grok', 'antigravity')
         ORDER BY agent_sessions.started_at DESC, agent_sessions.id DESC
         LIMIT 1",
        params!["prov-1"],
        "idx_agent_sessions_provider_running_tui",
        true,
    );
    assert_plan(
        &conn,
        "find_session_id_by_workflow_run_node_id",
        "SELECT id FROM agent_sessions WHERE workflow_run_node_id = ?1 AND del = 0 ORDER BY id DESC LIMIT 1",
        params!["run:1:node:a:attempt:1"],
        "idx_agent_sessions_workflow_run_node_id_only",
        true,
    );
    assert_plan(
        &conn,
        "workflow_runs unfiltered",
        "SELECT id FROM workflow_runs ORDER BY updated_at DESC, id DESC",
        [],
        "idx_workflow_runs_updated_at_id",
        true,
    );
    assert_plan(
        &conn,
        "workflow_runs by project",
        "SELECT id FROM workflow_runs WHERE project_id = ?1 ORDER BY updated_at DESC, id DESC",
        params![1],
        "idx_workflow_runs_project_updated_id",
        true,
    );
    assert_plan(
        &conn,
        "workflow_runs by project and status",
        "SELECT id FROM workflow_runs WHERE project_id = ?1 AND status IN (?2) ORDER BY updated_at DESC, id DESC",
        params![1, "running"],
        "idx_workflow_runs_project_status_updated_id",
        true,
    );
    assert_plan(
        &conn,
        "workflow_runs by issue",
        "SELECT id FROM workflow_runs WHERE issue_id = ?1 ORDER BY updated_at DESC, id DESC",
        params![10],
        "idx_workflow_runs_issue_updated_id",
        true,
    );
    assert_plan(
        &conn,
        "workflow_runs by issue and status",
        "SELECT id FROM workflow_runs WHERE issue_id = ?1 AND status IN (?2) ORDER BY updated_at DESC, id DESC",
        params![10, "running"],
        "idx_workflow_runs_issue_status_updated_id",
        true,
    );
    assert_plan(
        &conn,
        "workflow_runs by status",
        "SELECT id FROM workflow_runs WHERE status IN (?1) ORDER BY updated_at DESC, id DESC",
        params!["running"],
        "idx_workflow_runs_status_updated_id",
        true,
    );
    assert_plan(
        &conn,
        "find_run_by_node_session_id",
        "SELECT run_id FROM workflow_run_nodes WHERE session_id = ?1 ORDER BY updated_at DESC, id DESC LIMIT 1",
        params![99],
        "idx_workflow_run_nodes_session_updated_id",
        true,
    );
    assert_plan(
        &conn,
        "load_nodes_for_runs",
        "SELECT id FROM workflow_run_nodes WHERE run_id IN (?1, ?2) ORDER BY run_id ASC, node_order ASC, id ASC",
        params![1, 2],
        "idx_workflow_run_nodes_run_order",
        true,
    );
    assert_plan(
        &conn,
        "list_retro_reports project",
        "SELECT id FROM retro_reports WHERE project_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2",
        params![1, 50],
        "idx_retro_reports_project_created_id",
        true,
    );
    assert_plan(
        &conn,
        "list_retro_reports project+wf",
        "SELECT id FROM retro_reports WHERE project_id = ?1 AND workflow_definition_id = ?2 ORDER BY created_at DESC, id DESC LIMIT ?3",
        params![1, 2, 50],
        "idx_retro_reports_project_wf_created_id",
        true,
    );
    assert_plan(
        &conn,
        "list_retro_reports project+run",
        "SELECT id FROM retro_reports WHERE project_id = ?1 AND run_id = ?2 ORDER BY created_at DESC, id DESC LIMIT ?3",
        params![1, 3, 50],
        "idx_retro_reports_project_run_created_id",
        true,
    );
    assert_plan(
        &conn,
        "list_retro_reports project+wf+run",
        "SELECT id FROM retro_reports WHERE project_id = ?1 AND workflow_definition_id = ?2 AND run_id = ?3 ORDER BY created_at DESC, id DESC LIMIT ?4",
        params![1, 2, 3, 50],
        "idx_retro_reports_project_run_created_id",
        true,
    );
    assert_plan(
        &conn,
        "workflow_runs by project+workflow_def",
        "SELECT COUNT(*) FROM workflow_runs WHERE project_id = ?1 AND workflow_definition_id = ?2",
        params![1, 2],
        "idx_workflow_runs_project_workflow_def",
        true,
    );
    assert_plan(
        &conn,
        "workflow_runs by workflow_def",
        "SELECT workflow_definition_id, COUNT(*) FROM workflow_runs WHERE workflow_definition_id IN (?1, ?2) GROUP BY workflow_definition_id",
        params![1, 2],
        "idx_workflow_runs_workflow_def",
        true,
    );
    assert_plan(
        &conn,
        "workflow_runs by team_id",
        "SELECT team_id, COUNT(*) FROM workflow_runs WHERE team_id IN (?1, ?2) GROUP BY team_id",
        params![1, 2],
        "idx_workflow_runs_team_id",
        true,
    );
    assert_plan(
        &conn,
        "list_by_project_id_with_status(Some)",
        &format!(
            "{AGENT_SESSION_LIST_SELECT_SQL}
             WHERE agent_sessions.project_id = ?1
               AND agent_sessions.del = 0
               AND agent_sessions.status = ?2"
        ),
        params![1, "running"],
        "idx_agent_sessions_project_status_list_inserted_at",
        true,
    );
    assert_plan(
        &conn,
        "global running sessions",
        "SELECT id FROM agent_sessions WHERE del = 0 AND status = 'running' ORDER BY last_active_at DESC, started_at DESC, id DESC",
        [],
        "idx_agent_sessions_running_active",
        true,
    );
    let list_due_link_ids_plan = explain_plan_details(
        &conn,
        "SELECT DISTINCT link_id FROM issue_sync_outbox WHERE (status = 'pending' OR status = 'failed') AND next_attempt_at <= ?1 ORDER BY link_id ASC",
        params![1000],
    )
    .join(" | ");
    assert!(
        !list_due_link_ids_plan.contains("TEMP B-TREE"),
        "outbox list_due_link_ids: unexpected TEMP B-TREE: {list_due_link_ids_plan}"
    );
    assert!(
        list_due_link_ids_plan.contains("COVERING INDEX idx_outbox_link_"),
        "outbox list_due_link_ids: expected covering index, got: {list_due_link_ids_plan}"
    );
    // Verify with realistic sent-row skew + ANALYZE that the partial index wins for list_due_link_ids.
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'P1', '/tmp/p1', 1, 1)",
        [],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del) VALUES (10, 1, 1, 'I1', '', 'backlog', 1, 1, 0)",
        [],
    )
    .expect("issue");
    conn.execute(
        "INSERT INTO issue_links (id, issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number, external_key, external_url, role, remote_lifecycle, sync_status, created_at, updated_at)
         VALUES (1, 10, 1, 'github', 'github.com', 'o/r', 'ext-1', 1, 'o/r#1', 'https://github.com/o/r/issues/1', 'origin', 'unstarted', 'synced', 1, 1)",
        [],
    )
    .expect("link");
    for i in 1..=200_i64 {
        conn.execute(
            "INSERT INTO issue_sync_outbox (issue_id, link_id, op, payload_json, idempotency_key, status, attempts, next_attempt_at, created_at, updated_at)
             VALUES (10, 1, 'post_comment', '{}', ?1, 'sent', 1, 100, 1, 1)",
            params![format!("k-{i}")],
        )
        .expect("sent outbox row");
    }
    conn.execute(
        "INSERT INTO issue_sync_outbox (issue_id, link_id, op, payload_json, idempotency_key, status, attempts, next_attempt_at, created_at, updated_at)
         VALUES (10, 1, 'post_comment', '{}', 'k-pending', 'pending', 0, 500, 1, 1)",
        [],
    )
    .expect("pending outbox row");
    conn.execute_batch("ANALYZE;").expect("analyze outbox skew");
    assert_plan(
        &conn,
        "outbox list_due_link_ids (analyzed skew)",
        "SELECT DISTINCT link_id FROM issue_sync_outbox WHERE (status = 'pending' OR status = 'failed') AND next_attempt_at <= ?1 ORDER BY link_id ASC",
        params![1000],
        "idx_outbox_link_due_next_id",
        true,
    );
    assert_plan(
        &conn,
        "outbox list_due_items_for_link",
        "SELECT id FROM issue_sync_outbox WHERE link_id = ?1 AND (status = 'pending' OR status = 'failed') AND next_attempt_at <= ?2 ORDER BY next_attempt_at ASC, id ASC",
        params![1, 1000],
        "idx_outbox_link_due_next_id",
        true,
    );
    assert_plan(
        &conn,
        "list_closed_ref_active_issues",
        "SELECT issues.id, issues.status
         FROM issues
         INNER JOIN issue_external_refs AS refs ON refs.issue_id = issues.id
         WHERE issues.project_id = ?1
           AND issues.del = 0
           AND issues.status IN ('planning', 'backlog', 'review', 'blocked')
           AND refs.remote_state = 'closed'
           AND refs.sync_status NOT IN ('kept_local', 'unlinked')
         ORDER BY issues.id ASC",
        params![1],
        "idx_issue_external_refs_project_closed_active",
        true,
    );
    assert_plan(
        &conn,
        "purge_expired_soft_deleted_sessions_batch",
        "SELECT s.id FROM agent_sessions AS s WHERE s.del = 1 AND COALESCE(s.deleted_at, s.last_active_at) < ?1 ORDER BY COALESCE(s.deleted_at, s.last_active_at) ASC, s.id ASC LIMIT ?2",
        params![1000, 100],
        "idx_agent_sessions_deleted_gc",
        true,
    );
}
