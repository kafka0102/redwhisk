//! 独立 Agent Session 完成流程多步进度事件测试（AC-19）。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tempfile::{tempdir, TempDir};

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::connection::Database;
use crate::git::worktree::{create_worktree_for_branch, CreatedWorktree};
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::agent_session_standalone_complete::{
    CompleteStandaloneAgentSessionInput, CompleteStandaloneAgentSessionResult,
};
use crate::types::completion_progress::{
    CompletionNoMergeReason as R, CompletionProgressEvent, CompletionProgressPhase as P,
    CompletionProgressRoute as Route, CompletionProgressScope as S,
};
use crate::types::issue_completion::{CompleteIssueFlowAction, DirtyWorkspaceOption};

use super::standalone_complete_test_support::{
    commit_worktree_file, default_complete_input, git_dir_path, git_head,
    seed_json_worktree_session, seed_standalone_session, FakeCompleteHandle,
};
use super::tui_start_tests::{
    create_git_repo, open_db, run_git, seed_project_issue_profile, service, test_pty,
};

struct ProgressFx {
    temp: TempDir,
    repo_dir: PathBuf,
    wt_root: PathBuf,
    db: Database,
    pty: PtySessionManager,
    _pty_guard: std::sync::MutexGuard<'static, ()>,
    reg: AgentSessionRegistry,
}

impl ProgressFx {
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

    fn seed_wt(&self, session_id: i64, branch: &str, owner: WorktreeOwner) -> CreatedWorktree {
        let wt = create_worktree_for_branch(&self.repo_dir, &self.wt_root, branch, "main")
            .expect("create worktree");
        seed_json_worktree_session(
            &self.db.connection,
            self.temp.path(),
            session_id,
            session_id,
            "stopped",
            &wt.workspace_path,
            Some(branch),
            owner,
            0,
        );
        wt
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

fn phases(events: &[CompletionProgressEvent]) -> Vec<P> {
    events.iter().map(|ev| ev.phase).collect()
}

fn assert_ascii_details(events: &[CompletionProgressEvent]) {
    for ev in events {
        if let Some(detail) = ev.detail.as_deref() {
            assert!(
                detail.is_ascii(),
                "non-ASCII detail {detail:?} in {:?}",
                ev.phase
            );
        }
    }
}

fn assert_standalone_meta(
    events: &[CompletionProgressEvent],
    session_id: i64,
    route: Route,
    expected_steps: &[P],
) {
    assert_eq!(phases(events), expected_steps);
    for ev in events {
        assert_eq!(ev.scope, S::StandaloneSession);
        assert_eq!(ev.project_id, 1);
        assert_eq!(ev.issue_id, None);
        assert_eq!(ev.session_id, Some(session_id));
        assert_eq!(ev.route, route);
        assert_eq!(ev.steps, expected_steps);
        let value = serde_json::to_value(ev).expect("serialize event");
        assert_eq!(value["scope"], "standalone_session");
        assert_eq!(value["projectId"], 1);
        assert!(value.get("issueId").is_none());
        assert_eq!(value["sessionId"], session_id);
        assert!(value.get("steps").is_some());
    }
    assert_ascii_details(events);
}

#[test]
fn standalone_without_worktree_emits_zero_events() {
    let fx = ProgressFx::new();
    let log = fx.temp.path().join("standalone-no-wt.jsonl");
    fs::write(&log, "").expect("write log");
    seed_standalone_session(
        &fx.db.connection,
        501,
        1,
        None,
        "stopped",
        "json",
        WorkspaceMode::CurrentBranch,
        &fx.repo_dir.to_string_lossy(),
        None,
        None,
        Some("main"),
        Some("main"),
        WorktreeOwner::Redwhisk,
        &log.to_string_lossy(),
        Some(10),
        0,
    );
    let (res, evs) = fx.run(default_complete_input(501));
    assert_eq!(res.action, CompleteIssueFlowAction::Completed);
    assert!(evs.is_empty());
}

#[test]
fn standalone_worktree_with_new_commits_emits_four_and_five_steps() {
    let fx = ProgressFx::new();

    let wt4 = fx.seed_wt(502, "rw-prog-4", WorktreeOwner::Redwhisk);
    commit_worktree_file(
        Path::new(&wt4.workspace_path),
        "f4.txt",
        "4\n",
        "feat: four",
    );
    let (res4, evs4) = fx.run(default_complete_input(502));
    assert_eq!(res4.action, CompleteIssueFlowAction::Completed);
    assert_standalone_meta(
        &evs4,
        502,
        Route::StandaloneWorktree,
        &[
            P::DetectingWorkspace,
            P::MergingWorktree,
            P::CleaningWorktree,
            P::ArchivingAndCompleting,
        ],
    );
    assert_eq!(evs4[0].no_merge_reason, None);
    assert_eq!(evs4[0].detail.as_deref(), Some("rw-prog-4 -> main"));
    assert_eq!(
        evs4[1].detail.as_deref(),
        Some("rebase main && merge --ff-only")
    );
    assert_eq!(evs4[2].detail.as_deref(), Some("rw-prog-4"));
    assert_eq!(evs4[3].detail, None);

    let wt5 = fx.seed_wt(503, "rw-prog-5", WorktreeOwner::Redwhisk);
    commit_worktree_file(
        Path::new(&wt5.workspace_path),
        "f5.txt",
        "5\n",
        "feat: five",
    );
    fs::write(Path::new(&wt5.workspace_path).join("wip.tmp"), "wip\n").unwrap();
    let (res5, evs5) = fx.run(CompleteStandaloneAgentSessionInput {
        dirty_decision: Some(DirtyWorkspaceOption::Skip),
        ..default_complete_input(503)
    });
    assert_eq!(res5.action, CompleteIssueFlowAction::Completed);
    assert_standalone_meta(
        &evs5,
        503,
        Route::StandaloneWorktree,
        &[
            P::DetectingWorkspace,
            P::DiscardingChanges,
            P::MergingWorktree,
            P::CleaningWorktree,
            P::ArchivingAndCompleting,
        ],
    );
    assert_eq!(
        evs5[1].detail.as_deref(),
        Some("git reset --hard && git clean -fd")
    );
    assert_eq!(
        evs5[2].detail.as_deref(),
        Some("rebase main && merge --ff-only")
    );
    assert_eq!(evs5[3].detail.as_deref(), Some("rw-prog-5"));
}

#[test]
fn standalone_worktree_no_new_commits_emits_three_and_four_steps_without_merging() {
    let fx = ProgressFx::new();

    fx.seed_wt(504, "rw-nc-3", WorktreeOwner::Redwhisk);
    let (res3, evs3) = fx.run(default_complete_input(504));
    assert_eq!(res3.action, CompleteIssueFlowAction::Completed);
    assert_standalone_meta(
        &evs3,
        504,
        Route::NoMerge,
        &[
            P::DetectingWorkspace,
            P::CleaningWorktree,
            P::ArchivingAndCompleting,
        ],
    );
    assert!(!phases(&evs3).contains(&P::MergingWorktree));
    assert_eq!(evs3[0].no_merge_reason, Some(R::NoNewCommits));
    assert_eq!(evs3[1].no_merge_reason, None);
    assert_eq!(evs3[1].detail.as_deref(), Some("rw-nc-3"));

    let wt4 = fx.seed_wt(505, "rw-nc-4", WorktreeOwner::Redwhisk);
    fs::write(Path::new(&wt4.workspace_path).join("scratch.tmp"), "x\n").unwrap();
    let (res4, evs4) = fx.run(CompleteStandaloneAgentSessionInput {
        dirty_decision: Some(DirtyWorkspaceOption::Skip),
        ..default_complete_input(505)
    });
    assert_eq!(res4.action, CompleteIssueFlowAction::Completed);
    assert_standalone_meta(
        &evs4,
        505,
        Route::NoMerge,
        &[
            P::DetectingWorkspace,
            P::DiscardingChanges,
            P::CleaningWorktree,
            P::ArchivingAndCompleting,
        ],
    );
    assert!(!phases(&evs4).contains(&P::MergingWorktree));
    assert_eq!(evs4[0].no_merge_reason, Some(R::NoNewCommits));
    assert_eq!(
        evs4[1].detail.as_deref(),
        Some("git reset --hard && git clean -fd")
    );
    assert_eq!(evs4[2].detail.as_deref(), Some("rw-nc-4"));
}

#[test]
fn standalone_two_step_no_merge_variants_emit_exact_reasons() {
    let fx = ProgressFx::new();
    let two_steps = &[P::DetectingWorkspace, P::ArchivingAndCompleting];

    let log_same = fx.temp.path().join("same.jsonl");
    fs::write(&log_same, "").unwrap();
    seed_standalone_session(
        &fx.db.connection,
        506,
        6,
        None,
        "stopped",
        "json",
        WorkspaceMode::Worktree,
        &fx.repo_dir.to_string_lossy(),
        Some(&fx.repo_dir.to_string_lossy()),
        Some("main"),
        Some("main"),
        Some("main"),
        WorktreeOwner::Redwhisk,
        &log_same.to_string_lossy(),
        Some(10),
        0,
    );
    let (res_same, evs_same) = fx.run(default_complete_input(506));
    assert_eq!(res_same.action, CompleteIssueFlowAction::Completed);
    assert_standalone_meta(&evs_same, 506, Route::NoMerge, two_steps);
    assert_eq!(evs_same[0].no_merge_reason, Some(R::CurrentBranch));
    assert_eq!(evs_same[0].detail.as_deref(), Some("main"));
    assert_eq!(evs_same[1].no_merge_reason, None);

    fx.seed_wt(507, "ext-keep-p", WorktreeOwner::External);
    let (res_ext, evs_ext) = fx.run(CompleteStandaloneAgentSessionInput {
        worktree_cleanup_decision: Some(false),
        ..default_complete_input(507)
    });
    assert_eq!(res_ext.action, CompleteIssueFlowAction::Completed);
    assert_standalone_meta(&evs_ext, 507, Route::NoMerge, two_steps);
    assert_eq!(evs_ext[0].no_merge_reason, Some(R::KeepExternalWorktree));
    assert_eq!(evs_ext[1].no_merge_reason, None);

    let missing_wt = fx.seed_wt(508, "rw-miss-p", WorktreeOwner::Redwhisk);
    commit_worktree_file(
        Path::new(&missing_wt.workspace_path),
        "m.txt",
        "m\n",
        "merged",
    );
    fs::remove_dir_all(&missing_wt.workspace_path).unwrap();
    run_git(&fx.repo_dir, &["merge", "--ff-only", "rw-miss-p"]);
    let (res_miss, evs_miss) = fx.run(default_complete_input(508));
    assert_eq!(res_miss.action, CompleteIssueFlowAction::Completed);
    assert_standalone_meta(&evs_miss, 508, Route::NoMerge, two_steps);
    assert_eq!(evs_miss[0].no_merge_reason, Some(R::AlreadyMerged));
    assert_eq!(evs_miss[1].no_merge_reason, None);
}

#[test]
fn standalone_pause_cancel_and_block_do_not_emit_archive_or_unexpected_steps() {
    let fx = ProgressFx::new();

    let wt_dirty = fx.seed_wt(509, "rw-pause", WorktreeOwner::Redwhisk);
    fs::write(Path::new(&wt_dirty.workspace_path).join("d.txt"), "d\n").unwrap();

    let (cancelled, evs_cancel) = fx.run(CompleteStandaloneAgentSessionInput {
        dirty_decision: Some(DirtyWorkspaceOption::Cancel),
        ..default_complete_input(509)
    });
    assert_eq!(cancelled.action, CompleteIssueFlowAction::Cancelled);
    assert!(evs_cancel.is_empty());

    let (prompt_dirty, evs_dirty) = fx.run(default_complete_input(509));
    assert_eq!(
        prompt_dirty.action,
        CompleteIssueFlowAction::PromptDirtyDecision
    );
    assert!(evs_dirty.is_empty());

    fx.reg
        .register(1, 509, Arc::new(FakeCompleteHandle::new(None)));
    let (waiting, evs_wait) = fx.run(CompleteStandaloneAgentSessionInput {
        dirty_decision: Some(DirtyWorkspaceOption::AutoCommit),
        ..default_complete_input(509)
    });
    assert_eq!(waiting.action, CompleteIssueFlowAction::WaitingAutoCommit);
    assert!(evs_wait.is_empty());

    fx.seed_wt(510, "ext-confirm-p", WorktreeOwner::External);
    let (confirm, evs_confirm) = fx.run(default_complete_input(510));
    assert_eq!(
        confirm.action,
        CompleteIssueFlowAction::ConfirmWorktreeCleanup
    );
    assert!(evs_confirm.is_empty());

    let git_dir = git_dir_path(Path::new(&wt_dirty.workspace_path));
    fs::write(
        git_dir.join("MERGE_HEAD"),
        format!("{}\n", git_head(Path::new(&wt_dirty.workspace_path))),
    )
    .unwrap();
    let (blocked_op, evs_op) = fx.run(default_complete_input(509));
    assert_eq!(blocked_op.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        blocked_op.merge_block_reason.as_deref(),
        Some("git_operation")
    );
    assert!(evs_op.is_empty());
    fs::remove_file(git_dir.join("MERGE_HEAD")).unwrap();

    let wt_conf = fx.seed_wt(511, "rw-conf-p", WorktreeOwner::Redwhisk);
    commit_worktree_file(
        Path::new(&wt_conf.workspace_path),
        "base.txt",
        "wt\n",
        "wt conflict",
    );
    fs::write(fx.repo_dir.join("base.txt"), "main\n").unwrap();
    run_git(&fx.repo_dir, &["add", "base.txt"]);
    run_git(&fx.repo_dir, &["commit", "-m", "main conflict"]);
    let (blocked_conf, evs_conf) = fx.run(default_complete_input(511));
    assert_eq!(blocked_conf.action, CompleteIssueFlowAction::Blocked);
    assert_eq!(
        blocked_conf.merge_block_reason.as_deref(),
        Some("merge_conflict")
    );
    assert_eq!(
        phases(&evs_conf),
        vec![P::DetectingWorkspace, P::MergingWorktree]
    );
    assert_ascii_details(&evs_conf);

    let wt_miss_blk = fx.seed_wt(512, "rw-miss-blk", WorktreeOwner::Redwhisk);
    commit_worktree_file(
        Path::new(&wt_miss_blk.workspace_path),
        "unmerged.txt",
        "u\n",
        "unmerged",
    );
    fs::remove_dir_all(&wt_miss_blk.workspace_path).unwrap();
    let (blocked_miss, evs_miss) = fx.run(default_complete_input(512));
    assert_eq!(blocked_miss.action, CompleteIssueFlowAction::Blocked);
    assert!(evs_miss.is_empty());
}
