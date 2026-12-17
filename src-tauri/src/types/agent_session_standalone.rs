use serde::{Deserialize, Serialize};

use crate::types::agent_session::{IssueSessionStartProgressPhase, WorkspaceMode};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionTitleSource {
    Placeholder,
    Prompt,
    Auto,
    User,
}

impl SessionTitleSource {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Placeholder => "placeholder",
            Self::Prompt => "prompt",
            Self::Auto => "auto",
            Self::User => "user",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandaloneInitialAttachmentInput {
    pub source_path: String,
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartStandaloneAgentSessionInput {
    pub project_id: i64,
    pub agent_profile_id: i64,
    pub workspace_mode: Option<WorkspaceMode>,
    pub target_branch: Option<String>,
    pub worktree_setup_command: Option<String>,
    pub model: Option<String>,
    pub title: Option<String>,
    #[serde(default)]
    pub initial_prompt: Option<String>,
    #[serde(default)]
    pub initial_attachments: Option<Vec<StandaloneInitialAttachmentInput>>,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default)]
    pub skill_ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartStandaloneAgentSessionResult {
    pub session_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandaloneSessionStartProgressEvent {
    pub request_id: String,
    pub project_id: i64,
    pub phase: IssueSessionStartProgressPhase,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
}
