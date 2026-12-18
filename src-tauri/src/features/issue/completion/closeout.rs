//! 脏工作区处理完之后，决定要不要弹出完成选择。

use crate::types::issue_completion::CloseoutAction;
use crate::types::project::ProjectPrTarget;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseoutRoute {
    /// 未识别宿主或 worktree 无新增提交：直接走本地对账（有提交则合并，无新增提交则直接清理）。
    Reconcile,
    /// 已在 base，或环境未就绪：不弹窗，直接结束。
    Complete,
    /// 环境就绪且不在 base：弹出选择。
    Prompt,
    /// 用户选了提交 PR/MR。
    OpenPullRequest,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppliedCloseout {
    pub action: CloseoutAction,
    pub base: String,
    pub draft: bool,
}

pub fn route_closeout(
    isolated_worktree: bool,
    branch_mismatch: bool,
    forge_known: bool,
    worktree_has_no_new_commits: bool,
    action: Option<CloseoutAction>,
) -> CloseoutRoute {
    // 没有隔离 worktree，或已经在 base 上：不弹窗，直接完成。
    if !isolated_worktree || !branch_mismatch {
        return CloseoutRoute::Complete;
    }
    if !forge_known || worktree_has_no_new_commits {
        return CloseoutRoute::Reconcile;
    }
    match action {
        None => CloseoutRoute::Prompt,
        Some(CloseoutAction::MergeToBase) => CloseoutRoute::Reconcile,
        Some(CloseoutAction::OpenPullRequest) => CloseoutRoute::OpenPullRequest,
    }
}

/// 否，且今天会弹出完成选择窗、本次还没有选择：用已保存动作收尾。
pub fn applied_saved_closeout(
    isolated_worktree: bool,
    branch_mismatch: bool,
    forge_known: bool,
    worktree_has_no_new_commits: bool,
    decided: Option<CloseoutAction>,
    confirm_completion_action: bool,
    saved_action: CloseoutAction,
    saved_target: ProjectPrTarget,
    issue_base: Option<&str>,
    repo_default_branch: Option<&str>,
    draft: bool,
) -> Option<AppliedCloseout> {
    if confirm_completion_action || decided.is_some() {
        return None;
    }
    if route_closeout(
        isolated_worktree,
        branch_mismatch,
        forge_known,
        worktree_has_no_new_commits,
        None,
    ) != CloseoutRoute::Prompt
    {
        return None;
    }
    Some(AppliedCloseout {
        action: saved_action,
        base: resolved_saved_base(saved_target, issue_base, repo_default_branch),
        draft,
    })
}

fn resolved_saved_base(
    saved_target: ProjectPrTarget,
    issue_base: Option<&str>,
    repo_default_branch: Option<&str>,
) -> String {
    match saved_target {
        ProjectPrTarget::RepoDefault => repo_default_branch
            .or(issue_base)
            .unwrap_or("main")
            .to_string(),
        ProjectPrTarget::IssueBase => issue_base.unwrap_or("main").to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::{applied_saved_closeout, route_closeout, CloseoutRoute};
    use crate::types::issue_completion::CloseoutAction;
    use crate::types::project::ProjectPrTarget;

    #[test]
    fn on_base_completes_without_dialog() {
        assert_eq!(
            route_closeout(true, false, true, false, None),
            CloseoutRoute::Complete
        );
    }

    #[test]
    fn current_checkout_completes_without_dialog() {
        assert_eq!(
            route_closeout(false, true, true, false, None),
            CloseoutRoute::Complete
        );
    }

    #[test]
    fn unknown_host_keeps_merge() {
        assert_eq!(
            route_closeout(true, true, false, false, None),
            CloseoutRoute::Reconcile
        );
    }

    #[test]
    fn known_host_prompts_without_probing_cli() {
        assert_eq!(
            route_closeout(true, true, true, false, None),
            CloseoutRoute::Prompt
        );
    }

    #[test]
    fn known_host_prompts_then_opens() {
        assert_eq!(
            route_closeout(true, true, true, false, None),
            CloseoutRoute::Prompt
        );
        assert_eq!(
            route_closeout(
                true,
                true,
                true,
                false,
                Some(CloseoutAction::OpenPullRequest)
            ),
            CloseoutRoute::OpenPullRequest
        );
    }

    #[test]
    fn no_new_commits_bypasses_known_host_prompt_and_saved_open_pr() {
        assert_eq!(
            route_closeout(true, true, true, true, None),
            CloseoutRoute::Reconcile
        );
        assert_eq!(
            route_closeout(
                true,
                true,
                true,
                true,
                Some(CloseoutAction::OpenPullRequest)
            ),
            CloseoutRoute::Reconcile
        );
        assert!(applied_saved_closeout(
            true,
            true,
            true,
            true,
            None,
            false,
            CloseoutAction::OpenPullRequest,
            ProjectPrTarget::IssueBase,
            Some("main"),
            None,
            false,
        )
        .is_none());
        assert!(applied_saved_closeout(
            true,
            true,
            true,
            false,
            None,
            false,
            CloseoutAction::OpenPullRequest,
            ProjectPrTarget::IssueBase,
            Some("main"),
            None,
            false,
        )
        .is_some());
    }
}
