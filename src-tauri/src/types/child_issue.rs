use serde::{Deserialize, Serialize};

use super::issue::{IssueAttachmentInput, IssueRecord, IssueStatus};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateChildIssueInput {
    pub project_id: i64,
    pub parent_issue_id: i64,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub stage: i64,
    #[serde(default)]
    pub attachments: Vec<IssueAttachmentInput>,
    #[serde(default)]
    pub label_ids: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<IssueStatus>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListChildIssuesInput {
    pub project_id: i64,
    pub parent_issue_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildIssueListResponse {
    pub issues: Vec<IssueRecord>,
}
