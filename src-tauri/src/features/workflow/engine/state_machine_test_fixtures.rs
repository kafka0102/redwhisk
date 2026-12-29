use crate::types::agent_profile::AgentType;
use crate::types::agent_team::{AgentTeamRecord, TeamMemberRecord, ToolPermission};
use crate::types::workflow::{
    WorkflowDefinitionRecord, WorkflowExecutionSnapshot, WorkflowNodeConfig, WorkflowNodeType,
    WorkflowReportMode, WorkflowSnapshotAgentProfile, WorkflowSnapshotMember,
};
use crate::types::workflow_run::{
    WorkflowNodeOverride, WorkflowSnapshotPayload, WorkflowWorkspaceMode,
};

use super::*;

pub fn node_cfg(id: &str, node_type: WorkflowNodeType) -> WorkflowNodeConfig {
    WorkflowNodeConfig {
        id: id.to_string(),
        name: format!("Node {id}"),
        node_type,
        enabled: true,
        optional: false,
        reject_to_node_id: None,
        max_reworks: 1,
        report_mode: WorkflowReportMode::Card,
        instruction: format!("Do {id}"),
        team_member_id: Some(10),
        model_override: None,
        require_confirm_after: false,
        command: if node_type == WorkflowNodeType::Script {
            "cargo test".to_string()
        } else {
            String::new()
        },
        timeout_sec: 120,
        approval_checklist: String::new(),
        sub_workflow_id: None,
        gate_evidence_mode: crate::types::workflow::WorkflowGateEvidenceMode::Auto,
        pre_submit_check_command: None,
    }
}

pub fn make_snapshot(
    nodes: Vec<WorkflowNodeConfig>,
    skipped: Vec<&str>,
    overrides: Vec<WorkflowNodeOverride>,
) -> WorkflowSnapshotPayload {
    let member = TeamMemberRecord {
        id: 10,
        team_id: 2,
        name: "Coder".to_string(),
        abbr: "CD".to_string(),
        avatar_color: "#222222".to_string(),
        summary: "Coder".to_string(),
        agent_profile_id: Some(50),
        default_model: Some("sonnet-4".to_string()),
        tool_permission: ToolPermission::ReadWrite,
        instructions: "Write code".to_string(),
        sort_order: 0,
        required_skill_ids: vec![],
        available_skill_ids: vec![],
        created_at: 100,
        updated_at: 100,
    };
    let p50 = WorkflowSnapshotAgentProfile {
        id: 50,
        name: "Claude".to_string(),
        agent_type: AgentType::Claude,
        command: "claude".to_string(),
        mode: "default".to_string(),
        dangerous: false,
        enabled: true,
    };
    let p51 = WorkflowSnapshotAgentProfile {
        id: 51,
        name: "Codex".to_string(),
        agent_type: AgentType::Codex,
        command: "codex".to_string(),
        mode: "full_access".to_string(),
        dangerous: true,
        enabled: true,
    };
    WorkflowSnapshotPayload {
        execution: WorkflowExecutionSnapshot {
            workflow: WorkflowDefinitionRecord {
                id: 1,
                name: "Standard Flow".to_string(),
                default_team_id: 2,
                template_key: None,
                is_default: true,
                nodes,
                bound_project_names: vec![],
                run_stats: None,
                created_at: 100,
                updated_at: 100,
            },
            team: AgentTeamRecord {
                id: 2,
                name: "Core Team".to_string(),
                description: "Team".to_string(),
                is_default: true,
                enable_leader: false,
                leader_member_id: None,
                max_dispatch_rounds: 6,
                members: vec![member.clone()],
                run_count: None,
                created_at: 100,
                updated_at: 100,
            },
            members: vec![
                WorkflowSnapshotMember {
                    member: member.clone(),
                    agent_profile: Some(p50),
                    required_skills: vec![],
                    available_skills: vec![],
                },
                WorkflowSnapshotMember {
                    member: TeamMemberRecord {
                        id: 11,
                        agent_profile_id: Some(51),
                        ..member
                    },
                    agent_profile: Some(p51),
                    required_skills: vec![],
                    available_skills: vec![],
                },
            ],
        },
        overrides,
        skipped_node_ids: skipped.into_iter().map(str::to_string).collect(),
        workspace_mode: WorkflowWorkspaceMode::Worktree,
        target_branch: Some("main".to_string()),
        worktree_setup_command: None,
        source_context_summary: None,
        base_commit_sha: None,
    }
}

pub fn init_input(run_id: i64, snapshot: WorkflowSnapshotPayload) -> InitializeRunInput {
    InitializeRunInput {
        run_id,
        project_id: 100,
        issue_id: 200,
        workflow_definition_id: Some(1),
        team_id: Some(2),
        snapshot,
        source_session_id: None,
        workspace_path: Some("/tmp/repo-worktree".to_string()),
        parent_run_id: None,
        parent_node_id: None,
        nesting_depth: 0,
        now_ms: 1_000,
    }
}

pub fn rework_blocking(message: &str) -> Vec<GateBlockingItem> {
    vec![GateBlockingItem {
        category: GateBlockingCategory::Correctness,
        location: "src/lib.rs:1".to_string(),
        blocking: true,
        message: message.to_string(),
        fix_requirement: None,
    }]
}

pub fn gate_input(
    node_id: &str,
    attempt: i64,
    decision: GateDecisionInput,
    summary: &str,
    now_ms: i64,
) -> SubmitGateResultInput {
    SubmitGateResultInput {
        node_id: node_id.to_string(),
        attempt,
        decision,
        summary: summary.to_string(),
        action_required: None,
        artifacts: vec![],
        findings: vec![],
        blocking: vec![],
        now_ms,
    }
}

pub fn complete_node(
    node_id: &str,
    summary: Option<&str>,
    now_ms: i64,
) -> CompleteInteractiveNodeInput {
    CompleteInteractiveNodeInput {
        node_id: node_id.to_string(),
        summary: summary.map(str::to_string),
        now_ms,
    }
}

pub fn script_exit(
    node_id: &str,
    attempt: i64,
    exit_code: i32,
    output: &str,
    now_ms: i64,
) -> ScriptFinishedInput {
    ScriptFinishedInput {
        node_id: node_id.to_string(),
        attempt,
        outcome: ScriptOutcome::Exited {
            exit_code,
            output: output.to_string(),
        },
        now_ms,
    }
}

pub fn session_end(
    node_id: &str,
    attempt: Option<i64>,
    kind: AgentSessionEndKind,
    now_ms: i64,
) -> AgentSessionEndedInput {
    session_end_with_fallback(node_id, attempt, kind, None, now_ms)
}

pub fn session_end_with_fallback(
    node_id: &str,
    attempt: Option<i64>,
    kind: AgentSessionEndKind,
    fallback_summary: Option<&str>,
    now_ms: i64,
) -> AgentSessionEndedInput {
    AgentSessionEndedInput {
        node_id: node_id.to_string(),
        attempt,
        kind,
        fallback_summary: fallback_summary.map(str::to_string),
        now_ms,
    }
}

pub fn approve_gate(node_id: &str, reason: Option<&str>) -> HumanGateAction {
    HumanGateAction::Approve {
        node_id: node_id.to_string(),
        reason: reason.map(str::to_string),
    }
}

pub fn rerun_gate(node_id: &str, reason: Option<&str>) -> HumanGateAction {
    HumanGateAction::Rerun {
        node_id: node_id.to_string(),
        reason: reason.map(str::to_string),
    }
}

pub fn reject_gate(target_node_id: &str, reason: Option<&str>) -> HumanGateAction {
    HumanGateAction::RejectTo {
        target_node_id: target_node_id.to_string(),
        reason: reason.map(str::to_string),
    }
}

pub fn single_node_state(run_id: i64, node_id: &str, node_type: WorkflowNodeType) -> EngineState {
    initialize_run(init_input(
        run_id,
        make_snapshot(vec![node_cfg(node_id, node_type)], vec![], vec![]),
    ))
    .expect("single node init")
    .state
}
