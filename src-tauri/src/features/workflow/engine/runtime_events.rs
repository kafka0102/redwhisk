use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::types::workflow_run::{
    WorkflowNodeUpdatedEvent, WorkflowProgressEvent, WorkflowRunEventRecord, WorkflowRunNodeRecord,
    WorkflowRunRecord, WorkflowRunUpdatedEvent, WORKFLOW_NODE_UPDATED_EVENT,
    WORKFLOW_PROGRESS_EVENT, WORKFLOW_RUN_UPDATED_EVENT,
};

use super::runtime_manager::WorkflowRuntimeManager;

const AGENT_SESSION_LIST_CHANGED_EVENT: &str = "agent-session-list-changed";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkflowSessionListChangedPayload {
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
}

#[cfg(test)]
#[derive(Debug, Clone, PartialEq)]
pub enum RecordedWorkflowEvent {
    RunUpdated(WorkflowRunUpdatedEvent),
    NodeUpdated(WorkflowNodeUpdatedEvent),
    Progress(WorkflowProgressEvent),
    IssueSessionStartProgress(crate::types::agent_session::IssueSessionStartProgressEvent),
    SessionListChanged {
        project_id: i64,
        session_id: Option<i64>,
        reason: &'static str,
    },
}

fn build_run_updated_event(run: &WorkflowRunRecord) -> WorkflowRunUpdatedEvent {
    WorkflowRunUpdatedEvent {
        project_id: run.project_id,
        issue_id: run.issue_id,
        run_id: run.id,
        status: run.status,
        active_node_id: run.active_node_id.clone(),
        anchor_session_id: run.anchor_session_id,
    }
}

fn build_node_updated_event(
    run: &WorkflowRunRecord,
    node: &WorkflowRunNodeRecord,
) -> WorkflowNodeUpdatedEvent {
    WorkflowNodeUpdatedEvent {
        project_id: run.project_id,
        issue_id: run.issue_id,
        run_id: run.id,
        node_id: node.node_id.clone(),
        status: node.status,
        attempt: node.attempt,
        session_id: node.session_id,
    }
}

fn build_progress_event(event: &WorkflowRunEventRecord) -> WorkflowProgressEvent {
    WorkflowProgressEvent {
        seq: event.seq,
        run_id: event.run_id,
        issue_id: event.issue_id,
        project_id: event.project_id,
        node_id: event.node_id.clone(),
        event_type: event.event_type,
        attempt: event.attempt,
        rework_count: event.rework_count,
        payload: event.payload.clone(),
        created_at: event.created_at,
    }
}

pub fn emit_workflow_run_updated(
    app: Option<&AppHandle>,
    runtime: Option<&WorkflowRuntimeManager>,
    run: &WorkflowRunRecord,
) {
    let payload = build_run_updated_event(run);
    #[cfg(test)]
    if let Some(rt) = runtime {
        rt.record_event(RecordedWorkflowEvent::RunUpdated(payload.clone()));
    }
    #[cfg(not(test))]
    let _ = runtime;
    if let Some(app_handle) = app {
        let _ = app_handle.emit(WORKFLOW_RUN_UPDATED_EVENT, payload);
    }
}

pub fn emit_workflow_node_updated(
    app: Option<&AppHandle>,
    runtime: Option<&WorkflowRuntimeManager>,
    run: &WorkflowRunRecord,
    node: &WorkflowRunNodeRecord,
) {
    let payload = build_node_updated_event(run, node);
    #[cfg(test)]
    if let Some(rt) = runtime {
        rt.record_event(RecordedWorkflowEvent::NodeUpdated(payload.clone()));
    }
    #[cfg(not(test))]
    let _ = runtime;
    if let Some(app_handle) = app {
        let _ = app_handle.emit(WORKFLOW_NODE_UPDATED_EVENT, payload);
    }
}

pub fn emit_workflow_progress_event(
    app: Option<&AppHandle>,
    runtime: Option<&WorkflowRuntimeManager>,
    event: &WorkflowRunEventRecord,
) {
    let payload = build_progress_event(event);
    #[cfg(test)]
    if let Some(rt) = runtime {
        rt.record_event(RecordedWorkflowEvent::Progress(payload.clone()));
    }
    #[cfg(not(test))]
    let _ = runtime;
    if let Some(app_handle) = app {
        let _ = app_handle.emit(WORKFLOW_PROGRESS_EVENT, payload);
    }
}

pub fn emit_workflow_session_list_changed(
    app: Option<&AppHandle>,
    runtime: Option<&WorkflowRuntimeManager>,
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
) {
    #[cfg(test)]
    if let Some(rt) = runtime {
        rt.record_event(RecordedWorkflowEvent::SessionListChanged {
            project_id,
            session_id,
            reason,
        });
    }
    #[cfg(not(test))]
    let _ = runtime;
    if let Some(app_handle) = app {
        let _ = app_handle.emit(
            AGENT_SESSION_LIST_CHANGED_EVENT,
            WorkflowSessionListChangedPayload {
                project_id,
                session_id,
                reason,
            },
        );
    }
}

pub fn emit_workflow_project_list_changed(app: Option<&AppHandle>, project_id: i64, reason: &str) {
    if let Some(app_handle) = app {
        crate::features::project::commands::emit_project_list_changed(
            app_handle, project_id, reason,
        );
    }
}

pub fn emit_workflow_code_workspace_roots_updated(
    app: Option<&AppHandle>,
    data_dir: &Path,
    project_id: i64,
) {
    if let Some(app_handle) = app {
        crate::features::agent_session::workspace_commands::emit_code_workspace_roots_updated(
            app_handle, data_dir, project_id,
        );
    }
}

pub fn emit_workflow_issue_timeline_changed(
    app: Option<&AppHandle>,
    issue_id: i64,
    session_id: Option<i64>,
) {
    if let Some(app_handle) = app {
        crate::features::issue::emit_issue_timeline_changed(app_handle, Some(issue_id), session_id);
    }
}

pub fn emit_workflow_issue_session_start_progress(
    app: Option<&AppHandle>,
    runtime: Option<&WorkflowRuntimeManager>,
    event: &crate::types::agent_session::IssueSessionStartProgressEvent,
) {
    #[cfg(test)]
    if let Some(rt) = runtime {
        rt.record_event(RecordedWorkflowEvent::IssueSessionStartProgress(
            event.clone(),
        ));
    }
    #[cfg(not(test))]
    let _ = runtime;
    if let Some(app_handle) = app {
        crate::features::agent_session::commands::emit_issue_session_start_progress(
            app_handle, event,
        );
    }
}

pub fn emit_transition_events(
    app: Option<&AppHandle>,
    runtime: Option<&WorkflowRuntimeManager>,
    run: &WorkflowRunRecord,
    prev_nodes: &[WorkflowRunNodeRecord],
    next_nodes: &[WorkflowRunNodeRecord],
    persisted_events: &[WorkflowRunEventRecord],
) {
    for evt in persisted_events {
        emit_workflow_progress_event(app, runtime, evt);
    }
    for next in next_nodes {
        let changed = prev_nodes
            .iter()
            .find(|p| p.node_id == next.node_id)
            .map_or(true, |p| {
                p.status != next.status
                    || p.attempt != next.attempt
                    || p.session_id != next.session_id
                    || p.waiting_reason != next.waiting_reason
            });
        if changed {
            emit_workflow_node_updated(app, runtime, run, next);
        }
    }
    emit_workflow_run_updated(app, runtime, run);
    if !persisted_events.is_empty() {
        emit_workflow_issue_timeline_changed(app, run.issue_id, None);
        if let Some(rt) = runtime {
            rt.notify_outbox_worker();
        }
    }
}
