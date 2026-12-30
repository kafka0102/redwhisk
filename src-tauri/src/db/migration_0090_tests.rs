use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0090_VERSION: &str = "0090_default_issue_sync_scope_all_open";
const MIGRATION_0079_VERSION: &str = "0079_unified_issue_links_sources_and_outbox";

fn open_memory_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    conn
}

fn project_scope(conn: &Connection, project_id: i64) -> String {
    conn.query_row(
        "SELECT issue_sync_scope FROM projects WHERE id = ?1",
        params![project_id],
        |row| row.get(0),
    )
    .expect("read project issue_sync_scope")
}

fn source_scope(conn: &Connection, source_id: i64) -> String {
    conn.query_row(
        "SELECT sync_scope FROM project_issue_sources WHERE id = ?1",
        params![source_id],
        |row| row.get(0),
    )
    .expect("read project_issue_sources sync_scope")
}

fn assert_integrity_ok(conn: &Connection) {
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .expect("run integrity_check");
    assert_eq!(integrity, "ok");

    let mut stmt = conn
        .prepare("PRAGMA foreign_key_check")
        .expect("prepare foreign_key_check");
    let violations: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .expect("query foreign_key_check")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect foreign_key_check");
    assert!(
        violations.is_empty(),
        "unexpected foreign key violations: {violations:?}"
    );
}

#[test]
fn migration_0090_sets_all_open_defaults_and_preserves_checks_on_empty_db() {
    let conn = open_memory_db();
    let status = MigrationRunner::default()
        .run(&conn)
        .expect("run all migrations");
    assert!(
        status
            .applied_versions
            .iter()
            .any(|v| v == MIGRATION_0090_VERSION),
        "expected {MIGRATION_0090_VERSION} in applied_versions, got {:?}",
        status.applied_versions
    );

    let rerun = MigrationRunner::default()
        .run(&conn)
        .expect("re-run migrations idempotently");
    assert!(rerun.applied_versions.is_empty());

    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'Fresh', '/tmp/fresh', 1, 1)",
        [],
    )
    .expect("insert project with default scope");
    assert_eq!(project_scope(&conn, 1), "all_open");

    conn.execute(
        "INSERT INTO project_issue_sources (
            id, project_id, tracker_kind, tracker_instance, scope, created_at, updated_at
         ) VALUES (1, 1, 'github', 'github.com', 'acme/fresh', 1, 1)",
        [],
    )
    .expect("insert source with default scope");
    assert_eq!(source_scope(&conn, 1), "all_open");

    for (idx, scope) in ["assigned_to_me", "all_open", "label", "all"]
        .iter()
        .enumerate()
    {
        let id = (idx + 10) as i64;
        conn.execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at, issue_sync_scope)
             VALUES (?1, ?2, ?3, 2, 2, ?4)",
            params![id, format!("P-{id}"), format!("/tmp/p-{id}"), scope],
        )
        .expect("insert allowed project scope");
        conn.execute(
            "INSERT INTO project_issue_sources (
                id, project_id, tracker_kind, tracker_instance, scope, sync_scope, created_at, updated_at
             ) VALUES (?1, ?1, 'github', 'github.com', ?2, ?3, 2, 2)",
            params![id, format!("acme/p-{id}"), scope],
        )
        .expect("insert allowed source scope");
    }

    let invalid_project = conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at, issue_sync_scope)
         VALUES (99, 'Invalid', '/tmp/invalid', 2, 2, 'unknown_scope')",
        [],
    );
    assert!(invalid_project.is_err(), "invalid project scope must fail");

    let invalid_source = conn.execute(
        "INSERT INTO project_issue_sources (
            id, project_id, tracker_kind, tracker_instance, scope, sync_scope, created_at, updated_at
         ) VALUES (99, 1, 'github', 'github.com', 'acme/invalid', 'unknown_scope', 2, 2)",
        [],
    );
    assert!(invalid_source.is_err(), "invalid source scope must fail");

    assert_integrity_ok(&conn);
}

#[test]
fn migration_0090_backfills_only_unsynced_local_projects_and_updates_defaults_in_place() {
    let conn = open_memory_db();
    MigrationRunner::runner_skipping(&[MIGRATION_0090_VERSION])
        .run(&conn)
        .expect("run 0001..0089");

    conn.execute_batch(
        "INSERT INTO projects (
            id, name, repo_path, created_at, last_opened_at,
            issue_source_mode, issue_sync_scope, issue_sync_label, last_issue_synced_at
         ) VALUES
         (1, 'P1', '/tmp/p1', 1, 1, 'local', 'assigned_to_me', NULL, NULL),
         (2, 'P2', '/tmp/p2', 1, 1, 'remote', 'assigned_to_me', NULL, NULL),
         (3, 'P3', '/tmp/p3', 1, 1, 'mixed', 'assigned_to_me', NULL, 1000),
         (4, 'P4', '/tmp/p4', 1, 1, 'local', 'assigned_to_me', NULL, 2000),
         (5, 'P5', '/tmp/p5', 1, 1, 'local', 'label', 'bug', NULL);

         INSERT INTO project_issue_sources (
            id, project_id, tracker_kind, tracker_instance, scope, sync_scope, created_at, updated_at
         ) VALUES
         (11, 1, 'github', 'github.com', 'acme/p1', 'assigned_to_me', 1, 1),
         (12, 1, 'multica', 'multica.example.com', 'ws/p1', 'assigned_to_me', 1, 1),
         (21, 2, 'github', 'github.com', 'acme/p2', 'assigned_to_me', 1, 1),
         (31, 3, 'gitlab', 'gitlab.example.com', 'acme/p3', 'assigned_to_me', 1, 1),
         (41, 4, 'github', 'github.com', 'acme/p4', 'assigned_to_me', 1, 1),
         (51, 5, 'github', 'github.com', 'acme/p5', 'label', 1, 1);",
    )
    .expect("seed pre-0090 rows");

    let upgraded = MigrationRunner::default()
        .run(&conn)
        .expect("apply 0090 migration");
    assert_eq!(
        upgraded.applied_versions,
        vec![MIGRATION_0090_VERSION.to_string()]
    );

    assert_eq!(project_scope(&conn, 1), "all_open");
    assert_eq!(project_scope(&conn, 2), "assigned_to_me");
    assert_eq!(project_scope(&conn, 3), "assigned_to_me");
    assert_eq!(project_scope(&conn, 4), "assigned_to_me");
    assert_eq!(project_scope(&conn, 5), "label");

    assert_eq!(source_scope(&conn, 11), "all_open");
    assert_eq!(source_scope(&conn, 12), "assigned_to_me");
    assert_eq!(source_scope(&conn, 21), "assigned_to_me");
    assert_eq!(source_scope(&conn, 31), "assigned_to_me");
    assert_eq!(source_scope(&conn, 41), "assigned_to_me");
    assert_eq!(source_scope(&conn, 51), "label");

    // Verify new rows on the same connection pick up the rewritten DEFAULT.
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (6, 'P6', '/tmp/p6', 2, 2)",
        [],
    )
    .expect("insert post-upgrade project");
    conn.execute(
        "INSERT INTO project_issue_sources (
            id, project_id, tracker_kind, tracker_instance, scope, created_at, updated_at
         ) VALUES (61, 6, 'github', 'github.com', 'acme/p6', 2, 2)",
        [],
    )
    .expect("insert post-upgrade source");
    assert_eq!(project_scope(&conn, 6), "all_open");
    assert_eq!(source_scope(&conn, 61), "all_open");

    assert_integrity_ok(&conn);
}

#[test]
fn migration_0090_skips_safely_when_0079_is_absent() {
    let conn = open_memory_db();
    MigrationRunner::runner_skipping(&[MIGRATION_0079_VERSION])
        .run(&conn)
        .expect("run migrations without 0079");
    let has_sources: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'project_issue_sources'",
            [],
            |row| row.get(0),
        )
        .expect("check project_issue_sources existence");
    assert_eq!(has_sources, 0);
}
