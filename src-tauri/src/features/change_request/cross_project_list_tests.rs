use rusqlite::{params, Connection};

use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::change_request::cross_project_list::list_change_requests_for_scope;
use crate::types::change_request::ChangeRequestListResponse;
use crate::types::errors::CommandErrorCode;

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

fn insert_project(connection: &Connection, project_id: i64, repo: &str) {
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (?1, ?2, ?3, 1, 1)",
            params![
                project_id,
                format!("Project {project_id}"),
                format!("/tmp/{repo}")
            ],
        )
        .expect("project");
}

fn set_sync(connection: &Connection, project_id: i64, synced_at: Option<i64>, error: Option<&str>) {
    connection
        .execute(
            "UPDATE projects
             SET last_change_request_synced_at = ?2, last_change_request_sync_error = ?3
             WHERE id = ?1",
            params![project_id, synced_at, error],
        )
        .expect("sync status");
}

fn insert_change_request(
    connection: &Connection,
    project_id: i64,
    repo: &str,
    number: i64,
    state: &str,
    remote_updated_at: i64,
) -> i64 {
    connection
        .execute(
            "INSERT INTO change_requests (
                project_id, provider, host, repo, external_id, number, url, title,
                state, author_login, source_branch, target_branch, review_decision,
                requested_reviewers_json, checks_ok, checks_failed, checks_pending,
                remote_updated_at, synced_at
             ) VALUES (
                ?1, 'github', 'github.com', ?2, ?2 || '#' || ?3, ?3,
                'https://github.com/' || ?2 || '/pull/' || ?3, 'Change',
                ?4, 'lin', 'feat/x', 'main', 'none',
                '[]', 0, 0, 0, ?5, ?5
             )",
            params![project_id, repo, number, state, remote_updated_at],
        )
        .expect("change request");
    connection.last_insert_rowid()
}

fn insert_pull_request_ref(connection: &Connection, project_id: i64, number: i64, url: &str) {
    connection
        .execute(
            "INSERT INTO issues (
                id, project_id, number, title, description, status, source, created_at,
                updated_at, status_changed_at, del
             ) VALUES (?2, ?1, 1, 'issue', '', 'backlog', 'local', 10, 20, 20, 0)",
            params![project_id, number],
        )
        .expect("issue");
    connection
        .execute(
            "INSERT INTO issue_pull_requests (issue_id, url, created_at) VALUES (?1, ?2, 1)",
            params![number, url],
        )
        .expect("pull request");
}

fn keys(response: &ChangeRequestListResponse) -> Vec<(i64, i64)> {
    response
        .rows
        .iter()
        .map(|row| (row.project_id, row.number))
        .collect()
}

#[test]
fn none_aggregates_active_projects_and_excludes_removed() {
    let conn = open_memory();
    insert_project(&conn, 1, "one");
    insert_project(&conn, 2, "two");
    insert_project(&conn, 3, "three");
    insert_change_request(&conn, 1, "acme/one", 1, "open", 100);
    insert_change_request(&conn, 2, "acme/two", 2, "open", 200);
    insert_change_request(&conn, 3, "acme/three", 3, "open", 999);
    ProjectRepository::new(&conn)
        .mark_removed(3)
        .expect("mark removed");

    let response = list_change_requests_for_scope(&conn, None, "open", "").expect("aggregate");

    assert_eq!(keys(&response), vec![(2, 2), (1, 1)]);
    assert_eq!(response.tab_count, 2);
}

#[test]
fn none_sorts_rows_by_updated_desc_number_desc_then_project_asc() {
    let conn = open_memory();
    insert_project(&conn, 1, "one");
    insert_project(&conn, 2, "two");
    insert_change_request(&conn, 1, "acme/one", 7, "open", 300);
    insert_change_request(&conn, 2, "acme/two", 7, "open", 300);
    insert_change_request(&conn, 2, "acme/two", 9, "open", 200);
    insert_change_request(&conn, 1, "acme/one", 3, "open", 200);
    insert_change_request(&conn, 1, "acme/one", 5, "open", 100);

    let response = list_change_requests_for_scope(&conn, None, "open", "").expect("sorted");

    assert_eq!(
        keys(&response),
        vec![(1, 7), (2, 7), (2, 9), (1, 3), (1, 5)]
    );
}

#[test]
fn none_sums_tab_count_and_filter_counts_and_applies_filter_to_rows() {
    let conn = open_memory();
    insert_project(&conn, 1, "one");
    insert_project(&conn, 2, "two");
    insert_change_request(&conn, 1, "acme/one", 1, "open", 100);
    insert_change_request(&conn, 1, "acme/one", 2, "draft", 90);
    insert_change_request(&conn, 1, "acme/one", 3, "merged", 80);
    insert_change_request(&conn, 2, "acme/two", 4, "open", 70);
    insert_change_request(&conn, 2, "acme/two", 5, "closed", 60);
    insert_change_request(&conn, 2, "acme/two", 6, "merged", 50);

    let open = list_change_requests_for_scope(&conn, None, "", "").expect("open");
    assert_eq!(open.tab_count, 6);
    assert_eq!(open.counts.open, 3);
    assert_eq!(open.counts.closed, 3);
    assert_eq!(keys(&open), vec![(1, 1), (1, 2), (2, 4)]);

    let closed = list_change_requests_for_scope(&conn, None, "closed", "").expect("closed");
    assert_eq!(closed.tab_count, 6);
    assert_eq!(closed.counts.open, 3);
    assert_eq!(closed.counts.closed, 3);
    assert_eq!(keys(&closed), vec![(1, 3), (2, 5), (2, 6)]);
}

#[test]
fn none_concatenates_pull_request_refs_in_project_order() {
    let conn = open_memory();
    insert_project(&conn, 1, "one");
    insert_project(&conn, 2, "two");
    // 项目 1 的 URL 字典序在项目 2 之后：拼接结果应保持项目顺序而非全局重排。
    insert_change_request(&conn, 1, "zeta/app", 1, "open", 100);
    insert_change_request(&conn, 2, "alpha/app", 2, "open", 200);
    insert_pull_request_ref(&conn, 1, 11, "https://github.com/zeta/app/pull/1");
    insert_pull_request_ref(&conn, 2, 22, "https://github.com/alpha/app/pull/2");

    let response = list_change_requests_for_scope(&conn, None, "open", "").expect("refs");

    let urls: Vec<&str> = response
        .pull_request_refs
        .iter()
        .map(|item| item.url.as_str())
        .collect();
    assert_eq!(
        urls,
        vec![
            "https://github.com/zeta/app/pull/1",
            "https://github.com/alpha/app/pull/2"
        ]
    );
    assert!(response
        .pull_request_refs
        .iter()
        .all(|item| item.change_request_id.is_some()));
}

#[test]
fn none_takes_max_last_synced_at_and_first_non_empty_sync_error() {
    let conn = open_memory();
    insert_project(&conn, 1, "one");
    insert_project(&conn, 2, "two");
    insert_project(&conn, 3, "three");
    insert_project(&conn, 4, "four");
    set_sync(&conn, 1, Some(50), None);
    set_sync(&conn, 2, Some(90), Some("err2"));
    set_sync(&conn, 3, Some(70), Some("err3"));
    set_sync(&conn, 4, Some(999), Some("removed-error"));
    ProjectRepository::new(&conn)
        .mark_removed(4)
        .expect("mark removed");

    let response = list_change_requests_for_scope(&conn, None, "open", "").expect("sync");

    assert_eq!(response.last_synced_at, Some(90));
    assert_eq!(response.sync_error.as_deref(), Some("err2"));
}

#[test]
fn none_skips_empty_sync_error_and_takes_next_non_empty() {
    let conn = open_memory();
    insert_project(&conn, 1, "one");
    insert_project(&conn, 2, "two");
    set_sync(&conn, 1, Some(10), Some(""));
    set_sync(&conn, 2, Some(20), Some("err2"));

    let response = list_change_requests_for_scope(&conn, None, "open", "").expect("sync");

    assert_eq!(response.sync_error.as_deref(), Some("err2"));
}

#[test]
fn none_keeps_sync_fields_empty_when_no_project_has_them() {
    let conn = open_memory();
    insert_project(&conn, 1, "one");
    insert_project(&conn, 2, "two");

    let response = list_change_requests_for_scope(&conn, None, "open", "").expect("empty sync");

    assert_eq!(response.last_synced_at, None);
    assert_eq!(response.sync_error, None);
}

#[test]
fn invalid_filter_reports_error_even_without_projects() {
    let conn = open_memory();
    let without_projects = list_change_requests_for_scope(&conn, None, "review_requested", "")
        .expect_err("invalid filter");
    assert_eq!(
        without_projects.code,
        CommandErrorCode::ProjectValidationFailed
    );
    assert_eq!(
        without_projects.reason.as_deref(),
        Some("changeRequestFilterInvalid")
    );

    insert_project(&conn, 1, "one");
    let with_projects =
        list_change_requests_for_scope(&conn, None, "bogus", "").expect_err("invalid filter");
    assert_eq!(
        with_projects.reason.as_deref(),
        Some("changeRequestFilterInvalid")
    );
}

#[test]
fn none_without_projects_returns_empty_response() {
    let conn = open_memory();

    let response = list_change_requests_for_scope(&conn, None, "open", "").expect("empty");

    assert!(response.rows.is_empty());
    assert_eq!(response.tab_count, 0);
    assert_eq!(response.counts.open, 0);
    assert_eq!(response.counts.closed, 0);
    assert!(response.pull_request_refs.is_empty());
}

#[test]
fn some_returns_single_project_rows_with_project_id() {
    let conn = open_memory();
    insert_project(&conn, 1, "one");
    insert_project(&conn, 2, "two");
    insert_change_request(&conn, 1, "acme/one", 1, "open", 100);
    insert_change_request(&conn, 1, "acme/one", 2, "closed", 90);
    insert_change_request(&conn, 2, "acme/two", 3, "open", 200);
    set_sync(&conn, 1, Some(10), Some("err1"));

    let response = list_change_requests_for_scope(&conn, Some(1), "open", "").expect("single");

    assert_eq!(keys(&response), vec![(1, 1)]);
    assert_eq!(response.tab_count, 2);
    assert_eq!(response.counts.open, 1);
    assert_eq!(response.counts.closed, 1);
    assert_eq!(response.last_synced_at, Some(10));
    assert_eq!(response.sync_error.as_deref(), Some("err1"));
}

#[test]
fn some_missing_project_reports_project_not_found() {
    let conn = open_memory();

    let error =
        list_change_requests_for_scope(&conn, Some(999), "open", "").expect_err("missing project");

    assert_eq!(error.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn none_excludes_hidden_projects_from_rows_counts_refs_and_sync_state_while_some_keeps_hidden() {
    let conn = open_memory();
    insert_project(&conn, 1, "one");
    insert_project(&conn, 2, "two");
    insert_change_request(&conn, 1, "acme/one", 1, "open", 100);
    insert_change_request(&conn, 2, "acme/two", 2, "open", 200);
    insert_change_request(&conn, 2, "acme/two", 3, "closed", 150);
    insert_pull_request_ref(&conn, 1, 11, "https://github.com/acme/one/pull/1");
    insert_pull_request_ref(&conn, 2, 22, "https://github.com/acme/two/pull/2");
    set_sync(&conn, 1, Some(50), None);
    set_sync(&conn, 2, Some(999), Some("hidden-err"));
    ProjectRepository::new(&conn)
        .set_hidden_in_all(2, true)
        .expect("hide project 2");

    let partial = list_change_requests_for_scope(&conn, None, "open", "").expect("partial hidden");
    assert_eq!(keys(&partial), vec![(1, 1)]);
    assert_eq!(partial.tab_count, 1);
    assert_eq!(partial.counts.open, 1);
    assert_eq!(partial.counts.closed, 0);
    assert_eq!(partial.pull_request_refs.len(), 1);
    assert_eq!(
        partial.pull_request_refs[0].url,
        "https://github.com/acme/one/pull/1"
    );
    assert_eq!(partial.last_synced_at, Some(50));
    assert_eq!(partial.sync_error, None);

    let single_hidden =
        list_change_requests_for_scope(&conn, Some(2), "open", "").expect("single hidden");
    assert_eq!(keys(&single_hidden), vec![(2, 2)]);
    assert_eq!(single_hidden.tab_count, 2);
    assert_eq!(single_hidden.counts.open, 1);
    assert_eq!(single_hidden.counts.closed, 1);
    assert_eq!(single_hidden.last_synced_at, Some(999));
    assert_eq!(single_hidden.sync_error.as_deref(), Some("hidden-err"));

    ProjectRepository::new(&conn)
        .set_hidden_in_all(1, true)
        .expect("hide project 1");
    let all_hidden = list_change_requests_for_scope(&conn, None, "open", "").expect("all hidden");
    assert!(all_hidden.rows.is_empty());
    assert_eq!(all_hidden.tab_count, 0);
    assert_eq!(all_hidden.counts.open, 0);
    assert_eq!(all_hidden.counts.closed, 0);
    assert!(all_hidden.pull_request_refs.is_empty());
}
