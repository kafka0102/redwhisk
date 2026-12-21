use std::sync::{Arc, Mutex};

use super::runtime_registry_cleanup_tests::tool_event;
use super::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::workflow_launch::{
    InternalSessionLaunchExtras, SessionRegisteredCallback,
};
use crate::features::agent_session::AgentSessionService;
use crate::features::workflow::telemetry::tool_counter::ToolCallCounter;
use crate::types::agent_session::{AgentSessionKind, StartAgentSessionInput, WorkspaceMode};
use crate::types::agent_session_stream::{
    AgentMode, AgentModel, AgentTimelineItem, ToolCallStatus,
};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_directive::DispatchWorkflowDirectiveInput;
use crate::types::workflow_run::WorkflowWorkspaceMode;

struct SendFailHandle {
    on_send: Arc<dyn Fn(i64) + Send + Sync>,
    session_id: i64,
}

impl AgentSessionHandle for SendFailHandle {
    fn send_message(
        &self,
        _: String,
        _: Vec<crate::types::agent_session::AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        (self.on_send)(self.session_id);
        Err(AgentSessionError::Other("send_message failed".into()))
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
        Some("thread-fail".into())
    }
}

struct SendFailFactory {
    seen_tracked_inside_send: Arc<Mutex<Option<(i64, bool)>>>,
    counter: ToolCallCounter,
}

impl AgentSessionProviderFactory for SendFailFactory {
    fn start(
        &self,
        request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        let seen = Arc::clone(&self.seen_tracked_inside_send);
        let counter = self.counter.clone();
        Ok(StartedSession {
            handle: Arc::new(SendFailHandle {
                session_id: request.session_id,
                on_send: Arc::new(move |sid| {
                    *seen.lock().unwrap() = Some((sid, counter.is_tracked(sid)));
                }),
            }),
            thread_id: Some("thread-fail".into()),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

#[test]
fn send_message_failure_rollback_clears_tool_counter_tracking() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Plan", WorkflowNodeType::Agent, Some(mid))]
    });
    let counter = env.runtime.tool_counter();
    let seen = Arc::new(Mutex::new(None));
    let factory = SendFailFactory {
        seen_tracked_inside_send: Arc::clone(&seen),
        counter: counter.clone(),
    };
    let c_reg = counter.clone();
    let c_rb = counter.clone();
    let extras = InternalSessionLaunchExtras {
        force_structured: true,
        on_session_registered: Some(SessionRegisteredCallback::new(move |sid| {
            c_reg.track_session(sid);
        })),
        on_session_rolled_back: Some(SessionRegisteredCallback::new(move |sid| {
            c_rb.clear_session(sid);
        })),
        ..Default::default()
    };
    env.conn
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
             VALUES (99, 1, 99, 'Fail Send', '', 'backlog', '[]', 1, 1, 0)",
            [],
        )
        .unwrap();
    let svc = AgentSessionService::new(
        IssueRepository::new(&env.conn),
        ProjectRepository::new(&env.conn),
        AgentProfileRepository::new(&env.conn),
        AgentSessionRepository::new(&env.conn),
    );
    let _ = svc
        .start_workflow_node_session_with_runtime_and_factory(
            &env.data_dir,
            StartAgentSessionInput {
                project_id: 1,
                issue_id: 99,
                agent_profile_id: 1,
                prompt_snapshot: "Run".into(),
                workflow_skill_name: None,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                model: None,
                skill_ids: vec![],
                session_kind: Some(AgentSessionKind::WorkflowNode),
                parent_session_id: None,
                workflow_run_node_id: Some("run:99:node:n0:attempt:1".into()),
                reuse_existing_worktree: true,
            },
            &extras,
            &env.pty_sessions,
            &env.agent_registry,
            &env.broadcaster,
            &factory,
        )
        .expect_err("send_message failure must error");

    let (failed_sid, was_tracked_before_send) = seen.lock().unwrap().expect("on_send invoked");
    assert!(was_tracked_before_send, "send_message 前必须已登记追踪");
    assert!(!counter.is_tracked(failed_sid), "回滚后不得残留追踪记录");
    assert_eq!(counter.session_entry_count(), 0);
}

#[test]
fn directive_session_is_not_tracked_by_tool_counter() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Approve",
            WorkflowNodeType::Approval,
            Some(mid),
        )]
    });
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let resp = env
        .svc()
        .dispatch_workflow_directive(DispatchWorkflowDirectiveInput {
            run_id: run.run.id,
            target_member_id: Some(env.member_id),
            from_member_id: None,
            prompt: "Investigate parked approval".to_string(),
            model: None,
            effort: None,
        })
        .expect("directive dispatch succeeds");

    let counter = env.runtime.tool_counter();
    assert!(!counter.is_tracked(resp.session_id));
    env.broadcaster.emit_stream_event(
        1,
        resp.session_id,
        tool_event("dir-1", ToolCallStatus::Failed, Some("err")),
    );
    assert_eq!(counter.session_entry_count(), 0);
    assert_eq!(counter.snapshot(resp.session_id).total, 0);
}
