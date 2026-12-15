use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetIssueDetailInput {
    pub project_id: i64,
    pub issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryIssueCompletionWritebackInput {
    pub project_id: i64,
    pub issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyIssueRecoveryInput {
    pub project_id: i64,
    pub issue_id: i64,
    pub action: RecoveryAction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueLinkRecord {
    pub id: i64,
    pub tracker_kind: String,
    pub tracker_instance: String,
    pub scope: String,
    pub external_id: String,
    pub external_number: Option<i64>,
    pub external_key: String,
    pub external_url: String,
    pub role: String,
    pub remote_lifecycle: String,
    pub remote_status_raw: String,
    pub remote_revision: Option<String>,
    pub author_login: Option<String>,
    pub assignees: Vec<String>,
    pub labels: Vec<String>,
    pub text_sync: String,
    pub progress_mode: String,
    pub sync_status: String,
    pub can_write: bool,
    pub can_edit_comment: bool,
    pub pending_outbox_count: i64,
    pub failed_outbox_count: i64,
    pub last_outbox_error: Option<String>,
    pub synced_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIssueSourceSummary {
    pub id: i64,
    pub tracker_kind: String,
    pub tracker_instance: String,
    pub scope: String,
    pub enabled: bool,
    pub default_progress_mode: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewPublishIssueInput {
    pub project_id: i64,
    pub issue_id: i64,
    pub source_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewPublishIssueResponse {
    pub title: String,
    pub body: String,
    pub labels: Vec<String>,
    pub assignees: Vec<String>,
    pub attachments_note: Option<String>,
    pub target_source: ProjectIssueSourceSummary,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishIssueToRemoteInput {
    pub project_id: i64,
    pub issue_id: i64,
    pub source_id: i64,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub assignees: Vec<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub backfill_progress_card: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkExistingRemoteIssueInput {
    pub project_id: i64,
    pub issue_id: i64,
    pub source_id: i64,
    pub remote_ref_or_url: String,
    pub conflict_strategy: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshIssueLinkCapabilitiesInput {
    pub project_id: i64,
    pub issue_id: i64,
    pub link_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlinkIssueLinkInput {
    pub project_id: i64,
    pub issue_id: i64,
    pub link_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushIssueTextToRemoteInput {
    pub project_id: i64,
    pub issue_id: i64,
    pub link_id: i64,
    #[serde(default)]
    pub expected_rev: Option<String>,
    #[serde(default)]
    pub force_overwrite: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryIssueLinkOutboxInput {
    pub project_id: i64,
    pub issue_id: i64,
    #[serde(default)]
    pub link_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetailRecord {
    pub projection: Option<IssueDetailProjection>,
    pub linked_change_requests: Vec<LinkedChangeRequestSummary>,
    pub writeback_pending: bool,
    pub writeback_error: Option<String>,
    pub unavailable_banner: Option<UnavailableBanner>,
    pub links: Vec<IssueLinkRecord>,
    pub available_sources: Vec<ProjectIssueSourceSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnavailableBanner {
    pub actions: Vec<RecoveryAction>,
    pub shows_delete_confirmation: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryAction {
    KeepLocal,
    Unlink,
    Retry,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetailProjection {
    pub provider: String,
    pub repo: String,
    pub external_url: String,
    pub remote_state: String,
    pub author_login: Option<String>,
    pub assignees: Vec<String>,
    pub labels: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedChangeRequestSummary {
    pub provider: String,
    pub url: String,
    pub number: Option<i64>,
    pub state: Option<String>,
    pub checks_ok: Option<i64>,
    pub checks_failed: Option<i64>,
    pub checks_pending: Option<i64>,
    pub title: Option<String>,
    pub source_branch: Option<String>,
    pub target_branch: Option<String>,
}
