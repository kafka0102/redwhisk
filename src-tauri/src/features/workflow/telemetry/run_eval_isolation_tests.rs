use rusqlite::params;

use super::run_eval::evaluate_and_persist_run_eval;
use crate::features::workflow::engine::runtime_test_fixtures::{
    make_node, setup_env_with_nodes, TestRuntimeEnv,
};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{RunEvalDimensionKey, WorkflowRunEvalRecord};
use crate::types::workflow_run::{WorkflowRunEventType, WorkflowWorkspaceMode};

fn dim_score(eval: &WorkflowRunEvalRecord, key: RunEvalDimensionKey) -> i64 {
    eval.dimensions
        .iter()
        .find(|d| d.key == key)
        .unwrap_or_else(|| panic!("missing dimension {key:?}"))
        .score
}

fn insert_ev(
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

fn mark_run_completed(env: &TestRuntimeEnv, run_id: i64, issue_status: &str) {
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

#[test]
fn delivery_outcome_and_error_recovery_isolate_terminal_and_issue_statuses() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;

    // Cancelled Run -> delivery_outcome=0, error_recovery=20
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'cancelled', finished_at = 5000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let cancelled = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000).unwrap();
    assert_eq!(
        dim_score(&cancelled, RunEvalDimensionKey::DeliveryOutcome),
        0
    );
    assert_eq!(
        dim_score(&cancelled, RunEvalDimensionKey::ErrorRecovery),
        20
    );

    // Failed Run without failed nodes -> delivery_outcome=10
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'failed' WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let failed = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_100).unwrap();
    assert_eq!(dim_score(&failed, RunEvalDimensionKey::DeliveryOutcome), 10);

    // Completed Run with unresolved failed node -> delivery_outcome=10, error_recovery=20, fallback anomaly=-25
    mark_run_completed(&env, run_id, "completed");
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'failed', summary = 'boom' WHERE run_id = ?1 AND node_id = 'n0'",
            params![run_id],
        )
        .unwrap();
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let unresolved = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_200).unwrap();
    assert_eq!(
        dim_score(&unresolved, RunEvalDimensionKey::DeliveryOutcome),
        10
    );
    assert_eq!(
        dim_score(&unresolved, RunEvalDimensionKey::ErrorRecovery),
        20
    );
    assert_eq!(dim_score(&unresolved, RunEvalDimensionKey::ControlFlow), 75);
    assert_eq!(
        dim_score(&unresolved, RunEvalDimensionKey::DeliveryCompleteness),
        0
    );

    // Completed Run with issue status cancelled (0) / running (15) / missing (15)
    mark_run_completed(&env, run_id, "cancelled");
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    assert_eq!(
        dim_score(
            &evaluate_and_persist_run_eval(&env.conn, &fresh, 6_300).unwrap(),
            RunEvalDimensionKey::DeliveryOutcome
        ),
        60
    );
    mark_run_completed(&env, run_id, "running");
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    assert_eq!(
        dim_score(
            &evaluate_and_persist_run_eval(&env.conn, &fresh, 6_400).unwrap(),
            RunEvalDimensionKey::DeliveryOutcome
        ),
        75
    );
    let mut missing_issue = fresh.clone();
    missing_issue.run.issue_id = 999_999;
    let missing_eval = evaluate_and_persist_run_eval(&env.conn, &missing_issue, 6_500).unwrap();
    let outcome_dim = missing_eval
        .dimensions
        .iter()
        .find(|d| d.key == RunEvalDimensionKey::DeliveryOutcome)
        .unwrap();
    assert_eq!(outcome_dim.score, 75);
    assert!(outcome_dim.detail.contains("issueStatus=missing"));
}

#[test]
fn human_override_isolates_node_id_attempt_event_type_and_gate_result_branches() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid)),
            make_node("n1", "Verify", WorkflowNodeType::Script, None),
        ]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    mark_run_completed(&env, run_id, "completed");

    // 正例：n0 attempt=2 正常 pass + 人工 approve，仅在 n0 attempt=1 与 n1 attempt=2 有 NodeFailed，不应误判 n0 兜底。
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET attempt = 2, gate_decision = 'approve', gate_result_json = '{\"decision\":\"pass\"}' WHERE run_id = ?1 AND node_id = 'n0'",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET attempt = 2 WHERE run_id = ?1 AND node_id = 'n1'",
            params![run_id],
        )
        .unwrap();
    insert_ev(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::NodeFailed,
        1,
        r#"{"reason":"old attempt"}"#,
        1000,
    );
    insert_ev(
        &env,
        run_id,
        Some("n1"),
        WorkflowRunEventType::NodeFailed,
        2,
        r#"{"reason":"other node"}"#,
        1100,
    );
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let eval_clean = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000).unwrap();
    assert_eq!(
        dim_score(&eval_clean, RunEvalDimensionKey::DeliveryOutcome),
        100
    );

    // 负例：n0 无 gate_result 且只有其他节点/attempt 的 require_confirm_after，或非 GateWaiting 事件 / approval_gate -> 判兜底 25+40=65。
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET gate_result_json = NULL WHERE run_id = ?1 AND node_id = 'n0'",
            params![run_id],
        )
        .unwrap();
    insert_ev(
        &env,
        run_id,
        Some("n1"),
        WorkflowRunEventType::GateWaiting,
        2,
        r#"{"waitingReason":"require_confirm_after"}"#,
        1200,
    );
    insert_ev(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::GateWaiting,
        1,
        r#"{"waitingReason":"require_confirm_after"}"#,
        1300,
    );
    insert_ev(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::NodeSucceeded,
        2,
        r#"{"waitingReason":"require_confirm_after"}"#,
        1400,
    );
    insert_ev(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::GateWaiting,
        2,
        r#"{"waitingReason":"approval_gate"}"#,
        1500,
    );
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    assert_eq!(
        dim_score(
            &evaluate_and_persist_run_eval(&env.conn, &fresh, 6_100).unwrap(),
            RunEvalDimensionKey::DeliveryOutcome
        ),
        65
    );

    // 正例：补上 n0 attempt=2 的 GateWaiting(require_confirm_after) 后，无 gate_result 仍豁免为正常通过 100。
    insert_ev(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::GateWaiting,
        2,
        r#"{"waitingReason":"require_confirm_after"}"#,
        1600,
    );
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    assert_eq!(
        dim_score(
            &evaluate_and_persist_run_eval(&env.conn, &fresh, 6_200).unwrap(),
            RunEvalDimensionKey::DeliveryOutcome
        ),
        100
    );

    // 负例：gate_result["decision"] == "rework" 即使无异常事件仍判人工兜底 65。
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET gate_result_json = '{\"decision\":\"rework\"}' WHERE run_id = ?1 AND node_id = 'n0'",
            params![run_id],
        )
        .unwrap();
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    assert_eq!(
        dim_score(
            &evaluate_and_persist_run_eval(&env.conn, &fresh, 6_300).unwrap(),
            RunEvalDimensionKey::DeliveryOutcome
        ),
        65
    );
}

#[test]
fn gate_waiting_anomalies_circuit_breaker_and_completeness_isolate_each_subcondition() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("p0", "Plan", WorkflowNodeType::Interactive, Some(mid)),
            make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid)),
            make_node("n1", "SkipMe", WorkflowNodeType::Agent, Some(mid)),
            make_node("a0", "Approve", WorkflowNodeType::Approval, Some(mid)),
        ]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    mark_run_completed(&env, run_id, "completed");
    // 排除 Interactive/Approval 与 Skipped；唯一关键节点 n0 无 summary 但有 artifacts -> 100。
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET summary = NULL WHERE run_id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'skipped' WHERE run_id = ?1 AND node_id = 'n1'",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET gate_result_json = '{\"artifacts\":[\"out.md\"]}' WHERE run_id = ?1 AND node_id = 'n0'",
            params![run_id],
        )
        .unwrap();
    // 剔除 rework_limit_exceeded / approval_gate / require_confirm_after 与非 GateWaiting 事件。
    for (etype, reason) in [
        (WorkflowRunEventType::GateWaiting, "rework_limit_exceeded"),
        (WorkflowRunEventType::GateWaiting, "approval_gate"),
        (WorkflowRunEventType::GateWaiting, "require_confirm_after"),
        (WorkflowRunEventType::NodeSucceeded, "agent_human"),
    ] {
        insert_ev(
            &env,
            run_id,
            Some("n0"),
            etype,
            1,
            &format!(r#"{{"waitingReason":"{reason}"}}"#),
            2000,
        );
    }
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let clean = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000).unwrap();
    assert_eq!(dim_score(&clean, RunEvalDimensionKey::ControlFlow), 100);
    assert_eq!(
        dim_score(&clean, RunEvalDimensionKey::DeliveryCompleteness),
        100
    );

    // 仅节点 waiting_reason = directive_circuit_breaker（无 cb 事件）仍扣 error_recovery 25。
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET waiting_reason = 'directive_circuit_breaker' WHERE run_id = ?1 AND node_id = 'n0'",
            params![run_id],
        )
        .unwrap();
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let cb_node = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_100).unwrap();
    assert_eq!(dim_score(&cb_node, RunEvalDimensionKey::ErrorRecovery), 75);

    // 仅 cb 事件（清掉节点 waiting_reason）+ invalid_reject_target 扣 control_flow 与 error_recovery（触底 40）。
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET waiting_reason = NULL WHERE run_id = ?1 AND node_id = 'n0'",
            params![run_id],
        )
        .unwrap();
    insert_ev(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::CircuitBreakerTripped,
        1,
        r#"{}"#,
        2100,
    );
    insert_ev(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::GateWaiting,
        1,
        r#"{"waitingReason":"invalid_reject_target"}"#,
        2200,
    );
    insert_ev(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::NodeFailed,
        1,
        r#"{}"#,
        2300,
    );
    insert_ev(
        &env,
        run_id,
        Some("n0"),
        WorkflowRunEventType::NodeFailed,
        1,
        r#"{}"#,
        2400,
    );
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let heavy = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_200).unwrap();
    assert_eq!(dim_score(&heavy, RunEvalDimensionKey::ErrorRecovery), 40);
    assert_eq!(dim_score(&heavy, RunEvalDimensionKey::ControlFlow), 0);
}

#[test]
fn human_override_triggers_on_same_attempt_anomaly_events_even_when_gate_passed() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    mark_run_completed(&env, run_id, "completed");
    env.conn
        .execute(
            "UPDATE workflow_run_nodes
             SET attempt = 2, gate_decision = 'approve', gate_result_json = '{\"decision\":\"pass\"}'
             WHERE run_id = ?1 AND node_id = 'n0'",
            params![run_id],
        )
        .unwrap();

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let baseline = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000).unwrap();
    assert_eq!(
        dim_score(&baseline, RunEvalDimensionKey::DeliveryOutcome),
        100
    );
    assert_eq!(
        dim_score(&baseline, RunEvalDimensionKey::DeliveryCompleteness),
        100
    );

    let cases = [
        ("node_failed", WorkflowRunEventType::NodeFailed, "{}"),
        (
            "circuit_breaker_tripped",
            WorkflowRunEventType::CircuitBreakerTripped,
            "{}",
        ),
        (
            "rework_limit_exceeded",
            WorkflowRunEventType::GateWaiting,
            r#"{"waitingReason":"rework_limit_exceeded"}"#,
        ),
        (
            "agent_human",
            WorkflowRunEventType::GateWaiting,
            r#"{"waitingReason":"agent_human"}"#,
        ),
        (
            "invalid_reject_target",
            WorkflowRunEventType::GateWaiting,
            r#"{"waitingReason":"invalid_reject_target"}"#,
        ),
        (
            "directive_circuit_breaker",
            WorkflowRunEventType::GateWaiting,
            r#"{"waitingReason":"directive_circuit_breaker"}"#,
        ),
    ];

    for (idx, (label, event_type, payload)) in cases.into_iter().enumerate() {
        env.conn
            .execute(
                "DELETE FROM workflow_run_events WHERE run_id = ?1",
                params![run_id],
            )
            .unwrap();
        insert_ev(
            &env,
            run_id,
            Some("n0"),
            event_type,
            2,
            payload,
            6_100 + idx as i64,
        );
        let eval = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_200 + idx as i64).unwrap();
        assert_eq!(
            dim_score(&eval, RunEvalDimensionKey::DeliveryOutcome),
            65,
            "case {label}: expected human override gate_part=25 + issue completed=40"
        );
        assert_eq!(
            dim_score(&eval, RunEvalDimensionKey::DeliveryCompleteness),
            0,
            "case {label}: expected human override node excluded from delivery_completeness"
        );
    }
}
