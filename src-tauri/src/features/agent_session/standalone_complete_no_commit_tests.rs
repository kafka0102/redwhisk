use std::fs;
use std::path::Path;
use std::process::Command;

use tempfile::tempdir;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::worktree_refcount_repository::{
    RegisterWorktreeLeaseInput, WorktreeRefcountRepository,
};
use crate::git::worktree::{branch_exists, create_worktree_for_branch, current_branch};
use crate::types::agent_session::{
    AgentSessionStatus, ManagedWorktreeStatus, WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_standalone_complete::{
    CompleteStandaloneAgentSessionInput, CompleteStandaloneAgentSessionResult,
};
use crate::types::issue_completion::CompleteIssueFlowAction;

use super::service::AgentSessionService;
use super::standalone_complete_test_support::{
    commit_worktree_file, default_complete_input, seed_json_worktree_session,
    seed_standalone_session,
};
use super::tui_start_tests::{
    create_git_repo, open_db, run_git, seed_project_issue_profile, service, test_pty,
};

fn git_out(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("run git");
    assert!(out.status.success(), "git {:?} failed", args);
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

pub(super) fn register_standalone_lease(
    conn: &rusqlite::Connection,
    session_id: i64,
    wt_path: &str,
    branch: &str,
    owner: WorktreeOwner,
) {
    let tx = conn.unchecked_transaction().expect("tx");
    WorktreeRefcountRepository::register_and_acquire_in_transaction(
        &tx,
        RegisterWorktreeLeaseInput {
            project_id: 1,
            issue_id: None,
            workspace_path: wt_path,
            workspace_branch: Some(branch),
            target_branch: Some("main"),
            worktree_owner: owner,
            session_id,
            now_ms: 100,
        },
    )
    .expect("acquire standalone lease");
    tx.commit().expect("commit");
}

pub(super) fn complete_standalone(
    svc: &AgentSessionService<'_>,
    data_dir: &Path,
    input: CompleteStandaloneAgentSessionInput,
    pty: &PtySessionManager,
    reg: &AgentSessionRegistry,
) -> CompleteStandaloneAgentSessionResult {
    svc.complete_standalone_agent_session(data_dir, input, pty, reg, None)
        .expect("complete_standalone_agent_session")
}

#[test]
fn complete_standalone_direct_cleans_zero_commit_advanced_base_and_merged_with_dirty_main() {
    let (_pty_guard, pty) = test_pty();
    for mode in ["zero", "main_ahead", "merged_no_ff"] {
        let temp = tempdir().expect("temp");
        let repo_dir = temp.path().join("repo");
        create_git_repo(&repo_dir);
        let worktree_root = temp.path().join("worktrees");
        let branch = format!("session-{mode}");
        let wt =
            create_worktree_for_branch(&repo_dir, &worktree_root, &branch, "main").expect("wt");

        match mode {
            "main_ahead" => {
                commit_worktree_file(&repo_dir, "main-only.txt", "ahead\n", "main ahead");
            }
            "merged_no_ff" => {
                commit_worktree_file(Path::new(&wt.workspace_path), "feat.txt", "f\n", "feat");
                run_git(&repo_dir, &["merge", "--no-ff", "--no-edit", &branch]);
            }
            _ => {}
        }

        let main_sha_before = git_out(&repo_dir, &["rev-parse", "main"]);
        run_git(&repo_dir, &["checkout", "-b", "other"]);
        fs::write(repo_dir.join("base.txt"), "main dirty\n").expect("dirty main");
        let reflog_before = git_out(&repo_dir, &["reflog", "--format=%H %gs"]);

        let db = open_db(temp.path());
        seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
        let (ws_path, owner) = (&wt.workspace_path, WorktreeOwner::Redwhisk);
        seed_json_worktree_session(
            &db.connection,
            temp.path(),
            80,
            1,
            "running",
            ws_path,
            Some(&branch),
            owner,
            0,
        );
        register_standalone_lease(&db.connection, 80, ws_path, &branch, owner);

        let reg = AgentSessionRegistry::new();
        let svc = service(&db.connection);
        let res = complete_standalone(&svc, temp.path(), default_complete_input(80), &pty, &reg);

        assert_eq!(
            res.action,
            CompleteIssueFlowAction::Completed,
            "mode={mode}"
        );
        assert!(res.worktree_cleaned, "mode={mode}");
        assert!(!Path::new(ws_path).exists(), "mode={mode}");
        assert!(!branch_exists(&repo_dir, &branch).unwrap(), "mode={mode}");
        assert_eq!(current_branch(&repo_dir).unwrap(), "other");
        assert_eq!(
            fs::read_to_string(repo_dir.join("base.txt")).unwrap(),
            "main dirty\n"
        );
        assert_eq!(git_out(&repo_dir, &["rev-parse", "main"]), main_sha_before);
        assert_eq!(
            git_out(&repo_dir, &["reflog", "--format=%H %gs"]),
            reflog_before
        );

        let saved = AgentSessionRepository::new(&db.connection)
            .find_by_id(80)
            .unwrap()
            .unwrap();
        assert_eq!(saved.status, AgentSessionStatus::Closed);
        assert!(Path::new(&saved.log_path).is_file());
        let managed = WorktreeRefcountRepository::new(&db.connection)
            .find_by_workspace_path(ws_path)
            .unwrap()
            .unwrap();
        assert_eq!(managed.status, ManagedWorktreeStatus::Cleaned);
    }
}

#[test]
fn complete_standalone_no_commit_guards_detached_head_new_commit_and_target_priority() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    run_git(&repo_dir, &["branch", "other-base", "main"]);
    let root = temp.path().join("worktrees");

    // 1. detached HEAD 有孤立提交；2. 分支有新提交；3. target_branch.or(origin_branch) 三碰撞用例。
    let wt_det = create_worktree_for_branch(&repo_dir, &root, "rw-det", "main").unwrap();
    run_git(
        Path::new(&wt_det.workspace_path),
        &["checkout", "--detach", "main"],
    );
    commit_worktree_file(
        Path::new(&wt_det.workspace_path),
        "orphan.txt",
        "o\n",
        "orphan",
    );

    let wt_new = create_worktree_for_branch(&repo_dir, &root, "rw-new", "main").unwrap();
    commit_worktree_file(Path::new(&wt_new.workspace_path), "new.txt", "n\n", "new");

    let mut pri_paths = Vec::new();
    for branch in ["wt-pri-1", "wt-pri-2", "wt-pri-3"] {
        let wt = create_worktree_for_branch(&repo_dir, &root, branch, "main").unwrap();
        commit_worktree_file(
            Path::new(&wt.workspace_path),
            &format!("{branch}.txt"),
            "p\n",
            branch,
        );
        run_git(&repo_dir, &["checkout", "other-base"]);
        run_git(&repo_dir, &["merge", "--no-ff", "--no-edit", branch]);
        pri_paths.push(wt.workspace_path);
    }

    run_git(&repo_dir, &["checkout", "-b", "other", "main"]);
    fs::write(repo_dir.join("base.txt"), "main dirty\n").unwrap();

    let db = open_db(temp.path());
    seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "codex", "json");
    for (idx, (sid, wt_dir, branch, target, origin)) in [
        (
            90,
            wt_det.workspace_path.as_str(),
            "rw-det",
            Some("main"),
            Some("main"),
        ),
        (
            91,
            wt_new.workspace_path.as_str(),
            "rw-new",
            Some("main"),
            Some("main"),
        ),
        (
            92,
            pri_paths[0].as_str(),
            "wt-pri-1",
            Some("other-base"),
            Some("main"),
        ),
        (
            93,
            pri_paths[1].as_str(),
            "wt-pri-2",
            Some("main"),
            Some("other-base"),
        ),
        (
            94,
            pri_paths[2].as_str(),
            "wt-pri-3",
            None,
            Some("other-base"),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let log = temp.path().join(format!("pri-{sid}.jsonl"));
        fs::write(&log, "").unwrap();
        seed_standalone_session(
            &db.connection,
            sid,
            10 + idx as i64,
            None,
            "running",
            "json",
            WorkspaceMode::Worktree,
            wt_dir,
            Some(wt_dir),
            Some(branch),
            target,
            origin,
            WorktreeOwner::Redwhisk,
            &log.to_string_lossy(),
            None,
            0,
        );
    }

    let reg = AgentSessionRegistry::new();
    let svc = service(&db.connection);

    for (sid, wt_dir) in [
        (90, &wt_det.workspace_path),
        (91, &wt_new.workspace_path),
        (93, &pri_paths[1]),
    ] {
        let b = complete_standalone(&svc, temp.path(), default_complete_input(sid), &pty, &reg);
        assert_eq!(b.action, CompleteIssueFlowAction::Blocked, "sid={sid}");
        assert_eq!(
            b.merge_block_reason.as_deref(),
            Some("target_worktree_dirty"),
            "sid={sid}"
        );
        assert!(Path::new(wt_dir).is_dir(), "sid={sid}");
    }

    for (sid, wt_dir, branch) in [
        (92, &pri_paths[0], "wt-pri-1"),
        (94, &pri_paths[2], "wt-pri-3"),
    ] {
        let ok = complete_standalone(&svc, temp.path(), default_complete_input(sid), &pty, &reg);
        assert_eq!(ok.action, CompleteIssueFlowAction::Completed, "sid={sid}");
        assert!(ok.worktree_cleaned, "sid={sid}");
        assert!(!Path::new(wt_dir).exists(), "sid={sid}");
        assert!(!branch_exists(&repo_dir, branch).unwrap(), "sid={sid}");
    }
}
