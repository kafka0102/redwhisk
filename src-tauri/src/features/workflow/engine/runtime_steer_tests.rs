use std::sync::{Arc, Mutex};

use rusqlite::params;

use super::runtime_events::RecordedWorkflowEvent;
use super::runtime_test_fixtures::{make_node, setup_env_with_nodes, TestRuntimeEnv};
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionError, AgentSessionHandle,
};
use crate::agent_skill::index::AgentSkillIndex;
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    ListWorkflowRunEventsInput, SteerWorkflowRunNodeInput, SteerWorkflowRunNodeResponse,
    WorkflowRunEventType, WorkflowSteerDeliveryMode, WorkflowWorkspaceMode,
};

pub(super) struct RecordingHandle {
    steer_outcome: Mutex<Result<(), AgentSessionError>>,
    steered: Mutex<Vec<(String, usize)>>,
    sent: Mutex<Vec<(String, usize)>>,
}

impl RecordingHandle {
    pub(super) fn new(steer_outcome: Result<(), AgentSessionError>) -> Arc<Self> {
        Arc::new(Self {
            steer_outcome: Mutex::new(steer_outcome),
            steered: Mutex::new(Vec::new()),
            sent: Mutex::new(Vec::new()),
        })
    }

    pub(super) fn steered_count(&self) -> usize {
        self.steered.lock().unwrap().len()
    }

    pub(super) fn sent_count(&self) -> usize {
        self.sent.lock().unwrap().len()
    }
}

impl AgentSessionHandle for RecordingHandle {
    fn send_message(
        &self,
        text: String,
        att: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        self.sent.lock().unwrap().push((text, att.len()));
        Ok(())
    }

    fn send_message_with_context(
        &self,
        text: String,
        att: Vec<AgentMessageAttachment>,
        _: AgentMessageDispatchContext,
    ) -> Result<(), AgentSessionError> {
        self.sent.lock().unwrap().push((text, att.len()));
        Ok(())
    }

    fn steer_turn(
        &self,
        text: String,
        att: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        self.steered.lock().unwrap().push((text, att.len()));
        match &*self.steer_outcome.lock().unwrap() {
            Ok(()) => Ok(()),
            Err(AgentSessionError::NoSteerableTurn) => Err(AgentSessionError::NoSteerableTurn),
            Err(AgentSessionError::SteerRejected(m)) => {
                Err(AgentSessionError::SteerRejected(m.clone()))
            }
            Err(other) => Err(AgentSessionError::Other(other.to_string())),
        }
    }

    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }

    fn respond_permission(
        &self,
        _: &str,
        _: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }

    fn set_model(&self, _: String) -> Result<(), AgentSessionError> {
        Ok(())
    }

    fn set_effort(&self, _: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }

    fn set_mode(&self, _: &str) -> Result<(), AgentSessionError> {
        Ok(())
    }

    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        Ok(Vec::new())
    }

    fn list_modes(&self) -> Vec<AgentMode> {
        Vec::new()
    }

    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        Ok(Vec::new())
    }

    fn shutdown(&self) {}

    fn thread_id(&self) -> Option<String> {
        Some("thread-1".into())
    }
}

pub(super) fn steer_input(run_id: i64, node_id: &str, message: &str) -> SteerWorkflowRunNodeInput {
    SteerWorkflowRunNodeInput {
        run_id,
        node_id: node_id.to_string(),
        message: message.to_string(),
        attachments: Vec::new(),
    }
}

pub(super) fn steer_workflow_run_node_in_env(
    env: &TestRuntimeEnv,
    input: SteerWorkflowRunNodeInput,
) -> Result<SteerWorkflowRunNodeResponse, CommandError> {
    env.svc().steer_run_node(input, &AgentSkillIndex::default())
}

pub(super) fn setup_profile(
    env: &TestRuntimeEnv,
    profile_id: i64,
    agent_type: &str,
    display_mode: &str,
) {
    env.conn
        .execute(
            "INSERT OR REPLACE INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, display_mode, del)
             VALUES (?1, ?2, ?2, ?2, 'global', NULL, 'full-access', 1, '', '', ?3, 0)",
            params![profile_id, agent_type, display_mode],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE team_members SET agent_profile_id = ?1 WHERE id = ?2",
            params![profile_id, env.member_id],
        )
        .unwrap();
}

pub(super) fn assert_validation_err(err: CommandError, expected_reason: &str) {
    assert_eq!(err.code, CommandErrorCode::AgentProfileValidationFailed);
    assert_eq!(err.reason.as_deref(), Some(expected_reason));
}

#[test]
fn steer_workflow_run_node_validates_inputs_and_states() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid)),
            make_node("n1", "Approve", WorkflowNodeType::Approval, None),
            make_node("n2", "Script", WorkflowNodeType::Script, None),
        ]
    });
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let run_id = run.run.id;

    let e = steer_workflow_run_node_in_env(&env, steer_input(run_id, "n0", "   "))
        .expect_err("empty message");
    assert_validation_err(e, "workflowSteerMessageRequired");

    let e = steer_workflow_run_node_in_env(&env, steer_input(99999, "n0", "hi"))
        .expect_err("missing run");
    assert_validation_err(e, "workflowRunNotFound");

    let e = steer_workflow_run_node_in_env(&env, steer_input(run_id, "missing", "hi"))
        .expect_err("missing node");
    assert_validation_err(e, "workflowNodeNotFound");

    let e = steer_workflow_run_node_in_env(&env, steer_input(run_id, "n1", "hi"))
        .expect_err("pending node");
    assert_validation_err(e, "workflowNodeNotRunning");

    for node_id in ["n1", "n2"] {
        env.conn
            .execute(
                "UPDATE workflow_run_nodes SET status = 'running' WHERE run_id = ?1 AND node_id = ?2",
                params![run_id, node_id],
            )
            .unwrap();
        let e = steer_workflow_run_node_in_env(&env, steer_input(run_id, node_id, "hi"))
            .expect_err("non-steerable node");
        assert_validation_err(e, "workflowNodeNotSteerable");
    }

    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET session_id = NULL WHERE run_id = ?1 AND node_id = 'n0'",
            params![run_id],
        )
        .unwrap();
    let e = steer_workflow_run_node_in_env(&env, steer_input(run_id, "n0", "hi"))
        .expect_err("missing session");
    assert_validation_err(e, "workflowNodeSessionMissing");

    let sid = run.nodes[0].session_id.expect("initial session");
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET session_id = ?1 WHERE run_id = ?2 AND node_id = 'n0'",
            params![sid, run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE agent_sessions SET display_mode = 'tui' WHERE id = ?1",
            params![sid],
        )
        .unwrap();
    let e = steer_workflow_run_node_in_env(&env, steer_input(run_id, "n0", "hi"))
        .expect_err("tui rejected");
    assert_validation_err(e, "workflowSteerRequiresStructuredSession");

    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'waiting_approval' WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    let e = steer_workflow_run_node_in_env(&env, steer_input(run_id, "n0", "hi"))
        .expect_err("non-running run");
    assert_validation_err(e, "workflowInvalidRunState");
}

#[test]
fn steer_workflow_run_node_native_providers_persist_sanitized_event_and_broadcast() {
    for (idx, provider) in ["codex", "antigravity", "grok"].iter().enumerate() {
        let env = setup_env_with_nodes(|mid| {
            vec![make_node("n0", "Dev", WorkflowNodeType::Agent, Some(mid))]
        });
        setup_profile(&env, 2 + idx as i64, provider, "json");
        let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
        let sid = run.nodes[0].session_id.expect("agent node session");
        let handle = RecordingHandle::new(Ok(()));
        env.agent_registry.register(1, sid, handle.clone());
        let _ = env.runtime.take_recorded_events();

        let resp = steer_workflow_run_node_in_env(
            &env,
            steer_input(
                run.run.id,
                "n0",
                "Check /Users/alice/secret.rs with sk-1234567890abcdef",
            ),
        )
        .expect("native steer succeeds");

        assert_eq!(resp.delivery_mode, WorkflowSteerDeliveryMode::Steered);
        assert_eq!(handle.steered_count(), 1);
        assert_eq!(handle.sent_count(), 0);
        assert_eq!(resp.event.event_type, WorkflowRunEventType::UserSteer);
        assert_eq!(resp.event.payload["deliveryMode"], "steered");
        assert_eq!(resp.event.payload["sessionId"], sid);
        assert_eq!(resp.event.payload["attachmentCount"], 0);
        assert_eq!(resp.event.payload["targetNodeName"], "Dev");
        let msg = resp.event.payload["message"].as_str().unwrap();
        assert!(!msg.contains("/Users/alice"));
        assert!(!msg.contains("sk-1234567890abcdef"));

        let recorded = env.runtime.take_recorded_events();
        assert!(recorded.iter().any(|e| matches!(
            e,
            RecordedWorkflowEvent::Progress(p)
                if p.event_type == WorkflowRunEventType::UserSteer && p.seq == resp.event.seq
        )));
        let listed = env
            .svc()
            .list_workflow_run_events(ListWorkflowRunEventsInput {
                run_id: run.run.id,
                after_seq: None,
                limit: None,
            })
            .unwrap();
        assert!(listed.events.iter().any(|e| e.seq == resp.event.seq));
    }
}

#[test]
fn steer_workflow_run_node_rejects_unsupported_agent_providers() {
    for (idx, provider) in ["claude", "opencode", "deepseek"].iter().enumerate() {
        let env = setup_env_with_nodes(|mid| {
            vec![make_node("n0", "Dev", WorkflowNodeType::Agent, Some(mid))]
        });
        setup_profile(&env, 10 + idx as i64, provider, "json");
        let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
        let sid = run.nodes[0].session_id.expect("agent session");
        let handle = RecordingHandle::new(Ok(()));
        env.agent_registry.register(1, sid, handle.clone());

        let e = steer_workflow_run_node_in_env(&env, steer_input(run.run.id, "n0", "try steer"))
            .expect_err("unsupported agent provider must fail");
        assert_validation_err(e, "workflowSteerUnsupported");
        assert_eq!(handle.steered_count(), 0);
        assert_eq!(handle.sent_count(), 0);
    }
}
