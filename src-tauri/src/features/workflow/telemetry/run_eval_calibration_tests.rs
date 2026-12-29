use rusqlite::params;

use super::run_eval::{
    apply_run_eval_recommendation, evaluate_and_persist_run_eval, get_run_eval_by_run_id,
    refresh_terminal_run_evals_for_issue, RUN_EVAL_PASS_THRESHOLD,
};
use crate::features::workflow::engine::runtime_test_fixtures::{
    make_node, setup_env_with_nodes, TestRuntimeEnv,
};
use crate::features::workflow::eval_commands::recalculate_workflow_run_eval_in_connection;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{
    RecalculateWorkflowRunEvalInput, RunEvalDimensionKey, WorkflowRunEvalRecord,
};
use crate::types::workflow_run::{WorkflowRunEventType, WorkflowWorkspaceMode};

fn dim_score(eval: &WorkflowRunEvalRecord, key: RunEvalDimensionKey) -> i64 {
    eval.dimensions
        .iter()
        .find(|d| d.key == key)
        .unwrap_or_else(|| panic!("missing dimension {key:?}"))
        .score
}

fn insert_telemetry(
    env: &TestRuntimeEnv,
    run_id: i64,
    node_id: &str,
    tools_total: i64,
    tools_failed: i64,
    rework_triggered: i64,
) {
    env.conn
        .execute(
            "INSERT INTO workflow_run_node_telemetry (
                run_id, node_id, attempt, session_id, team_member_id, agent_type,
                processing_ms, token_input, token_output, token_cache,
                tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                outcome, started_at, finished_at
             ) VALUES (?1, ?2, 1, 101, ?3, 'claude', 900000, 200000, 100000, 0, ?4, ?5, ?6, NULL, 'succeeded', 1000, 5000)",
            params![run_id, node_id, env.member_id, tools_total, tools_failed, rework_triggered],
        )
        .unwrap();
}

fn insert_event(
    env: &TestRuntimeEnv,
    run_id: i64,
    node_id: Option<&str>,
    event_type: WorkflowRunEventType,
    attempt: i64,
    payload_json: &str,
    created_at: i64,
) {
    env.conn
        .execute(
            "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
             VALUES (?1, 10, 1, ?2, ?3, ?4, 0, ?5, ?6)",
            params![run_id, node_id, event_type.as_db_str(), attempt, payload_json, created_at],
        )
        .unwrap();
}

fn setup_completed_run(env: &TestRuntimeEnv, issue_status: &str, run_id: i64) {
    env.conn
        .execute(
            "UPDATE issues SET status = ?1 WHERE id = 10",
            params![issue_status],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 5000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', summary = 'done', finished_at = 5000 WHERE run_id = ?1",
            params![run_id],
        )
        .unwrap();
}

fn eval_with_issue_status(
    env: &TestRuntimeEnv,
    run_id: i64,
    issue_status: &str,
    now_ms: i64,
) -> WorkflowRunEvalRecord {
    env.conn
        .execute(
            "UPDATE issues SET status = ?1 WHERE id = 10",
            params![issue_status],
        )
        .unwrap();
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    evaluate_and_persist_run_eval(&env.conn, &fresh, now_ms).unwrap()
}

fn make_three_key_nodes(mid: i64) -> Vec<crate::types::workflow::WorkflowNodeConfig> {
    vec![
        make_node("n0", "Plan", WorkflowNodeType::Interactive, Some(mid)),
        make_node("n1", "Code", WorkflowNodeType::Agent, Some(mid)),
        make_node("n2", "Review", WorkflowNodeType::Agent, Some(mid)),
        make_node("n3", "Verify", WorkflowNodeType::Script, None),
        make_node("n4", "Approve", WorkflowNodeType::Approval, Some(mid)),
    ]
}

fn run_anchor_case(
    auto_reworks: i64,
    human_rejects: i64,
    tools_total: i64,
    tools_failed: i64,
    node_failed_override: bool,
) -> (WorkflowRunEvalRecord, WorkflowRunEvalRecord) {
    let env = setup_env_with_nodes(make_three_key_nodes);
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    setup_completed_run(&env, "completed", run_id);
    insert_telemetry(
        &env,
        run_id,
        "n1",
        tools_total,
        tools_failed,
        auto_reworks + human_rejects,
    );
    for i in 0..auto_reworks {
        insert_event(
            &env,
            run_id,
            Some("n2"),
            WorkflowRunEventType::Rework,
            i + 1,
            r#"{"trigger":"agent_rework","reason":"fix CR"}"#,
            2000 + i,
        );
    }
    for i in 0..human_rejects {
        insert_event(
            &env,
            run_id,
            Some("n4"),
            WorkflowRunEventType::Rework,
            1,
            r#"{"trigger":"human_reject","reason":"reject"}"#,
            3000 + i,
        );
    }
    if node_failed_override {
        env.conn
            .execute(
                "UPDATE workflow_run_nodes SET gate_decision = 'approve', gate_result_json = '{\"decision\":\"fail\"}' WHERE run_id = ?1 AND node_id = 'n1'",
                params![run_id],
            )
            .unwrap();
        insert_event(
            &env,
            run_id,
            Some("n1"),
            WorkflowRunEventType::NodeFailed,
            1,
            r#"{"reason":"crash"}"#,
            3500,
        );
    }
    let completed = eval_with_issue_status(&env, run_id, "completed", 6_000);
    let review = eval_with_issue_status(&env, run_id, "review", 7_000);
    (completed, review)
}

#[test]
fn calibrated_five_historical_runs_match_expected_scores_and_80_threshold() {
    assert_eq!(RUN_EVAL_PASS_THRESHOLD, 80);
    let (r2_done, r2_rev) = run_anchor_case(0, 0, 241, 1, false);
    assert_eq!((r2_done.total_score, r2_done.passed_threshold), (100, true));
    assert_eq!((r2_rev.total_score, r2_rev.passed_threshold), (96, true));
    assert_eq!(r2_done.dimensions.len(), 5);
    assert_eq!(
        dim_score(&r2_done, RunEvalDimensionKey::DeliveryOutcome),
        100
    );
    assert_eq!(dim_score(&r2_rev, RunEvalDimensionKey::DeliveryOutcome), 85);

    let (r3_done, r3_rev) = run_anchor_case(1, 0, 948, 9, false);
    assert_eq!((r3_done.total_score, r3_done.passed_threshold), (100, true));
    assert_eq!((r3_rev.total_score, r3_rev.passed_threshold), (95, true));
    assert_eq!(
        (r3_done.auto_rework_count, r3_done.human_reject_count),
        (1, 0)
    );

    let (r5_done, r5_rev) = run_anchor_case(1, 0, 512, 2, false);
    assert_eq!((r5_done.total_score, r5_done.passed_threshold), (100, true));
    assert_eq!((r5_rev.total_score, r5_rev.passed_threshold), (96, true));

    let (r4_done, r4_rev) = run_anchor_case(3, 1, 3819, 26, false);
    assert_eq!((r4_done.total_score, r4_done.passed_threshold), (79, false));
    assert_eq!((r4_rev.total_score, r4_rev.passed_threshold), (74, false));
    assert_eq!(
        (r4_done.auto_rework_count, r4_done.human_reject_count),
        (3, 1)
    );

    let (r1_done, r1_rev) = run_anchor_case(2, 1, 1122, 5, true);
    assert_eq!((r1_done.total_score, r1_done.passed_threshold), (61, false));
    assert_eq!((r1_rev.total_score, r1_rev.passed_threshold), (57, false));
    assert_eq!(
        dim_score(&r1_done, RunEvalDimensionKey::DeliveryOutcome),
        65
    );
    assert_eq!(dim_score(&r1_done, RunEvalDimensionKey::ControlFlow), 35);
    assert_eq!(dim_score(&r1_done, RunEvalDimensionKey::ErrorRecovery), 75);
    assert_eq!(
        dim_score(&r1_done, RunEvalDimensionKey::DeliveryCompleteness),
        67
    );

    // 正例对照：require_confirm_after 正常 pass 后人工 approve 确认，门禁分仍为 60。
    let env = setup_env_with_nodes(make_three_key_nodes);
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    setup_completed_run(&env, "completed", run_id);
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET gate_decision = 'approve', gate_result_json = '{\"decision\":\"pass\"}' WHERE run_id = ?1 AND node_id = 'n1'",
            params![run_id],
        )
        .unwrap();
    insert_event(
        &env,
        run_id,
        Some("n1"),
        WorkflowRunEventType::GateWaiting,
        1,
        r#"{"waitingReason":"require_confirm_after"}"#,
        3000,
    );
    let eval = eval_with_issue_status(&env, run_id, "completed", 6_000);
    assert_eq!(dim_score(&eval, RunEvalDimensionKey::DeliveryOutcome), 100);
    assert_eq!(dim_score(&eval, RunEvalDimensionKey::ControlFlow), 100);
    assert_eq!(
        dim_score(&eval, RunEvalDimensionKey::DeliveryCompleteness),
        100
    );
}

#[test]
fn legacy_six_dimension_row_deserializes_without_error_and_defaults_new_fields() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    let legacy_dims = r#"[
        {"key":"control_flow","weight":0.25,"score":85,"detail":"legacy"},
        {"key":"duration_efficiency","weight":0.20,"score":70,"detail":"legacy"},
        {"key":"tool_economy","weight":0.20,"score":80,"detail":"legacy"},
        {"key":"token_economy","weight":0.15,"score":90,"detail":"legacy"},
        {"key":"error_recovery","weight":0.10,"score":90,"detail":"legacy"},
        {"key":"delivery_completeness","weight":0.10,"score":100,"detail":"legacy"}
    ]"#;
    env.conn
        .execute(
            "INSERT INTO workflow_run_evals (run_id, workflow_definition_id, project_id, total_score, passed_threshold, dimensions_json, recommendations_json, summary, created_at)
             VALUES (?1, ?2, 1, 82, 1, ?3, '[]', 'legacy', 100)",
            params![run_id, env.workflow_id, legacy_dims],
        )
        .unwrap();
    let loaded = get_run_eval_by_run_id(&env.conn, run_id)
        .unwrap()
        .expect("legacy eval must deserialize");
    assert_eq!(loaded.dimensions.len(), 6);
    assert!(loaded
        .dimensions
        .iter()
        .any(|d| d.key == RunEvalDimensionKey::DurationEfficiency));
    assert!(loaded
        .dimensions
        .iter()
        .any(|d| d.key == RunEvalDimensionKey::TokenEconomy));
    assert!(loaded.blocking_by_category.is_empty());

    let raw_record = format!(
        r#"{{"id":1,"runId":{run_id},"workflowDefinitionId":1,"projectId":1,"totalScore":82,"passedThreshold":true,"dimensions":{legacy_dims},"recommendations":[],"summary":"old","createdAt":1}}"#
    );
    let parsed: WorkflowRunEvalRecord = serde_json::from_str(&raw_record).unwrap();
    assert_eq!(parsed.auto_rework_count, 0);
    assert_eq!(parsed.human_reject_count, 0);
    assert!(parsed.blocking_by_category.is_empty());
}

#[test]
fn blocking_by_category_aggregates_counts_or_blocking_items_without_double_counting() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    setup_completed_run(&env, "completed", run_id);
    // 同事件同时含 counts 与 blocking 数组时，只采用 counts 防双算，且忽略 <=0 与空白类别。
    insert_event(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::Rework,
        1,
        r#"{
            "trigger":"agent_rework",
            "blockingCategoryCounts":{"correctness":2,"docs":0,"bad":-1," ":3},
            "blocking":[{"category":"correctness","blocking":true},{"category":"spec","blocking":true}]
        }"#,
        2000,
    );
    // 无 counts 时，仅统计 blocking == true 项。
    insert_event(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::GateWaiting,
        1,
        r#"{
            "waitingReason":"rework_limit_exceeded",
            "blocking":[
                {"category":"test_quality","blocking":true},
                {"category":"docs","blocking":false},
                {"category":"correctness","blocking":true}
            ]
        }"#,
        2500,
    );
    let eval = eval_with_issue_status(&env, run_id, "completed", 6_000);
    assert_eq!(eval.blocking_by_category.get("correctness"), Some(&3));
    assert_eq!(eval.blocking_by_category.get("test_quality"), Some(&1));
    assert!(!eval.blocking_by_category.contains_key("spec"));
    assert!(!eval.blocking_by_category.contains_key("docs"));
    assert!(!eval.blocking_by_category.contains_key("bad"));
    assert!(!eval.blocking_by_category.contains_key(" "));
}

#[test]
fn recalculation_preserves_applied_recommendation_and_auto_refreshes_terminal_runs() {
    let env = setup_env_with_nodes(|mid| {
        let mut n0 = make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid));
        n0.max_reworks = 0;
        vec![n0]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    setup_completed_run(&env, "review", run_id);
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET rework_count = 1 WHERE run_id = ?1 AND node_id = 'n0'",
            params![run_id],
        )
        .unwrap();
    insert_event(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::Rework,
        1,
        r#"{"trigger":"agent_rework"}"#,
        2000,
    );
    let initial = eval_with_issue_status(&env, run_id, "review", 6_000);
    let rec_id = initial
        .recommendations
        .iter()
        .find(|r| r.id == "rec:increase_max_reworks:n0")
        .expect("rework recommendation")
        .id
        .clone();
    apply_run_eval_recommendation(&env.conn, initial.id, &rec_id, None, None, 6_500).unwrap();

    env.conn
        .execute("UPDATE issues SET status = 'completed' WHERE id = 10", [])
        .unwrap();
    refresh_terminal_run_evals_for_issue(&env.conn, 10, 7_000);
    let refreshed = get_run_eval_by_run_id(&env.conn, run_id)
        .unwrap()
        .expect("refreshed eval");
    assert_eq!(
        dim_score(&refreshed, RunEvalDimensionKey::DeliveryOutcome),
        100
    );
    let kept = refreshed
        .recommendations
        .iter()
        .find(|r| r.id == rec_id)
        .expect("recommendation retained");
    assert!(kept.applied);
    assert_eq!(kept.applied_at, Some(6_500));
}

#[test]
fn recalculate_workflow_run_eval_validates_missing_and_non_terminal() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    let missing_err = recalculate_workflow_run_eval_in_connection(
        &env.conn,
        RecalculateWorkflowRunEvalInput { run_id: 999_999 },
    )
    .expect_err("missing run must return runEvalNotFound");
    assert_eq!(missing_err.reason.as_deref(), Some("runEvalNotFound"));

    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    let non_terminal_err = recalculate_workflow_run_eval_in_connection(
        &env.conn,
        RecalculateWorkflowRunEvalInput { run_id },
    )
    .expect_err("running run must return runEvalNotTerminal");
    assert_eq!(
        non_terminal_err.reason.as_deref(),
        Some("runEvalNotTerminal")
    );

    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'failed', finished_at = 4000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    let failed_err = recalculate_workflow_run_eval_in_connection(
        &env.conn,
        RecalculateWorkflowRunEvalInput { run_id },
    )
    .expect_err("failed run must return runEvalNotTerminal");
    assert_eq!(failed_err.reason.as_deref(), Some("runEvalNotTerminal"));

    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'cancelled', finished_at = 4500 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    let cancelled_eval = recalculate_workflow_run_eval_in_connection(
        &env.conn,
        RecalculateWorkflowRunEvalInput { run_id },
    )
    .expect("cancelled run recalculation must succeed");
    assert_eq!(cancelled_eval.run_id, run_id);

    setup_completed_run(&env, "completed", run_id);
    let eval = recalculate_workflow_run_eval_in_connection(
        &env.conn,
        RecalculateWorkflowRunEvalInput { run_id },
    )
    .expect("terminal run recalculation must succeed");
    assert_eq!(eval.total_score, 100);
    assert!(eval.passed_threshold);
    assert_eq!(eval.dimensions.len(), 5);
}
