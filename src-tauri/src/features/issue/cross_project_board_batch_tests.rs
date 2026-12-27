use std::ffi::{c_char, c_int, c_void, CStr};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use rusqlite::{ffi, params, Connection};
use tempfile::tempdir;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::{
    open_initialized, pool_stats_for_dir, reset_pool_stats_for_dir, DatabaseConfig, PooledDatabase,
};
use crate::features::issue::cross_project_board::{
    load_issue_board_for_scope_in_data_dir, load_issue_board_for_scope_on_connection,
    IssueBoardQuery,
};
use crate::features::issue::github_issue_mirror::IssueBoardListResponse;
use crate::types::issue::{IssueStatus, IssueStatusTotals};

pub(super) fn open_migrated_pooled(data_dir: &Path) -> PooledDatabase {
    DatabaseConfig::new(data_dir)
        .open_or_migrate_with(|error| error.to_string(), |error| error.to_string())
        .expect("open and migrate pooled db")
}

pub(super) fn insert_project(conn: &Connection, id: i64, mode: &str, hidden_in_all: i64) {
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at, issue_source_mode, issue_create_source, issue_sync_scope, hidden_in_all)
         VALUES (?1, ?2, ?3, 1, 1, ?4, 'local', 'all_open', ?5)",
        params![id, format!("p-{id}"), format!("/tmp/p-{id}"), mode, hidden_in_all],
    )
    .expect("insert project");
}

#[allow(clippy::too_many_arguments)]
pub(super) fn insert_issue_row(
    conn: &Connection,
    id: i64,
    pid: i64,
    status: &str,
    source: &str,
    labels_json: &str,
    created_at: i64,
    status_changed_at: i64,
) {
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, source, label_ids, created_at, updated_at, status_changed_at, del)
         VALUES (?1, ?2, ?1, ?3, '', ?4, ?5, ?6, ?7, ?7, ?8, 0)",
        params![id, pid, format!("Issue {id}"), status, source, labels_json, created_at, status_changed_at],
    )
    .expect("insert issue");
}

fn seed_rich_project(conn: &Connection, project_id: i64, mode: &str) {
    insert_project(conn, project_id, mode, 0);
    let label_id = project_id * 100 + 1;
    conn.execute(
        "INSERT INTO project_labels (id, name, scope, project_id, color, del) VALUES (?1, ?2, 'project', ?3, '#112233', 0)",
        params![label_id, format!("lbl-{project_id}"), project_id],
    )
    .expect("insert label");
    for (offset, status) in [
        (1, "planning"),
        (2, "backlog"),
        (3, "running"),
        (4, "review"),
    ] {
        let issue_id = project_id * 100 + offset;
        insert_issue_row(
            conn,
            issue_id,
            project_id,
            status,
            "local",
            &format!("[{label_id}]"),
            1_000 + issue_id,
            1_000 + issue_id,
        );
        conn.execute(
            "INSERT INTO issue_attachments (issue_id, display_name, stored_name, relative_path, absolute_path, mime_type, file_size, kind, is_previewable, created_at)
             VALUES (?1, 'a.txt', 'a.txt', 'a.txt', '/tmp/a.txt', 'text/plain', 1, 'text', 1, 1)",
            params![issue_id],
        )
        .expect("insert attachment");
        conn.execute(
            "INSERT INTO issue_pull_requests (issue_id, url, created_at) VALUES (?1, ?2, 10)",
            params![
                issue_id,
                format!("https://github.com/acme/r/pull/{issue_id}")
            ],
        )
        .expect("insert pr");
    }
}

unsafe extern "C" fn trace_stmt_callback(
    trace: u32,
    ctx: *mut c_void,
    _p: *mut c_void,
    x: *mut c_void,
) -> c_int {
    if trace == ffi::SQLITE_TRACE_STMT && !x.is_null() {
        let sql = CStr::from_ptr(x as *const c_char).to_string_lossy();
        if !sql.starts_with("--") {
            let counter = &*(ctx as *const AtomicUsize);
            counter.fetch_add(1, Ordering::Relaxed);
        }
    }
    0
}

pub(super) fn count_sql_on_conn<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, usize) {
    let counter = AtomicUsize::new(0);
    unsafe {
        ffi::sqlite3_trace_v2(
            conn.handle(),
            ffi::SQLITE_TRACE_STMT,
            Some(trace_stmt_callback),
            (&counter as *const AtomicUsize) as *mut c_void,
        );
    }
    let result = f();
    unsafe {
        ffi::sqlite3_trace_v2(conn.handle(), 0, None, std::ptr::null_mut());
    }
    (result, counter.load(Ordering::Relaxed))
}

fn run_on_pooled<T>(data_dir: &Path, query_only: bool, f: impl FnOnce() -> T) -> (T, usize) {
    let pooled = open_initialized(&DatabaseConfig::new(data_dir)).expect("open pooled");
    if query_only {
        pooled
            .connection
            .execute_batch("PRAGMA query_only = ON;")
            .expect("enable query_only");
    }
    let counter = AtomicUsize::new(0);
    unsafe {
        ffi::sqlite3_trace_v2(
            pooled.connection.handle(),
            ffi::SQLITE_TRACE_STMT,
            Some(trace_stmt_callback),
            (&counter as *const AtomicUsize) as *mut c_void,
        );
    }
    drop(pooled);
    reset_pool_stats_for_dir(data_dir);
    let result = f();
    let stats = pool_stats_for_dir(data_dir);
    let cleanup = open_initialized(&DatabaseConfig::new(data_dir)).expect("reopen pooled");
    unsafe {
        ffi::sqlite3_trace_v2(cleanup.connection.handle(), 0, None, std::ptr::null_mut());
    }
    if query_only {
        cleanup
            .connection
            .execute_batch("PRAGMA query_only = OFF;")
            .expect("disable query_only");
    }
    assert_eq!(stats.pool_hits, 1, "expected pooled reuse: {stats:?}");
    assert_eq!(stats.cold_opens, 0, "unexpected cold open: {stats:?}");
    (result, counter.load(Ordering::Relaxed))
}

fn load_board(
    data_dir: &Path,
    project_id: Option<i64>,
    query: IssueBoardQuery<'_>,
) -> Result<IssueBoardListResponse, crate::types::errors::CommandError> {
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    load_issue_board_for_scope_in_data_dir(data_dir, project_id, &pty, &registry, query)
}

pub(super) fn ids(response: &IssueBoardListResponse) -> Vec<i64> {
    response.issues.iter().map(|item| item.issue.id).collect()
}

#[test]
fn board_loads_under_query_only_without_reconcile_writes() {
    let temp = tempdir().expect("tempdir");
    let pooled = open_migrated_pooled(temp.path());
    seed_rich_project(&pooled.connection, 1, "local");
    pooled
        .connection
        .execute_batch(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled)
             VALUES (1, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1, '', '', 0, 'json', 1);
             INSERT INTO agent_sessions (id, project_id, number, issue_id, title, title_source, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, display_mode, list_inserted_at, last_active_at, started_at, del)
             VALUES (1, 1, 1, NULL, 'Orphan', 'user', 1, 'running', 'none', '/tmp/r', 'codex', '', '/tmp/s.jsonl', 'json', 1, 1, 1, 0);",
        )
        .expect("insert orphan running session");
    drop(pooled);

    let (all_result, _) = run_on_pooled(temp.path(), true, || {
        load_board(
            temp.path(),
            None,
            IssueBoardQuery {
                per_status_limit: Some(5),
                ..IssueBoardQuery::default()
            },
        )
    });
    assert_eq!(all_result.expect("scope None").issues.len(), 4);

    let (single_result, _) = run_on_pooled(temp.path(), true, || {
        load_board(
            temp.path(),
            Some(1),
            IssueBoardQuery {
                status: Some(IssueStatus::Backlog),
                limit: Some(5),
                ..IssueBoardQuery::default()
            },
        )
    });
    assert_eq!(single_result.expect("scope Some(1)").issues.len(), 1);
}

#[test]
fn board_executes_at_most_8_sql_statements_for_p1_and_p10() {
    for project_count in [1_i64, 10] {
        let temp = tempdir().expect("tempdir");
        let pooled = open_migrated_pooled(temp.path());
        for pid in 1..=project_count {
            seed_rich_project(&pooled.connection, pid, "mixed");
        }
        drop(pooled);

        let (result, sql_count) = run_on_pooled(temp.path(), true, || {
            load_board(
                temp.path(),
                None,
                IssueBoardQuery {
                    per_status_limit: Some(10),
                    ..IssueBoardQuery::default()
                },
            )
        });
        assert_eq!(
            result.expect("load board").issues.len() as i64,
            project_count * 4
        );
        assert!(
            sql_count <= 8,
            "expected <= 8 SQL statements for P={project_count}, got {sql_count}"
        );
    }
}

#[test]
fn mixed_and_non_mixed_source_filter_and_status_totals_contract() {
    let temp = tempdir().expect("tempdir");
    let pooled = open_migrated_pooled(temp.path());
    let conn = &pooled.connection;
    insert_project(conn, 1, "mixed", 0);
    insert_project(conn, 2, "local", 0);
    insert_issue_row(conn, 11, 1, "backlog", "local", "[]", 1, 100);
    insert_issue_row(conn, 12, 1, "backlog", "remote", "[]", 1, 90);
    insert_issue_row(conn, 21, 2, "backlog", "local", "[]", 1, 80);
    insert_issue_row(conn, 22, 2, "backlog", "remote", "[]", 1, 70);

    let non_mixed = load_issue_board_for_scope_on_connection(
        conn,
        Some(2),
        IssueBoardQuery {
            source_filter: Some("remote"),
            ..IssueBoardQuery::default()
        },
    )
    .expect("non-mixed board");
    assert_eq!(ids(&non_mixed), vec![21]);
    assert!(non_mixed.status_totals.is_none());

    let mixed_local = load_issue_board_for_scope_on_connection(
        conn,
        Some(1),
        IssueBoardQuery {
            source_filter: Some(" local "),
            ..IssueBoardQuery::default()
        },
    )
    .expect("mixed local");
    assert_eq!(ids(&mixed_local), vec![11]);
    assert_eq!(mixed_local.status_totals.map(|t| t.backlog), Some(1));

    for filter in [None, Some(""), Some("all")] {
        let board = load_issue_board_for_scope_on_connection(
            conn,
            Some(1),
            IssueBoardQuery {
                source_filter: filter,
                ..IssueBoardQuery::default()
            },
        )
        .expect("mixed unfiltered");
        assert_eq!(ids(&board), vec![11, 12]);
        assert!(board.status_totals.is_none());
    }

    let cross_remote = load_issue_board_for_scope_on_connection(
        conn,
        None,
        IssueBoardQuery {
            source_filter: Some("remote"),
            ..IssueBoardQuery::default()
        },
    )
    .expect("cross remote");
    assert_eq!(ids(&cross_remote), vec![12, 21]);
    assert_eq!(
        cross_remote.status_totals,
        Some(IssueStatusTotals {
            backlog: 2,
            ..IssueStatusTotals::default()
        })
    );
}

#[test]
fn tie_break_order_covers_all_four_keys_in_both_modes() {
    let temp = tempdir().expect("tempdir");
    let pooled = open_migrated_pooled(temp.path());
    let conn = &pooled.connection;
    insert_project(conn, 1, "local", 0);
    insert_project(conn, 2, "local", 0);
    insert_issue_row(conn, 1, 2, "backlog", "local", "[]", 1, 100);
    insert_issue_row(conn, 2, 1, "backlog", "local", "[]", 5, 90);
    insert_issue_row(conn, 3, 2, "backlog", "local", "[]", 9, 90);
    insert_issue_row(conn, 4, 1, "backlog", "local", "[]", 7, 80);
    insert_issue_row(conn, 5, 1, "backlog", "local", "[]", 7, 80);
    insert_issue_row(conn, 9, 2, "backlog", "local", "[]", 7, 80);
    let expected = vec![1, 3, 2, 5, 4, 9];

    let paged = load_issue_board_for_scope_on_connection(conn, None, IssueBoardQuery::default())
        .expect("paged");
    assert_eq!(ids(&paged), expected);

    for (limit, want) in [
        (1, &expected[..1]),
        (2, &expected[..2]),
        (4, &expected[..4]),
        (5, &expected[..5]),
        (10, &expected[..]),
    ] {
        let per_status = load_issue_board_for_scope_on_connection(
            conn,
            None,
            IssueBoardQuery {
                per_status_limit: Some(limit),
                ..IssueBoardQuery::default()
            },
        )
        .expect("per status");
        assert_eq!(ids(&per_status), want, "per_status_limit={limit}");
    }
}
