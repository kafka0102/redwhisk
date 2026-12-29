use rusqlite::params;

use super::engine::runtime_events::RecordedWorkflowEvent;
use super::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes, TestRuntimeEnv};
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::workflow::{WorkflowNodeConfig, WorkflowNodeType};
use crate::types::workflow_directive::{
    DecideWorkflowPlanRevisionInput, PlanRevisionOperation, PlanRevisionStatus,
};
use crate::types::workflow_run::{
    WorkflowRunEventType, WorkflowRunListFilter, WorkflowRunNodeStatus, WorkflowRunStatus,
    WorkflowWorkspaceMode,
};

pub(super) fn setup_plan_env(
    nodes_fn: impl FnOnce(i64) -> Vec<WorkflowNodeConfig>,
) -> (TestRuntimeEnv, i64, i64) {
    let env = setup_env_with_nodes(nodes_fn);
    let m1 = env.member_id;
    env.conn
        .execute(
            "INSERT INTO team_members (team_id, name, abbr, avatar_color, summary, agent_profile_id, tool_permission, instructions, sort_order, created_at, updated_at)
             VALUES (?1, 'Reviewer', 'RV', '#333333', 'Review', 1, 'read_write', 'Review code', 1, 1, 1)",
            params![env.team_id],
        )
        .unwrap();
    let m2 = env.conn.last_insert_rowid();
    (env, m1, m2)
}

pub(super) fn extra_node(id: &str, name: &str, member_id: i64) -> WorkflowNodeConfig {
    make_node(id, name, WorkflowNodeType::Agent, Some(member_id))
}

#[test]
fn propose_plan_revision_rejects_succeeded_running_and_failed_nodes() {
    let (env, m1, m2) = setup_plan_env(|m| {
        vec![
            make_node("n1", "Step 1", WorkflowNodeType::Interactive, Some(m)),
            make_node("n2", "Step 2", WorkflowNodeType::Approval, Some(m)),
            make_node("n3", "Step 3", WorkflowNodeType::Agent, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    let running_err = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Skip running".to_string(),
            vec![PlanRevisionOperation::SkipNode {
                node_id: "n1".to_string(),
                skip_reason: None,
            }],
        )
        .expect_err("running node must be rejected");
    assert_eq!(
        running_err.reason.as_deref(),
        Some("planRevisionNodeNotPending")
    );

    env.svc()
        .complete_interactive_node(run.id, "n1", Some("done".to_string()))
        .unwrap();

    for (target_id, op) in [
        (
            "n1",
            PlanRevisionOperation::RebindMember {
                node_id: "n1".to_string(),
                team_member_id: m2,
            },
        ),
        (
            "n2",
            PlanRevisionOperation::SkipNode {
                node_id: "n2".to_string(),
                skip_reason: None,
            },
        ),
        (
            "n1",
            PlanRevisionOperation::InsertNode {
                after_node_id: Some("n1".to_string()),
                node: extra_node("nx", "Extra", m2),
            },
        ),
    ] {
        let err = env
            .svc()
            .propose_plan_revision(run.id, Some(m1), format!("Modify {target_id}"), vec![op])
            .expect_err("non-pending node must be rejected");
        assert_eq!(err.reason.as_deref(), Some("planRevisionNodeNotPending"));
    }

    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'failed' WHERE run_id = ?1 AND node_id = 'n3'",
            params![run.id],
        )
        .unwrap();
    let failed_err = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Reorder failed".to_string(),
            vec![PlanRevisionOperation::ReorderPending {
                node_ids: vec!["n3".to_string()],
            }],
        )
        .expect_err("failed node must be rejected");
    assert_eq!(
        failed_err.reason.as_deref(),
        Some("planRevisionNodeNotPending")
    );
}

#[test]
fn decide_plan_revision_rejects_cleanly_and_approves_all_four_operations_updating_execution() {
    let (env, m1, m2) = setup_plan_env(|m| {
        vec![
            make_node("n1", "Gate", WorkflowNodeType::Approval, Some(m)),
            make_node("n2", "SkipMe", WorkflowNodeType::Agent, Some(m)),
            make_node("n3", "RebindMe", WorkflowNodeType::Interactive, Some(m)),
            make_node("n4", "Fourth", WorkflowNodeType::Interactive, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    assert_eq!(run.revision, 1);

    let rejected_prop = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Skip n2".to_string(),
            vec![PlanRevisionOperation::SkipNode {
                node_id: "n2".to_string(),
                skip_reason: Some("Not needed".to_string()),
            }],
        )
        .expect("propose skip");
    assert_eq!(rejected_prop.status, PlanRevisionStatus::PendingApproval);

    let rej_resp = env
        .svc()
        .decide_workflow_plan_revision(DecideWorkflowPlanRevisionInput {
            revision_id: rejected_prop.id,
            approve: false,
            reason: Some("Keep n2".to_string()),
        })
        .expect("reject revision");
    assert_eq!(rej_resp.revision.status, PlanRevisionStatus::Rejected);
    assert_eq!(rej_resp.run.run.revision, 1);
    assert_eq!(rej_resp.run.nodes[1].status, WorkflowRunNodeStatus::Pending);

    let prop = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Adjust pending steps".to_string(),
            vec![
                PlanRevisionOperation::SkipNode {
                    node_id: "n2".to_string(),
                    skip_reason: Some("Obsolete".to_string()),
                },
                PlanRevisionOperation::RebindMember {
                    node_id: "n3".to_string(),
                    team_member_id: m2,
                },
                PlanRevisionOperation::ReorderPending {
                    node_ids: vec!["n4".to_string(), "n3".to_string()],
                },
                PlanRevisionOperation::InsertNode {
                    after_node_id: Some("n4".to_string()),
                    node: extra_node("n_inserted", "Inserted", m2),
                },
            ],
        )
        .expect("propose combined");

    let app_resp = env
        .svc()
        .decide_workflow_plan_revision(DecideWorkflowPlanRevisionInput {
            revision_id: prop.id,
            approve: true,
            reason: Some("Approved by human".to_string()),
        })
        .expect("approve revision");
    assert_eq!(app_resp.revision.status, PlanRevisionStatus::Applied);
    assert_eq!(app_resp.revision.applied_revision, Some(2));
    assert_eq!(app_resp.run.run.revision, 2);

    let ordered_ids: Vec<&str> = app_resp
        .run
        .nodes
        .iter()
        .map(|n| n.node_id.as_str())
        .collect();
    assert_eq!(ordered_ids, vec!["n1", "n2", "n4", "n_inserted", "n3"]);
    assert_eq!(app_resp.run.nodes[1].status, WorkflowRunNodeStatus::Skipped);
    assert_eq!(app_resp.run.nodes[4].team_member_id, Some(m2));

    let listed = env
        .svc()
        .list_workflow_plan_revisions(run.id)
        .expect("list revisions");
    assert_eq!(listed.len(), 2);

    let after_gate = env
        .svc()
        .decide_workflow_gate(crate::types::workflow_run::DecideWorkflowGateInput {
            run_id: run.id,
            action: crate::types::workflow_run::HumanGateAction::Approve,
            node_id: Some("n1".to_string()),
            target_node_id: None,
            reason: None,
        })
        .expect("approve gate");
    assert_eq!(after_gate.run.status, WorkflowRunStatus::Running);
    assert_eq!(after_gate.run.active_node_id.as_deref(), Some("n4"));

    let events = WorkflowRunRepository::new(&env.conn)
        .list_events(run.id, None, None)
        .unwrap();
    assert!(events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::PlanRevisionRejected));
    assert!(events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::PlanRevisionApplied));
}

#[test]
fn workflow_run_detail_omits_zero_pending_plan_revision_count_and_handles_empty_list() {
    let (env, _m1, _m2) =
        setup_plan_env(|m| vec![make_node("n1", "Gate", WorkflowNodeType::Approval, Some(m))]);
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    let repo = WorkflowRunRepository::new(&env.conn);

    let detail = repo.get_run_detail(run.id).unwrap().unwrap();
    assert_eq!(detail.pending_plan_revision_count, 0);
    let detail_json = serde_json::to_value(&detail).unwrap();
    assert!(!detail_json
        .as_object()
        .unwrap()
        .contains_key("pendingPlanRevisionCount"));

    let listed = repo
        .list_run_details(&WorkflowRunListFilter {
            project_id: Some(run.project_id),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].pending_plan_revision_count, 0);
    let listed_json = serde_json::to_value(&listed[0]).unwrap();
    assert!(!listed_json
        .as_object()
        .unwrap()
        .contains_key("pendingPlanRevisionCount"));

    let empty = repo
        .list_run_details(&WorkflowRunListFilter {
            project_id: Some(run.project_id + 9999),
            ..Default::default()
        })
        .unwrap();
    assert!(empty.is_empty());
}

#[test]
fn propose_plan_revision_emits_run_updated_and_tracks_pending_count_across_lifecycle() {
    let (env, m1, m2) = setup_plan_env(|m| {
        vec![
            make_node("n1", "Gate", WorkflowNodeType::Approval, Some(m)),
            make_node("n2", "SkipMe", WorkflowNodeType::Agent, Some(m)),
            make_node("n3", "RebindMe", WorkflowNodeType::Interactive, Some(m)),
        ]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    let repo = WorkflowRunRepository::new(&env.conn);
    let filter = WorkflowRunListFilter {
        project_id: Some(run.project_id),
        ..Default::default()
    };

    let _ = env.runtime.take_recorded_events();
    let rev1 = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Skip n2".to_string(),
            vec![PlanRevisionOperation::SkipNode {
                node_id: "n2".to_string(),
                skip_reason: Some("Skip 2".to_string()),
            }],
        )
        .expect("propose rev1");
    let recorded_after_rev1 = env.runtime.take_recorded_events();
    assert!(recorded_after_rev1.iter().any(|event| matches!(
        event,
        RecordedWorkflowEvent::RunUpdated(ev)
            if ev.run_id == run.id && ev.issue_id == run.issue_id && ev.project_id == run.project_id
    )));

    let after_rev1_detail = repo.get_run_detail(run.id).unwrap().unwrap();
    let after_rev1_list = repo.list_run_details(&filter).unwrap();
    assert_eq!(after_rev1_detail.pending_plan_revision_count, 1);
    assert_eq!(after_rev1_list[0].pending_plan_revision_count, 1);
    assert_eq!(
        serde_json::to_value(&after_rev1_detail)
            .unwrap()
            .get("pendingPlanRevisionCount"),
        Some(&serde_json::json!(1))
    );
    assert_eq!(
        serde_json::to_value(&after_rev1_list[0])
            .unwrap()
            .get("pendingPlanRevisionCount"),
        Some(&serde_json::json!(1))
    );

    let rev2 = env
        .svc()
        .propose_plan_revision(
            run.id,
            Some(m1),
            "Rebind n3".to_string(),
            vec![PlanRevisionOperation::RebindMember {
                node_id: "n3".to_string(),
                team_member_id: m2,
            }],
        )
        .expect("propose rev2");
    let recorded_after_rev2 = env.runtime.take_recorded_events();
    assert!(recorded_after_rev2.iter().any(|event| matches!(
        event,
        RecordedWorkflowEvent::RunUpdated(ev) if ev.run_id == run.id
    )));

    let after_rev2_detail = repo.get_run_detail(run.id).unwrap().unwrap();
    let after_rev2_list = repo.list_run_details(&filter).unwrap();
    assert_eq!(after_rev2_detail.pending_plan_revision_count, 2);
    assert_eq!(after_rev2_list[0].pending_plan_revision_count, 2);
    assert_eq!(
        serde_json::to_value(&after_rev2_detail)
            .unwrap()
            .get("pendingPlanRevisionCount"),
        Some(&serde_json::json!(2))
    );

    let reject_resp = env
        .svc()
        .decide_workflow_plan_revision(DecideWorkflowPlanRevisionInput {
            revision_id: rev1.id,
            approve: false,
            reason: Some("Reject rev1".to_string()),
        })
        .expect("reject rev1");
    assert_eq!(reject_resp.run.pending_plan_revision_count, 1);
    let after_reject_detail = repo.get_run_detail(run.id).unwrap().unwrap();
    let after_reject_list = repo.list_run_details(&filter).unwrap();
    assert_eq!(after_reject_detail.pending_plan_revision_count, 1);
    assert_eq!(after_reject_list[0].pending_plan_revision_count, 1);

    let approve_resp = env
        .svc()
        .decide_workflow_plan_revision(DecideWorkflowPlanRevisionInput {
            revision_id: rev2.id,
            approve: true,
            reason: Some("Approve rev2".to_string()),
        })
        .expect("approve rev2");
    assert_eq!(approve_resp.run.pending_plan_revision_count, 0);
    let after_approve_detail = repo.get_run_detail(run.id).unwrap().unwrap();
    let after_approve_list = repo.list_run_details(&filter).unwrap();
    assert_eq!(after_approve_detail.pending_plan_revision_count, 0);
    assert_eq!(after_approve_list[0].pending_plan_revision_count, 0);
    assert!(!serde_json::to_value(&after_approve_detail)
        .unwrap()
        .as_object()
        .unwrap()
        .contains_key("pendingPlanRevisionCount"));
    assert!(!serde_json::to_value(&after_approve_list[0])
        .unwrap()
        .as_object()
        .unwrap()
        .contains_key("pendingPlanRevisionCount"));
}
