use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0075_VERSION: &str = "0075_dual_track_skills_and_delivery_receipts";

fn open_db_with_all_migrations() -> Connection {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
}

fn seed_project(connection: &Connection, id: i64, name: &str, repo_path: &str) {
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (?1, ?2, ?3, 1, 1)",
            params![id, name, repo_path],
        )
        .expect("insert project");
}

#[allow(clippy::too_many_arguments)]
fn insert_legacy_skill(
    connection: &Connection,
    id: i64,
    name: &str,
    scope: &str,
    project_id: Option<i64>,
    del: i64,
) {
    connection
        .execute(
            "INSERT INTO saved_agent_skills (
                id, name, scope, project_id, skill_paths_json, del, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, '[]', ?5, 100, 100)",
            params![id, name, scope, project_id, del],
        )
        .expect("insert legacy saved_agent_skill");
}

fn insert_legacy_profile(
    connection: &Connection,
    id: i64,
    name: &str,
    scope: &str,
    project_id: Option<i64>,
    del: i64,
) {
    connection
        .execute(
            "INSERT INTO agent_profiles (
                id, name, agent_type, command, scope, project_id, del
             ) VALUES (?1, ?2, 'codex', 'codex', ?3, ?4, ?5)",
            params![id, name, scope, project_id, del],
        )
        .expect("insert legacy agent_profile");
}

#[test]
fn migration_0075_promotes_project_skills_and_profiles_and_soft_deletes_conflicts() {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::runner_skipping(&[MIGRATION_0075_VERSION])
        .run(&connection)
        .expect("run 0001..0074");

    seed_project(&connection, 1, "Alpha", "/tmp/alpha");
    seed_project(&connection, 2, "Beta", "/tmp/beta");

    // saved_agent_skills 历史夹具
    insert_legacy_skill(&connection, 10, "Review", "global", None, 0);
    insert_legacy_skill(&connection, 11, "review", "project", Some(1), 0);
    insert_legacy_skill(&connection, 12, "Deploy", "project", Some(1), 0);
    insert_legacy_skill(&connection, 13, "deploy", "project", Some(2), 0);
    insert_legacy_skill(&connection, 14, "unique-proj", "project", Some(2), 0);
    insert_legacy_skill(&connection, 15, "deleted-proj", "project", Some(1), 1);

    // agent_profiles 历史夹具
    insert_legacy_profile(&connection, 20, "Global Codex", "global", None, 0);
    insert_legacy_profile(&connection, 21, "Proj Codex", "project", Some(1), 0);
    insert_legacy_profile(&connection, 22, "Deleted Proj Codex", "project", Some(2), 1);

    let status = MigrationRunner::default()
        .run(&connection)
        .expect("apply 0075 migration");
    assert_eq!(
        status.applied_versions,
        vec![MIGRATION_0075_VERSION.to_string()]
    );

    let skill_row = |id: i64| -> (String, Option<i64>, i64, String, String, String) {
        connection
            .query_row(
                "SELECT scope, project_id, del, source_kind, source_origin, summary
                 FROM saved_agent_skills
                 WHERE id = ?1",
                params![id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .expect("query saved_agent_skill")
    };

    // global 保留
    assert_eq!(
        skill_row(10),
        (
            "global".to_string(),
            None,
            0,
            "local".to_string(),
            "local_scan".to_string(),
            String::new()
        )
    );
    // 与活跃 global 重名的 project 行被软删
    assert_eq!(
        skill_row(11),
        (
            "project".to_string(),
            Some(1),
            1,
            "local".to_string(),
            "local_scan".to_string(),
            String::new()
        )
    );
    // 两 project 重名：保留最小 id (12) 提升为 global，较大 id (13) 软删
    assert_eq!(
        skill_row(12),
        (
            "global".to_string(),
            None,
            0,
            "local".to_string(),
            "local_scan".to_string(),
            String::new()
        )
    );
    assert_eq!(
        skill_row(13),
        (
            "project".to_string(),
            Some(2),
            1,
            "local".to_string(),
            "local_scan".to_string(),
            String::new()
        )
    );
    // 非重名 project 行平滑提升
    assert_eq!(
        skill_row(14),
        (
            "global".to_string(),
            None,
            0,
            "local".to_string(),
            "local_scan".to_string(),
            String::new()
        )
    );
    // 已删除行保持 del = 1 且不被提升
    assert_eq!(
        skill_row(15),
        (
            "project".to_string(),
            Some(1),
            1,
            "local".to_string(),
            "local_scan".to_string(),
            String::new()
        )
    );

    let profile_row = |id: i64| -> (String, Option<i64>, i64) {
        connection
            .query_row(
                "SELECT scope, project_id, del FROM agent_profiles WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("query agent_profile")
    };

    assert_eq!(profile_row(20), ("global".to_string(), None, 0));
    assert_eq!(profile_row(21), ("global".to_string(), None, 0));
    assert_eq!(profile_row(22), ("project".to_string(), Some(2), 1));
}

#[test]
fn migration_0075_creates_skill_delivery_receipts_with_checks_and_cascade() {
    let connection = open_db_with_all_migrations();
    seed_project(&connection, 1, "Alpha", "/tmp/alpha");
    insert_legacy_profile(&connection, 1, "Codex", "global", None, 0);
    connection
        .execute(
            "INSERT INTO agent_sessions (
                id, project_id, issue_id, agent_profile_id, status, attention,
                working_dir, command_snapshot, prompt_snapshot, log_path,
                last_active_at, started_at, number
             ) VALUES (100, 1, NULL, 1, 'running', 'none', '/tmp/alpha', 'codex', '', '/tmp/100.log', 1, 1, 1)",
            [],
        )
        .expect("insert session");

    connection
        .execute(
            "INSERT INTO skill_delivery_receipts (
                session_id, skill_id, source_kind, skill_name, delivery_mode,
                materialized_path, byte_size, content_sha256, verified, created_at
             ) VALUES (100, 10, 'managed', 'review', 'pointer_cli', '/tmp/plugin/review', 512, 'abc123', 1, 1000)",
            [],
        )
        .expect("insert valid receipt");

    let bad_mode = connection.execute(
        "INSERT INTO skill_delivery_receipts (
            session_id, skill_id, source_kind, skill_name, delivery_mode, created_at
         ) VALUES (100, 10, 'managed', 'review', 'bad_mode', 1000)",
        [],
    );
    assert!(bad_mode.is_err(), "invalid delivery_mode must fail CHECK");

    let bad_source_kind = connection.execute(
        "INSERT INTO skill_delivery_receipts (
            session_id, skill_id, source_kind, skill_name, delivery_mode, created_at
         ) VALUES (100, 10, 'unknown', 'review', 'codex_home', 1000)",
        [],
    );
    assert!(
        bad_source_kind.is_err(),
        "invalid source_kind must fail CHECK"
    );

    connection
        .execute("DELETE FROM agent_sessions WHERE id = 100", [])
        .expect("delete session");
    let remaining: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM skill_delivery_receipts WHERE session_id = 100",
            [],
            |row| row.get(0),
        )
        .expect("count receipts");
    assert_eq!(remaining, 0);
}
