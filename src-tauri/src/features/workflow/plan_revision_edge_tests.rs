use super::engine::runtime_test_fixtures::make_node;
use super::plan_revision_service_tests::{extra_node, setup_plan_env};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_directive::{DecideWorkflowPlanRevisionInput, PlanRevisionOperation};
use crate::types::workflow_run::WorkflowWorkspaceMode;

#[test]
fn decide_plan_revision_rejects_stale_base_revision_and_already_running_node() {
    let (env, m1, m2) = setup_plan_env(|m| {
        vec![
            make_node("n1", "Gate", WorkflowNodeType::Approval, Some(m)),
            make_node("n2", "Second", WorkflowNodeType::Interactive, Some(m)),
            make_node("n3", "Third", WorkflowNodeType::Interactive, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;

    let rev_a = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Plan A".to_string(),
            vec![PlanRevisionOperation::RebindMember {
                node_id: "n2".to_string(),
                team_member_id: m2,
            }],
        )
        .unwrap();
    let rev_b = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Plan B".to_string(),
            vec![PlanRevisionOperation::RebindMember {
                node_id: "n3".to_string(),
                team_member_id: m2,
            }],
        )
        .unwrap();

    env.svc()
        .decide_workflow_plan_revision(DecideWorkflowPlanRevisionInput {
            revision_id: rev_a.id,
            approve: true,
            reason: None,
        })
        .expect("rev A applies");

    let stale_err = env
        .svc()
        .decide_workflow_plan_revision(DecideWorkflowPlanRevisionInput {
            revision_id: rev_b.id,
            approve: true,
            reason: None,
        })
        .expect_err("stale revision must fail");
    assert_eq!(stale_err.reason.as_deref(), Some("planRevisionStale"));

    let rev_c = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Plan C on n2".to_string(),
            vec![PlanRevisionOperation::SkipNode {
                node_id: "n2".to_string(),
                skip_reason: None,
            }],
        )
        .unwrap();
    env.svc()
        .decide_workflow_gate(crate::types::workflow_run::DecideWorkflowGateInput {
            run_id: run.id,
            action: crate::types::workflow_run::HumanGateAction::Approve,
            node_id: Some("n1".to_string()),
            target_node_id: None,
            reason: None,
        })
        .unwrap();

    let started_err = env
        .svc()
        .decide_workflow_plan_revision(DecideWorkflowPlanRevisionInput {
            revision_id: rev_c.id,
            approve: true,
            reason: None,
        })
        .expect_err("cannot apply revision to node that already started running");
    assert_eq!(
        started_err.reason.as_deref(),
        Some("planRevisionNodeNotPending")
    );

    let not_found_err = env
        .svc()
        .decide_workflow_plan_revision(DecideWorkflowPlanRevisionInput {
            revision_id: 999_999,
            approve: true,
            reason: None,
        })
        .expect_err("unknown revision must fail");
    assert_eq!(
        not_found_err.reason.as_deref(),
        Some("planRevisionNotFound")
    );

    let missing_run_err = env
        .svc()
        .list_workflow_plan_revisions(999_999)
        .expect_err("unknown run must fail");
    assert_eq!(
        missing_run_err.reason.as_deref(),
        Some("workflowRunNotFound")
    );
}

#[test]
fn propose_plan_revision_validates_inserted_node_constraints() {
    let (env, m1, m2) = setup_plan_env(|m| {
        vec![
            make_node("n1", "Gate", WorkflowNodeType::Approval, Some(m)),
            make_node("n2", "Pending", WorkflowNodeType::Interactive, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;

    let dup_err = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Dup id".to_string(),
            vec![PlanRevisionOperation::InsertNode {
                after_node_id: Some("n2".to_string()),
                node: extra_node("n2", "Dup", m2),
            }],
        )
        .expect_err("duplicate node id must fail");
    assert_eq!(dup_err.reason.as_deref(), Some("workflowNodeIdInvalid"));

    let mut script_node = make_node("ns", "Script", WorkflowNodeType::Script, Some(m2));
    script_node.command = "   ".to_string();
    let script_err = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Empty script".to_string(),
            vec![PlanRevisionOperation::InsertNode {
                after_node_id: Some("n2".to_string()),
                node: script_node,
            }],
        )
        .expect_err("blank script command must fail");
    assert_eq!(
        script_err.reason.as_deref(),
        Some("workflowScriptCommandRequired")
    );

    let mut sub_node = make_node("nsub", "Sub", WorkflowNodeType::SubWorkflow, Some(m2));
    sub_node.sub_workflow_id = None;
    let sub_err = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Missing subworkflow".to_string(),
            vec![PlanRevisionOperation::InsertNode {
                after_node_id: Some("n2".to_string()),
                node: sub_node,
            }],
        )
        .expect_err("missing subworkflow id must fail");
    assert_eq!(
        sub_err.reason.as_deref(),
        Some("workflowSubWorkflowRequired")
    );
}

#[test]
fn plan_revision_allows_insert_before_skipped_rejects_blank_id_and_sanitizes_skip_reason() {
    let (env, m1, m2) = setup_plan_env(|m| {
        vec![
            make_node("n1", "Gate", WorkflowNodeType::Approval, Some(m)),
            make_node("n2", "Second", WorkflowNodeType::Interactive, Some(m)),
            make_node("n3", "SkipTarget", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;

    let blank_err = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Blank id".to_string(),
            vec![PlanRevisionOperation::InsertNode {
                after_node_id: Some("n2".to_string()),
                node: extra_node("   ", "BlankId", m2),
            }],
        )
        .expect_err("blank node id must fail");
    assert_eq!(blank_err.reason.as_deref(), Some("workflowNodeIdInvalid"));

    let prop = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Skip n3 and insert immediately before it".to_string(),
            vec![
                PlanRevisionOperation::SkipNode {
                    node_id: "n3".to_string(),
                    skip_reason: Some("Skip secret token=ghp_supersecrettoken1234".to_string()),
                },
                PlanRevisionOperation::InsertNode {
                    after_node_id: Some("n2".to_string()),
                    node: extra_node("n_before_skipped", "BeforeSkipped", m2),
                },
            ],
        )
        .expect("insert before skipped node must be allowed");

    let applied = env
        .svc()
        .decide_workflow_plan_revision(DecideWorkflowPlanRevisionInput {
            revision_id: prop.id,
            approve: true,
            reason: None,
        })
        .expect("approve insert before skipped");
    let ids: Vec<&str> = applied
        .run
        .nodes
        .iter()
        .map(|n| n.node_id.as_str())
        .collect();
    assert_eq!(ids, vec!["n1", "n2", "n_before_skipped", "n3"]);
    let skip_reason = applied.run.nodes[3]
        .skip_reason
        .as_deref()
        .expect("skip_reason saved");
    assert!(!skip_reason.contains("ghp_supersecrettoken1234"));
}
