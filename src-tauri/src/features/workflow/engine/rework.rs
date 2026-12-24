use std::collections::BTreeMap;

use serde_json::json;

use crate::types::workflow_run::{
    WorkflowRunEventType, WorkflowRunNodeRecord, WorkflowRunNodeStatus,
};

use super::dispatch::{dispatch_node, park_waiting};
use super::effects::{EngineEffect, EngineState, GateBlockingItem, RunEventDraft};

pub(super) fn count_blocking_by_category(items: &[GateBlockingItem]) -> BTreeMap<String, i64> {
    let mut counts = BTreeMap::new();
    for item in items {
        if item.blocking {
            *counts
                .entry(item.category.as_str().to_string())
                .or_insert(0) += 1;
        }
    }
    counts
}

pub(super) fn find_rework_target(
    nodes: &[WorkflowRunNodeRecord],
    source_idx: usize,
) -> Option<usize> {
    let source = &nodes[source_idx];
    let target_id = source.reject_to_node_id.as_deref()?;
    nodes.iter().position(|n| {
        n.node_id == target_id
            && n.node_order < source.node_order
            && n.status != WorkflowRunNodeStatus::Skipped
    })
}

#[allow(clippy::too_many_arguments)]
pub(super) fn apply_auto_rework(
    state: &mut EngineState,
    source_idx: usize,
    reason: String,
    trigger: &str,
    exit_code: Option<i32>,
    blocking: Vec<GateBlockingItem>,
    now_ms: i64,
    effects: &mut Vec<EngineEffect>,
    events: &mut Vec<RunEventDraft>,
) {
    let blocking_counts = count_blocking_by_category(&blocking);
    let Some(target_idx) = find_rework_target(&state.nodes, source_idx) else {
        let payload = json!({
            "decision": "rework",
            "waitingReason": "invalid_reject_target",
            "rejectToNodeId": state.nodes[source_idx].reject_to_node_id,
            "summary": reason,
            "blocking": blocking,
            "blockingCategoryCounts": blocking_counts,
        });
        park_waiting(
            state,
            source_idx,
            "invalid_reject_target",
            payload,
            now_ms,
            events,
        );
        return;
    };
    if state.nodes[source_idx].rework_count >= state.nodes[source_idx].max_reworks {
        let payload = json!({
            "decision": "rework",
            "waitingReason": "rework_limit_exceeded",
            "reworkCount": state.nodes[source_idx].rework_count,
            "maxReworks": state.nodes[source_idx].max_reworks,
            "summary": reason,
            "exitCode": exit_code,
            "blocking": blocking,
            "blockingCategoryCounts": blocking_counts,
        });
        park_waiting(
            state,
            source_idx,
            "rework_limit_exceeded",
            payload,
            now_ms,
            events,
        );
        return;
    }
    state.nodes[source_idx].rework_count += 1;
    let src_order = state.nodes[source_idx].node_order;
    let src_id = state.nodes[source_idx].node_id.clone();
    let src_attempt = state.nodes[source_idx].attempt;
    let src_rework = state.nodes[source_idx].rework_count;
    let tgt_order = state.nodes[target_idx].node_order;
    let tgt_id = state.nodes[target_idx].node_id.clone();
    mark_nodes_stale(&mut state.nodes, tgt_order, Some(src_order), false, now_ms);
    events.push(RunEventDraft::sanitized(
        &state.run,
        Some(src_id.clone()),
        WorkflowRunEventType::Rework,
        src_attempt,
        src_rework,
        json!({
            "sourceNodeId": src_id,
            "targetNodeId": tgt_id,
            "reason": reason,
            "trigger": trigger,
            "exitCode": exit_code,
            "blocking": blocking,
            "blockingCategoryCounts": blocking_counts,
        }),
        now_ms,
    ));
    dispatch_node(
        state,
        target_idx,
        now_ms,
        Some(reason),
        None,
        blocking,
        effects,
        events,
    );
}

pub(super) fn mark_nodes_stale(
    nodes: &mut [WorkflowRunNodeRecord],
    min_order_exclusive: i64,
    max_order_inclusive: Option<i64>,
    reset_rework_count: bool,
    now_ms: i64,
) {
    for node in nodes.iter_mut() {
        let in_range = node.node_order > min_order_exclusive
            && max_order_inclusive.map_or(true, |max| node.node_order <= max);
        if !in_range || node.status == WorkflowRunNodeStatus::Skipped {
            continue;
        }
        node.status = WorkflowRunNodeStatus::Stale;
        node.session_id = None;
        node.waiting_reason = None;
        node.updated_at = now_ms;
        if reset_rework_count {
            node.rework_count = 0;
            node.gate_decision = None;
            node.gate_reason = None;
            node.gate_result = None;
            node.summary = None;
            node.finished_at = None;
        }
    }
}
