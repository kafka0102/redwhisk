use rusqlite::{params, Connection, OptionalExtension};
use serde_json::json;

use crate::db::issue_repository::IssueRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::errors::CommandError;
use crate::types::issue::{IssueRecord, IssueStatus};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    NewWorkflowRunEventRecord, StartWorkflowRunInput, WorkflowRunEventType, WorkflowRunListFilter,
    WorkflowRunNodeStatus, WorkflowRunNodeUpdate, WorkflowRunRecord, WorkflowRunStatus,
    WorkflowWorkspaceMode,
};

use super::effects::{EngineState, RunEventDraft, MAX_SUBWORKFLOW_DEPTH};
use super::runtime_events::{
    emit_transition_events, emit_workflow_node_updated, emit_workflow_progress_event,
};
use super::runtime_service::WorkflowEngineService;
use super::runtime_support::{
    current_epoch_millis, load_run_detail, map_engine_error, open_db, persistence_err,
    validation_err,
};
use super::state_machine::{
    handle_child_barrier_resolved, handle_subworkflow_finished, ChildBarrierResolvedInput,
    SubWorkflowFinishedInput,
};

#[derive(Debug, Clone)]
pub(super) struct SubWorkflowParent {
    pub(super) parent_run_id: i64,
    pub(super) parent_node_id: String,
    pub(super) nesting_depth: i64,
}

#[derive(Debug, Clone)]
pub(super) enum DeferredCrossRunAction {
    StartChildIssueRun(StartWorkflowRunInput),
    LaunchSubWorkflow {
        parent_run_id: i64,
        parent_node_id: String,
        sub_workflow_id: i64,
        nesting_depth: i64,
        workspace_path: Option<String>,
        mark_failed_on_launch_err: bool,
    },
}

impl WorkflowEngineService<'_> {
    pub(super) fn execute_deferred_cross_run_actions(
        &self,
        conn: &Connection,
        actions: Vec<DeferredCrossRunAction>,
    ) -> Result<(), CommandError> {
        for action in actions {
            match action {
                DeferredCrossRunAction::StartChildIssueRun(input) => {
                    self.start_workflow_run(input)?;
                }
                DeferredCrossRunAction::LaunchSubWorkflow {
                    parent_run_id,
                    parent_node_id,
                    sub_workflow_id,
                    nesting_depth,
                    workspace_path,
                    mark_failed_on_launch_err,
                } => {
                    if let Err(err) = self.launch_sub_workflow(
                        conn,
                        parent_run_id,
                        &parent_node_id,
                        sub_workflow_id,
                        nesting_depth,
                        workspace_path,
                    ) {
                        if mark_failed_on_launch_err {
                            let updated_run = {
                                let lock = self.runtime.run_lock(parent_run_id);
                                let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
                                self.record_node_launch_failure(
                                    conn,
                                    parent_run_id,
                                    &parent_node_id,
                                    &err.message,
                                );
                                WorkflowRunRepository::new(conn)
                                    .get_run_detail(parent_run_id)
                                    .ok()
                                    .flatten()
                                    .map(|d| d.run)
                            };
                            if let Some(run) = updated_run {
                                self.notify_parent_subworkflow_if_terminal(conn, &run);
                            }
                        }
                        return Err(err);
                    }
                }
            }
        }
        Ok(())
    }

    pub(super) fn launch_sub_workflow(
        &self,
        conn: &Connection,
        parent_run_id: i64,
        parent_node_id: &str,
        sub_workflow_id: i64,
        nesting_depth: i64,
        workspace_path: Option<String>,
    ) -> Result<(), CommandError> {
        if nesting_depth > MAX_SUBWORKFLOW_DEPTH {
            return Err(validation_err(
                "subworkflowDepthExceeded",
                "Sub-workflow nesting depth exceeds maximum limit.",
            ));
        }
        let parent_run = load_run_detail(conn, parent_run_id)?.run;
        let child_input = StartWorkflowRunInput {
            project_id: parent_run.project_id,
            issue_id: parent_run.issue_id,
            workflow_id: Some(sub_workflow_id),
            team_id: parent_run.team_id,
            overrides: Vec::new(),
            skipped_node_ids: Vec::new(),
            workspace_mode: parent_run.workspace_mode,
            target_branch: parent_run.target_branch.clone(),
            worktree_setup_command: parent_run.snapshot.worktree_setup_command.clone(),
            source_session_id: parent_run.source_session_id,
            source_context_summary: parent_run.snapshot.source_context_summary.clone(),
        };
        let parent_ctx = SubWorkflowParent {
            parent_run_id,
            parent_node_id: parent_node_id.to_string(),
            nesting_depth,
        };
        let child_detail = self.start_workflow_run_with_parent(
            child_input,
            Some(parent_ctx),
            workspace_path.or(parent_run.workspace_path),
        )?;

        let event = {
            let parent_lock = self.runtime.run_lock(parent_run_id);
            let _parent_guard = parent_lock.lock().unwrap_or_else(|p| p.into_inner());
            let now_ms = current_epoch_millis()?;
            let repo = WorkflowRunRepository::new(conn);
            let fresh_parent = load_run_detail(conn, parent_run_id)?;
            if fresh_parent.run.workspace_path.is_none() {
                if let Some(ref child_ws) = child_detail.run.workspace_path {
                    let _ = repo.update_workspace_path(parent_run_id, Some(child_ws), now_ms);
                }
            }
            let attempt = fresh_parent
                .nodes
                .iter()
                .find(|n| n.node_id == parent_node_id)
                .map(|n| n.attempt)
                .unwrap_or(1);
            let rework_count = fresh_parent
                .nodes
                .iter()
                .find(|n| n.node_id == parent_node_id)
                .map(|n| n.rework_count)
                .unwrap_or(0);
            repo.append_event(&NewWorkflowRunEventRecord {
                run_id: parent_run_id,
                issue_id: fresh_parent.run.issue_id,
                project_id: fresh_parent.run.project_id,
                node_id: Some(parent_node_id.to_string()),
                event_type: WorkflowRunEventType::SubworkflowStarted,
                attempt,
                rework_count,
                payload: json!({
                    "childRunId": child_detail.run.id,
                    "subWorkflowId": sub_workflow_id,
                    "nestingDepth": nesting_depth,
                }),
                created_at: now_ms,
            })
            .map_err(persistence_err)?
        };
        emit_workflow_progress_event(self.runtime.app_handle(), Some(self.runtime), &event);

        if matches!(
            child_detail.run.status,
            WorkflowRunStatus::Completed | WorkflowRunStatus::Failed | WorkflowRunStatus::Cancelled
        ) {
            self.notify_parent_subworkflow_if_terminal(conn, &child_detail.run);
        }
        Ok(())
    }

    pub(super) fn notify_parent_subworkflow_if_terminal(
        &self,
        conn: &Connection,
        child_run: &WorkflowRunRecord,
    ) {
        let Some(parent_run_id) = child_run.parent_run_id else {
            return;
        };
        let Some(parent_node_id) = child_run.parent_node_id.clone() else {
            return;
        };
        if !matches!(
            child_run.status,
            WorkflowRunStatus::Completed | WorkflowRunStatus::Failed | WorkflowRunStatus::Cancelled
        ) {
            return;
        }
        let summary = WorkflowRunRepository::new(conn)
            .get_run_detail(child_run.id)
            .ok()
            .flatten()
            .and_then(|detail| {
                detail
                    .nodes
                    .into_iter()
                    .rev()
                    .find_map(|n| n.summary.filter(|s| !s.trim().is_empty()))
            });
        let _ = self.apply_transition_on_run(parent_run_id, |state, now_ms| {
            handle_subworkflow_finished(
                state,
                SubWorkflowFinishedInput {
                    node_id: parent_node_id,
                    child_run_id: child_run.id,
                    child_status: child_run.status,
                    summary,
                    now_ms,
                },
            )
        });
    }

    pub(super) fn cancel_active_child_runs(&self, conn: &Connection, parent_run_id: i64) {
        let Ok(children) = WorkflowRunRepository::new(conn).list_active_child_runs(parent_run_id)
        else {
            return;
        };
        for child in children {
            if self
                .cancel_workflow_run(child.id, Some("parent_run_cancelled".to_string()))
                .is_err()
            {
                self.cancel_active_child_runs(conn, child.id);
            }
        }
    }

    pub(super) fn dispatch_child_issue_stage_barrier_locked(
        &self,
        conn: &Connection,
        run_id: i64,
        node_id: &str,
        parent_issue_id: i64,
        attempt: i64,
    ) -> Result<Vec<DeferredCrossRunAction>, CommandError> {
        let detail = load_run_detail(conn, run_id)?;
        let Some(mut node) = detail.nodes.iter().find(|n| n.node_id == node_id).cloned() else {
            return Ok(Vec::new());
        };
        if detail.run.status != WorkflowRunStatus::Running
            || node.status != WorkflowRunNodeStatus::WaitingChildren
            || node.attempt != attempt
        {
            return Ok(Vec::new());
        }

        let children = IssueRepository::list_children_by_parent_id(
            conn,
            detail.run.project_id,
            parent_issue_id,
        )
        .map_err(persistence_err)?;

        let non_terminal: Vec<&IssueRecord> = children
            .iter()
            .filter(|c| !matches!(c.status, IssueStatus::Completed | IssueStatus::Cancelled))
            .collect();

        let now_ms = current_epoch_millis()?;
        if children.is_empty() || non_terminal.is_empty() {
            let prev_nodes = detail.nodes.clone();
            let tr = handle_child_barrier_resolved(
                EngineState {
                    run: detail.run,
                    nodes: detail.nodes,
                },
                ChildBarrierResolvedInput {
                    node_id: node_id.to_string(),
                    attempt,
                    has_children: !children.is_empty(),
                    total_children: children.len(),
                    now_ms,
                },
            )
            .map_err(map_engine_error)?;
            let persisted = self.commit_transition_db(conn, &tr, &[], now_ms)?;
            self.post_comments_for_transition(conn, &prev_nodes, &tr.state.run, &tr.state.nodes);
            emit_transition_events(
                self.runtime.app_handle(),
                Some(self.runtime),
                &tr.state.run,
                &prev_nodes,
                &tr.state.nodes,
                &persisted,
            );
            let deferred =
                self.execute_post_commit_effects(conn, &tr.state.run, tr.effects, true)?;
            return Ok(deferred);
        }

        let min_stage = non_terminal.iter().map(|c| c.stage).min().unwrap_or(0);
        let batch: Vec<&IssueRecord> = non_terminal
            .into_iter()
            .filter(|c| c.stage == min_stage)
            .collect();
        let stage_tag = format!("stage:{min_stage}");
        let repo = WorkflowRunRepository::new(conn);
        if node.waiting_reason.as_deref() != Some(stage_tag.as_str()) {
            node.waiting_reason = Some(stage_tag);
            let updated_node = repo
                .update_node(&WorkflowRunNodeUpdate::from_node(&node, now_ms))
                .map_err(persistence_err)?;
            let child_ids: Vec<i64> = batch.iter().map(|c| c.id).collect();
            let draft = RunEventDraft::sanitized(
                &detail.run,
                Some(node.node_id.clone()),
                WorkflowRunEventType::ChildStageAdvanced,
                node.attempt,
                node.rework_count,
                json!({
                    "nodeId": node.node_id,
                    "stage": min_stage,
                    "childIssueIds": child_ids,
                }),
                now_ms,
            );
            let event = repo
                .append_event(&draft.to_new_record())
                .map_err(persistence_err)?;
            emit_workflow_node_updated(
                self.runtime.app_handle(),
                Some(self.runtime),
                &detail.run,
                &updated_node,
            );
            emit_workflow_progress_event(self.runtime.app_handle(), Some(self.runtime), &event);
        }

        let mut runs_to_start = Vec::new();
        for child in batch {
            if !matches!(
                child.status,
                IssueStatus::Planning
                    | IssueStatus::Backlog
                    | IssueStatus::Running
                    | IssueStatus::Review
            ) {
                continue;
            }
            let active = repo
                .list_runs(&WorkflowRunListFilter {
                    issue_id: Some(child.id),
                    statuses: Some(vec![
                        WorkflowRunStatus::Running,
                        WorkflowRunStatus::WaitingApproval,
                        WorkflowRunStatus::Failed,
                    ]),
                    ..Default::default()
                })
                .map_err(persistence_err)?;
            if !active.is_empty() {
                continue;
            }
            let workflow_id = resolve_child_issue_workflow_id(conn, child);
            runs_to_start.push(DeferredCrossRunAction::StartChildIssueRun(
                StartWorkflowRunInput {
                    project_id: child.project_id,
                    issue_id: child.id,
                    workflow_id,
                    team_id: None,
                    overrides: Vec::new(),
                    skipped_node_ids: Vec::new(),
                    workspace_mode: WorkflowWorkspaceMode::Worktree,
                    target_branch: detail.run.target_branch.clone(),
                    worktree_setup_command: detail.run.snapshot.worktree_setup_command.clone(),
                    source_session_id: None,
                    source_context_summary: None,
                },
            ));
        }
        Ok(runs_to_start)
    }

    pub fn sync_child_issue_stage_barrier_for_child(
        &self,
        child_issue_id: i64,
    ) -> Result<(), CommandError> {
        let parent_issue_id = {
            let db = open_db(self.data_dir)?;
            IssueRepository::new(&db.connection)
                .find_by_id(child_issue_id)
                .map_err(persistence_err)?
                .and_then(|issue| issue.parent_issue_id)
        };
        if let Some(parent_id) = parent_issue_id {
            self.sync_child_issue_stage_barrier_for_parent(parent_id)?;
        }
        Ok(())
    }

    pub fn sync_child_issue_stage_barrier_for_parent(
        &self,
        parent_issue_id: i64,
    ) -> Result<(), CommandError> {
        let db = open_db(self.data_dir)?;
        let (run_id, dispatch_res) = {
            let Some(detail) = WorkflowRunRepository::new(&db.connection)
                .find_active_child_barrier_run_for_parent_issue(parent_issue_id)
                .map_err(persistence_err)?
            else {
                return Ok(());
            };
            let Some(node) = detail.nodes.iter().find(|n| {
                n.node_type == WorkflowNodeType::ChildIssues
                    && n.status == WorkflowRunNodeStatus::WaitingChildren
            }) else {
                return Ok(());
            };
            let run_lock = self.runtime.run_lock(detail.run.id);
            let _guard = run_lock.lock().unwrap_or_else(|p| p.into_inner());
            let res = self.dispatch_child_issue_stage_barrier_locked(
                &db.connection,
                detail.run.id,
                &node.node_id,
                parent_issue_id,
                node.attempt,
            );
            (detail.run.id, res)
        };
        match dispatch_res {
            Ok(actions) => {
                self.execute_deferred_cross_run_actions(&db.connection, actions)?;
                let final_detail = load_run_detail(&db.connection, run_id)?;
                self.notify_parent_subworkflow_if_terminal(&db.connection, &final_detail.run);
                Ok(())
            }
            Err(err) => {
                if let Ok(final_detail) = load_run_detail(&db.connection, run_id) {
                    self.notify_parent_subworkflow_if_terminal(&db.connection, &final_detail.run);
                }
                Err(err)
            }
        }
    }
}

fn resolve_child_issue_workflow_id(conn: &Connection, child: &IssueRecord) -> Option<i64> {
    for &label_id in &child.label_ids {
        if let Ok(Some(wf_id)) = conn
            .query_row(
                "SELECT lw.workflow_id
                 FROM label_workflows lw
                 INNER JOIN workflow_definitions wd ON wd.id = lw.workflow_id AND wd.del = 0
                 WHERE lw.label_id = ?1
                 ORDER BY lw.workflow_id ASC
                 LIMIT 1",
                params![label_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()
        {
            return Some(wf_id);
        }
    }
    conn.query_row(
        "SELECT p.default_workflow_id
         FROM projects p
         INNER JOIN workflow_definitions wd ON wd.id = p.default_workflow_id AND wd.del = 0
         WHERE p.id = ?1 AND p.removed_at IS NULL",
        params![child.project_id],
        |row| row.get::<_, i64>(0),
    )
    .optional()
    .ok()
    .flatten()
}
