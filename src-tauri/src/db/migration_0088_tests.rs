use rusqlite::{params, Connection, Params};

use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;

const MIGRATION_0088_VERSION: &str = "0088_scale_perf_indexes_and_soft_delete_gc";

const EXPECTED_INDEXES: &[&str] = &[
    "idx_agent_sessions_issue_id_desc",
    "idx_agent_sessions_issue_worktree_id_desc",
    "idx_agent_sessions_project_running_active",
    "idx_agent_sessions_running_active",
    "idx_agent_sessions_provider_running_tui",
    "idx_agent_sessions_workflow_run_node_id_only",
    "idx_agent_sessions_deleted_gc",
    "idx_agent_sessions_project_status_list_inserted_at",
    "idx_agent_sessions_list_inserted_at_active",
    "idx_agent_sessions_last_active_at_active",
    "idx_agent_sessions_running_json_turn",
    "idx_agent_sessions_parent_session_id_all",
    "idx_completion_attempts_session_id",
    "idx_issue_completion_flows_session_id",
    "idx_retro_reports_deep_dive_session_id",
    "idx_workflow_runs_anchor_session_id",
    "idx_workflow_runs_source_session_id",
    "idx_workflow_runs_updated_at_id",
    "idx_workflow_runs_project_updated_id",
    "idx_workflow_runs_project_status_updated_id",
    "idx_workflow_runs_issue_updated_id",
    "idx_workflow_runs_issue_status_updated_id",
    "idx_workflow_runs_status_updated_id",
    "idx_workflow_runs_project_workflow_def",
    "idx_workflow_runs_workflow_def",
    "idx_workflow_runs_team_id",
    "idx_workflow_run_nodes_session_updated_id",
    "idx_retro_reports_project_created_id",
    "idx_retro_reports_project_wf_created_id",
    "idx_retro_reports_project_run_created_id",
    "idx_outbox_link_due_next_id",
    "idx_issue_external_refs_project_closed_active",
];

fn explain_plan_details<P: Params>(conn: &Connection, sql: &str, params: P) -> Vec<String> {
    let explain_sql = format!("EXPLAIN QUERY PLAN {sql}");
    let mut stmt = conn
        .prepare(&explain_sql)
        .expect("prepare explain query plan");
    let rows = stmt
        .query_map(params, |row| row.get::<_, String>(3))
        .expect("query explain plan");
    rows.collect::<Result<Vec<_>, _>>()
        .expect("collect explain plan rows")
}

fn has_full_table_scan(joined: &str, table: &str) -> bool {
    let prefix = format!("SCAN {table}");
    joined.split(" | ").any(|step| {
        let trimmed = step.trim();
        trimmed == prefix
            || trimmed
                .strip_prefix(&prefix)
                .is_some_and(|rest| rest.starts_with(' ') && !rest.starts_with(" USING "))
    })
}

fn assert_plan(
    conn: &Connection,
    label: &str,
    sql: &str,
    params: impl Params,
    expected_index: &str,
    forbid_temp_btree: bool,
) {
    let joined = explain_plan_details(conn, sql, params).join(" | ");
    assert!(
        joined.contains(expected_index),
        "{label}: expected `{expected_index}`, got: {joined}"
    );
    assert!(
        !has_full_table_scan(&joined, "agent_sessions"),
        "{label}: unexpected full table scan on agent_sessions: {joined}"
    );
    assert!(
        !has_full_table_scan(&joined, "workflow_runs"),
        "{label}: unexpected full table scan on workflow_runs: {joined}"
    );
    if forbid_temp_btree {
        assert!(
            !joined.contains("TEMP B-TREE"),
            "{label}: unexpected TEMP B-TREE: {joined}"
        );
    }
}

fn open_migrated_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&conn)
        .expect("run all migrations");
    conn
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> bool {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = conn.prepare(&sql).expect("prepare table_info");
    stmt.query_map([], |row| row.get::<_, String>(1))
        .expect("query table_info")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect columns")
        .iter()
        .any(|name| name == column)
}

#[test]
fn migration_0088_upgrades_legacy_rows_creates_indexes_and_is_idempotent() {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    MigrationRunner::runner_skipping(&[MIGRATION_0088_VERSION])
        .run(&conn)
        .expect("run 0001..0087");

    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', '/tmp/p1', 1, 1)",
        [],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled)
         VALUES (100, 'Codex', 'codex', 'codex', 'global', 'full-access', 1, '', '', 0, 'json', 1)",
        [],
    )
    .expect("profile");
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, agent_profile_id, status, attention, is_turn_running,
           turn_started_at, turn_ended_at, working_dir, command_snapshot, prompt_snapshot,
           log_path, list_inserted_at, last_active_at, started_at, closed_at, del
         ) VALUES
           (1, 1, 1, 100, 'running', 'none', 1, 100, 110, '/tmp/p1', 'codex', '', '/tmp/1.log', 50, 200, 50, NULL, 1),
           (2, 1, 2, 100, 'closed', 'none', 0, NULL, NULL, '/tmp/p1', 'codex', '', '/tmp/2.log', 60, 300, 60, 250, 1),
           (3, 1, 3, 100, 'running', 'none', 1, 400, NULL, '/tmp/p1', 'codex', '', '/tmp/3.log', NULL, 450, 350, NULL, 0)",
        [],
    )
    .expect("seed sessions");

    let first = MigrationRunner::default().run(&conn).expect("apply 0088");
    assert_eq!(first.applied_versions, vec![MIGRATION_0088_VERSION]);
    assert!(column_exists(&conn, "agent_sessions", "deleted_at"));

    let row1: (
        String,
        i64,
        Option<i64>,
        Option<i64>,
        Option<i64>,
        Option<i64>,
    ) = conn
        .query_row(
            "SELECT status, is_turn_running, turn_started_at, turn_ended_at, closed_at, deleted_at
             FROM agent_sessions WHERE id = 1",
            [],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .expect("row1");
    assert_eq!(
        row1,
        ("closed".to_string(), 0, None, None, Some(200), Some(200))
    );

    let row2: (Option<i64>, Option<i64>) = conn
        .query_row(
            "SELECT closed_at, deleted_at FROM agent_sessions WHERE id = 2",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .expect("row2");
    assert_eq!(row2, (Some(250), Some(300)));

    let row3: (String, i64, Option<i64>, Option<i64>) = conn
        .query_row(
            "SELECT status, is_turn_running, list_inserted_at, deleted_at
             FROM agent_sessions WHERE id = 3",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .expect("row3");
    assert_eq!(row3, ("running".to_string(), 1, Some(350), None));

    for index_name in EXPECTED_INDEXES {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                params![index_name],
                |r| r.get(0),
            )
            .expect("query index");
        assert_eq!(count, 1, "expected index `{index_name}`");
    }

    let banned_comment_idx: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
             WHERE type = 'index' AND tbl_name = 'issue_actions' AND sql LIKE '%commentId%'",
            [],
            |r| r.get(0),
        )
        .expect("check banned issue_actions index");
    assert_eq!(banned_comment_idx, 0);

    let banned_events_seq_idx: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
             WHERE type = 'index' AND tbl_name = 'workflow_run_events'
               AND sql LIKE '%(seq)%'",
            [],
            |r| r.get(0),
        )
        .expect("check banned workflow_run_events seq index");
    assert_eq!(banned_events_seq_idx, 0);

    let second = MigrationRunner::default().run(&conn).expect("rerun 0088");
    assert!(second.applied_versions.is_empty());
}

#[test]
fn migration_0088_skips_when_prerequisite_tables_or_columns_are_missing() {
    let conn = Connection::open_in_memory().expect("open memory db");
    MigrationRunner::runner_skipping(&[MIGRATION_0088_VERSION])
        .run(&conn)
        .expect("run 0001..0087");
    conn.execute_batch("DROP TABLE retro_reports;")
        .expect("drop retro_reports");

    MigrationRunner::default()
        .run(&conn)
        .expect("should skip cleanly when retro_reports missing");
    assert!(!column_exists(&conn, "agent_sessions", "deleted_at"));
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_agent_sessions_deleted_gc'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .expect("check index absent"),
        0
    );

    let col_conn = Connection::open_in_memory().expect("open memory db");
    MigrationRunner::runner_skipping(&[MIGRATION_0088_VERSION])
        .run(&col_conn)
        .expect("run 0001..0087");
    col_conn
        .execute_batch(
            "DROP TABLE retro_reports;
             CREATE TABLE retro_reports (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               workflow_definition_id INTEGER,
               run_id INTEGER,
               scope TEXT NOT NULL,
               analyzed_session_count INTEGER NOT NULL DEFAULT 0,
               skipped_clean_session_count INTEGER NOT NULL DEFAULT 0,
               dimensions_json TEXT NOT NULL,
               summary TEXT NOT NULL,
               deep_dive_session_id INTEGER,
               created_at INTEGER NOT NULL
             );",
        )
        .expect("recreate retro_reports without project_id");

    MigrationRunner::default()
        .run(&col_conn)
        .expect("should skip cleanly when retro_reports.project_id missing");
    assert!(!column_exists(&col_conn, "agent_sessions", "deleted_at"));
    assert_eq!(
        col_conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_retro_reports_project_created_id'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .expect("check retro index absent"),
        0
    );
}

#[test]
fn migration_0088_preserves_deleted_lookup_semantics_for_latest_issue_sessions() {
    let conn = open_migrated_db();
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', '/tmp/p1', 1, 1)",
        [],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled)
         VALUES (100, 'Codex', 'codex', 'codex', 'global', 'full-access', 1, '', '', 0, 'json', 1)",
        [],
    )
    .expect("profile");
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (10, 1, 1, 'Issue', '', 'backlog', 1, 1, 0)",
        [],
    )
    .expect("issue");
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, issue_id, number, agent_profile_id, status, attention, working_dir,
           command_snapshot, prompt_snapshot, workspace_mode, log_path, list_inserted_at,
           last_active_at, started_at, del, deleted_at
         ) VALUES
           (1, 1, 10, 1, 100, 'closed', 'none', '/tmp/wt', 'codex', '', 'worktree', '/tmp/1.log', 1, 1, 1, 1, 2),
           (2, 1, 10, 2, 100, 'closed', 'none', '/tmp/cb', 'codex', '', 'current_branch', '/tmp/2.log', 2, 2, 2, 1, 3)",
        [],
    )
    .expect("sessions");

    let repo = AgentSessionRepository::new(&conn);
    assert_eq!(
        repo.find_latest_session_by_issue_id(10)
            .expect("latest")
            .map(|r| r.id),
        Some(2)
    );
    assert_eq!(
        repo.find_latest_worktree_session_by_issue_id(10)
            .expect("latest worktree")
            .map(|r| r.id),
        Some(1)
    );
}

#[path = "migration_0088_explain_tests.rs"]
mod explain_tests;
