use crate::types::agent_profile::AgentType;
use crate::types::agent_team::{AgentTeamRecord, TeamMemberRecord};
use crate::types::saved_agent_skill::SkillSourceKind;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkflowNodeType {
    Interactive,
    Agent,
    Script,
    Approval,
}

impl WorkflowNodeType {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Interactive => "interactive",
            Self::Agent => "agent",
            Self::Script => "script",
            Self::Approval => "approval",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "interactive" => Some(Self::Interactive),
            "agent" => Some(Self::Agent),
            "script" => Some(Self::Script),
            "approval" => Some(Self::Approval),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WorkflowReportMode {
    #[default]
    Card,
    Comment,
    None,
}

impl WorkflowReportMode {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Card => "card",
            Self::Comment => "comment",
            Self::None => "none",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "card" => Some(Self::Card),
            "comment" => Some(Self::Comment),
            "none" => Some(Self::None),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowNodeConfig {
    pub id: String,
    pub name: String,
    pub node_type: WorkflowNodeType,
    pub enabled: bool,
    pub optional: bool,
    pub reject_to_node_id: Option<String>,
    pub max_reworks: i64,
    pub report_mode: WorkflowReportMode,
    pub instruction: String,
    pub team_member_id: Option<i64>,
    pub model_override: Option<String>,
    pub require_confirm_after: bool,
    pub command: String,
    pub timeout_sec: i64,
    pub approval_checklist: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowDefinitionRecord {
    pub id: i64,
    pub name: String,
    pub default_team_id: i64,
    pub template_key: Option<String>,
    pub is_default: bool,
    pub nodes: Vec<WorkflowNodeConfig>,
    pub bound_project_names: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowSnapshotAgentProfile {
    pub id: i64,
    pub name: String,
    pub agent_type: AgentType,
    pub command: String,
    pub mode: String,
    pub dangerous: bool,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowSnapshotSkill {
    pub id: i64,
    pub name: String,
    pub source_kind: SkillSourceKind,
    pub summary: String,
    pub managed_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowSnapshotMember {
    pub member: TeamMemberRecord,
    pub agent_profile: Option<WorkflowSnapshotAgentProfile>,
    pub required_skills: Vec<WorkflowSnapshotSkill>,
    pub available_skills: Vec<WorkflowSnapshotSkill>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowExecutionSnapshot {
    pub workflow: WorkflowDefinitionRecord,
    pub team: AgentTeamRecord,
    pub members: Vec<WorkflowSnapshotMember>,
}
