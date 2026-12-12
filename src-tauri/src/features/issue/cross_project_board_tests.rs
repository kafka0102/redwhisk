use std::path::Path;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::cross_project_board::{
    load_issue_board_for_scope_in_data_dir, IssueBoardQuery,
};
use crate::features::issue::github_issue_mirror::IssueBoardListResponse;
use crate::types::errors::CommandErrorCode;
use crate::types::issue::{IssueStatus, IssueStatusTotals};

fn open_migrated_db(data_dir: &Path) -> crate::db::connection::Database {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
}

fn insert_project(connection: &Connection, project_id: i64, name: &str) {
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (?1, ?2, ?3, 1, 1)",
            params![project_id, name, format!("/tmp/{name}")],
        )
        .expect("insert project");
}

fn set_mixed_source_mode(connection: &Connection, project_id: i64) {
    connection
        .execute(
            "UPDATE projects SET issue_source_mode = 'mixed' WHERE id = ?1",
            params![project_id],
        )
        .expect("mixed mode");
}

#[allow(clippy::too_many_arguments)]
fn insert_issue(
    connection: &Connection,
    issue_id: i64,
    project_id: i64,
    status: &str,
    source: &str,
    created_at: i64,
    status_changed_at: i64,
) {
    connection
        .execute(
            "INSERT INTO issues (
                id, project_id, number, title, description, status, source, created_at,
                updated_at, status_changed_at, del
             ) VALUES (?1, ?2, ?1, ?3, '', ?4, ?5, ?6, ?6, ?7, 0)",
            params![
                issue_id,
                project_id,
                format!("Issue {issue_id}"),
                status,
                source,
                created_at,
                status_changed_at,
            ],
        )
        .expect("insert issue");
}

fn load(
    data_dir: &Path,
    project_id: Option<i64>,
    query: IssueBoardQuery<'_>,
) -> Result<IssueBoardListResponse, crate::types::errors::CommandError> {
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    load_issue_board_for_scope_in_data_dir(data_dir, project_id, &pty, &registry, query)
}

fn ids(response: &IssueBoardListResponse) -> Vec<i64> {
    response.issues.iter().map(|item| item.issue.id).collect()
}

#[test]
fn none_aggregates_active_projects_excludes_removed_and_sorts_globally() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    let conn = &database.connection;
    insert_project(conn, 1, "alpha");
    insert_project(conn, 2, "beta");
    insert_project(conn, 3, "removed");
    insert_issue(conn, 11, 1, "backlog", "local", 1, 100);
    insert_issue(conn, 12, 1, "running", "local", 1, 300);
    insert_issue(conn, 21, 2, "backlog", "local", 1, 200);
    insert_issue(conn, 31, 3, "backlog", "local", 1, 999);
    ProjectRepository::new(conn)
        .mark_removed(3)
        .expect("mark removed");

    let response = load(temp.path(), None, IssueBoardQuery::default()).expect("aggregate");

    assert_eq!(ids(&response), vec![12, 21, 11]);
    assert!(response
        .issues
        .iter()
        .all(|item| item.issue.project_id != 3));
}

#[test]
fn some_returns_only_that_project_with_legacy_ordering() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    let conn = &database.connection;
    insert_project(conn, 1, "alpha");
    insert_project(conn, 2, "beta");
    insert_issue(conn, 11, 1, "backlog", "local", 1, 100);
    insert_issue(conn, 12, 1, "backlog", "local", 1, 300);
    insert_issue(conn, 21, 2, "backlog", "local", 1, 200);

    let response = load(temp.path(), Some(1), IssueBoardQuery::default()).expect("single");

    assert_eq!(ids(&response), vec![12, 11]);
    assert!(response.status_totals.is_none());
}

#[test]
fn some_missing_project_reports_project_not_found() {
    let temp = tempdir().expect("tempdir");
    let _database = open_migrated_db(temp.path());

    let error = load(temp.path(), Some(999), IssueBoardQuery::default())
        .expect_err("missing project must fail");

    assert_eq!(error.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn none_without_projects_returns_empty_issues_and_zero_totals() {
    let temp = tempdir().expect("tempdir");
    let _database = open_migrated_db(temp.path());

    for query in [
        IssueBoardQuery::default(),
        IssueBoardQuery {
            per_status_limit: Some(2),
            ..IssueBoardQuery::default()
        },
    ] {
        let response = load(temp.path(), None, query).expect("empty aggregate");
        assert!(response.issues.is_empty());
        assert_eq!(response.status_totals, Some(IssueStatusTotals::default()));
    }
}

fn seed_two_projects_with_backlog_lanes(conn: &Connection) {
    insert_project(conn, 1, "alpha");
    insert_project(conn, 2, "beta");
    // 项目 1 backlog：100 / 90 / 80；项目 2 backlog：95 / 85 / 70。
    insert_issue(conn, 11, 1, "backlog", "local", 1, 100);
    insert_issue(conn, 12, 1, "backlog", "local", 1, 90);
    insert_issue(conn, 13, 1, "backlog", "local", 1, 80);
    insert_issue(conn, 21, 2, "backlog", "local", 1, 95);
    insert_issue(conn, 22, 2, "backlog", "local", 1, 85);
    insert_issue(conn, 23, 2, "backlog", "local", 1, 70);
    insert_issue(conn, 14, 1, "running", "local", 1, 50);
    insert_issue(conn, 24, 2, "running", "local", 1, 60);
    insert_issue(conn, 15, 1, "completed", "local", 1, 10);
}

#[test]
fn per_status_limit_truncates_each_lane_globally_and_sums_totals() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    seed_two_projects_with_backlog_lanes(&database.connection);

    let response = load(
        temp.path(),
        None,
        IssueBoardQuery {
            per_status_limit: Some(2),
            ..IssueBoardQuery::default()
        },
    )
    .expect("per status");

    // backlog 全局前 2：11(100)、21(95)；running 仅 2 条；completed 仅 1 条。
    assert_eq!(ids(&response), vec![11, 21, 24, 14, 15]);
    assert_eq!(
        response.status_totals,
        Some(IssueStatusTotals {
            planning: 0,
            backlog: 6,
            running: 2,
            review: 0,
            blocked: 0,
            completed: 1,
            cancelled: 0,
        })
    );
}

#[test]
fn status_limit_offset_slices_the_merged_lane() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    seed_two_projects_with_backlog_lanes(&database.connection);

    let response = load(
        temp.path(),
        None,
        IssueBoardQuery {
            status: Some(IssueStatus::Backlog),
            limit: Some(2),
            offset: Some(1),
            ..IssueBoardQuery::default()
        },
    )
    .expect("page");

    // 合并排序 11(100) 21(95) 12(90) 22(85) 13(80) 23(70)，切 [1, 3)。
    assert_eq!(ids(&response), vec![21, 12]);
}

#[test]
fn status_limit_offset_fetches_enough_rows_from_each_project() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    seed_two_projects_with_backlog_lanes(&database.connection);

    let response = load(
        temp.path(),
        None,
        IssueBoardQuery {
            status: Some(IssueStatus::Backlog),
            limit: Some(2),
            offset: Some(3),
            ..IssueBoardQuery::default()
        },
    )
    .expect("deep page");

    // 合并排序第 4、5 条（85、80）：每个项目至少要取到 offset+limit 条才不会丢行。
    assert_eq!(ids(&response), vec![22, 13]);
}

#[test]
fn status_offset_without_limit_skips_in_merged_lane() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    seed_two_projects_with_backlog_lanes(&database.connection);

    let response = load(
        temp.path(),
        None,
        IssueBoardQuery {
            status: Some(IssueStatus::Backlog),
            offset: Some(4),
            ..IssueBoardQuery::default()
        },
    )
    .expect("offset only");

    assert_eq!(ids(&response), vec![13, 23]);
}

#[test]
fn ties_order_by_project_id_ascending_then_issue_id_descending() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    let conn = &database.connection;
    insert_project(conn, 1, "alpha");
    insert_project(conn, 2, "beta");
    // 时间戳完全相同：纯 id DESC 会得到 6、5、4。
    insert_issue(conn, 4, 1, "backlog", "local", 7, 70);
    insert_issue(conn, 5, 1, "backlog", "local", 7, 70);
    insert_issue(conn, 6, 2, "backlog", "local", 7, 70);

    let response = load(temp.path(), None, IssueBoardQuery::default()).expect("ties");

    assert_eq!(ids(&response), vec![5, 4, 6]);
}

#[test]
fn ties_on_status_changed_at_order_by_created_at_descending_before_project_id() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    let conn = &database.connection;
    insert_project(conn, 1, "alpha");
    insert_project(conn, 2, "beta");
    // status_changed_at 相同：较新的 created_at 属于 project_id 更大的项目，仍应排在前面。
    insert_issue(conn, 11, 1, "backlog", "local", 5, 70);
    insert_issue(conn, 21, 2, "backlog", "local", 9, 70);

    let response = load(temp.path(), None, IssueBoardQuery::default()).expect("created_at ties");

    assert_eq!(ids(&response), vec![21, 11]);
}

#[test]
fn status_totals_stay_none_without_per_status_limit() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    seed_two_projects_with_backlog_lanes(&database.connection);

    for query in [
        IssueBoardQuery::default(),
        IssueBoardQuery {
            status: Some(IssueStatus::Backlog),
            limit: Some(2),
            ..IssueBoardQuery::default()
        },
    ] {
        let response = load(temp.path(), None, query).expect("aggregate without totals");
        assert!(!response.issues.is_empty());
        assert!(response.status_totals.is_none());
    }
}

#[test]
fn source_filter_is_passed_to_every_project() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    let conn = &database.connection;
    insert_project(conn, 1, "alpha");
    insert_project(conn, 2, "beta");
    set_mixed_source_mode(conn, 1);
    set_mixed_source_mode(conn, 2);
    insert_issue(conn, 11, 1, "backlog", "local", 1, 100);
    insert_issue(conn, 12, 1, "backlog", "remote", 1, 90);
    insert_issue(conn, 21, 2, "backlog", "local", 1, 80);
    insert_issue(conn, 22, 2, "backlog", "remote", 1, 70);

    let local = load(
        temp.path(),
        None,
        IssueBoardQuery {
            source_filter: Some("local"),
            per_status_limit: Some(5),
            ..IssueBoardQuery::default()
        },
    )
    .expect("local filter");

    assert_eq!(ids(&local), vec![11, 21]);
    assert!(local.issues.iter().all(|item| item.source == "local"));
    assert_eq!(local.status_totals.map(|totals| totals.backlog), Some(2));

    let all = load(temp.path(), None, IssueBoardQuery::default()).expect("all");
    assert_eq!(ids(&all), vec![11, 12, 21, 22]);
}

#[test]
fn none_reconciles_unrecoverable_running_sessions_for_every_project() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    let conn = &database.connection;
    insert_project(conn, 1, "alpha");
    insert_project(conn, 2, "beta");
    for (profile_id, project_id) in [(101_i64, 1_i64), (102, 2)] {
        conn.execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               ?1, 'Codex', 'codex', 'codex', 'project', ?2, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            params![profile_id, project_id],
        )
        .expect("insert profile");
    }
    for (session_id, project_id, profile_id) in [(11_i64, 1_i64, 101_i64), (21, 2, 102)] {
        conn.execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, title_source, agent_profile_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               log_path, display_mode, list_inserted_at, last_active_at, started_at, del
             ) VALUES (
               ?1, ?2, 1, NULL, 'Session', 'user', ?3,
               'running', 'none', '/tmp/repo', 'codex', '',
               '/tmp/session.jsonl', 'json', 1, 1, 1, 0
             )",
            params![session_id, project_id, profile_id],
        )
        .expect("insert session");
    }

    load(temp.path(), None, IssueBoardQuery::default()).expect("aggregate");

    let statuses: Vec<String> = conn
        .prepare("SELECT status FROM agent_sessions ORDER BY id")
        .expect("prepare")
        .query_map([], |row| row.get(0))
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("collect");
    assert_eq!(statuses, vec!["stopped", "stopped"]);
}

#[test]
fn none_excludes_hidden_projects_from_issues_and_totals_and_some_keeps_hidden_project() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    let conn = &database.connection;
    insert_project(conn, 1, "visible");
    insert_project(conn, 2, "hidden");
    insert_issue(conn, 11, 1, "backlog", "local", 1, 100);
    insert_issue(conn, 12, 1, "running", "local", 1, 200);
    insert_issue(conn, 21, 2, "backlog", "local", 1, 300);
    insert_issue(conn, 22, 2, "backlog", "local", 1, 400);
    insert_issue(conn, 23, 2, "review", "local", 1, 500);
    ProjectRepository::new(conn)
        .set_hidden_in_all(2, true)
        .expect("hide project 2");

    let partial = load(
        temp.path(),
        None,
        IssueBoardQuery {
            per_status_limit: Some(5),
            ..IssueBoardQuery::default()
        },
    )
    .expect("partial hidden aggregate");
    assert_eq!(ids(&partial), vec![11, 12]);
    assert_eq!(
        partial.status_totals,
        Some(IssueStatusTotals {
            planning: 0,
            backlog: 1,
            running: 1,
            review: 0,
            blocked: 0,
            completed: 0,
            cancelled: 0,
        })
    );

    let single_hidden =
        load(temp.path(), Some(2), IssueBoardQuery::default()).expect("single hidden");
    assert_eq!(ids(&single_hidden), vec![23, 22, 21]);

    ProjectRepository::new(conn)
        .set_hidden_in_all(1, true)
        .expect("hide project 1");
    let all_hidden = load(
        temp.path(),
        None,
        IssueBoardQuery {
            per_status_limit: Some(5),
            ..IssueBoardQuery::default()
        },
    )
    .expect("all hidden aggregate");
    assert!(all_hidden.issues.is_empty());
    assert_eq!(all_hidden.status_totals, Some(IssueStatusTotals::default()));
}
