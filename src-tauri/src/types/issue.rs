use serde::{Deserialize, Serialize};

use crate::types::agent_session::{AgentSessionAttention, AgentSessionStatus};
use crate::types::project_label::ProjectLabelScope;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IssueAttachmentKind {
    Image,
    Pdf,
    Word,
    Text,
    Generic,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueAttachmentRecord {
    pub id: i64,
    pub issue_id: i64,
    pub display_name: String,
    pub stored_name: String,
    pub relative_path: String,
    pub absolute_path: String,
    pub mime_type: Option<String>,
    pub file_size: i64,
    pub kind: IssueAttachmentKind,
    pub is_previewable: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueAttachmentInput {
    pub attachment_id: Option<i64>,
    pub temp_token: Option<String>,
    pub source_path: Option<String>,
    pub display_name: String,
    pub mime_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueLabelRecord {
    pub id: i64,
    pub name: String,
    pub scope: ProjectLabelScope,
    pub project_id: Option<i64>,
    pub color: String,
    pub workflow_skill: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateIssueInput {
    pub project_id: i64,
    pub title: String,
    pub description: String,
    #[serde(default)]
    pub attachments: Vec<IssueAttachmentInput>,
    #[serde(default)]
    pub label_ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateIssueInput {
    pub project_id: i64,
    pub issue_id: i64,
    pub title: String,
    pub description: String,
    #[serde(default)]
    pub attachments: Vec<IssueAttachmentInput>,
    #[serde(default)]
    pub label_ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkIssueReviewInput {
    pub project_id: i64,
    pub issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdvanceIssueStatusInput {
    pub project_id: i64,
    pub issue_id: i64,
    pub target_status: IssueStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteIssueManualInput {
    pub project_id: i64,
    pub issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteIssueCleanInput {
    pub project_id: i64,
    pub issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareAgentCommitCompletionInput {
    pub project_id: i64,
    pub issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendAgentCommitPromptInput {
    pub project_id: i64,
    pub issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectAgentCommitCompletionInput {
    pub project_id: i64,
    pub issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetIssueSummaryInput {
    pub project_id: i64,
    pub issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteIssueInput {
    pub project_id: i64,
    pub issue_id: i64,
    /// Omitted on the wire means false. Host deletion runs only when this is true.
    #[serde(default)]
    pub sync_delete_host: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteIssueResult {
    pub issue_id: i64,
    pub linked_session_id: Option<i64>,
    /// Linked session 的 log 路径，供 command 层在 soft-delete 后删除磁盘日志。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linked_session_log_path: Option<String>,
    /// RedWhisk 管理的 worktree 清理上下文；非 RedWhisk 或不存在时为 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_cleanup: Option<DeleteIssueWorktreeCleanup>,
    /// Issue 关联的全部 session id（含历史会话），供删除流程清理附件目录。
    #[serde(skip)]
    pub cleanup_session_ids: Vec<i64>,
    /// Issue 关联会话除 `linked_session_log_path` 外的其余日志文件（历史 `log_path` / `runtime_log_path`）。
    #[serde(skip)]
    pub cleanup_session_log_paths: Vec<String>,
}

/// 删除 Issue 后用于 best-effort 清理 worktree 的上下文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteIssueWorktreeCleanup {
    pub repo_path: String,
    pub workspace_path: String,
    pub workspace_branch: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetIssueWorktreeStatusInput {
    pub project_id: i64,
    pub issue_id: i64,
}

/// Issue 关联 worktree 的残留状态。
///
/// `exists` 以最近一次 worktree session 的 `workspace_path` 目录是否存在为准；
/// `can_delete` 仅在目录存在且 worktree 由 RedWhisk 管理时为真，前端据此决定
/// 是否弹出"删除同名 worktree"确认框。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueWorktreeStatusResult {
    pub exists: bool,
    pub can_delete: bool,
    pub workspace_path: Option<String>,
    pub workspace_branch: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteIssueWorktreeInput {
    pub project_id: i64,
    pub issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteIssueWorktreeResult {
    pub issue_id: i64,
    pub deleted: bool,
    pub workspace_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCommitChangedFileSummary {
    pub status: String,
    pub path: String,
    pub old_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCommitCompletionPreview {
    pub issue_id: i64,
    pub session_id: i64,
    pub option: String,
    pub head: String,
    pub changed_files_count: usize,
    pub changed_files: Vec<AgentCommitChangedFileSummary>,
    pub completion_prompt: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendAgentCommitPromptResult {
    pub issue_id: i64,
    pub session_id: i64,
    pub provider_session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DetectAgentCommitCompletionOutcome {
    Completed,
    NoCommitDetected,
    /// 检测到新 commit，但需用户确认是否继续标记完成（phase → ConfirmingContinueAfterCommit）。
    CommitDetected,
    /// 自动提交回合已结束，HEAD 未前进，工作区仍有未提交文件。
    CommitTurnFinishedDirty,
    GitOperationBlocked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectAgentCommitCompletionResult {
    pub outcome: DetectAgentCommitCompletionOutcome,
    pub issue: IssueRecord,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueSummaryCompletionInfo {
    pub option: String,
    pub result: String,
    pub commit_hash: Option<String>,
    pub failure_reason: Option<String>,
    pub head_before: Option<String>,
    pub head_after: Option<String>,
    pub changed_files_json: Option<String>,
    pub created_at: i64,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pull_request_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueSummaryRecord {
    pub issue: IssueRecord,
    pub session_started_at: Option<i64>,
    pub session_closed_at: Option<i64>,
    pub completion: Option<IssueSummaryCompletionInfo>,
    pub diagnostics: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueListResponse {
    pub issues: Vec<IssueRecord>,
    /// 看板首屏各状态 Issue 总数；仅在 per_status_limit 路径返回，其余路径为 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_totals: Option<IssueStatusTotals>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetIssueTimelineInput {
    pub project_id: i64,
    pub issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueTimelineResponse {
    pub entries: Vec<IssueTimelineEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueTimelineEntry {
    pub action_type: IssueTimelineActionType,
    pub actor: IssueTimelineActor,
    pub created_at: i64,
    /// 评论动作（`IssueCommentAdded`）内联的评论正文；其余动作为 `None`。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment_body: Option<String>,
    /// 条目来源。远程评论不是本地 `issue_comments` 动作。
    pub source: IssueTimelineSource,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IssueTimelineSource {
    Local,
    Remote,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IssueTimelineActionType {
    IssueCreated,
    AgentSessionStarted,
    IssueReviewMarked,
    IssueStatusChanged,
    IssueCompleted,
    IssueCommentAdded,
    RemoteComment,
    RemoteEvent,
    RemoteOrigin,
}

impl IssueTimelineActionType {
    /// 将 `issue_actions.action_type` 字符串解析为时间轴动作类型。
    /// 返回 `None` 表示该动作不应进入时间轴（未知类型或 `issue_deleted`）。
    pub fn from_action_str(value: &str) -> Option<Self> {
        Some(match value {
            "issue_created" => Self::IssueCreated,
            "agent_session_started" => Self::AgentSessionStarted,
            "issue_review_marked" => Self::IssueReviewMarked,
            "issue_status_changed" => Self::IssueStatusChanged,
            "issue_completed" => Self::IssueCompleted,
            "issue_comment_added" => Self::IssueCommentAdded,
            _ => return None,
        })
    }
}

/// Issue 时间轴变更事件名（与 TS `ISSUE_TIMELINE_CHANGED_EVENT` 同步）。
pub const ISSUE_TIMELINE_CHANGED_EVENT: &str = "issue-timeline-changed";

/// `issue-timeline-changed` 事件载荷（与 TS `IssueTimelineChangedEvent` 同步）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueTimelineChangedEvent {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub issue_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueTimelineActor {
    pub name: String,
    pub avatar_path: Option<String>,
    /// 远程操作者的安全头像 URL（仅远程条目存在且经协议校验；本地条目为 `None`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
    /// 操作者类型：`user`、`agent` 或 `remote`。前端按此切换头像来源。
    pub actor_kind: String,
    /// Agent 操作者的类型（如 `codex` / `claude`）；用户操作者为 `None`。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_type: Option<String>,
}

/// 看板四个甬道的 Issue 总数（按状态分组、仅统计未删除 Issue）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IssueStatusTotals {
    pub backlog: i64,
    pub running: i64,
    pub review: i64,
    pub completed: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueRecord {
    pub id: i64,
    /// 项目内不可逆递增编号，由 repository 在创建事务内分配（MAX(number)+1）。
    pub number: i64,
    pub project_id: i64,
    pub title: String,
    pub description: String,
    #[serde(default)]
    pub attachments: Vec<IssueAttachmentRecord>,
    #[serde(default)]
    pub labels: Vec<IssueLabelRecord>,
    #[serde(skip)]
    pub label_ids: Vec<i64>,
    pub status: IssueStatus,
    pub linked_session_id: Option<i64>,
    pub linked_session_status: Option<AgentSessionStatus>,
    pub linked_session_attention: Option<AgentSessionAttention>,
    pub linked_session_log_path: Option<String>,
    pub linked_session_latest_output: Option<String>,
    /// 关联 Session 的 Agent profile。无关联 Session 时为 None。
    pub linked_session_agent_profile_id: Option<i64>,
    /// 关联 Session 的展示形式：`json` 或 `tui`。
    pub linked_session_display_mode: Option<String>,
    /// 关联 Session 的 Provider 会话标识。空字符串按 None 返回。
    pub linked_session_provider_session_id: Option<String>,
    /// 关联 Session 的 Agent 类型，用于判断 TUI 能否续接。
    pub linked_session_agent_type: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    /// 进入当前 `status` 的时刻（epoch 毫秒）；仅在状态迁移时刷新，与 `updated_at` 职责分离。
    pub status_changed_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IssueStatus {
    Backlog,
    Running,
    Review,
    Completed,
}

pub fn issue_status_to_str(value: &IssueStatus) -> &'static str {
    match value {
        IssueStatus::Backlog => "backlog",
        IssueStatus::Running => "running",
        IssueStatus::Review => "review",
        IssueStatus::Completed => "completed",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewIssueAttachmentInput {
    pub project_id: i64,
    pub attachment_id: Option<i64>,
    pub source_path: Option<String>,
    pub display_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportIssueAttachmentInput {
    pub project_id: i64,
    pub attachment_id: Option<i64>,
    pub source_path: Option<String>,
    pub display_name: Option<String>,
    pub target_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveIssueAttachmentDraftInput {
    pub source_path: String,
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveIssueAttachmentDraftResult {
    pub path: String,
    pub display_name: String,
    pub kind: IssueAttachmentKind,
    pub is_previewable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueAttachmentPreview {
    pub attachment_id: Option<i64>,
    pub display_name: String,
    pub kind: IssueAttachmentKind,
    pub is_previewable: bool,
    pub text_content: Option<String>,
    pub absolute_path: Option<String>,
}
