use rusqlite::{params, Connection};

use crate::db::event_repository::EventRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::issue_stage_repository::IssueStageRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::agent_session::rollback_session_materialization;
use crate::features::issue::IssueService;
use crate::types::errors::CommandError;
use crate::types::issue::{AdvanceIssueStatusInput, IssueStatus};
use crate::types::session_event::SessionEventType;
use crate::types::workflow::WorkflowReportMode;
use crate::types::workflow_run::{
    WorkflowRunDetail, WorkflowRunEventRecord, WorkflowRunNodeRecord, WorkflowRunNodeStatus,
    WorkflowRunNodeUpdate, WorkflowRunRecord, WorkflowRunStatus,
};

use super::effects::{EngineEffect, EngineTransition};
use super::node_prompt::LaunchNodeArgs;
use super::runtime_events::{
    emit_workflow_project_list_changed, emit_workflow_session_list_changed,
};
use super::runtime_service::WorkflowEngineService;
use super::runtime_support::{load_run_detail, persistence_err, post_node_comment};
use super::subworkflow_runtime::DeferredCrossRunAction;
use crate::features::workflow::telemetry::run_eval::maybe_evaluate_terminal_run_eval;

impl WorkflowEngineService<'_> {
    pub(super) fn commit_transition_db(
        &self,
        conn: &Connection,
        tr: &EngineTransition,
        sessions_to_close: &[i64],
        now_ms: i64,
    ) -> Result<Vec<WorkflowRunEventRecord>, CommandError> {
        let tx =
            crate::db::transaction::begin_immediate_transaction(conn).map_err(persistence_err)?;
        let repo = WorkflowRunRepository::new(&tx);
        repo.update_run_state(
            tr.state.run.id,
            tr.state.run.status,
            tr.state.run.active_node_id.as_deref(),
            tr.state.run.revision,
            tr.state.run.finished_at,
            tr.state.run.updated_at,
        )
        .map_err(persistence_err)?;
        if tr
            .effects
            .iter()
            .any(|e| matches!(e, EngineEffect::ReopenIssueToRunning { .. }))
        {
            repo.update_directive_counters(tr.state.run.id, 0, None, 0, tr.state.run.updated_at)
                .map_err(persistence_err)?;
        }
        for node in &tr.state.nodes {
            repo.update_node(&WorkflowRunNodeUpdate::from_node(node, now_ms))
                .map_err(persistence_err)?;
        }
        let mut persisted_events = Vec::with_capacity(tr.events.len());
        for draft in &tr.events {
            persisted_events.push(
                repo.append_event(&draft.to_new_record())
                    .map_err(persistence_err)?,
            );
        }
        for &sid in sessions_to_close {
            if let Some(closed) =
                IssueStageRepository::close_non_closed_session_in_transaction(&tx, sid, now_ms)
                    .map_err(persistence_err)?
            {
                let payload = serde_json::json!({
                    "sessionId": closed.id,
                    "issueId": closed.issue_id,
                    "status": "closed",
                    "reason": "workflow_node_finished",
                    "logPath": closed.log_path,
                })
                .to_string();
                EventRepository::insert_session_event_in_transaction(
                    &tx,
                    closed.id,
                    SessionEventType::SessionClosed,
                    &payload,
                    now_ms,
                )
                .map_err(persistence_err)?;
            }
        }
        let _ = crate::features::issue::progress_sync::sync_workflow_progress_in_transaction(
            &tx,
            tr.state.run.id,
            &persisted_events,
            now_ms,
        )?;
        tx.commit().map_err(persistence_err)?;
        Ok(persisted_events)
    }

    pub(super) fn shutdown_closed_sessions(
        &self,
        run: &WorkflowRunRecord,
        sessions_to_close: &[i64],
    ) {
        for &sid in sessions_to_close {
            if self.pty_sessions.contains(sid) {
                let _ = self.pty_sessions.kill(sid);
            }
            if let Some(handle) = self.agent_registry.unregister(sid) {
                handle.shutdown();
            }
            let _ = rollback_session_materialization(self.data_dir, sid);
            if run.status != WorkflowRunStatus::WaitingApproval {
                self.runtime.tool_counter().clear_session(sid);
            }
            emit_workflow_session_list_changed(
                self.runtime.app_handle(),
                Some(self.runtime),
                run.project_id,
                Some(sid),
                "session_closed",
            );
        }
    }

    pub(super) fn post_comments_for_transition(
        &self,
        conn: &Connection,
        prev_nodes: &[WorkflowRunNodeRecord],
        run: &WorkflowRunRecord,
        next_nodes: &[WorkflowRunNodeRecord],
    ) {
        for next in next_nodes {
            if next.report_mode != WorkflowReportMode::Comment {
                continue;
            }
            let entered_target = matches!(
                next.status,
                WorkflowRunNodeStatus::Succeeded
                    | WorkflowRunNodeStatus::Failed
                    | WorkflowRunNodeStatus::WaitingApproval
            );
            let prev_status = prev_nodes
                .iter()
                .find(|p| p.node_id == next.node_id)
                .map(|p| p.status);
            let changed = prev_status != Some(next.status)
                && !(prev_status == Some(WorkflowRunNodeStatus::WaitingApproval)
                    && next.status == WorkflowRunNodeStatus::Succeeded);
            if entered_target && changed {
                post_node_comment(conn, self.runtime, run, next);
            }
        }
    }

    pub(super) fn apply_issue_status_effects(
        &self,
        conn: &Connection,
        run: &WorkflowRunRecord,
        effects: Vec<EngineEffect>,
    ) -> Result<Vec<EngineEffect>, CommandError> {
        let mut remaining = Vec::with_capacity(effects.len());
        for effect in effects {
            let target = match effect {
                EngineEffect::AdvanceIssueToReview { issue_id, .. } => {
                    Some((issue_id, IssueStatus::Review))
                }
                EngineEffect::ReopenIssueToRunning { issue_id, .. } => {
                    Some((issue_id, IssueStatus::Running))
                }
                other => {
                    remaining.push(other);
                    None
                }
            };
            if let Some((issue_id, target_status)) = target {
                let issue_svc =
                    IssueService::new(IssueRepository::new(conn), ProjectRepository::new(conn));
                // 仅推进至 Review / Running，不触发完成前远端关闭或凭证读取。
                let _ = issue_svc.advance_issue_status_without_remote_close(
                    AdvanceIssueStatusInput {
                        project_id: run.project_id,
                        issue_id,
                        target_status,
                        skip_remote_close: true,
                    },
                )?;
                emit_workflow_project_list_changed(
                    self.runtime.app_handle(),
                    run.project_id,
                    "issue_activity",
                );
                emit_workflow_session_list_changed(
                    self.runtime.app_handle(),
                    Some(self.runtime),
                    run.project_id,
                    run.anchor_session_id,
                    "issue_status_changed",
                );
            }
        }
        Ok(remaining)
    }

    pub(super) fn execute_post_commit_effects(
        &self,
        conn: &Connection,
        run: &WorkflowRunRecord,
        effects: Vec<EngineEffect>,
        mark_failed_on_launch_err: bool,
    ) -> Result<Vec<DeferredCrossRunAction>, CommandError> {
        let mut deferred_actions = Vec::new();
        for effect in effects {
            match effect {
                EngineEffect::CloseNodeSession { .. }
                | EngineEffect::AdvanceIssueToReview { .. }
                | EngineEffect::ReopenIssueToRunning { .. } => {}
                EngineEffect::CancelActiveWork { run_id, .. } => {
                    self.runtime.cancel_run_scripts(run_id);
                }
                EngineEffect::LaunchNodeSession {
                    run_id,
                    node_id,
                    attempt,
                    force_structured,
                    enable_gate_mcp,
                    workflow_run_node_id,
                    team_member_id,
                    agent_profile_id,
                    model,
                    instruction,
                    gate_reason,
                    rework_source_summary,
                    blocking,
                    ..
                } => {
                    let res = self.launch_node_session(
                        conn,
                        run,
                        LaunchNodeArgs {
                            run_id,
                            node_id: &node_id,
                            attempt,
                            force_structured,
                            enable_gate_mcp,
                            workflow_run_node_id,
                            team_member_id,
                            agent_profile_id,
                            model,
                            instruction,
                            gate_reason,
                            rework_source_summary,
                            blocking,
                        },
                    );
                    if let Err(err) = res {
                        if mark_failed_on_launch_err {
                            self.record_node_launch_failure(conn, run_id, &node_id, &err.message);
                        }
                        return Err(err);
                    }
                }
                EngineEffect::ExecuteScript {
                    run_id,
                    node_id,
                    attempt,
                    command,
                    timeout_sec,
                    workspace_path,
                } => {
                    let dir = workspace_path
                        .or_else(|| run.workspace_path.clone())
                        .or_else(|| {
                            ProjectRepository::new(conn)
                                .find_by_id(run.project_id)
                                .ok()
                                .flatten()
                                .map(|p| p.repo_path)
                        });
                    self.spawn_script_execution(
                        run_id,
                        node_id,
                        attempt,
                        command,
                        timeout_sec,
                        dir,
                    );
                }
                EngineEffect::LaunchSubWorkflow {
                    parent_node_id,
                    sub_workflow_id,
                    nesting_depth,
                    workspace_path,
                    ..
                } => {
                    deferred_actions.push(DeferredCrossRunAction::LaunchSubWorkflow {
                        parent_run_id: run.id,
                        parent_node_id,
                        sub_workflow_id,
                        nesting_depth,
                        workspace_path,
                        mark_failed_on_launch_err,
                    });
                }
                EngineEffect::DispatchChildIssueStageBarrier {
                    run_id,
                    node_id,
                    issue_id,
                    attempt,
                } => {
                    let actions = self.dispatch_child_issue_stage_barrier_locked(
                        conn, run_id, &node_id, issue_id, attempt,
                    )?;
                    deferred_actions.extend(actions);
                }
            }
        }
        Ok(deferred_actions)
    }

    pub(super) fn finalize_terminal_run_hooks(
        &self,
        conn: &Connection,
        run_id: i64,
    ) -> Result<WorkflowRunDetail, CommandError> {
        let detail = load_run_detail(conn, run_id)?;
        maybe_evaluate_terminal_run_eval(conn, &detail);
        self.notify_parent_subworkflow_if_terminal(conn, &detail.run);
        if matches!(
            detail.run.status,
            WorkflowRunStatus::Completed | WorkflowRunStatus::Failed | WorkflowRunStatus::Cancelled
        ) {
            for node in &detail.nodes {
                if let Some(sid) = node.session_id {
                    self.runtime.tool_counter().clear_session(sid);
                }
            }
        }
        Ok(detail)
    }
}

pub(super) fn rollback_failed_run_start(
    conn: &Connection,
    created_run_id: i64,
    project_id: i64,
    issue_id: i64,
    status_changed_on_start: bool,
    prev_issue_status: IssueStatus,
) {
    let _ = conn.execute(
        "DELETE FROM workflow_runs WHERE id = ?1",
        params![created_run_id],
    );
    if status_changed_on_start {
        if let Ok(tx) = crate::db::transaction::begin_immediate_transaction(conn) {
            let _ = IssueRepository::update_status_in_transaction(
                &tx,
                project_id,
                issue_id,
                prev_issue_status,
            );
            let _ = tx.commit();
        }
    }
}

#[cfg(test)]
#[path = "runtime_completion_sync_tests.rs"]
mod runtime_completion_sync_tests;
