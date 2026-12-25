use std::fs;
use std::sync::{Arc, Mutex};

use rusqlite::params;

use super::run_eval_retro::launch_run_manual_retro;
use super::run_eval_retro_tests::{add_extra_member, insert_session_row, insert_telemetry};
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent_skill::index::AgentSkillIndex;
use crate::features::workflow::engine::runtime_test_fixtures::{
    make_node, setup_env_with_nodes, TestRuntimeEnv,
};
use crate::types::agent_session::AgentMessageAttachment;
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::agent_team::ToolPermission;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{LaunchRunManualRetroInput, LaunchRunManualRetroMode};
use crate::types::workflow_run::WorkflowWorkspaceMode;

struct RecordingHandle {
    thread_id: String,
    messages: Arc<Mutex<Vec<String>>>,
}

impl AgentSessionHandle for RecordingHandle {
    fn send_message(
        &self,
        message: String,
        _: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        self.messages.lock().unwrap().push(message);
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn respond_permission(
        &self,
        _: &str,
        _: crate::types::agent_session::AgentPermissionDecision,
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
        Some(self.thread_id.clone())
    }
}

pub(super) struct RecordingFactory {
    pub(super) starts: Arc<Mutex<Vec<AgentSessionStartRequest>>>,
    pub(super) messages: Arc<Mutex<Vec<String>>>,
    fail_resume: bool,
}

impl RecordingFactory {
    pub(super) fn new(fail_resume: bool) -> Self {
        Self {
            starts: Arc::new(Mutex::new(Vec::new())),
            messages: Arc::new(Mutex::new(Vec::new())),
            fail_resume,
        }
    }
}

impl AgentSessionProviderFactory for RecordingFactory {
    fn start(
        &self,
        request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        self.starts.lock().unwrap().push(request.clone());
        if self.fail_resume && request.resume_thread_id.is_some() {
            return Err(AgentSessionError::Other("mock resume failure".to_string()));
        }
        let tid = request
            .resume_thread_id
            .unwrap_or_else(|| format!("thread-new-{}", request.session_id));
        Ok(StartedSession {
            handle: Arc::new(RecordingHandle {
                thread_id: tid.clone(),
                messages: Arc::clone(&self.messages),
            }),
            thread_id: Some(tid),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

pub(super) fn setup_terminal_run_with_session(
    provider_session_id: Option<&str>,
    workspace_path: Option<&str>,
    issue_status: &str,
) -> (TestRuntimeEnv, i64, i64) {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "nd-dev",
            "Dev",
            WorkflowNodeType::Agent,
            Some(mid),
        )]
    });
    let dev_mid = add_extra_member(
        &env,
        "DevMember",
        ToolPermission::ReadWrite,
        Some("claude-sonnet"),
    );
    env.conn
        .execute(
            "UPDATE workflow_definitions SET nodes_json = replace(nodes_json, '\"teamMemberId\":'||?1, '\"teamMemberId\":'||?2) WHERE id = ?3",
            params![env.member_id, dev_mid, env.workflow_id],
        )
        .unwrap();
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let run_id = detail.run.id;
    let dirty_log = env.data_dir.join("dev_dirty.log");
    fs::write(
        &dirty_log,
        "error: cargo test failed sk-live-secret-999 mul_tok_888\n",
    )
    .unwrap();
    let repo_str = env.repo_dir.to_string_lossy().to_string();
    let ws = workspace_path.or(Some(repo_str.as_str()));
    insert_session_row(
        &env.conn,
        701,
        701,
        provider_session_id,
        ws,
        &repo_str,
        &dirty_log.to_string_lossy(),
    );
    insert_telemetry(
        &env.conn, run_id, "nd-dev", 1, 701, dev_mid, 320_000, 3, 1, "rework",
    );
    env.conn
        .execute(
            "UPDATE issues SET status = ?1 WHERE id = 10",
            params![issue_status],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 500 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', attempt = 1, session_id = 701, team_member_id = ?1, member_name_snapshot = 'DevMember' WHERE run_id = ?2",
            params![dev_mid, run_id],
        )
        .unwrap();
    (env, run_id, 701)
}

pub(super) fn assert_readonly_redacted_prompt(messages: &[String]) {
    assert_eq!(messages.len(), 1, "expected exactly one first-turn prompt");
    let msg = &messages[0];
    let lower = msg.to_ascii_lowercase();
    assert!(
        lower.contains("read-only"),
        "must require read-only analysis"
    );
    assert!(
        lower.contains("high") && lower.contains("medium") && lower.contains("low"),
        "must require High/Medium/Low recommendations"
    );
    assert!(
        lower.contains("do not modify") && lower.contains("agents.md"),
        "must forbid direct edits before confirmation"
    );
    assert!(
        !msg.contains("sk-live-secret-999"),
        "secret must be redacted"
    );
    assert!(!msg.contains("mul_tok_888"), "token must be redacted");
}

#[test]
fn launch_manual_retro_resumes_dev_session_with_readonly_redacted_prompt() {
    let (env, run_id, sid) = setup_terminal_run_with_session(Some("prov-701"), None, "review");
    let factory = RecordingFactory::new(false);
    let skills = AgentSkillIndex::default();

    let resp = launch_run_manual_retro(
        &env.conn,
        &env.data_dir,
        LaunchRunManualRetroInput {
            run_id,
            target_node_id: None,
            target_session_id: None,
            force_new_session: None,
        },
        &env.pty_sessions,
        &env.agent_registry,
        &env.broadcaster,
        &skills,
        &factory,
    )
    .expect("resume dev session must succeed");

    assert_eq!(resp.run_id, run_id);
    assert_eq!(resp.session_id, sid);
    assert_eq!(resp.target_node_id, "nd-dev");
    assert_eq!(resp.target_member_name, "DevMember");
    assert_eq!(resp.mode, LaunchRunManualRetroMode::ResumedDevSession);
    assert_eq!(resp.fallback_reason, None);
    let starts = factory.starts.lock().unwrap();
    assert_eq!(starts[0].resume_thread_id.as_deref(), Some("prov-701"));
    assert_readonly_redacted_prompt(&factory.messages.lock().unwrap());
}

#[test]
fn launch_manual_retro_fallbacks_cover_all_five_reasons() {
    let skills = AgentSkillIndex::default();

    // 1. force_new_session
    let (env1, run1, sid1) = setup_terminal_run_with_session(Some("prov-701"), None, "running");
    let f1 = RecordingFactory::new(false);
    let r1 = launch_run_manual_retro(
        &env1.conn,
        &env1.data_dir,
        LaunchRunManualRetroInput {
            run_id: run1,
            target_node_id: None,
            target_session_id: None,
            force_new_session: Some(true),
        },
        &env1.pty_sessions,
        &env1.agent_registry,
        &env1.broadcaster,
        &skills,
        &f1,
    )
    .unwrap();
    assert_eq!(r1.mode, LaunchRunManualRetroMode::StandaloneFallback);
    assert_eq!(r1.fallback_reason.as_deref(), Some("force_new_session"));
    assert_ne!(r1.session_id, sid1);
    assert_readonly_redacted_prompt(&f1.messages.lock().unwrap());

    // 2. missing_provider_session_id
    let (env2, run2, sid2) = setup_terminal_run_with_session(None, None, "running");
    let f2 = RecordingFactory::new(false);
    let r2 = launch_run_manual_retro(
        &env2.conn,
        &env2.data_dir,
        LaunchRunManualRetroInput {
            run_id: run2,
            target_node_id: None,
            target_session_id: None,
            force_new_session: Some(false),
        },
        &env2.pty_sessions,
        &env2.agent_registry,
        &env2.broadcaster,
        &skills,
        &f2,
    )
    .unwrap();
    assert_eq!(r2.mode, LaunchRunManualRetroMode::StandaloneFallback);
    assert_eq!(
        r2.fallback_reason.as_deref(),
        Some("missing_provider_session_id")
    );
    assert_ne!(r2.session_id, sid2);

    // 3. workspace_missing
    let (env3, run3, sid3) = setup_terminal_run_with_session(
        Some("prov-701"),
        Some("/nonexistent/redwhisk/workspace/missing"),
        "running",
    );
    let f3 = RecordingFactory::new(false);
    let r3 = launch_run_manual_retro(
        &env3.conn,
        &env3.data_dir,
        LaunchRunManualRetroInput {
            run_id: run3,
            target_node_id: None,
            target_session_id: None,
            force_new_session: None,
        },
        &env3.pty_sessions,
        &env3.agent_registry,
        &env3.broadcaster,
        &skills,
        &f3,
    )
    .unwrap();
    assert_eq!(r3.mode, LaunchRunManualRetroMode::StandaloneFallback);
    assert_eq!(r3.fallback_reason.as_deref(), Some("workspace_missing"));
    assert_ne!(r3.session_id, sid3);

    // 4. issue_not_resumable
    let (env4, run4, sid4) = setup_terminal_run_with_session(Some("prov-701"), None, "completed");
    let f4 = RecordingFactory::new(false);
    let r4 = launch_run_manual_retro(
        &env4.conn,
        &env4.data_dir,
        LaunchRunManualRetroInput {
            run_id: run4,
            target_node_id: None,
            target_session_id: None,
            force_new_session: None,
        },
        &env4.pty_sessions,
        &env4.agent_registry,
        &env4.broadcaster,
        &skills,
        &f4,
    )
    .unwrap();
    assert_eq!(r4.mode, LaunchRunManualRetroMode::StandaloneFallback);
    assert_eq!(r4.fallback_reason.as_deref(), Some("issue_not_resumable"));
    assert_ne!(r4.session_id, sid4);

    // 5. resume_failed
    let (env5, run5, sid5) = setup_terminal_run_with_session(Some("prov-701"), None, "review");
    let f5 = RecordingFactory::new(true);
    let r5 = launch_run_manual_retro(
        &env5.conn,
        &env5.data_dir,
        LaunchRunManualRetroInput {
            run_id: run5,
            target_node_id: None,
            target_session_id: None,
            force_new_session: None,
        },
        &env5.pty_sessions,
        &env5.agent_registry,
        &env5.broadcaster,
        &skills,
        &f5,
    )
    .unwrap();
    assert_eq!(r5.mode, LaunchRunManualRetroMode::StandaloneFallback);
    assert_eq!(r5.fallback_reason.as_deref(), Some("resume_failed"));
    assert_ne!(r5.session_id, sid5);
    assert_readonly_redacted_prompt(&f5.messages.lock().unwrap());
}

#[test]
fn retro_advice_reason_codes_and_explicit_target_selection_work() {
    let (env, run_id, _sid) = setup_terminal_run_with_session(Some("prov-701"), None, "review");
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let telemetry = super::collector::list_run_node_telemetry(&env.conn, run_id).unwrap();

    // Pure telemetry high-friction (no events) -> high_friction_detected
    let hf_only =
        super::run_eval_retro::compute_run_eval_retro_advice(&env.conn, &fresh, &[], &telemetry)
            .unwrap();
    assert!(hf_only.should_recommend);
    assert_eq!(hf_only.reason_code, "high_friction_detected");

    // Rework event -> rework_triggered
    let rework_ev = [super::run_eval_scoring::RunEvalEventRow {
        node_id: Some("nd-dev".to_string()),
        event_type: crate::types::workflow_run::WorkflowRunEventType::Rework,
        attempt: 1,
        payload: serde_json::json!({}),
    }];
    let rw_advice =
        super::run_eval_retro::compute_run_eval_retro_advice(&env.conn, &fresh, &rework_ev, &[])
            .unwrap();
    assert!(rw_advice.should_recommend);
    assert_eq!(rw_advice.reason_code, "rework_triggered");

    // NodeFailed event -> node_failed
    let fail_ev = [super::run_eval_scoring::RunEvalEventRow {
        node_id: Some("nd-dev".to_string()),
        event_type: crate::types::workflow_run::WorkflowRunEventType::NodeFailed,
        attempt: 1,
        payload: serde_json::json!({}),
    }];
    let fail_advice =
        super::run_eval_retro::compute_run_eval_retro_advice(&env.conn, &fresh, &fail_ev, &[])
            .unwrap();
    assert_eq!(fail_advice.reason_code, "node_failed");

    // CircuitBreakerTripped event -> circuit_breaker_tripped
    let cb_ev = [super::run_eval_scoring::RunEvalEventRow {
        node_id: None,
        event_type: crate::types::workflow_run::WorkflowRunEventType::CircuitBreakerTripped,
        attempt: 1,
        payload: serde_json::json!({}),
    }];
    let cb_advice =
        super::run_eval_retro::compute_run_eval_retro_advice(&env.conn, &fresh, &cb_ev, &[])
            .unwrap();
    assert_eq!(cb_advice.reason_code, "circuit_breaker_tripped");

    // Explicit target_node_id + target_session_id selects matching session cleanly.
    let factory = RecordingFactory::new(false);
    let skills = AgentSkillIndex::default();
    let resp = launch_run_manual_retro(
        &env.conn,
        &env.data_dir,
        LaunchRunManualRetroInput {
            run_id,
            target_node_id: Some("nd-dev".to_string()),
            target_session_id: Some(701),
            force_new_session: None,
        },
        &env.pty_sessions,
        &env.agent_registry,
        &env.broadcaster,
        &skills,
        &factory,
    )
    .unwrap();
    assert_eq!(resp.mode, LaunchRunManualRetroMode::ResumedDevSession);
    assert_eq!(resp.session_id, 701);
}
