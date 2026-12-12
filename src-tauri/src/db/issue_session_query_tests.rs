use rusqlite::{params, Connection};

use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;

fn setup_db() -> Connection {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
            [],
        )
        .expect("insert project");
    connection
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (10, 1, 1, 'Multi session issue', '', 'running', 1, 1, 0)",
            [],
        )
        .expect("insert issue");
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope)
             VALUES (1, 'Codex', 'codex', 'codex', 'global')",
            [],
        )
        .expect("insert profile");
    connection
}

fn insert_session(
    connection: &Connection,
    id: i64,
    number: i64,
    session_kind: &str,
    status: &str,
    started_at: i64,
) {
    connection
        .execute(
            "INSERT INTO agent_sessions (
                id, project_id, issue_id, agent_profile_id, status, attention,
                working_dir, command_snapshot, prompt_snapshot, log_path,
                last_active_at, started_at, number, del, session_kind
             ) VALUES (
                ?1, 1, 10, 1, ?2, 'none',
                '/tmp/redwhisk', 'codex', '', '/tmp/s.log',
                ?3, ?3, ?4, 0, ?5
             )",
            params![id, status, started_at, number, session_kind],
        )
        .expect("insert session");
}

fn assert_primary_session(connection: &mut Connection, expected_id: i64) {
    let issue_repo = IssueRepository::new(connection);
    let listed = issue_repo
        .list_by_project_id(1)
        .expect("list issues")
        .into_iter()
        .find(|item| item.id == 10)
        .expect("issue 10");
    assert_eq!(listed.linked_session_id, Some(expected_id));

    let found_issue = issue_repo
        .find_by_id(10)
        .expect("find issue")
        .expect("issue 10");
    assert_eq!(found_issue.linked_session_id, Some(expected_id));

    assert_eq!(
        issue_repo
            .find_linked_session_id(1, 10)
            .expect("find linked session id"),
        Some(expected_id)
    );

    let session_repo = AgentSessionRepository::new(connection);
    assert_eq!(
        session_repo
            .find_by_issue_id(10)
            .expect("find by issue id")
            .map(|s| s.id),
        Some(expected_id)
    );

    let tx = connection.transaction().expect("begin tx");
    assert_eq!(
        IssueRepository::find_linked_session_id_in_transaction(&tx, 1, 10)
            .expect("find linked session id in tx"),
        Some(expected_id)
    );
    tx.commit().expect("commit tx");
}

#[test]
fn primary_order_level1_non_subagent_beats_subagent_even_with_worse_secondary_keys() {
    let mut conn = setup_db();
    // Subagent has better status (running), newer started_at (300), higher id (30)
    insert_session(&conn, 30, 1, "subagent", "running", 300);
    // Non-subagent is closed, older started_at (100), lower id (10)
    insert_session(&conn, 10, 2, "workflow_node", "closed", 100);

    assert_primary_session(&mut conn, 10);
}

#[test]
fn primary_order_level2_running_beats_stopped_with_reversed_started_at_and_id() {
    let mut conn = setup_db();
    insert_session(&conn, 30, 1, "workflow_node", "stopped", 300);
    insert_session(&conn, 10, 2, "workflow_node", "running", 100);

    assert_primary_session(&mut conn, 10);
}

#[test]
fn primary_order_level2_stopped_beats_crashed_with_reversed_started_at_and_id() {
    let mut conn = setup_db();
    insert_session(&conn, 30, 1, "workflow_node", "crashed", 300);
    insert_session(&conn, 10, 2, "workflow_node", "stopped", 100);

    assert_primary_session(&mut conn, 10);
}

#[test]
fn primary_order_level2_crashed_beats_closed_with_reversed_started_at_and_id() {
    let mut conn = setup_db();
    insert_session(&conn, 30, 1, "workflow_node", "closed", 300);
    insert_session(&conn, 10, 2, "workflow_node", "crashed", 100);

    assert_primary_session(&mut conn, 10);
}

#[test]
fn primary_order_level3_newer_started_at_beats_higher_id() {
    let mut conn = setup_db();
    insert_session(&conn, 30, 1, "workflow_node", "running", 100);
    insert_session(&conn, 10, 2, "workflow_node", "running", 200);

    assert_primary_session(&mut conn, 10);
}

#[test]
fn primary_order_level4_higher_id_breaks_identical_kind_status_started_at() {
    let mut conn = setup_db();
    insert_session(&conn, 10, 1, "workflow_node", "running", 200);
    insert_session(&conn, 20, 2, "workflow_node", "running", 200);

    assert_primary_session(&mut conn, 20);
}

#[test]
fn find_running_linked_session_id_prefers_non_subagent_over_newer_subagent() {
    let conn = setup_db();
    insert_session(&conn, 30, 1, "subagent", "running", 300);
    insert_session(&conn, 10, 2, "workflow_node", "running", 100);

    let repo = IssueRepository::new(&conn);
    assert_eq!(
        repo.find_running_linked_session_id(1, 10)
            .expect("find running linked session"),
        Some(10)
    );
}
