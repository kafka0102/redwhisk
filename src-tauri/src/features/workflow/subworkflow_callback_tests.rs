use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use super::engine::runtime_service::WorkflowEngineService;
use super::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use super::service::save_workflow_definition_in_connection;
use crate::agent::broadcaster_lifecycle::AgentTurnLifecycleEvent;
use crate::types::workflow::{SaveWorkflowDefinitionInput, WorkflowNodeConfig, WorkflowNodeType};
use crate::types::workflow_run::{
    ListWorkflowRunsInput, WorkflowRunNodeStatus, WorkflowRunStatus, WorkflowWorkspaceMode,
};

fn save_wf(
    env: &super::engine::runtime_test_fixtures::TestRuntimeEnv,
    name: &str,
    nodes: Vec<WorkflowNodeConfig>,
) -> i64 {
    save_workflow_definition_in_connection(
        &env.conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: name.to_string(),
            default_team_id: env.team_id,
            template_key: None,
            nodes,
        },
    )
    .expect("save workflow")
    .id
}

#[test]
fn subworkflow_sync_terminal_child_and_runtime_depth_exceeded_do_not_deadlock() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "leaf",
            "Leaf",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let empty_barrier_wf = save_wf(
        &env,
        "Empty Child Barrier",
        vec![make_node(
            "b0",
            "Children",
            WorkflowNodeType::ChildIssues,
            None,
        )],
    );
    let mut sub_node = make_node("p_sub", "SyncChild", WorkflowNodeType::SubWorkflow, None);
    sub_node.sub_workflow_id = Some(empty_barrier_wf);
    let parent_wf = save_wf(
        &env,
        "Parent Sync Terminal",
        vec![
            sub_node,
            make_node(
                "p_after",
                "After",
                WorkflowNodeType::Interactive,
                Some(env.member_id),
            ),
        ],
    );

    let mut start_in = env.start_input(10, WorkflowWorkspaceMode::CurrentBranch);
    start_in.workflow_id = Some(parent_wf);
    let data_dir = env.data_dir.clone();
    let pty = env.pty_sessions.clone();
    let reg = env.agent_registry.clone();
    let bc = env.broadcaster.clone();
    let rt = env.runtime.clone();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let svc = WorkflowEngineService::new(&data_dir, &pty, &reg, &bc, &rt);
        let _ = tx.send(svc.start_workflow_run(start_in));
    });
    let started = rx
        .recv_timeout(Duration::from_secs(5))
        .expect("sync-terminal child subworkflow must not deadlock")
        .expect("start parent with sync-terminal child");
    assert_eq!(started.nodes[0].status, WorkflowRunNodeStatus::Succeeded);
    assert_eq!(started.nodes[1].status, WorkflowRunNodeStatus::Running);

    env.insert_issue(11, "Depth Limit Parent");
    let wf4 = save_wf(
        &env,
        "Depth 4 Leaf",
        vec![make_node("d4", "Leaf", WorkflowNodeType::ChildIssues, None)],
    );
    let mut n3 = make_node("s3", "Sub3", WorkflowNodeType::SubWorkflow, None);
    n3.sub_workflow_id = Some(wf4);
    let wf3 = save_wf(&env, "Depth 3", vec![n3]);
    let mut n2 = make_node("s2", "Sub2", WorkflowNodeType::SubWorkflow, None);
    n2.sub_workflow_id = Some(wf3);
    let wf2 = save_wf(&env, "Depth 2", vec![n2]);
    let mut n1 = make_node("s1", "Sub1", WorkflowNodeType::SubWorkflow, None);
    n1.sub_workflow_id = Some(wf2);
    let wf1 = save_wf(&env, "Depth 1", vec![n1]);
    let mut n0 = make_node("s0", "Sub0", WorkflowNodeType::SubWorkflow, None);
    n0.sub_workflow_id = Some(wf1);
    let wf0 = save_wf(&env, "Depth 0", vec![n0]);

    let mut depth_in = env.start_input(11, WorkflowWorkspaceMode::CurrentBranch);
    depth_in.workflow_id = Some(wf0);
    let data_dir = env.data_dir.clone();
    let pty = env.pty_sessions.clone();
    let reg = env.agent_registry.clone();
    let bc = env.broadcaster.clone();
    let rt = env.runtime.clone();
    let (tx2, rx2) = mpsc::channel();
    thread::spawn(move || {
        let svc = WorkflowEngineService::new(&data_dir, &pty, &reg, &bc, &rt);
        let _ = tx2.send(svc.start_workflow_run(depth_in));
    });
    let root_run = rx2
        .recv_timeout(Duration::from_secs(5))
        .expect("runtime depth-exceeded subworkflow must not deadlock")
        .expect("start root run");
    assert_eq!(root_run.run.status, WorkflowRunStatus::Failed);
    assert_eq!(root_run.nodes[0].status, WorkflowRunNodeStatus::Failed);
    assert_eq!(
        root_run.nodes[0].waiting_reason.as_deref(),
        Some("subworkflow_failed")
    );
}

#[test]
fn subworkflow_failed_confirm_after_and_unknown_definition_validation() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "c_agent",
            "AgentStep",
            WorkflowNodeType::Agent,
            Some(mid),
        )]
    });
    let err_missing = save_workflow_definition_in_connection(
        &env.conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "Unknown Sub".to_string(),
            default_team_id: env.team_id,
            template_key: None,
            nodes: vec![WorkflowNodeConfig {
                sub_workflow_id: Some(999_999),
                ..make_node("bad_sub", "Missing", WorkflowNodeType::SubWorkflow, None)
            }],
        },
    )
    .expect_err("non-existent sub_workflow_id must fail");
    assert_eq!(
        err_missing.reason.as_deref(),
        Some("workflowDefinitionNotFound")
    );

    let child_agent_wf = env.workflow_id;
    let parent_fail_wf = save_wf(
        &env,
        "Parent Fail Flow",
        vec![WorkflowNodeConfig {
            sub_workflow_id: Some(child_agent_wf),
            ..make_node(
                "p_sub",
                "RunAgentChild",
                WorkflowNodeType::SubWorkflow,
                None,
            )
        }],
    );
    let mut fail_in = env.start_input(10, WorkflowWorkspaceMode::CurrentBranch);
    fail_in.workflow_id = Some(parent_fail_wf);
    let parent_fail = env
        .svc()
        .start_workflow_run(fail_in)
        .expect("start parent fail");
    let child_fail = env
        .svc()
        .list_workflow_runs(ListWorkflowRunsInput {
            issue_id: Some(10),
            ..Default::default()
        })
        .expect("list")
        .runs
        .into_iter()
        .find(|d| d.run.parent_run_id == Some(parent_fail.run.id))
        .expect("child fail run");
    let child_sid = child_fail.nodes[0].session_id.expect("child agent session");
    env.svc()
        .handle_agent_turn_lifecycle(&AgentTurnLifecycleEvent::TurnFailed {
            project_id: 1,
            session_id: child_sid,
            turn_id: None,
            error: "agent execution crashed".to_string(),
        });

    let reloaded_fail = env
        .svc()
        .get_workflow_run(parent_fail.run.id)
        .expect("reload failed parent");
    assert_eq!(reloaded_fail.run.status, WorkflowRunStatus::Failed);
    assert_eq!(reloaded_fail.nodes[0].status, WorkflowRunNodeStatus::Failed);
    assert_eq!(
        reloaded_fail.nodes[0].waiting_reason.as_deref(),
        Some("subworkflow_failed")
    );

    env.insert_issue(12, "Confirm After Parent");
    let child_interactive_wf = save_wf(
        &env,
        "Child Interactive",
        vec![make_node(
            "ci",
            "InteractiveStep",
            WorkflowNodeType::Interactive,
            Some(env.member_id),
        )],
    );
    let mut confirm_sub = make_node("p_sub", "ConfirmChild", WorkflowNodeType::SubWorkflow, None);
    confirm_sub.sub_workflow_id = Some(child_interactive_wf);
    confirm_sub.require_confirm_after = true;
    let parent_confirm_wf = save_wf(&env, "Parent Confirm Flow", vec![confirm_sub]);

    let mut confirm_in = env.start_input(12, WorkflowWorkspaceMode::CurrentBranch);
    confirm_in.workflow_id = Some(parent_confirm_wf);
    let parent_confirm = env
        .svc()
        .start_workflow_run(confirm_in)
        .expect("start confirm parent");
    let child_confirm = env
        .svc()
        .list_workflow_runs(ListWorkflowRunsInput {
            issue_id: Some(12),
            ..Default::default()
        })
        .expect("list")
        .runs
        .into_iter()
        .find(|d| d.run.parent_run_id == Some(parent_confirm.run.id))
        .expect("child confirm run");
    env.svc()
        .complete_interactive_node(child_confirm.run.id, "ci", Some("ready".into()))
        .expect("complete interactive child");

    let parked = env
        .svc()
        .get_workflow_run(parent_confirm.run.id)
        .expect("reload parked parent");
    assert_eq!(parked.run.status, WorkflowRunStatus::WaitingApproval);
    assert_eq!(
        parked.nodes[0].status,
        WorkflowRunNodeStatus::WaitingApproval
    );
    assert_eq!(
        parked.nodes[0].waiting_reason.as_deref(),
        Some("require_confirm_after")
    );
}

#[test]
fn subworkflow_cancel_cascades_recursively_to_nested_children() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "leaf",
            "LeafInteractive",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let leaf_wf = env.workflow_id;
    let mut mid_sub = make_node("m_sub", "MidSub", WorkflowNodeType::SubWorkflow, None);
    mid_sub.sub_workflow_id = Some(leaf_wf);
    let mid_wf = save_wf(&env, "Mid Flow", vec![mid_sub]);
    let mut top_sub = make_node("t_sub", "TopSub", WorkflowNodeType::SubWorkflow, None);
    top_sub.sub_workflow_id = Some(mid_wf);
    let top_wf = save_wf(&env, "Top Flow", vec![top_sub]);

    let mut top_in = env.start_input(10, WorkflowWorkspaceMode::CurrentBranch);
    top_in.workflow_id = Some(top_wf);
    let top_run = env.svc().start_workflow_run(top_in).expect("start top");

    let all_runs = env
        .svc()
        .list_workflow_runs(ListWorkflowRunsInput {
            issue_id: Some(10),
            ..Default::default()
        })
        .expect("list runs")
        .runs;
    assert_eq!(all_runs.len(), 3);

    env.svc()
        .cancel_workflow_run(top_run.run.id, Some("stop tree".into()))
        .expect("cancel top run");

    let after = env
        .svc()
        .list_workflow_runs(ListWorkflowRunsInput {
            issue_id: Some(10),
            ..Default::default()
        })
        .expect("list runs after cancel")
        .runs;
    assert!(after
        .iter()
        .all(|d| d.run.status == WorkflowRunStatus::Cancelled));
}
