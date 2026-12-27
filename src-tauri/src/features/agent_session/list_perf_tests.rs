use std::fs;
use std::path::Path;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::session_monitor_commands::{
    list_monitored_agent_sessions, list_monitored_agent_sessions_blocking,
};
use super::storage_cleanup::invalidate_prune_throttle;
use super::tui_start_tests::{open_db, seed_project_issue_profile, service};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::app_state::AppState;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::local_data_service::LocalDataService;
use crate::types::agent_session::{
    AgentSessionAttention, AgentSessionListResponse, AgentSessionStatus,
};
use crate::types::errors::CommandError;

fn insert_perf_session(
    connection: &Connection,
    id: i64,
    number: i64,
    status: &str,
    display_mode: &str,
    provider_session_id: Option<&str>,
    log_path: &Path,
    last_active_at: i64,
    list_inserted_at: i64,
) {
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               workspace_mode, target_branch, workspace_branch, workspace_path,
               origin_branch, worktree_owner, log_path, runtime_log_path,
               list_inserted_at, last_active_at, started_at, closed_at, display_mode, del
             ) VALUES (
               ?1, 1, ?2, NULL, 'Perf Session', 101, ?3,
               ?4, 'none', '/tmp/repo', 'codex', '',
               'current_branch', NULL, NULL, NULL,
               NULL, 'external', ?5, NULL,
               ?6, ?7, ?6, NULL, ?8, 0
             )",
            params![
                id,
                number,
                provider_session_id,
                status,
                log_path.to_string_lossy().to_string(),
                list_inserted_at,
                last_active_at,
                display_mode
            ],
        )
        .expect("insert session");
}

#[test]
fn list_agent_sessions_skips_disk_read_for_running_json_jsonl_sessions() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");

    let jsonl_path = data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-1")
        .join("json-running.jsonl");
    fs::create_dir_all(jsonl_path.parent().expect("parent")).expect("mkdir");
    fs::write(
        &jsonl_path,
        "{\"type\":\"message\"}\n› Run /review on my current changes\n",
    )
    .expect("write jsonl");

    insert_perf_session(
        &db.connection,
        10,
        1,
        "running",
        "json",
        Some("thread-json-10"),
        &jsonl_path,
        1_000,
        1_000,
    );

    let svc = service(&db.connection);
    let response = svc.list_agent_sessions(1).expect("list sessions");
    assert_eq!(response.sessions.len(), 1);
    assert_eq!(
        response.sessions[0].attention,
        AgentSessionAttention::None,
        "structured JSON .jsonl session must skip TUI prompt disk scan"
    );

    let rows = AgentSessionRepository::new(&db.connection)
        .list_by_project_id(1)
        .expect("list rows");
    assert_eq!(
        svc.reconcile_running_session_attention_for_row(&rows[0])
            .expect("reconcile row"),
        AgentSessionAttention::None
    );
}

#[test]
fn reconcile_running_session_attention_for_row_reads_row_without_find_by_id_for_tui() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "tui");

    let tui_log = temp.path().join("tui-attention.log");
    fs::write(
        &tui_log,
        "Codex finished the current reply.\n\n› Run /review on my current changes\n",
    )
    .expect("write tui log");

    // DB 中的 log_path 故意指向不存在路径，若走 find_by_id 查询将无法识别 attention。
    let nonexistent_db_log = temp.path().join("missing-db-only.log");
    insert_perf_session(
        &db.connection,
        20,
        1,
        "running",
        "tui",
        Some("thread-tui-20"),
        &nonexistent_db_log,
        1_000,
        1_000,
    );

    let svc = service(&db.connection);
    let mut row = AgentSessionRepository::new(&db.connection)
        .list_by_project_id(1)
        .expect("list rows")
        .into_iter()
        .next()
        .expect("row");
    row.log_path = tui_log.to_string_lossy().to_string();
    row.status = AgentSessionStatus::Running;
    row.attention = AgentSessionAttention::None;

    let reconciled = svc
        .reconcile_running_session_attention_for_row(&row)
        .expect("reconcile from row directly");
    assert_eq!(reconciled, AgentSessionAttention::Requested);

    // 非 .jsonl 兼容路径（如 attention.log）即使 display_mode = "json" 仍照常识别。
    let compat_log = temp.path().join("attention.log");
    fs::write(&compat_log, "Reply done\n\n› Run /review\n").expect("write compat log");
    insert_perf_session(
        &db.connection,
        21,
        2,
        "running",
        "json",
        Some("thread-compat-21"),
        &compat_log,
        1_000,
        1_000,
    );
    let listed = svc.list_agent_sessions(1).expect("list sessions");
    let compat_item = listed
        .sessions
        .iter()
        .find(|s| s.session_id == 21)
        .expect("compat session");
    assert_eq!(
        compat_item.attention,
        AgentSessionAttention::None,
        "read-only list_agent_sessions must not mutate attention"
    );
    let compat_row = AgentSessionRepository::new(&db.connection)
        .list_by_project_id(1)
        .expect("list rows")
        .into_iter()
        .find(|r| r.session_id == 21)
        .expect("compat row");
    assert_eq!(
        svc.reconcile_running_session_attention_for_row(&compat_row)
            .expect("reconcile compat row directly"),
        AgentSessionAttention::Requested
    );

    // 锁住 `row.attention == Requested` 早退门控：即使 log_path 指向目录（读盘会报错），已 Requested 时也不读盘。
    row.attention = AgentSessionAttention::Requested;
    row.log_path = temp.path().to_string_lossy().to_string();
    assert_eq!(
        svc.reconcile_running_session_attention_for_row(&row)
            .expect("already requested skips disk read"),
        AgentSessionAttention::Requested
    );

    // 锁住 `!session_log_has_new_output` 门控：mtime 早于 last_active_at 时不触发 attention。
    row.attention = AgentSessionAttention::None;
    row.log_path = tui_log.to_string_lossy().to_string();
    row.last_active_at = i64::MAX;
    assert_eq!(
        svc.reconcile_running_session_attention_for_row(&row)
            .expect("stale log skips attention"),
        AgentSessionAttention::None
    );
}

#[test]
fn prune_and_cleanup_project_sessions_throttles_30s_per_project_and_invalidates() {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");

    let logs_dir = data_dir
        .join("session-logs")
        .join("archive")
        .join("project-1");
    fs::create_dir_all(&logs_dir).expect("mkdir");

    for i in 1..=52_i64 {
        let log_path = logs_dir.join(format!("s-{i}.jsonl"));
        fs::write(&log_path, "{}").expect("write");
        insert_perf_session(
            &db.connection,
            i,
            i,
            "closed",
            "json",
            Some("t-ok"),
            &log_path,
            1_000 + i,
            1_000 + i,
        );
    }

    let svc = service(&db.connection);
    let repo = AgentSessionRepository::new(&db.connection);
    let first_list = svc
        .list_agent_sessions_with_order(Some(&data_dir), 1)
        .expect("read-only list must not prune");
    assert_eq!(first_list.len(), 52);

    let first_pruned = super::storage_cleanup::prune_and_cleanup_project_sessions(
        &repo,
        &db.connection,
        Some(&data_dir),
        1,
        50,
        2_000,
    )
    .expect("first prune");
    assert_eq!(first_pruned, 2, "first prune must trim down to 50");

    for i in 101..=102_i64 {
        let log_path = logs_dir.join(format!("s-{i}.jsonl"));
        fs::write(&log_path, "{}").expect("write");
        insert_perf_session(
            &db.connection,
            i,
            i,
            "closed",
            "json",
            Some("t-ok"),
            &log_path,
            2_000 + i,
            2_000 + i,
        );
    }

    let second_pruned = super::storage_cleanup::prune_and_cleanup_project_sessions(
        &repo,
        &db.connection,
        Some(&data_dir),
        1,
        50,
        3_000,
    )
    .expect("second prune inside throttle window");
    assert_eq!(
        second_pruned, 0,
        "second call within 30s must skip write prune"
    );

    invalidate_prune_throttle(&data_dir, 1);

    let third_pruned = super::storage_cleanup::prune_and_cleanup_project_sessions(
        &repo,
        &db.connection,
        Some(&data_dir),
        1,
        50,
        4_000,
    )
    .expect("third prune after throttle invalidation");
    assert_eq!(
        third_pruned, 2,
        "prune after invalidate_prune_throttle must prune immediately"
    );
    assert_eq!(
        svc.list_agent_sessions_with_order(Some(&data_dir), 1)
            .expect("list after prune")
            .len(),
        50
    );
}

fn assert_monitored_command_is_async<'a, F, Fut>(_: F)
where
    F: FnOnce(tauri::AppHandle, tauri::State<'a, AppState>) -> Fut,
    Fut: std::future::Future<Output = Result<AgentSessionListResponse, CommandError>>,
{
}

#[test]
fn list_monitored_agent_sessions_runs_async_on_blocking_pool() {
    assert_monitored_command_is_async(list_monitored_agent_sessions);
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let mut local_data = LocalDataService::new();
    local_data.initialize(&data_dir).expect("init data dir");

    let db = super::commands::open_initialized_agent_session_database(&data_dir).expect("open db");
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", "json");
    let log_path = data_dir
        .join("session-logs")
        .join("runtime")
        .join("project-1")
        .join("monitored.jsonl");
    fs::create_dir_all(log_path.parent().expect("parent")).expect("mkdir");
    fs::write(&log_path, "").expect("write");
    insert_perf_session(
        &db.connection,
        501,
        1,
        "running",
        "json",
        Some("t-mon-501"),
        &log_path,
        5_000,
        5_000,
    );
    drop(db);

    let response = tauri::async_runtime::block_on(list_monitored_agent_sessions_blocking(
        data_dir.clone(),
        PtySessionManager::new(),
        AgentSessionRegistry::new(),
    ))
    .expect("async monitored query should succeed");
    assert_eq!(response.sessions.len(), 1);
    assert_eq!(response.sessions[0].session_id, 501);

    let missing_dir = temp.path().join("uninitialized");
    let err = tauri::async_runtime::block_on(list_monitored_agent_sessions_blocking(
        missing_dir,
        PtySessionManager::new(),
        AgentSessionRegistry::new(),
    ))
    .expect_err("uninitialized data_dir must return error");
    assert!(!err.message.is_empty());
}
