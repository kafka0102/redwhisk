use std::path::Path;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::cross_project_board::{load_issue_board_for_scope_in_data_dir, IssueBoardQuery};
use super::github_issue_mirror::board::list_board_page;
use super::github_issue_mirror::{open_issue, sync_project_issues, FixedForge, RemoteIssueState};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::types::errors::CommandErrorCode;
use crate::types::issue::IssueStatusTotals;

fn open_db(dir: &Path) -> crate::db::connection::Database {
    let db = DatabaseConfig::new(dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db
}

fn seed_github_project(conn: &Connection, project_id: i64, name: &str, mode: &str) {
    conn.execute(
        "INSERT INTO projects (
            id, name, repo_path, created_at, last_opened_at,
            issue_source_mode, issue_create_source, issue_sync_scope, hidden_in_all
         ) VALUES (?1, ?2, ?3, 1, 1, ?4, 'local', 'all', 0)",
        params![project_id, name, format!("/tmp/{name}"), mode],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO project_forge_connections (
            project_id, provider, host_url, repo_path, login, auth_status,
            cli_installed, cli_authenticated, checked_at
         ) VALUES (?1, 'github', 'https://github.com/', 'acme/redwhisk', 'octo', 'ready', 1, 1, 1)",
        params![project_id],
    )
    .expect("forge conn");
}

fn seed_mirror_issue(
    conn: &Connection,
    project_id: i64,
    number: i64,
    local_status: &str,
    remote_state: &str,
    source: &str,
) -> i64 {
    conn.execute(
        "INSERT INTO issues (
            project_id, number, title, description, status, source,
            created_at, updated_at, status_changed_at, del
         ) VALUES (?1, ?2, ?3, '', ?4, ?5, ?6, ?6, ?6, 0)",
        params![
            project_id,
            number,
            format!("Issue {number}"),
            local_status,
            source,
            number * 100
        ],
    )
    .expect("issue");
    let issue_id = conn.last_insert_rowid();
    if source == "remote" {
        conn.execute(
            "INSERT INTO issue_external_refs (
                issue_id, project_id, provider, host, repo, external_id, external_number,
                external_url, remote_state, remote_updated_at, synced_at, sync_status
             ) VALUES (
                ?1, ?2, 'github', 'github.com', 'acme/redwhisk', ?3, ?4,
                ?5, ?6, 10, 10, 'synced'
             )",
            params![
                issue_id,
                project_id,
                format!("GH_{number}"),
                number,
                format!("https://github.com/acme/redwhisk/issues/{number}"),
                remote_state
            ],
        )
        .expect("external ref");
    }
    issue_id
}

#[test]
fn sync_decide_preserves_cancelled_and_completes_planning_and_blocked_on_remote_close() {
    let temp = tempdir().expect("temp");
    let db = open_db(temp.path());
    seed_github_project(&db.connection, 1, "sync-7", "mixed");

    let planning_open = seed_mirror_issue(&db.connection, 1, 1, "planning", "open", "remote");
    let planning_close = seed_mirror_issue(&db.connection, 1, 2, "planning", "open", "remote");
    let blocked_open = seed_mirror_issue(&db.connection, 1, 3, "blocked", "open", "remote");
    let blocked_close = seed_mirror_issue(&db.connection, 1, 4, "blocked", "open", "remote");
    let cancelled_open = seed_mirror_issue(&db.connection, 1, 5, "cancelled", "open", "remote");
    let cancelled_close = seed_mirror_issue(&db.connection, 1, 6, "cancelled", "open", "remote");

    let mut r2 = open_issue(2, "Plan closed");
    r2.state = RemoteIssueState::Closed;
    let mut r4 = open_issue(4, "Blocked closed");
    r4.state = RemoteIssueState::Closed;
    let mut r6 = open_issue(6, "Cancelled closed");
    r6.state = RemoteIssueState::Closed;

    let forge = FixedForge::new(vec![
        open_issue(1, "Plan open"),
        r2,
        open_issue(3, "Blocked open"),
        r4,
        open_issue(5, "Cancelled open"),
        r6,
    ]);
    sync_project_issues(&db.connection, 1, &forge, 9_000).expect("sync");

    let status_of = |id: i64| -> String {
        db.connection
            .query_row(
                "SELECT status FROM issues WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .expect("status")
    };
    let action_count_of = |id: i64| -> i64 {
        db.connection
            .query_row(
                "SELECT COUNT(*) FROM issue_actions WHERE issue_id = ?1",
                params![id],
                |r| r.get(0),
            )
            .expect("actions")
    };

    assert_eq!(status_of(planning_open), "planning");
    assert_eq!(action_count_of(planning_open), 0);
    assert_eq!(status_of(planning_close), "completed");
    assert_eq!(action_count_of(planning_close), 1);

    assert_eq!(status_of(blocked_open), "blocked");
    assert_eq!(action_count_of(blocked_open), 0);
    assert_eq!(status_of(blocked_close), "completed");
    assert_eq!(action_count_of(blocked_close), 1);

    assert_eq!(status_of(cancelled_open), "cancelled");
    assert_eq!(action_count_of(cancelled_open), 0);
    assert_eq!(status_of(cancelled_close), "cancelled");
    assert_eq!(action_count_of(cancelled_close), 0);

    // Verify unknown status is rejected (not silently swallowed as Backlog)
    db.connection
        .execute_batch(
            "PRAGMA ignore_check_constraints = ON;
             INSERT INTO issues (id, project_id, number, title, description, status, source, created_at, updated_at, status_changed_at, del)
             VALUES (99, 1, 99, 'Corrupt', '', 'bogus_stage', 'remote', 1, 1, 1, 0);
             INSERT INTO issue_external_refs (issue_id, project_id, provider, host, repo, external_id, external_number, external_url, remote_state, remote_updated_at, synced_at, sync_status)
             VALUES (99, 1, 'github', 'github.com', 'acme/redwhisk', 'GH_99', 99, 'https://github.com/acme/redwhisk/issues/99', 'open', 10, 10, 'synced');
             PRAGMA ignore_check_constraints = OFF;",
        )
        .expect("seed corrupt status");
    let corrupt_forge = FixedForge::new(vec![open_issue(99, "Corrupt")]);
    let err = sync_project_issues(&db.connection, 1, &corrupt_forge, 9_500)
        .expect_err("unknown status must fail instead of falling back to backlog");
    assert_eq!(err.code, CommandErrorCode::IssuePersistenceFailed);
}

#[test]
fn seven_stage_counts_per_status_slice_and_mixed_board_cover_all_stages() {
    let temp = tempdir().expect("temp");
    let db = open_db(temp.path());
    seed_github_project(&db.connection, 1, "p1", "mixed");
    seed_github_project(&db.connection, 2, "p2", "local");

    let all_stages = [
        "planning",
        "backlog",
        "running",
        "review",
        "blocked",
        "completed",
        "cancelled",
    ];
    for (idx, stage) in all_stages.iter().enumerate() {
        let n = (idx + 1) as i64;
        seed_mirror_issue(&db.connection, 1, n, stage, "open", "remote");
        seed_mirror_issue(&db.connection, 1, n + 20, stage, "open", "local");
        seed_mirror_issue(&db.connection, 2, n, stage, "open", "local");
    }

    let repo = IssueRepository::new(&db.connection);
    assert_eq!(
        repo.count_grouped_by_status(1).expect("counts p1"),
        IssueStatusTotals {
            planning: 2,
            backlog: 2,
            running: 2,
            review: 2,
            blocked: 2,
            completed: 2,
            cancelled: 2,
        }
    );
    let per_status_p1 = repo
        .list_by_project_id_per_status(1, 1)
        .expect("per status p1");
    assert_eq!(per_status_p1.len(), 7);

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let all_board = load_issue_board_for_scope_in_data_dir(
        temp.path(),
        None,
        &pty,
        &registry,
        IssueBoardQuery {
            per_status_limit: Some(2),
            ..IssueBoardQuery::default()
        },
    )
    .expect("cross project board");
    assert_eq!(all_board.issues.len(), 14);
    assert_eq!(
        all_board.status_totals,
        Some(IssueStatusTotals {
            planning: 3,
            backlog: 3,
            running: 3,
            review: 3,
            blocked: 3,
            completed: 3,
            cancelled: 3,
        })
    );

    // Mixed source filter in github_issue_mirror::board::list_board_page
    let remote_only = list_board_page(&db.connection, 1, Some("remote"), None, None, None, Some(1))
        .expect("mixed remote page");
    assert_eq!(remote_only.issues.len(), 7);
    assert_eq!(
        remote_only.status_totals,
        Some(IssueStatusTotals {
            planning: 1,
            backlog: 1,
            running: 1,
            review: 1,
            blocked: 1,
            completed: 1,
            cancelled: 1,
        })
    );
}
