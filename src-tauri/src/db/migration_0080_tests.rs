use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0080_VERSION: &str = "0080_multica_multi_source_and_cursors";

#[test]
fn migration_0080_preserves_legacy_sources_and_enforces_auth_status_check() {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::runner_skipping(&[MIGRATION_0080_VERSION])
        .run(&connection)
        .expect("run migrations before 0080");

    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
            [],
        )
        .expect("insert project");
    connection
        .execute(
            "INSERT INTO project_issue_sources (
                id, project_id, tracker_kind, tracker_instance, scope, enabled, created_at, updated_at
             ) VALUES (10, 1, 'github', 'github.com', 'acme/redwhisk', 1, 100, 100)",
            [],
        )
        .expect("insert legacy source");

    let status = MigrationRunner::default()
        .run(&connection)
        .expect("apply 0080 migration");
    assert_eq!(
        status.applied_versions,
        vec![MIGRATION_0080_VERSION.to_string()]
    );

    let legacy: (String, String, String, Option<String>, Option<String>) = connection
        .query_row(
            "SELECT base_url, credential_ref, auth_status, sync_cursor, last_sync_error
             FROM project_issue_sources WHERE id = 10",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .expect("read legacy source");
    assert_eq!(legacy.0, "");
    assert_eq!(legacy.1, "");
    assert_eq!(legacy.2, "unconfigured");
    assert_eq!(legacy.3, None);
    assert_eq!(legacy.4, None);

    let invalid = connection.execute(
        "INSERT INTO project_issue_sources (
            project_id, tracker_kind, tracker_instance, scope, auth_status, created_at, updated_at
         ) VALUES (1, 'multica', 'multica.example.com', 'ws-1/proj-1', 'bogus', 200, 200)",
        params![],
    );
    assert!(invalid.is_err(), "invalid auth_status must fail CHECK");
}
