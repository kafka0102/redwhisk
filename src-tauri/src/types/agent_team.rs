use serde::{Deserialize, Serialize};

fn default_max_dispatch_rounds() -> i64 {
    6
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolPermission {
    ReadOnly,
    #[default]
    ReadWrite,
}

impl ToolPermission {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::ReadOnly => "read_only",
            Self::ReadWrite => "read_write",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "read_only" => Some(Self::ReadOnly),
            "read_write" => Some(Self::ReadWrite),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkillRequirementKind {
    Required,
    Available,
}

impl SkillRequirementKind {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Required => "required",
            Self::Available => "available",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "required" => Some(Self::Required),
            "available" => Some(Self::Available),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamMemberRecord {
    pub id: i64,
    pub team_id: i64,
    pub name: String,
    pub abbr: String,
    pub avatar_color: String,
    pub summary: String,
    pub agent_profile_id: Option<i64>,
    pub default_model: Option<String>,
    pub tool_permission: ToolPermission,
    pub instructions: String,
    pub sort_order: i64,
    pub required_skill_ids: Vec<i64>,
    pub available_skill_ids: Vec<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTeamRecord {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub is_default: bool,
    pub enable_leader: bool,
    pub leader_member_id: Option<i64>,
    pub max_dispatch_rounds: i64,
    pub members: Vec<TeamMemberRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_count: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowNodeMemberRef {
    pub workflow_id: i64,
    pub workflow_name: String,
    pub node_id: String,
    pub node_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTeamListResponse {
    pub teams: Vec<AgentTeamRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetAgentTeamInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTeamMemberInput {
    #[serde(default)]
    pub id: Option<i64>,
    #[serde(default)]
    pub client_key: Option<String>,
    pub name: String,
    #[serde(default)]
    pub abbr: String,
    #[serde(default)]
    pub avatar_color: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub agent_profile_id: Option<i64>,
    #[serde(default)]
    pub default_model: Option<String>,
    #[serde(default)]
    pub tool_permission: ToolPermission,
    #[serde(default)]
    pub instructions: String,
    #[serde(default)]
    pub required_skill_ids: Vec<i64>,
    #[serde(default)]
    pub available_skill_ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAgentTeamInput {
    #[serde(default)]
    pub id: Option<i64>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub enable_leader: bool,
    #[serde(default)]
    pub leader_member_id: Option<i64>,
    #[serde(default)]
    pub leader_client_key: Option<String>,
    #[serde(default = "default_max_dispatch_rounds")]
    pub max_dispatch_rounds: i64,
    #[serde(default)]
    pub members: Vec<SaveTeamMemberInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateAgentTeamInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetDefaultAgentTeamInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetAgentTeamDeleteImpactInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTeamDeleteImpact {
    pub team_id: i64,
    pub is_last_team: bool,
    pub is_default: bool,
    pub bound_workflow_names: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAgentTeamInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetTeamMemberDeleteImpactInput {
    #[serde(default)]
    pub team_id: Option<i64>,
    pub member_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamMemberDeleteImpact {
    pub team_id: i64,
    pub member_id: i64,
    pub is_leader: bool,
    pub workflow_node_refs: Vec<WorkflowNodeMemberRef>,
}
