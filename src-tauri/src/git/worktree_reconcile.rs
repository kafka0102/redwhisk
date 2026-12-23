use std::path::Path;

use super::worktree::{
    cleanup_worktree, ensure_clean_worktree, rebase_and_fast_forward, worktree_has_no_new_commits,
    GitWorktreeDirtyRole, GitWorktreeError,
};

/// Narrow inputs for Worktree 对账（不含 owner 策略）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeReconcileRequest<'a> {
    pub repo_path: &'a Path,
    pub workspace_path: &'a Path,
    pub workspace_branch: &'a str,
    pub target_branch: &'a str,
}

/// Worktree 对账过程中的真实执行阶段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorktreeReconcileProgressPhase {
    Merging,
    Cleaning,
}

/// 对账并清理 worktree，并在进入合并与清理阶段前触发进度回调。
///
/// 当 workspace 路径不存在时视为 no-op 且不发射阶段事件。
pub fn reconcile_worktree_with_progress(
    request: WorktreeReconcileRequest<'_>,
    mut on_phase: impl FnMut(WorktreeReconcileProgressPhase),
) -> Result<(), GitWorktreeError> {
    // 路径不存在时 no-op，与历史完成流自由函数一致；分支名为空则继续走 git（失败由调用方 block），不做静默成功。
    if !request.workspace_path.exists() {
        return Ok(());
    }

    if worktree_has_no_new_commits(
        request.repo_path,
        request.workspace_path,
        request.target_branch,
        request.workspace_branch,
    )
    .unwrap_or(false)
    {
        ensure_clean_worktree(request.workspace_path, GitWorktreeDirtyRole::Workspace)?;
    } else {
        on_phase(WorktreeReconcileProgressPhase::Merging);
        rebase_and_fast_forward(
            request.repo_path,
            request.workspace_path,
            request.target_branch,
            request.workspace_branch,
        )?;
    }
    on_phase(WorktreeReconcileProgressPhase::Cleaning);
    cleanup_worktree(
        request.repo_path,
        request.workspace_path.to_string_lossy().as_ref(),
        request.workspace_branch,
    )?;
    Ok(())
}

/// 对账并清理 worktree（中性对账，不解读所有权）：有新增提交时合入目标分支后清理，无新增提交时校验自身干净后直接清理。
pub fn reconcile_worktree(request: WorktreeReconcileRequest<'_>) -> Result<(), GitWorktreeError> {
    reconcile_worktree_with_progress(request, |_| {})
}
