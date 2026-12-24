use rusqlite::Connection;

use super::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use super::engine::state_machine::initialize_run;
use super::engine::state_machine_test_fixtures::{init_input, make_snapshot, node_cfg};
use super::service::{
    list_workflow_definitions_in_connection, save_workflow_definition_in_connection,
};
use crate::db::migrations::MigrationRunner;
use crate::types::workflow::{
    SaveWorkflowDefinitionInput, WorkflowNodeConfig, WorkflowNodeType, WorkflowReportMode,
};
use crate::types::workflow_run::{
    ListWorkflowRunEventsInput, ListWorkflowRunsInput, WorkflowRunEventType, WorkflowRunNodeStatus,
    WorkflowRunStatus, WorkflowWorkspaceMode,
};

fn setup_migrated_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn
}

fn plain_node(id: &str, node_type: WorkflowNodeType) -> WorkflowNodeConfig {
    WorkflowNodeConfig {
        id: id.to_string(),
        name: format!("Node {id}"),
        node_type,
        enabled: true,
        optional: false,
        reject_to_node_id: None,
        max_reworks: 1,
        report_mode: WorkflowReportMode::Card,
        instruction: "Do work".to_string(),
        team_member_id: None,
        model_override: None,
        require_confirm_after: false,
        command: String::new(),
        timeout_sec: 120,
        approval_checklist: String::new(),
        sub_workflow_id: None,
        gate_evidence_mode: crate::types::workflow::WorkflowGateEvidenceMode::Auto,
        pre_submit_check_command: None,
    }
}

#[test]
fn subworkflow_validation_rejects_missing_id_self_loop_and_transitive_cycle() {
    let conn = setup_migrated_db();
    let default_wf = list_workflow_definitions_in_connection(&conn)
        .expect("list")
        .workflows
        .remove(0);
    let team_id = default_wf.default_team_id;

    let err_missing = save_workflow_definition_in_connection(
        &conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "Missing Sub".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![plain_node("s1", WorkflowNodeType::SubWorkflow)],
        },
    )
    .expect_err("missing sub_workflow_id");
    assert_eq!(
        err_missing.reason.as_deref(),
        Some("workflowSubWorkflowRequired")
    );

    let mut disabled_sub = plain_node("s_off", WorkflowNodeType::SubWorkflow);
    disabled_sub.enabled = false;
    save_workflow_definition_in_connection(
        &conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "Disabled Sub".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![
                disabled_sub,
                plain_node("s_ok", WorkflowNodeType::ChildIssues),
            ],
        },
    )
    .expect("disabled subworkflow without id should save");

    let wf_b = save_workflow_definition_in_connection(
        &conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "WF B".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![plain_node("b1", WorkflowNodeType::ChildIssues)],
        },
    )
    .expect("save wf B with child_issues");

    let mut sub_to_b = plain_node("a1", WorkflowNodeType::SubWorkflow);
    sub_to_b.sub_workflow_id = Some(wf_b.id);
    let wf_a = save_workflow_definition_in_connection(
        &conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "WF A".to_string(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![sub_to_b],
        },
    )
    .expect("acyclic A->B succeeds");

    let mut self_loop = plain_node("a1", WorkflowNodeType::SubWorkflow);
    self_loop.sub_workflow_id = Some(wf_a.id);
    let err_self = save_workflow_definition_in_connection(
        &conn,
        SaveWorkflowDefinitionInput {
            id: Some(wf_a.id),
            name: wf_a.name.clone(),
            default_team_id: team_id,
            template_key: None,
            nodes: vec![self_loop],
        },
    )
    .expect_err("A->A self loop");
    assert_eq!(err_self.reason.as_deref(), Some("workflowSubWorkflowCycle"));

    let mut b_to_a = plain_node("b1", WorkflowNodeType::SubWorkflow);
    b_to_a.sub_workflow_id = Some(wf_a.id);
    let err_cycle = save_workflow_definition_in_connection(
        &conn,
        SaveWorkflowDefinitionInput {
            id: Some(wf_b.id),
            name: wf_b.name,
            default_team_id: team_id,
            template_key: None,
            nodes: vec![b_to_a],
        },
    )
    .expect_err("A->B->A transitive cycle");
    assert_eq!(
        err_cycle.reason.as_deref(),
        Some("workflowSubWorkflowCycle")
    );
}

#[test]
fn subworkflow_depth_limit_and_parent_child_callback_flow() {
    let mut deep_node = node_cfg("sub", WorkflowNodeType::SubWorkflow);
    deep_node.sub_workflow_id = Some(99);
    let mut deep_input = init_input(1, make_snapshot(vec![deep_node], vec![], vec![]));
    deep_input.nesting_depth = 3;
    let deep_tr = initialize_run(deep_input).expect("init at depth 3");
    assert_eq!(deep_tr.state.run.status, WorkflowRunStatus::Failed);
    assert_eq!(
        deep_tr.state.nodes[0].waiting_reason.as_deref(),
        Some("subworkflow_depth_exceeded")
    );

    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "c0",
            "ChildStep",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let child_wf_id = env.workflow_id;
    let parent_wf = save_workflow_definition_in_connection(
        &env.conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "Parent Flow".to_string(),
            default_team_id: env.team_id,
            template_key: None,
            nodes: vec![
                WorkflowNodeConfig {
                    sub_workflow_id: Some(child_wf_id),
                    ..make_node("p_sub", "RunChild", WorkflowNodeType::SubWorkflow, None)
                },
                make_node(
                    "p_after",
                    "After",
                    WorkflowNodeType::Interactive,
                    Some(env.member_id),
                ),
            ],
        },
    )
    .expect("save parent wf");

    let mut start_in = env.start_input(10, WorkflowWorkspaceMode::Worktree);
    start_in.workflow_id = Some(parent_wf.id);
    let parent_detail = env
        .svc()
        .start_workflow_run(start_in)
        .expect("start parent");
    assert_eq!(
        parent_detail.nodes[0].status,
        WorkflowRunNodeStatus::Running
    );

    let all_runs = env
        .svc()
        .list_workflow_runs(ListWorkflowRunsInput {
            issue_id: Some(10),
            ..Default::default()
        })
        .expect("list runs");
    let child_run = all_runs
        .runs
        .iter()
        .find(|d| d.run.parent_run_id == Some(parent_detail.run.id))
        .expect("child run created");
    assert_eq!(child_run.run.nesting_depth, 1);
    assert_eq!(
        child_run.run.workspace_path,
        parent_detail.run.workspace_path
    );

    env.svc()
        .complete_interactive_node(child_run.run.id, "c0", Some("child ok".into()))
        .expect("complete child");

    let parent_after = env
        .svc()
        .get_workflow_run(parent_detail.run.id)
        .expect("reload parent");
    assert_eq!(
        parent_after.nodes[0].status,
        WorkflowRunNodeStatus::Succeeded
    );
    assert_eq!(parent_after.nodes[1].status, WorkflowRunNodeStatus::Running);
    let events = env
        .svc()
        .list_workflow_run_events(ListWorkflowRunEventsInput {
            run_id: parent_detail.run.id,
            after_seq: None,
            limit: None,
        })
        .expect("events");
    assert!(events
        .events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::SubworkflowStarted));
    assert!(events
        .events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::SubworkflowFinished));

    env.insert_issue(11, "Fail Parent");
    let mut fail_in = env.start_input(11, WorkflowWorkspaceMode::CurrentBranch);
    fail_in.workflow_id = Some(parent_wf.id);
    let fail_parent = env
        .svc()
        .start_workflow_run(fail_in)
        .expect("start fail parent");
    let fail_child = env
        .svc()
        .list_workflow_runs(ListWorkflowRunsInput {
            issue_id: Some(11),
            ..Default::default()
        })
        .expect("list")
        .runs
        .into_iter()
        .find(|d| d.run.parent_run_id == Some(fail_parent.run.id))
        .expect("child run");
    env.svc()
        .cancel_workflow_run(fail_child.run.id, Some("boom".into()))
        .expect("cancel child");
    let failed_parent = env
        .svc()
        .get_workflow_run(fail_parent.run.id)
        .expect("reload");
    assert_eq!(failed_parent.run.status, WorkflowRunStatus::Failed);
    assert_eq!(failed_parent.nodes[0].status, WorkflowRunNodeStatus::Failed);
}
