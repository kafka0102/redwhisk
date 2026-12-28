use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillUsageScene {
    IssueLaunch,
    SessionComposer,
}

impl SkillUsageScene {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::IssueLaunch => "issue_launch",
            Self::SessionComposer => "session_composer",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillUsageStatRecord {
    pub skill_key: String,
    pub skill_name: String,
    pub usage_count: i64,
    pub last_used_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamSkillBindingRankRecord {
    pub skill_key: String,
    pub skill_name: String,
    pub member_count: i64,
    pub required_member_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetSkillUsageRankingInput {
    pub scene: SkillUsageScene,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillUsageRankingResponse {
    pub scene: SkillUsageScene,
    pub recent_usage: Vec<SkillUsageStatRecord>,
    pub team_role_skills: Vec<TeamSkillBindingRankRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillUsageUpdatedEvent {
    pub scene: SkillUsageScene,
}
