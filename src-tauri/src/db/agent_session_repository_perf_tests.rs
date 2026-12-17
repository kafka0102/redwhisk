use rusqlite::{params, Connection, Error, ErrorCode};

use super::tests::{connection_with_all_migrations, insert_agent_profile, insert_project};
use super::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;

#[allow(clippy::too_many_arguments)]
fn insert_session_row(
    connection: &Connection,
    id: i64,
    project_id: i64,
    status: &str,
    is_turn_running: i64,
    display_mode: &str,
    del: i64,
    turn_started_at: Option<i64>,
    processing_ms: i64,
) {
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, agent_profile_id, status, attention,
               working_dir, command_snapshot, prompt_snapshot, log_path,
               last_active_at, started_at, del, is_turn_running, display_mode,
               turn_started_at, processing_ms
             ) VALUES (
               ?1, ?2, ?1, 100, ?3, 'none',
               '/tmp/repo', 'codex', '', '/tmp/s.log',
               10, 10, ?6, ?4, ?5,
               ?7, ?8
             )",
            params![
                id,
                project_id,
                status,
                is_turn_running,
                display_mode,
                del,
                turn_started_at,
                processing_ms
            ],
        )
        .expect("insert session row");
}

fn read_processing_ms(connection: &Connection, id: i64) -> i64 {
    connection
        .query_row(
            "SELECT processing_ms FROM agent_sessions WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .expect("read processing_ms")
}

fn setup_wal_dual_connections() -> (tempfile::TempDir, Connection, Connection) {
    let dir = tempfile::tempdir().expect("tempdir");
    let db = DatabaseConfig::new(dir.path())
        .open()
        .expect("open wal database");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("run migrations");
    insert_project(&db.connection, 1, "p1");
    insert_agent_profile(&db.connection, 100);

    let reader_conn = Connection::open(&db.path).expect("open reader connection");
    reader_conn
        .execute_batch("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 0;")
        .expect("configure reader connection");

    (dir, db.connection, reader_conn)
}

#[test]
fn accumulate_active_time_ms_skips_write_lock_when_empty_or_missing_any_gate_condition() {
    let (_dir, writer, reader_conn) = setup_wal_dual_connections();
    let reader_repo = AgentSessionRepository::new(&reader_conn);

    writer
        .execute_batch("BEGIN IMMEDIATE;")
        .expect("acquire write lock for empty db");
    let empty_updated = reader_repo
        .accumulate_active_time_ms(5_000, 10_000)
        .expect("empty db must short-circuit without write lock");
    assert_eq!(empty_updated, 0);
    writer
        .execute_batch("ROLLBACK;")
        .expect("release write lock for empty db");

    let negative_cases = [
        ("status_stopped", "stopped", 1, "json", 0),
        ("is_turn_running_0", "running", 0, "json", 0),
        ("display_mode_tui", "running", 1, "tui", 0),
        ("del_1", "running", 1, "json", 1),
    ];

    for (index, (label, status, is_turn_running, display_mode, del)) in
        negative_cases.iter().enumerate()
    {
        writer
            .execute("DELETE FROM agent_sessions", [])
            .expect("clear sessions");
        insert_session_row(
            &writer,
            (index as i64) + 1,
            1,
            status,
            *is_turn_running,
            display_mode,
            *del,
            Some(5_000),
            1_000,
        );

        writer
            .execute_batch("BEGIN IMMEDIATE;")
            .expect("acquire write lock for negative case");
        let updated = reader_repo
            .accumulate_active_time_ms(5_000, 10_000)
            .unwrap_or_else(|error| {
                panic!("case {label} must short-circuit without write lock: {error}")
            });
        assert_eq!(updated, 0, "case {label} must not update rows");
        writer
            .execute_batch("ROLLBACK;")
            .expect("release write lock for negative case");
    }
}

#[test]
fn accumulate_active_time_ms_updates_matching_json_turn_then_short_circuits_when_idle() {
    let (_dir, writer, reader_conn) = setup_wal_dual_connections();
    insert_session_row(&writer, 50, 1, "running", 1, "json", 0, Some(5_000), 1_000);
    let reader_repo = AgentSessionRepository::new(&reader_conn);

    writer
        .execute_batch("BEGIN IMMEDIATE;")
        .expect("acquire write lock for active row contention probe");
    assert!(
        reader_repo
            .has_running_json_turn()
            .expect("has_running_json_turn must succeed under WAL write lock"),
        "4-condition row should report active json turn"
    );
    let busy_err = reader_repo
        .accumulate_active_time_ms(5_000, 10_000)
        .expect_err("matching active row must attempt UPDATE and hit writer lock");
    assert!(
        matches!(
            busy_err,
            Error::SqliteFailure(err, _) if err.code == ErrorCode::DatabaseBusy
        ),
        "expected SQLITE_BUSY under active write lock, got: {busy_err}"
    );
    writer
        .execute_batch("ROLLBACK;")
        .expect("release write lock before normal update");

    let updated = reader_repo
        .accumulate_active_time_ms(5_000, 10_000)
        .expect("accumulate active time when unlocked");
    assert_eq!(updated, 1);
    assert_eq!(read_processing_ms(&writer, 50), 6_000);

    writer
        .execute(
            "UPDATE agent_sessions SET is_turn_running = 0 WHERE id = 50",
            [],
        )
        .expect("mark turn idle");
    writer
        .execute_batch("BEGIN IMMEDIATE;")
        .expect("acquire write lock after turn becomes idle");
    let idle_updated = reader_repo
        .accumulate_active_time_ms(5_000, 15_000)
        .expect("idle turn must short-circuit without write lock");
    assert_eq!(idle_updated, 0);
    assert!(
        !reader_repo
            .has_running_json_turn()
            .expect("idle turn has_running_json_turn"),
        "idle row must not report active json turn"
    );
    assert_eq!(read_processing_ms(&writer, 50), 6_000);
    writer
        .execute_batch("ROLLBACK;")
        .expect("release write lock after idle check");
}

#[test]
fn list_runtime_cleanup_candidates_and_for_projects_respect_500_chunk_and_filters() {
    let connection = connection_with_all_migrations();
    insert_project(&connection, 1, "p1");
    insert_project(&connection, 2, "p2");
    insert_project(&connection, 3, "p3");
    insert_agent_profile(&connection, 100);

    // 覆盖第 1 批（索引 < 500）与第 2 批（索引 >= 500）中的各类行状态。
    let rows = [
        (10, 1, "running", 0),
        (11, 1, "closed", 0),
        (12, 1, "running", 1),
        (20, 2, "closed", 0),
        (30, 3, "closed", 0),
        (501, 1, "running", 0),
        (502, 1, "stopped", 0),
        (503, 1, "crashed", 0),
        (504, 2, "running", 0),
        (505, 3, "closed", 0),
    ];
    for (id, project_id, status, del) in rows {
        insert_session_row(&connection, id, project_id, status, 0, "json", del, None, 0);
    }

    let repo = AgentSessionRepository::new(&connection);
    assert!(repo
        .list_runtime_cleanup_candidates(1, &[])
        .expect("empty session_ids")
        .is_empty());
    assert!(repo
        .list_runtime_cleanup_candidates_for_projects(&[], &[10, 9001])
        .expect("empty project_ids")
        .is_empty());
    assert!(repo
        .list_runtime_cleanup_candidates_for_projects(&[1, 2], &[])
        .expect("empty session_ids for projects")
        .is_empty());

    let mut probe_ids = vec![10, 11, 12, 20, 30];
    probe_ids.extend(1000..1496);
    probe_ids.extend([501, 502, 503, 504, 505, 9001]);
    assert!(probe_ids.len() > 505);

    let single = repo
        .list_runtime_cleanup_candidates(1, &probe_ids)
        .expect("single project cleanup candidates");
    let mut expected_single = vec![11, 12];
    expected_single.extend(1000..1496);
    expected_single.extend([502, 503, 9001]);
    assert_eq!(single, expected_single);

    let multi = repo
        .list_runtime_cleanup_candidates_for_projects(&[1, 2], &probe_ids)
        .expect("multi project cleanup candidates");
    let mut expected_multi = vec![11, 12, 20];
    expected_multi.extend(1000..1496);
    expected_multi.extend([502, 503, 9001]);
    assert_eq!(multi, expected_multi);

    assert_eq!(
        repo.list_runtime_cleanup_candidates(999, &[10, 9001])
            .expect("unknown project ignores other project running session"),
        vec![9001]
    );
}
