//! 首次 TUI 启动在 DB commit 与 PTY register 之间受 `mark_starting` 保护，
//! 避免并发 `reconcile_unrecoverable_running_sessions` 误判为重启遗留而标成 stopped。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use tempfile::tempdir;

use super::*;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::types::agent_session::AgentSessionStatus;

#[test]
fn tui_start_protects_running_session_from_concurrent_reconcile_and_unmarks_after_register() {
    let temp = tempdir().expect("temp");
    let data_dir = temp.path().join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("data dir");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let script = temp.path().join("fake-tui.sh");
    write_sleep_script(&script);
    let database = open_db(&data_dir);
    seed_project_issue_profile(
        &database.connection,
        &repo_dir.to_string_lossy(),
        &script.to_string_lossy(),
        "tui",
    );

    let (_pty_guard, pty) = test_pty();
    let registry = AgentSessionRegistry::new();
    let stop_reconcile = Arc::new(AtomicBool::new(false));
    let stop_flag = Arc::clone(&stop_reconcile);
    let data_dir_reconcile = data_dir.clone();
    let pty_reconcile = pty.clone();
    let registry_reconcile = registry.clone();

    let reconciler = thread::spawn(move || {
        let conn = open_db(&data_dir_reconcile);
        let svc = service(&conn.connection);
        while !stop_flag.load(Ordering::Relaxed) {
            let _ = svc.reconcile_unrecoverable_running_sessions(
                1,
                &pty_reconcile,
                &registry_reconcile,
            );
            thread::sleep(Duration::from_millis(5));
        }
    });

    let started = service(&database.connection)
        .start_agent_session_with_runtime(
            &data_dir,
            StartAgentSessionInput {
                model: None,
                project_id: 1,
                issue_id: 11,
                agent_profile_id: 101,
                prompt_snapshot: "check race".to_string(),
                workflow_skill_name: None,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &AgentEventBroadcaster::new(),
        )
        .expect("start tui session");

    stop_reconcile.store(true, Ordering::Relaxed);
    reconciler.join().expect("reconciler join");

    let record = AgentSessionRepository::new(&database.connection)
        .find_by_id(started.session_id)
        .expect("find session")
        .expect("session row");
    assert_eq!(record.status, AgentSessionStatus::Running);
    assert!(pty.contains(started.session_id));
    assert!(!registry.contains(started.session_id));

    let _ = pty.kill(started.session_id);
}

struct ShellEnvGuard(Option<std::ffi::OsString>);

impl ShellEnvGuard {
    fn set(value: &str) -> Self {
        let prev = std::env::var_os("SHELL");
        std::env::set_var("SHELL", value);
        Self(prev)
    }
}

impl Drop for ShellEnvGuard {
    fn drop(&mut self) {
        match self.0.take() {
            Some(prev) => std::env::set_var("SHELL", prev),
            None => std::env::remove_var("SHELL"),
        }
    }
}

#[test]
fn tui_start_unmarks_starting_when_spawn_pending_fails() {
    let temp = tempdir().expect("temp");
    let data_dir = temp.path().join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("data dir");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let database = open_db(&data_dir);
    seed_project_issue_profile(
        &database.connection,
        &repo_dir.to_string_lossy(),
        "/nonexistent/redwhisk-missing-tui-binary",
        "tui",
    );

    // 显式持有 pty_test_lock，并以不存在的 SHELL 让 slave spawn 确定性失败，
    // 消除真实 login shell 启动耗时偶发超过 500ms 探针窗口导致的竞态假绿。
    let _pty_guard = crate::agent::test_support::pty_test_lock();
    let _shell_guard = ShellEnvGuard::set("/nonexistent/redwhisk-missing-shell");
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let err = service(&database.connection)
        .start_agent_session_with_runtime(
            &data_dir,
            StartAgentSessionInput {
                model: None,
                project_id: 1,
                issue_id: 11,
                agent_profile_id: 101,
                prompt_snapshot: "should fail".to_string(),
                workflow_skill_name: None,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &AgentEventBroadcaster::new(),
        )
        .expect_err("spawn must fail");
    assert!(!err.message.is_empty());

    let latest_id: i64 = database
        .connection
        .query_row("SELECT MAX(id) FROM agent_sessions", [], |row| row.get(0))
        .expect("max session id");
    assert!(!registry.contains(latest_id));
}
