use serde::{Deserialize, Serialize};

use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::AgentSkillScope;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SkillSourceKind {
    Managed,
    #[default]
    Local,
}

impl SkillSourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Managed => "managed",
            Self::Local => "local",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "managed" => Some(Self::Managed),
            "local" => Some(Self::Local),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAgentSkillPath {
    pub agent_type: AgentType,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAgentSkillRecord {
    pub id: i64,
    pub name: String,
    pub scope: AgentSkillScope,
    pub project_id: Option<i64>,
    pub skill_paths: Vec<SavedAgentSkillPath>,
    pub source_kind: SkillSourceKind,
    pub source_origin: String,
    pub source_url: Option<String>,
    pub managed_path: Option<String>,
    pub content_sha256: Option<String>,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ref_count: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSavedAgentSkillInput {
    pub id: Option<i64>,
    pub name: String,
    pub scope: AgentSkillScope,
    pub project_id: Option<i64>,
    pub skill_paths: Vec<SavedAgentSkillPath>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListSavedAgentSkillsInput {
    pub scope: Option<AgentSkillScope>,
    pub project_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAgentSkillListResponse {
    pub skills: Vec<SavedAgentSkillRecord>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteSavedAgentSkillInput {
    pub id: i64,
}
