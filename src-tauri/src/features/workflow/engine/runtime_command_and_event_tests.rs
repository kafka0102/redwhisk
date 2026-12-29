use super::runtime_events::RecordedWorkflowEvent;
use super::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::types::errors::CommandErrorCode;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction, ListWorkflowRunEventsInput, ListWorkflowRunsInput,
    PromoteSessionToWorkflowInput, WorkflowRunEventType, WorkflowRunNodeStatus,
    WorkflowWorkspaceMode,
};

#[test]
fn workflow_events_preserve_order_and_sanitize_paths_and_tokens() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid)),
            make_node("n1", "Approve", WorkflowNodeType::Approval, None),
        ]
    });
    let svc = env.svc();
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let _ = env.runtime.take_recorded_events();

    svc.complete_interactive_node(
        run.run.id,
        "n0",
        Some("Read /Users/alice/secret/main.rs with sk-1234567890abcdef".to_string()),
    )
    .expect("complete interactive with sensitive summary");

    let recorded = env.runtime.take_recorded_events();
    let progress_pos = recorded
        .iter()
        .position(|e| {
            matches!(
                e,
                RecordedWorkflowEvent::Progress(p)
                    if p.event_type == WorkflowRunEventType::NodeSucceeded
            )
        })
        .expect("node_succeeded progress event");
    let node_pos = recorded
        .iter()
        .rposition(|e| matches!(e, RecordedWorkflowEvent::NodeUpdated(_)))
        .expect("node updated event");
    let run_pos = recorded
        .iter()
        .rposition(|e| matches!(e, RecordedWorkflowEvent::RunUpdated(_)))
        .expect("run updated event");
    assert!(progress_pos < node_pos && node_pos < run_pos);

    if let RecordedWorkflowEvent::Progress(p) = &recorded[progress_pos] {
        let serialized = p.payload.to_string();
        assert!(!serialized.contains("/Users/alice"));
        assert!(!serialized.contains("sk-1234567890abcdef"));
        assert!(serialized.contains("[REDACTED_PATH]"));
        assert!(serialized.contains("[REDACTED_SECRET]"));
    }
}

#[test]
fn start_workflow_run_rejects_duplicate_active_run_and_missing_issue() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let svc = env.svc();
    let _ = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);

    let err = svc
        .start_workflow_run(env.start_input(10, WorkflowWorkspaceMode::CurrentBranch))
        .expect_err("start_workflow_run must reject second active run on same issue");
    assert_eq!(err.code, CommandErrorCode::AgentSessionAlreadyExists);
    assert_eq!(err.reason.as_deref(), Some("workflowActiveRunExists"));

    let missing_err = svc
        .start_workflow_run(env.start_input(999_999, WorkflowWorkspaceMode::CurrentBranch))
        .expect_err("start_workflow_run must reject missing issue");
    assert_eq!(missing_err.code, CommandErrorCode::IssueNotFound);
    assert_eq!(missing_err.reason.as_deref(), Some("issueNotFound"));
}

#[test]
fn list_workflow_runs_rejects_unknown_project() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let err = env
        .svc()
        .list_workflow_runs(ListWorkflowRunsInput {
            project_id: Some(999_999),
            issue_id: None,
            statuses: None,
        })
        .expect_err("list_workflow_runs must fail for unknown project");
    assert_eq!(err.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn get_workflow_run_rejects_missing_run_id() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let err = env
        .svc()
        .get_workflow_run(999_999)
        .expect_err("get_workflow_run must fail for unknown run id");
    assert_eq!(err.reason.as_deref(), Some("workflowRunNotFound"));
}

#[test]
fn list_workflow_run_events_rejects_negative_limit_and_missing_run() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let err = env
        .svc()
        .list_workflow_run_events(ListWorkflowRunEventsInput {
            run_id: 1,
            after_seq: None,
            limit: Some(-1),
        })
        .expect_err("list_workflow_run_events must reject negative limit");
    assert_eq!(err.reason.as_deref(), Some("workflowEventsLimitInvalid"));

    let missing_err = env
        .svc()
        .list_workflow_run_events(ListWorkflowRunEventsInput {
            run_id: 999_999,
            after_seq: None,
            limit: Some(10),
        })
        .expect_err("list_workflow_run_events must reject missing run");
    assert_eq!(missing_err.reason.as_deref(), Some("workflowRunNotFound"));
}

#[test]
fn complete_workflow_interactive_node_rejects_non_interactive_and_empty_node_id() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Implement",
            WorkflowNodeType::Agent,
            Some(mid),
        )]
    });
    let svc = env.svc();
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);

    let err = svc
        .complete_interactive_node(run.run.id, "n0", None)
        .expect_err("complete_workflow_interactive_node must reject non-interactive agent node");
    assert_eq!(err.reason.as_deref(), Some("workflowNodeNotInteractive"));

    let blank_err = svc
        .complete_interactive_node(run.run.id, "  ", None)
        .expect_err("complete_workflow_interactive_node must reject blank node id");
    assert_eq!(blank_err.reason.as_deref(), Some("workflowNodeIdInvalid"));
}

#[test]
fn decide_workflow_gate_rejects_non_rerunnable_root_approval_and_unparked_node() {
    let env = setup_env_with_nodes(|_| {
        vec![make_node(
            "a0",
            "Root Gate",
            WorkflowNodeType::Approval,
            None,
        )]
    });
    let svc = env.svc();
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);

    let err = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::Rerun,
            node_id: Some("a0".to_string()),
            target_node_id: None,
            reason: None,
        })
        .expect_err("decide_workflow_gate must reject rerunning root approval node");
    assert_eq!(err.reason.as_deref(), Some("workflowNodeNotRerunnable"));

    let self_rejected = svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.run.id,
            action: HumanGateAction::RejectTo,
            node_id: None,
            target_node_id: Some("a0".to_string()),
            reason: None,
        })
        .expect("decide_workflow_gate must allow rejecting parked node to self");
    assert_eq!(self_rejected.run.active_node_id.as_deref(), Some("a0"));
    assert_eq!(
        self_rejected.nodes[0].status,
        WorkflowRunNodeStatus::WaitingApproval
    );
    assert_eq!(self_rejected.nodes[0].attempt, 2);

    let unparked_env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid)),
            make_node("a1", "Gate", WorkflowNodeType::Approval, None),
        ]
    });
    let unparked_svc = unparked_env.svc();
    let active_run = unparked_env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let running_err = unparked_svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: active_run.run.id,
            action: HumanGateAction::Approve,
            node_id: Some("n0".to_string()),
            target_node_id: None,
            reason: None,
        })
        .expect_err("decide_workflow_gate must reject running run");
    assert_eq!(
        running_err.reason.as_deref(),
        Some("workflowInvalidRunState")
    );

    unparked_svc
        .complete_interactive_node(active_run.run.id, "n0", None)
        .unwrap();
    let unparked_node_err = unparked_svc
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: active_run.run.id,
            action: HumanGateAction::Approve,
            node_id: Some("n0".to_string()),
            target_node_id: None,
            reason: None,
        })
        .expect_err("decide_workflow_gate must reject unparked succeeded node");
    assert_eq!(
        unparked_node_err.reason.as_deref(),
        Some("workflowGateNotPending")
    );
}

#[test]
fn cancel_workflow_run_rejects_already_terminal_run() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let svc = env.svc();
    let run = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    svc.cancel_workflow_run(run.run.id, Some("stop".to_string()))
        .unwrap();

    let err = svc
        .cancel_workflow_run(run.run.id, Some("stop again".to_string()))
        .expect_err("cancel_workflow_run must reject already terminal run");
    assert_eq!(err.reason.as_deref(), Some("workflowRunAlreadyTerminal"));
}

#[test]
fn promote_session_to_workflow_rejects_missing_session_and_empty_issue_title() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let svc = env.svc();

    let missing_err = svc
        .promote_session_to_workflow(PromoteSessionToWorkflowInput {
            project_id: 1,
            source_session_id: 999_999,
            workflow_id: Some(env.workflow_id),
            team_id: Some(env.team_id),
            overrides: Vec::new(),
            skipped_node_ids: Vec::new(),
            target_issue_id: None,
            new_issue_title: Some("Title".to_string()),
            new_issue_description: None,
            source_context_summary: None,
            workspace_mode: None,
            target_branch: None,
            worktree_setup_command: None,
        })
        .expect_err("promote_session_to_workflow must reject missing session");
    assert_eq!(missing_err.reason.as_deref(), Some("sessionNotFound"));

    env.conn
        .execute(
            "INSERT INTO agent_sessions (id, project_id, issue_id, number, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, workspace_mode, session_kind, last_active_at, started_at, del)
             VALUES (300, 1, NULL, 10, 1, 'running', 'none', ?1, 'claude', 'hi', '/tmp/s300.log', 'current_branch', 'standalone', 1, 1, 0)",
            rusqlite::params![env.repo_dir.to_string_lossy().to_string()],
        )
        .unwrap();
    let title_err = svc
        .promote_session_to_workflow(PromoteSessionToWorkflowInput {
            project_id: 1,
            source_session_id: 300,
            workflow_id: Some(env.workflow_id),
            team_id: Some(env.team_id),
            overrides: Vec::new(),
            skipped_node_ids: Vec::new(),
            target_issue_id: None,
            new_issue_title: Some("   ".to_string()),
            new_issue_description: None,
            source_context_summary: None,
            workspace_mode: None,
            target_branch: None,
            worktree_setup_command: None,
        })
        .expect_err(
            "promote_session_to_workflow must reject blank title when creating local issue",
        );
    assert_eq!(
        title_err.reason.as_deref(),
        Some("workflowPromoteIssueTitleRequired")
    );
}
