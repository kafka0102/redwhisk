use rusqlite::params;

use super::collector::list_run_node_telemetry;
use super::retro_aggregator::generate_retro_report;
use super::run_eval::{
    apply_run_eval_recommendation, evaluate_and_persist_run_eval, get_run_eval_by_run_id,
};
use crate::db::workflow_node_codec::decode_workflow_nodes;
use crate::features::issue::child_issue_service::create_child_issue_record;
use crate::features::workflow::engine::runtime_test_fixtures::{
    make_node, setup_env_with_nodes, TestRuntimeEnv,
};
use crate::features::workflow::service::save_workflow_definition_in_connection;
use crate::types::issue::CreateChildIssueInput;
use crate::types::workflow::{SaveWorkflowDefinitionInput, WorkflowNodeConfig, WorkflowNodeType};
use crate::types::workflow_eval::{
    GenerateRetroReportInput, RunEvalDimensionKey, RunEvalRecommendationKind, TelemetryOutcome,
};
use crate::types::workflow_run::{WorkflowRunNodeStatus, WorkflowRunStatus, WorkflowWorkspaceMode};

fn save_wf(env: &TestRuntimeEnv, name: &str, nodes: Vec<WorkflowNodeConfig>) -> i64 {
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
    .expect("save wf")
    .id
}

fn query_text(env: &TestRuntimeEnv, sql: &str, id: i64) -> String {
    env.conn.query_row(sql, params![id], |r| r.get(0)).unwrap()
}

#[test]
fn child_issues_barrier_terminal_records_telemetry_and_run_eval() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "c0",
            "ChildWork",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let barrier_wf_id = save_wf(
        &env,
        "Parent Barrier Workflow",
        vec![make_node(
            "b0",
            "Children",
            WorkflowNodeType::ChildIssues,
            None,
        )],
    );
    env.insert_issue(100, "Parent Issue");
    let child_id = create_child_issue_record(
        &env.conn,
        CreateChildIssueInput {
            project_id: 1,
            parent_issue_id: 100,
            title: "Child Task".to_string(),
            description: String::new(),
            stage: 0,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect("create child issue")
    .id;

    let mut start_in = env.start_input(100, WorkflowWorkspaceMode::CurrentBranch);
    start_in.workflow_id = Some(barrier_wf_id);
    let parent_run = env
        .svc()
        .start_workflow_run(start_in)
        .expect("start barrier run");
    assert_eq!(
        parent_run.nodes[0].status,
        WorkflowRunNodeStatus::WaitingChildren
    );

    env.conn
        .execute(
            "UPDATE issues SET status = 'completed' WHERE id = ?1",
            params![child_id],
        )
        .unwrap();
    env.svc()
        .sync_child_issue_stage_barrier_for_child(child_id)
        .expect("sync child barrier to terminal");

    let finished = env.svc().get_workflow_run(parent_run.run.id).unwrap();
    assert_eq!(finished.run.status, WorkflowRunStatus::Completed);
    assert_eq!(finished.nodes[0].status, WorkflowRunNodeStatus::Succeeded);

    let telemetry = list_run_node_telemetry(&env.conn, parent_run.run.id).unwrap();
    let barrier_tel = telemetry
        .iter()
        .find(|t| t.node_id == "b0")
        .expect("child_issues barrier node must emit telemetry");
    assert_eq!(barrier_tel.outcome, TelemetryOutcome::Succeeded);

    let eval = get_run_eval_by_run_id(&env.conn, parent_run.run.id)
        .unwrap()
        .expect("completed child_issues barrier run must emit RunEval");
    assert_eq!(eval.run_id, parent_run.run.id);
    assert!(eval.passed_threshold);
}

#[test]
fn deferred_launch_sub_workflow_failure_triggers_run_eval_on_failed_parent() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "sub_step",
            "SubStep",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let sub_wf_id = env.workflow_id;
    let mut sub_node = make_node("n_sub", "InvokeSub", WorkflowNodeType::SubWorkflow, None);
    sub_node.sub_workflow_id = Some(sub_wf_id);
    let parent_wf_id = save_wf(
        &env,
        "Parent SubWorkflow Fail",
        vec![
            make_node(
                "n0",
                "Prep",
                WorkflowNodeType::Interactive,
                Some(env.member_id),
            ),
            sub_node,
        ],
    );

    let mut start_in = env.start_input(10, WorkflowWorkspaceMode::CurrentBranch);
    start_in.workflow_id = Some(parent_wf_id);
    let parent_run = env.svc().start_workflow_run(start_in).unwrap();

    // 使子工作流定义失效，从而让 execute_deferred_cross_run_actions 在 launch_sub_workflow 时报错置父 Run 为 Failed
    env.conn
        .execute(
            "UPDATE workflow_definitions SET del = 1 WHERE id = ?1",
            params![sub_wf_id],
        )
        .unwrap();

    let _err = env
        .svc()
        .complete_interactive_node(parent_run.run.id, "n0", Some("prep ok".to_string()))
        .expect_err("deferred launch_sub_workflow failure must surface error");

    let failed_parent = env.svc().get_workflow_run(parent_run.run.id).unwrap();
    assert_eq!(failed_parent.run.status, WorkflowRunStatus::Failed);
    assert_eq!(failed_parent.nodes[1].status, WorkflowRunNodeStatus::Failed);

    let eval = get_run_eval_by_run_id(&env.conn, parent_run.run.id)
        .unwrap()
        .expect("failed parent run from deferred action must still generate RunEval");
    assert_eq!(eval.run_id, parent_run.run.id);
    assert!(eval.total_score < 100);
    let err_dim = eval
        .dimensions
        .iter()
        .find(|d| d.key == RunEvalDimensionKey::ErrorRecovery)
        .unwrap();
    assert_eq!(err_dim.score, 20);
}

#[test]
fn recover_runs_on_startup_failed_run_records_telemetry_and_run_eval() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid)),
            make_node("n1", "Code", WorkflowNodeType::Agent, Some(mid)),
        ]
    });
    let svc = env.svc();
    let started = svc
        .start_workflow_run(env.start_input(10, WorkflowWorkspaceMode::CurrentBranch))
        .unwrap();
    let running = svc
        .complete_interactive_node(started.run.id, "n0", Some("plan done".to_string()))
        .unwrap();
    assert_eq!(running.nodes[1].status, WorkflowRunNodeStatus::Running);

    let recovered = svc.recover_runs_on_startup().expect("recover runs");
    assert_eq!(recovered.len(), 1);
    assert_eq!(recovered[0].run.status, WorkflowRunStatus::Failed);

    let telemetry = list_run_node_telemetry(&env.conn, started.run.id).unwrap();
    let n1_tel = telemetry
        .iter()
        .find(|t| t.node_id == "n1")
        .expect("recovered failed agent node must emit telemetry");
    assert_eq!(n1_tel.outcome, TelemetryOutcome::Failed);

    let eval = get_run_eval_by_run_id(&env.conn, started.run.id)
        .unwrap()
        .expect("startup recovery failed run must emit RunEval");
    assert_eq!(eval.run_id, started.run.id);
    assert!(eval.total_score < 100);
    assert!(!eval.recommendations.is_empty());
}

#[test]
fn apply_recommendation_handles_confirm_after_and_append_instruction_variants_without_touching_snapshot(
) {
    let suffix = super::run_eval_anchor::pick_default_instruction_suffix("");
    let env = setup_env_with_nodes(|mid| {
        let mut n_empty = make_node("n_empty", "EmptyInst", WorkflowNodeType::Agent, Some(mid));
        n_empty.instruction = "   ".to_string();
        n_empty.require_confirm_after = false;
        let mut n_existing = make_node(
            "n_existing",
            "ExistingInst",
            WorkflowNodeType::Agent,
            Some(mid),
        );
        n_existing.instruction = "Implement feature.".to_string();
        let mut n_idem = make_node("n_idem", "IdemInst", WorkflowNodeType::Agent, Some(mid));
        n_idem.instruction = format!("Keep existing.\n{suffix}");
        vec![n_empty, n_existing, n_idem]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    let snapshot_before = query_text(
        &env,
        "SELECT snapshot_json FROM workflow_runs WHERE id = ?1",
        run_id,
    );
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'failed', finished_at = 5000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    for (idx, nid) in ["n_empty", "n_existing", "n_idem"].iter().enumerate() {
        env.conn
            .execute(
                "INSERT INTO workflow_run_node_telemetry (
                    run_id, node_id, attempt, session_id, team_member_id, agent_type,
                    processing_ms, token_input, token_output, token_cache,
                    tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                    outcome, started_at, finished_at
                 ) VALUES (?1, ?2, 1, ?3, ?4, 'claude', 10000, 1000, 500, 0, 5, 3, 0, NULL, 'failed', 1000, 5000)",
                params![run_id, nid, 900 + idx as i64, env.member_id],
            )
            .unwrap();
    }

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let eval = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000).unwrap();
    assert!(
        eval.recommendations.iter().all(|r| !(r.kind
            == RunEvalRecommendationKind::AppendNodeInstruction
            && r.target_node_id.as_deref() == Some("n_idem"))),
        "already-satisfied node template must not emit duplicate AppendNodeInstruction"
    );
    let find_rec = |kind: RunEvalRecommendationKind, nid: &str| {
        eval.recommendations
            .iter()
            .find(|r| r.kind == kind && r.target_node_id.as_deref() == Some(nid))
            .expect("expected recommendation")
            .id
            .clone()
    };

    apply_run_eval_recommendation(
        &env.conn,
        eval.id,
        &find_rec(
            RunEvalRecommendationKind::EnableRequireConfirmAfter,
            "n_empty",
        ),
        None,
        None,
        7_000,
    )
    .expect("apply enable_require_confirm_after");
    for nid in ["n_empty", "n_existing"] {
        apply_run_eval_recommendation(
            &env.conn,
            eval.id,
            &find_rec(RunEvalRecommendationKind::AppendNodeInstruction, nid),
            None,
            None,
            7_100,
        )
        .expect("apply append_node_instruction");
    }

    let nodes_json = query_text(
        &env,
        "SELECT nodes_json FROM workflow_definitions WHERE id = ?1",
        env.workflow_id,
    );
    let updated_nodes = decode_workflow_nodes(&nodes_json).unwrap();
    let find_node = |id: &str| updated_nodes.iter().find(|n| n.id == id).unwrap();
    assert!(find_node("n_empty").require_confirm_after);
    assert_eq!(find_node("n_empty").instruction, suffix);
    assert_eq!(
        find_node("n_existing").instruction,
        format!("Implement feature.\n{suffix}")
    );
    assert_eq!(
        find_node("n_idem").instruction,
        format!("Keep existing.\n{suffix}")
    );
    assert_eq!(
        query_text(
            &env,
            "SELECT snapshot_json FROM workflow_runs WHERE id = ?1",
            run_id
        ),
        snapshot_before
    );
}

#[test]
fn generate_retro_report_rejects_missing_workflow_definition_id() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    let err = generate_retro_report(
        &env.conn,
        GenerateRetroReportInput {
            project_id: 1,
            workflow_definition_id: Some(999_999),
            run_id: None,
        },
        1_000,
    )
    .expect_err("nonexistent workflow_definition_id must fail");
    assert_eq!(err.reason.as_deref(), Some("workflowDefinitionNotFound"));
}
