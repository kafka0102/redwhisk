use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::types::agent_profile::AgentType;
use crate::types::agent_team::{AgentTeamRecord, TeamMemberRecord, ToolPermission};
use crate::types::saved_agent_skill::SkillSourceKind;
use crate::types::workflow::{
    WorkflowDefinitionRecord, WorkflowExecutionSnapshot, WorkflowNodeConfig,
    WorkflowRunStatsSummary, WorkflowSnapshotAgentProfile, WorkflowSnapshotMember,
    WorkflowSnapshotSkill,
};
use crate::types::workflow_run::{
    WorkflowNodeOverride, WorkflowSnapshotPayload, WorkflowWorkspaceMode,
};

macro_rules! remote_vec_with {
    ($mod_name:ident, $helper:literal, $item:ty) => {
        mod $mod_name {
            use super::*;
            #[derive(Serialize)]
            struct Wrap<'a>(#[serde(with = $helper)] &'a $item);
            #[derive(Deserialize)]
            struct Unwrap(#[serde(with = $helper)] $item);

            pub fn serialize<S: Serializer>(v: &[$item], s: S) -> Result<S::Ok, S::Error> {
                v.iter().map(Wrap).collect::<Vec<_>>().serialize(s)
            }
            pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<$item>, D::Error> {
                Ok(Vec::<Unwrap>::deserialize(d)?
                    .into_iter()
                    .map(|u| u.0)
                    .collect())
            }
        }
    };
}

mod option_agent_profile_serde {
    use super::*;
    #[derive(Serialize)]
    struct Wrap<'a>(#[serde(with = "StoredSnapshotAgentProfile")] &'a WorkflowSnapshotAgentProfile);
    #[derive(Deserialize)]
    struct Unwrap(#[serde(with = "StoredSnapshotAgentProfile")] WorkflowSnapshotAgentProfile);

    pub fn serialize<S: Serializer>(
        v: &Option<WorkflowSnapshotAgentProfile>,
        s: S,
    ) -> Result<S::Ok, S::Error> {
        v.as_ref().map(Wrap).serialize(s)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(
        d: D,
    ) -> Result<Option<WorkflowSnapshotAgentProfile>, D::Error> {
        Ok(Option::<Unwrap>::deserialize(d)?.map(|u| u.0))
    }
}

remote_vec_with!(vec_member_serde, "StoredTeamMember", TeamMemberRecord);
remote_vec_with!(
    vec_skill_serde,
    "StoredSnapshotSkill",
    WorkflowSnapshotSkill
);
remote_vec_with!(
    vec_snapshot_member_serde,
    "StoredSnapshotMember",
    WorkflowSnapshotMember
);
remote_vec_with!(
    vec_override_serde,
    "StoredNodeOverride",
    WorkflowNodeOverride
);

#[derive(Serialize, Deserialize)]
#[serde(remote = "WorkflowWorkspaceMode", rename_all = "snake_case")]
enum StoredWorkspaceMode {
    CurrentBranch,
    Worktree,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "WorkflowNodeOverride", rename_all = "camelCase")]
struct StoredNodeOverride {
    node_id: String,
    agent_profile_id: Option<i64>,
    model: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "WorkflowRunStatsSummary", rename_all = "camelCase")]
struct StoredWorkflowRunStatsSummary {
    run_total: i64,
    run_active: i64,
    success_rate: Option<i64>,
    avg_score: Option<i64>,
}

mod option_workflow_run_stats_serde {
    use super::*;
    #[derive(Serialize)]
    struct Wrap<'a>(#[serde(with = "StoredWorkflowRunStatsSummary")] &'a WorkflowRunStatsSummary);
    #[derive(Deserialize)]
    struct Unwrap(#[serde(with = "StoredWorkflowRunStatsSummary")] WorkflowRunStatsSummary);

    pub fn serialize<S: Serializer>(
        v: &Option<WorkflowRunStatsSummary>,
        s: S,
    ) -> Result<S::Ok, S::Error> {
        v.as_ref().map(Wrap).serialize(s)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(
        d: D,
    ) -> Result<Option<WorkflowRunStatsSummary>, D::Error> {
        Ok(Option::<Unwrap>::deserialize(d)?.map(|u| u.0))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "WorkflowDefinitionRecord", rename_all = "camelCase")]
struct StoredWorkflowDefinition {
    id: i64,
    name: String,
    default_team_id: i64,
    template_key: Option<String>,
    is_default: bool,
    nodes: Vec<WorkflowNodeConfig>,
    #[serde(default)]
    bound_project_names: Vec<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "option_workflow_run_stats_serde"
    )]
    run_stats: Option<WorkflowRunStatsSummary>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "TeamMemberRecord", rename_all = "camelCase")]
struct StoredTeamMember {
    id: i64,
    team_id: i64,
    name: String,
    abbr: String,
    avatar_color: String,
    summary: String,
    agent_profile_id: Option<i64>,
    default_model: Option<String>,
    tool_permission: ToolPermission,
    instructions: String,
    sort_order: i64,
    #[serde(default)]
    required_skill_ids: Vec<i64>,
    #[serde(default)]
    available_skill_ids: Vec<i64>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "AgentTeamRecord", rename_all = "camelCase")]
struct StoredAgentTeam {
    id: i64,
    name: String,
    description: String,
    is_default: bool,
    enable_leader: bool,
    leader_member_id: Option<i64>,
    max_dispatch_rounds: i64,
    #[serde(with = "vec_member_serde")]
    members: Vec<TeamMemberRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    run_count: Option<i64>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "WorkflowSnapshotAgentProfile", rename_all = "camelCase")]
struct StoredSnapshotAgentProfile {
    id: i64,
    name: String,
    agent_type: AgentType,
    command: String,
    mode: String,
    dangerous: bool,
    enabled: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "WorkflowSnapshotSkill", rename_all = "camelCase")]
struct StoredSnapshotSkill {
    id: i64,
    name: String,
    source_kind: SkillSourceKind,
    summary: String,
    managed_path: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "WorkflowSnapshotMember", rename_all = "camelCase")]
struct StoredSnapshotMember {
    #[serde(with = "StoredTeamMember")]
    member: TeamMemberRecord,
    #[serde(with = "option_agent_profile_serde")]
    agent_profile: Option<WorkflowSnapshotAgentProfile>,
    #[serde(default, with = "vec_skill_serde")]
    required_skills: Vec<WorkflowSnapshotSkill>,
    #[serde(default, with = "vec_skill_serde")]
    available_skills: Vec<WorkflowSnapshotSkill>,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "WorkflowExecutionSnapshot", rename_all = "camelCase")]
struct StoredExecutionSnapshot {
    #[serde(with = "StoredWorkflowDefinition")]
    workflow: WorkflowDefinitionRecord,
    #[serde(with = "StoredAgentTeam")]
    team: AgentTeamRecord,
    #[serde(with = "vec_snapshot_member_serde")]
    members: Vec<WorkflowSnapshotMember>,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "WorkflowSnapshotPayload", rename_all = "camelCase")]
struct StoredSnapshotPayload {
    #[serde(with = "StoredExecutionSnapshot")]
    execution: WorkflowExecutionSnapshot,
    #[serde(default, with = "vec_override_serde")]
    overrides: Vec<WorkflowNodeOverride>,
    #[serde(default)]
    skipped_node_ids: Vec<String>,
    #[serde(with = "StoredWorkspaceMode")]
    workspace_mode: WorkflowWorkspaceMode,
    target_branch: Option<String>,
    worktree_setup_command: Option<String>,
    source_context_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    base_commit_sha: Option<String>,
}

#[derive(Serialize)]
struct SnapshotSerializeWrap<'a>(
    #[serde(with = "StoredSnapshotPayload")] &'a WorkflowSnapshotPayload,
);

#[derive(Deserialize)]
struct SnapshotDeserializeWrap(#[serde(with = "StoredSnapshotPayload")] WorkflowSnapshotPayload);

pub(super) fn encode_snapshot_payload(
    snapshot: &WorkflowSnapshotPayload,
) -> rusqlite::Result<String> {
    serde_json::to_string(&SnapshotSerializeWrap(snapshot))
        .map_err(|_| rusqlite::Error::InvalidQuery)
}

pub(super) fn decode_snapshot_payload(
    snapshot_json: &str,
) -> rusqlite::Result<WorkflowSnapshotPayload> {
    serde_json::from_str::<SnapshotDeserializeWrap>(snapshot_json)
        .map(|w| w.0)
        .map_err(|_| rusqlite::Error::InvalidQuery)
}

pub(super) fn encode_json_value(value: &serde_json::Value) -> rusqlite::Result<String> {
    serde_json::to_string(value).map_err(|_| rusqlite::Error::InvalidQuery)
}

pub(super) fn decode_json_value(json_str: &str) -> rusqlite::Result<serde_json::Value> {
    serde_json::from_str(json_str).map_err(|_| rusqlite::Error::InvalidQuery)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_snapshot(
        run_stats: Option<WorkflowRunStatsSummary>,
        run_count: Option<i64>,
    ) -> WorkflowSnapshotPayload {
        WorkflowSnapshotPayload {
            execution: WorkflowExecutionSnapshot {
                workflow: WorkflowDefinitionRecord {
                    id: 1,
                    name: "wf".to_string(),
                    default_team_id: 2,
                    template_key: None,
                    is_default: true,
                    nodes: vec![],
                    bound_project_names: vec![],
                    run_stats,
                    created_at: 10,
                    updated_at: 20,
                },
                team: AgentTeamRecord {
                    id: 2,
                    name: "team".to_string(),
                    description: String::new(),
                    is_default: true,
                    enable_leader: false,
                    leader_member_id: None,
                    max_dispatch_rounds: 6,
                    members: vec![],
                    run_count,
                    created_at: 10,
                    updated_at: 20,
                },
                members: vec![],
            },
            overrides: vec![],
            skipped_node_ids: vec![],
            workspace_mode: WorkflowWorkspaceMode::CurrentBranch,
            target_branch: None,
            worktree_setup_command: None,
            source_context_summary: None,
            base_commit_sha: None,
        }
    }

    #[test]
    fn decode_snapshot_defaults_missing_run_stats_and_run_count() {
        // 历史快照不包含 workflow.runStats 与 team.runCount 键。
        let legacy_json = serde_json::json!({
            "execution": {
                "workflow": {
                    "id": 1,
                    "name": "wf",
                    "defaultTeamId": 2,
                    "templateKey": null,
                    "isDefault": true,
                    "nodes": [],
                    "boundProjectNames": [],
                    "createdAt": 10,
                    "updatedAt": 20
                },
                "team": {
                    "id": 2,
                    "name": "team",
                    "description": "",
                    "isDefault": true,
                    "enableLeader": false,
                    "leaderMemberId": null,
                    "maxDispatchRounds": 6,
                    "members": [],
                    "createdAt": 10,
                    "updatedAt": 20
                },
                "members": []
            },
            "overrides": [],
            "skippedNodeIds": [],
            "workspaceMode": "current_branch",
            "targetBranch": null,
            "worktreeSetupCommand": null,
            "sourceContextSummary": null
        })
        .to_string();

        let decoded = decode_snapshot_payload(&legacy_json).expect("legacy snapshot should decode");
        assert_eq!(decoded.execution.workflow.run_stats, None);
        assert_eq!(decoded.execution.team.run_count, None);
    }

    #[test]
    fn encode_snapshot_omits_none_run_stats_and_run_count() {
        let encoded = encode_snapshot_payload(&sample_snapshot(None, None))
            .expect("snapshot with None stats should encode");
        let value: serde_json::Value =
            serde_json::from_str(&encoded).expect("encoded snapshot should be valid json");

        let workflow = value["execution"]["workflow"]
            .as_object()
            .expect("workflow should be a json object");
        let team = value["execution"]["team"]
            .as_object()
            .expect("team should be a json object");

        assert!(!workflow.contains_key("runStats"));
        assert!(!team.contains_key("runCount"));
    }

    #[test]
    fn round_trips_some_run_stats_and_run_count() {
        let expected_stats = WorkflowRunStatsSummary {
            run_total: 6,
            run_active: 2,
            success_rate: Some(67),
            avg_score: Some(91),
        };
        let snapshot = sample_snapshot(Some(expected_stats.clone()), Some(4));

        let encoded = encode_snapshot_payload(&snapshot).expect("snapshot should encode");
        let decoded = decode_snapshot_payload(&encoded).expect("snapshot should decode");

        assert_eq!(decoded.execution.workflow.run_stats, Some(expected_stats));
        assert_eq!(decoded.execution.team.run_count, Some(4));
        assert_eq!(decoded, snapshot);
    }
}
