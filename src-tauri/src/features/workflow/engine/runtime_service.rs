use std::path::Path;

use rusqlite::Connection;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::issue_repository::IssueRepository;
use crate::db::transaction::begin_immediate_transaction;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue::IssueStatus;
use crate::types::workflow_run::{
    CreateWorkflowRunRecord, DecideWorkflowGateInput, HumanGateAction as ApiHumanGateAction,
    NewWorkflowRunNodeRecord, StartWorkflowRunInput, WorkflowRunDetail, WorkflowRunListFilter,
    WorkflowRunStatus, WorkflowSnapshotPayload, WorkflowWorkspaceMode,
};

use super::effects::{
    EngineError, EngineErrorKind, EngineState, EngineTransition, HumanGateAction,
};
use super::runtime_effects::rollback_failed_run_start;
use super::runtime_events::{emit_transition_events, emit_workflow_project_list_changed};
use super::runtime_manager::WorkflowRuntimeManager;
use super::runtime_support::{
    collect_sessions_to_close, current_epoch_millis, load_run_detail, map_engine_error, open_db,
    persistence_err, require_issue, require_non_empty_id, require_project,
    resolve_execution_snapshot, rewrite_effects_run_id, to_new_node, validation_err,
};
use super::state_machine::{
    apply_human_gate_decision, cancel_run, complete_interactive_node, initialize_run,
    CancelRunInput, CompleteInteractiveNodeInput, InitializeRunInput,
};
use super::subworkflow_runtime::SubWorkflowParent;
use crate::features::workflow::telemetry::{
    collector::{collect_initial_run_telemetry, collect_transition_telemetry},
    run_eval::maybe_evaluate_terminal_run_eval,
};

pub struct WorkflowEngineService<'a> {
    pub(super) data_dir: &'a Path,
    pub(super) pty_sessions: &'a PtySessionManager,
    pub(super) agent_registry: &'a AgentSessionRegistry,
    pub(super) broadcaster: &'a AgentEventBroadcaster,
    pub(super) runtime: &'a WorkflowRuntimeManager,
}

impl<'a> WorkflowEngineService<'a> {
    pub fn new(
        data_dir: &'a Path,
        pty_sessions: &'a PtySessionManager,
        agent_registry: &'a AgentSessionRegistry,
        broadcaster: &'a AgentEventBroadcaster,
        runtime: &'a WorkflowRuntimeManager,
    ) -> Self {
        Self {
            data_dir,
            pty_sessions,
            agent_registry,
            broadcaster,
            runtime,
        }
    }

    pub fn start_workflow_run(
        &self,
        input: StartWorkflowRunInput,
    ) -> Result<WorkflowRunDetail, CommandError> {
        self.start_workflow_run_with_parent(input, None, None)
    }

    pub(super) fn start_workflow_run_with_parent(
        &self,
        input: StartWorkflowRunInput,
        parent: Option<SubWorkflowParent>,
        inherited_workspace_path: Option<String>,
    ) -> Result<WorkflowRunDetail, CommandError> {
        let issue_lock = parent
            .is_none()
            .then(|| self.runtime.issue_lock(input.issue_id));
        let _issue_guard = issue_lock
            .as_ref()
            .map(|l| l.lock().unwrap_or_else(|p| p.into_inner()));
        if let Some(ref p) = parent {
            if p.nesting_depth > super::effects::MAX_SUBWORKFLOW_DEPTH {
                return Err(validation_err(
                    "subworkflowDepthExceeded",
                    "Sub-workflow nesting depth exceeds maximum limit.",
                ));
            }
        }
        let db = open_db(self.data_dir)?;
        let project = require_project(&db.connection, input.project_id)?;
        let issue = require_issue(&db.connection, input.project_id, input.issue_id)?;
        if !matches!(
            issue.status,
            IssueStatus::Planning
                | IssueStatus::Backlog
                | IssueStatus::Running
                | IssueStatus::Review
        ) {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                "Issue cannot start a workflow run in its current status.",
            )
            .with_reason("onlyBacklogCanStart"));
        }
        let repo = WorkflowRunRepository::new(&db.connection);
        if parent.is_none() {
            let active = repo
                .list_runs(&WorkflowRunListFilter {
                    issue_id: Some(issue.id),
                    statuses: Some(vec![
                        WorkflowRunStatus::Running,
                        WorkflowRunStatus::WaitingApproval,
                        WorkflowRunStatus::Failed,
                    ]),
                    ..Default::default()
                })
                .map_err(persistence_err)?;
            if !active.is_empty() {
                return Err(CommandError::new(
                    CommandErrorCode::AgentSessionAlreadyExists,
                    "This Issue already has an active workflow run.",
                )
                .with_reason("workflowActiveRunExists"));
            }
        }

        let execution =
            resolve_execution_snapshot(&db.connection, input.workflow_id, input.team_id)?;

        let reusable_ws = if let Some(ws) = inherited_workspace_path {
            Some(ws)
        } else if input.workspace_mode == WorkflowWorkspaceMode::Worktree {
            WorktreeRefcountRepository::new(&db.connection)
                .find_latest_reusable_by_issue_id(input.project_id, input.issue_id)
                .map_err(persistence_err)?
                .filter(|r| Path::new(&r.workspace_path).is_dir())
                .map(|r| r.workspace_path)
        } else {
            Some(project.repo_path.clone())
        };
        let base_commit_sha = super::baseline_rules::resolve_git_head_sha(
            reusable_ws.as_deref().unwrap_or(&project.repo_path),
        );
        let now_ms = current_epoch_millis()?;
        let snapshot = WorkflowSnapshotPayload {
            execution,
            overrides: input.overrides,
            skipped_node_ids: input.skipped_node_ids,
            workspace_mode: input.workspace_mode,
            target_branch: input.target_branch.filter(|s| !s.trim().is_empty()),
            worktree_setup_command: input
                .worktree_setup_command
                .filter(|s| !s.trim().is_empty()),
            source_context_summary: input
                .source_context_summary
                .filter(|s| !s.trim().is_empty()),
            base_commit_sha,
        };
        let transition = initialize_run(InitializeRunInput {
            run_id: 0,
            project_id: input.project_id,
            issue_id: input.issue_id,
            workflow_definition_id: Some(snapshot.execution.workflow.id),
            team_id: Some(snapshot.execution.team.id),
            snapshot,
            source_session_id: input.source_session_id,
            workspace_path: reusable_ws,
            parent_run_id: parent.as_ref().map(|p| p.parent_run_id),
            parent_node_id: parent.as_ref().map(|p| p.parent_node_id.clone()),
            nesting_depth: parent.as_ref().map_or(0, |p| p.nesting_depth),
            now_ms,
        })
        .map_err(map_engine_error)?;

        let prev_issue_status = issue.status.clone();
        let mut status_changed_on_start = false;
        let (created_run_id, persisted_events) = {
            let tx = begin_immediate_transaction(&db.connection).map_err(persistence_err)?;
            if prev_issue_status != IssueStatus::Running {
                IssueRepository::update_status_in_transaction(
                    &tx,
                    input.project_id,
                    input.issue_id,
                    IssueStatus::Running,
                )
                .map_err(persistence_err)?;
                status_changed_on_start = true;
            }
            tx.commit().map_err(persistence_err)?;
            let run_state = &transition.state.run;
            let new_nodes: Vec<NewWorkflowRunNodeRecord> =
                transition.state.nodes.iter().map(to_new_node).collect();
            let detail = repo
                .create_run(
                    CreateWorkflowRunRecord {
                        project_id: run_state.project_id,
                        issue_id: run_state.issue_id,
                        workflow_definition_id: run_state.workflow_definition_id,
                        team_id: run_state.team_id,
                        workflow_name_snapshot: run_state.workflow_name_snapshot.clone(),
                        team_name_snapshot: run_state.team_name_snapshot.clone(),
                        snapshot: run_state.snapshot.clone(),
                        status: run_state.status,
                        revision: run_state.revision,
                        active_node_id: run_state.active_node_id.clone(),
                        anchor_session_id: run_state.anchor_session_id,
                        source_session_id: run_state.source_session_id,
                        workspace_mode: run_state.workspace_mode,
                        workspace_path: run_state.workspace_path.clone(),
                        target_branch: run_state.target_branch.clone(),
                        parent_run_id: run_state.parent_run_id,
                        parent_node_id: run_state.parent_node_id.clone(),
                        nesting_depth: run_state.nesting_depth,
                        started_at: run_state.started_at,
                        finished_at: run_state.finished_at,
                        updated_at: run_state.updated_at,
                    },
                    &new_nodes,
                    &[],
                )
                .map_err(persistence_err)?;
            let mut events = Vec::with_capacity(transition.events.len());
            for draft in &transition.events {
                let mut rec = draft.to_new_record();
                rec.run_id = detail.run.id;
                events.push(repo.append_event(&rec).map_err(persistence_err)?);
            }
            (detail.run.id, events)
        };

        let deferred_actions = {
            let run_lock = self.runtime.run_lock(created_run_id);
            let _run_guard = run_lock.lock().unwrap_or_else(|p| p.into_inner());
            let detail = load_run_detail(&db.connection, created_run_id)?;
            let rewritten_effects = rewrite_effects_run_id(transition.effects, created_run_id);
            match self
                .apply_issue_status_effects(&db.connection, &detail.run, rewritten_effects)
                .and_then(|remaining| {
                    self.execute_post_commit_effects(&db.connection, &detail.run, remaining, false)
                }) {
                Ok(actions) => actions,
                Err(err) => {
                    rollback_failed_run_start(
                        &db.connection,
                        created_run_id,
                        input.project_id,
                        input.issue_id,
                        status_changed_on_start,
                        prev_issue_status,
                    );
                    return Err(err);
                }
            }
        };
        if let Err(err) = self.execute_deferred_cross_run_actions(&db.connection, deferred_actions)
        {
            rollback_failed_run_start(
                &db.connection,
                created_run_id,
                input.project_id,
                input.issue_id,
                status_changed_on_start,
                prev_issue_status,
            );
            return Err(err);
        }
        let final_detail = load_run_detail(&db.connection, created_run_id)?;
        collect_initial_run_telemetry(
            &db.connection,
            self.runtime.tool_counter(),
            &final_detail,
            now_ms,
        );
        maybe_evaluate_terminal_run_eval(&db.connection, &final_detail);
        let _ = crate::features::issue::progress_sync::sync_workflow_progress_in_connection(
            &db.connection,
            created_run_id,
            &persisted_events,
        );
        if status_changed_on_start {
            emit_workflow_project_list_changed(
                self.runtime.app_handle(),
                input.project_id,
                "issue_activity",
            );
        }
        emit_transition_events(
            self.runtime.app_handle(),
            Some(self.runtime),
            &final_detail.run,
            &[],
            &final_detail.nodes,
            &persisted_events,
        );
        Ok(final_detail)
    }

    pub fn complete_interactive_node(
        &self,
        run_id: i64,
        node_id: &str,
        summary: Option<String>,
    ) -> Result<WorkflowRunDetail, CommandError> {
        if node_id.trim().is_empty() {
            return Err(validation_err(
                "workflowNodeIdInvalid",
                "Workflow node id must not be empty.",
            ));
        }
        self.apply_transition_on_run(run_id, |state, now_ms| {
            complete_interactive_node(
                state,
                CompleteInteractiveNodeInput {
                    node_id: node_id.to_string(),
                    summary,
                    now_ms,
                },
            )
        })
    }

    pub fn decide_workflow_gate(
        &self,
        input: DecideWorkflowGateInput,
    ) -> Result<WorkflowRunDetail, CommandError> {
        let action = match input.action {
            ApiHumanGateAction::Approve => HumanGateAction::Approve {
                node_id: require_non_empty_id(input.node_id.as_deref())?,
                reason: input.reason,
            },
            ApiHumanGateAction::Rerun => HumanGateAction::Rerun {
                node_id: require_non_empty_id(input.node_id.as_deref())?,
                reason: input.reason,
            },
            ApiHumanGateAction::RejectTo => HumanGateAction::RejectTo {
                target_node_id: require_non_empty_id(input.target_node_id.as_deref())?,
                reason: input.reason,
            },
        };
        let is_reject_to = matches!(action, HumanGateAction::RejectTo { .. });
        self.apply_transition_with_precheck(
            input.run_id,
            |conn, prev| {
                if is_reject_to && prev.run.status == WorkflowRunStatus::Completed {
                    let issue = require_issue(conn, prev.run.project_id, prev.run.issue_id)?;
                    if !matches!(issue.status, IssueStatus::Review | IssueStatus::Running) {
                        return Err(validation_err(
                            "workflowIssueNotReopenable",
                            "Completed workflow run can only be rejected while its issue is in review or running.",
                        ));
                    }
                }
                Ok(())
            },
            |state, now_ms| apply_human_gate_decision(state, action, now_ms),
        )
        .map_err(|(_, err)| err)
    }

    pub fn cancel_workflow_run(
        &self,
        run_id: i64,
        reason: Option<String>,
    ) -> Result<WorkflowRunDetail, CommandError> {
        let detail = self.apply_transition_on_run(run_id, |state, now_ms| {
            cancel_run(state, CancelRunInput { reason, now_ms })
        })?;
        if let Ok(db) = open_db(self.data_dir) {
            self.cancel_active_child_runs(&db.connection, run_id);
        }
        Ok(detail)
    }

    pub(super) fn apply_transition_on_run<F>(
        &self,
        run_id: i64,
        op: F,
    ) -> Result<WorkflowRunDetail, CommandError>
    where
        F: FnOnce(EngineState, i64) -> Result<EngineTransition, EngineError>,
    {
        self.apply_transition_with_kind(run_id, op)
            .map_err(|(_, err)| err)
    }

    pub(super) fn apply_transition_with_kind<F>(
        &self,
        run_id: i64,
        op: F,
    ) -> Result<WorkflowRunDetail, (Option<EngineErrorKind>, CommandError)>
    where
        F: FnOnce(EngineState, i64) -> Result<EngineTransition, EngineError>,
    {
        self.apply_transition_with_precheck(run_id, |_, _| Ok(()), op)
    }

    pub(super) fn apply_transition_with_precheck<P, F>(
        &self,
        run_id: i64,
        precheck: P,
        op: F,
    ) -> Result<WorkflowRunDetail, (Option<EngineErrorKind>, CommandError)>
    where
        P: FnOnce(&Connection, &WorkflowRunDetail) -> Result<(), CommandError>,
        F: FnOnce(EngineState, i64) -> Result<EngineTransition, EngineError>,
    {
        let db = open_db(self.data_dir).map_err(|e| (None, e))?;
        let effect_res = {
            let lock = self.runtime.run_lock(run_id);
            let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
            let prev = load_run_detail(&db.connection, run_id).map_err(|e| (None, e))?;
            precheck(&db.connection, &prev).map_err(|e| (None, e))?;
            let prev_updated_at = prev.run.updated_at;
            let prev_nodes = prev.nodes.clone();
            let now_ms = current_epoch_millis().map_err(|e| (None, e))?;
            let transition = op(
                EngineState {
                    run: prev.run,
                    nodes: prev.nodes,
                },
                now_ms,
            )
            .map_err(|err| (Some(err.kind), map_engine_error(err)))?;
            if transition.effects.is_empty()
                && transition.events.is_empty()
                && transition.state.run.updated_at == prev_updated_at
            {
                return load_run_detail(&db.connection, run_id).map_err(|e| (None, e));
            }
            let sessions_to_close = collect_sessions_to_close(&prev_nodes, &transition);
            let persisted_events = self
                .commit_transition_db(&db.connection, &transition, &sessions_to_close, now_ms)
                .map_err(|e| (None, e))?;
            collect_transition_telemetry(
                &db.connection,
                self.runtime.tool_counter(),
                &prev_nodes,
                &transition,
                now_ms,
            );
            let issue_status_res = self.apply_issue_status_effects(
                &db.connection,
                &transition.state.run,
                transition.effects,
            );
            self.shutdown_closed_sessions(&transition.state.run, &sessions_to_close);
            self.post_comments_for_transition(
                &db.connection,
                &prev_nodes,
                &transition.state.run,
                &transition.state.nodes,
            );
            emit_transition_events(
                self.runtime.app_handle(),
                Some(self.runtime),
                &transition.state.run,
                &prev_nodes,
                &transition.state.nodes,
                &persisted_events,
            );
            match issue_status_res {
                Ok(remaining_effects) => self.execute_post_commit_effects(
                    &db.connection,
                    &transition.state.run,
                    remaining_effects,
                    true,
                ),
                Err(err) => Err(err),
            }
        };
        let deferred_actions = match effect_res {
            Ok(actions) => actions,
            Err(err) => {
                let _ = self.finalize_terminal_run_hooks(&db.connection, run_id);
                return Err((None, err));
            }
        };
        if let Err(err) = self.execute_deferred_cross_run_actions(&db.connection, deferred_actions)
        {
            let _ = self.finalize_terminal_run_hooks(&db.connection, run_id);
            return Err((None, err));
        }
        self.finalize_terminal_run_hooks(&db.connection, run_id)
            .map_err(|e| (None, e))
    }
}
