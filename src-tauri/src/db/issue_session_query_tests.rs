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

fn explain_query_plan(
    connection: &Connection,
    sql: &str,
    bindings: &[&dyn rusqlite::ToSql],
) -> Vec<(i64, String)> {
    let explain_sql = format!("EXPLAIN QUERY PLAN {sql}");
    let mut statement = connection.prepare(&explain_sql).expect("prepare explain");
    statement
        .query_map(bindings, |row| {
            Ok((row.get::<_, i64>(1)?, row.get::<_, String>(3)?))
        })
        .expect("query explain")
        .collect::<rusqlite::Result<Vec<_>>>()
        .expect("collect explain")
}

#[test]
fn issue_select_sql_projects_all_linked_fields_null_when_absent_or_deleted_and_trims_blank_provider_session_id(
) {
    let connection = setup_db();
    connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope)
             VALUES (2, 'Claude', 'claude', 'claude', 'global')",
            [],
        )
        .expect("insert claude profile");
    connection
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
             VALUES
                (11, 1, 2, 'No session', '', 'backlog', 1, 1, 0),
                (12, 1, 3, 'Deleted session only', '', 'backlog', 1, 1, 0),
                (13, 1, 4, 'Blank provider session id', '', 'running', 1, 1, 0)",
            [],
        )
        .expect("insert extra issues");

    insert_session(&connection, 101, 1, "subagent", "running", 900);
    insert_session(&connection, 102, 2, "single_execution", "crashed", 800);
    connection
        .execute(
            "INSERT INTO agent_sessions (
                id, project_id, issue_id, agent_profile_id, status, attention,
                working_dir, command_snapshot, prompt_snapshot, log_path,
                latest_output, display_mode, provider_session_id,
                last_active_at, started_at, number, del, session_kind
             ) VALUES
                (103, 1, 10, 2, 'stopped', 'requested', '/tmp/redwhisk', 'claude', '', '/tmp/s103.log', 'done-103', 'tui', 'prov-103', 500, 500, 3, 0, 'single_execution'),
                (104, 1, 12, 2, 'running', 'requested', '/tmp/redwhisk', 'claude', '', '/tmp/s104.log', 'del-104', 'json', 'prov-104', 999, 999, 4, 1, 'single_execution'),
                (105, 1, 13, 2, 'running', 'requested', '/tmp/redwhisk', 'claude', '', '/tmp/s105.log', 'live-105', 'json', '   ', 700, 700, 5, 0, 'single_execution')",
            [],
        )
        .expect("insert detailed sessions");

    let repository = IssueRepository::new(&connection);
    let listed = repository.list_by_project_id(1).expect("list issues");
    let by_id = |id: i64| {
        listed
            .iter()
            .find(|issue| issue.id == id)
            .unwrap_or_else(|| panic!("missing issue {id}"))
    };

    let issue10 = by_id(10);
    assert_eq!(issue10.linked_session_id, Some(103));
    assert_eq!(
        issue10.linked_session_status,
        Some(crate::types::agent_session::AgentSessionStatus::Stopped)
    );
    assert_eq!(
        issue10.linked_session_attention,
        Some(crate::types::agent_session::AgentSessionAttention::Requested)
    );
    assert_eq!(
        issue10.linked_session_log_path.as_deref(),
        Some("/tmp/s103.log")
    );
    assert_eq!(
        issue10.linked_session_latest_output.as_deref(),
        Some("done-103")
    );
    assert_eq!(issue10.linked_session_agent_profile_id, Some(2));
    assert_eq!(issue10.linked_session_display_mode.as_deref(), Some("tui"));
    assert_eq!(
        issue10.linked_session_provider_session_id.as_deref(),
        Some("prov-103")
    );
    assert_eq!(issue10.linked_session_agent_type.as_deref(), Some("claude"));

    for empty_id in [11, 12] {
        let issue = by_id(empty_id);
        assert_eq!(issue.linked_session_id, None);
        assert_eq!(issue.linked_session_status, None);
        assert_eq!(issue.linked_session_attention, None);
        assert_eq!(issue.linked_session_log_path, None);
        assert_eq!(issue.linked_session_latest_output, None);
        assert_eq!(issue.linked_session_agent_profile_id, None);
        assert_eq!(issue.linked_session_display_mode, None);
        assert_eq!(issue.linked_session_provider_session_id, None);
        assert_eq!(issue.linked_session_agent_type, None);
    }

    let issue13 = by_id(13);
    assert_eq!(issue13.linked_session_id, Some(105));
    assert_eq!(issue13.linked_session_provider_session_id, None);
    assert_eq!(issue13.linked_session_agent_type.as_deref(), Some("claude"));

    let found10 = repository
        .find_by_id(10)
        .expect("find_by_id")
        .expect("issue 10");
    assert_eq!(found10.linked_session_id, Some(103));
    assert_eq!(found10.linked_session_agent_type.as_deref(), Some("claude"));
}

#[test]
fn issue_board_query_plan_uses_single_correlated_subquery_and_board_indexes() {
    let connection = setup_db();

    let mut project_sql = String::from(super::ISSUE_SELECT_SQL);
    let mut project_bindings = Vec::new();
    super::append_issue_list_where(
        &mut project_sql,
        &mut project_bindings,
        1,
        Some("local"),
        None,
    );
    super::append_issue_list_page(&mut project_sql, &mut project_bindings, Some(20), Some(0));
    let project_refs: Vec<&dyn rusqlite::ToSql> = project_bindings
        .iter()
        .map(|value| value as &dyn rusqlite::ToSql)
        .collect();
    let project_plan = explain_query_plan(&connection, &project_sql, &project_refs);
    let project_correlated = project_plan
        .iter()
        .filter(|(_, detail)| detail.contains("CORRELATED SCALAR SUBQUERY"))
        .count();
    assert_eq!(
        project_correlated, 1,
        "expected exactly 1 correlated scalar subquery in project board plan: {project_plan:?}"
    );
    assert!(
        project_plan
            .iter()
            .any(|(_, detail)| detail.contains("idx_issues_board_project_order")),
        "expected idx_issues_board_project_order in plan: {project_plan:?}"
    );
    assert!(
        !project_plan
            .iter()
            .any(|(parent, detail)| *parent == 0 && detail.contains("TEMP B-TREE FOR ORDER BY")),
        "unexpected outer TEMP B-TREE FOR ORDER BY: {project_plan:?}"
    );

    let mut status_sql = String::from(super::ISSUE_SELECT_SQL);
    let mut status_bindings = Vec::new();
    super::append_issue_list_where(
        &mut status_sql,
        &mut status_bindings,
        1,
        Some("remote"),
        Some("running"),
    );
    super::append_issue_list_page(&mut status_sql, &mut status_bindings, None, Some(5));
    let status_refs: Vec<&dyn rusqlite::ToSql> = status_bindings
        .iter()
        .map(|value| value as &dyn rusqlite::ToSql)
        .collect();
    let status_plan = explain_query_plan(&connection, &status_sql, &status_refs);
    let status_correlated = status_plan
        .iter()
        .filter(|(_, detail)| detail.contains("CORRELATED SCALAR SUBQUERY"))
        .count();
    assert_eq!(
        status_correlated, 1,
        "expected exactly 1 correlated scalar subquery in status board plan: {status_plan:?}"
    );
    assert!(
        status_plan
            .iter()
            .any(|(_, detail)| detail.contains("idx_issues_board_status_order")),
        "expected idx_issues_board_status_order in plan: {status_plan:?}"
    );
    assert!(
        !status_plan
            .iter()
            .any(|(parent, detail)| *parent == 0 && detail.contains("TEMP B-TREE FOR ORDER BY")),
        "unexpected outer TEMP B-TREE FOR ORDER BY: {status_plan:?}"
    );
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
