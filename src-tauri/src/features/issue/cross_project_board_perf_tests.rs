use std::path::Path;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::{pool_stats_for_dir, reset_pool_stats_for_dir, DatabaseConfig};
use crate::features::issue::cross_project_board::{
    load_issue_board_for_scope_in_data_dir, IssueBoardQuery,
};
use crate::features::issue::github_issue_mirror::board::{
    latest_pull_request_urls, list_board_page,
};
use crate::features::issue::github_issue_mirror::{load_issue_board, IssueBoardListResponse};
use crate::local_data_service::LocalDataService;
use crate::types::issue::IssueStatus;

fn open_db(dir: &Path) -> crate::db::connection::Database {
    DatabaseConfig::new(dir).open().expect("open db")
}

fn setup_board_dir(
    projects: &[(i64, &str, &str)],
    issues: &[(i64, i64, &str, &str, i64, i64, &str)],
) -> tempfile::TempDir {
    let temp = tempdir().expect("create tempdir");
    LocalDataService::new()
        .initialize(temp.path())
        .expect("initialize local data service");
    let db = open_db(temp.path());
    for &(id, name, mode) in projects {
        db.connection
            .execute(
                "INSERT INTO projects (
                    id, name, repo_path, created_at, last_opened_at,
                    issue_source_mode, issue_create_source, issue_sync_scope, hidden_in_all
                 ) VALUES (?1, ?2, ?3, 1, 1, ?4, 'local', 'all_open', 0)",
                params![id, name, format!("/tmp/{name}-{id}"), mode],
            )
            .expect("insert project");
    }
    for &(id, pid, status, source, ts, del, labels) in issues {
        db.connection
            .execute(
                "INSERT INTO issues (
                    id, project_id, number, title, description, status, source,
                    label_ids, status_changed_at, created_at, updated_at, del
                 ) VALUES (?1, ?2, ?1, ?3, '', ?4, ?5, ?6, ?7, ?7, ?7, ?8)",
                params![
                    id,
                    pid,
                    format!("Issue {id}"),
                    status,
                    source,
                    labels,
                    ts,
                    del
                ],
            )
            .expect("insert issue");
    }
    temp
}

fn ids(board: &IssueBoardListResponse) -> Vec<i64> {
    board.issues.iter().map(|record| record.issue.id).collect()
}

fn bq<'a>(
    source_filter: Option<&'a str>,
    status: Option<IssueStatus>,
    limit: Option<i64>,
    offset: Option<i64>,
    per_status_limit: Option<i64>,
) -> IssueBoardQuery<'a> {
    IssueBoardQuery {
        source_filter,
        status,
        limit,
        offset,
        per_status_limit,
    }
}

fn assert_board(
    dir: &Path,
    pid: i64,
    q: IssueBoardQuery<'_>,
    expected: &[i64],
) -> IssueBoardListResponse {
    let board = load_issue_board(
        dir,
        pid,
        q.source_filter,
        q.status,
        q.limit,
        q.offset,
        q.per_status_limit,
    )
    .expect("load_issue_board");
    assert_eq!(ids(&board), expected);
    board
}

fn assert_page(
    conn: &Connection,
    pid: i64,
    q: IssueBoardQuery<'_>,
    expected: &[i64],
) -> IssueBoardListResponse {
    let board = list_board_page(
        conn,
        pid,
        q.source_filter,
        q.status,
        q.limit,
        q.offset,
        q.per_status_limit,
    )
    .expect("list_board_page");
    assert_eq!(ids(&board), expected);
    board
}

fn load_scope(dir: &Path, pid: Option<i64>, q: IssueBoardQuery<'_>) -> IssueBoardListResponse {
    let (pty, reg) = (PtySessionManager::new(), AgentSessionRegistry::new());
    load_issue_board_for_scope_in_data_dir(dir, pid, &pty, &reg, q).expect("load scope")
}

#[test]
fn cross_project_board_acquires_single_connection_across_five_active_projects() {
    let projects: Vec<_> = (1..=5).map(|id| (id, "proj", "local")).collect();
    let issues: Vec<_> = (1..=5)
        .flat_map(|pid| {
            [
                (pid * 10 + 1, pid, "running", "local", 100 + pid, 0, "[]"),
                (pid * 10 + 2, pid, "backlog", "local", 50 + pid, 0, "[]"),
            ]
        })
        .collect();
    let temp = setup_board_dir(&projects, &issues);
    open_db(temp.path())
        .connection
        .execute_batch(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope)
             VALUES (1, 'Codex', 'codex', 'codex', 'global');
             INSERT INTO agent_sessions (
                id, project_id, issue_id, agent_profile_id, status, attention,
                working_dir, command_snapshot, prompt_snapshot, log_path,
                last_active_at, started_at, number, del, session_kind
             ) VALUES (1, 1, 11, 1, 'closed', 'none', '/tmp/p1', 'codex', '', '/tmp/s1.log', 10, 10, 1, 0, 'single_execution');",
        )
        .expect("insert profile and session");

    reset_pool_stats_for_dir(temp.path());
    let board = load_scope(temp.path(), None, bq(None, None, None, None, Some(10)));
    let stats = pool_stats_for_dir(temp.path());
    assert_eq!(stats.cold_opens + stats.pool_hits, 1, "N=5: {stats:?}");
    assert_eq!(board.issues.len(), 10);
    let totals = board.status_totals.expect("status totals");
    assert_eq!((totals.running, totals.backlog), (5, 5));

    reset_pool_stats_for_dir(temp.path());
    let single = load_scope(temp.path(), Some(1), IssueBoardQuery::default());
    let single_stats = pool_stats_for_dir(temp.path());
    assert_eq!(single_stats.cold_opens + single_stats.pool_hits, 1);
    assert_eq!(ids(&single), vec![11, 12]);
}

#[test]
fn mixed_source_filter_pushes_sql_pagination_and_pr_filter_without_reading_out_of_page_rows() {
    let temp = setup_board_dir(
        &[(1, "mixed-proj", "mixed")],
        &[
            (1, 1, "running", "local", 500, 0, "[]"),
            (2, 1, "running", "local", 400, 0, "[]"),
            (3, 1, "running", "local", 100, 0, "not-valid-json"),
            (4, 1, "running", "remote", 600, 0, "not-valid-json"),
            (5, 1, "running", "local", 700, 1, "[]"),
        ],
    );
    open_db(temp.path())
        .connection
        .execute(
            "INSERT INTO issue_pull_requests (issue_id, url, created_at) VALUES
                (1, 'https://github.com/acme/repo/pull/1', 100),
                (3, X'DEADBEEF', 200),
                (5, X'DEADBEEF', 300)",
            [],
        )
        .expect("insert pull requests");

    let q = bq(
        Some("local"),
        Some(IssueStatus::Running),
        Some(2),
        Some(0),
        None,
    );
    let board = assert_board(temp.path(), 1, q, &[1, 2]);
    assert_eq!(
        board.issues[0].pull_request_url.as_deref(),
        Some("https://github.com/acme/repo/pull/1")
    );
    assert_eq!(board.issues[1].pull_request_url, None);
    assert_eq!(board.status_totals.expect("totals").running, 3);

    assert_page(&open_db(temp.path()).connection, 1, q, &[1, 2]);
}

#[test]
fn latest_pull_request_urls_skips_empty_filters_deleted_and_chunks_over_500() {
    let temp = setup_board_dir(
        &[(1, "pr-proj", "local")],
        &[
            (1, 1, "running", "local", 500, 0, "[]"),
            (2, 1, "running", "local", 400, 0, "[]"),
            (3, 1, "running", "local", 300, 1, "[]"),
            (600, 1, "running", "local", 200, 0, "[]"),
        ],
    );
    let db = open_db(temp.path());
    db.connection
        .execute(
            "INSERT INTO issue_pull_requests (issue_id, url, created_at) VALUES
                (1, 'https://github.com/acme/repo/pull/1', 100),
                (2, 'https://github.com/acme/repo/pull/2', 100),
                (3, 'https://github.com/acme/repo/pull/3-deleted', 100),
                (600, 'https://github.com/acme/repo/pull/600', 100)",
            [],
        )
        .expect("insert PRs");

    assert!(latest_pull_request_urls(&db.connection, 1, &[])
        .expect("empty")
        .is_empty());

    let mut chunk_ids: Vec<i64> = (1000..1505).collect();
    chunk_ids.extend([1, 3, 600]);
    let urls = latest_pull_request_urls(&db.connection, 1, &chunk_ids).expect("chunked PR urls");
    assert_eq!(urls.len(), 2);
    assert_eq!(
        urls.get(&1).map(String::as_str),
        Some("https://github.com/acme/repo/pull/1")
    );
    assert_eq!(
        urls.get(&600).map(String::as_str),
        Some("https://github.com/acme/repo/pull/600")
    );
    assert!(!urls.contains_key(&2));
    assert!(!urls.contains_key(&3));
}

#[test]
fn load_issue_board_offset_without_limit_skips_rows_and_clamps_negative_bounds() {
    let temp = setup_board_dir(
        &[(1, "local-proj", "local")],
        &[
            (1, 1, "running", "local", 300, 0, "[]"),
            (2, 1, "backlog", "local", 200, 0, "[]"),
            (3, 1, "running", "local", 100, 0, "[]"),
        ],
    );
    let p = temp.path();
    assert_board(
        p,
        1,
        bq(None, Some(IssueStatus::Running), None, None, None),
        &[1, 3],
    );
    assert_board(p, 1, bq(None, None, Some(1), None, None), &[1]);
    let offset_only = assert_board(p, 1, bq(None, None, None, Some(1), None), &[2, 3]);
    assert_eq!(offset_only.status_totals, None);
    assert_board(p, 1, bq(None, None, Some(-5), Some(0), None), &[]);
    assert_board(p, 1, bq(None, None, Some(2), Some(-3), None), &[1, 2]);
    let neg_per_status = assert_board(p, 1, bq(None, None, None, None, Some(-2)), &[]);
    assert_eq!(neg_per_status.status_totals.expect("totals").running, 2);
}

#[test]
fn mixed_source_filter_sql_pagination_totals_and_cross_project_tie_break() {
    let temp = setup_board_dir(
        &[(1, "mixed-a", "mixed"), (2, "local-b", "local")],
        &[
            (10, 1, "running", "local", 500, 0, "[]"),
            (11, 1, "running", "local", 300, 0, "[]"),
            (12, 1, "backlog", "local", 200, 0, "[]"),
            (13, 1, "running", "remote", 400, 0, "[]"),
            (14, 1, "review", "remote", 100, 0, "[]"),
            (999, 2, "running", "local", 500, 0, "[]"),
        ],
    );
    let db = open_db(temp.path());
    for filter in [Some("all"), Some(""), None] {
        let page = assert_page(
            &db.connection,
            1,
            bq(filter, None, Some(3), Some(1), None),
            &[13, 11, 12],
        );
        let t = page.status_totals.expect("list_board_page keeps totals");
        assert_eq!((t.running, t.backlog, t.review), (3, 1, 1));
    }

    let remote = assert_page(
        &db.connection,
        1,
        bq(Some("remote"), None, None, Some(1), None),
        &[14],
    );
    let t = remote.status_totals.expect("remote totals");
    assert_eq!((t.running, t.review, t.backlog), (1, 1, 0));

    let unfiltered = assert_board(
        temp.path(),
        1,
        bq(Some("all"), None, Some(2), Some(0), None),
        &[10, 13],
    );
    assert_eq!(unfiltered.status_totals, None);
    let non_mixed = assert_board(
        temp.path(),
        2,
        bq(Some("remote"), None, None, None, None),
        &[999],
    );
    assert_eq!(non_mixed.status_totals, None);

    let cross_board = load_scope(temp.path(), None, IssueBoardQuery::default());
    assert_eq!(
        cross_board
            .issues
            .iter()
            .take(2)
            .map(|r| (r.issue.project_id, r.issue.id))
            .collect::<Vec<_>>(),
        vec![(1, 10), (2, 999)]
    );
}
