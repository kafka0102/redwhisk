//! 独立 Agent Session 完成进度边界与回退隔离测试（AC-19）。

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use tempfile::{tempdir, TempDir};

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::Database;
use crate::git::worktree::create_worktree_for_branch;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_standalone_complete::{
    CompleteStandaloneAgentSessionInput, CompleteStandaloneAgentSessionResult,
};
use crate::types::completion_progress::{
    CompletionProgressEvent, CompletionProgressPhase as P, CompletionProgressRoute as Route,
    CompletionProgressScope as S,
};
use crate::types::issue_completion::CompleteIssueFlowAction;

use super::standalone_complete_git::read_branch_or_default;
use super::standalone_complete_test_support::{default_complete_input, seed_standalone_session};
use super::tui_start_tests::{
    create_git_repo, open_db, run_git, seed_project_issue_profile, service, test_pty,
};

struct EdgeFx {
    temp: TempDir,
    repo_dir: PathBuf,
    wt_root: PathBuf,
    db: Database,
    pty: PtySessionManager,
    _pty_guard: std::sync::MutexGuard<'static, ()>,
    reg: AgentSessionRegistry,
}

impl EdgeFx {
    fn new() -> Self {
        let (pty_guard, pty) = test_pty();
        let temp = tempdir().expect("temp");
        let repo_dir = temp.path().join("repo");
        create_git_repo(&repo_dir);
        let wt_root = temp.path().join("worktrees");
        let db = open_db(temp.path());
        seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
        Self {
            temp,
            repo_dir,
            wt_root,
            db,
            pty,
            _pty_guard: pty_guard,
            reg: AgentSessionRegistry::new(),
        }
    }

    fn run(
        &self,
        input: CompleteStandaloneAgentSessionInput,
    ) -> (
        CompleteStandaloneAgentSessionResult,
        Vec<CompletionProgressEvent>,
    ) {
        let captured = Mutex::new(Vec::new());
        let sink = |ev| captured.lock().unwrap().push(ev);
        let res = service(&self.db.connection)
            .complete_standalone_agent_session_with_progress(
                self.temp.path(),
                input,
                &self.pty,
                &self.reg,
                None,
                Some(&sink),
            )
            .expect("complete standalone with progress");
        (res, captured.into_inner().unwrap())
    }
}

#[test]
fn worktree_has_no_new_commits_error_falls_back_to_standalone_worktree_and_blocks() {
    let fx = EdgeFx::new();
    let wt = create_worktree_for_branch(&fx.repo_dir, &fx.wt_root, "rw-miss-tgt", "main")
        .expect("create worktree");
    let log = fx.temp.path().join("miss-tgt.jsonl");
    fs::write(&log, "").expect("write log");

    // 指向不存在的目标分支，使 worktree_has_no_new_commits 的 merge-base 返回 Err，验证 unwrap_or(false)。
    seed_standalone_session(
        &fx.db.connection,
        521,
        21,
        None,
        "stopped",
        "json",
        WorkspaceMode::Worktree,
        &wt.workspace_path,
        Some(&wt.workspace_path),
        Some("rw-miss-tgt"),
        Some("missing-target"),
        Some("missing-target"),
        WorktreeOwner::Redwhisk,
        &log.to_string_lossy(),
        Some(10),
        0,
    );

    let (res, evs) = fx.run(default_complete_input(521));
    assert_eq!(res.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        res.merge_block_reason.as_deref(),
        Some("git_command_failed")
    );
    let expected_steps = vec![
        P::DetectingWorkspace,
        P::MergingWorktree,
        P::CleaningWorktree,
        P::ArchivingAndCompleting,
    ];
    assert_eq!(
        evs.iter().map(|ev| ev.phase).collect::<Vec<_>>(),
        vec![P::DetectingWorkspace, P::MergingWorktree]
    );
    for ev in &evs {
        assert_eq!(ev.scope, S::StandaloneSession);
        assert_eq!(ev.project_id, 1);
        assert_eq!(ev.issue_id, None);
        assert_eq!(ev.session_id, Some(521));
        assert_eq!(ev.route, Route::StandaloneWorktree);
        assert_eq!(ev.steps, expected_steps);
        assert_eq!(ev.no_merge_reason, None);
    }
    assert_eq!(
        evs[0].detail.as_deref(),
        Some("rw-miss-tgt -> missing-target")
    );
    assert_eq!(
        evs[1].detail.as_deref(),
        Some("rebase missing-target && merge --ff-only")
    );
}

#[test]
fn empty_branch_metadata_never_emits_empty_current_branch_detail() {
    let fx = EdgeFx::new();
    let log = fx.temp.path().join("empty-branch.jsonl");
    fs::write(&log, "").expect("write log");

    seed_standalone_session(
        &fx.db.connection,
        522,
        22,
        None,
        "stopped",
        "json",
        WorkspaceMode::Worktree,
        &fx.repo_dir.to_string_lossy(),
        Some(&fx.repo_dir.to_string_lossy()),
        Some("main"),
        Some(""),
        Some(""),
        WorktreeOwner::Redwhisk,
        &log.to_string_lossy(),
        Some(10),
        0,
    );

    // resolve_standalone_target_branch 过滤空串后 ctx.target_branch 为 None，
    // 因此不会落入 CurrentBranch 且绝不会发出 detail = Some("")。
    let (res, evs) = fx.run(default_complete_input(522));
    assert_eq!(res.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        res.merge_block_reason.as_deref(),
        Some("git_command_failed")
    );
    assert!(evs.is_empty());

    // detached HEAD 时 read_branch_or_default 返回空串，不会用 fallback 掩盖。
    let wt_detached = create_worktree_for_branch(&fx.repo_dir, &fx.wt_root, "rw-det", "main")
        .expect("create worktree");
    run_git(
        std::path::Path::new(&wt_detached.workspace_path),
        &["checkout", "--detach", "HEAD"],
    );
    assert_eq!(
        read_branch_or_default(&wt_detached.workspace_path, Some("main")),
        ""
    );
    assert_eq!(
        read_branch_or_default(
            fx.temp.path().join("non-repo").to_string_lossy().as_ref(),
            None
        ),
        ""
    );
}
