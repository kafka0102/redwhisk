use serde::{Deserialize, Serialize};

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
