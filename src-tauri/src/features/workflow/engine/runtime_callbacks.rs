use crate::agent::broadcaster_lifecycle::AgentTurnLifecycleEvent;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::agent_session::read_last_assistant_text;
use crate::features::workflow::gate_mcp::protocol::{GateSubmissionOutcome, GateSubmissionPayload};
use crate::features::workflow::gate_mcp::socket::{GateSocketAction, GateSocketRequest};
use crate::types::errors::CommandError;
use crate::types::workflow_run::WorkflowRunDetail;

use super::effects::{
    EngineErrorKind, EngineTransition, GateBlockingCategory, GateBlockingItem, GateDecisionInput,
    GateFinding, GateFindingSeverity, SubmitGateResultInput,
};
use super::runtime_service::WorkflowEngineService;
use super::runtime_support::open_db;
use super::state_machine::{
    handle_agent_session_ended, handle_script_finished, submit_gate_result, AgentSessionEndKind,
    AgentSessionEndedInput, ScriptFinishedInput, ScriptOutcome,
};

fn ok_data_outcome(data: serde_json::Value) -> GateSubmissionOutcome {
    GateSubmissionOutcome {
        accepted: true,
        error_code: None,
        message: None,
        data: Some(data),
    }
}

fn err_cmd_outcome(err: CommandError) -> GateSubmissionOutcome {
    GateSubmissionOutcome {
        accepted: false,
        error_code: err.reason.or_else(|| Some("commandFailed".to_string())),
        message: Some(err.message),
        data: None,
    }
}

impl WorkflowEngineService<'_> {
    pub fn handle_gate_socket_request(&self, req: GateSocketRequest) -> GateSubmissionOutcome {
        let GateSocketRequest {
            run_id,
            node_id,
            attempt,
            member_id,
            action,
            ..
        } = req;
        match action {
            GateSocketAction::SubmitGateResult(payload) => {
                self.submit_gate_payload(run_id, node_id, attempt, payload)
            }
            GateSocketAction::GetRunStatus => match self.build_get_run_status_payload(run_id) {
                Ok(data) => ok_data_outcome(data),
                Err(err) => err_cmd_outcome(err),
            },
            GateSocketAction::CreateChildIssue(args) => {
                match self.create_child_issue_from_directive(run_id, member_id, args) {
                    Ok(data) => ok_data_outcome(data),
                    Err(err) => err_cmd_outcome(err),
                }
            }
            GateSocketAction::ProposePlanRevision(args) => {
                match self.propose_plan_revision(run_id, member_id, args.reason, args.operations) {
                    Ok(rev) => ok_data_outcome(serde_json::json!({
                        "revisionId": rev.id,
                        "runId": rev.run_id,
                        "baseRevision": rev.base_revision,
                        "status": rev.status.as_db_str(),
                    })),
                    Err(err) => err_cmd_outcome(err),
                }
            }
            GateSocketAction::DispatchMemberDirective(args) => {
                match self.dispatch_member_directive_from_socket(run_id, member_id, args) {
                    Ok(data) => ok_data_outcome(data),
                    Err(err) => err_cmd_outcome(err),
                }
            }
            GateSocketAction::RerunWorkflowNode(args) => {
                match self.rerun_workflow_node_from_directive(run_id, member_id, args) {
                    Ok(data) => ok_data_outcome(data),
                    Err(err) => err_cmd_outcome(err),
                }
            }
            GateSocketAction::CompleteDirective(args) => {
                match self.complete_directive_from_socket(run_id, attempt, member_id, args) {
                    Ok(data) => ok_data_outcome(data),
                    Err(err) => err_cmd_outcome(err),
                }
            }
        }
    }

    pub fn submit_gate_result_from_socket(&self, req: GateSocketRequest) -> GateSubmissionOutcome {
        self.handle_gate_socket_request(req)
    }

    fn submit_gate_payload(
        &self,
        run_id: i64,
        node_id: String,
        attempt: i64,
        payload: GateSubmissionPayload,
    ) -> GateSubmissionOutcome {
        let decision = match payload.decision.as_str() {
            "pass" => GateDecisionInput::Pass,
            "rework" => GateDecisionInput::Rework,
            "fail" => GateDecisionInput::Fail,
            "human" => GateDecisionInput::Human,
            other => {
                return GateSubmissionOutcome {
                    accepted: false,
                    error_code: Some("invalidDecision".to_string()),
                    message: Some(format!("Unsupported gate decision: {other}")),
                    data: None,
                };
            }
        };
        let findings: Vec<GateFinding> = payload
            .findings
            .into_iter()
            .map(|f| GateFinding {
                severity: match f.severity.as_str() {
                    "warn" => GateFindingSeverity::Warn,
                    "error" => GateFindingSeverity::Error,
                    _ => GateFindingSeverity::Info,
                },
                title: f.title,
                evidence: f.evidence,
            })
            .collect();
        let mut blocking = Vec::with_capacity(payload.blocking.len());
        for item in payload.blocking {
            let Some(category) = GateBlockingCategory::parse(&item.category) else {
                return GateSubmissionOutcome {
                    accepted: false,
                    error_code: Some("invalidArguments".to_string()),
                    message: Some(format!("invalid blocking.category: {}", item.category)),
                    data: None,
                };
            };
            blocking.push(GateBlockingItem {
                category,
                location: item.location,
                blocking: item.blocking,
                message: item.message,
                fix_requirement: item.fix_requirement,
            });
        }
        let input = SubmitGateResultInput {
            node_id,
            attempt,
            decision,
            summary: payload.summary,
            action_required: payload.action_required,
            artifacts: payload.artifacts,
            findings,
            blocking,
            now_ms: 0,
        };
        let is_pass = matches!(input.decision, GateDecisionInput::Pass);
        let node_id_snapshot = input.node_id.clone();
        match self.apply_transition_with_precheck(
            run_id,
            |_conn, prev| {
                if is_pass {
                    return super::gate_precheck::run_gate_evidence_precheck(
                        prev,
                        &node_id_snapshot,
                    );
                }
                Ok(())
            },
            |state, now_ms| {
                let mut filled = input;
                filled.now_ms = now_ms;
                submit_gate_result(state, filled)
            },
        ) {
            Ok(_) => GateSubmissionOutcome {
                accepted: true,
                error_code: None,
                message: None,
                data: None,
            },
            Err((kind, err)) => GateSubmissionOutcome {
                accepted: false,
                error_code: Some(
                    kind.and_then(|k| {
                        (k == EngineErrorKind::AlreadySubmitted)
                            .then(|| "alreadySubmitted".to_string())
                    })
                    .or(err.reason)
                    .unwrap_or_else(|| "gateRejected".to_string()),
                ),
                message: Some(err.message),
                data: None,
            },
        }
    }

    pub fn handle_agent_turn_lifecycle(&self, event: &AgentTurnLifecycleEvent) {
        let (session_id, turn_id, kind) = match event {
            AgentTurnLifecycleEvent::TurnCompleted {
                session_id,
                turn_id,
                ..
            } => (
                *session_id,
                turn_id.clone(),
                AgentSessionEndKind::TurnCompleted,
            ),
            AgentTurnLifecycleEvent::TurnFailed {
                session_id,
                turn_id,
                error,
                ..
            } => (
                *session_id,
                turn_id.clone(),
                AgentSessionEndKind::TurnFailed {
                    message: (!error.trim().is_empty()).then(|| error.clone()),
                },
            ),
            AgentTurnLifecycleEvent::TurnCanceled {
                session_id,
                turn_id,
                ..
            } => (
                *session_id,
                turn_id.clone(),
                AgentSessionEndKind::TurnCanceled,
            ),
        };
        self.handle_session_end_kind(session_id, turn_id, kind);
    }

    pub fn handle_agent_process_exited(&self, session_id: i64, exit_code: Option<i32>) {
        let message = exit_code.map(|c| format!("Agent process exited with code {c}."));
        self.handle_session_end_kind(
            session_id,
            None,
            AgentSessionEndKind::ProcessExited { message },
        );
    }

    fn handle_session_end_kind(
        &self,
        session_id: i64,
        turn_id: Option<String>,
        kind: AgentSessionEndKind,
    ) {
        let Ok(db) = open_db(self.data_dir) else {
            return;
        };
        let Ok(Some(detail)) =
            WorkflowRunRepository::new(&db.connection).find_run_by_node_session_id(session_id)
        else {
            let fallback_msg = match kind {
                AgentSessionEndKind::TurnFailed { message }
                | AgentSessionEndKind::ProcessExited { message } => message,
                AgentSessionEndKind::TurnCanceled => {
                    Some("Directive session was canceled.".to_string())
                }
                AgentSessionEndKind::TurnCompleted => None,
            };
            self.record_directive_session_ended_if_pending(
                &db.connection,
                session_id,
                fallback_msg,
            );
            return;
        };
        let Some(node) = detail
            .nodes
            .iter()
            .find(|n| n.session_id == Some(session_id))
        else {
            return;
        };
        let has_explicit_message = match &kind {
            AgentSessionEndKind::TurnFailed { message }
            | AgentSessionEndKind::ProcessExited { message } => {
                message.as_deref().is_some_and(|m| !m.trim().is_empty())
            }
            AgentSessionEndKind::TurnCompleted | AgentSessionEndKind::TurnCanceled => false,
        };
        let fallback_summary = if has_explicit_message {
            None
        } else {
            AgentSessionRepository::new(&db.connection)
                .find_by_id(session_id)
                .ok()
                .flatten()
                .and_then(|session| read_last_assistant_text(&session.log_path, turn_id.as_deref()))
        };
        let run_id = detail.run.id;
        let node_id = node.node_id.clone();
        let attempt = node.attempt;
        let _ = self.apply_transition_on_run(run_id, |state, now_ms| {
            let matches_current = state
                .nodes
                .iter()
                .any(|n| n.node_id == node_id && n.session_id == Some(session_id));
            if !matches_current {
                return Ok(EngineTransition {
                    state,
                    effects: Vec::new(),
                    events: Vec::new(),
                });
            }
            handle_agent_session_ended(
                state,
                AgentSessionEndedInput {
                    node_id,
                    attempt: Some(attempt),
                    kind,
                    fallback_summary,
                    now_ms,
                },
            )
        });
    }

    pub fn handle_script_outcome(
        &self,
        run_id: i64,
        node_id: &str,
        attempt: i64,
        outcome: ScriptOutcome,
    ) -> Result<WorkflowRunDetail, CommandError> {
        self.apply_transition_on_run(run_id, |state, now_ms| {
            handle_script_finished(
                state,
                ScriptFinishedInput {
                    node_id: node_id.to_string(),
                    attempt,
                    outcome,
                    now_ms,
                },
            )
        })
    }
}
