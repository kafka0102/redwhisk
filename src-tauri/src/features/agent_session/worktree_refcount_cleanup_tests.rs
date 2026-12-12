use std::path::Path;

use rusqlite::params;

use super::multi_session_launch_tests::{
    base_input, make_service, seed_issue, start_structured_issue_with_factory, OkProviderFactory,
};
use super::multi_session_worktree_reuse_tests::{setup_worktree_env, worktree_input, WorktreeEnv};
use super::workspace::SessionWorkspaceService;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_stage_repository::IssueStageRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::worktree_refcount_repository::{ManagedWorktreeRecord, WorktreeRefcountRepository};
use crate::types::agent_session::{
    AgentSessionKind, AgentSessionStatus, DeleteAgentSessionInput, ManagedWorktreeStatus,
    StartAgentSessionInput, StartStandaloneAgentSessionInput, WorkspaceMode,
};
use crate::types::agent_session_standalone_complete::CompleteStandaloneAgentSessionInput;
use crate::types::errors::CommandErrorCode;
use crate::types::issue::DeleteIssueWorktreeInput;
use crate::types::issue_completion::CompleteIssueFlowAction;
use crate::types::session_workspace::ProjectWorkspaceInput;

fn start_session(
    service: &super::service::AgentSessionService<'_>,
    data_dir: &Path,
    input: StartAgentSessionInput,
) -> i64 {
    start_structured_issue_with_factory(
        service,
        data_dir,
        input,
        &AgentSessionRegistry::new(),
        &AgentEventBroadcaster::new(),
        &OkProviderFactory,
    )
    .expect("start session")
    .session_id
}

fn start_two_shared_worktree_sessions(
    env: &WorktreeEnv,
    issue_id: i64,
) -> (i64, i64, String, String) {
    seed_issue(&env.conn, 1, issue_id, "backlog");
    let service = make_service(&env.conn);
    let s1_id = start_session(&service, &env.data_dir, worktree_input(issue_id, None));
    let s2_id = start_session(
        &service,
        &env.data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::Subagent),
            parent_session_id: Some(s1_id),
            reuse_existing_worktree: true,
            ..worktree_input(issue_id, None)
        },
    );
    let rec = AgentSessionRepository::new(&env.conn)
        .find_by_id(s1_id)
        .unwrap()
        .unwrap();
    let wt_path = rec.workspace_path.expect("workspace_path");
    let wt_branch = rec.workspace_branch.expect("workspace_branch");
    assert_eq!(active_refs(env, &wt_path), 2);
    (s1_id, s2_id, wt_path, wt_branch)
}

fn branch_exists(repo_path: &Path, branch: &str) -> bool {
    let output = std::process::Command::new("git")
        .args(["branch", "--list", branch])
        .current_dir(repo_path)
        .output()
        .expect("git branch --list");
    !String::from_utf8_lossy(&output.stdout).trim().is_empty()
}

fn active_refs(env: &WorktreeEnv, wt_path: &str) -> i64 {
    WorktreeRefcountRepository::new(&env.conn)
        .count_active_refs_by_workspace_path(wt_path)
        .expect("count refs")
}

fn close_session_in_tx(env: &WorktreeEnv, session_id: i64, ts: i64) {
    let tx = env.conn.unchecked_transaction().expect("tx");
    AgentSessionRepository::mark_terminated_in_transaction(
        &tx,
        session_id,
        AgentSessionStatus::Closed,
        ts,
    )
    .expect("close session");
    tx.commit().expect("commit");
}

fn find_managed_wt(env: &WorktreeEnv, wt_path: &str) -> ManagedWorktreeRecord {
    WorktreeRefcountRepository::new(&env.conn)
        .find_by_workspace_path(wt_path)
        .expect("find wt")
        .expect("wt row")
}

#[test]
fn closed_and_soft_delete_release_lease_while_stopped_and_crashed_keep_lease() {
    let env = setup_worktree_env();
    seed_issue(&env.conn, 1, 10, "backlog");
    let service = make_service(&env.conn);
    let s1_id = start_session(&service, &env.data_dir, worktree_input(10, None));
    let wt_path = AgentSessionRepository::new(&env.conn)
        .find_by_id(s1_id)
        .unwrap()
        .unwrap()
        .workspace_path
        .expect("wt path");

    // Stopped & Crashed keep lease
    let tx = env.conn.unchecked_transaction().expect("tx");
    AgentSessionRepository::mark_terminated_in_transaction(
        &tx,
        s1_id,
        AgentSessionStatus::Stopped,
        1000,
    )
    .unwrap();
    tx.commit().unwrap();
    assert_eq!(active_refs(&env, &wt_path), 1);

    env.conn
        .execute(
            "UPDATE agent_sessions SET status = 'running', closed_at = NULL WHERE id = ?1",
            params![s1_id],
        )
        .unwrap();
    let tx = env.conn.unchecked_transaction().expect("tx");
    AgentSessionRepository::mark_terminated_without_fetch_in_transaction(
        &tx,
        s1_id,
        AgentSessionStatus::Crashed,
        1100,
    )
    .unwrap();
    tx.commit().unwrap();
    assert_eq!(active_refs(&env, &wt_path), 1);

    // close_non_closed_session_in_transaction releases lease
    let tx = env.conn.unchecked_transaction().expect("tx");
    IssueStageRepository::close_non_closed_session_in_transaction(&tx, s1_id, 1200).unwrap();
    tx.commit().unwrap();
    let wt = find_managed_wt(&env, &wt_path);
    assert_eq!(wt.ref_count, 0);
    assert_eq!(wt.status, ManagedWorktreeStatus::Released);

    // mark_terminated_in_transaction(Closed) & soft_delete_in_transaction both release lease
    for (kind, use_soft_delete, ts) in [
        (AgentSessionKind::WorkflowNode, false, 1250),
        (AgentSessionKind::Subagent, true, 1300),
    ] {
        let sid = start_session(
            &service,
            &env.data_dir,
            StartAgentSessionInput {
                session_kind: Some(kind),
                reuse_existing_worktree: true,
                ..worktree_input(10, None)
            },
        );
        assert_eq!(active_refs(&env, &wt_path), 1);
        if use_soft_delete {
            let tx = env.conn.unchecked_transaction().expect("tx");
            AgentSessionRepository::soft_delete_in_transaction(&tx, sid, ts).unwrap();
            tx.commit().unwrap();
        } else {
            close_session_in_tx(&env, sid, ts);
        }
        assert_eq!(active_refs(&env, &wt_path), 0);
    }
}

#[test]
fn delete_agent_session_linked_gate_requires_all_four_conditions() {
    let env = setup_worktree_env();
    let service = make_service(&env.conn);
    let registry = AgentSessionRegistry::new();
    let del_input = |session_id| DeleteAgentSessionInput {
        project_id: 1,
        session_id,
        delete_worktree: false,
    };

    // 1. Standalone (issue_id = None) -> allowed
    env.conn
        .execute(
            "INSERT INTO agent_sessions (
                id, project_id, number, issue_id, agent_profile_id, status, attention,
                working_dir, command_snapshot, prompt_snapshot, workspace_mode,
                log_path, display_mode, session_kind, list_inserted_at, last_active_at, started_at, del
             ) VALUES (501, 1, 1, NULL, 101, 'running', 'none', '/tmp', 'codex', 'p', 'current_branch',
                       '/tmp/s501.jsonl', 'json', 'standalone', 100, 100, 100, 0)",
            [],
        )
        .expect("seed standalone");
    service
        .delete_standalone_session_with_runtime(del_input(501), None, Some(&registry))
        .expect("standalone deletable");

    // 2. SingleExecution + running + sole session -> rejected with linkedSessionCannotDelete
    seed_issue(&env.conn, 1, 20, "backlog");
    let s_sole_id = start_session(&service, &env.data_dir, base_input(20));
    let err = service
        .delete_standalone_session_with_runtime(del_input(s_sole_id), None, Some(&registry))
        .expect_err("sole active single_execution must be rejected");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("linkedSessionCannotDelete"));

    // 3. SingleExecution + running + has sibling -> allowed; then 4. sole Subagent -> allowed
    let s_sub_id = start_session(
        &service,
        &env.data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::Subagent),
            parent_session_id: Some(s_sole_id),
            ..base_input(20)
        },
    );
    service
        .delete_standalone_session_with_runtime(del_input(s_sole_id), None, Some(&registry))
        .expect("single_execution with sibling deletable");
    service
        .delete_standalone_session_with_runtime(del_input(s_sub_id), None, Some(&registry))
        .expect("subagent sole session deletable");

    // 5. Closed sole SingleExecution -> allowed
    seed_issue(&env.conn, 1, 21, "backlog");
    let s_closed_id = start_session(&service, &env.data_dir, base_input(21));
    close_session_in_tx(&env, s_closed_id, 2000);
    service
        .delete_standalone_session_with_runtime(del_input(s_closed_id), None, Some(&registry))
        .expect("closed sole single_execution deletable");
}

#[test]
fn delete_agent_session_shared_worktree_protects_sibling_until_last_session() {
    let env = setup_worktree_env();
    let (s1_id, s2_id, wt_path, wt_branch) = start_two_shared_worktree_sessions(&env, 30);
    let service = make_service(&env.conn);
    let registry = AgentSessionRegistry::new();

    service
        .delete_standalone_session_with_runtime(
            DeleteAgentSessionInput {
                project_id: 1,
                session_id: s2_id,
                delete_worktree: true,
            },
            None,
            Some(&registry),
        )
        .expect("delete s2");
    assert!(AgentSessionRepository::new(&env.conn)
        .find_by_id(s2_id)
        .unwrap()
        .is_none());
    let s1_after = AgentSessionRepository::new(&env.conn)
        .find_by_id(s1_id)
        .unwrap()
        .unwrap();
    assert_eq!(s1_after.status, AgentSessionStatus::Running);
    assert!(Path::new(&wt_path).exists() && branch_exists(&env.repo, &wt_branch));
    assert_eq!(active_refs(&env, &wt_path), 1);

    close_session_in_tx(&env, s1_id, 2000);

    service
        .delete_standalone_session_with_runtime(
            DeleteAgentSessionInput {
                project_id: 1,
                session_id: s1_id,
                delete_worktree: true,
            },
            None,
            Some(&registry),
        )
        .expect("delete s1");
    assert!(!Path::new(&wt_path).exists() && !branch_exists(&env.repo, &wt_branch));
    let wt = find_managed_wt(&env, &wt_path);
    assert_eq!(wt.ref_count, 0);
    assert_eq!(wt.status, ManagedWorktreeStatus::Cleaned);
}

#[test]
fn delete_issue_worktree_and_delete_worktree_reject_worktree_in_use_then_mark_cleaned() {
    let mut env = setup_worktree_env();
    env.repo = std::fs::canonicalize(&env.repo).expect("canonical repo");
    env.conn
        .execute(
            "UPDATE projects SET repo_path = ?1 WHERE id = 1",
            params![env.repo.to_string_lossy().to_string()],
        )
        .expect("update canonical repo");
    let (s1_id, s2_id, wt_canonical, _) = start_two_shared_worktree_sessions(&env, 40);
    let service = make_service(&env.conn);
    let ws_service = SessionWorkspaceService::new(
        ProjectRepository::new(&env.conn),
        AgentSessionRepository::new(&env.conn),
    );

    let err_issue_wt = service
        .delete_issue_worktree(DeleteIssueWorktreeInput {
            project_id: 1,
            issue_id: 40,
        })
        .expect_err("delete_issue_worktree should reject worktreeInUse");
    assert_eq!(err_issue_wt.reason.as_deref(), Some("worktreeInUse"));
    assert!(Path::new(&wt_canonical).exists());

    let err_ws_wt = ws_service
        .delete_worktree(ProjectWorkspaceInput {
            project_id: 1,
            session_id: None,
            workspace_path: Some(wt_canonical.clone()),
            limit: None,
            offset: None,
            directory_path: None,
        })
        .expect_err("delete_worktree should reject worktreeInUse");
    assert_eq!(err_ws_wt.reason.as_deref(), Some("worktreeInUse"));
    assert!(Path::new(&wt_canonical).exists());

    close_session_in_tx(&env, s1_id, 3000);
    close_session_in_tx(&env, s2_id, 3001);

    let res = service
        .delete_issue_worktree(DeleteIssueWorktreeInput {
            project_id: 1,
            issue_id: 40,
        })
        .expect("delete_issue_worktree after release");
    assert!(res.deleted);
    assert!(!Path::new(&wt_canonical).exists());
    assert_eq!(
        find_managed_wt(&env, &wt_canonical).status,
        ManagedWorktreeStatus::Cleaned
    );
}

#[test]
fn standalone_complete_reconcile_marks_managed_worktree_cleaned() {
    let env = setup_worktree_env();
    let service = make_service(&env.conn);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();

    let started = service
        .start_standalone_agent_session_with_runtime_progress(
            &env.data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 101,
                title: Some("Standalone WT".to_string()),
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("main".to_string()),
                worktree_setup_command: None,
                model: None,
                initial_prompt: None,
                initial_attachments: None,
                request_id: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &OkProviderFactory,
            None,
        )
        .expect("start standalone");
    let wt_path = AgentSessionRepository::new(&env.conn)
        .find_by_id(started.session_id)
        .unwrap()
        .unwrap()
        .workspace_path
        .unwrap();
    assert_eq!(active_refs(&env, &wt_path), 1);

    let comp = service
        .complete_standalone_agent_session(
            &env.data_dir,
            CompleteStandaloneAgentSessionInput {
                project_id: 1,
                session_id: started.session_id,
                dirty_decision: None,
                ignore_dirty: None,
                branch_name: None,
                actual_path: None,
                continue_after_commit: None,
                worktree_cleanup_decision: None,
            },
            &pty,
            &registry,
            None,
        )
        .expect("complete standalone");
    assert_eq!(comp.action, CompleteIssueFlowAction::Completed);
    assert!(comp.worktree_cleaned);
    let wt = find_managed_wt(&env, &wt_path);
    assert_eq!(wt.ref_count, 0);
    assert_eq!(wt.status, ManagedWorktreeStatus::Cleaned);
}
