use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteAgentSessionTerminalInput {
    pub project_id: i64,
    pub session_id: i64,
    pub data: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResizeAgentSessionTerminalInput {
    pub project_id: i64,
    pub session_id: i64,
    pub rows: u16,
    pub cols: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreAgentSessionTerminalInput {
    pub project_id: i64,
    pub session_id: i64,
    #[serde(default)]
    pub since_sequence: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreAgentSessionTerminalResult {
    pub session_id: i64,
    pub sequence: u64,
    pub chunks: Vec<Vec<u8>>,
    pub is_complete: bool,
    pub is_active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delta_base64: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscribeAgentSessionTerminalOutputInput {
    pub project_id: i64,
    pub session_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadAgentSessionTerminalInput {
    pub project_id: i64,
    pub session_id: i64,
    pub max_bytes: Option<usize>,
    /// 缺省读归档或当前会话日志。`runtimeReplay` 读完成后留下的运行日志副本。
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadAgentSessionTerminalResult {
    pub session_id: i64,
    pub snapshot: String,
    pub is_active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_truncated: Option<bool>,
}
