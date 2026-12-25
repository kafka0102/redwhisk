use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use tempfile::{tempdir, TempDir};

use super::worktree::{
    branch_exists, classify_merge_block, current_branch, ensure_clean_worktree,
    list_code_workspaces, reconcile_worktree, worktree_has_no_new_commits, GitWorktreeDirtyRole,
    GitWorktreeError, MergeBlockClassification, WorktreeReconcileRequest,
};

struct Fixture {
    _temp: TempDir,
    repo: PathBuf,
    worktree: PathBuf,
}

fn setup_repo_with_worktree(branch: &str) -> Fixture {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let worktree = temp.path().join("worktrees").join(branch);
    fs::create_dir_all(&repo).expect("create repo");
    git(&repo, &["init"]);
    git(&repo, &["config", "user.email", "redwhisk@example.test"]);
    git(&repo, &["config", "user.name", "RedWhisk Test"]);
    git(&repo, &["checkout", "-b", "main"]);
    commit_file(&repo, "base.txt", "base\n", "initial");
    git(
        &repo,
        &[
            "worktree",
            "add",
            "-b",
            branch,
            worktree.to_string_lossy().as_ref(),
            "main",
        ],
    );
    Fixture {
        _temp: temp,
        repo,
        worktree,
    }
}

fn commit_file(dir: &Path, rel: &str, contents: &str, msg: &str) {
    fs::write(dir.join(rel), contents).expect("write file");
    git(dir, &["add", rel]);
    git(dir, &["commit", "-m", msg]);
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("run git");
    assert!(
        out.status.success(),
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&out.stderr)
    );
}

fn git_out(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("run git");
    assert!(out.status.success(), "git {} failed", args.join(" "));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn make_main_other_dirty(repo: &Path) -> (String, String) {
    let main_sha = git_out(repo, &["rev-parse", "main"]);
    git(repo, &["checkout", "-b", "other"]);
    fs::write(repo.join("base.txt"), "main dirty change\n").expect("dirty main");
    let reflog_before = git_out(repo, &["reflog", "--format=%H %gs"]);
    (main_sha, reflog_before)
}

#[test]
fn worktree_has_no_new_commits_covers_positive_counterexamples_and_errors() {
    let fx = setup_repo_with_worktree("issue-567");
    assert!(worktree_has_no_new_commits(&fx.repo, &fx.worktree, "main", "issue-567").unwrap());

    // worktree 提交后通过 fast-forward 合入 main -> 返回 true。
    commit_file(&fx.worktree, "feat1.txt", "f1\n", "feat 1");
    assert!(!worktree_has_no_new_commits(&fx.repo, &fx.worktree, "main", "issue-567").unwrap());
    git(&fx.repo, &["merge", "--ff-only", "issue-567"]);
    assert!(worktree_has_no_new_commits(&fx.repo, &fx.worktree, "main", "issue-567").unwrap());

    // main 前进 1 个 commit，worktree 停在旧基线 -> 仍返回 true。
    commit_file(&fx.repo, "main-only.txt", "ahead\n", "main ahead");
    assert!(worktree_has_no_new_commits(&fx.repo, &fx.worktree, "main", "issue-567").unwrap());

    // 分叉后 worktree 新增提交并通过 --no-ff 合入 main -> 返回 true。
    commit_file(&fx.worktree, "feat2.txt", "f2\n", "feat 2");
    git(&fx.repo, &["merge", "--no-ff", "--no-edit", "issue-567"]);
    assert!(worktree_has_no_new_commits(&fx.repo, &fx.worktree, "main", "issue-567").unwrap());

    // 复合 && 左假右真：分支有未合入提交，但 worktree HEAD detached 在 main 上 -> false。
    commit_file(&fx.worktree, "unmerged.txt", "u\n", "unmerged");
    git(&fx.worktree, &["checkout", "--detach", "main"]);
    assert!(!worktree_has_no_new_commits(&fx.repo, &fx.worktree, "main", "issue-567").unwrap());

    // 复合 && 左真右假：分支停在 main 祖先，但 worktree detached HEAD 新增孤立提交 -> false。
    let fx2 = setup_repo_with_worktree("issue-568");
    git(&fx2.worktree, &["checkout", "--detach", "main"]);
    commit_file(&fx2.worktree, "orphan.txt", "o\n", "orphan");
    assert!(!worktree_has_no_new_commits(&fx2.repo, &fx2.worktree, "main", "issue-568").unwrap());

    // 前置目录与无效引用探测错误。
    assert!(matches!(
        worktree_has_no_new_commits(fx.repo.join("missing"), &fx.worktree, "main", "issue-567"),
        Err(GitWorktreeError::InvalidRepoPath(_))
    ));
    assert!(matches!(
        worktree_has_no_new_commits(&fx.repo, fx.worktree.join("missing"), "main", "issue-567"),
        Err(GitWorktreeError::InvalidRepoPath(_))
    ));
    assert!(matches!(
        worktree_has_no_new_commits(&fx.repo, &fx.worktree, "missing-base", "issue-567"),
        Err(GitWorktreeError::GitCommandFailed { .. })
    ));
    assert!(matches!(
        worktree_has_no_new_commits(&fx.repo, &fx.worktree, "main", "missing-branch"),
        Err(GitWorktreeError::GitCommandFailed { .. })
    ));
}

#[test]
fn reconcile_worktree_direct_cleans_zero_advanced_and_merged_without_touching_dirty_main() {
    for mode in ["zero", "main_ahead", "merged_no_ff"] {
        let fx = setup_repo_with_worktree("issue-clean");
        match mode {
            "main_ahead" => commit_file(&fx.repo, "ahead.txt", "a\n", "ahead"),
            "merged_no_ff" => {
                commit_file(&fx.worktree, "feat.txt", "f\n", "feat");
                git(&fx.repo, &["merge", "--no-ff", "--no-edit", "issue-clean"]);
            }
            _ => {}
        }
        let warmed = list_code_workspaces(&fx.repo).expect("warm cache");
        assert_eq!(warmed.len(), 2, "mode={mode}");
        let (main_sha_before, reflog_before) = make_main_other_dirty(&fx.repo);

        reconcile_worktree(WorktreeReconcileRequest {
            repo_path: &fx.repo,
            workspace_path: &fx.worktree,
            workspace_branch: "issue-clean",
            target_branch: "main",
        })
        .unwrap_or_else(|e| panic!("mode={mode} should succeed: {e}"));

        assert!(!fx.worktree.exists(), "mode={mode}");
        assert!(!branch_exists(&fx.repo, "issue-clean").unwrap());
        let after = list_code_workspaces(&fx.repo).expect("cache invalidated");
        assert_eq!(after.len(), 1, "mode={mode}");
        assert_eq!(current_branch(&fx.repo).unwrap(), "other");
        assert_eq!(
            fs::read_to_string(fx.repo.join("base.txt")).unwrap(),
            "main dirty change\n"
        );
        assert_eq!(git_out(&fx.repo, &["rev-parse", "main"]), main_sha_before);
        assert_eq!(
            git_out(&fx.repo, &["reflog", "--format=%H %gs"]),
            reflog_before
        );
    }
}

#[test]
fn reconcile_worktree_falls_back_on_both_ancestor_counterexamples_and_probe_errors() {
    // E4: 分支有未合入提交，HEAD detached 在 main + 主仓脏 -> 回退且被 TargetDirty 阻断。
    let fx_left = setup_repo_with_worktree("issue-left");
    commit_file(&fx_left.worktree, "left.txt", "l\n", "left");
    git(&fx_left.worktree, &["checkout", "--detach", "main"]);
    let _ = make_main_other_dirty(&fx_left.repo);
    let err_left = reconcile_worktree(WorktreeReconcileRequest {
        repo_path: &fx_left.repo,
        workspace_path: &fx_left.worktree,
        workspace_branch: "issue-left",
        target_branch: "main",
    })
    .expect_err("left unmerged must not direct clean");
    assert!(matches!(
        err_left,
        GitWorktreeError::DirtyWorktree {
            role: GitWorktreeDirtyRole::Target,
            ..
        }
    ));
    assert!(fx_left.worktree.is_dir());

    // E5: 分支零提交，detached HEAD 新增孤立提交 + 主仓脏 -> 回退并保留孤立提交。
    let fx_right = setup_repo_with_worktree("issue-right");
    git(&fx_right.worktree, &["checkout", "--detach", "main"]);
    commit_file(&fx_right.worktree, "orphan.txt", "o\n", "orphan");
    let _ = make_main_other_dirty(&fx_right.repo);
    let err_right = reconcile_worktree(WorktreeReconcileRequest {
        repo_path: &fx_right.repo,
        workspace_path: &fx_right.worktree,
        workspace_branch: "issue-right",
        target_branch: "main",
    })
    .expect_err("orphan HEAD commit must not direct clean");
    assert!(matches!(
        err_right,
        GitWorktreeError::DirtyWorktree {
            role: GitWorktreeDirtyRole::Target,
            ..
        }
    ));
    assert!(fx_right.worktree.join("orphan.txt").is_file());

    // E6: 缺失目标分支 -> 探测失败保守回退原路径返回 Err 且不删盘（脏主仓先触发 TargetDirty）。
    let fx_err = setup_repo_with_worktree("issue-err");
    let err = reconcile_worktree(WorktreeReconcileRequest {
        repo_path: &fx_err.repo,
        workspace_path: &fx_err.worktree,
        workspace_branch: "issue-err",
        target_branch: "nonexistent-base",
    })
    .expect_err("missing target branch must fail");
    assert!(matches!(err, GitWorktreeError::GitCommandFailed { .. }));
    assert!(fx_err.worktree.is_dir());
    assert!(branch_exists(&fx_err.repo, "issue-err").unwrap());

    fs::write(fx_err.repo.join("base.txt"), "dirty fallback\n").unwrap();
    let fallback_err = reconcile_worktree(WorktreeReconcileRequest {
        repo_path: &fx_err.repo,
        workspace_path: &fx_err.worktree,
        workspace_branch: "issue-err",
        target_branch: "nonexistent-base",
    })
    .expect_err("probe error must fall back to rebase_and_fast_forward");
    assert!(matches!(
        fallback_err,
        GitWorktreeError::DirtyWorktree {
            role: GitWorktreeDirtyRole::Target,
            ..
        }
    ));
    assert!(fx_err.worktree.is_dir());
    assert!(branch_exists(&fx_err.repo, "issue-err").unwrap());
}

#[test]
fn reconcile_worktree_keeps_dirty_and_conflict_guards_for_new_commits_and_dirty_zero_commit() {
    // E7a: 有新增提交 + 主仓脏 -> TargetDirty。
    let fx_dirty_main = setup_repo_with_worktree("issue-dirty-main");
    commit_file(&fx_dirty_main.worktree, "feat.txt", "f\n", "feat");
    fs::write(fx_dirty_main.repo.join("base.txt"), "dirty main\n").unwrap();
    let err = reconcile_worktree(WorktreeReconcileRequest {
        repo_path: &fx_dirty_main.repo,
        workspace_path: &fx_dirty_main.worktree,
        workspace_branch: "issue-dirty-main",
        target_branch: "main",
    })
    .expect_err("dirty main must block when commits exist");
    assert!(matches!(
        err,
        GitWorktreeError::DirtyWorktree {
            role: GitWorktreeDirtyRole::Target,
            ..
        }
    ));
    assert!(fx_dirty_main.worktree.is_dir());

    // E7b: 有新增提交 + 冲突 -> MergeConflict 且 worktree 还原保留。
    let fx_conflict = setup_repo_with_worktree("issue-conflict");
    commit_file(&fx_conflict.worktree, "base.txt", "wt line\n", "wt edit");
    commit_file(&fx_conflict.repo, "base.txt", "main line\n", "main edit");
    let conflict = reconcile_worktree(WorktreeReconcileRequest {
        repo_path: &fx_conflict.repo,
        workspace_path: &fx_conflict.worktree,
        workspace_branch: "issue-conflict",
        target_branch: "main",
    })
    .expect_err("conflict must block");
    assert_eq!(
        classify_merge_block(&conflict),
        MergeBlockClassification::MergeConflict
    );
    assert!(fx_conflict.worktree.is_dir());
    assert!(git_out(&fx_conflict.worktree, &["status", "--porcelain"]).is_empty());

    // E8: 零提交但 worktree 自身含未提交文件 -> WorkspaceDirty 阻断并保留文件与分支。
    let fx_self_dirty = setup_repo_with_worktree("issue-self-dirty");
    fs::write(fx_self_dirty.worktree.join("wip.tmp"), "wip\n").unwrap();
    let self_err = reconcile_worktree(WorktreeReconcileRequest {
        repo_path: &fx_self_dirty.repo,
        workspace_path: &fx_self_dirty.worktree,
        workspace_branch: "issue-self-dirty",
        target_branch: "main",
    })
    .expect_err("dirty zero-commit worktree must block");
    assert!(matches!(
        self_err,
        GitWorktreeError::DirtyWorktree {
            role: GitWorktreeDirtyRole::Workspace,
            ..
        }
    ));
    assert!(fx_self_dirty.worktree.join("wip.tmp").is_file());
    assert!(branch_exists(&fx_self_dirty.repo, "issue-self-dirty").unwrap());
}

#[test]
fn ensure_clean_worktree_and_reconcile_report_utf8_paths_rename_and_truncate_at_ten() {
    let fx = setup_repo_with_worktree("issue-utf8-dirty");
    git(&fx.worktree, &["config", "core.quotePath", "true"]);
    fs::create_dir_all(fx.worktree.join("docs")).expect("create docs");
    commit_file(&fx.worktree, "docs/旧名.md", "old\n", "add old");
    commit_file(&fx.worktree, "docs/修改.md", "base\n", "add modified");
    git(&fx.repo, &["merge", "--ff-only", "issue-utf8-dirty"]);

    fs::write(fx.worktree.join("docs/修改.md"), "edited\n").expect("modify utf8 file");
    git(&fx.worktree, &["mv", "docs/旧名.md", "docs/新名.md"]);
    fs::write(fx.worktree.join("docs/中文 \"a\".md"), "new\n").expect("write quoted utf8 file");

    let err = reconcile_worktree(WorktreeReconcileRequest {
        repo_path: &fx.repo,
        workspace_path: &fx.worktree,
        workspace_branch: "issue-utf8-dirty",
        target_branch: "main",
    })
    .expect_err("dirty utf8 worktree must block reconcile");
    let GitWorktreeError::DirtyWorktree { role, files, .. } = err else {
        panic!("expected DirtyWorktree, got {err:?}");
    };
    assert_eq!(role, GitWorktreeDirtyRole::Workspace);
    assert!(
        files.contains("docs/修改.md")
            && files.contains("docs/旧名.md -> docs/新名.md")
            && files.contains("docs/中文 \"a\".md"),
        "expected unescaped utf8 paths and rename arrow, got: {files}"
    );
    assert!(
        !files.contains("\\344") && !files.contains("\\345") && !files.contains("\\346"),
        "unexpected octal escape in dirty files: {files}"
    );

    for idx in 1..=10 {
        fs::write(
            fx.worktree.join(format!("docs/附加-{idx}.md")),
            format!("extra {idx}\n"),
        )
        .expect("write extra utf8 file");
    }
    let truncated_err = ensure_clean_worktree(&fx.worktree, GitWorktreeDirtyRole::Workspace)
        .expect_err("many dirty utf8 files must fail");
    let GitWorktreeError::DirtyWorktree { files, .. } = truncated_err else {
        panic!("expected DirtyWorktree, got {truncated_err:?}");
    };
    assert_eq!(files.split(", ").count(), 10, "files={files}");
    assert!(
        !files.contains("\\344") && !files.contains("\\345") && !files.contains("\\346"),
        "unexpected octal escape in truncated dirty files: {files}"
    );
}
