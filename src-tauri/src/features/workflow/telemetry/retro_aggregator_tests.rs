use std::fs;

use rusqlite::params;

use super::retro_aggregator::{build_deep_dive_prompt, generate_retro_report, list_retro_reports};
use crate::features::workflow::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{
    GenerateRetroReportInput, ListRetroReportsInput, RetroDimensionKey, RetroScope,
};
use crate::types::workflow_run::WorkflowWorkspaceMode;

fn insert_session_row(
    conn: &rusqlite::Connection,
    session_id: i64,
    number: i64,
    log_path: &str,
    runtime_log_path: Option<&str>,
) {
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, issue_id, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, log_path, runtime_log_path,
            last_active_at, started_at, number, display_mode, del
         ) VALUES (?1, 1, 10, 1, 'closed', 'none', '/tmp', 'claude', '', ?2, ?3, 100, 100, ?4, 'json', 0)",
        params![session_id, log_path, runtime_log_path, number],
    )
    .unwrap();
}

#[test]
fn retro_skips_clean_sessions_without_reading_logs_and_analyzes_only_high_friction() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let run_id = detail.run.id;

    let clean_log_1 = env.data_dir.join("clean_1.log");
    let clean_log_2 = env.data_dir.join("clean_2.log");
    let dirty_log = env.data_dir.join("dirty.log");
    // 干净 session 日志故意包含特征词与密钥；若被读取就会污染结果或暴露 marker
    fs::write(
        &clean_log_1,
        "CLEAN_MARKER_NEVER_READ_1 cargo test failed AGENTS.md missing sk-clean123456\n",
    )
    .unwrap();
    fs::write(
        &clean_log_2,
        "CLEAN_MARKER_NEVER_READ_2 permission denied mul_clean_token_999\n",
    )
    .unwrap();
    fs::write(
        &dirty_log,
        "Error: cargo test failed in module auth\nrework requested due to missing AGENTS.md rule\n",
    )
    .unwrap();

    insert_session_row(&env.conn, 501, 501, &clean_log_1.to_string_lossy(), None);
    insert_session_row(&env.conn, 502, 502, &clean_log_2.to_string_lossy(), None);
    insert_session_row(&env.conn, 503, 503, &dirty_log.to_string_lossy(), None);

    // 2 clean sessions + 1 high-friction session
    for (attempt, sid, rework, failed_calls, ms, outcome) in [
        (1, 501, 0, 1, 12_000, "succeeded"),
        (2, 502, 0, 2, 299_999, "succeeded"),
        (3, 503, 1, 4, 300_000, "rework"),
    ] {
        env.conn
            .execute(
                "INSERT INTO workflow_run_node_telemetry (
                    run_id, node_id, attempt, session_id, team_member_id, agent_type,
                    processing_ms, token_input, token_output, token_cache,
                    tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                    outcome, started_at, finished_at
                 ) VALUES (?1, 'n0', ?2, ?3, ?4, 'claude', ?5, 1000, 500, 0, 10, ?6, ?7, NULL, ?8, 100, 200)",
                params![run_id, attempt, sid, env.member_id, ms, failed_calls, rework, outcome],
            )
            .unwrap();
    }

    let report = generate_retro_report(
        &env.conn,
        GenerateRetroReportInput {
            project_id: 1,
            workflow_definition_id: Some(env.workflow_id),
            run_id: Some(run_id),
        },
        10_000,
    )
    .expect("generate retro report");

    assert_eq!(report.scope, RetroScope::SingleRun);
    assert_eq!(report.analyzed_session_count, 1);
    assert_eq!(report.skipped_clean_session_count, 2);
    assert_eq!(report.dimensions.len(), 7);

    let serialized = serde_json::to_string(&report).unwrap();
    assert!(!serialized.contains("CLEAN_MARKER_NEVER_READ_1"));
    assert!(!serialized.contains("CLEAN_MARKER_NEVER_READ_2"));
    assert!(!serialized.contains("sk-clean123456"));
    assert!(!serialized.contains("mul_clean_token_999"));

    let listed = list_retro_reports(
        &env.conn,
        ListRetroReportsInput {
            project_id: 1,
            workflow_definition_id: None,
            run_id: Some(run_id),
            limit: Some(10),
        },
    )
    .unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, report.id);
}

#[test]
fn retro_redacts_secrets_caps_80_lines_and_deduplicates_7_dimensions() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let run_id = detail.run.id;

    let log_a = env.data_dir.join("hf_a.log");
    let log_b = env.data_dir.join("hf_b.log");

    // 超过 80 行：前 90 行是早期的普通/噪音行（带 OLD_LINE_IGNORED_001），后 30 行才是高摩擦尾部与异常
    let mut lines_a = Vec::new();
    for i in 0..90 {
        lines_a.push(format!("info step {i} OLD_LINE_IGNORED_{i:03}"));
    }
    lines_a.push("error: vitest failed on src/app.tsx with sk-secret and mul_token".to_string());
    lines_a.push("fatal: no such file or directory: src/missing.ts".to_string());
    lines_a.push("AGENTS.md missing project command rule".to_string());
    lines_a.push("convention naming camelCase conflict".to_string());
    lines_a.push("tool permission denied exit code 1".to_string());
    lines_a.push("gate reject rework triggered".to_string());
    lines_a.push("panic timeout circuit breaker tripped".to_string());
    fs::write(&log_a, lines_a.join("\n")).unwrap();

    fs::write(
        &log_b,
        "error: vitest failed on src/other.tsx Authorization: Bearer tok_b_123456\n",
    )
    .unwrap();

    insert_session_row(&env.conn, 601, 601, &log_a.to_string_lossy(), None);
    insert_session_row(&env.conn, 602, 602, &log_b.to_string_lossy(), None);

    for (attempt, sid) in [(1, 601), (2, 602)] {
        env.conn
            .execute(
                "INSERT INTO workflow_run_node_telemetry (
                    run_id, node_id, attempt, session_id, team_member_id, agent_type,
                    processing_ms, token_input, token_output, token_cache,
                    tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                    outcome, started_at, finished_at
                 ) VALUES (?1, 'n0', ?2, ?3, ?4, 'claude', 350000, 1000, 500, 0, 10, 4, 1, 'test fail', 'failed', 100, 200)",
                params![run_id, attempt, sid, env.member_id],
            )
            .unwrap();
    }

    let report = generate_retro_report(
        &env.conn,
        GenerateRetroReportInput {
            project_id: 1,
            workflow_definition_id: Some(env.workflow_id),
            run_id: None,
        },
        20_000,
    )
    .unwrap();

    assert_eq!(report.scope, RetroScope::WorkflowAggregate);
    assert_eq!(report.analyzed_session_count, 2);
    assert_eq!(report.skipped_clean_session_count, 0);

    let serialized = serde_json::to_string(&report).unwrap();
    assert!(!serialized.contains("sk-secret"), "leaked sk-secret");
    assert!(!serialized.contains("mul_token"), "leaked mul_token");
    assert!(!serialized.contains("tok_b_123456"), "leaked bearer");
    assert!(serialized.contains("[REDACTED_SECRET]"));
    assert!(
        !serialized.contains("OLD_LINE_IGNORED_001"),
        "must cap log lines at 80 and not ingest early noise"
    );

    // 7 维全覆盖
    for dim in RetroDimensionKey::ALL {
        let bucket = report
            .dimensions
            .iter()
            .find(|b| b.dimension == dim)
            .expect("all 7 dimensions present");
        assert!(
            !bucket.items.is_empty(),
            "dimension {:?} should have evidence items",
            dim
        );
    }

    // AutomationChecks 下两个 session 的 vitest 失败应去重合并为 hit_session_count >= 2
    let auto_bucket = report
        .dimensions
        .iter()
        .find(|b| b.dimension == RetroDimensionKey::AutomationChecks)
        .unwrap();
    assert!(
        auto_bucket
            .items
            .iter()
            .any(|item| item.hit_session_count >= 2 && item.session_ids.len() >= 2),
        "duplicate pattern across sessions must merge: {:?}",
        auto_bucket.items
    );

    let prompt = build_deep_dive_prompt(&report);
    assert!(!prompt.contains("sk-secret"));
    assert!(!prompt.contains("mul_token"));
    assert!(prompt.contains("automation_checks") || prompt.contains("AutomationChecks"));
}
