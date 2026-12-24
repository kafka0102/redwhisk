use std::sync::atomic::Ordering;
use std::thread;

use rusqlite::Connection;

use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::agent_session::workflow_launch::{
    InternalSessionLaunchExtras, SessionRegisteredCallback,
};
use crate::features::agent_session::{AgentSessionService, IssueSessionStartProgressSink};
use crate::features::workflow::gate_mcp::provider_injection::build_gate_mcp_server_spec;
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::types::agent_session::{
    AgentSessionKind, IssueSessionStartProgressEvent, StartAgentSessionInput, WorkspaceMode,
};
use crate::types::agent_team::ToolPermission;
use crate::types::errors::CommandError;
use crate::types::workflow_run::{
    WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunNodeUpdate, WorkflowRunRecord,
    WorkflowRunStatus, WorkflowWorkspaceMode,
};

use super::effects::RunEventDraft;
use super::node_prompt::{build_node_prompt, LaunchNodeArgs};
use super::runtime_events::{
    emit_workflow_code_workspace_roots_updated, emit_workflow_issue_session_start_progress,
    emit_workflow_issue_timeline_changed, emit_workflow_node_updated, emit_workflow_progress_event,
    emit_workflow_project_list_changed, emit_workflow_run_updated,
    emit_workflow_session_list_changed,
};
use super::runtime_service::WorkflowEngineService;
use super::runtime_support::{
    current_epoch_millis, load_run_detail, persistence_err, require_issue, validation_err,
};
use super::script_runner::run_script;
use crate::features::workflow::telemetry::collector::{
    record_attempt_telemetry, RecordNodeAttemptTelemetryInput,
};
use crate::types::workflow_eval::TelemetryOutcome;

impl WorkflowEngineService<'_> {
    pub(super) fn launch_node_session(
        &self,
        conn: &Connection,
        run: &WorkflowRunRecord,
        args: LaunchNodeArgs<'_>,
    ) -> Result<(), CommandError> {
        let profile_id = args.agent_profile_id.ok_or_else(|| {
            validation_err(
                "workflowMemberProfileMissing",
                "Assigned team member has no enabled agent profile.",
            )
        })?;
        let issue = require_issue(conn, run.project_id, run.issue_id)?;
        let member = args.team_member_id.and_then(|mid| {
            run.snapshot
                .execution
                .members
                .iter()
                .find(|m| m.member.id == mid)
        });
        let mut skill_ids = Vec::new();
        if let Some(m) = member {
            for s in m.required_skills.iter().chain(m.available_skills.iter()) {
                if !skill_ids.contains(&s.id) {
                    skill_ids.push(s.id);
                }
            }
        }
        let workflow_skill_name = member.and_then(|m| {
            m.required_skills
                .first()
                .or_else(|| m.available_skills.first())
                .map(|s| s.name.clone())
        });
        let mut args = args;
        let diff_root = run.workspace_path.clone().or_else(|| {
            ProjectRepository::new(conn)
                .find_by_id(run.project_id)
                .ok()
                .flatten()
                .map(|p| p.repo_path)
        });
        args.baseline_isolation_section = super::baseline_rules::build_baseline_isolation_for_node(
            run,
            args.node_id,
            diff_root.as_deref(),
        );
        let prompt_snapshot = build_node_prompt(&issue, run, &args);
        let ws_mode = match run.workspace_mode {
            WorkflowWorkspaceMode::Worktree => WorkspaceMode::Worktree,
            WorkflowWorkspaceMode::CurrentBranch => WorkspaceMode::CurrentBranch,
        };
        let input = StartAgentSessionInput {
            project_id: run.project_id,
            issue_id: run.issue_id,
            agent_profile_id: profile_id,
            prompt_snapshot,
            workflow_skill_name,
            workspace_mode: Some(ws_mode),
            target_branch: run.target_branch.clone(),
            worktree_setup_command: run.snapshot.worktree_setup_command.clone(),
            model: args.model,
            skill_ids,
            session_kind: Some(AgentSessionKind::WorkflowNode),
            parent_session_id: None,
            workflow_run_node_id: Some(args.workflow_run_node_id),
            reuse_existing_worktree: true,
        };
        let counter_on_register = self.runtime.tool_counter().clone();
        let counter_on_rollback = self.runtime.tool_counter().clone();
        let mut extras = InternalSessionLaunchExtras {
            force_structured: args.force_structured,
            on_session_registered: Some(SessionRegisteredCallback::new(move |sid| {
                counter_on_register.track_session(sid);
            })),
            on_session_rolled_back: Some(SessionRegisteredCallback::new(move |sid| {
                counter_on_rollback.clear_session(sid);
            })),
            ..Default::default()
        };
        if let Some(m) = member {
            extras = extras.with_tool_permission(m.member.tool_permission);
        } else if args.force_structured {
            extras = extras.with_tool_permission(ToolPermission::ReadWrite);
        }
        if args.enable_gate_mcp {
            let exe = std::env::current_exe()
                .ok()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|| "redwhisk".to_string());
            let sock = workflow_gate_socket_path(self.data_dir)
                .to_string_lossy()
                .into_owned();
            let token = self.runtime.get_or_init_gate_token().to_string();
            extras.gate_mcp_spec = Some(build_gate_mcp_server_spec(
                exe,
                sock,
                token,
                args.run_id,
                args.node_id,
                args.attempt,
            ));
        }
        let session_svc = AgentSessionService::new(
            IssueRepository::new(conn),
            ProjectRepository::new(conn),
            AgentProfileRepository::new(conn),
            AgentSessionRepository::new(conn),
        );
        let emit_start_progress = run.parent_run_id.is_none() && run.anchor_session_id.is_none();
        let progress_sink = |event: IssueSessionStartProgressEvent| {
            emit_workflow_issue_session_start_progress(
                self.runtime.app_handle(),
                Some(self.runtime),
                &event,
            );
        };
        let progress: Option<&IssueSessionStartProgressSink<'_>> =
            emit_start_progress.then_some(&progress_sink);
        #[cfg(test)]
        let started = session_svc
            .start_workflow_node_session_with_runtime_and_factory_with_progress(
                self.data_dir,
                input,
                &extras,
                self.pty_sessions,
                self.agent_registry,
                self.broadcaster,
                progress,
                self.runtime.provider_factory().as_ref(),
            )?;
        #[cfg(not(test))]
        let started = session_svc.start_workflow_node_session_with_runtime_with_progress(
            self.data_dir,
            input,
            &extras,
            self.pty_sessions,
            self.agent_registry,
            self.broadcaster,
            progress,
        )?;

        let now_ms = current_epoch_millis()?;
        let repo = WorkflowRunRepository::new(conn);
        let detail = load_run_detail(conn, args.run_id)?;
        if let Some(mut node) = detail.nodes.into_iter().find(|n| n.node_id == args.node_id) {
            node.session_id = Some(started.session_id);
            let updated_node = repo
                .update_node(&WorkflowRunNodeUpdate::from_node(&node, now_ms))
                .map_err(persistence_err)?;
            let mut updated_run = detail.run;
            if updated_run.anchor_session_id.is_none() {
                updated_run = repo
                    .update_anchor_session_id(args.run_id, Some(started.session_id), now_ms)
                    .map_err(persistence_err)?;
            }
            if updated_run.workspace_path.is_none() {
                if let Some(ws) = AgentSessionRepository::new(conn)
                    .find_by_id(started.session_id)
                    .map_err(persistence_err)?
                    .and_then(|s| s.workspace_path.or(Some(s.working_dir)))
                {
                    updated_run = repo
                        .update_workspace_path(args.run_id, Some(&ws), now_ms)
                        .map_err(persistence_err)?;
                }
            }
            let app = self.runtime.app_handle();
            emit_workflow_node_updated(app, Some(self.runtime), &updated_run, &updated_node);
            emit_workflow_run_updated(app, Some(self.runtime), &updated_run);
            emit_workflow_session_list_changed(
                app,
                Some(self.runtime),
                run.project_id,
                Some(started.session_id),
                "session_started",
            );
            emit_workflow_project_list_changed(app, run.project_id, "issue_activity");
            if run.workspace_mode == WorkflowWorkspaceMode::Worktree {
                emit_workflow_code_workspace_roots_updated(app, self.data_dir, run.project_id);
            }
        }
        Ok(())
    }

    pub(super) fn record_node_launch_failure(
        &self,
        conn: &Connection,
        run_id: i64,
        node_id: &str,
        message: &str,
    ) {
        let Ok(now_ms) = current_epoch_millis() else {
            return;
        };
        let Ok(detail) = load_run_detail(conn, run_id) else {
            return;
        };
        let repo = WorkflowRunRepository::new(conn);
        if let Some(mut node) = detail.nodes.iter().find(|n| n.node_id == node_id).cloned() {
            node.status = WorkflowRunNodeStatus::Failed;
            node.waiting_reason = Some("agent_process_exited".to_string());
            node.summary = Some(message.to_string());
            node.finished_at = Some(now_ms);
            let _ = repo.update_node(&WorkflowRunNodeUpdate::from_node(&node, now_ms));
            let _ = record_attempt_telemetry(
                conn,
                self.runtime.tool_counter(),
                RecordNodeAttemptTelemetryInput {
                    run_id,
                    node_id: node.node_id.clone(),
                    attempt: node.attempt.max(1),
                    session_id: node.session_id,
                    team_member_id: node.team_member_id,
                    agent_type: node
                        .agent_type_snapshot
                        .as_ref()
                        .map(|t| t.as_db_str().to_string()),
                    rework_triggered: 0,
                    rework_reason: None,
                    outcome: TelemetryOutcome::Failed,
                    started_at: node.started_at.unwrap_or(now_ms),
                    finished_at: now_ms,
                },
            );
            if let Some(sid) = node.session_id {
                self.runtime.tool_counter().clear_session(sid);
            }
            if let Ok(updated_run) = repo.update_run_state(
                run_id,
                WorkflowRunStatus::Failed,
                Some(node_id),
                detail.run.revision,
                None,
                now_ms,
            ) {
                let draft = RunEventDraft::sanitized(
                    &updated_run,
                    Some(node_id.to_string()),
                    WorkflowRunEventType::NodeFailed,
                    node.attempt,
                    node.rework_count,
                    serde_json::json!({
                        "waitingReason": "agent_process_exited",
                        "summary": message,
                    }),
                    now_ms,
                );
                let app = self.runtime.app_handle();
                if let Ok(persisted) = repo.append_event(&draft.to_new_record()) {
                    emit_workflow_progress_event(app, Some(self.runtime), &persisted);
                    if crate::features::issue::progress_sync::sync_workflow_progress_in_connection(
                        conn,
                        run_id,
                        std::slice::from_ref(&persisted),
                    )
                    .ok()
                    .flatten()
                    .is_some()
                    {
                        emit_workflow_issue_timeline_changed(app, updated_run.issue_id, None);
                        self.runtime.notify_outbox_worker();
                    }
                }
                emit_workflow_node_updated(app, Some(self.runtime), &updated_run, &node);
                emit_workflow_run_updated(app, Some(self.runtime), &updated_run);
            }
        }
    }

    pub(super) fn spawn_script_execution(
        &self,
        run_id: i64,
        node_id: String,
        attempt: i64,
        command: String,
        timeout_sec: i64,
        workspace_path: Option<String>,
    ) {
        let cancel_flag = self.runtime.register_script_cancel(run_id, &node_id);
        let data_dir = self.data_dir.to_path_buf();
        let pty_sessions = self.pty_sessions.clone();
        let agent_registry = self.agent_registry.clone();
        let broadcaster = self.broadcaster.clone();
        let runtime = self.runtime.clone();
        thread::spawn(move || {
            let outcome = run_script(
                &command,
                workspace_path.as_deref(),
                timeout_sec,
                &cancel_flag,
            );
            runtime.unregister_script_cancel(run_id, &node_id, &cancel_flag);
            if cancel_flag.load(Ordering::Acquire) {
                return;
            }
            let svc = WorkflowEngineService::new(
                &data_dir,
                &pty_sessions,
                &agent_registry,
                &broadcaster,
                &runtime,
            );
            let _ = svc.handle_script_outcome(run_id, &node_id, attempt, outcome);
        });
    }
}
