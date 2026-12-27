use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

use super::service::AgentSessionService;
use super::standalone_complete_test_support::{default_complete_input, seed_standalone_session};
use super::storage_cleanup::{
    invalidate_prune_throttle, is_resolve_safe_path_none, prune_and_cleanup_project_sessions,
    record_throttled_prune_at, should_skip_throttled_prune_at,
};
use super::tui_start_tests::{open_db, seed_project_issue_profile, service};
use crate::agent::pty_session_manager::{PtyExitStatus, PtySessionManager};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::Database;
use crate::types::agent_session::{
    AgentSessionAttention, DeleteAgentSessionInput, WorkspaceMode, WorktreeOwner,
};

fn runtime_log_path(data_dir: &Path, project_id: i64, name: &str) -> PathBuf {
    data_dir
        .join("session-logs")
        .join("runtime")
        .join(format!("project-{project_id}"))
        .join(name)
}

fn setup_db(display_mode: &str) -> (TempDir, PathBuf, Database) {
    let temp = tempdir().expect("temp dir");
    let data_dir = temp.path().join("data");
    let db = open_db(&data_dir);
    seed_project_issue_profile(&db.connection, "/tmp/repo", "codex", display_mode);
    (temp, data_dir, db)
}

fn insert_session(
    connection: &Connection,
    id: i64,
    project_id: i64,
    status: &str,
    display_mode: &str,
    log_path: &Path,
    ts: i64,
) {
    let closed_at = (status == "closed").then_some(ts);
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot,
               workspace_mode, target_branch, workspace_branch, workspace_path,
               origin_branch, worktree_owner, log_path, runtime_log_path,
               list_inserted_at, last_active_at, started_at, closed_at, display_mode, del
             ) VALUES (
               ?1, ?2, ?1, NULL, 'Throttle Test', 101, 't-ok',
               ?3, 'none', '/tmp/repo', 'codex', '',
               'current_branch', NULL, NULL, NULL,
               NULL, 'external', ?4, NULL,
               ?5, ?5, ?5, ?6, ?7, 0
             )",
            params![
                id,
                project_id,
                status,
                log_path.to_string_lossy().to_string(),
                ts,
                closed_at,
                display_mode,
            ],
        )
        .expect("insert session");
}

fn seed_closed_json_sessions(
    connection: &Connection,
    data_dir: &Path,
    project_id: i64,
    ids: std::ops::RangeInclusive<i64>,
    ts_base: i64,
) {
    for id in ids {
        let log_path = runtime_log_path(data_dir, project_id, &format!("closed-{id}.jsonl"));
        fs::create_dir_all(log_path.parent().expect("parent")).expect("mkdir");
        fs::write(&log_path, "{}\n").expect("write log");
        insert_session(
            connection,
            id,
            project_id,
            "closed",
            "json",
            &log_path,
            ts_base + id,
        );
    }
}

fn seed_running_json_session(
    connection: &Connection,
    data_dir: &Path,
    id: i64,
    ts: i64,
) -> PathBuf {
    let running_log = runtime_log_path(data_dir, 1, &format!("running-{id}.jsonl"));
    fs::create_dir_all(running_log.parent().expect("parent")).expect("mkdir");
    fs::write(&running_log, "{}\n").expect("write running log");
    insert_session(connection, id, 1, "running", "json", &running_log, ts);
    running_log
}

#[test]
fn reconcile_running_session_attention_checks_tui_with_jsonl_suffix() {
    let (_temp, data_dir, db) = setup_db("tui");
    let jsonl_path = runtime_log_path(&data_dir, 1, "tui-with-jsonl-suffix.jsonl");
    fs::create_dir_all(jsonl_path.parent().expect("parent")).expect("mkdir");
    fs::write(
        &jsonl_path,
        "Codex finished the current reply.\n\n› Run /review on my current changes\n",
    )
    .expect("write jsonl");

    insert_session(&db.connection, 11, 1, "running", "tui", &jsonl_path, 1_000);

    let row = AgentSessionRepository::new(&db.connection)
        .list_by_project_id(1)
        .expect("list rows")
        .into_iter()
        .next()
        .expect("row");
    let attention = service(&db.connection)
        .reconcile_running_session_attention_for_row(&row)
        .expect("reconcile row");
    assert_eq!(attention, AgentSessionAttention::Requested);
}

#[test]
fn prune_throttle_handles_parent_dir_fallback_for_dotdot_data_dir() {
    let (temp, data_dir, db) = setup_db("json");
    let nested = temp.path().join("nested");
    fs::create_dir_all(&nested).expect("mkdir nested");
    let dotdot_data_dir = nested.join("..").join("data");
    assert!(is_resolve_safe_path_none(&dotdot_data_dir));

    seed_closed_json_sessions(&db.connection, &data_dir, 1, 1..=52, 1_000);
    let svc = service(&db.connection);

    let repo = AgentSessionRepository::new(&db.connection);
    let first = prune_and_cleanup_project_sessions(
        &repo,
        &db.connection,
        Some(&dotdot_data_dir),
        1,
        50,
        2_000,
    )
    .expect("first prune with dotdot path");
    assert_eq!(first, 2);

    seed_closed_json_sessions(&db.connection, &data_dir, 1, 101..=102, 2_000);
    let second = prune_and_cleanup_project_sessions(
        &repo,
        &db.connection,
        Some(&dotdot_data_dir),
        1,
        50,
        3_000,
    )
    .expect("second call within 30s must skip prune");
    assert_eq!(second, 0);

    invalidate_prune_throttle(&dotdot_data_dir, 1);

    let third = prune_and_cleanup_project_sessions(
        &repo,
        &db.connection,
        Some(&dotdot_data_dir),
        1,
        50,
        4_000,
    )
    .expect("third call after invalidation must prune");
    assert_eq!(third, 2);
    assert_eq!(
        svc.list_agent_sessions_with_order(Some(&dotdot_data_dir), 1)
            .expect("list after prune")
            .len(),
        50
    );
}

#[test]
fn prune_throttle_isolates_by_project_id_and_expires_after_30s() {
    let (_temp, data_dir, db) = setup_db("json");
    db.connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (2, 'Project Two', '/tmp/repo-2', 1, 1)",
            [],
        )
        .expect("insert project 2");

    seed_closed_json_sessions(&db.connection, &data_dir, 1, 1..=52, 1_000);
    seed_closed_json_sessions(&db.connection, &data_dir, 2, 1001..=1052, 1_000);

    let svc = service(&db.connection);
    let repo = AgentSessionRepository::new(&db.connection);
    assert_eq!(
        prune_and_cleanup_project_sessions(&repo, &db.connection, Some(&data_dir), 1, 50, 2_000)
            .expect("project 1 first"),
        2
    );

    seed_closed_json_sessions(&db.connection, &data_dir, 1, 101..=102, 2_000);
    assert_eq!(
        prune_and_cleanup_project_sessions(&repo, &db.connection, Some(&data_dir), 1, 50, 3_000)
            .expect("project 1 throttled"),
        0
    );
    assert_eq!(
        prune_and_cleanup_project_sessions(&repo, &db.connection, Some(&data_dir), 2, 50, 3_000)
            .expect("project 2 must not be throttled by project 1"),
        2
    );

    let base = Instant::now();
    record_throttled_prune_at(Some(&data_dir), 99, base);
    assert!(should_skip_throttled_prune_at(
        Some(&data_dir),
        99,
        base + Duration::from_secs(29)
    ));
    assert!(should_skip_throttled_prune_at(
        Some(&data_dir),
        99,
        base + Duration::from_millis(29_999)
    ));
    assert!(!should_skip_throttled_prune_at(
        Some(&data_dir),
        99,
        base + Duration::from_secs(30)
    ));
    assert!(!should_skip_throttled_prune_at(
        Some(&data_dir),
        99,
        base + Duration::from_secs(31)
    ));

    if let Some(expired_at) = Instant::now().checked_sub(Duration::from_secs(30)) {
        record_throttled_prune_at(Some(&data_dir), 1, expired_at);
        let p1_after_ttl = prune_and_cleanup_project_sessions(
            &repo,
            &db.connection,
            Some(&data_dir),
            1,
            50,
            4_000,
        )
        .expect("project 1 after 30s ttl must prune again");
        assert_eq!(p1_after_ttl, 2);
        assert_eq!(
            svc.list_agent_sessions_with_order(Some(&data_dir), 1)
                .expect("project 1 count after ttl prune")
                .len(),
            50
        );
    }
}

fn assert_prune_throttle_active(connection: &Connection, data_dir: &Path, expected_len: usize) {
    let repo = AgentSessionRepository::new(connection);
    assert_eq!(
        prune_and_cleanup_project_sessions(&repo, connection, Some(data_dir), 1, 50, 2_500)
            .expect("throttled prune must skip"),
        0
    );
    assert_eq!(
        service(connection)
            .list_agent_sessions(1)
            .expect("list while throttled")
            .sessions
            .len(),
        expected_len
    );
}

#[test]
fn record_session_termination_invalidates_prune_throttle() {
    let (_temp, data_dir, db) = setup_db("json");
    seed_closed_json_sessions(&db.connection, &data_dir, 1, 1..=50, 1_000);
    seed_running_json_session(&db.connection, &data_dir, 900, 1_900);

    let svc = service(&db.connection);
    assert_eq!(svc.list_agent_sessions(1).expect("warm").sessions.len(), 51);

    seed_closed_json_sessions(&db.connection, &data_dir, 1, 101..=102, 2_000);
    record_throttled_prune_at(Some(&data_dir), 1, Instant::now());
    assert_prune_throttle_active(&db.connection, &data_dir, 53);

    AgentSessionService::record_session_termination_in_data_dir(
        &data_dir,
        900,
        PtyExitStatus { exit_code: Some(0) },
    )
    .expect("record termination");

    let after = svc
        .list_agent_sessions(1)
        .expect("list immediately after termination");
    assert_eq!(after.sessions.len(), 50);
}

#[test]
fn complete_standalone_agent_session_invalidates_prune_throttle() {
    let (_temp, data_dir, db) = setup_db("json");
    seed_closed_json_sessions(&db.connection, &data_dir, 1, 1..=50, 1_000);
    let running_log = runtime_log_path(&data_dir, 1, "running-901.jsonl");
    fs::write(&running_log, "{}\n").expect("write running log");
    seed_standalone_session(
        &db.connection,
        901,
        901,
        None,
        "running",
        "json",
        WorkspaceMode::CurrentBranch,
        "/tmp/repo",
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &running_log.to_string_lossy(),
        None,
        0,
    );

    let svc = service(&db.connection);
    assert_eq!(svc.list_agent_sessions(1).expect("warm").sessions.len(), 51);

    seed_closed_json_sessions(&db.connection, &data_dir, 1, 101..=102, 2_000);
    record_throttled_prune_at(Some(&data_dir), 1, Instant::now());
    assert_prune_throttle_active(&db.connection, &data_dir, 53);

    svc.complete_standalone_agent_session(
        &data_dir,
        default_complete_input(901),
        &PtySessionManager::new(),
        &AgentSessionRegistry::new(),
        None,
    )
    .expect("complete standalone session");

    let after = svc
        .list_agent_sessions(1)
        .expect("list immediately after standalone complete");
    assert_eq!(after.sessions.len(), 50);
}

#[test]
fn delete_standalone_session_invalidates_prune_throttle() {
    let (_temp, data_dir, db) = setup_db("json");
    seed_closed_json_sessions(&db.connection, &data_dir, 1, 1..=50, 1_000);
    seed_running_json_session(&db.connection, &data_dir, 902, 1_902);

    let svc = service(&db.connection);
    assert_eq!(svc.list_agent_sessions(1).expect("warm").sessions.len(), 51);

    seed_closed_json_sessions(&db.connection, &data_dir, 1, 101..=102, 2_000);
    record_throttled_prune_at(Some(&data_dir), 1, Instant::now());
    assert_prune_throttle_active(&db.connection, &data_dir, 53);

    svc.delete_standalone_session_with_all_runtimes(
        DeleteAgentSessionInput {
            project_id: 1,
            session_id: 902,
            delete_worktree: false,
        },
        None,
        None,
        None,
    )
    .expect("delete standalone session");

    let after = svc
        .list_agent_sessions(1)
        .expect("list immediately after standalone delete");
    assert_eq!(after.sessions.len(), 50);
}
