use std::path::Path;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::features::issue::cross_project_board::{
    load_issue_board_for_scope_in_data_dir, IssueBoardQuery,
};
use crate::features::issue::github_issue_mirror::{
    open_issue, sync_project_issues, FixedForge, RemoteIssueState,
};
use crate::features::issue::remote_create::create_in_data_dir_with_forge;
use crate::types::issue::{CreateIssueInput, IssueStatus};

fn open_migrated_db(data_dir: &Path) -> crate::db::connection::Database {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
}

fn setup_github_project(
    connection: &Connection,
    project_id: i64,
    name: &str,
    mode: &str,
    scope: &str,
) {
    connection
        .execute(
            "INSERT INTO projects (
                id, name, repo_path, created_at, last_opened_at,
                issue_source_mode, issue_create_source, issue_sync_scope, hidden_in_all
             ) VALUES (?1, ?2, ?3, 1, 1, ?4, 'remote', ?5, 0)",
            params![project_id, name, format!("/tmp/{name}"), mode, scope],
        )
        .expect("insert github project");
    connection
        .execute(
            "INSERT INTO project_forge_connections (
                project_id, provider, host_url, repo_path, login, auth_status,
                cli_installed, cli_authenticated, checked_at
             ) VALUES (?1, 'github', 'https://github.com/', 'acme/redwhisk', 'octocat', 'ready', 1, 1, 1)",
            params![project_id],
        )
        .expect("insert forge connection");
}

#[test]
fn remote_created_issue_stays_first_in_all_board_after_syncing_older_backlog() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    setup_github_project(&database.connection, 1, "alpha", "mixed", "all_open");
    setup_github_project(&database.connection, 2, "beta", "local", "all_open");

    let mut created_remote = open_issue(101, "Newly created GitHub Issue");
    created_remote.updated_at = 2_000_000;
    let create_forge = FixedForge::new(Vec::new()).with_created(created_remote);
    let created = create_in_data_dir_with_forge(
        temp.path(),
        CreateIssueInput {
            project_id: 1,
            title: "Newly created GitHub Issue".to_string(),
            description: "created from RedWhisk".to_string(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: None,
        },
        &create_forge,
    )
    .expect("remote create succeeds");

    let older_issues = (1..=25)
        .map(|number| {
            let mut issue = open_issue(number, &format!("Historical remote #{number}"));
            issue.updated_at = 1_000_000 + number;
            issue
        })
        .collect();
    let sync_forge = FixedForge::new(older_issues);
    sync_project_issues(
        &database.connection,
        1,
        &sync_forge,
        created.status_changed_at + 10_000,
    )
    .expect("sync older issues");

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let response = load_issue_board_for_scope_in_data_dir(
        temp.path(),
        None,
        &pty,
        &registry,
        IssueBoardQuery {
            per_status_limit: Some(20),
            ..IssueBoardQuery::default()
        },
    )
    .expect("load all board");

    let backlog: Vec<_> = response
        .issues
        .iter()
        .filter(|record| record.issue.status == IssueStatus::Backlog)
        .collect();
    assert_eq!(backlog.len(), 20);
    assert_eq!(
        backlog[0].issue.id, created.id,
        "newly created remote issue must stay at the top of Backlog instead of being pushed out"
    );
    assert_eq!(backlog[0].source, "remote");
    assert_eq!(backlog[0].provider.as_deref(), Some("github"));
    assert_eq!(backlog[0].external_number, Some(101));
    assert_eq!(backlog[1].external_number, Some(25));
    assert_eq!(backlog[1].issue.status_changed_at, 1_000_025);
}

#[test]
fn sync_insert_new_uses_remote_updated_at_and_falls_back_to_now_ms() {
    let temp = tempdir().expect("tempdir");
    let database = open_migrated_db(temp.path());
    setup_github_project(&database.connection, 1, "alpha", "mixed", "all");

    let mut open_positive = open_issue(10, "Open with updated_at");
    open_positive.updated_at = 1_500_000;

    let mut closed_positive = open_issue(11, "Closed with updated_at");
    closed_positive.state = RemoteIssueState::Closed;
    closed_positive.updated_at = 1_600_000;

    let mut open_zero = open_issue(12, "Open without updated_at");
    open_zero.updated_at = 0;

    let mut closed_zero = open_issue(13, "Closed without updated_at");
    closed_zero.state = RemoteIssueState::Closed;
    closed_zero.updated_at = 0;

    let mut open_negative = open_issue(14, "Open with negative updated_at");
    open_negative.updated_at = -1;

    let forge = FixedForge::new(vec![
        open_positive,
        closed_positive,
        open_zero,
        closed_zero,
        open_negative,
    ]);
    let now_ms = 9_876_543;
    sync_project_issues(&database.connection, 1, &forge, now_ms).expect("sync");

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let board = load_issue_board_for_scope_in_data_dir(
        temp.path(),
        Some(1),
        &pty,
        &registry,
        IssueBoardQuery::default(),
    )
    .expect("load project board");

    let by_number = |number: i64| {
        board
            .issues
            .iter()
            .find(|record| record.external_number == Some(number))
            .expect("synced issue present")
    };

    let r10 = by_number(10);
    assert_eq!(r10.issue.status, IssueStatus::Backlog);
    assert_eq!(r10.issue.created_at, 1_500_000);
    assert_eq!(r10.issue.updated_at, 1_500_000);
    assert_eq!(r10.issue.status_changed_at, 1_500_000);

    let r11 = by_number(11);
    assert_eq!(r11.issue.status, IssueStatus::Completed);
    assert_eq!(r11.issue.created_at, 1_600_000);
    assert_eq!(r11.issue.updated_at, 1_600_000);
    assert_eq!(r11.issue.status_changed_at, 1_600_000);

    let r12 = by_number(12);
    assert_eq!(r12.issue.status, IssueStatus::Backlog);
    assert_eq!(r12.issue.created_at, now_ms);
    assert_eq!(r12.issue.updated_at, now_ms);
    assert_eq!(r12.issue.status_changed_at, now_ms);

    let r13 = by_number(13);
    assert_eq!(r13.issue.status, IssueStatus::Completed);
    assert_eq!(r13.issue.created_at, now_ms);
    assert_eq!(r13.issue.updated_at, now_ms);
    assert_eq!(r13.issue.status_changed_at, now_ms);

    let r14 = by_number(14);
    assert_eq!(r14.issue.status, IssueStatus::Backlog);
    assert_eq!(r14.issue.created_at, now_ms);
    assert_eq!(r14.issue.updated_at, now_ms);
    assert_eq!(r14.issue.status_changed_at, now_ms);
}
