use rusqlite::{params, Connection};
use serde_json::Value;

use crate::db::migrations::MigrationRunner;

const MIGRATION_0087_VERSION: &str = "0087_remote_close_retry_and_closed_sync_backfill";
const MIGRATION_0079_VERSION: &str = "0079_unified_issue_links_sources_and_outbox";

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

fn insert_project_and_issue(
    conn: &Connection,
    issue_id: i64,
    number: i64,
    status: &str,
    status_changed_at: i64,
    updated_at: i64,
    del: i64,
) -> TestResult {
    conn.execute(
        "INSERT INTO issues (
            id, project_id, number, title, description, status, label_ids,
            status_changed_at, created_at, updated_at, del
         ) VALUES (?1, 1, ?2, ?3, '', ?4, '[]', ?5, 100, ?6, ?7)",
        params![
            issue_id,
            number,
            format!("Issue {issue_id}"),
            status,
            status_changed_at,
            updated_at,
            del
        ],
    )?;
    Ok(())
}

fn insert_external_ref(
    conn: &Connection,
    issue_id: i64,
    remote_state: &str,
    sync_status: &str,
) -> TestResult {
    conn.execute(
        "INSERT INTO issue_external_refs (
            issue_id, project_id, provider, host, repo, external_id, external_number,
            external_url, remote_state, remote_updated_at, synced_at, sync_status,
            remote_closed_while_running, remote_reopened
         ) VALUES (
            ?1, 1, 'github', 'github.com', 'acme/repo', ?2, ?1,
            ?3, ?4, 500, 500, ?5, 0, 0
         )",
        params![
            issue_id,
            format!("GH_{issue_id}"),
            format!("https://github.com/acme/repo/issues/{issue_id}"),
            remote_state,
            sync_status
        ],
    )?;
    Ok(())
}

fn insert_issue_link(
    conn: &Connection,
    issue_id: i64,
    tracker_kind: &str,
    remote_lifecycle: &str,
    sync_status: &str,
) -> TestResult {
    conn.execute(
        "INSERT INTO issue_links (
            issue_id, project_id, tracker_kind, tracker_instance, scope,
            external_id, external_number, external_key, external_url, role,
            remote_lifecycle, remote_status_raw, sync_status,
            remote_closed_while_running, remote_reopened,
            remote_updated_at, synced_at, created_at, updated_at
         ) VALUES (
            ?1, 1, ?2, 'tracker.example.com', 'acme/repo',
            ?3, ?1, ?4, ?5, 'origin',
            ?6, ?6, ?7, 0, 0, 500, 500, 500, 500
         )",
        params![
            issue_id,
            tracker_kind,
            format!("EXT_{tracker_kind}_{issue_id}"),
            format!("KEY-{issue_id}"),
            format!("https://tracker.example.com/issues/{issue_id}"),
            remote_lifecycle,
            sync_status
        ],
    )?;
    Ok(())
}

fn issue_state(conn: &Connection, issue_id: i64) -> TestResult<(String, i64, i64)> {
    Ok(conn.query_row(
        "SELECT status, status_changed_at, updated_at FROM issues WHERE id = ?1",
        params![issue_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?)
}

fn issue_status_changed_actions(
    conn: &Connection,
    issue_id: i64,
) -> TestResult<Vec<(String, String, i64)>> {
    let mut stmt = conn.prepare(
        "SELECT actor_kind, payload_json, created_at
         FROM issue_actions
         WHERE issue_id = ?1 AND action_type = 'issue_status_changed'
         ORDER BY id ASC",
    )?;
    let rows = stmt.query_map(params![issue_id], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn ext_ref_closed_flag(conn: &Connection, issue_id: i64) -> TestResult<i64> {
    Ok(conn.query_row(
        "SELECT remote_closed_while_running FROM issue_external_refs WHERE issue_id = ?1",
        params![issue_id],
        |row| row.get(0),
    )?)
}

fn link_closed_flag(conn: &Connection, issue_id: i64) -> TestResult<i64> {
    Ok(conn.query_row(
        "SELECT remote_closed_while_running FROM issue_links WHERE issue_id = ?1",
        params![issue_id],
        |row| row.get(0),
    )?)
}

#[test]
fn migration_0087_rebuilds_completion_flows_preserves_rows_and_checks_phase() -> TestResult {
    let conn = Connection::open_in_memory()?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    MigrationRunner::runner_skipping(&[MIGRATION_0087_VERSION]).run(&conn)?;

    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', '/tmp/p1', 1, 1)",
        [],
    )?;
    insert_project_and_issue(&conn, 10, 1, "review", 100, 100, 0)?;
    insert_project_and_issue(&conn, 11, 2, "review", 100, 100, 0)?;
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope)
         VALUES (1, 'Codex', 'codex', 'codex', 'global')",
        [],
    )?;
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, issue_id, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, log_path,
            last_active_at, started_at, number
         ) VALUES (100, 1, 10, 1, 'running', 'none', '/tmp/p1', 'codex', '', '/tmp/100.log', 100, 100, 1)",
        [],
    )?;
    conn.execute(
        "INSERT INTO issue_completion_flows (
            id, issue_id, session_id, phase, ignore_dirty, dirty_decision,
            continue_after_commit, worktree_cleanup_decision, base_branch,
            workspace_branch, workspace_path, actual_path, failure_reason, updated_at
         ) VALUES (
            7, 10, 100, 'prompting_closeout_action', 1, 'skip',
            1, 0, 'main', 'feat/10', '/tmp/wt', '/tmp/actual', 'prev', 500
         )",
        [],
    )?;

    let status = MigrationRunner::default().run(&conn)?;
    assert_eq!(
        status.applied_versions,
        vec![MIGRATION_0087_VERSION.to_string()]
    );

    let fk_enabled: i64 = conn.query_row("PRAGMA foreign_keys;", [], |row| row.get(0))?;
    assert_eq!(fk_enabled, 1, "foreign_keys must be restored to ON");

    let column_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('issue_completion_flows')",
        [],
        |row| row.get(0),
    )?;
    assert_eq!(column_count, 14);

    #[derive(Debug, PartialEq, Eq)]
    struct FlowRow {
        id: i64,
        issue_id: i64,
        session_id: Option<i64>,
        phase: String,
        ignore_dirty: i64,
        dirty_decision: Option<String>,
        continue_after_commit: Option<i64>,
        worktree_cleanup_decision: Option<i64>,
        base_branch: Option<String>,
        workspace_branch: Option<String>,
        workspace_path: Option<String>,
        actual_path: Option<String>,
        failure_reason: Option<String>,
        updated_at: i64,
    }

    let row = conn.query_row(
        "SELECT id, issue_id, session_id, phase, ignore_dirty, dirty_decision,
                continue_after_commit, worktree_cleanup_decision, base_branch,
                workspace_branch, workspace_path, actual_path, failure_reason, updated_at
         FROM issue_completion_flows WHERE id = 7",
        [],
        |r| {
            Ok(FlowRow {
                id: r.get(0)?,
                issue_id: r.get(1)?,
                session_id: r.get(2)?,
                phase: r.get(3)?,
                ignore_dirty: r.get(4)?,
                dirty_decision: r.get(5)?,
                continue_after_commit: r.get(6)?,
                worktree_cleanup_decision: r.get(7)?,
                base_branch: r.get(8)?,
                workspace_branch: r.get(9)?,
                workspace_path: r.get(10)?,
                actual_path: r.get(11)?,
                failure_reason: r.get(12)?,
                updated_at: r.get(13)?,
            })
        },
    )?;
    assert_eq!(
        row,
        FlowRow {
            id: 7,
            issue_id: 10,
            session_id: Some(100),
            phase: "prompting_closeout_action".to_string(),
            ignore_dirty: 1,
            dirty_decision: Some("skip".to_string()),
            continue_after_commit: Some(1),
            worktree_cleanup_decision: Some(0),
            base_branch: Some("main".to_string()),
            workspace_branch: Some("feat/10".to_string()),
            workspace_path: Some("/tmp/wt".to_string()),
            actual_path: Some("/tmp/actual".to_string()),
            failure_reason: Some("prev".to_string()),
            updated_at: 500,
        }
    );

    let index_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master
         WHERE type = 'index' AND name = 'idx_issue_completion_flows_issue_id'",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(index_count, 1);

    let dup_insert = conn.execute(
        "INSERT INTO issue_completion_flows (issue_id, phase, updated_at)
         VALUES (10, 'prompting_remote_close_retry', 600)",
        [],
    );
    assert!(
        dup_insert.is_err(),
        "unique index on issue_id must reject duplicate rows"
    );

    conn.execute(
        "INSERT INTO issue_completion_flows (issue_id, phase, updated_at)
         VALUES (11, 'prompting_remote_close_retry', 600)",
        [],
    )?;
    let new_phase: String = conn.query_row(
        "SELECT phase FROM issue_completion_flows WHERE issue_id = 11",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(new_phase, "prompting_remote_close_retry");

    let invalid_phase = conn.execute(
        "UPDATE issue_completion_flows SET phase = 'invalid_phase' WHERE issue_id = 11",
        [],
    );
    assert!(invalid_phase.is_err(), "CHECK must reject invalid phase");

    let rerun = MigrationRunner::default().run(&conn)?;
    assert!(rerun.applied_versions.is_empty());
    Ok(())
}

#[test]
fn migration_0087_backfills_closed_remote_issues_and_marks_running_only() -> TestResult {
    let conn = Connection::open_in_memory()?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    MigrationRunner::runner_skipping(&[MIGRATION_0087_VERSION]).run(&conn)?;

    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', '/tmp/p1', 1, 1)",
        [],
    )?;

    // Should transition to completed via issue_external_refs(closed).
    insert_project_and_issue(&conn, 10, 1, "planning", 1_000, 1_000, 0)?;
    insert_external_ref(&conn, 10, "closed", "synced")?;

    // Should transition to completed via issue_links(done) with monotonic future timestamp.
    let future_ts: i64 = 9_999_999_999_000;
    insert_project_and_issue(&conn, 11, 2, "backlog", future_ts, future_ts, 0)?;
    insert_issue_link(&conn, 11, "multica", "done", "synced")?;

    // Should transition to completed via issue_links(closed).
    insert_project_and_issue(&conn, 12, 3, "review", 1_000, 1_000, 0)?;
    insert_issue_link(&conn, 12, "gitlab", "closed", "synced")?;

    // Should transition to completed via unavailable external ref (not kept_local/unlinked).
    insert_project_and_issue(&conn, 13, 4, "blocked", 1_000, 1_000, 0)?;
    insert_external_ref(&conn, 13, "closed", "unavailable")?;

    // Running: must keep status='running' and flag both active closed rows.
    insert_project_and_issue(&conn, 14, 5, "running", 1_000, 1_000, 0)?;
    insert_external_ref(&conn, 14, "closed", "synced")?;
    insert_issue_link(&conn, 14, "multica", "done", "synced")?;

    // Running with mixed active ref + kept_local link: only active ref is flagged.
    insert_project_and_issue(&conn, 21, 12, "running", 1_000, 1_000, 0)?;
    insert_external_ref(&conn, 21, "closed", "synced")?;
    insert_issue_link(&conn, 21, "gitlab", "closed", "kept_local")?;

    // Excluded rows.
    insert_project_and_issue(&conn, 15, 6, "cancelled", 1_000, 1_000, 0)?;
    insert_external_ref(&conn, 15, "closed", "synced")?;
    insert_issue_link(&conn, 15, "gitlab", "closed", "synced")?;

    insert_project_and_issue(&conn, 16, 7, "completed", 1_000, 1_000, 0)?;
    insert_external_ref(&conn, 16, "closed", "synced")?;
    insert_issue_link(&conn, 16, "gitlab", "closed", "synced")?;

    insert_project_and_issue(&conn, 17, 8, "backlog", 1_000, 1_000, 1)?;
    insert_external_ref(&conn, 17, "closed", "synced")?;
    insert_issue_link(&conn, 17, "multica", "done", "synced")?;

    insert_project_and_issue(&conn, 18, 9, "backlog", 1_000, 1_000, 0)?;
    insert_external_ref(&conn, 18, "closed", "kept_local")?;
    insert_issue_link(&conn, 18, "gitlab", "closed", "kept_local")?;

    insert_project_and_issue(&conn, 19, 10, "running", 1_000, 1_000, 0)?;
    insert_external_ref(&conn, 19, "closed", "unlinked")?;
    insert_issue_link(&conn, 19, "multica", "done", "unlinked")?;

    insert_project_and_issue(&conn, 20, 11, "backlog", 1_000, 1_000, 0)?;
    insert_external_ref(&conn, 20, "open", "synced")?;
    insert_issue_link(&conn, 20, "multica", "started", "synced")?;

    let status = MigrationRunner::default().run(&conn)?;
    assert_eq!(
        status.applied_versions,
        vec![MIGRATION_0087_VERSION.to_string()]
    );

    for (id, expected_from) in [
        (10, "planning"),
        (11, "backlog"),
        (12, "review"),
        (13, "blocked"),
    ] {
        let (st, changed_at, updated_at) = issue_state(&conn, id)?;
        assert_eq!(st, "completed", "issue {id} should be completed");
        let actions = issue_status_changed_actions(&conn, id)?;
        assert_eq!(actions.len(), 1, "issue {id} should have 1 status action");
        let (actor_kind, payload_raw, created_at) = &actions[0];
        assert_eq!(actor_kind, "remote");
        let payload: Value = serde_json::from_str(payload_raw)?;
        assert_eq!(payload["from"], expected_from);
        assert_eq!(payload["to"], "completed");
        if id == 11 {
            assert_eq!(*created_at, future_ts + 1);
            assert_eq!(changed_at, future_ts + 1);
            assert_eq!(updated_at, future_ts + 1);
        } else {
            assert!(*created_at > 1_000);
            assert_eq!(changed_at, *created_at);
            assert_eq!(updated_at, *created_at);
        }
    }

    assert_eq!(
        issue_state(&conn, 14)?,
        ("running".to_string(), 1_000, 1_000)
    );
    assert!(issue_status_changed_actions(&conn, 14)?.is_empty());
    assert_eq!(ext_ref_closed_flag(&conn, 14)?, 1);
    assert_eq!(link_closed_flag(&conn, 14)?, 1);

    assert_eq!(
        issue_state(&conn, 21)?,
        ("running".to_string(), 1_000, 1_000)
    );
    assert!(issue_status_changed_actions(&conn, 21)?.is_empty());
    assert_eq!(ext_ref_closed_flag(&conn, 21)?, 1);
    assert_eq!(link_closed_flag(&conn, 21)?, 0);

    for (id, expected_status) in [
        (15, "cancelled"),
        (16, "completed"),
        (17, "backlog"),
        (18, "backlog"),
        (19, "running"),
        (20, "backlog"),
    ] {
        assert_eq!(
            issue_state(&conn, id)?,
            (expected_status.to_string(), 1_000, 1_000),
            "excluded issue {id} must stay untouched"
        );
        assert!(
            issue_status_changed_actions(&conn, id)?.is_empty(),
            "excluded issue {id} must not get status action"
        );
        assert_eq!(ext_ref_closed_flag(&conn, id)?, 0);
        assert_eq!(link_closed_flag(&conn, id)?, 0);
    }

    Ok(())
}

#[test]
fn migration_0087_applies_on_fresh_database_and_skips_when_prerequisite_tables_absent() -> TestResult
{
    let fresh = Connection::open_in_memory()?;
    fresh.execute_batch("PRAGMA foreign_keys = ON;")?;
    let status = MigrationRunner::default().run(&fresh)?;
    assert!(status
        .applied_versions
        .contains(&MIGRATION_0087_VERSION.to_string()));
    assert!(status
        .current_version
        .as_deref()
        .is_some_and(|version| version >= MIGRATION_0087_VERSION));

    let no_0079 = Connection::open_in_memory()?;
    no_0079.execute_batch("PRAGMA foreign_keys = ON;")?;
    MigrationRunner::runner_skipping(&[MIGRATION_0079_VERSION]).run(&no_0079)?;
    let flows_sql: String = no_0079.query_row(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'issue_completion_flows'",
        [],
        |row| row.get(0),
    )?;
    assert!(
        !flows_sql.contains("prompting_remote_close_retry"),
        "0087 must be skipped when issue_links is absent"
    );

    let no_phase = Connection::open_in_memory()?;
    no_phase.execute_batch("PRAGMA foreign_keys = ON;")?;
    MigrationRunner::runner_skipping(&[MIGRATION_0087_VERSION]).run(&no_phase)?;
    no_phase.execute_batch(
        "DROP TABLE issue_completion_flows; CREATE TABLE issue_completion_flows (id INTEGER PRIMARY KEY);",
    )?;
    let _ = MigrationRunner::default().run(&no_phase)?;
    let has_phase: i64 = no_phase.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('issue_completion_flows') WHERE name = 'phase'",
        [],
        |row| row.get(0),
    )?;
    assert_eq!(has_phase, 0);

    let no_ext_ref = Connection::open_in_memory()?;
    no_ext_ref.execute_batch("PRAGMA foreign_keys = ON;")?;
    MigrationRunner::runner_skipping(&[MIGRATION_0087_VERSION]).run(&no_ext_ref)?;
    no_ext_ref.execute_batch(
        "DROP TABLE issue_external_refs; CREATE TABLE issue_external_refs (issue_id INTEGER PRIMARY KEY);",
    )?;
    let _ = MigrationRunner::default().run(&no_ext_ref)?;
    let has_remote_state: i64 = no_ext_ref.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('issue_external_refs') WHERE name = 'remote_state'",
        [],
        |row| row.get(0),
    )?;
    assert_eq!(has_remote_state, 0);
    Ok(())
}
