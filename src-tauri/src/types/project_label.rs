use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectLabelScope {
    Project,
    Global,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLabelIssueStats {
    pub total: i64,
    pub open: i64,
    pub running: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLabelRecord {
    pub id: i64,
    pub name: String,
    pub scope: ProjectLabelScope,
    pub project_id: Option<i64>,
    pub color: String,
    pub workflow_skill: Option<String>,
    pub workflow_ids: Vec<i64>,
    pub skill_ids: Vec<i64>,
    pub del: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_stats: Option<ProjectLabelIssueStats>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ListProjectLabelsInput {
    #[serde(default)]
    pub scope: Option<ProjectLabelScope>,
    #[serde(default)]
    pub project_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLabelListResponse {
    pub labels: Vec<ProjectLabelRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProjectLabelInput {
    #[serde(default)]
    pub id: Option<i64>,
    pub name: String,
    #[serde(default)]
    pub scope: Option<ProjectLabelScope>,
    #[serde(default)]
    pub project_id: Option<i64>,
    pub color: String,
    #[serde(default)]
    pub workflow_skill: Option<String>,
    #[serde(default)]
    pub workflow_ids: Option<Vec<i64>>,
    #[serde(default)]
    pub skill_ids: Option<Vec<i64>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteProjectLabelInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetProjectLabelDeleteImpactInput {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLabelDeleteImpact {
    pub label_id: i64,
    pub workflow_names: Vec<String>,
    pub skill_names: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_stats: Option<ProjectLabelIssueStats>,
}
