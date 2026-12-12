use std::path::Path;
use std::sync::Arc;

use rusqlite::params;

use super::launch::OwnedWorktreeCleanupGuard;
use super::multi_session_launch::rollback_failed_issue_session_in_transaction;
use super::multi_session_launch_tests::{
    base_input, init_git_repo, make_service, seed_issue, seed_session, setup_db,
    start_structured_issue_with_factory, OkHandle, OkProviderFactory,
};
use super::multi_session_worktree_reuse_tests::{
    session_wt_path, setup_worktree_env, worktree_input, FailingProviderFactory,
};
use super::service::SessionLaunchContext;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::db::agent_session_multi_repository::AgentSessionMultiRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::types::agent_session::{
    AgentSessionKind, AgentSessionStatus, ManagedWorktreeStatus, ResumeAgentSessionInput,
    StartAgentSessionInput, WorkspaceMode, WorktreeOwner,
};
use crate::types::errors::CommandErrorCode;
use crate::types::issue::IssueStatus;

#[test]
fn blank_workflow_run_node_id_normalizes_to_none_and_trims_non_empty_on_launch() {
    let temp = tempfile::tempdir().expect("temp");
    let repo = temp.path().join("repo");
    init_git_repo(&repo);
    let data_dir = temp.path().join("data");
    std::fs::create_dir_all(&data_dir).expect("data");
    let conn = setup_db(&repo);
    let svc = make_service(&conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());

    seed_issue(&conn, 1, 10, "running");

    let s1 = start_structured_issue_with_factory(
        &svc,
        &data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::WorkflowNode),
            workflow_run_node_id: Some("   ".to_string()),
            ..base_input(10)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("first blank node launch should succeed");

    let s2 = start_structured_issue_with_factory(
        &svc,
        &data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::WorkflowNode),
            workflow_run_node_id: Some("\t  ".to_string()),
            ..base_input(10)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("second blank node launch must not collide");

    let repo_session = AgentSessionRepository::new(&conn);
    assert_eq!(
        repo_session
            .find_by_id(s1.session_id)
            .expect("find s1")
            .expect("s1")
            .workflow_run_node_id,
        None
    );
    assert_eq!(
        repo_session
            .find_by_id(s2.session_id)
            .expect("find s2")
            .expect("s2")
            .workflow_run_node_id,
        None
    );

    let s3 = start_structured_issue_with_factory(
        &svc,
        &data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::WorkflowNode),
            workflow_run_node_id: Some("  node-trim  ".to_string()),
            ..base_input(10)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("trimmed node launch should succeed");
    assert_eq!(
        repo_session
            .find_by_id(s3.session_id)
            .expect("find s3")
            .expect("s3")
            .workflow_run_node_id
            .as_deref(),
        Some("node-trim")
    );

    conn.execute(
        "UPDATE agent_sessions SET status = 'stopped' WHERE id = ?1",
        params![s3.session_id],
    )
    .expect("stop s3");
    let dup_stopped = start_structured_issue_with_factory(
        &svc,
        &data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::WorkflowNode),
            workflow_run_node_id: Some("node-trim".to_string()),
            ..base_input(10)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect_err("stopped workflow_run_node_id session must still dedupe");
    assert_eq!(
        dup_stopped.code,
        CommandErrorCode::AgentSessionAlreadyExists
    );
}

#[test]
fn soft_deleted_parent_session_returns_parent_session_not_found() {
    let temp = tempfile::tempdir().expect("temp");
    let repo = temp.path().join("repo");
    init_git_repo(&repo);
    let data_dir = temp.path().join("data");
    std::fs::create_dir_all(&data_dir).expect("data");
    let conn = setup_db(&repo);
    let svc = make_service(&conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());

    seed_issue(&conn, 1, 15, "running");
    seed_session(&conn, 150, 1, Some(15), "running", None);
    conn.execute("UPDATE agent_sessions SET del = 1 WHERE id = 150", [])
        .expect("soft delete parent");

    let err = start_structured_issue_with_factory(
        &svc,
        &data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::Subagent),
            parent_session_id: Some(150),
            ..base_input(15)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect_err("soft-deleted parent must fail");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("parentSessionNotFound"));
}

#[test]
fn rollback_issue_tui_start_releases_lease_and_preserves_running_sibling_and_worktree() {
    let _pty_lock = pty_test_lock();
    let env = setup_worktree_env();
    let svc = make_service(&env.conn);
    let pty = PtySessionManager::new();
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());
    seed_issue(&env.conn, 1, 20, "backlog");

    let s1 = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        worktree_input(20, None),
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("s1 start");
    let wt_path = session_wt_path(&env.conn, s1.session_id);

    env.conn
        .execute(
            "INSERT INTO agent_profiles (
                id, name, agent_type, command, scope, project_id, mode, dangerous,
                default_skill, prompt_template, display_mode, del
             ) VALUES (
                102, 'Broken TUI', 'codex', '/nonexistent/redwhisk-missing-tui',
                'project', 1, 'full-auto', 1, '', '', 'tui', 0
             )",
            [],
        )
        .expect("insert tui profile");

    let err = svc
        .start_agent_session_with_runtime(
            &env.data_dir,
            StartAgentSessionInput {
                agent_profile_id: 102,
                session_kind: Some(AgentSessionKind::Subagent),
                parent_session_id: Some(s1.session_id),
                ..worktree_input(20, None)
            },
            &pty,
            &registry,
            &broadcaster,
        )
        .expect_err("missing tui binary must fail and rollback");
    assert!(!err.message.is_empty());

    let issue = IssueRepository::new(&env.conn)
        .find_by_id(20)
        .expect("find issue")
        .expect("issue");
    assert_eq!(issue.status, IssueStatus::Running);
    assert!(Path::new(&wt_path).is_dir());

    let remaining = AgentSessionMultiRepository::new(&env.conn)
        .list_non_deleted_by_issue_id(20)
        .expect("list");
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].id, s1.session_id);

    let ref_repo = WorktreeRefcountRepository::new(&env.conn);
    let mw = ref_repo
        .find_by_workspace_path(&wt_path)
        .expect("mw")
        .expect("row");
    assert_eq!(mw.ref_count, 1);
    assert_eq!(mw.status, ManagedWorktreeStatus::Active);
    assert_eq!(
        ref_repo.list_active_session_ids(mw.id).expect("ids"),
        vec![s1.session_id]
    );
}

#[test]
fn rollback_of_review_rework_with_reused_worktree_preserves_disk_even_when_refcount_zero() {
    let env = setup_worktree_env();
    let svc = make_service(&env.conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());
    seed_issue(&env.conn, 1, 25, "backlog");

    let s1 = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        worktree_input(25, None),
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("s1 start");
    let wt_path = session_wt_path(&env.conn, s1.session_id);

    {
        let tx = env.conn.unchecked_transaction().expect("tx");
        tx.execute(
            "UPDATE agent_sessions SET status = 'closed', closed_at = 500 WHERE id = ?1",
            params![s1.session_id],
        )
        .expect("close s1");
        tx.execute("UPDATE issues SET status = 'review' WHERE id = 25", [])
            .expect("review");
        WorktreeRefcountRepository::release_lease_for_session_in_transaction(
            &tx,
            s1.session_id,
            500,
        )
        .expect("release");
        tx.commit().expect("commit");
    }

    let err = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        StartAgentSessionInput {
            reuse_existing_worktree: true,
            ..worktree_input(25, None)
        },
        &registry,
        &broadcaster,
        &FailingProviderFactory,
    )
    .expect_err("rework provider failure must fail");
    assert_eq!(err.code, CommandErrorCode::AgentSessionNotRunning);

    let ref_repo = WorktreeRefcountRepository::new(&env.conn);
    let mw = ref_repo
        .find_by_workspace_path(&wt_path)
        .expect("mw")
        .expect("row");
    assert_eq!(mw.ref_count, 0);
    assert_eq!(mw.status, ManagedWorktreeStatus::Released);
    assert!(
        Path::new(&wt_path).is_dir(),
        "reused worktree must stay on disk even when ref_count returns to 0"
    );
}

#[test]
fn owned_worktree_cleanup_guard_skips_disk_delete_when_non_reused_path_has_active_refs() {
    let env = setup_worktree_env();
    let svc = make_service(&env.conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());
    seed_issue(&env.conn, 1, 30, "backlog");

    let s1 = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        worktree_input(30, None),
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("s1 start");
    let s1_rec = AgentSessionRepository::new(&env.conn)
        .find_by_id(s1.session_id)
        .expect("find")
        .expect("record");
    let wt_path = s1_rec.workspace_path.clone().expect("wt_path");

    let profile = svc
        .agent_profile_repository
        .find_profile_by_id(101)
        .expect("profile")
        .expect("row");
    let launch = SessionLaunchContext {
        profile,
        working_dir: wt_path.clone(),
        log_path: s1_rec.log_path,
        command_snapshot: s1_rec.command_snapshot,
        started_at: 200,
        workspace_mode: WorkspaceMode::Worktree,
        target_branch: s1_rec.target_branch,
        workspace_branch: s1_rec.workspace_branch,
        workspace_path: Some(wt_path.clone()),
        origin_branch: s1_rec.origin_branch,
        worktree_owner: WorktreeOwner::Redwhisk,
        worktree_root_path: s1_rec.worktree_root_path,
        worktree_setup_command: None,
        reused_existing_worktree: false,
    };

    {
        let _guard = OwnedWorktreeCleanupGuard::new(&svc, 1, &launch);
    }

    assert!(
        Path::new(&wt_path).is_dir(),
        "active refs > 0 must block disk cleanup even when reused_existing_worktree is false"
    );
    let mw = WorktreeRefcountRepository::new(&env.conn)
        .find_by_workspace_path(&wt_path)
        .expect("mw")
        .expect("row");
    assert_eq!(mw.ref_count, 1);
    assert_eq!(mw.status, ManagedWorktreeStatus::Active);
}

#[test]
fn rollback_failed_issue_session_preserves_running_status_when_backlog_has_active_sibling() {
    let env = setup_worktree_env();
    seed_issue(&env.conn, 1, 35, "running");
    seed_session(&env.conn, 351, 1, Some(35), "running", None);
    seed_session(&env.conn, 352, 1, Some(35), "running", None);

    {
        let tx = env.conn.unchecked_transaction().expect("tx");
        rollback_failed_issue_session_in_transaction(&tx, 1, 35, 352, IssueStatus::Backlog, 900)
            .expect("rollback");
        tx.commit().expect("commit");
    }

    let issue = IssueRepository::new(&env.conn)
        .find_by_id(35)
        .expect("find")
        .expect("issue");
    assert_eq!(issue.status, IssueStatus::Running);
    assert!(AgentSessionRepository::new(&env.conn)
        .find_by_id(352)
        .expect("find")
        .is_none());
}

#[test]
fn resume_agent_session_reopen_completed_in_worktree_mode_restores_closed_lease() {
    let env = setup_worktree_env();
    let svc = make_service(&env.conn);
    let pty = PtySessionManager::new();
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());
    seed_issue(&env.conn, 1, 40, "backlog");

    let s1 = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        worktree_input(40, None),
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("s1 start");
    let wt_path = session_wt_path(&env.conn, s1.session_id);

    {
        let tx = env.conn.unchecked_transaction().expect("tx");
        tx.execute(
            "UPDATE agent_sessions SET status = 'closed', closed_at = 800 WHERE id = ?1",
            params![s1.session_id],
        )
        .expect("close s1");
        tx.execute("UPDATE issues SET status = 'completed' WHERE id = 40", [])
            .expect("complete issue");
        WorktreeRefcountRepository::release_lease_for_session_in_transaction(
            &tx,
            s1.session_id,
            800,
        )
        .expect("release");
        tx.commit().expect("commit");
    }

    registry.register(1, s1.session_id, Arc::new(OkHandle));
    svc.resume_agent_session(
        &env.data_dir,
        ResumeAgentSessionInput {
            project_id: 1,
            session_id: s1.session_id,
            reopen_completed: true,
            workspace_branch: None,
        },
        &registry,
        &broadcaster,
        &pty,
    )
    .expect("reopen completed worktree session must restore lease");

    let issue = IssueRepository::new(&env.conn)
        .find_by_id(40)
        .expect("find")
        .expect("issue");
    assert_eq!(issue.status, IssueStatus::Running);
    let session = AgentSessionRepository::new(&env.conn)
        .find_by_id(s1.session_id)
        .expect("find")
        .expect("session");
    assert_eq!(session.status, AgentSessionStatus::Running);
    assert_eq!(session.closed_at, None);

    let ref_repo = WorktreeRefcountRepository::new(&env.conn);
    let mw = ref_repo
        .find_by_workspace_path(&wt_path)
        .expect("mw")
        .expect("row");
    assert_eq!(mw.ref_count, 1);
    assert_eq!(mw.status, ManagedWorktreeStatus::Active);
    assert_eq!(
        ref_repo.list_active_session_ids(mw.id).expect("ids"),
        vec![s1.session_id]
    );
}
