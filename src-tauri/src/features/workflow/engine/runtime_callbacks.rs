use crate::agent::broadcaster_lifecycle::AgentTurnLifecycleEvent;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::workflow::gate_mcp::protocol::GateSubmissionOutcome;
use crate::features::workflow::gate_mcp::socket::GateSocketRequest;
use crate::types::errors::CommandError;
use crate::types::workflow_run::WorkflowRunDetail;

use super::effects::{
    EngineErrorKind, EngineTransition, GateDecisionInput, GateFinding, GateFindingSeverity,
    SubmitGateResultInput,
};
use super::runtime_service::WorkflowEngineService;
use super::runtime_support::open_db;
use super::state_machine::{
    handle_agent_session_ended, handle_script_finished, submit_gate_result, AgentSessionEndKind,
    AgentSessionEndedInput, ScriptFinishedInput, ScriptOutcome,
};

impl WorkflowEngineService<'_> {
    pub fn submit_gate_result_from_socket(&self, req: GateSocketRequest) -> GateSubmissionOutcome {
        let decision = match req.payload.decision.as_str() {
            "pass" => GateDecisionInput::Pass,
            "rework" => GateDecisionInput::Rework,
            "fail" => GateDecisionInput::Fail,
            "human" => GateDecisionInput::Human,
            other => {
                return GateSubmissionOutcome {
                    accepted: false,
                    error_code: Some("invalidDecision".to_string()),
                    message: Some(format!("Unsupported gate decision: {other}")),
                };
            }
        };
        let findings: Vec<GateFinding> = req
            .payload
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
        let input = SubmitGateResultInput {
            node_id: req.node_id,
            attempt: req.attempt,
            decision,
            summary: req.payload.summary,
            action_required: req.payload.action_required,
            artifacts: req.payload.artifacts,
            findings,
            now_ms: 0,
        };
        match self.apply_transition_with_kind(req.run_id, |state, now_ms| {
            let mut filled = input;
            filled.now_ms = now_ms;
            submit_gate_result(state, filled)
        }) {
            Ok(_) => GateSubmissionOutcome {
                accepted: true,
                error_code: None,
                message: None,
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
            },
        }
    }

    pub fn handle_agent_turn_lifecycle(&self, event: &AgentTurnLifecycleEvent) {
        let (session_id, kind) = match event {
            AgentTurnLifecycleEvent::TurnCompleted { session_id, .. } => {
                (*session_id, AgentSessionEndKind::TurnCompleted)
            }
            AgentTurnLifecycleEvent::TurnFailed {
                session_id, error, ..
            } => (
                *session_id,
                AgentSessionEndKind::TurnFailed {
                    message: (!error.trim().is_empty()).then(|| error.clone()),
                },
            ),
            AgentTurnLifecycleEvent::TurnCanceled { session_id, .. } => {
                (*session_id, AgentSessionEndKind::TurnCanceled)
            }
        };
        self.handle_session_end_kind(session_id, kind);
    }

    pub fn handle_agent_process_exited(&self, session_id: i64, exit_code: Option<i32>) {
        let message = exit_code.map(|c| format!("Agent process exited with code {c}."));
        self.handle_session_end_kind(session_id, AgentSessionEndKind::ProcessExited { message });
    }

    fn handle_session_end_kind(&self, session_id: i64, kind: AgentSessionEndKind) {
        let Ok(db) = open_db(self.data_dir) else {
            return;
        };
        let Ok(Some(detail)) =
            WorkflowRunRepository::new(&db.connection).find_run_by_node_session_id(session_id)
        else {
            return;
        };
        let Some(node) = detail
            .nodes
            .iter()
            .find(|n| n.session_id == Some(session_id))
        else {
            return;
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
