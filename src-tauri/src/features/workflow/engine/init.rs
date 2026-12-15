use std::collections::HashSet;

use serde_json::json;

use crate::types::agent_profile::AgentType;
use crate::types::workflow::WorkflowNodeConfig;
use crate::types::workflow_run::{
    WorkflowRunEventType, WorkflowRunNodeRecord, WorkflowRunNodeStatus, WorkflowRunRecord,
    WorkflowRunStatus, WorkflowSnapshotPayload,
};

use super::dispatch::{advance_or_complete, normalize_opt};
use super::effects::{EngineError, EngineErrorKind, EngineState, EngineTransition, RunEventDraft};
use super::state_machine::InitializeRunInput;

pub(super) fn initialize_run_impl(
    input: InitializeRunInput,
) -> Result<EngineTransition, EngineError> {
    if input.snapshot.execution.workflow.nodes.is_empty() {
        return Err(EngineError::new(
            EngineErrorKind::Validation,
            "workflowNodesRequired",
            "Workflow must contain at least one node.",
        ));
    }
    let run = WorkflowRunRecord {
        id: input.run_id,
        project_id: input.project_id,
        issue_id: input.issue_id,
        workflow_definition_id: input.workflow_definition_id,
        team_id: input.team_id,
        workflow_name_snapshot: input.snapshot.execution.workflow.name.clone(),
        team_name_snapshot: input.snapshot.execution.team.name.clone(),
        workspace_mode: input.snapshot.workspace_mode,
        target_branch: input.snapshot.target_branch.clone(),
        parent_run_id: input.parent_run_id,
        parent_node_id: input.parent_node_id,
        nesting_depth: input.nesting_depth,
        directive_rounds_used: 0,
        last_directive_pair: None,
        consecutive_pair_rounds: 0,
        snapshot: input.snapshot,
        status: WorkflowRunStatus::Running,
        revision: 1,
        active_node_id: None,
        anchor_session_id: None,
        source_session_id: input.source_session_id,
        workspace_path: input.workspace_path,
        started_at: input.now_ms,
        finished_at: None,
        updated_at: input.now_ms,
    };
    let skipped_ids: HashSet<&str> = run
        .snapshot
        .skipped_node_ids
        .iter()
        .map(String::as_str)
        .collect();
    let mut events = vec![RunEventDraft::sanitized(
        &run,
        None,
        WorkflowRunEventType::RunStarted,
        0,
        0,
        json!({ "revision": 1, "workflowName": run.workflow_name_snapshot, "teamName": run.team_name_snapshot }),
        input.now_ms,
    )];
    let mut nodes = Vec::with_capacity(run.snapshot.execution.workflow.nodes.len());
    for (idx, cfg) in run.snapshot.execution.workflow.nodes.iter().enumerate() {
        let (_, _, member_name, agent_type) = resolve_member_and_profile(&run.snapshot, cfg);
        let skip_reason = if !cfg.enabled {
            Some("disabled_in_template".to_string())
        } else if cfg.optional && skipped_ids.contains(cfg.id.as_str()) {
            Some("skipped_at_launch".to_string())
        } else {
            None
        };
        let status = if skip_reason.is_some() {
            WorkflowRunNodeStatus::Skipped
        } else {
            WorkflowRunNodeStatus::Pending
        };
        if let Some(reason) = &skip_reason {
            events.push(RunEventDraft::sanitized(
                &run,
                Some(cfg.id.clone()),
                WorkflowRunEventType::NodeSkipped,
                0,
                0,
                json!({ "skipReason": reason }),
                input.now_ms,
            ));
        }
        nodes.push(WorkflowRunNodeRecord {
            id: (idx + 1) as i64,
            run_id: run.id,
            node_id: cfg.id.clone(),
            node_order: idx as i64,
            name: cfg.name.clone(),
            node_type: cfg.node_type,
            status,
            attempt: 0,
            rework_count: 0,
            max_reworks: cfg.max_reworks,
            reject_to_node_id: cfg.reject_to_node_id.clone(),
            require_confirm_after: cfg.require_confirm_after,
            report_mode: cfg.report_mode,
            team_member_id: cfg.team_member_id,
            member_name_snapshot: member_name,
            agent_type_snapshot: agent_type,
            session_id: None,
            gate_decision: None,
            gate_reason: None,
            summary: None,
            gate_result: None,
            skip_reason,
            waiting_reason: None,
            started_at: None,
            finished_at: None,
            updated_at: input.now_ms,
        });
    }
    let mut state = EngineState { run, nodes };
    let mut effects = Vec::new();
    advance_or_complete(&mut state, input.now_ms, &mut effects, &mut events);
    Ok(EngineTransition {
        state,
        effects,
        events,
    })
}

pub(super) fn resolve_member_and_profile(
    snapshot: &WorkflowSnapshotPayload,
    cfg: &WorkflowNodeConfig,
) -> (
    Option<i64>,
    Option<String>,
    Option<String>,
    Option<AgentType>,
) {
    let member = cfg.team_member_id.and_then(|mid| {
        snapshot
            .execution
            .members
            .iter()
            .find(|m| m.member.id == mid)
    });
    let over = snapshot.overrides.iter().find(|o| o.node_id == cfg.id);
    let profile_id = over
        .and_then(|o| o.agent_profile_id)
        .or_else(|| member.and_then(|m| m.member.agent_profile_id));
    let agent_type = profile_id
        .and_then(|pid| {
            snapshot
                .execution
                .members
                .iter()
                .filter_map(|m| m.agent_profile.as_ref())
                .find(|p| p.id == pid)
                .map(|p| p.agent_type.clone())
        })
        .or_else(|| member.and_then(|m| m.agent_profile.as_ref().map(|p| p.agent_type.clone())));
    let model = over
        .and_then(|o| normalize_opt(o.model.as_deref(), 200))
        .or_else(|| normalize_opt(cfg.model_override.as_deref(), 200))
        .or_else(|| member.and_then(|m| normalize_opt(m.member.default_model.as_deref(), 200)));
    let member_name = member.map(|m| m.member.name.clone());
    (profile_id, model, member_name, agent_type)
}
