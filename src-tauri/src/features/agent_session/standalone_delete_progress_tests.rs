//! Progress event tests for standalone agent session deletion.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::super::multi_session_launch_tests::{make_service, seed_issue, OkProviderFactory};
use super::super::multi_session_worktree_reuse_tests::{setup_worktree_env, WorktreeEnv};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::features::project::ProjectService;
use crate::features::project_terminal::{ProjectTerminalRegistry, ProjectTerminalService};
use crate::types::agent_session::{
    DeleteAgentSessionInput, DeleteAgentSessionResult, StartStandaloneAgentSessionInput,
    WorkspaceMode,
};
use crate::types::delete_progress::{
    DeleteProgressEvent, DeleteProgressPhase, DeleteProgressScope,
};
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::project::{CreateProjectInput, ProjectWorktreeLocation};
use crate::types::project_terminal::CreateTemporaryProjectTerminalInput;

use DeleteProgressPhase as P;
use DeleteProgressScope as S;

pub(super) fn seed_session_with_log(
    conn: &Connection,
    data_dir: &Path,
    sid: i64,
    project_id: i64,
    issue_id: Option<i64>,
    repo_path: &str,
    status: &str,
) {
    let log_path = data_dir.join(format!("s{sid}.jsonl"));
    fs::write(&log_path, b"").expect("write log");
    let log_str = log_path.to_string_lossy().to_string();
    conn.execute(
        "INSERT INTO agent_sessions (id, project_id, number, issue_id, title, agent_profile_id, \
         provider_session_id, status, attention, working_dir, command_snapshot, prompt_snapshot, \
         workspace_mode, target_branch, workspace_branch, workspace_path, origin_branch, \
         worktree_owner, log_path, runtime_log_path, list_inserted_at, last_active_at, \
         started_at, closed_at, del) VALUES (?1, ?2, ?1, ?3, 'Standalone', 101, ?4, ?5, 'none', \
         ?6, 'codex', '', 'current_branch', NULL, NULL, NULL, NULL, 'external', ?7, NULL, 1, 2, 1, 3, 0)",
        params![sid, project_id, issue_id, format!("p-{sid}"), status, repo_path, log_str],
    )
    .expect("insert session");
}

fn stop_handle(registry: &AgentSessionRegistry, sid: i64) {
    if let Some(handle) = registry.unregister(sid) {
        handle.shutdown();
    }
}

fn session_record(conn: &Connection, sid: i64) -> crate::types::agent_session::AgentSessionRecord {
    AgentSessionRepository::new(conn)
        .find_by_id(sid)
        .expect("find")
        .expect("record")
}

pub(super) fn phases(events: &[DeleteProgressEvent]) -> Vec<P> {
    events.iter().map(|event| event.phase).collect()
}

pub(super) fn assert_common_fields(
    events: &[DeleteProgressEvent],
    project_id: i64,
    session_id: i64,
) {
    let expected_steps = phases(events);
    for event in events {
        assert_eq!(event.scope, S::StandaloneSession);
        assert_eq!(event.project_id, project_id);
        assert_eq!(event.issue_id, None);
        assert_eq!(event.session_id, Some(session_id));
        assert_eq!(event.steps, expected_steps);
    }
}

fn start_standalone(
    env: &WorktreeEnv,
    profile_id: i64,
    workspace_mode: WorkspaceMode,
    pty: &PtySessionManager,
    registry: &AgentSessionRegistry,
) -> i64 {
    let service = make_service(&env.conn);
    let target_branch = (workspace_mode == WorkspaceMode::Worktree).then(|| "main".to_string());
    service
        .start_standalone_agent_session(
            &env.data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: profile_id,
                workspace_mode: Some(workspace_mode),
                target_branch,
                ..Default::default()
            },
            pty,
            registry,
            &AgentEventBroadcaster::new(),
            &OkProviderFactory,
        )
        .expect("start standalone")
        .session_id
}

pub(super) fn delete_and_capture(
    conn: &Connection,
    input: DeleteAgentSessionInput,
    pty: Option<&PtySessionManager>,
    registry: Option<&AgentSessionRegistry>,
    terminals: Option<&ProjectTerminalRegistry>,
) -> (
    Result<DeleteAgentSessionResult, CommandError>,
    Vec<DeleteProgressEvent>,
) {
    let captured = Mutex::new(Vec::<DeleteProgressEvent>::new());
    let sink = |event: DeleteProgressEvent| captured.lock().expect("lock").push(event);
    let res = make_service(conn).delete_standalone_session_with_all_runtimes_and_progress(
        input,
        pty,
        registry,
        terminals,
        Some(&sink),
    );
    (res, captured.into_inner().expect("inner"))
}

pub(super) fn input_for(
    project_id: i64,
    session_id: i64,
    delete_worktree: bool,
) -> DeleteAgentSessionInput {
    DeleteAgentSessionInput {
        project_id,
        session_id,
        delete_worktree,
    }
}

#[test]
fn standalone_delete_missing_session_emits_no_events() {
    let env = setup_worktree_env();
    let (res, events) = delete_and_capture(&env.conn, input_for(1, 999, false), None, None, None);
    let err = res.expect_err("missing session must fail");
    assert_eq!(err.code, CommandErrorCode::IssueNotFound);
    assert_eq!(err.reason.as_deref(), Some("sessionNotFound"));
    assert!(events.is_empty());
}

#[test]
fn standalone_delete_linked_session_error_emits_no_events() {
    let env = setup_worktree_env();
    seed_issue(&env.conn, 1, 10, "running");
    seed_session_with_log(
        &env.conn,
        &env.data_dir,
        50,
        1,
        Some(10),
        &env.repo.to_string_lossy(),
        "running",
    );
    let (res, events) = delete_and_capture(&env.conn, input_for(1, 50, false), None, None, None);
    let err = res.expect_err("linked session must fail");
    assert_eq!(err.reason.as_deref(), Some("linkedSessionCannotDelete"));
    assert!(events.is_empty());
}

#[test]
fn standalone_delete_running_turn_error_emits_no_events() {
    let env = setup_worktree_env();
    let (pty, registry) = (PtySessionManager::new(), AgentSessionRegistry::new());
    let sid = start_standalone(&env, 101, WorkspaceMode::Worktree, &pty, &registry);
    env.conn
        .execute(
            "UPDATE agent_sessions SET status = 'running', is_turn_running = 1 WHERE id = ?1",
            params![sid],
        )
        .expect("mark turn running");
    let (res, events) = delete_and_capture(
        &env.conn,
        input_for(1, sid, true),
        Some(&pty),
        Some(&registry),
        None,
    );
    let err = res.expect_err("running turn must block delete");
    assert_eq!(err.reason.as_deref(), Some("standaloneWorktreeTurnRunning"));
    assert!(events.is_empty());
    stop_handle(&registry, sid);
}

#[test]
fn standalone_delete_no_runtime_no_worktree_emits_record_and_storage() {
    let env = setup_worktree_env();
    seed_session_with_log(
        &env.conn,
        &env.data_dir,
        55,
        1,
        None,
        &env.repo.to_string_lossy(),
        "closed",
    );
    let (res, events) = delete_and_capture(&env.conn, input_for(1, 55, false), None, None, None);
    res.expect("delete standalone");
    assert_eq!(phases(&events), vec![P::DeletingRecord, P::CleaningStorage]);
    assert_common_fields(&events, 1, 55);
    assert!(events.iter().all(|event| event.detail.is_none()));
}

#[test]
fn standalone_delete_with_pty_runtime_emits_stopping_runtime_first() {
    let _pty_guard = pty_test_lock();
    let env = setup_worktree_env();
    let script = env.temp.path().join("fake-tui.sh");
    fs::write(&script, "#!/bin/sh\nsleep 30\n").expect("write script");
    let mut perms = fs::metadata(&script).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&script, perms).expect("chmod");
    env.conn
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, \
             dangerous, default_skill, prompt_template, del, display_mode, enabled) \
             VALUES (102, 'Codex TUI', 'codex', ?1, 'project', 1, 'full-access', 1, '', '', 0, 'tui', 1)",
            params![script.to_string_lossy().to_string()],
        )
        .expect("insert tui profile");
    let (pty, registry, terminals) = (
        PtySessionManager::new(),
        AgentSessionRegistry::new(),
        ProjectTerminalRegistry::new(),
    );
    let sid = start_standalone(&env, 102, WorkspaceMode::CurrentBranch, &pty, &registry);
    assert!(pty.contains(sid));
    assert!(!registry.contains(sid));
    assert!(!terminals.has_temporary_sessions_for_agent_session(sid));

    let (res, events) = delete_and_capture(
        &env.conn,
        input_for(1, sid, false),
        Some(&pty),
        Some(&registry),
        Some(&terminals),
    );
    res.expect("delete pty standalone");
    assert_eq!(
        phases(&events),
        vec![P::StoppingRuntime, P::DeletingRecord, P::CleaningStorage]
    );
    assert_common_fields(&events, 1, sid);
}

#[test]
fn standalone_delete_with_agent_handle_runtime_emits_stopping_runtime_first() {
    let env = setup_worktree_env();
    let (pty, registry, terminals) = (
        PtySessionManager::new(),
        AgentSessionRegistry::new(),
        ProjectTerminalRegistry::new(),
    );
    let sid = start_standalone(&env, 101, WorkspaceMode::CurrentBranch, &pty, &registry);
    assert!(!pty.contains(sid));
    assert!(registry.contains(sid));
    assert!(!terminals.has_temporary_sessions_for_agent_session(sid));

    let (res, events) = delete_and_capture(
        &env.conn,
        input_for(1, sid, false),
        Some(&pty),
        Some(&registry),
        Some(&terminals),
    );
    res.expect("delete handle standalone");
    assert_eq!(
        phases(&events),
        vec![P::StoppingRuntime, P::DeletingRecord, P::CleaningStorage]
    );
    assert_common_fields(&events, 1, sid);
}

#[test]
fn standalone_delete_with_temporary_terminal_emits_stopping_runtime_only_when_pty_present() {
    let _pty_guard = pty_test_lock();
    let temp = tempdir().expect("temp");
    let (data_dir, repo_dir) = (temp.path().join("data"), temp.path().join("repo"));
    fs::create_dir_all(repo_dir.join(".git")).expect("create git dir");
    let project = ProjectService::create_project_in_data_dir(
        &data_dir,
        CreateProjectInput {
            name: "repo".to_string(),
            repo_path: repo_dir.to_string_lossy().to_string(),
            worktree_location: ProjectWorktreeLocation::RepoSibling,
            worktree_setup_command: String::new(),
            ..Default::default()
        },
    )
    .expect("create project");
    let database = DatabaseConfig::new(&data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, \
             dangerous, default_skill, prompt_template, del, display_mode, enabled) \
             VALUES (101, 'Codex', 'codex', 'codex', 'project', ?1, 'full-access', 1, '', '', 0, 'json', 1)",
            params![project.id],
        )
        .expect("insert profile");
    let repo_str = repo_dir.to_string_lossy().to_string();
    let (pty, terminals) = (PtySessionManager::new(), ProjectTerminalRegistry::new());
    let mut created_ids = Vec::new();
    for sid in [77_i64, 78_i64] {
        seed_session_with_log(
            &database.connection,
            &data_dir,
            sid,
            project.id,
            None,
            &repo_str,
            "stopped",
        );
        let created =
            ProjectTerminalService::create_temporary_terminal_for_agent_session_in_data_dir(
                &data_dir,
                CreateTemporaryProjectTerminalInput {
                    project_id: project.id,
                    agent_session_id: sid,
                },
                &terminals,
                &pty,
            )
            .expect("create temp terminal");
        created_ids.push(created.session_id);
    }

    assert!(terminals.has_temporary_sessions_for_agent_session(77));
    assert!(terminals.has_temporary_sessions_for_agent_session(78));
    assert!(!terminals.has_temporary_sessions_for_agent_session(999));
    let non_temp_sid = terminals.register_for_test_session(project.id, 1, true);
    assert!(terminals.contains_session(non_temp_sid));
    assert!(!terminals.has_temporary_sessions_for_agent_session(1));
    let non_temp_with_agent = terminals.register_for_test_session(project.id, 1, true);
    terminals.set_test_session_agent(non_temp_with_agent, Some(900));
    assert!(!terminals.has_temporary_sessions_for_agent_session(900));

    let (res_77, events_77) = delete_and_capture(
        &database.connection,
        input_for(project.id, 77, false),
        Some(&pty),
        None,
        Some(&terminals),
    );
    res_77.expect("delete 77 with pty");
    assert_eq!(
        phases(&events_77),
        vec![P::StoppingRuntime, P::DeletingRecord, P::CleaningStorage]
    );
    assert_common_fields(&events_77, project.id, 77);
    assert!(!pty.contains(created_ids[0]));

    let (res_78, events_78) = delete_and_capture(
        &database.connection,
        input_for(project.id, 78, false),
        None,
        None,
        Some(&terminals),
    );
    res_78.expect("delete 78 without pty");
    assert_eq!(
        phases(&events_78),
        vec![P::DeletingRecord, P::CleaningStorage]
    );
    assert_common_fields(&events_78, project.id, 78);
    let _ = pty.kill_and_wait(created_ids[1]);
}

#[test]
fn standalone_delete_with_managed_worktree_emits_cleaning_worktree_with_branch() {
    let env = setup_worktree_env();
    let (pty, registry) = (PtySessionManager::new(), AgentSessionRegistry::new());
    let sid = start_standalone(&env, 101, WorkspaceMode::Worktree, &pty, &registry);
    let wt_branch = session_record(&env.conn, sid)
        .workspace_branch
        .expect("branch");
    stop_handle(&registry, sid);

    let (res, events) = delete_and_capture(
        &env.conn,
        input_for(1, sid, true),
        Some(&pty),
        Some(&registry),
        None,
    );
    res.expect("delete standalone wt");
    assert_eq!(
        phases(&events),
        vec![P::CleaningWorktree, P::DeletingRecord, P::CleaningStorage]
    );
    assert_common_fields(&events, 1, sid);
    assert_eq!(events[0].detail.as_deref(), Some(wt_branch.as_str()));
    assert!(events[1].detail.is_none());
    assert!(events[2].detail.is_none());
}

#[test]
fn standalone_delete_with_shared_worktree_skips_cleaning_worktree() {
    let env = setup_worktree_env();
    let (pty, registry) = (PtySessionManager::new(), AgentSessionRegistry::new());
    let sid = start_standalone(&env, 101, WorkspaceMode::Worktree, &pty, &registry);
    let wt_path = session_record(&env.conn, sid)
        .workspace_path
        .expect("wt path");
    seed_session_with_log(&env.conn, &env.data_dir, 901, 1, None, &wt_path, "running");
    let tx = env.conn.unchecked_transaction().expect("tx");
    WorktreeRefcountRepository::acquire_lease_by_path_in_transaction(&tx, &wt_path, 901, 100)
        .expect("attach sibling lease");
    tx.commit().expect("commit");
    stop_handle(&registry, sid);

    let (res, events) = delete_and_capture(
        &env.conn,
        input_for(1, sid, true),
        Some(&pty),
        Some(&registry),
        None,
    );
    res.expect("delete standalone with shared wt");
    assert_eq!(phases(&events), vec![P::DeletingRecord, P::CleaningStorage]);
    assert_common_fields(&events, 1, sid);
    assert!(Path::new(&wt_path).is_dir());
}

#[test]
fn standalone_delete_worktree_failure_stops_before_deleting_record() {
    let env = setup_worktree_env();
    let (pty, registry) = (PtySessionManager::new(), AgentSessionRegistry::new());
    let sid = start_standalone(&env, 101, WorkspaceMode::Worktree, &pty, &registry);
    let wt_branch = session_record(&env.conn, sid)
        .workspace_branch
        .expect("branch");
    let invalid_repo = env.temp.path().join("not-a-git-repo");
    fs::create_dir_all(&invalid_repo).expect("create non-git dir");
    env.conn
        .execute(
            "UPDATE projects SET repo_path = ?1 WHERE id = 1",
            params![invalid_repo.to_string_lossy().to_string()],
        )
        .expect("corrupt repo path");

    let (res, events) = delete_and_capture(
        &env.conn,
        input_for(1, sid, true),
        Some(&pty),
        Some(&registry),
        None,
    );
    let err = res.expect_err("worktree cleanup failure must error");
    assert_eq!(err.reason.as_deref(), Some("worktreeDeleteFailed"));
    assert_eq!(
        phases(&events),
        vec![P::StoppingRuntime, P::CleaningWorktree]
    );
    assert_eq!(events[0].scope, S::StandaloneSession);
    assert_eq!(events[0].project_id, 1);
    assert_eq!(events[0].session_id, Some(sid));
    assert_eq!(events[0].issue_id, None);
    assert_eq!(events[1].detail.as_deref(), Some(wt_branch.as_str()));
    assert_eq!(
        events[0].steps,
        vec![
            P::StoppingRuntime,
            P::CleaningWorktree,
            P::DeletingRecord,
            P::CleaningStorage,
        ]
    );
    assert!(AgentSessionRepository::new(&env.conn)
        .find_by_id(sid)
        .expect("query")
        .is_some());
}
