use serde::{Deserialize, Serialize};

use super::project_issue_source::{IssueProgressMode, IssueSyncScope};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIssueSourceRecord {
    pub id: i64,
    pub project_id: i64,
    pub tracker_kind: String,
    pub tracker_instance: String,
    pub scope: String,
    pub enabled: bool,
    pub sync_scope: IssueSyncScope,
    pub sync_filter_json: String,
    pub sync_interval_seconds: i64,
    pub create_default: bool,
    pub writeback_close_on_complete: bool,
    pub writeback_close_on_pr_merge: bool,
    pub writeback_comment: bool,
    pub default_progress_mode: IssueProgressMode,
    pub base_url: String,
    pub workspace_id: String,
    pub workspace_name: String,
    pub remote_project_id: String,
    pub remote_project_name: String,
    pub has_pat: bool,
    pub auth_status: String,
    pub account_login: Option<String>,
    pub sync_cursor: Option<String>,
    pub last_synced_at: Option<i64>,
    pub last_sync_error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateMulticaIssueSourceInput {
    pub project_id: i64,
    pub base_url: String,
    #[serde(default)]
    pub pat: Option<String>,
    pub workspace_id: String,
    #[serde(default)]
    pub workspace_name: Option<String>,
    pub remote_project_id: String,
    #[serde(default)]
    pub remote_project_name: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub sync_scope: Option<IssueSyncScope>,
    #[serde(default)]
    pub sync_filter_json: Option<String>,
    #[serde(default)]
    pub sync_interval_seconds: Option<i64>,
    #[serde(default)]
    pub create_default: Option<bool>,
    #[serde(default)]
    pub writeback_close_on_complete: Option<bool>,
    #[serde(default)]
    pub writeback_close_on_pr_merge: Option<bool>,
    #[serde(default)]
    pub writeback_comment: Option<bool>,
    #[serde(default)]
    pub default_progress_mode: Option<IssueProgressMode>,
    #[serde(default)]
    pub account_login: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMulticaIssueSourceInput {
    pub project_id: i64,
    pub source_id: i64,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub pat: Option<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub workspace_name: Option<String>,
    #[serde(default)]
    pub remote_project_id: Option<String>,
    #[serde(default)]
    pub remote_project_name: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub sync_scope: Option<IssueSyncScope>,
    #[serde(default)]
    pub sync_filter_json: Option<String>,
    #[serde(default)]
    pub sync_interval_seconds: Option<i64>,
    #[serde(default)]
    pub create_default: Option<bool>,
    #[serde(default)]
    pub writeback_close_on_complete: Option<bool>,
    #[serde(default)]
    pub writeback_close_on_pr_merge: Option<bool>,
    #[serde(default)]
    pub writeback_comment: Option<bool>,
    #[serde(default)]
    pub default_progress_mode: Option<IssueProgressMode>,
    #[serde(default)]
    pub account_login: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MulticaProjectOption {
    pub id: String,
    pub name: String,
    pub key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MulticaWorkspaceOption {
    pub id: String,
    pub name: String,
    pub slug: Option<String>,
    pub projects: Vec<MulticaProjectOption>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestMulticaConnectionInput {
    #[serde(default)]
    pub project_id: Option<i64>,
    #[serde(default)]
    pub source_id: Option<i64>,
    pub base_url: String,
    #[serde(default)]
    pub pat: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestMulticaConnectionResponse {
    pub auth_status: String,
    pub account_login: Option<String>,
    pub viewer_name: Option<String>,
    pub workspaces: Vec<MulticaWorkspaceOption>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIssueSourceSyncOutcome {
    pub source_id: i64,
    pub tracker_kind: String,
    pub outcome: String,
    pub imported_count: usize,
    pub updated_count: usize,
    pub timelines_synced: usize,
    pub sync_cursor: Option<String>,
    pub last_synced_at: Option<i64>,
    pub last_sync_error: Option<String>,
}
