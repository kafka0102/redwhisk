use serde::{Deserialize, Serialize};

use crate::types::agent_session::WorkspaceMode;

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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartStandaloneAgentSessionResult {
    pub session_id: i64,
}
