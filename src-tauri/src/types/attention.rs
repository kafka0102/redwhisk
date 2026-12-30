use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttentionScopeKind {
    All,
    Project,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttentionItemKind {
    PermissionRequested,
    WorkflowWaitingApproval,
    WorkflowFailed,
    TurnCompleted,
    AttentionRequested,
    ReviewIdle,
    WorkflowCompleted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttentionUrgency {
    Urgent,
    Normal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttentionItem {
    pub session_id: i64,
    pub project_id: i64,
    pub project_name: String,
    pub title: String,
    pub kind: AttentionItemKind,
    pub urgency: AttentionUrgency,
    pub summary: String,
    pub updated_at: i64,
    pub is_synthetic_workflow: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncAttentionSnapshotInput {
    pub scope_kind: AttentionScopeKind,
    pub scope_project_id: Option<i64>,
    pub badge_count: usize,
    pub items: Vec<AttentionItem>,
    pub global_badge_count: usize,
    pub global_items: Vec<AttentionItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttentionSnapshot {
    pub revision: u64,
    pub scope_kind: AttentionScopeKind,
    pub scope_project_id: Option<i64>,
    pub badge_count: usize,
    pub items: Vec<AttentionItem>,
    pub global_badge_count: usize,
    pub global_items: Vec<AttentionItem>,
}

impl Default for AttentionSnapshot {
    fn default() -> Self {
        Self {
            revision: 0,
            scope_kind: AttentionScopeKind::All,
            scope_project_id: None,
            badge_count: 0,
            items: Vec::new(),
            global_badge_count: 0,
            global_items: Vec::new(),
        }
    }
}
