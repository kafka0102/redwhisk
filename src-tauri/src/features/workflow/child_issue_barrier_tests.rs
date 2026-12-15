use rusqlite::params;

use super::engine::recovery::recover_runs_on_startup;
use super::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use super::engine::EngineState;
use super::service::save_workflow_definition_in_connection;
use crate::features::issue::child_issue_service::create_child_issue_record;
use crate::types::issue::CreateChildIssueInput;
use crate::types::workflow::{SaveWorkflowDefinitionInput, WorkflowNodeType};
use crate::types::workflow_run::{
    DecideWorkflowGateInput, HumanGateAction, ListWorkflowRunEventsInput, ListWorkflowRunsInput,
    WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus, WorkflowWorkspaceMode,
};

fn make_child(conn: &rusqlite::Connection, parent_id: i64, title: &str, stage: i64) -> i64 {
    create_child_issue_record(
        conn,
        CreateChildIssueInput {
            project_id: 1,
            parent_issue_id: parent_id,
            title: title.into(),
            description: String::new(),
            stage,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect("create child")
    .id
}

#[test]
fn child_issues_barrier_handles_empty_staged_blocking_require_confirm_and_recovery() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Work",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let parent_wf = save_workflow_definition_in_connection(
        &env.conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "Barrier Flow".to_string(),
            default_team_id: env.team_id,
            template_key: None,
            nodes: vec![make_node(
                "b0",
                "Children",
                WorkflowNodeType::ChildIssues,
                None,
            )],
        },
    )
    .expect("save barrier wf");

    let mut empty_in = env.start_input(10, WorkflowWorkspaceMode::CurrentBranch);
    empty_in.workflow_id = Some(parent_wf.id);
    let empty_run = env
        .svc()
        .start_workflow_run(empty_in)
        .expect("empty barrier");
    assert_eq!(empty_run.run.status, WorkflowRunStatus::Completed);
    assert_eq!(empty_run.nodes[0].status, WorkflowRunNodeStatus::Succeeded);

    env.insert_issue(100, "Parent Staged");
    let c1 = make_child(&env.conn, 100, "S0-A", 0);
    let c2 = make_child(&env.conn, 100, "S0-B", 0);
    let c3 = make_child(&env.conn, 100, "S1-A", 1);

    let mut confirm_node = make_node("b0", "Children", WorkflowNodeType::ChildIssues, None);
    confirm_node.require_confirm_after = true;
    let confirm_wf = save_workflow_definition_in_connection(
        &env.conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "Barrier Confirm".to_string(),
            default_team_id: env.team_id,
            template_key: None,
            nodes: vec![confirm_node],
        },
    )
    .expect("save confirm wf");
    let mut staged_in = env.start_input(100, WorkflowWorkspaceMode::CurrentBranch);
    staged_in.workflow_id = Some(confirm_wf.id);
    let parent_run = env
        .svc()
        .start_workflow_run(staged_in)
        .expect("start barrier");
    assert_eq!(
        parent_run.nodes[0].status,
        WorkflowRunNodeStatus::WaitingChildren
    );

    let list_runs = |issue_id| {
        env.svc()
            .list_workflow_runs(ListWorkflowRunsInput {
                issue_id: Some(issue_id),
                ..Default::default()
            })
            .expect("list")
            .runs
    };
    assert_eq!(list_runs(c1).len(), 1);
    assert_eq!(list_runs(c2).len(), 1);
    assert_eq!(
        list_runs(c1)[0].run.workspace_mode,
        WorkflowWorkspaceMode::Worktree
    );
    assert!(list_runs(c3).is_empty(), "stage=1 must be blocked");

    let rec_plan = recover_runs_on_startup(
        vec![EngineState {
            run: parent_run.run.clone(),
            nodes: parent_run.nodes.clone(),
        }],
        9999,
    );
    assert_eq!(rec_plan.preserved_run_ids, vec![parent_run.run.id]);

    env.conn
        .execute(
            "UPDATE issues SET status = 'completed' WHERE id = ?1",
            params![c1],
        )
        .expect("complete c1");
    env.svc()
        .sync_child_issue_stage_barrier_for_child(c1)
        .expect("sync after c1");
    assert!(list_runs(c3).is_empty(), "c2 still incomplete");

    env.conn
        .execute(
            "UPDATE issues SET status = 'completed' WHERE id = ?1",
            params![c2],
        )
        .expect("complete c2");
    env.svc()
        .sync_child_issue_stage_barrier_for_child(c2)
        .expect("sync after c2");
    assert_eq!(list_runs(c3).len(), 1, "stage=1 must now start");

    env.conn
        .execute(
            "UPDATE issues SET status = 'cancelled' WHERE id = ?1",
            params![c3],
        )
        .expect("cancel c3");
    env.svc()
        .sync_child_issue_stage_barrier_for_child(c3)
        .expect("sync after c3");
    let parked = env
        .svc()
        .get_workflow_run(parent_run.run.id)
        .expect("parked");
    assert_eq!(parked.run.status, WorkflowRunStatus::WaitingApproval);
    assert_eq!(
        parked.nodes[0].status,
        WorkflowRunNodeStatus::WaitingApproval
    );

    let approved = env
        .svc()
        .decide_workflow_gate(DecideWorkflowGateInput {
            run_id: parent_run.run.id,
            action: HumanGateAction::Approve,
            node_id: Some("b0".to_string()),
            target_node_id: None,
            reason: None,
        })
        .expect("approve");
    assert_eq!(approved.run.status, WorkflowRunStatus::Completed);

    let events = env
        .svc()
        .list_workflow_run_events(ListWorkflowRunEventsInput {
            run_id: parent_run.run.id,
            after_seq: None,
            limit: None,
        })
        .expect("events");
    assert!(events
        .events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::ChildStageAdvanced));
    assert!(events
        .events
        .iter()
        .any(|e| e.event_type == WorkflowRunEventType::ChildBarrierReleased));

    env.insert_issue(200, "Parent Auto Advance");
    let a1 = make_child(&env.conn, 200, "Auto-0", 0);
    let mut auto_in = env.start_input(200, WorkflowWorkspaceMode::CurrentBranch);
    auto_in.workflow_id = Some(parent_wf.id);
    let auto_run = env
        .svc()
        .start_workflow_run(auto_in)
        .expect("start auto barrier");
    assert_eq!(
        auto_run.nodes[0].status,
        WorkflowRunNodeStatus::WaitingChildren
    );
    env.conn
        .execute(
            "UPDATE issues SET status = 'completed' WHERE id = ?1",
            params![a1],
        )
        .expect("complete a1");
    env.svc()
        .sync_child_issue_stage_barrier_for_child(a1)
        .expect("sync auto");
    let auto_done = env
        .svc()
        .get_workflow_run(auto_run.run.id)
        .expect("auto done");
    assert_eq!(auto_done.run.status, WorkflowRunStatus::Completed);
    assert_eq!(auto_done.nodes[0].status, WorkflowRunNodeStatus::Succeeded);
}
