use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAgentAttachmentInput {
    pub project_id: i64,
    pub session_id: i64,
    /// 前端经 `@tauri-apps/plugin-dialog` 拿到的本地源路径。
    pub source_path: String,
    /// 展示名（通常为源文件名）。
    pub display_name: String,
}

/// 附件种类字面量，镜像 `IssueAttachmentKind` 的字符串值。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentAttachmentKind {
    Image,
    Pdf,
    Word,
    Text,
    Generic,
}

impl From<crate::types::issue::IssueAttachmentKind> for AgentAttachmentKind {
    fn from(value: crate::types::issue::IssueAttachmentKind) -> Self {
        use crate::types::issue::IssueAttachmentKind;
        match value {
            IssueAttachmentKind::Image => Self::Image,
            IssueAttachmentKind::Pdf => Self::Pdf,
            IssueAttachmentKind::Word => Self::Word,
            IssueAttachmentKind::Text => Self::Text,
            IssueAttachmentKind::Generic => Self::Generic,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAgentAttachmentResult {
    /// 附件落盘后的绝对路径。
    pub path: String,
    /// 经过 sanitize 的展示名。
    pub display_name: String,
    pub kind: AgentAttachmentKind,
}
