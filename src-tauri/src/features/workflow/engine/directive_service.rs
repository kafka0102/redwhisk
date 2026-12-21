use rusqlite::Connection;
use serde_json::json;

use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::agent_session::workflow_launch::InternalSessionLaunchExtras;
use crate::features::agent_session::AgentSessionService;
use crate::features::workflow::gate_mcp::provider_injection::build_directive_gate_mcp_server_spec;
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::types::agent_session::{
    AgentSessionKind, StartAgentSessionInput, StartAgentSessionResult, WorkspaceMode,
};
use crate::types::errors::CommandError;
use crate::types::issue::IssueStatus;
use crate::types::workflow::WorkflowSnapshotMember;
use crate::types::workflow_directive::{
    DispatchWorkflowDirectiveInput, DispatchWorkflowDirectiveResponse,
};
use crate::types::workflow_run::{
    WorkflowRunDetail, WorkflowRunEventType, WorkflowRunStatus, WorkflowWorkspaceMode,
};

use super::circuit_breaker::{evaluate_circuit_breaker, CircuitBreakerDecision};
use super::directive_tools_handler::build_directive_context_prompt;
use super::effects::RunEventDraft;
use super::runtime_events::{
    emit_workflow_issue_timeline_changed, emit_workflow_progress_event, emit_workflow_run_updated,
    emit_workflow_session_list_changed,
};
use super::runtime_service::WorkflowEngineService;
use super::runtime_support::{
    current_epoch_millis, load_run_detail, open_db, persistence_err, require_issue, validation_err,
};
use super::sanitize::sanitize_text;

impl WorkflowEngineService<'_> {
    pub fn dispatch_workflow_directive(
        &self,
        input: DispatchWorkflowDirectiveInput,
    ) -> Result<DispatchWorkflowDirectiveResponse, CommandError> {
        let trimmed_prompt = input.prompt.trim();
        if trimmed_prompt.is_empty() {
            return Err(validation_err(
                "workflowDirectivePromptRequired",
                "Directive prompt cannot be empty.",
            ));
        }

        let lock = self.runtime.run_lock(input.run_id);
        let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
        let db = open_db(self.data_dir)?;
        let detail = load_run_detail(&db.connection, input.run_id)?;

        if detail.run.status == WorkflowRunStatus::Cancelled {
            return Err(validation_err(
                "workflowRunCancelled",
                "Cannot dispatch a directive on a cancelled workflow run.",
            ));
        }
        let issue = require_issue(&db.connection, detail.run.project_id, detail.run.issue_id)?;
        let preserve_issue_status = detail.run.status == WorkflowRunStatus::Completed;
        if preserve_issue_status
            && !matches!(issue.status, IssueStatus::Review | IssueStatus::Running)
        {
            return Err(validation_err(
                "workflowRunAlreadyTerminal",
                "Cannot dispatch a directive on a completed workflow run.",
            ));
        }
        let effective_model = input
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let effective_effort = input
            .effort
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let (target_member, routed_to_leader) =
            resolve_directive_target(&detail, input.target_member_id)?;
        let origin = resolve_directive_origin(&detail, input.from_member_id);

        let (next_rounds_used, pair_key, next_consecutive_pair_rounds) =
            match evaluate_circuit_breaker(
                &detail.run,
                input.from_member_id,
                target_member.member.id,
            ) {
                CircuitBreakerDecision::Allowed {
                    next_rounds_used,
                    pair_key,
                    next_consecutive_pair_rounds,
                } => (next_rounds_used, pair_key, next_consecutive_pair_rounds),
                CircuitBreakerDecision::Tripped {
                    trip_reason,
                    pair_key,
                    max_rounds,
                } => {
                    self.persist_circuit_breaker_trip(
                        &db.connection,
                        &detail.run,
                        input.from_member_id,
                        target_member.member.id,
                        trip_reason,
                        &pair_key,
                        max_rounds,
                    )?;
                    return Err(validation_err(
                        "directiveCircuitBreakerTripped",
                        "Directive dispatch tripped the ping-pong circuit breaker and requires human approval.",
                    ));
                }
            };

        let profile_id = target_member.member.agent_profile_id.ok_or_else(|| {
            validation_err(
                "workflowMemberProfileMissing",
                "Assigned team member has no enabled agent profile.",
            )
        })?;
        let prompt_snapshot = build_directive_context_prompt(
            &detail,
            &issue,
            target_member,
            trimmed_prompt,
            origin,
            next_rounds_used,
        );
        let started = self.launch_directive_session(
            &db.connection,
            &detail,
            target_member,
            profile_id,
            prompt_snapshot,
            next_rounds_used,
            effective_model.as_deref(),
            effective_effort.as_deref(),
            preserve_issue_status,
        )?;

        let now_ms = current_epoch_millis()?;
        let sanitized_prompt = sanitize_text(trimmed_prompt);
        let mut payload = json!({
            "origin": origin,
            "routedToLeader": routed_to_leader,
            "fromMemberId": input.from_member_id,
            "targetMemberId": target_member.member.id,
            "targetMemberName": target_member.member.name,
            "sessionId": started.session_id,
            "round": next_rounds_used,
            "pair": pair_key,
            "consecutivePairRounds": next_consecutive_pair_rounds,
            "prompt": sanitized_prompt,
        });
        if let Some(ref model) = effective_model {
            payload["model"] = json!(model);
        }
        if let Some(ref effort) = effective_effort {
            payload["effort"] = json!(effort);
        }
        let event = {
            let tx = db
                .connection
                .unchecked_transaction()
                .map_err(persistence_err)?;
            let repo = WorkflowRunRepository::new(&tx);
            repo.update_directive_counters(
                detail.run.id,
                next_rounds_used,
                Some(&pair_key),
                next_consecutive_pair_rounds,
                now_ms,
            )
            .map_err(persistence_err)?;
            let draft = RunEventDraft::sanitized(
                &detail.run,
                detail.run.active_node_id.clone(),
                WorkflowRunEventType::DirectiveDispatched,
                next_rounds_used,
                0,
                payload,
                now_ms,
            );
            let persisted = repo
                .append_event(&draft.to_new_record())
                .map_err(persistence_err)?;
            let _ = crate::features::issue::progress_sync::sync_workflow_progress_in_transaction(
                &tx,
                detail.run.id,
                std::slice::from_ref(&persisted),
                now_ms,
            )?;
            tx.commit().map_err(persistence_err)?;
            persisted
        };

        let fresh_run = load_run_detail(&db.connection, detail.run.id)?.run;
        let app = self.runtime.app_handle();
        emit_workflow_progress_event(app, Some(self.runtime), &event);
        emit_workflow_run_updated(app, Some(self.runtime), &fresh_run);
        emit_workflow_session_list_changed(
            app,
            Some(self.runtime),
            fresh_run.project_id,
            Some(started.session_id),
            "session_started",
        );
        emit_workflow_issue_timeline_changed(app, fresh_run.issue_id, Some(started.session_id));
        self.runtime.notify_outbox_worker();

        Ok(DispatchWorkflowDirectiveResponse {
            event,
            session_id: started.session_id,
            target_member_id: target_member.member.id,
            target_member_name: target_member.member.name.clone(),
            origin: origin.to_string(),
            directive_rounds_used: next_rounds_used,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn launch_directive_session(
        &self,
        conn: &Connection,
        detail: &WorkflowRunDetail,
        member: &WorkflowSnapshotMember,
        profile_id: i64,
        prompt_snapshot: String,
        round: i64,
        model_override: Option<&str>,
        effort_override: Option<&str>,
        preserve_issue_status: bool,
    ) -> Result<StartAgentSessionResult, CommandError> {
        let mut skill_ids = Vec::new();
        for s in member
            .required_skills
            .iter()
            .chain(member.available_skills.iter())
        {
            if !skill_ids.contains(&s.id) {
                skill_ids.push(s.id);
            }
        }
        let workflow_skill_name = member
            .required_skills
            .first()
            .or_else(|| member.available_skills.first())
            .map(|s| s.name.clone());
        let ws_mode = match detail.run.workspace_mode {
            WorkflowWorkspaceMode::Worktree => WorkspaceMode::Worktree,
            WorkflowWorkspaceMode::CurrentBranch => WorkspaceMode::CurrentBranch,
        };
        let exe = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| "redwhisk".to_string());
        let sock = workflow_gate_socket_path(self.data_dir)
            .to_string_lossy()
            .into_owned();
        let token = self.runtime.get_or_init_gate_token().to_string();
        let extras = InternalSessionLaunchExtras {
            force_structured: true,
            effort_override: effort_override.map(str::to_string),
            preserve_issue_status,
            gate_mcp_spec: Some(build_directive_gate_mcp_server_spec(
                exe,
                sock,
                token,
                detail.run.id,
                round,
                member.member.id,
            )),
            ..Default::default()
        }
        .with_tool_permission(member.member.tool_permission);

        let input = StartAgentSessionInput {
            project_id: detail.run.project_id,
            issue_id: detail.run.issue_id,
            agent_profile_id: profile_id,
            prompt_snapshot,
            workflow_skill_name,
            workspace_mode: Some(ws_mode),
            target_branch: detail.run.target_branch.clone(),
            worktree_setup_command: detail.run.snapshot.worktree_setup_command.clone(),
            model: model_override
                .map(str::to_string)
                .or_else(|| member.member.default_model.clone()),
            skill_ids,
            session_kind: Some(AgentSessionKind::Subagent),
            parent_session_id: detail.run.anchor_session_id,
            workflow_run_node_id: Some(format!(
                "run:{}:directive:{}:round:{}",
                detail.run.id, member.member.id, round
            )),
            reuse_existing_worktree: true,
        };

        let session_svc = AgentSessionService::new(
            IssueRepository::new(conn),
            ProjectRepository::new(conn),
            AgentProfileRepository::new(conn),
            AgentSessionRepository::new(conn),
        );
        #[cfg(test)]
        return session_svc.start_workflow_node_session_with_runtime_and_factory(
            self.data_dir,
            input,
            &extras,
            self.pty_sessions,
            self.agent_registry,
            self.broadcaster,
            self.runtime.provider_factory().as_ref(),
        );
        #[cfg(not(test))]
        return session_svc.start_workflow_node_session_with_runtime(
            self.data_dir,
            input,
            &extras,
            self.pty_sessions,
            self.agent_registry,
            self.broadcaster,
        );
    }
}

fn resolve_directive_target<'a>(
    detail: &'a WorkflowRunDetail,
    target_member_id: Option<i64>,
) -> Result<(&'a WorkflowSnapshotMember, bool), CommandError> {
    let members = &detail.run.snapshot.execution.members;
    if let Some(mid) = target_member_id {
        let found = members.iter().find(|m| m.member.id == mid).ok_or_else(|| {
            validation_err(
                "workflowDirectiveTargetNotFound",
                "Target team member was not found in this workflow run.",
            )
        })?;
        return Ok((found, false));
    }
    let team = &detail.run.snapshot.execution.team;
    if team.enable_leader {
        if let Some(leader_id) = team.leader_member_id {
            if let Some(leader) = members.iter().find(|m| m.member.id == leader_id) {
                return Ok((leader, true));
            }
        }
    }
    Err(validation_err(
        "workflowDirectiveTargetRequired",
        "Target member is required when team leader routing is not enabled.",
    ))
}

fn resolve_directive_origin(
    detail: &WorkflowRunDetail,
    from_member_id: Option<i64>,
) -> &'static str {
    match from_member_id {
        None => "engine",
        Some(fid) => {
            let team = &detail.run.snapshot.execution.team;
            if team.enable_leader && team.leader_member_id == Some(fid) {
                "leader"
            } else {
                "member"
            }
        }
    }
}
