use rusqlite::params;

use super::run_eval::{apply_run_eval_recommendation, evaluate_and_persist_run_eval};
use crate::features::workflow::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{RunEvalDimensionKey, RunEvalRecommendationKind};
use crate::types::workflow_run::{WorkflowRunEventType, WorkflowWorkspaceMode};

#[test]
fn perfect_zero_rework_run_scores_100_and_passes_threshold() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid)),
            make_node("n1", "Verify", WorkflowNodeType::Script, None),
        ]
    });
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let run_id = detail.run.id;
    env.conn
        .execute("UPDATE issues SET status = 'completed' WHERE id = 10", [])
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 5000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', summary = 'Implemented feature cleanly', finished_at = 5000 WHERE run_id = ?1",
            params![run_id],
        )
        .unwrap();
    for (idx, (nid, total, failed, ms, tok_in, tok_out)) in [
        ("n0", 12, 0, 120_000, 25_000, 15_000),
        ("n1", 0, 0, 10_000, 0, 0),
    ]
    .into_iter()
    .enumerate()
    {
        env.conn
            .execute(
                "INSERT INTO workflow_run_node_telemetry (
                    run_id, node_id, attempt, session_id, team_member_id, agent_type,
                    processing_ms, token_input, token_output, token_cache,
                    tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                    outcome, started_at, finished_at
                 ) VALUES (?1, ?2, 1, ?3, ?4, 'claude', ?5, ?6, ?7, 0, ?8, ?9, 0, NULL, 'succeeded', 1000, 5000)",
                params![run_id, nid, (idx as i64) + 100, env.member_id, ms, tok_in, tok_out, total, failed],
            )
            .unwrap();
    }

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let eval = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000)
        .expect("perfect run eval must succeed");

    assert_eq!(eval.total_score, 100);
    assert!(eval.passed_threshold);
    assert_eq!(eval.dimensions.len(), 5);
    for dim in &eval.dimensions {
        assert_eq!(dim.score, 100, "dimension {:?} should be 100", dim.key);
    }
    assert!(eval.recommendations.is_empty());
}

#[test]
fn run_eval_enforces_exact_dimension_formulas_and_80_threshold_boundary() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid)),
            make_node("n1", "Review", WorkflowNodeType::Agent, Some(mid)),
        ]
    });
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let run_id = detail.run.id;

    // 精确构造 5 维得分与 80 分阈值边界：
    // DeliveryOutcome (30%): completed + issue review (60 + 25) = 85
    // ControlFlow (35%): 1 auto_rework (excess=0), 0 human_reject, 0 anomalies = 100
    // ErrorRecovery (15%): completed & no failed/cb = 100
    // ToolEconomy (15%): 100 calls, 10 failed = 90
    // DeliveryCompleteness (5%): 1 of 2 key nodes has output = 50
    // 加权 = 0.30*85 + 0.35*100 + 0.15*100 + 0.15*90 + 0.05*50
    //      = 25.5 + 35.0 + 15.0 + 13.5 + 2.5 = 91.5 -> 92 (>=80)
    env.conn
        .execute("UPDATE issues SET status = 'review' WHERE id = 10", [])
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 9000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', summary = 'done' WHERE run_id = ?1 AND node_id = 'n0'",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', summary = NULL, gate_result_json = NULL WHERE run_id = ?1 AND node_id = 'n1'",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
             VALUES (?1, 10, 1, 'n1', ?2, 1, 1, '{\"reason\":\"fix\"}', 4000)",
            params![run_id, WorkflowRunEventType::Rework.as_db_str()],
        )
        .unwrap();
    env.conn
        .execute(
            "INSERT INTO workflow_run_node_telemetry (
                run_id, node_id, attempt, session_id, team_member_id, agent_type,
                processing_ms, token_input, token_output, token_cache,
                tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                outcome, started_at, finished_at
             ) VALUES (?1, 'n0', 1, 201, ?2, 'claude', 960000, 100000, 80000, 0, 100, 10, 1, 'fix', 'rework', 1000, 9000)",
            params![run_id, env.member_id],
        )
        .unwrap();

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let eval = evaluate_and_persist_run_eval(&env.conn, &fresh, 10_000).unwrap();
    let score_of = |k: RunEvalDimensionKey| {
        eval.dimensions
            .iter()
            .find(|d| d.key == k)
            .expect("dim")
            .score
    };
    assert_eq!(score_of(RunEvalDimensionKey::DeliveryOutcome), 85);
    assert_eq!(score_of(RunEvalDimensionKey::ControlFlow), 100);
    assert_eq!(score_of(RunEvalDimensionKey::ErrorRecovery), 100);
    assert_eq!(score_of(RunEvalDimensionKey::ToolEconomy), 90);
    assert_eq!(score_of(RunEvalDimensionKey::DeliveryCompleteness), 50);
    assert_eq!(eval.total_score, 92);
    assert!(eval.passed_threshold);

    // 追加 2 次 agent_human 打断（ControlFlow -= 50 -> 50, 加权 -= 17.5 -> 74 < 80）
    for seq in 0..2 {
        env.conn
            .execute(
                "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
                 VALUES (?1, 10, 1, 'n1', ?2, 1, 1, '{\"waitingReason\":\"agent_human\",\"actionRequired\":\"help\"}', ?3)",
                params![run_id, WorkflowRunEventType::GateWaiting.as_db_str(), 4500 + seq],
            )
            .unwrap();
    }
    let eval_below = evaluate_and_persist_run_eval(&env.conn, &fresh, 11_000).unwrap();
    assert_eq!(eval_below.total_score, 74);
    assert!(!eval_below.passed_threshold);
}

#[test]
fn high_failure_circuit_breaker_run_scores_below_80_and_emits_recommendations() {
    let env = setup_env_with_nodes(|mid| {
        let mut n0 = make_node("n0", "Implement", WorkflowNodeType::Agent, Some(mid));
        n0.max_reworks = 1;
        n0.require_confirm_after = false;
        let mut n1 = make_node("n1", "Review", WorkflowNodeType::Agent, Some(mid));
        n1.reject_to_node_id = Some("n0".to_string());
        n1.max_reworks = 1;
        vec![n0, n1]
    });
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let run_id = detail.run.id;

    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'failed', finished_at = 20000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'failed', rework_count = 1, waiting_reason = 'directive_circuit_breaker' WHERE run_id = ?1 AND node_id = 'n1'",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
             VALUES (?1, 10, 1, 'n1', ?2, 1, 1, '{\"reason\":\"lint failed\"}', 5000),
                    (?1, 10, 1, NULL, ?3, 1, 0, '{\"tripReason\":\"max_dispatch_rounds\"}', 6000),
                    (?1, 10, 1, 'n1', ?4, 1, 1, '{\"waitingReason\":\"directive_circuit_breaker\"}', 7000)",
            params![
                run_id,
                WorkflowRunEventType::Rework.as_db_str(),
                WorkflowRunEventType::CircuitBreakerTripped.as_db_str(),
                WorkflowRunEventType::NodeFailed.as_db_str(),
            ],
        )
        .unwrap();
    env.conn
        .execute(
            "INSERT INTO workflow_run_node_telemetry (
                run_id, node_id, attempt, session_id, team_member_id, agent_type,
                processing_ms, token_input, token_output, token_cache,
                tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                outcome, started_at, finished_at
             ) VALUES (?1, 'n1', 1, 301, ?2, 'claude', 1500000, 220000, 90000, 0, 100, 20, 1, 'lint failed', 'failed', 1000, 20000)",
            params![run_id, env.member_id],
        )
        .unwrap();

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let eval = evaluate_and_persist_run_eval(&env.conn, &fresh, 21_000).unwrap();
    assert!(
        eval.total_score < 80,
        "expected < 80, got {}",
        eval.total_score
    );
    assert!(!eval.passed_threshold);
    let error_recovery = eval
        .dimensions
        .iter()
        .find(|d| d.key == RunEvalDimensionKey::ErrorRecovery)
        .expect("error_recovery dimension")
        .score;
    assert_eq!(error_recovery, 0);
    let kinds: Vec<RunEvalRecommendationKind> =
        eval.recommendations.iter().map(|r| r.kind).collect();
    assert!(kinds.contains(&RunEvalRecommendationKind::IncreaseMaxReworks));
    assert!(
        kinds.contains(&RunEvalRecommendationKind::EnableRequireConfirmAfter)
            || kinds.contains(&RunEvalRecommendationKind::AppendNodeInstruction)
    );
    assert!(kinds.contains(&RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds));
}

#[test]
fn apply_run_eval_recommendation_updates_template_only_preserving_snapshot_and_rejects_reapply() {
    let env = setup_env_with_nodes(|mid| {
        let mut n0 = make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid));
        n0.max_reworks = 0;
        n0.require_confirm_after = false;
        vec![n0]
    });
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let run_id = detail.run.id;
    let frozen_snapshot_before: String = env
        .conn
        .query_row(
            "SELECT snapshot_json FROM workflow_runs WHERE id = ?1",
            params![run_id],
            |r| r.get(0),
        )
        .unwrap();

    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'failed', finished_at = 5000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
             VALUES (?1, 10, 1, NULL, ?2, 1, 0, '{\"tripReason\":\"pair_ping_pong\"}', 4000)",
            params![run_id, WorkflowRunEventType::CircuitBreakerTripped.as_db_str()],
        )
        .unwrap();
    env.conn
        .execute(
            "INSERT INTO workflow_run_node_telemetry (
                run_id, node_id, attempt, session_id, team_member_id, agent_type,
                processing_ms, token_input, token_output, token_cache,
                tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                outcome, started_at, finished_at
             ) VALUES (?1, 'n0', 1, 401, ?2, 'claude', 120000, 10000, 5000, 0, 10, 4, 1, 'needs retry', 'failed', 1000, 5000)",
            params![run_id, env.member_id],
        )
        .unwrap();

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let eval = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000).unwrap();
    let rec_rework = eval
        .recommendations
        .iter()
        .find(|r| r.kind == RunEvalRecommendationKind::IncreaseMaxReworks)
        .expect("increase_max_reworks recommendation");
    let rec_rounds = eval
        .recommendations
        .iter()
        .find(|r| r.kind == RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds)
        .expect("adjust_team_max_dispatch_rounds recommendation");

    let updated =
        apply_run_eval_recommendation(&env.conn, eval.id, &rec_rework.id, None, None, 7_000)
            .expect("apply rework recommendation");
    assert!(
        updated
            .recommendations
            .iter()
            .find(|r| r.id == rec_rework.id)
            .unwrap()
            .applied
    );

    let updated_2 =
        apply_run_eval_recommendation(&env.conn, eval.id, &rec_rounds.id, None, None, 7_100)
            .expect("apply team dispatch rounds recommendation");
    assert!(
        updated_2
            .recommendations
            .iter()
            .find(|r| r.id == rec_rounds.id)
            .unwrap()
            .applied
    );

    let wf_nodes_json: String = env
        .conn
        .query_row(
            "SELECT nodes_json FROM workflow_definitions WHERE id = ?1",
            params![env.workflow_id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(wf_nodes_json.contains("\"maxReworks\":2"));

    let team_rounds: i64 = env
        .conn
        .query_row(
            "SELECT max_dispatch_rounds FROM agent_teams WHERE id = ?1",
            params![env.team_id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(team_rounds > 6);

    let frozen_snapshot_after: String = env
        .conn
        .query_row(
            "SELECT snapshot_json FROM workflow_runs WHERE id = ?1",
            params![run_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        frozen_snapshot_after, frozen_snapshot_before,
        "historical workflow_runs.snapshot_json must never be modified"
    );

    let dup_err =
        apply_run_eval_recommendation(&env.conn, eval.id, &rec_rework.id, None, None, 7_200)
            .expect_err("reapplying applied recommendation must fail");
    assert_eq!(
        dup_err.reason.as_deref(),
        Some("runEvalRecommendationAlreadyApplied")
    );
}
