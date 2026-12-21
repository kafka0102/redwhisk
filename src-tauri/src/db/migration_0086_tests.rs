use rusqlite::{params, Connection, Params};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0086_VERSION: &str = "0086_outbox_pending_sending_index";
const MIGRATION_0079_VERSION: &str = "0079_unified_issue_links_sources_and_outbox";
const OUTBOX_INDEX_NAME: &str = "idx_outbox_status_updated_at";

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

fn explain_plan_details<P: Params>(
    conn: &Connection,
    sql: &str,
    params: P,
) -> TestResult<Vec<String>> {
    let explain_sql = format!("EXPLAIN QUERY PLAN {sql}");
    let mut stmt = conn.prepare(&explain_sql)?;
    let rows = stmt.query_map(params, |row| row.get::<_, String>(3))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn assert_plan_uses_outbox_index(
    conn: &Connection,
    label: &str,
    sql: &str,
    params: impl Params,
) -> TestResult {
    let details = explain_plan_details(conn, sql, params)?;
    let joined = details.join(" | ");
    assert!(
        joined.contains(OUTBOX_INDEX_NAME),
        "{label}: expected plan to use `{OUTBOX_INDEX_NAME}`, got: {joined}"
    );
    assert!(
        !joined.contains("TEMP B-TREE"),
        "{label}: expected no TEMP B-TREE in plan, got: {joined}"
    );
    assert!(
        !joined.contains("SCAN "),
        "{label}: expected no table/index SCAN in plan, got: {joined}"
    );
    Ok(())
}

fn index_count(conn: &Connection, index_name: &str) -> TestResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
        params![index_name],
        |row| row.get(0),
    )?)
}

#[test]
fn migration_0086_upgrades_existing_data_losslessly_and_is_idempotent() -> TestResult {
    let conn = Connection::open_in_memory()?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    MigrationRunner::runner_skipping(&[MIGRATION_0086_VERSION]).run(&conn)?;

    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'P1', '/tmp/p1', 1, 1)",
        [],
    )?;
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, status_changed_at, created_at, updated_at, del)
         VALUES (10, 1, 1, 'Issue', '', 'running', '[]', 100, 100, 100, 0)",
        [],
    )?;
    conn.execute(
        "INSERT INTO issue_links (
            id, issue_id, project_id, tracker_kind, tracker_instance, scope,
            external_id, external_number, external_key, external_url, role,
            sync_status, created_at, updated_at
         ) VALUES (
            1, 10, 1, 'github', 'github.com', 'acme/repo',
            'GH_1', 1, 'GH #1', 'https://github.com/acme/repo/issues/1', 'origin',
            'synced', 100, 100
         )",
        [],
    )?;
    for (idx, status) in ["pending", "sending", "sent", "dead"].iter().enumerate() {
        let key = format!("k-{idx}");
        conn.execute(
            "INSERT INTO issue_sync_outbox (
                issue_id, link_id, op, payload_json, idempotency_key,
                status, attempts, next_attempt_at, created_at, updated_at
             ) VALUES (10, 1, 'post_comment', '{\"body\":\"hi\"}', ?1, ?2, 0, 100, 100, ?3)",
            params![key, status, 100 + idx as i64],
        )?;
    }

    let status = MigrationRunner::default().run(&conn)?;
    assert_eq!(
        status.applied_versions,
        vec![MIGRATION_0086_VERSION.to_string()]
    );

    let rerun = MigrationRunner::default().run(&conn)?;
    assert!(rerun.applied_versions.is_empty());

    let row_count: i64 = conn.query_row("SELECT COUNT(*) FROM issue_sync_outbox", [], |row| {
        row.get(0)
    })?;
    assert_eq!(row_count, 4);
    assert_eq!(index_count(&conn, OUTBOX_INDEX_NAME)?, 1);

    let index_sql: String = conn.query_row(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?1",
        params![OUTBOX_INDEX_NAME],
        |row| row.get(0),
    )?;
    assert!(
        index_sql.contains("status = 'pending' OR status = 'sending'"),
        "expected partial index predicate on pending/sending, got: {index_sql}"
    );
    Ok(())
}

#[test]
fn migration_0086_skips_cleanly_when_outbox_table_is_absent() -> TestResult {
    let conn = Connection::open_in_memory()?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    MigrationRunner::runner_skipping(&[MIGRATION_0079_VERSION]).run(&conn)?;

    assert_eq!(index_count(&conn, OUTBOX_INDEX_NAME)?, 0);
    let eval_count: i64 = conn.query_row("SELECT COUNT(*) FROM workflow_run_evals", [], |row| {
        row.get(0)
    })?;
    assert_eq!(eval_count, 0);
    assert_eq!(index_count(&conn, "idx_issues_board_status_order")?, 1);
    let startup_model_col_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('agent_sessions') WHERE name = 'startup_model_display_name'",
        [],
        |row| row.get(0),
    )?;
    assert_eq!(startup_model_col_count, 1);
    Ok(())
}

#[test]
fn migration_0086_skips_cleanly_when_outbox_status_column_is_absent() -> TestResult {
    let conn = Connection::open_in_memory()?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    MigrationRunner::runner_skipping(&[MIGRATION_0079_VERSION, MIGRATION_0086_VERSION])
        .run(&conn)?;
    conn.execute(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, '2026-01-01T00:00:00Z')",
        params![MIGRATION_0079_VERSION],
    )?;
    conn.execute_batch(
        "CREATE TABLE issue_sync_outbox (id INTEGER PRIMARY KEY, updated_at INTEGER NOT NULL);",
    )?;

    let _ = MigrationRunner::default().run(&conn)?;
    assert_eq!(index_count(&conn, OUTBOX_INDEX_NAME)?, 0);
    Ok(())
}

#[test]
fn migration_0086_explain_query_plan_hits_partial_index() -> TestResult {
    let conn = Connection::open_in_memory()?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    MigrationRunner::default().run(&conn)?;

    assert_plan_uses_outbox_index(
        &conn,
        "requeue_stale_sending probe",
        "SELECT 1 FROM issue_sync_outbox WHERE status = 'sending' AND updated_at <= ?1 LIMIT 1",
        params![1_000_i64],
    )?;
    assert_plan_uses_outbox_index(
        &conn,
        "requeue_stale_sending update",
        "UPDATE issue_sync_outbox
         SET status = 'pending', next_attempt_at = ?2, updated_at = ?2
         WHERE status = 'sending' AND updated_at <= ?1",
        params![1_000_i64, 2_000_i64],
    )?;
    Ok(())
}
