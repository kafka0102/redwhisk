#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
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

#[derive(Debug, Clone, PartialEq, Eq)]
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentTeamRecord {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub is_default: bool,
    pub enable_leader: bool,
    pub leader_member_id: Option<i64>,
    pub max_dispatch_rounds: i64,
    pub members: Vec<TeamMemberRecord>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowNodeMemberRef {
    pub workflow_id: i64,
    pub workflow_name: String,
    pub node_id: String,
    pub node_name: String,
}
