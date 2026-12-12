use serde::{Deserialize, Serialize};

use crate::types::agent_profile::AgentType;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfileProbeStatus {
    pub profile_id: i64,
    pub available: bool,
    pub version: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredLocalAgentCli {
    pub agent_type: AgentType,
    pub display_name: String,
    pub command: String,
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverLocalAgentClisResponse {
    pub profile_statuses: Vec<AgentProfileProbeStatus>,
    pub unconfigured_clis: Vec<DiscoveredLocalAgentCli>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetAgentProfileDeleteImpactInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfileTeamMemberRef {
    pub team_id: i64,
    pub team_name: String,
    pub member_id: i64,
    pub member_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfileDeleteImpact {
    pub profile_id: i64,
    pub is_last_profile: bool,
    pub active_session_count: i64,
    pub team_member_refs: Vec<AgentProfileTeamMemberRef>,
}
