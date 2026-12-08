use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentSlashCommandSource {
    BuiltIn,
    ProjectCustom,
    UserCustom,
    LiveSession,
    CachedSession,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentSlashCommandAvailability {
    Ready,
    PendingConnection,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSlashCommand {
    pub name: String,
    pub description: Option<String>,
    pub input_hint: Option<String>,
    pub source: AgentSlashCommandSource,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListAgentSlashCommandsInput {
    pub project_id: i64,
    #[serde(default)]
    pub session_id: Option<i64>,
    #[serde(default)]
    pub agent_profile_id: Option<i64>,
    #[serde(default)]
    pub workspace_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListAgentSlashCommandsResponse {
    pub commands: Vec<AgentSlashCommand>,
    pub availability: AgentSlashCommandAvailability,
}
