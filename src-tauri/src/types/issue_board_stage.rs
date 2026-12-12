use serde::{Deserialize, Serialize};

/// Issue 看板阶段全局开关变更事件名（跨窗 UI 同步）。
pub const ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT: &str = "issue-board-stage-settings-changed";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueBoardStageSettingsRecord {
    pub enable_planning_stage: bool,
    pub enable_blocked_stage: bool,
    pub enable_cancelled_stage: bool,
    pub planning_count: i64,
    pub blocked_count: i64,
    pub cancelled_count: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateIssueBoardStageSettingsInput {
    pub enable_planning_stage: bool,
    pub enable_blocked_stage: bool,
    pub enable_cancelled_stage: bool,
    pub confirm_migrate_to_backlog: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueBoardStageSettingsChangedEvent {
    pub settings: IssueBoardStageSettingsRecord,
    pub migrated_issue_count: i64,
    pub affected_project_ids: Vec<i64>,
}
