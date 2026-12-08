use serde::{Deserialize, Serialize};

use crate::types::issue::DetectAgentCommitCompletionOutcome;
use crate::types::issue_completion::{CompleteIssueFlowAction, DirtyWorkspaceOption};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteStandaloneAgentSessionInput {
    pub project_id: i64,
    pub session_id: i64,
    pub dirty_decision: Option<DirtyWorkspaceOption>,
    /// 跳过未提交改动检查；无状态多轮流程中客户端在收到 `ConfirmWorktreeCleanup`
    /// 且返回结果的 `ignoreDirty == true` 时，须将该布尔值透传回下一轮入参。
    pub ignore_dirty: Option<bool>,
    pub branch_name: Option<String>,
    pub actual_path: Option<String>,
    pub continue_after_commit: Option<bool>,
    pub worktree_cleanup_decision: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteStandaloneAgentSessionResult {
    pub action: CompleteIssueFlowAction,
    pub session_id: i64,
    pub message: String,
    pub merge_block_reason: Option<String>,
    pub target_branch: Option<String>,
    pub workspace_branch: Option<String>,
    pub workspace_path: Option<String>,
    pub actual_path: Option<String>,
    pub drifted: bool,
    pub head_before: Option<String>,
    pub archive_log_path: Option<String>,
    pub worktree_cleaned: bool,
    /// 当轮是否已通过 `Skip` / `continueAfterCommit(true)` / `ignoreDirty(true)` 跨过 dirty 检查；
    /// 收到 `ConfirmWorktreeCleanup` 且该字段为 `true` 时，客户端下一轮须透传 `ignoreDirty: true`。
    pub ignore_dirty: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectStandaloneAgentCommitCompletionInput {
    pub project_id: i64,
    pub session_id: i64,
    pub head_before: String,
    pub actual_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectStandaloneAgentCommitCompletionResult {
    pub outcome: DetectAgentCommitCompletionOutcome,
    pub head: Option<String>,
    pub message: String,
}
