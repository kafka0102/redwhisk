use super::directive_and_circuit_breaker_tests::setup_two_member_env;
use super::engine::runtime_test_fixtures::{make_node, TestRuntimeEnv};
use super::gate_mcp::protocol::{
    GateMcpMode, GateSubmissionOutcome, COMPLETE_DIRECTIVE_TOOL_NAME, CREATE_CHILD_ISSUE_TOOL_NAME,
    DISPATCH_MEMBER_DIRECTIVE_TOOL_NAME, GET_RUN_STATUS_TOOL_NAME, PROPOSE_PLAN_REVISION_TOOL_NAME,
};
use super::gate_mcp::socket::{
    DirectiveCompleteArgs, DirectiveCreateChildIssueArgs, DirectiveDispatchMemberArgs,
    DirectiveProposePlanRevisionArgs, GateSocketAction, GateSocketRequest,
};
use crate::agent::broadcaster_lifecycle::AgentTurnLifecycleEvent;
use crate::db::issue_repository::IssueRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_directive::PlanRevisionOperation;
use crate::types::workflow_run::{WorkflowRunEventType, WorkflowWorkspaceMode};

fn call_dir_socket(
    env: &TestRuntimeEnv,
    run_id: i64,
    member_id: Option<i64>,
    action: GateSocketAction,
) -> GateSubmissionOutcome {
    env.svc().handle_gate_socket_request(GateSocketRequest {
        token: "test-gate-token".to_string(),
        mode: GateMcpMode::Directive,
        run_id,
        node_id: "directive".to_string(),
        attempt: 1,
        member_id,
        action,
    })
}

#[test]
fn directive_socket_executes_controlled_tools_and_records_completion() {
    let (env, m1, m2, m3) = setup_two_member_env(true, 10, |m| {
        vec![
            make_node("n1", "Approve", WorkflowNodeType::Approval, Some(m)),
            make_node("n2", "Next", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;

    let status_out = call_dir_socket(&env, run.id, Some(m1), GateSocketAction::GetRunStatus);
    assert!(status_out.accepted, "{status_out:?}");
    let status_data = status_out.data.expect("status data");
    assert_eq!(status_data["runId"], run.id);
    assert_eq!(status_data["nodes"].as_array().unwrap().len(), 2);
    assert_eq!(status_data["members"][0]["isLeader"], true);
    assert_eq!(status_data["members"][1]["isLeader"], false);

    let child_out = call_dir_socket(
        &env,
        run.id,
        Some(m1),
        GateSocketAction::CreateChildIssue(DirectiveCreateChildIssueArgs {
            title: "Follow-up task".to_string(),
            description: Some("Split work".to_string()),
            stage: Some(1),
            label_ids: vec![],
        }),
    );
    assert!(child_out.accepted, "{child_out:?}");
    let children = IssueRepository::list_children_by_parent_id(&env.conn, 1, run.issue_id).unwrap();
    assert_eq!(children.len(), 1);
    assert_eq!(children[0].stage, 1);

    let bad_rev = call_dir_socket(
        &env,
        run.id,
        Some(m1),
        GateSocketAction::ProposePlanRevision(DirectiveProposePlanRevisionArgs {
            reason: "Try skip waiting node".to_string(),
            operations: vec![PlanRevisionOperation::SkipNode {
                node_id: "n1".to_string(),
                skip_reason: None,
            }],
        }),
    );
    assert!(!bad_rev.accepted, "must reject non-pending node");

    let good_rev = call_dir_socket(
        &env,
        run.id,
        Some(m1),
        GateSocketAction::ProposePlanRevision(DirectiveProposePlanRevisionArgs {
            reason: "Rebind pending n2".to_string(),
            operations: vec![PlanRevisionOperation::RebindMember {
                node_id: "n2".to_string(),
                team_member_id: m2,
            }],
        }),
    );
    assert!(good_rev.accepted, "{good_rev:?}");

    // Leader dispatches by ID -> origin = "leader"
    let dispatch_out = call_dir_socket(
        &env,
        run.id,
        Some(m1),
        GateSocketAction::DispatchMemberDirective(DirectiveDispatchMemberArgs {
            target_member_id: Some(m2),
            target_member_name: None,
            prompt: "Verify n2".to_string(),
        }),
    );
    assert!(dispatch_out.accepted, "{dispatch_out:?}");
    let d1_data = dispatch_out.data.unwrap();
    assert_eq!(d1_data["origin"], "leader");
    let directive_session_id = d1_data["sessionId"].as_i64().unwrap();

    // Non-leader dispatches by abbr -> origin = "member"
    let member_dispatch = call_dir_socket(
        &env,
        run.id,
        Some(m2),
        GateSocketAction::DispatchMemberDirective(DirectiveDispatchMemberArgs {
            target_member_id: None,
            target_member_name: Some("ts".to_string()),
            prompt: "Check tests".to_string(),
        }),
    );
    assert!(member_dispatch.accepted, "{member_dispatch:?}");
    assert_eq!(member_dispatch.data.unwrap()["origin"], "member");
    let _ = m3;

    // TurnCompleted fallback records directive_completed when complete_directive was not yet called
    env.svc()
        .handle_agent_turn_lifecycle(&AgentTurnLifecycleEvent::TurnCompleted {
            project_id: 1,
            session_id: directive_session_id,
            turn_id: Some("t1".to_string()),
        });

    let complete_out = call_dir_socket(
        &env,
        run.id,
        Some(m1),
        GateSocketAction::CompleteDirective(DirectiveCompleteArgs {
            summary: "Completed review with bearer secret_token_xyz_123456".to_string(),
            artifacts: vec!["review.md".to_string()],
        }),
    );
    assert!(complete_out.accepted, "{complete_out:?}");
    let events = WorkflowRunRepository::new(&env.conn)
        .list_events(run.id, None, None)
        .unwrap();
    let completed = events
        .iter()
        .rev()
        .find(|e| e.event_type == WorkflowRunEventType::DirectiveCompleted)
        .expect("directive_completed event");
    assert!(!completed
        .payload
        .to_string()
        .contains("secret_token_xyz_123456"));
    let _ = (
        GET_RUN_STATUS_TOOL_NAME,
        CREATE_CHILD_ISSUE_TOOL_NAME,
        PROPOSE_PLAN_REVISION_TOOL_NAME,
        DISPATCH_MEMBER_DIRECTIVE_TOOL_NAME,
        COMPLETE_DIRECTIVE_TOOL_NAME,
    );
}

#[test]
fn directive_socket_isolates_disabled_leader_name_lookup_and_child_defaults() {
    let (env, m1, m2, _) = setup_two_member_env(false, 10, |m| {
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

    // enable_leader == false must report isLeader == false even when leader_member_id == Some(m1)
    let status_out = call_dir_socket(&env, run.id, Some(m1), GateSocketAction::GetRunStatus);
    assert!(status_out.accepted, "{status_out:?}");
    let members = status_out.data.unwrap()["members"]
        .as_array()
        .unwrap()
        .clone();
    assert_eq!(members[0]["isLeader"], false);

    // Match by member.name (not abbr) and verify origin == "member" when enable_leader == false
    let by_name = call_dir_socket(
        &env,
        run.id,
        Some(m1),
        GateSocketAction::DispatchMemberDirective(DirectiveDispatchMemberArgs {
            target_member_id: None,
            target_member_name: Some("reviewer".to_string()),
            prompt: "Review by full name".to_string(),
        }),
    );
    assert!(by_name.accepted, "{by_name:?}");
    let by_name_data = by_name.data.unwrap();
    assert_eq!(by_name_data["targetMemberId"], m2);
    assert_eq!(by_name_data["origin"], "member");

    // Unknown targetMemberName must fail with workflowDirectiveTargetNotFound
    let unknown_name = call_dir_socket(
        &env,
        run.id,
        Some(m1),
        GateSocketAction::DispatchMemberDirective(DirectiveDispatchMemberArgs {
            target_member_id: None,
            target_member_name: Some("ghost-member".to_string()),
            prompt: "Should fail".to_string(),
        }),
    );
    assert!(!unknown_name.accepted);
    assert_eq!(
        unknown_name.error_code.as_deref(),
        Some("workflowDirectiveTargetNotFound")
    );

    // Omitting stage and description defaults to stage = 0 and empty description
    let child_out = call_dir_socket(
        &env,
        run.id,
        Some(m1),
        GateSocketAction::CreateChildIssue(DirectiveCreateChildIssueArgs {
            title: "Default child".to_string(),
            description: None,
            stage: None,
            label_ids: vec![],
        }),
    );
    assert!(child_out.accepted, "{child_out:?}");
    let children = IssueRepository::list_children_by_parent_id(&env.conn, 1, run.issue_id).unwrap();
    assert_eq!(children.len(), 1);
    assert_eq!(children[0].stage, 0);
    assert_eq!(children[0].description, "");
}
