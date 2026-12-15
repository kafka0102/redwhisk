use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;

const MIGRATION_0077_VERSION: &str = "0077_workflow_runs_and_nodes";

fn open_db_with_all_migrations() -> Connection {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("fk on");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
}

fn seed_base_entities(connection: &Connection, suffix: i64) -> (i64, i64, i64, i64, i64, i64) {
    let (pid, iid, prid, tid, wid, sid, ssid) = (
        100 + suffix,
        200 + suffix,
        300 + suffix,
        400 + suffix,
        500 + suffix,
        600 + suffix,
        700 + suffix,
    );
    let exec = |sql: &str, p: &[&dyn rusqlite::ToSql]| {
        connection.execute(sql, p).expect("seed");
    };
    exec("INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (?1, ?2, ?3, 1, 1)", &[&pid, &format!("P-{suffix}"), &format!("/tmp/p-{suffix}")]);
    exec("INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del) VALUES (?1, ?2, ?3, ?4, '', 'running', '[]', 1, 1, 0)", &[&iid, &pid, &suffix, &format!("Issue-{suffix}")]);
    exec("INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, del) VALUES (?1, ?2, 'codex', 'codex', 'global', NULL, 0)", &[&prid, &format!("Codex-{suffix}")]);
    exec("INSERT INTO agent_teams (id, name, description, is_default, enable_leader, max_dispatch_rounds, del, created_at, updated_at) VALUES (?1, ?2, '', 0, 1, 6, 0, 1, 1)", &[&tid, &format!("Team-{suffix}")]);
    exec("INSERT INTO workflow_definitions (id, name, default_team_id, template_key, is_default, nodes_json, del, created_at, updated_at) VALUES (?1, ?2, ?3, NULL, 0, '[]', 0, 1, 1)", &[&wid, &format!("Workflow-{suffix}"), &tid]);
    for (s, num) in [(sid, 1_i64), (ssid, 2_i64)] {
        exec("INSERT INTO agent_sessions (id, project_id, issue_id, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at, started_at, number) VALUES (?1, ?2, ?3, ?4, 'running', 'none', '/tmp/p', 'codex', '', '/tmp/s.log', 1, 1, ?5)", &[&s, &pid, &iid, &prid, &num]);
    }
    (pid, iid, tid, wid, sid, ssid)
}

fn insert_valid_run(
    conn: &Connection,
    run_id: i64,
    s: (i64, i64, i64, i64, i64, i64),
    with_src: bool,
) {
    let src = with_src.then_some(s.5);
    conn.execute(
        "INSERT INTO workflow_runs (id, project_id, issue_id, workflow_definition_id, team_id, workflow_name_snapshot, team_name_snapshot, snapshot_json, status, revision, active_node_id, anchor_session_id, source_session_id, workspace_mode, workspace_path, target_branch, started_at, finished_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'Std Workflow', 'Core Team', '{}', 'running', 1, 'nd0', ?6, ?7, 'worktree', '/tmp/wt', 'main', 1000, NULL, 1000)",
        params![run_id, s.0, s.1, s.3, s.2, s.4, src],
    )
    .expect("insert valid workflow_run");
}

fn count_sqlite_object(connection: &Connection, obj_type: &str, name: &str) -> i64 {
    connection
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = ?1 AND name = ?2",
            params![obj_type, name],
            |r| r.get(0),
        )
        .expect("query sqlite_master")
}

fn count_by_id(connection: &Connection, sql: &str, id: i64) -> i64 {
    connection
        .query_row(sql, params![id], |r| r.get(0))
        .expect("count query")
}

#[test]
fn migration_0077_creates_workflow_run_tables_and_indexes_on_empty_db_idempotently() {
    let connection = open_db_with_all_migrations();
    let applied: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM schema_migrations WHERE version = ?1",
            params![MIGRATION_0077_VERSION],
            |r| r.get(0),
        )
        .expect("query schema_migrations");
    assert_eq!(applied, 1, "migration 0077 must be recorded");

    for table in ["workflow_runs", "workflow_run_nodes", "workflow_run_events"] {
        assert_eq!(
            count_sqlite_object(&connection, "table", table),
            1,
            "expected table {table}"
        );
    }
    for index in [
        "idx_workflow_runs_issue_status",
        "idx_workflow_runs_project_status",
        "idx_workflow_run_nodes_run_order",
        "idx_workflow_run_nodes_session",
        "idx_workflow_run_events_run_seq",
        "idx_workflow_run_events_issue_seq",
    ] {
        assert_eq!(
            count_sqlite_object(&connection, "index", index),
            1,
            "expected index {index}"
        );
    }

    let rerun = MigrationRunner::default()
        .run(&connection)
        .expect("re-run migrations");
    assert!(
        rerun.applied_versions.is_empty(),
        "re-running migration 0077 must be a no-op"
    );
    connection
        .execute_batch(super::WORKFLOW_RUNS_AND_NODES_MIGRATION_SQL)
        .expect("DDL idempotent");
}

#[test]
fn migration_0077_upgrades_existing_0076_database_preserving_data() {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("fk on");
    // 0078、0081 与 0082 均依赖或变更 0077 创建的 workflow_run* 表，验证 0076 升级路径时须一并跳过。
    MigrationRunner::runner_skipping(&[
        MIGRATION_0077_VERSION,
        super::WORKFLOW_RUN_EVENTS_USER_STEER_MIGRATION_VERSION,
        super::SUBWORKFLOW_AND_CHILD_ISSUES_STAGE_MIGRATION_VERSION,
        super::DIRECTIVES_AND_PLAN_REVISIONS_MIGRATION_VERSION,
    ])
    .run(&connection)
    .expect("up to 0076");
    let s = seed_base_entities(&connection, 1);

    let status = MigrationRunner::default()
        .run(&connection)
        .expect("apply 0077");
    assert_eq!(
        status.applied_versions,
        vec![
            MIGRATION_0077_VERSION.to_string(),
            super::WORKFLOW_RUN_EVENTS_USER_STEER_MIGRATION_VERSION.to_string(),
            super::SUBWORKFLOW_AND_CHILD_ISSUES_STAGE_MIGRATION_VERSION.to_string(),
            super::DIRECTIVES_AND_PLAN_REVISIONS_MIGRATION_VERSION.to_string(),
        ]
    );
    let title: String = connection
        .query_row(
            "SELECT title FROM issues WHERE id = ?1",
            params![s.1],
            |r| r.get(0),
        )
        .expect("title");
    assert_eq!(title, "Issue-1");
    insert_valid_run(&connection, 10, s, false);
}

#[test]
fn migration_0077_enforces_check_and_unique_constraints() {
    let connection = open_db_with_all_migrations();
    let s = seed_base_entities(&connection, 2);
    insert_valid_run(&connection, 20, s, false);

    for (status, mode, rev) in [
        ("paused", "worktree", 1),
        ("running", "detached", 1),
        ("running", "current_branch", 0),
    ] {
        let res = connection.execute(
            "INSERT INTO workflow_runs (project_id, issue_id, workflow_name_snapshot, team_name_snapshot, snapshot_json, status, revision, workspace_mode, started_at, updated_at) VALUES (102, 202, 'W', 'T', '{}', ?1, ?2, ?3, 1, 1)",
            params![status, rev, mode],
        );
        assert!(
            res.is_err(),
            "expected CHECK failure for ({status}, {mode}, {rev})"
        );
    }

    connection
        .execute("INSERT INTO workflow_run_nodes (run_id, node_id, node_order, name, node_type, status, updated_at) VALUES (20, 'nd0', 0, 'Plan', 'agent', 'running', 1000)", [])
        .expect("insert valid node");
    let dup = connection.execute("INSERT INTO workflow_run_nodes (run_id, node_id, node_order, name, node_type, status, updated_at) VALUES (20, 'nd0', 1, 'Dup', 'agent', 'pending', 1000)", []);
    assert!(
        dup.is_err(),
        "UNIQUE(run_id, node_id) must reject duplicate node_id"
    );

    for (nid, ntype, status, dec, max_rw, confirm, rmode) in [
        ("n1", "unknown", "pending", None, 1, 0, "card"),
        ("n2", "agent", "blocked", None, 1, 0, "card"),
        ("n3", "agent", "pending", Some("skip"), 1, 0, "card"),
        ("n4", "agent", "pending", None, -1, 0, "card"),
        ("n5", "agent", "pending", None, 1, 2, "card"),
        ("n6", "agent", "pending", None, 1, 0, "email"),
    ] {
        let res = connection.execute(
            "INSERT INTO workflow_run_nodes (run_id, node_id, node_order, name, node_type, status, gate_decision, max_reworks, require_confirm_after, report_mode, updated_at) VALUES (20, ?1, 1, 'N', ?2, ?3, ?4, ?5, ?6, ?7, 1)",
            params![nid, ntype, status, dec, max_rw, confirm, rmode],
        );
        assert!(res.is_err(), "expected CHECK failure for node {nid}");
    }

    let bad_ev = connection.execute("INSERT INTO workflow_run_events (run_id, issue_id, project_id, event_type, payload_json, created_at) VALUES (20, 202, 102, 'unknown_event', '{}', 1)", []);
    assert!(bad_ev.is_err(), "invalid event_type must fail CHECK");
}

#[test]
fn migration_0077_enforces_foreign_key_cascade_and_set_null_behaviors() {
    let connection = open_db_with_all_migrations();
    let s = seed_base_entities(&connection, 3);
    let (project_id, issue_id, team_id, workflow_id, session_id, src_session_id) = s;
    insert_valid_run(&connection, 30, s, true);
    connection.execute("INSERT INTO workflow_run_nodes (run_id, node_id, node_order, name, node_type, status, session_id, updated_at) VALUES (30, 'nd0', 0, 'Build', 'agent', 'running', ?1, 1000)", params![session_id]).expect("node");
    connection.execute("INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, payload_json, created_at) VALUES (30, ?1, ?2, 'nd0', 'run_started', '{}', 1000)", params![issue_id, project_id]).expect("event");

    connection
        .execute(
            "DELETE FROM workflow_definitions WHERE id = ?1",
            params![workflow_id],
        )
        .expect("del wf");
    connection
        .execute("DELETE FROM agent_teams WHERE id = ?1", params![team_id])
        .expect("del team");
    connection
        .execute(
            "DELETE FROM agent_sessions WHERE id IN (?1, ?2)",
            params![session_id, src_session_id],
        )
        .expect("del sessions");

    let run_fks: (Option<i64>, Option<i64>, Option<i64>, Option<i64>) = connection
        .query_row("SELECT workflow_definition_id, team_id, anchor_session_id, source_session_id FROM workflow_runs WHERE id = 30", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .expect("query run FKs");
    assert_eq!(run_fks, (None, None, None, None));
    let node_session: Option<i64> = connection
        .query_row(
            "SELECT session_id FROM workflow_run_nodes WHERE run_id = 30 AND node_id = 'nd0'",
            [],
            |r| r.get(0),
        )
        .expect("node session FK");
    assert_eq!(node_session, None);

    connection
        .execute("DELETE FROM issues WHERE id = ?1", params![issue_id])
        .expect("del issue");
    assert_eq!(
        count_by_id(
            &connection,
            "SELECT COUNT(*) FROM workflow_runs WHERE id = ?1",
            30
        ),
        0
    );
    assert_eq!(
        count_by_id(
            &connection,
            "SELECT COUNT(*) FROM workflow_run_nodes WHERE run_id = ?1",
            30
        ),
        0
    );
    assert_eq!(
        count_by_id(
            &connection,
            "SELECT COUNT(*) FROM workflow_run_events WHERE run_id = ?1",
            30
        ),
        0
    );

    let s2 = seed_base_entities(&connection, 4);
    insert_valid_run(&connection, 40, s2, false);
    connection
        .execute("DELETE FROM projects WHERE id = ?1", params![s2.0])
        .expect("del project");
    assert_eq!(
        count_by_id(
            &connection,
            "SELECT COUNT(*) FROM workflow_runs WHERE id = ?1",
            40
        ),
        0
    );
}
