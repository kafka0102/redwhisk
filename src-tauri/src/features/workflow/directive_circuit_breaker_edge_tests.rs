use rusqlite::params;

use super::directive_and_circuit_breaker_tests::{dispatch_dir, setup_two_member_env};
use super::engine::runtime_test_fixtures::make_node;
use super::service::save_workflow_definition_in_connection;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::issue::child_issue_service::create_child_issue_record;
use crate::types::issue::CreateChildIssueInput;
use crate::types::workflow::{SaveWorkflowDefinitionInput, WorkflowNodeType};
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction, WorkflowRunNodeStatus, WorkflowRunStatus,
    WorkflowWorkspaceMode,
};

#[test]
fn waiting_children_and_missing_active_node_trip_circuit_breaker_and_recover_via_gate() {
    let (env, m1, m2, _) = setup_two_member_env(true, 1, |m| {
        vec![make_node(
            "c1",
            "Child",
            WorkflowNodeType::Interactive,
            Some(m),
        )]
    });
    let parent_wf = save_workflow_definition_in_connection(
        &env.conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "Parent Barrier Flow".to_string(),
            default_team_id: env.team_id,
            template_key: None,
            nodes: vec![
                make_node("n1", "Children", WorkflowNodeType::ChildIssues, None),
                make_node("n2", "Approve", WorkflowNodeType::Approval, Some(m1)),
            ],
        },
    )
    .expect("save parent wf");

    create_child_issue_record(
        &env.conn,
        CreateChildIssueInput {
            project_id: 1,
            parent_issue_id: 10,
            title: "Child task".to_string(),
            description: String::new(),
            stage: 0,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect("create child");

    let mut start_in = env.start_input(10, WorkflowWorkspaceMode::CurrentBranch);
    start_in.workflow_id = Some(parent_wf.id);
    let run = env
        .svc()
        .start_workflow_run(start_in)
        .expect("start parent")
        .run;
    assert_eq!(
        WorkflowRunRepository::new(&env.conn)
            .get_run_detail(run.id)
            .unwrap()
            .unwrap()
            .nodes[0]
            .status,
        WorkflowRunNodeStatus::WaitingChildren
    );

    dispatch_dir(&env, run.id, Some(m1), None, "Round 1").unwrap();
    let trip_err = dispatch_dir(
        &env,
        run.id,
        Some(m2),
        Some(m1),
        "Trips on waiting_children",
    )
    .expect_err("round 2 must trip circuit breaker");
    assert_eq!(
        trip_err.reason.as_deref(),
        Some("directiveCircuitBreakerTripped")
    );

    let after_trip = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert_eq!(after_trip.run.status, WorkflowRunStatus::WaitingApproval);
    assert_eq!(
        after_trip.nodes[0].status,
        WorkflowRunNodeStatus::WaitingApproval
    );
    assert_eq!(
        after_trip.nodes[0].waiting_reason.as_deref(),
        Some("directive_circuit_breaker")
    );

    let recovered = env
        .svc()
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.id,
            action: HumanGateAction::Approve,
            node_id: Some("n1".to_string()),
            target_node_id: None,
            reason: Some("Resume after breaker".to_string()),
        })
        .expect("decide_workflow_gate must recover waiting_children breaker park");
    assert_eq!(recovered.run.active_node_id.as_deref(), Some("n2"));

    // active_node_id == None falls back to first unfinished node (n2) and recovers via gate
    env.conn
        .execute(
            "UPDATE workflow_runs SET active_node_id = NULL, directive_rounds_used = 1 WHERE id = ?1",
            params![run.id],
        )
        .unwrap();
    let fallback_err = dispatch_dir(
        &env,
        run.id,
        Some(m1),
        Some(m2),
        "Trips without active_node_id",
    )
    .expect_err("must trip when active_node_id is None");
    assert_eq!(
        fallback_err.reason.as_deref(),
        Some("directiveCircuitBreakerTripped")
    );
    let fallback_detail = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert_eq!(fallback_detail.run.active_node_id.as_deref(), Some("n2"));
    assert_eq!(
        fallback_detail.nodes[1].waiting_reason.as_deref(),
        Some("directive_circuit_breaker")
    );
    let final_detail = env
        .svc()
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.id,
            action: HumanGateAction::Approve,
            node_id: Some("n2".to_string()),
            target_node_id: None,
            reason: None,
        })
        .expect("decide_workflow_gate must recover fallback park");
    assert_eq!(final_detail.run.status, WorkflowRunStatus::Completed);
}

#[test]
fn circuit_breaker_refuses_waiting_approval_when_no_unfinished_node_exists() {
    let (env, m1, m2, _) = setup_two_member_env(true, 1, |m| {
        vec![make_node(
            "n1",
            "Approve",
            WorkflowNodeType::Approval,
            Some(m),
        )]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'running', active_node_id = NULL, directive_rounds_used = 1 WHERE id = ?1",
            params![run.id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded' WHERE run_id = ?1",
            params![run.id],
        )
        .unwrap();

    let err = dispatch_dir(&env, run.id, Some(m1), Some(m2), "No parkable node")
        .expect_err("must not park run with zero parkable nodes");
    assert_eq!(err.reason.as_deref(), Some("workflowInvalidRunState"));
    let detail = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert_ne!(detail.run.status, WorkflowRunStatus::WaitingApproval);
}

#[test]
fn circuit_breaker_skips_completed_active_node_and_parks_next_unfinished_node() {
    let (env, m1, m2, _) = setup_two_member_env(true, 1, |m| {
        vec![
            make_node("n1", "First", WorkflowNodeType::Interactive, Some(m)),
            make_node("n2", "Second", WorkflowNodeType::Approval, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded' WHERE run_id = ?1 AND node_id = 'n1'",
            params![run.id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_runs SET active_node_id = 'n1', directive_rounds_used = 1 WHERE id = ?1",
            params![run.id],
        )
        .unwrap();

    let err = dispatch_dir(
        &env,
        run.id,
        Some(m1),
        Some(m2),
        "Active node already succeeded",
    )
    .expect_err("must trip and fall back to unfinished n2");
    assert_eq!(
        err.reason.as_deref(),
        Some("directiveCircuitBreakerTripped")
    );
    let detail = WorkflowRunRepository::new(&env.conn)
        .get_run_detail(run.id)
        .unwrap()
        .unwrap();
    assert_eq!(detail.run.active_node_id.as_deref(), Some("n2"));
    assert_eq!(detail.nodes[0].status, WorkflowRunNodeStatus::Succeeded);
    assert_eq!(
        detail.nodes[1].status,
        WorkflowRunNodeStatus::WaitingApproval
    );
}
