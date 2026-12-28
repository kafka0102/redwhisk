use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0089_VERSION: &str = "0089_skill_usage_stats";
const EXPECTED_INDEXES: &[&str] = &[
    "idx_skill_usage_stats_scene_recent",
    "idx_skill_usage_stats_scene_rank",
];

fn object_exists(conn: &Connection, object_type: &str, name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = ?1 AND name = ?2",
        params![object_type, name],
        |_| Ok(()),
    )
    .is_ok()
}

fn open_memory_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    conn
}

#[test]
fn migration_0089_creates_table_and_indexes_on_empty_db() {
    let conn = open_memory_db();
    let status = MigrationRunner::default()
        .run(&conn)
        .expect("run all migrations");
    assert!(
        status
            .applied_versions
            .iter()
            .any(|v| v == MIGRATION_0089_VERSION),
        "expected {MIGRATION_0089_VERSION} in applied_versions, got {:?}",
        status.applied_versions
    );
    assert!(
        object_exists(&conn, "table", "skill_usage_stats"),
        "expected skill_usage_stats table to exist"
    );
    for index_name in EXPECTED_INDEXES {
        assert!(
            object_exists(&conn, "index", index_name),
            "expected index {index_name} to exist"
        );
    }

    conn.execute(
        "INSERT INTO skill_usage_stats (scene, skill_key, skill_name, usage_count, last_used_at)
         VALUES ('issue_launch', 'tdd', 'TDD', 1, 1000),
                ('session_composer', 'tdd', 'tdd', 2, 2000)",
        [],
    )
    .expect("insert valid rows for both scenes");

    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM skill_usage_stats", [], |row| {
            row.get(0)
        })
        .expect("count rows");
    assert_eq!(count, 2);

    let rerun = MigrationRunner::default()
        .run(&conn)
        .expect("re-run migrations idempotently");
    assert!(rerun.applied_versions.is_empty());
}

#[test]
fn migration_0089_upgrades_from_0088_and_enforces_constraints() {
    let conn = open_memory_db();
    MigrationRunner::runner_skipping(&[MIGRATION_0089_VERSION])
        .run(&conn)
        .expect("run 0001..0088");
    assert!(
        !object_exists(&conn, "table", "skill_usage_stats"),
        "table must not exist before 0089"
    );

    let upgraded = MigrationRunner::default()
        .run(&conn)
        .expect("apply 0089 migration");
    assert_eq!(
        upgraded.applied_versions,
        vec![MIGRATION_0089_VERSION.to_string()]
    );
    for index_name in EXPECTED_INDEXES {
        assert!(
            object_exists(&conn, "index", index_name),
            "expected index {index_name} after upgrade"
        );
    }

    conn.execute(
        "INSERT INTO skill_usage_stats (scene, skill_key, skill_name, usage_count, last_used_at)
         VALUES ('issue_launch', 'review', 'Review', 1, 1500)",
        [],
    )
    .expect("insert valid row");

    let invalid_scene = conn.execute(
        "INSERT INTO skill_usage_stats (scene, skill_key, skill_name, usage_count, last_used_at)
         VALUES ('unknown_scene', 'review', 'Review', 1, 1500)",
        [],
    );
    assert!(invalid_scene.is_err(), "invalid scene must be rejected");

    let zero_usage = conn.execute(
        "INSERT INTO skill_usage_stats (scene, skill_key, skill_name, usage_count, last_used_at)
         VALUES ('session_composer', 'review', 'Review', 0, 1500)",
        [],
    );
    assert!(zero_usage.is_err(), "usage_count = 0 must be rejected");

    let duplicate_pk = conn.execute(
        "INSERT INTO skill_usage_stats (scene, skill_key, skill_name, usage_count, last_used_at)
         VALUES ('issue_launch', 'review', 'review', 2, 1600)",
        [],
    );
    assert!(
        duplicate_pk.is_err(),
        "duplicate (scene, skill_key) must be rejected"
    );
}
