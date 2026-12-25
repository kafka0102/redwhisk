use serde_json::json;

use super::directive_and_circuit_breaker_tests::{dispatch_dir, setup_two_member_env};
use super::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use super::eval_commands::{
    apply_run_eval_recommendation_in_connection, generate_retro_report_in_connection,
    get_workflow_run_telemetry_and_eval_in_connection,
};
use super::gate_mcp::socket::workflow_gate_socket_path;
use super::t10_e2e_fixtures::{
    assert_multica_reqs, assert_retro_7d_clean_and_redacted, call_directive_mcp,
    complete_child_and_sync, dispatch_via_socket, drain_with_secrets,
    exercise_multica_redline_client, mk_child_issue, multica_source_input, query_wf_text,
    run_count, save_sub_and_barrier_wf, seed_parent_multica_link, seed_retro_logs_and_telemetry,
};
use super::t10_e2e_http_mock::{child_parent_e2e_router, multica_e2e_router};
use super::telemetry::retro_aggregator::build_deep_dive_prompt;
use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::db::project_issue_source_multi_repository::ProjectIssueSourceMultiRepository;
use crate::db::workflow_node_codec::decode_workflow_nodes;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::issue::github_issue_mirror::ForgeIssueError;
use crate::features::issue::multica::redlines::{validate_assignee_type, PROGRESS_CARD_HEADER};
use crate::features::project::issue_source_multi_commands::{
    create_multica_issue_source_in_data_dir, sync_project_issue_source_in_data_dir,
};
use crate::secret_store::InMemorySecretStore;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_directive::{DecideWorkflowPlanRevisionInput, PlanRevisionStatus};
use crate::types::workflow_eval::{
    ApplyRunEvalRecommendationInput, GenerateRetroReportInput, RunEvalRecommendationKind,
};
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction, ListWorkflowRunsInput, WorkflowRunEventType,
    WorkflowRunNodeStatus, WorkflowRunStatus, WorkflowWorkspaceMode,
};

#[test]
fn e2e_multica_source_cursor_sync_outbox_progress_card_and_four_redlines() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid)),
            make_node("n1", "Verify", WorkflowNodeType::Interactive, Some(mid)),
        ]
    });
    let (secrets, router) = (InMemorySecretStore::new(), multica_e2e_router());
    let src = create_multica_issue_source_in_data_dir(
        &env.data_dir,
        &secrets,
        multica_source_input(router.base_url.clone()),
    )
    .unwrap();
    assert!(src.has_pat);
    let sync_out =
        sync_project_issue_source_in_data_dir(&env.data_dir, &secrets, 1, src.id).unwrap();
    assert_eq!(sync_out.sync_cursor.as_deref(), Some("cur-3"));
    let stored = ProjectIssueSourceMultiRepository::new(&env.conn)
        .find_by_id(src.id)
        .unwrap()
        .unwrap();
    let link = IssueLinkRepository::new(&env.conn)
        .find_by_external_id(1, "multica", &stored.record.tracker_instance, "uuid-12")
        .unwrap()
        .unwrap();

    let run = env
        .svc()
        .start_workflow_run(env.start_input(link.issue_id, WorkflowWorkspaceMode::CurrentBranch))
        .unwrap();
    assert!(drain_with_secrets(&env.conn, &secrets) >= 1);
    env.svc()
        .complete_interactive_node(run.run.id, "n0", Some("plan @bob done".into()))
        .unwrap();
    assert!(drain_with_secrets(&env.conn, &secrets) >= 1);

    assert_eq!(
        validate_assignee_type(Some("agent")),
        Err(ForgeIssueError::Forbidden)
    );
    exercise_multica_redline_client(&router.base_url);
    assert_multica_reqs(&router.captured(), PROGRESS_CARD_HEADER);
}

#[test]
fn e2e_subworkflow_child_issues_two_stage_barrier_and_outbox_set_parent() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "c0",
            "ChildStep",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let parent_wf_id = save_sub_and_barrier_wf(&env);
    let (secrets, router) = (InMemorySecretStore::new(), child_parent_e2e_router());
    env.insert_issue(100, "Parent Epic");
    seed_parent_multica_link(&env.conn, &secrets, &router.base_url, 100);
    let (c1, c2, c3) = (
        mk_child_issue(&env.conn, 100, "Stage0-A", 0),
        mk_child_issue(&env.conn, 100, "Stage0-B", 0),
        mk_child_issue(&env.conn, 100, "Stage1-A", 1),
    );
    assert!(IssueOutboxRepository::new(&env.conn)
        .list_for_issue(c1)
        .unwrap()
        .iter()
        .any(|i| i.op == "set_parent"));
    assert!(drain_with_secrets(&env.conn, &secrets) >= 6);
    assert!(router
        .captured()
        .iter()
        .any(|(l, b)| l.starts_with("PUT /api/issues/71")
            && b.contains("\"parent_issue_id\":\"uuid-parent\"")));

    let mut start_in = env.start_input(100, WorkflowWorkspaceMode::CurrentBranch);
    start_in.workflow_id = Some(parent_wf_id);
    let parent_run = env.svc().start_workflow_run(start_in).unwrap();
    let sub_run = env
        .svc()
        .list_workflow_runs(ListWorkflowRunsInput {
            issue_id: Some(100),
            ..Default::default()
        })
        .unwrap()
        .runs
        .into_iter()
        .find(|d| d.run.parent_run_id == Some(parent_run.run.id))
        .unwrap();
    env.svc()
        .complete_interactive_node(sub_run.run.id, "c0", Some("sub ok".into()))
        .unwrap();

    let after_sub = env.svc().get_workflow_run(parent_run.run.id).unwrap();
    assert_eq!(
        (after_sub.nodes[0].status, after_sub.nodes[1].status),
        (
            WorkflowRunNodeStatus::Succeeded,
            WorkflowRunNodeStatus::WaitingChildren
        )
    );
    assert_eq!(
        (
            run_count(&env, c1),
            run_count(&env, c2),
            run_count(&env, c3)
        ),
        (1, 1, 0)
    );

    complete_child_and_sync(&env, c1);
    complete_child_and_sync(&env, c2);
    assert_eq!(run_count(&env, c3), 1);
    complete_child_and_sync(&env, c3);
    let final_parent = env.svc().get_workflow_run(parent_run.run.id).unwrap();
    assert_eq!(
        (final_parent.run.status, final_parent.nodes[1].status),
        (
            WorkflowRunStatus::Completed,
            WorkflowRunNodeStatus::Succeeded
        )
    );
}

#[test]
fn e2e_directive_socket_plan_revision_approval_and_circuit_breaker() {
    let (env, m1, m2, _) = setup_two_member_env(true, 6, |m| {
        vec![
            make_node("n1", "Gate", WorkflowNodeType::Approval, Some(m)),
            make_node("n2", "Implement", WorkflowNodeType::Interactive, Some(m)),
        ]
    });
    let (_sock, sock_path) = (
        env.bind_gate_socket(),
        workflow_gate_socket_path(&env.data_dir),
    );
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;

    assert!(
        !call_directive_mcp(
            &sock_path,
            run.id,
            m1,
            "propose_plan_revision",
            json!({"reason": "skip", "operations": [{"kind": "skip_node", "nodeId": "n1"}]})
        )
        .accepted
    );
    let prop = call_directive_mcp(
        &sock_path,
        run.id,
        m1,
        "propose_plan_revision",
        json!({
            "reason": "rebind n2 and insert review",
            "operations": [{"kind": "rebind_member", "nodeId": "n2", "teamMemberId": m2}, {"kind": "insert_node", "afterNodeId": "n2", "node": make_node("n3", "Review", WorkflowNodeType::Interactive, Some(m2))}]
        }),
    );
    let approved = env
        .svc()
        .decide_workflow_plan_revision(DecideWorkflowPlanRevisionInput {
            revision_id: prop.data.unwrap()["revisionId"].as_i64().unwrap(),
            approve: true,
            reason: Some("LGTM".into()),
        })
        .unwrap();
    assert_eq!(
        (
            approved.revision.status,
            approved.run.run.revision,
            approved.run.nodes.len(),
            approved.run.nodes[1].team_member_id
        ),
        (PlanRevisionStatus::Applied, 2, 3, Some(m2))
    );

    for (from_m, to_m, prompt) in [(m1, m2, "p1"), (m2, m1, "p2"), (m1, m2, "p3")] {
        assert!(dispatch_via_socket(&env, run.id, from_m, to_m, prompt).accepted);
    }
    assert_eq!(
        dispatch_dir(&env, run.id, Some(m1), Some(m2), "p4 trips breaker")
            .unwrap_err()
            .reason
            .as_deref(),
        Some("directiveCircuitBreakerTripped")
    );
    assert_eq!(
        env.svc().get_workflow_run(run.id).unwrap().nodes[0]
            .waiting_reason
            .as_deref(),
        Some("directive_circuit_breaker")
    );
    assert!(WorkflowRunRepository::new(&env.conn)
        .list_events(run.id, None, None)
        .unwrap()
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::CircuitBreakerTripped));

    let resumed = env
        .svc()
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: run.id,
            action: HumanGateAction::Approve,
            node_id: Some("n1".into()),
            target_node_id: None,
            reason: Some("resume".into()),
        })
        .unwrap();
    assert_eq!(
        (resumed.run.status, resumed.run.active_node_id.as_deref()),
        (WorkflowRunStatus::Running, Some("n2"))
    );
}

#[test]
fn e2e_run_eval_apply_without_mutating_snapshot_and_retro_clean_skip_7d_redacted() {
    let env = setup_env_with_nodes(|mid| {
        let mut n0 = make_node("n0", "Gate", WorkflowNodeType::Approval, Some(mid));
        n0.max_reworks = 0;
        vec![n0]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    let snapshot_before = query_wf_text(
        &env,
        "SELECT snapshot_json FROM workflow_runs WHERE id = ?1",
        run.id,
    );
    seed_retro_logs_and_telemetry(&env.conn, &env.data_dir, run.id, env.member_id);
    env.svc()
        .cancel_workflow_run(run.id, Some("stop for eval".into()))
        .unwrap();

    let eval = get_workflow_run_telemetry_and_eval_in_connection(&env.conn, run.id)
        .unwrap()
        .eval
        .expect("RunEval");
    assert_eq!(eval.dimensions.len(), 5);
    let rec = eval
        .recommendations
        .iter()
        .find(|r| r.kind == RunEvalRecommendationKind::IncreaseMaxReworks)
        .unwrap();
    let applied = apply_run_eval_recommendation_in_connection(
        &env.conn,
        ApplyRunEvalRecommendationInput {
            eval_id: eval.id,
            recommendation_id: rec.id.clone(),
            anchor_id: None,
            instruction_text: None,
        },
    )
    .unwrap();
    assert!(applied
        .recommendations
        .iter()
        .any(|r| r.id == rec.id && r.applied));
    let tpl_nodes_json = query_wf_text(
        &env,
        "SELECT nodes_json FROM workflow_definitions WHERE id = ?1",
        env.workflow_id,
    );
    assert_eq!(
        decode_workflow_nodes(&tpl_nodes_json).unwrap()[0].max_reworks,
        2
    );
    assert_eq!(
        query_wf_text(
            &env,
            "SELECT snapshot_json FROM workflow_runs WHERE id = ?1",
            run.id
        ),
        snapshot_before
    );

    let retro = generate_retro_report_in_connection(
        &env.conn,
        GenerateRetroReportInput {
            project_id: 1,
            workflow_definition_id: Some(env.workflow_id),
            run_id: Some(run.id),
        },
    )
    .unwrap();
    let prompt = build_deep_dive_prompt(&retro);
    assert_retro_7d_clean_and_redacted(&retro, &prompt);
}
