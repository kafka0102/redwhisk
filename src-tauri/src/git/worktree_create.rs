use std::path::Path;

use super::worktree::{
    ensure_repo_dir, latest_base_start_point, prepare_worktree_root, run_git, unique_worktree_path,
    CreatedWorktree, GitWorktreeError,
};
use super::worktree_include::{copy_worktree_includes, has_effective_worktree_include_file};

fn copy_includes_with_progress(
    repo_path: &Path,
    workspace_path: &Path,
    on_before_copy_includes: Option<&dyn Fn()>,
) {
    if let Some(callback) = on_before_copy_includes {
        if has_effective_worktree_include_file(repo_path, workspace_path) {
            callback();
        }
    }
    copy_worktree_includes(repo_path, workspace_path);
}

/// 创建分支 worktree，并在 `git worktree add` 成功之后、拷贝 `.worktreeinclude` 之前触发进度回调。
pub fn create_worktree_for_branch_with_progress(
    repo_path: impl AsRef<Path>,
    worktree_root_path: impl AsRef<Path>,
    workspace_branch: &str,
    target_branch: &str,
    on_before_copy_includes: Option<&dyn Fn()>,
) -> Result<CreatedWorktree, GitWorktreeError> {
    let repo_path = ensure_repo_dir(repo_path.as_ref())?;
    let worktree_root_path = prepare_worktree_root(worktree_root_path.as_ref())?;
    let workspace_path = unique_worktree_path(&worktree_root_path, workspace_branch);

    run_git(
        &repo_path,
        &[
            "worktree",
            "add",
            "-B",
            workspace_branch,
            workspace_path.to_string_lossy().as_ref(),
            target_branch,
        ],
    )?;
    copy_includes_with_progress(&repo_path, &workspace_path, on_before_copy_includes);
    super::worktree_list::invalidate(&repo_path);

    Ok(CreatedWorktree {
        target_branch: target_branch.to_string(),
        workspace_branch: workspace_branch.to_string(),
        workspace_path: workspace_path.to_string_lossy().to_string(),
        worktree_root_path: worktree_root_path.to_string_lossy().to_string(),
    })
}

/// 创建 Issue worktree，并在 `git worktree add` 成功之后、拷贝 `.worktreeinclude` 之前触发进度回调。
pub fn create_worktree_for_issue_with_progress(
    repo_path: impl AsRef<Path>,
    worktree_root_path: impl AsRef<Path>,
    issue_number: i64,
    target_branch: &str,
    on_before_copy_includes: Option<&dyn Fn()>,
) -> Result<CreatedWorktree, GitWorktreeError> {
    let repo_dir = ensure_repo_dir(repo_path.as_ref())?;
    let workspace_branch =
        crate::git::worktree_name::issue_worktree_base_name(issue_number, &repo_dir);
    create_worktree_for_branch_with_progress(
        &repo_dir,
        worktree_root_path,
        &workspace_branch,
        target_branch,
        on_before_copy_includes,
    )
}

/// 已删除的 Issue worktree 按基线最新提交重建，并在拷贝 `.worktreeinclude` 前触发进度回调。
pub fn recreate_issue_worktree_from_base_with_progress(
    repo_path: impl AsRef<Path>,
    workspace_path: impl AsRef<Path>,
    workspace_branch: &str,
    base_branch: &str,
    on_before_copy_includes: Option<&dyn Fn()>,
) -> Result<(), GitWorktreeError> {
    let repo_path = ensure_repo_dir(repo_path.as_ref())?;
    let workspace_path = workspace_path.as_ref();
    if workspace_path.is_dir() {
        return Ok(());
    }
    if workspace_path.exists() {
        return Err(GitWorktreeError::WorktreeRootInvalid(
            workspace_path.to_string_lossy().to_string(),
        ));
    }
    if let Some(parent) = workspace_path.parent() {
        prepare_worktree_root(parent)?;
    }

    let start_point = latest_base_start_point(&repo_path, base_branch);
    run_git(&repo_path, &["worktree", "prune"])?;
    run_git(
        &repo_path,
        &[
            "worktree",
            "add",
            "-B",
            workspace_branch,
            workspace_path.to_string_lossy().as_ref(),
            start_point.as_str(),
        ],
    )?;
    copy_includes_with_progress(&repo_path, workspace_path, on_before_copy_includes);
    super::worktree_list::invalidate(&repo_path);
    Ok(())
}
