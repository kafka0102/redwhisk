use serde::{Deserialize, Serialize};

use crate::types::saved_agent_skill::{SavedAgentSkillRecord, SkillSourceKind};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SkillInstallConflictPolicy {
    #[default]
    Overwrite,
    Rename,
    Skip,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallSkillFromGitInput {
    pub source_url: String,
    pub conflict_policy: Option<SkillInstallConflictPolicy>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallSkillFromZipInput {
    pub zip_path: String,
    pub conflict_policy: Option<SkillInstallConflictPolicy>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallSkillOutcome {
    Installed,
    Overwritten,
    Renamed,
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallSkillResult {
    pub outcome: InstallSkillOutcome,
    pub skill: Option<SavedAgentSkillRecord>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateManagedSkillInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateManagedSkillResult {
    pub updated: bool,
    pub previous_sha256: Option<String>,
    pub current_sha256: Option<String>,
    pub skill: SavedAgentSkillRecord,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadSavedAgentSkillContentInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAgentSkillContentResponse {
    pub skill_id: i64,
    pub content: String,
    pub editable: bool,
    pub resolved_path: Option<String>,
    pub content_sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateManagedSkillContentInput {
    pub id: i64,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateManagedSkillContentResult {
    pub skill: SavedAgentSkillRecord,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetSavedAgentSkillDeleteImpactInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAgentSkillTeamMemberRef {
    pub team_id: i64,
    pub team_name: String,
    pub member_id: i64,
    pub member_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAgentSkillDeleteImpact {
    pub skill_id: i64,
    pub source_kind: SkillSourceKind,
    pub location: Option<String>,
    pub label_refs: Vec<String>,
    pub team_member_refs: Vec<SavedAgentSkillTeamMemberRef>,
}
