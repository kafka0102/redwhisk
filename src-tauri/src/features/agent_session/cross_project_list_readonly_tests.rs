use std::ffi::{c_char, c_int, c_void, CStr};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use rusqlite::{ffi, params, Connection};
use tempfile::tempdir;

use super::service::AgentSessionService;
use super::session_log_latest_output::{read_log_read_metrics, reset_log_read_metrics};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::test_support::RecordingStubHandle;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::{Database, DatabaseConfig};
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::agent_session::AgentSessionStatus;

fn open_migrated(data_dir: &Path) -> Database {
    let db = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db
}

fn seed_projects(conn: &Connection, count: i64) {
    for pid in 1..=count {
        conn.execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (?1, ?2, ?3, 1, 1)",
            params![pid, format!("Project-{pid}"), format!("/tmp/missing-repo-{pid}")],
        ).expect("insert project");
        conn.execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled) VALUES (?1, 'Codex', 'codex', 'codex', 'project', ?2, 'full-access', 1, '', '', 0, 'json', 1)",
            params![100 + pid, pid],
        ).expect("insert profile");
    }
}

fn seed_tui_profile(conn: &Connection, profile_id: i64, project_id: i64) {
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled) VALUES (?1, 'CodexTui', 'codex', 'codex', 'project', ?2, 'full-access', 1, '', '', 0, 'tui', 1)",
        params![profile_id, project_id],
    ).expect("insert tui profile");
}

#[allow(clippy::too_many_arguments)]
fn insert_session_row(
    conn: &Connection,
    id: i64,
    project_id: i64,
    number: i64,
    issue_id: Option<i64>,
    profile_id: i64,
    provider_session_id: Option<&str>,
    status: &str,
    display_mode: &str,
    log_path: &str,
    list_inserted_at: i64,
    last_active_at: i64,
) {
    conn.execute(
        "INSERT INTO agent_sessions (id, project_id, number, issue_id, title, title_source, agent_profile_id, provider_session_id, status, attention, working_dir, workspace_path, command_snapshot, prompt_snapshot, log_path, display_mode, list_inserted_at, last_active_at, started_at, del) VALUES (?1, ?2, ?3, ?4, ?5, 'user', ?6, ?7, ?8, 'none', '/tmp/missing-ws', '/tmp/missing-ws', 'codex', '', ?9, ?10, ?11, ?12, ?11, 0)",
        params![id, project_id, number, issue_id, format!("Session {id}"), profile_id, provider_session_id, status, log_path, display_mode, list_inserted_at, last_active_at],
    ).expect("insert session");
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

fn count_sql_statements<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, usize) {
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

fn write_sample_jsonl(path: &Path, text: &str) {
    let line = serde_json::json!({
        "projectId": 1, "sessionId": 1, "seq": 1, "epoch": "e1",
        "event": {
            "type": "timeline", "seq": 1, "timestamp": 1, "turnId": "t1",
            "item": { "type": "assistant_message", "text": text, "messageId": "m1" }
        }
    });
    fs::write(path, format!("{line}\n")).expect("write log");
}

#[test]
fn list_scopes_and_monitored_succeed_under_query_only_without_side_effects() {
    let dir = tempdir().expect("tempdir");
    let db = open_migrated(dir.path());
    seed_projects(&db.connection, 2);
    seed_tui_profile(&db.connection, 201, 1);

    for i in 1..=52_i64 {
        let p = dir.path().join(format!("closed-{i}.jsonl"));
        fs::write(&p, "{}\n").expect("write closed");
        insert_session_row(
            &db.connection,
            i,
            1,
            i,
            None,
            101,
            Some("t-ok"),
            "closed",
            "json",
            &p.to_string_lossy(),
            100 + i,
            100 + i,
        );
    }
    let tui_log = dir.path().join("tui-attention.log");
    fs::write(&tui_log, "Finished.\n\n› Run /review\n").expect("write tui log");
    insert_session_row(
        &db.connection,
        900,
        1,
        900,
        None,
        201,
        Some("t-tui"),
        "running",
        "tui",
        &tui_log.to_string_lossy(),
        1,
        1,
    );
    insert_session_row(
        &db.connection,
        901,
        2,
        1,
        None,
        201,
        Some("t-tui-2"),
        "running",
        "tui",
        &tui_log.to_string_lossy(),
        2,
        1,
    );

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    registry.register(2, 901, Arc::new(RecordingStubHandle::new()));
    db.connection
        .execute_batch("PRAGMA query_only = ON;")
        .expect("query_only on");

    let all = AgentSessionService::list_agent_sessions_for_scope_on_connection(
        &db.connection,
        dir.path(),
        None,
        None,
        &pty,
        &registry,
    )
    .expect("scope None must succeed under query_only = ON");
    assert!(all.pruned_runtime_session_ids.is_empty());
    assert_eq!(all.response.sessions.len(), 54);

    let single = AgentSessionService::list_agent_sessions_for_scope_on_connection(
        &db.connection,
        dir.path(),
        Some(1),
        None,
        &pty,
        &registry,
    )
    .expect("scope Some(1) must succeed under query_only = ON");
    assert!(single.pruned_runtime_session_ids.is_empty());
    assert_eq!(single.response.sessions.len(), 53);

    let monitored = AgentSessionService::list_monitored_agent_sessions_on_connection(
        &db.connection,
        dir.path(),
        &pty,
        &registry,
    )
    .expect("monitored must succeed under query_only = ON");
    assert_eq!(monitored.sessions.len(), 2);
}

#[test]
fn list_agent_sessions_scope_none_executes_constant_sql_for_p1_and_p10() {
    let dir1 = tempdir().expect("dir1");
    let db1 = open_migrated(dir1.path());
    seed_projects(&db1.connection, 1);
    ProjectRepository::new(&db1.connection)
        .set_hidden_in_all(1, true)
        .expect("hide project 1");
    insert_session_row(
        &db1.connection,
        1,
        1,
        1,
        None,
        101,
        Some("t-1"),
        "closed",
        "json",
        "/tmp/missing.jsonl",
        10,
        10,
    );

    let dir10 = tempdir().expect("dir10");
    let db10 = open_migrated(dir10.path());
    seed_projects(&db10.connection, 10);
    ProjectRepository::new(&db10.connection)
        .set_hidden_in_all(2, true)
        .expect("hide project 2");
    for pid in 1..=10_i64 {
        insert_session_row(
            &db10.connection,
            pid,
            pid,
            1,
            None,
            100 + pid,
            Some("t-ok"),
            "closed",
            "json",
            "/tmp/missing.jsonl",
            pid * 10,
            pid * 10,
        );
    }

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let (res1, sql_count_1) = count_sql_statements(&db1.connection, || {
        AgentSessionService::list_agent_sessions_for_scope_on_connection(
            &db1.connection,
            dir1.path(),
            None,
            None,
            &pty,
            &registry,
        )
        .expect("p1 list")
    });
    let (res10, sql_count_10) = count_sql_statements(&db10.connection, || {
        AgentSessionService::list_agent_sessions_for_scope_on_connection(
            &db10.connection,
            dir10.path(),
            None,
            None,
            &pty,
            &registry,
        )
        .expect("p10 list")
    });

    assert_eq!(res1.response.sessions.len(), 1);
    assert_eq!(res10.response.sessions.len(), 10);
    assert_eq!(sql_count_1, 1, "scope None must execute exactly 1 SQL");
    assert_eq!(sql_count_10, 1, "scope None must execute exactly 1 SQL");
    assert_eq!(res10.response.sessions[0].session_id, 10);
    assert!(res10.response.sessions.iter().any(|s| s.project_id == 2));
}

#[test]
fn monitored_returns_only_running_or_recent_three_and_skips_disk_reads_and_fs_checks() {
    let dir = tempdir().expect("tempdir");
    let db = open_migrated(dir.path());
    seed_projects(&db.connection, 2);
    db.connection.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del) VALUES (50, 1, 1, 'Done', '', 'completed', 1, 1, 0)",
        [],
    ).expect("insert issue");

    let log_path = dir.path().join("logged.jsonl");
    write_sample_jsonl(&log_path, "hello");
    for (id, pid, ts) in [(1, 1, 10), (2, 1, 20), (3, 2, 30), (4, 2, 40), (5, 1, 50)] {
        insert_session_row(
            &db.connection,
            id,
            pid,
            id,
            (id == 5).then_some(50),
            100 + pid,
            None,
            "closed",
            "json",
            &log_path.to_string_lossy(),
            ts,
            ts,
        );
    }

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    reset_log_read_metrics();
    let (recent, recent_sqls) = count_sql_statements(&db.connection, || {
        AgentSessionService::list_monitored_agent_sessions_on_connection(
            &db.connection,
            dir.path(),
            &pty,
            &registry,
        )
        .expect("monitored fallback recent 3")
    });
    assert_eq!(recent_sqls, 2);
    assert_eq!(
        recent
            .sessions
            .iter()
            .map(|s| s.session_id)
            .collect::<Vec<_>>(),
        vec![5, 4, 3]
    );
    assert_eq!(read_log_read_metrics().file_opens, 0);
    assert!(recent
        .sessions
        .iter()
        .all(|s| s.original_session_unavailable_reason.is_none() && s.latest_output.is_none()));

    insert_session_row(
        &db.connection,
        9,
        2,
        9,
        None,
        102,
        Some("r-9"),
        "running",
        "json",
        &log_path.to_string_lossy(),
        1,
        100,
    );
    insert_session_row(
        &db.connection,
        8,
        1,
        8,
        None,
        101,
        Some("r-8"),
        "running",
        "json",
        &log_path.to_string_lossy(),
        2,
        90,
    );

    reset_log_read_metrics();
    let (running, running_sqls) = count_sql_statements(&db.connection, || {
        AgentSessionService::list_monitored_agent_sessions_on_connection(
            &db.connection,
            dir.path(),
            &pty,
            &registry,
        )
        .expect("monitored running only")
    });
    assert_eq!(running_sqls, 1);
    assert_eq!(
        running
            .sessions
            .iter()
            .map(|s| s.session_id)
            .collect::<Vec<_>>(),
        vec![9, 8]
    );
    assert_eq!(read_log_read_metrics().file_opens, 0);
    assert!(running.sessions.iter().all(|s| s.latest_output.is_none()));
}

#[test]
fn list_agent_sessions_skips_running_latest_output_disk_read_and_completed_is_dir() {
    let dir = tempdir().expect("tempdir");
    let db = open_migrated(dir.path());
    seed_projects(&db.connection, 1);
    db.connection.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del) VALUES (70, 1, 1, 'Done', '', 'completed', 1, 1, 0)",
        [],
    ).expect("insert issue");

    let log_path = dir.path().join("running.jsonl");
    write_sample_jsonl(&log_path, "live");
    insert_session_row(
        &db.connection,
        1,
        1,
        1,
        None,
        101,
        Some("r-1"),
        "running",
        "json",
        &log_path.to_string_lossy(),
        10,
        10,
    );
    insert_session_row(
        &db.connection,
        2,
        1,
        2,
        Some(70),
        101,
        Some("c-2"),
        "closed",
        "json",
        "/tmp/missing-closed.jsonl",
        20,
        20,
    );

    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    reset_log_read_metrics();
    let running = AgentSessionService::list_agent_sessions_for_scope_on_connection(
        &db.connection,
        dir.path(),
        Some(1),
        Some(AgentSessionStatus::Running),
        &pty,
        &registry,
    )
    .expect("running list");
    assert_eq!(running.response.sessions.len(), 1);
    assert_eq!(running.response.sessions[0].latest_output, None);
    assert_eq!(read_log_read_metrics().file_opens, 0);

    let all = AgentSessionService::list_agent_sessions_for_scope_on_connection(
        &db.connection,
        dir.path(),
        Some(1),
        None,
        &pty,
        &registry,
    )
    .expect("all list");
    let done = all
        .response
        .sessions
        .iter()
        .find(|s| s.session_id == 2)
        .expect("done session");
    assert_eq!(done.original_session_unavailable_reason, None);
}
