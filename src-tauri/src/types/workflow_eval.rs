use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TelemetryOutcome {
    Succeeded,
    Failed,
    WaitingApproval,
    Rework,
    Skipped,
}

impl TelemetryOutcome {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::WaitingApproval => "waiting_approval",
            Self::Rework => "rework",
            Self::Skipped => "skipped",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "succeeded" => Some(Self::Succeeded),
            "failed" => Some(Self::Failed),
            "waiting_approval" => Some(Self::WaitingApproval),
            "rework" => Some(Self::Rework),
            "skipped" => Some(Self::Skipped),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRunNodeTelemetryRecord {
    pub id: i64,
    pub run_id: i64,
    pub node_id: String,
    pub attempt: i64,
    pub session_id: Option<i64>,
    pub team_member_id: Option<i64>,
    pub agent_type: Option<String>,
    pub processing_ms: i64,
    pub token_input: i64,
    pub token_output: i64,
    pub token_cache: i64,
    pub tool_calls_total: i64,
    pub tool_calls_failed: i64,
    pub rework_triggered: i64,
    pub rework_reason: Option<String>,
    pub outcome: TelemetryOutcome,
    pub started_at: i64,
    pub finished_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunEvalDimensionKey {
    DeliveryOutcome,
    ControlFlow,
    DurationEfficiency,
    ToolEconomy,
    TokenEconomy,
    ErrorRecovery,
    DeliveryCompleteness,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunEvalDimensionScore {
    pub key: RunEvalDimensionKey,
    pub weight: f64,
    pub score: i64,
    pub detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunEvalRecommendationKind {
    IncreaseMaxReworks,
    EnableRequireConfirmAfter,
    AppendNodeInstruction,
    AdjustTeamMaxDispatchRounds,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunEvalRecommendation {
    pub id: String,
    pub kind: RunEvalRecommendationKind,
    pub title: String,
    pub description: String,
    pub target_node_id: Option<String>,
    pub target_team_id: Option<i64>,
    pub payload: serde_json::Value,
    pub applied: bool,
    pub applied_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRunEvalRecord {
    pub id: i64,
    pub run_id: i64,
    pub workflow_definition_id: i64,
    pub project_id: i64,
    pub total_score: i64,
    pub passed_threshold: bool,
    pub dimensions: Vec<RunEvalDimensionScore>,
    pub recommendations: Vec<RunEvalRecommendation>,
    pub summary: String,
    pub created_at: i64,
    #[serde(default)]
    pub auto_rework_count: i64,
    #[serde(default)]
    pub human_reject_count: i64,
    #[serde(default)]
    pub blocking_by_category: BTreeMap<String, i64>,
    #[serde(default)]
    pub retro_advice: Option<RunEvalRetroAdvice>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetWorkflowRunTelemetryAndEvalInput {
    pub run_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecalculateWorkflowRunEvalInput {
    pub run_id: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRunTelemetryAndEvalResponse {
    pub run_id: i64,
    pub telemetry: Vec<WorkflowRunNodeTelemetryRecord>,
    pub eval: Option<WorkflowRunEvalRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyRunEvalRecommendationInput {
    pub eval_id: i64,
    pub recommendation_id: String,
    #[serde(default)]
    pub anchor_id: Option<String>,
    #[serde(default)]
    pub instruction_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunEvalAnchorOption {
    pub id: String,
    pub label: String,
    pub desc: String,
    pub insert_line: i64,
    pub recommended: bool,
    #[serde(default)]
    pub anchor_kind: String,
    #[serde(default)]
    pub section_header: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewRunEvalRecommendationInput {
    pub eval_id: i64,
    pub recommendation_id: String,
    #[serde(default)]
    pub anchor_id: Option<String>,
    #[serde(default)]
    pub instruction_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunEvalRecommendationPreview {
    pub eval_id: i64,
    pub recommendation_id: String,
    pub kind: RunEvalRecommendationKind,
    pub workflow_name: String,
    pub target_node_id: Option<String>,
    pub target_node_name: Option<String>,
    pub target_team_id: Option<i64>,
    pub target_team_name: Option<String>,
    #[serde(default)]
    pub field_key: String,
    pub field_label: String,
    pub trigger_reason: String,
    #[serde(default)]
    pub position_key: String,
    pub position_reason: String,
    #[serde(default)]
    pub impact_key: String,
    pub impact_note: String,
    pub before_value: String,
    pub after_value: String,
    pub selected_anchor_id: Option<String>,
    pub anchor_options: Vec<RunEvalAnchorOption>,
    pub default_snippet: Option<String>,
    pub already_satisfied: bool,
    pub applied: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RetroScope {
    SingleRun,
    WorkflowAggregate,
}

impl RetroScope {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::SingleRun => "single_run",
            Self::WorkflowAggregate => "workflow_aggregate",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "single_run" => Some(Self::SingleRun),
            "workflow_aggregate" => Some(Self::WorkflowAggregate),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RetroDimensionKey {
    Navigation,
    AutomationChecks,
    Conventions,
    AgentsMd,
    ToolEconomy,
    GateConfig,
    ErrorRecovery,
}

impl RetroDimensionKey {
    pub const ALL: [Self; 7] = [
        Self::Navigation,
        Self::AutomationChecks,
        Self::Conventions,
        Self::AgentsMd,
        Self::ToolEconomy,
        Self::GateConfig,
        Self::ErrorRecovery,
    ];
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetroEvidenceItem {
    pub pattern_key: String,
    pub target_hint: String,
    pub title: String,
    pub summary: String,
    pub hit_session_count: i64,
    pub sample_excerpts: Vec<String>,
    pub session_ids: Vec<i64>,
    pub run_ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetroDimensionBucket {
    pub dimension: RetroDimensionKey,
    pub evidence_count: i64,
    pub items: Vec<RetroEvidenceItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetroReportRecord {
    pub id: i64,
    pub project_id: i64,
    pub workflow_definition_id: Option<i64>,
    pub run_id: Option<i64>,
    pub scope: RetroScope,
    pub analyzed_session_count: i64,
    pub skipped_clean_session_count: i64,
    pub dimensions: Vec<RetroDimensionBucket>,
    pub summary: String,
    pub deep_dive_session_id: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateRetroReportInput {
    pub project_id: i64,
    #[serde(default)]
    pub workflow_definition_id: Option<i64>,
    #[serde(default)]
    pub run_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListRetroReportsInput {
    pub project_id: i64,
    #[serde(default)]
    pub workflow_definition_id: Option<i64>,
    #[serde(default)]
    pub run_id: Option<i64>,
    #[serde(default)]
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetroReportListResponse {
    pub reports: Vec<RetroReportRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRetroDeepDiveInput {
    pub report_id: i64,
    #[serde(default)]
    pub agent_profile_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRetroDeepDiveResponse {
    pub report_id: i64,
    pub session_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRetroEvidenceSummary {
    pub dimension: RetroDimensionKey,
    pub count: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunManualRetroCandidateMode {
    Resume,
    New,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunManualRetroCandidate {
    pub target_id: String,
    pub node_id: String,
    pub node_name: String,
    pub member_id: Option<i64>,
    pub member_name: String,
    pub attempt: Option<i64>,
    pub session_id: Option<i64>,
    pub provider_session_id: Option<String>,
    pub mode: RunManualRetroCandidateMode,
    pub can_resume: bool,
    pub cannot_resume_reason: Option<String>,
    pub is_recommended: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunEvalRetroAdvice {
    pub should_recommend: bool,
    pub reason_code: String,
    pub reason: String,
    pub high_friction_session_count: i64,
    pub evidence_summary_by_dim: Vec<RunRetroEvidenceSummary>,
    pub recommended_target_id: Option<String>,
    pub candidates: Vec<RunManualRetroCandidate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRunManualRetroInput {
    pub run_id: i64,
    #[serde(default)]
    pub target_node_id: Option<String>,
    #[serde(default)]
    pub target_session_id: Option<i64>,
    #[serde(default)]
    pub force_new_session: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LaunchRunManualRetroMode {
    ResumedDevSession,
    StandaloneFallback,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRunManualRetroResponse {
    pub run_id: i64,
    pub session_id: i64,
    pub target_node_id: String,
    pub target_member_name: String,
    pub mode: LaunchRunManualRetroMode,
    pub fallback_reason: Option<String>,
}
