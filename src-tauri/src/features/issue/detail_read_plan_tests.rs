use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;

fn open_memory() -> Connection {
    let connection = Connection::open_in_memory().expect("memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("migrate");
    connection
}

fn insert_project(connection: &Connection, name: &str, repo_path: &str) -> i64 {
    connection
        .execute(
            "INSERT INTO projects (name, repo_path, created_at, last_opened_at)
             VALUES (?1, ?2, 1, 1)",
            params![name, repo_path],
        )
        .expect("project");
    connection.last_insert_rowid()
}

fn insert_issue(connection: &Connection, project_id: i64) -> i64 {
    connection
        .execute(
            "INSERT INTO issues (
                project_id, number, title, description, status, source, created_at, updated_at,
                status_changed_at, del
             ) VALUES (?1, 12, 'flow', 'body', 'backlog', 'remote', 10, 20, 20, 0)",
            params![project_id],
        )
        .expect("issue");
    connection.last_insert_rowid()
}

fn insert_change_request(connection: &Connection, project_id: i64, number: i64) -> i64 {
    connection
        .execute(
            "INSERT INTO change_requests (
                project_id, provider, host, repo, external_id, number, url, title,
                state, author_login, source_branch, target_branch, review_decision,
                requested_reviewers_json, checks_ok, checks_failed, checks_pending,
                remote_updated_at, synced_at
             ) VALUES (
                ?1, 'github', 'github.com', 'acme/redwhisk', ?2, ?2,
                'https://github.com/acme/redwhisk/pull/' || ?2, 'Change',
                'open', 'lin', 'feat/a', 'main', 'none', '[]', 1, 0, 0, 40, 40
             )",
            params![project_id, number],
        )
        .expect("change request");
    connection.last_insert_rowid()
}

#[test]
fn linked_change_requests_sql_plan_avoids_temp_btree_and_scan() {
    let connection = open_memory();
    let explain_sql = format!("EXPLAIN QUERY PLAN {}", super::LINKED_CHANGE_REQUESTS_SQL);
    let mut statement = connection.prepare(&explain_sql).expect("prepare explain");
    let details = statement
        .query_map(params![1_i64, 1_i64], |row| row.get::<_, String>(3))
        .expect("query explain")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect explain");
    let joined = details.join(" | ");

    assert!(
        joined.contains("idx_change_request_issue_links_issue_id"),
        "expected idx_change_request_issue_links_issue_id in plan, got: {joined}"
    );
    assert!(
        !joined.contains("TEMP B-TREE"),
        "expected no TEMP B-TREE in plan, got: {joined}"
    );
    assert!(
        !joined.contains("SCAN "),
        "expected no table/index SCAN in plan, got: {joined}"
    );
}

#[test]
fn load_linked_change_requests_sorts_by_created_at_then_change_request_id() {
    let connection = open_memory();
    let project_id = insert_project(&connection, "App", "/tmp/app");
    let other_project_id = insert_project(&connection, "Other", "/tmp/other");
    let issue_id = insert_issue(&connection, project_id);

    let cr_10 = insert_change_request(&connection, project_id, 10);
    let cr_20 = insert_change_request(&connection, project_id, 20);
    let cr_30 = insert_change_request(&connection, project_id, 30);
    let cr_other = insert_change_request(&connection, other_project_id, 5);
    assert!(cr_10 < cr_20 && cr_20 < cr_30);

    connection
        .execute(
            "INSERT INTO change_request_issue_links (
                change_request_id, issue_id, link_kind, created_at
             ) VALUES
               (?1, ?5, 'manual', 200),
               (?2, ?5, 'closing', 200),
               (?3, ?5, 'manual', 100),
               (?4, ?5, 'manual', 50)",
            params![cr_20, cr_10, cr_30, cr_other, issue_id],
        )
        .expect("insert links");

    let linked = super::load_linked_change_requests(&connection, project_id, issue_id)
        .expect("load linked change requests");
    let numbers: Vec<Option<i64>> = linked.iter().map(|item| item.number).collect();
    assert_eq!(numbers, vec![Some(30), Some(10), Some(20)]);
}
