use std::sync::Arc;

use rusqlite::params;
use serde_json::json;

use super::runtime_events::RecordedWorkflowEvent;
use super::runtime_manager::WorkflowRuntimeManager;
use super::runtime_service::WorkflowEngineService;
use super::runtime_test_fixtures::{call_gate_mcp_submit, make_node, setup_env_with_nodes};
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession,
};
use crate::agent::session_handle::AgentSessionError;
use crate::db::issue_repository::IssueRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::issue::advance_issue_status_with_runtime_cleanup;
use crate::features::workflow::gate_mcp::socket::workflow_gate_socket_path;
use crate::types::issue::{AdvanceIssueStatusInput, IssueStatus};
use crate::types::workflow::{WorkflowNodeType, WorkflowReportMode};
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction, WorkflowRunNodeStatus, WorkflowRunStatus,
    WorkflowWorkspaceMode,
};

struct FailingProviderFactory;

impl AgentSessionProviderFactory for FailingProviderFactory {
    fn start(&self, _: AgentSessionStartRequest) -> Result<StartedSession, AgentSessionError> {
        Err(AgentSessionError::Other("provider start failure".into()))
    }
}

#[test]
fn decide_workflow_gate_reject_to_on_completed_run_rejects_non_reopenable_issue_before_mutation() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid)),
            make_node("n1", "Approve", WorkflowNodeType::Approval, None),
        ]
    });
    let svc = env.svc();
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let orig_n0_sid = run.nodes[0].session_id;
    svc.complete_interactive_node(run.run.id, "n0", None)
        .unwrap();
    let completed = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::Approve,
            node_id: Some("n1".to_string()),
            target_node_id: None,
            reason: None,
        })
        .unwrap();
    assert_eq!(completed.run.status, WorkflowRunStatus::Completed);
    let event_count_before = WorkflowRunRepository::new(&env.conn)
        .list_events(run.run.id, None, None)
        .unwrap()
        .len();

    for non_reopenable in ["completed", "cancelled", "backlog", "planning"] {
        env.conn
            .execute(
                "UPDATE issues SET status = ?1 WHERE id = 10",
                params![non_reopenable],
            )
            .unwrap();
        let err = svc
            .decide_workflow_gate(DecideWorkflowGateInput {
                run_id: run.run.id,
                action: HumanGateAction::RejectTo,
                node_id: None,
                target_node_id: Some("n0".to_string()),
                reason: Some(format!("Reject while {non_reopenable}")),
            })
            .expect_err("reject_to must be rejected when issue is not review or running");
        assert_eq!(err.reason.as_deref(), Some("workflowIssueNotReopenable"));

        let persisted = svc.get_workflow_run(run.run.id).unwrap();
        assert_eq!(
            persisted.run.status,
            WorkflowRunStatus::Completed,
            "run.status mutated when issue was {non_reopenable}"
        );
        assert_eq!(persisted.run.revision, 1);
        assert_eq!(
            persisted.nodes[0].status,
            WorkflowRunNodeStatus::Succeeded,
            "target node status mutated when issue was {non_reopenable}"
        );
        assert_eq!(persisted.nodes[0].session_id, orig_n0_sid);
        assert_eq!(persisted.nodes[0].attempt, 1);
        assert_eq!(
            WorkflowRunRepository::new(&env.conn)
                .list_events(run.run.id, None, None)
                .unwrap()
                .len(),
            event_count_before
        );
    }

    // Issue in Running status is still allowed to reopen from completed run
    env.conn
        .execute("UPDATE issues SET status = 'running' WHERE id = 10", [])
        .unwrap();
    let reopened = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::RejectTo,
            node_id: None,
            target_node_id: Some("n0".to_string()),
            reason: Some("Reopen while running".to_string()),
        })
        .expect("reject_to allowed when issue is running");
    assert_eq!(reopened.run.status, WorkflowRunStatus::Running);
    assert_eq!(reopened.run.revision, 2);
}

#[test]
fn start_workflow_run_rollback_emits_no_ghost_events_on_first_node_launch_failure() {
    // Case 1: Missing team member / agent profile on first node
    let env_missing_member = setup_env_with_nodes(|_| {
        vec![make_node(
            "n0",
            "Missing Member",
            WorkflowNodeType::Agent,
            None,
        )]
    });
    let _ = env_missing_member.runtime.take_recorded_events();
    let err1 = env_missing_member
        .svc()
        .start_workflow_run(
            env_missing_member.start_input(10, WorkflowWorkspaceMode::CurrentBranch),
        )
        .expect_err("start must fail when first node lacks member profile");
    assert_eq!(err1.reason.as_deref(), Some("workflowMemberProfileMissing"));

    let run_count: i64 = env_missing_member
        .conn
        .query_row("SELECT COUNT(*) FROM workflow_runs", [], |r| r.get(0))
        .unwrap();
    let node_count: i64 = env_missing_member
        .conn
        .query_row("SELECT COUNT(*) FROM workflow_run_nodes", [], |r| r.get(0))
        .unwrap();
    assert_eq!(run_count, 0);
    assert_eq!(node_count, 0);
    assert_eq!(
        IssueRepository::new(&env_missing_member.conn)
            .find_by_id(10)
            .unwrap()
            .unwrap()
            .status,
        IssueStatus::Backlog
    );
    assert!(
        env_missing_member.runtime.take_recorded_events().is_empty(),
        "rollback must not emit ghost workflow events when member profile is missing"
    );

    // Case 2: Provider factory fails to start first node session
    let env_fail_provider = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Implement",
            WorkflowNodeType::Agent,
            Some(mid),
        )]
    });
    let fail_rt = WorkflowRuntimeManager::new();
    fail_rt.set_provider_factory(Arc::new(FailingProviderFactory));
    let fail_svc = WorkflowEngineService::new(
        &env_fail_provider.data_dir,
        &env_fail_provider.pty_sessions,
        &env_fail_provider.agent_registry,
        &env_fail_provider.broadcaster,
        &fail_rt,
    );
    let err2 = fail_svc
        .start_workflow_run(env_fail_provider.start_input(10, WorkflowWorkspaceMode::CurrentBranch))
        .expect_err("start must fail when provider factory errors");
    assert!(err2.message.contains("provider start failure") || !err2.message.is_empty());

    let run_count2: i64 = env_fail_provider
        .conn
        .query_row("SELECT COUNT(*) FROM workflow_runs", [], |r| r.get(0))
        .unwrap();
    assert_eq!(run_count2, 0);
    assert_eq!(
        IssueRepository::new(&env_fail_provider.conn)
            .find_by_id(10)
            .unwrap()
            .unwrap()
            .status,
        IssueStatus::Backlog
    );
    assert!(
        fail_rt.take_recorded_events().is_empty(),
        "rollback must not emit ghost workflow events when provider fails"
    );
}

#[test]
fn post_comments_for_transition_does_not_duplicate_comment_after_require_confirm_approve() {
    let env = setup_env_with_nodes(|mid| {
        let mut n0 = make_node("n0", "Implement", WorkflowNodeType::Agent, Some(mid));
        n0.report_mode = WorkflowReportMode::Comment;
        n0.require_confirm_after = true;
        vec![n0]
    });
    let svc = env.svc();
    let _server = env.bind_gate_socket();
    let sock_path = workflow_gate_socket_path(&env.data_dir);
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);

    let submit = call_gate_mcp_submit(
        &sock_path,
        run.run.id,
        "n0",
        1,
        json!({ "decision": "pass", "summary": "Implementation ready for confirm" }),
    );
    assert!(submit.accepted);

    let parked = svc.get_workflow_run(run.run.id).unwrap();
    assert_eq!(parked.run.status, WorkflowRunStatus::WaitingApproval);
    assert_eq!(
        parked.nodes[0].status,
        WorkflowRunNodeStatus::WaitingApproval
    );

    let count_after_park: i64 = env
        .conn
        .query_row(
            "SELECT COUNT(*) FROM issue_comments WHERE issue_id = 10 AND body LIKE '%[Implement]%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count_after_park, 1);

    let approved = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::Approve,
            node_id: Some("n0".to_string()),
            target_node_id: None,
            reason: Some("Looks good".to_string()),
        })
        .unwrap();
    assert_eq!(approved.run.status, WorkflowRunStatus::Completed);
    assert_eq!(approved.nodes[0].status, WorkflowRunNodeStatus::Succeeded);

    let count_after_approve: i64 = env
        .conn
        .query_row(
            "SELECT COUNT(*) FROM issue_comments WHERE issue_id = 10 AND body LIKE '%[Implement]%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        count_after_approve, 1,
        "approving a waiting_approval node must not post a duplicate completion comment"
    );
}

#[test]
fn issue_cancel_does_not_reemit_workflow_run_updated_for_previously_cancelled_runs() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let run1 = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);

    // Return to backlog to cancel run1 as historical cancelled run
    advance_issue_status_with_runtime_cleanup(
        None,
        &env.data_dir,
        &env.pty_sessions,
        &env.agent_registry,
        &Default::default(),
        &env.runtime,
        AdvanceIssueStatusInput {
            project_id: 1,
            issue_id: 10,
            target_status: IssueStatus::Backlog,
            skip_remote_close: false,
        },
    )
    .unwrap();
    assert_eq!(
        env.svc().get_workflow_run(run1.run.id).unwrap().run.status,
        WorkflowRunStatus::Cancelled
    );

    let run2 = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let _ = env.runtime.take_recorded_events();

    advance_issue_status_with_runtime_cleanup(
        None,
        &env.data_dir,
        &env.pty_sessions,
        &env.agent_registry,
        &Default::default(),
        &env.runtime,
        AdvanceIssueStatusInput {
            project_id: 1,
            issue_id: 10,
            target_status: IssueStatus::Cancelled,
            skip_remote_close: false,
        },
    )
    .unwrap();

    let recorded = env.runtime.take_recorded_events();
    assert!(
        recorded.iter().any(|e| matches!(
            e,
            RecordedWorkflowEvent::RunUpdated(u)
                if u.run_id == run2.run.id && u.status == WorkflowRunStatus::Cancelled
        )),
        "active run2 must emit cancelled RunUpdated"
    );
    assert!(
        !recorded.iter().any(|e| matches!(
            e,
            RecordedWorkflowEvent::RunUpdated(u) if u.run_id == run1.run.id
        )),
        "historical cancelled run1 must not re-emit workflow-run-updated"
    );
}
