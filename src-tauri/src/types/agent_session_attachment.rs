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

/// 随用户消息发送的单个附件。
///
/// 协议中立类型：只携带落盘路径、展示名、种类，具体 agent 实现（codex /
/// claude 等）负责把它编码进各自协议的输入块。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMessageAttachment {
    /// `save_agent_attachment` 返回的落盘绝对路径。
    pub path: String,
    /// 经过 sanitize 的展示名。
    pub display_name: String,
    pub kind: AgentAttachmentKind,
}

/// 根据文件路径扩展名推断附件种类，镜像 `features::issue::attachment::analyze_attachment` 的分类规则。
pub fn attachment_kind_from_path(path: &str) -> AgentAttachmentKind {
    let extension = std::path::Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match extension.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" => AgentAttachmentKind::Image,
        "pdf" => AgentAttachmentKind::Pdf,
        "doc" | "docx" => AgentAttachmentKind::Word,
        "txt" | "md" | "markdown" | "json" | "yaml" | "yml" | "toml" | "rs" | "ts" | "tsx"
        | "js" | "jsx" | "css" | "html" | "xml" | "sh" | "sql" => AgentAttachmentKind::Text,
        _ => AgentAttachmentKind::Generic,
    }
}

#[cfg(test)]
mod tests {
    use super::{attachment_kind_from_path, AgentAttachmentKind};

    #[test]
    fn attachment_kind_from_path_classifies_supported_extensions() {
        assert_eq!(
            attachment_kind_from_path("/tmp/shot.PNG"),
            AgentAttachmentKind::Image
        );
        assert_eq!(
            attachment_kind_from_path("/tmp/spec.pdf"),
            AgentAttachmentKind::Pdf
        );
        assert_eq!(
            attachment_kind_from_path("/tmp/note.docx"),
            AgentAttachmentKind::Word
        );
        assert_eq!(
            attachment_kind_from_path("/tmp/readme.md"),
            AgentAttachmentKind::Text
        );
        assert_eq!(
            attachment_kind_from_path("/tmp/archive.bin"),
            AgentAttachmentKind::Generic
        );
        assert_eq!(
            attachment_kind_from_path("/tmp/README"),
            AgentAttachmentKind::Generic
        );
    }
}
