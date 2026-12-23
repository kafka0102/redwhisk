use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompletionProgressScope {
    IssueFlow,
    IssueNoSession,
    StandaloneSession,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompletionProgressRoute {
    MergeToBase,
    NoMerge,
    OpenPullRequest,
    RemoteCloseOnly,
    StandaloneWorktree,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompletionNoMergeReason {
    CurrentBranch,
    NoNewCommits,
    KeepExternalWorktree,
    AlreadyMerged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompletionProgressPhase {
    DetectingWorkspace,
    DiscardingChanges,
    MergingWorktree,
    CleaningWorktree,
    PushingBranch,
    PublishingChangeRequest,
    ClosingRemoteIssue,
    ArchivingAndCompleting,
    CommittingCompletion,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionProgressEvent {
    pub scope: CompletionProgressScope,
    pub project_id: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<i64>,
    pub route: CompletionProgressRoute,
    pub phase: CompletionProgressPhase,
    pub steps: Vec<CompletionProgressPhase>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_merge_reason: Option<CompletionNoMergeReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}
