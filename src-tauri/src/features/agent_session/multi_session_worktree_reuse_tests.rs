use std::path::{Path, PathBuf};
use std::sync::Arc;

use rusqlite::{params, Connection};
use tempfile::TempDir;

use super::multi_session_launch_tests::{
    base_input, init_git_repo, make_service, seed_issue, setup_db,
    start_structured_issue_with_factory, OkHandle, OkProviderFactory,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::AgentSessionError;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::git::worktree_name::issue_worktree_base_name;
use crate::types::agent_session::{
    AgentSessionKind, ManagedWorktreeStatus, ResumeAgentSessionInput, StartAgentSessionInput,
    StartStandaloneAgentSessionInput, WorkspaceMode,
};
use crate::types::errors::CommandErrorCode;
use crate::types::issue::IssueStatus;

pub(super) struct FailingProviderFactory;

impl AgentSessionProviderFactory for FailingProviderFactory {
    fn start(&self, _: AgentSessionStartRequest) -> Result<StartedSession, AgentSessionError> {
        Err(AgentSessionError::NotRunning(
            "provider crashed".to_string(),
        ))
    }
}

pub(super) struct WorktreeEnv {
    pub(super) temp: TempDir,
    pub(super) repo: PathBuf,
    pub(super) data_dir: PathBuf,
    pub(super) conn: Connection,
}

pub(super) fn setup_worktree_env() -> WorktreeEnv {
    let temp = tempfile::tempdir().expect("temp");
    let repo = temp.path().join("repo");
    init_git_repo(&repo);
    let data_dir = temp.path().join("data");
    std::fs::create_dir_all(&data_dir).expect("data");
    let conn = setup_db(&repo);
    WorktreeEnv {
        temp,
        repo,
        data_dir,
        conn,
    }
}

pub(super) fn worktree_input(issue_id: i64, setup_cmd: Option<&str>) -> StartAgentSessionInput {
    StartAgentSessionInput {
        workspace_mode: Some(WorkspaceMode::Worktree),
        target_branch: Some("main".to_string()),
        worktree_setup_command: setup_cmd.map(str::to_string),
        ..base_input(issue_id)
    }
}

fn standalone_worktree_input(title: &str) -> StartStandaloneAgentSessionInput {
    StartStandaloneAgentSessionInput {
        project_id: 1,
        agent_profile_id: 101,
        title: Some(title.to_string()),
        workspace_mode: Some(WorkspaceMode::Worktree),
        target_branch: Some("main".to_string()),
        worktree_setup_command: None,
        model: None,
        initial_prompt: None,
        initial_attachments: None,
        request_id: None,
        ..Default::default()
    }
}

pub(super) fn session_wt_path(conn: &Connection, session_id: i64) -> String {
    AgentSessionRepository::new(conn)
        .find_by_id(session_id)
        .expect("find session")
        .expect("session record")
        .workspace_path
        .expect("workspace_path")
}

#[test]
fn multi_session_worktree_reuse_increments_refcount_and_skips_setup_command() {
    let env = setup_worktree_env();
    let svc = make_service(&env.conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());
    seed_issue(&env.conn, 1, 10, "backlog");

    let setup_cmd = "echo ran >> setup-runs.txt";
    let s1 = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        worktree_input(10, Some(setup_cmd)),
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("s1 start");
    let wt_path = session_wt_path(&env.conn, s1.session_id);
    assert!(Path::new(&wt_path).is_dir());

    let ref_repo = WorktreeRefcountRepository::new(&env.conn);
    let mw1 = ref_repo
        .find_by_workspace_path(&wt_path)
        .expect("mw1")
        .expect("row");
    assert_eq!(mw1.ref_count, 1);
    assert_eq!(mw1.status, ManagedWorktreeStatus::Active);

    let s2 = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::Subagent),
            parent_session_id: Some(s1.session_id),
            ..worktree_input(10, Some(setup_cmd))
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("s2 reuse worktree");

    let s2_rec = AgentSessionRepository::new(&env.conn)
        .find_by_id(s2.session_id)
        .expect("find s2")
        .expect("s2 rec");
    assert_eq!(s2_rec.workspace_path.as_deref(), Some(wt_path.as_str()));
    assert_eq!(s2_rec.session_kind, AgentSessionKind::Subagent);
    assert_eq!(s2_rec.parent_session_id, Some(s1.session_id));

    let mw2 = ref_repo
        .find_by_workspace_path(&wt_path)
        .expect("mw2")
        .expect("row");
    assert_eq!(mw2.ref_count, 2);
    assert_eq!(
        ref_repo.list_active_session_ids(mw2.id).expect("ids"),
        vec![s1.session_id, s2.session_id]
    );
    let marker =
        std::fs::read_to_string(Path::new(&wt_path).join("setup-runs.txt")).expect("marker");
    assert_eq!(
        marker.lines().count(),
        1,
        "setup command must not re-run on reuse"
    );
}

#[test]
fn multi_session_worktree_reuse_rejects_unknown_unmanaged_directory() {
    let env = setup_worktree_env();
    let svc = make_service(&env.conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());
    seed_issue(&env.conn, 1, 12, "backlog");

    let issue_number = IssueRepository::new(&env.conn)
        .find_by_id(12)
        .expect("find")
        .expect("issue")
        .number;
    let unknown_dir = env
        .temp
        .path()
        .join("repo.worktrees")
        .join(issue_worktree_base_name(issue_number, &env.repo));
    std::fs::create_dir_all(&unknown_dir).expect("create unmanaged dir");

    let err = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        StartAgentSessionInput {
            reuse_existing_worktree: true,
            ..worktree_input(12, None)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect_err("unmanaged dir must still return IssueWorktreeOccupied");
    assert_eq!(err.code, CommandErrorCode::IssueWorktreeOccupied);
}

#[test]
fn rework_on_review_issue_reuses_released_worktree_and_restores_refcount() {
    let env = setup_worktree_env();
    let svc = make_service(&env.conn);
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

    {
        let tx = env.conn.unchecked_transaction().expect("tx");
        tx.execute(
            "UPDATE agent_sessions SET status = 'closed', closed_at = 500 WHERE id = ?1",
            params![s1.session_id],
        )
        .expect("close s1");
        tx.execute("UPDATE issues SET status = 'review' WHERE id = 20", [])
            .expect("set review");
        WorktreeRefcountRepository::release_lease_for_session_in_transaction(
            &tx,
            s1.session_id,
            500,
        )
        .expect("release lease");
        tx.commit().expect("commit");
    }

    let ref_repo = WorktreeRefcountRepository::new(&env.conn);
    let released = ref_repo
        .find_by_workspace_path(&wt_path)
        .expect("mw")
        .expect("row");
    assert_eq!(released.ref_count, 0);
    assert_eq!(released.status, ManagedWorktreeStatus::Released);

    let s2 = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        StartAgentSessionInput {
            workflow_run_node_id: Some("node-rework".to_string()),
            ..worktree_input(20, None)
        },
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("rework start");
    assert_eq!(session_wt_path(&env.conn, s2.session_id), wt_path);
    let issue = IssueRepository::new(&env.conn)
        .find_by_id(20)
        .expect("find")
        .expect("issue");
    assert_eq!(issue.status, IssueStatus::Running);
    let active = ref_repo
        .find_by_workspace_path(&wt_path)
        .expect("mw")
        .expect("row");
    assert_eq!(active.ref_count, 1);
    assert_eq!(active.status, ManagedWorktreeStatus::Active);
    assert_eq!(
        ref_repo.list_active_session_ids(active.id).expect("ids"),
        vec![s2.session_id]
    );
}

#[test]
fn rollback_of_reused_worktree_preserves_shared_worktree_and_running_issue() {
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
    let wt_path = session_wt_path(&env.conn, s1.session_id);

    let err = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        StartAgentSessionInput {
            session_kind: Some(AgentSessionKind::Subagent),
            parent_session_id: Some(s1.session_id),
            ..worktree_input(30, None)
        },
        &registry,
        &broadcaster,
        &FailingProviderFactory,
    )
    .expect_err("s2 provider failure must fail");
    assert_eq!(err.code, CommandErrorCode::AgentSessionNotRunning);

    assert!(
        Path::new(&wt_path).is_dir(),
        "shared worktree dir must stay intact"
    );
    let issue = IssueRepository::new(&env.conn)
        .find_by_id(30)
        .expect("find")
        .expect("issue");
    assert_eq!(
        issue.status,
        IssueStatus::Running,
        "issue must not revert to backlog"
    );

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
fn rollback_of_newly_created_worktree_cleans_disk_and_marks_cleaned() {
    let env = setup_worktree_env();
    let svc = make_service(&env.conn);
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());
    seed_issue(&env.conn, 1, 35, "backlog");

    let err = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        worktree_input(35, None),
        &registry,
        &broadcaster,
        &FailingProviderFactory,
    )
    .expect_err("provider failure must fail");
    assert_eq!(err.code, CommandErrorCode::AgentSessionNotRunning);

    let issue = IssueRepository::new(&env.conn)
        .find_by_id(35)
        .expect("find")
        .expect("issue");
    assert_eq!(issue.status, IssueStatus::Backlog);

    let ref_repo = WorktreeRefcountRepository::new(&env.conn);
    let mw = ref_repo
        .find_latest_by_issue_id(1, 35)
        .expect("mw")
        .expect("row");
    assert_eq!(mw.ref_count, 0);
    assert_eq!(mw.status, ManagedWorktreeStatus::Cleaned);
    assert!(mw.cleaned_at.is_some());
    assert!(
        !Path::new(&mw.workspace_path).exists(),
        "newly created worktree must be removed"
    );
}

#[test]
fn standalone_worktree_launch_registers_lease_and_rollback_cleans_unreferenced_worktree() {
    let env = setup_worktree_env();
    let svc = make_service(&env.conn);
    let pty = PtySessionManager::new();
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());

    let started = svc
        .start_standalone_agent_session(
            &env.data_dir,
            standalone_worktree_input("Standalone WT"),
            &pty,
            &registry,
            &broadcaster,
            &OkProviderFactory,
        )
        .expect("standalone worktree start");
    let wt_path = session_wt_path(&env.conn, started.session_id);
    let ref_repo = WorktreeRefcountRepository::new(&env.conn);
    let mw = ref_repo
        .find_by_workspace_path(&wt_path)
        .expect("mw")
        .expect("row");
    assert_eq!(mw.issue_id, None);
    assert_eq!(mw.ref_count, 1);
    assert_eq!(mw.status, ManagedWorktreeStatus::Active);
    assert_eq!(
        ref_repo.list_active_session_ids(mw.id).expect("ids"),
        vec![started.session_id]
    );

    let failed = svc.start_standalone_agent_session(
        &env.data_dir,
        standalone_worktree_input("Standalone Fail"),
        &pty,
        &registry,
        &broadcaster,
        &FailingProviderFactory,
    );
    assert!(failed.is_err());
    let cleaned_count: i64 = env
        .conn
        .query_row(
            "SELECT COUNT(*) FROM managed_worktrees WHERE issue_id IS NULL AND status = 'cleaned'",
            [],
            |row| row.get(0),
        )
        .expect("count cleaned");
    assert_eq!(cleaned_count, 1);
}

#[test]
fn resume_agent_session_in_worktree_mode_idempotently_restores_lease() {
    let env = setup_worktree_env();
    let svc = make_service(&env.conn);
    let pty = PtySessionManager::new();
    let (registry, broadcaster) = (AgentSessionRegistry::new(), AgentEventBroadcaster::new());
    seed_issue(&env.conn, 1, 50, "backlog");

    let s1 = start_structured_issue_with_factory(
        &svc,
        &env.data_dir,
        worktree_input(50, None),
        &registry,
        &broadcaster,
        &OkProviderFactory,
    )
    .expect("s1 start");
    let wt_path = session_wt_path(&env.conn, s1.session_id);

    {
        let tx = env.conn.unchecked_transaction().expect("tx");
        tx.execute(
            "UPDATE agent_sessions SET status = 'stopped' WHERE id = ?1",
            params![s1.session_id],
        )
        .expect("stop");
        WorktreeRefcountRepository::release_lease_for_session_in_transaction(
            &tx,
            s1.session_id,
            900,
        )
        .expect("release");
        tx.commit().expect("commit");
    }
    let ref_repo = WorktreeRefcountRepository::new(&env.conn);
    assert_eq!(
        ref_repo
            .count_active_refs_by_workspace_path(&wt_path)
            .expect("cnt"),
        0
    );

    registry.register(1, s1.session_id, Arc::new(OkHandle));
    for _ in 0..2 {
        svc.resume_agent_session(
            &env.data_dir,
            ResumeAgentSessionInput {
                project_id: 1,
                session_id: s1.session_id,
                reopen_completed: false,
                workspace_branch: None,
            },
            &registry,
            &broadcaster,
            &pty,
        )
        .expect("resume should restore lease idempotently");
    }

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
