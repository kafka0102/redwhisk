use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0087_VERSION: &str = "0087_remote_close_retry_and_closed_sync_backfill";

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

fn open_db_at_0086() -> TestResult<Connection> {
    let conn = Connection::open_in_memory()?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    MigrationRunner::runner_skipping(&[MIGRATION_0087_VERSION]).run(&conn)?;
    Ok(conn)
}

fn table_has_column(conn: &Connection, table: &str, column: &str) -> TestResult<bool> {
    let sql = format!("SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name = ?1");
    let count: i64 = conn.query_row(&sql, params![column], |row| row.get(0))?;
    Ok(count > 0)
}

fn flows_create_sql(conn: &Connection) -> TestResult<String> {
    Ok(conn.query_row(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'issue_completion_flows'",
        [],
        |row| row.get(0),
    )?)
}

fn insert_issue(
    conn: &Connection,
    issue_id: i64,
    number: i64,
    status: &str,
    del: i64,
) -> TestResult {
    conn.execute(
        "INSERT INTO issues (
            id, project_id, number, title, description, status, label_ids,
            status_changed_at, created_at, updated_at, del
         ) VALUES (?1, 1, ?2, ?3, '', ?4, '[]', 1000, 100, 1000, ?5)",
        params![issue_id, number, format!("Issue {issue_id}"), status, del],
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

fn issue_action_count(conn: &Connection, issue_id: i64) -> TestResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM issue_actions WHERE issue_id = ?1",
        params![issue_id],
        |row| row.get(0),
    )?)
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
fn migration_0087_skips_when_issues_status_changed_at_column_absent() -> TestResult {
    let conn = open_db_at_0086()?;
    conn.execute_batch(
        "PRAGMA foreign_keys = OFF;
         DROP TABLE issues;
         CREATE TABLE issues (
             id INTEGER PRIMARY KEY,
             status TEXT NOT NULL,
             del INTEGER NOT NULL DEFAULT 0
         );
         PRAGMA foreign_keys = ON;",
    )?;

    assert!(table_has_column(&conn, "issue_completion_flows", "phase")?);
    assert!(table_has_column(
        &conn,
        "issue_external_refs",
        "remote_state"
    )?);
    assert!(table_has_column(&conn, "issue_links", "remote_lifecycle")?);
    assert!(table_has_column(&conn, "issue_actions", "actor_kind")?);
    assert!(!table_has_column(&conn, "issues", "status_changed_at")?);

    MigrationRunner::default().run(&conn)?;

    let flows_sql = flows_create_sql(&conn)?;
    assert!(
        !flows_sql.contains("prompting_remote_close_retry"),
        "0087 must be skipped when issues.status_changed_at is absent"
    );
    assert!(!table_has_column(&conn, "issues", "status_changed_at")?);
    Ok(())
}

#[test]
fn migration_0087_skips_when_issue_actions_actor_kind_column_absent() -> TestResult {
    let conn = open_db_at_0086()?;
    conn.execute_batch(
        "PRAGMA foreign_keys = OFF;
         DROP TABLE issue_actions;
         CREATE TABLE issue_actions (
             id INTEGER PRIMARY KEY,
             issue_id INTEGER,
             action_type TEXT,
             payload_json TEXT,
             created_at INTEGER
         );
         PRAGMA foreign_keys = ON;",
    )?;

    assert!(table_has_column(&conn, "issue_completion_flows", "phase")?);
    assert!(table_has_column(
        &conn,
        "issue_external_refs",
        "remote_state"
    )?);
    assert!(table_has_column(&conn, "issue_links", "remote_lifecycle")?);
    assert!(table_has_column(&conn, "issues", "status_changed_at")?);
    assert!(!table_has_column(&conn, "issue_actions", "actor_kind")?);

    MigrationRunner::default().run(&conn)?;

    let flows_sql = flows_create_sql(&conn)?;
    assert!(
        !flows_sql.contains("prompting_remote_close_retry"),
        "0087 must be skipped when issue_actions.actor_kind is absent"
    );
    assert!(!table_has_column(&conn, "issue_actions", "actor_kind")?);
    Ok(())
}

#[test]
fn migration_0087_backfill_respects_all_exclusion_predicates_and_flags_closed_running_link(
) -> TestResult {
    let conn = open_db_at_0086()?;
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', '/tmp/p1', 1, 1)",
        [],
    )?;

    // Non-running + unlinked external ref must stay untouched.
    insert_issue(&conn, 101, 101, "backlog", 0)?;
    insert_external_ref(&conn, 101, "closed", "unlinked")?;

    // Non-running + unlinked issue link must stay untouched.
    insert_issue(&conn, 102, 102, "backlog", 0)?;
    insert_issue_link(&conn, 102, "gitlab", "closed", "unlinked")?;

    // Soft-deleted running issue must not be flagged on either table.
    insert_issue(&conn, 103, 103, "running", 1)?;
    insert_external_ref(&conn, 103, "closed", "synced")?;
    insert_issue_link(&conn, 103, "gitlab", "closed", "synced")?;

    // Running + kept_local closed external ref must not be flagged.
    insert_issue(&conn, 104, 104, "running", 0)?;
    insert_external_ref(&conn, 104, "closed", "kept_local")?;

    // Running + open synced external ref must not be flagged.
    insert_issue(&conn, 105, 105, "running", 0)?;
    insert_external_ref(&conn, 105, "open", "synced")?;

    // Running + started synced issue link must not be flagged.
    insert_issue(&conn, 106, 106, "running", 0)?;
    insert_issue_link(&conn, 106, "multica", "started", "synced")?;

    // Running + unstarted synced issue link must not be flagged.
    insert_issue(&conn, 107, 107, "running", 0)?;
    insert_issue_link(&conn, 107, "multica", "unstarted", "synced")?;

    // Positive control: running + del=0 + closed synced issue link must be flagged only.
    insert_issue(&conn, 108, 108, "running", 0)?;
    insert_issue_link(&conn, 108, "gitlab", "closed", "synced")?;

    let status = MigrationRunner::default().run(&conn)?;
    assert_eq!(
        status.applied_versions,
        vec![MIGRATION_0087_VERSION.to_string()]
    );

    for (id, expected_status) in [
        (101, "backlog"),
        (102, "backlog"),
        (103, "running"),
        (104, "running"),
        (105, "running"),
        (106, "running"),
        (107, "running"),
    ] {
        assert_eq!(
            issue_state(&conn, id)?,
            (expected_status.to_string(), 1000, 1000),
            "excluded issue {id} must keep original status and timestamps"
        );
        assert_eq!(
            issue_action_count(&conn, id)?,
            0,
            "excluded issue {id} must have no issue_actions"
        );
    }

    assert_eq!(ext_ref_closed_flag(&conn, 101)?, 0);
    assert_eq!(link_closed_flag(&conn, 102)?, 0);
    assert_eq!(ext_ref_closed_flag(&conn, 103)?, 0);
    assert_eq!(link_closed_flag(&conn, 103)?, 0);
    assert_eq!(ext_ref_closed_flag(&conn, 104)?, 0);
    assert_eq!(ext_ref_closed_flag(&conn, 105)?, 0);
    assert_eq!(link_closed_flag(&conn, 106)?, 0);
    assert_eq!(link_closed_flag(&conn, 107)?, 0);

    assert_eq!(
        issue_state(&conn, 108)?,
        ("running".to_string(), 1000, 1000)
    );
    assert_eq!(issue_action_count(&conn, 108)?, 0);
    assert_eq!(link_closed_flag(&conn, 108)?, 1);

    Ok(())
}
