use std::collections::HashSet;

use crate::types::agent_profile::AgentType;
use crate::types::errors::CommandError;
use crate::types::workflow::{WorkflowNodeConfig, WorkflowNodeType};
use crate::types::workflow_directive::PlanRevisionOperation;
use crate::types::workflow_run::{
    NewWorkflowRunNodeRecord, WorkflowRunNodeRecord, WorkflowRunNodeStatus, WorkflowSnapshotPayload,
};

use super::init::resolve_member_and_profile;
use super::runtime_support::{to_new_node, validation_err};

pub(super) struct AppliedPlanDiff {
    pub(super) snapshot: WorkflowSnapshotPayload,
    pub(super) nodes: Vec<WorkflowRunNodeRecord>,
    pub(super) inserted_nodes: Vec<NewWorkflowRunNodeRecord>,
    pub(super) skipped_nodes: Vec<(String, String)>,
    pub(super) rebound_nodes: Vec<(String, i64, Option<String>, Option<AgentType>)>,
}

fn is_modifiable_status(status: WorkflowRunNodeStatus) -> bool {
    matches!(
        status,
        WorkflowRunNodeStatus::Pending | WorkflowRunNodeStatus::Stale
    )
}

fn ensure_modifiable(node: &WorkflowRunNodeRecord) -> Result<(), CommandError> {
    if is_modifiable_status(node.status) {
        Ok(())
    } else {
        Err(validation_err(
            "planRevisionNodeNotPending",
            "Plan revisions can only modify pending or stale workflow nodes.",
        ))
    }
}

pub(super) fn apply_operations_to_plan(
    snapshot: &WorkflowSnapshotPayload,
    nodes: &[WorkflowRunNodeRecord],
    operations: &[PlanRevisionOperation],
    now_ms: i64,
) -> Result<AppliedPlanDiff, CommandError> {
    let mut next_snapshot = snapshot.clone();
    let mut sim_nodes = nodes.to_vec();
    let mut inserted_nodes = Vec::new();
    let mut skipped_nodes = Vec::new();
    let mut rebound_nodes = Vec::new();

    for op in operations {
        match op {
            PlanRevisionOperation::InsertNode {
                after_node_id,
                node,
            } => {
                validate_inserted_node_cfg(&next_snapshot, &sim_nodes, node)?;
                let insert_idx = resolve_insert_index(&sim_nodes, after_node_id.as_deref())?;
                let (_, _, member_name, agent_type) =
                    resolve_member_and_profile(&next_snapshot, node);
                let new_node = WorkflowRunNodeRecord {
                    id: 0,
                    run_id: sim_nodes.first().map_or(0, |n| n.run_id),
                    node_id: node.id.clone(),
                    node_order: insert_idx as i64,
                    name: node.name.clone(),
                    node_type: node.node_type,
                    status: WorkflowRunNodeStatus::Pending,
                    attempt: 0,
                    rework_count: 0,
                    max_reworks: node.max_reworks,
                    reject_to_node_id: node.reject_to_node_id.clone(),
                    require_confirm_after: node.require_confirm_after,
                    report_mode: node.report_mode,
                    team_member_id: node.team_member_id,
                    member_name_snapshot: member_name,
                    agent_type_snapshot: agent_type,
                    session_id: None,
                    gate_decision: None,
                    gate_reason: None,
                    summary: None,
                    gate_result: None,
                    skip_reason: None,
                    waiting_reason: None,
                    started_at: None,
                    finished_at: None,
                    updated_at: now_ms,
                };
                inserted_nodes.push(to_new_node(&new_node));
                sim_nodes.insert(insert_idx, new_node);
                next_snapshot
                    .execution
                    .workflow
                    .nodes
                    .insert(insert_idx, node.clone());
            }
            PlanRevisionOperation::SkipNode {
                node_id,
                skip_reason,
            } => {
                let pos = find_sim_node(&sim_nodes, node_id)?;
                ensure_modifiable(&sim_nodes[pos])?;
                let reason = skip_reason
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(super::sanitize::sanitize_text)
                    .unwrap_or_else(|| "skipped_by_plan_revision".to_string());
                sim_nodes[pos].status = WorkflowRunNodeStatus::Skipped;
                sim_nodes[pos].skip_reason = Some(reason.clone());
                if !next_snapshot.skipped_node_ids.contains(node_id) {
                    next_snapshot.skipped_node_ids.push(node_id.clone());
                }
                skipped_nodes.push((node_id.clone(), reason));
            }
            PlanRevisionOperation::RebindMember {
                node_id,
                team_member_id,
            } => {
                let pos = find_sim_node(&sim_nodes, node_id)?;
                ensure_modifiable(&sim_nodes[pos])?;
                if !next_snapshot
                    .execution
                    .members
                    .iter()
                    .any(|m| m.member.id == *team_member_id)
                {
                    return Err(validation_err(
                        "workflowTeamMemberNotFound",
                        "Target team member does not belong to this workflow run's team.",
                    ));
                }
                if let Some(cfg_idx) = next_snapshot
                    .execution
                    .workflow
                    .nodes
                    .iter()
                    .position(|c| c.id == *node_id)
                {
                    next_snapshot.execution.workflow.nodes[cfg_idx].team_member_id =
                        Some(*team_member_id);
                    let cfg = next_snapshot.execution.workflow.nodes[cfg_idx].clone();
                    let (_, _, member_name, agent_type) =
                        resolve_member_and_profile(&next_snapshot, &cfg);
                    sim_nodes[pos].team_member_id = Some(*team_member_id);
                    sim_nodes[pos].member_name_snapshot = member_name.clone();
                    sim_nodes[pos].agent_type_snapshot = agent_type.clone();
                    rebound_nodes.push((node_id.clone(), *team_member_id, member_name, agent_type));
                }
            }
            PlanRevisionOperation::ReorderPending { node_ids } => {
                apply_reorder_pending(&mut sim_nodes, &mut next_snapshot, node_ids)?;
            }
        }
    }

    Ok(AppliedPlanDiff {
        snapshot: next_snapshot,
        nodes: sim_nodes,
        inserted_nodes,
        skipped_nodes,
        rebound_nodes,
    })
}

fn find_sim_node(nodes: &[WorkflowRunNodeRecord], node_id: &str) -> Result<usize, CommandError> {
    nodes
        .iter()
        .position(|n| n.node_id == node_id)
        .ok_or_else(|| validation_err("workflowNodeNotFound", "Workflow node was not found."))
}

fn resolve_insert_index(
    nodes: &[WorkflowRunNodeRecord],
    after_node_id: Option<&str>,
) -> Result<usize, CommandError> {
    let idx = match after_node_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(aid) => {
            let pos = find_sim_node(nodes, aid)?;
            ensure_modifiable(&nodes[pos])?;
            pos + 1
        }
        None => {
            if let Some(first) = nodes.first() {
                ensure_modifiable(first)?;
            }
            0
        }
    };
    for trailing in &nodes[idx..] {
        if !is_modifiable_status(trailing.status)
            && trailing.status != WorkflowRunNodeStatus::Skipped
        {
            return Err(validation_err(
                "planRevisionNodeNotPending",
                "Cannot insert a node before an active or completed workflow node.",
            ));
        }
    }
    Ok(idx)
}

fn validate_inserted_node_cfg(
    snapshot: &WorkflowSnapshotPayload,
    existing_nodes: &[WorkflowRunNodeRecord],
    cfg: &WorkflowNodeConfig,
) -> Result<(), CommandError> {
    if cfg.id.trim().is_empty() || existing_nodes.iter().any(|n| n.node_id == cfg.id) {
        return Err(validation_err(
            "workflowNodeIdInvalid",
            "Inserted workflow node must have a unique non-empty id.",
        ));
    }
    if cfg.name.trim().is_empty() {
        return Err(validation_err(
            "workflowNodeNameRequired",
            "Workflow node name is required.",
        ));
    }
    if let Some(mid) = cfg.team_member_id {
        if !snapshot
            .execution
            .members
            .iter()
            .any(|m| m.member.id == mid)
        {
            return Err(validation_err(
                "workflowTeamMemberNotFound",
                "Assigned team member does not belong to this workflow run's team.",
            ));
        }
    }
    if cfg.node_type == WorkflowNodeType::Script && cfg.enabled && cfg.command.trim().is_empty() {
        return Err(validation_err(
            "workflowScriptCommandRequired",
            "Enabled script node requires a non-empty command.",
        ));
    }
    if cfg.node_type == WorkflowNodeType::SubWorkflow
        && cfg.enabled
        && !cfg.sub_workflow_id.is_some_and(|id| id > 0)
    {
        return Err(validation_err(
            "workflowSubWorkflowRequired",
            "Enabled sub-workflow node requires a target workflow.",
        ));
    }
    Ok(())
}

fn apply_reorder_pending(
    sim_nodes: &mut [WorkflowRunNodeRecord],
    snapshot: &mut WorkflowSnapshotPayload,
    node_ids: &[String],
) -> Result<(), CommandError> {
    if node_ids.is_empty() {
        return Err(validation_err(
            "planRevisionOperationsRequired",
            "Reorder operation requires at least one node id.",
        ));
    }
    let mut seen = HashSet::new();
    let mut slot_indices = Vec::with_capacity(node_ids.len());
    for nid in node_ids {
        if !seen.insert(nid.as_str()) {
            return Err(validation_err(
                "workflowNodeIdInvalid",
                "Reorder nodeIds must not contain duplicates.",
            ));
        }
        let pos = find_sim_node(sim_nodes, nid)?;
        ensure_modifiable(&sim_nodes[pos])?;
        slot_indices.push(pos);
    }
    let mut sorted_slots = slot_indices.clone();
    sorted_slots.sort_unstable();

    let reordered_nodes: Vec<WorkflowRunNodeRecord> = slot_indices
        .iter()
        .map(|&idx| sim_nodes[idx].clone())
        .collect();
    let reordered_cfgs: Vec<WorkflowNodeConfig> = slot_indices
        .iter()
        .map(|&idx| snapshot.execution.workflow.nodes[idx].clone())
        .collect();

    for (slot, (node, cfg)) in sorted_slots
        .into_iter()
        .zip(reordered_nodes.into_iter().zip(reordered_cfgs.into_iter()))
    {
        sim_nodes[slot] = node;
        snapshot.execution.workflow.nodes[slot] = cfg;
    }
    Ok(())
}
