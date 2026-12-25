use rusqlite::params;

use super::run_eval::evaluate_and_persist_run_eval;
use super::run_eval_anchor::{
    anchor_config, insert_snippet_at_anchor, parse_instruction_anchors,
    pick_default_instruction_suffix,
};
use super::run_eval_recommendations::{
    build_recommendations, merge_preserved_applied_recommendations,
};
use crate::db::workflow_node_codec::{decode_workflow_nodes, encode_workflow_nodes};
use crate::features::workflow::engine::runtime_test_fixtures::{
    make_node, setup_env_with_nodes, TestRuntimeEnv,
};
use crate::features::workflow::templates::builtin_workflow_templates;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{
    RunEvalRecommendation, RunEvalRecommendationKind, TelemetryOutcome,
};
use crate::types::workflow_run::WorkflowWorkspaceMode;

pub(super) fn query_text(env: &TestRuntimeEnv, sql: &str, id: i64) -> String {
    env.conn.query_row(sql, params![id], |r| r.get(0)).unwrap()
}

pub(super) fn insert_tel(
    env: &TestRuntimeEnv,
    run_id: i64,
    nid: &str,
    failed_calls: i64,
    rework: i64,
    outcome: TelemetryOutcome,
) {
    env.conn
        .execute(
            "INSERT INTO workflow_run_node_telemetry (
                run_id, node_id, attempt, session_id, team_member_id, agent_type,
                processing_ms, token_input, token_output, token_cache,
                tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                outcome, started_at, finished_at
             ) VALUES (?1, ?2, 1, 801, ?3, 'claude', 12000, 1000, 500, 0, 10, ?4, ?5, NULL, ?6, 1000, 5000)",
            params![
                run_id,
                nid,
                env.member_id,
                failed_calls,
                rework,
                outcome.as_db_str()
            ],
        )
        .unwrap();
}

pub(super) fn fullstack_dev_instruction() -> String {
    let tpls = builtin_workflow_templates().expect("builtin templates");
    tpls.iter()
        .find(|t| t.key == "fullstack")
        .and_then(|t| t.nodes.iter().find(|n| n.id == "nd-dev"))
        .expect("fullstack nd-dev template node")
        .instruction
        .clone()
}

#[test]
fn parse_instruction_anchors_handles_builtin_zh_markdown_secondary_and_doc_tail() {
    let cfg = anchor_config();
    let zh_tpl = fullstack_dev_instruction();
    let tpl_opts = parse_instruction_anchors(&zh_tpl);
    assert!(tpl_opts
        .iter()
        .any(|o| o.id == "anchor:handoff" && o.recommended && o.anchor_kind == "handoff"));
    assert!(tpl_opts.iter().any(|o| o.id == "anchor:execution"));
    assert_eq!(tpl_opts.last().unwrap().id, "doc_tail");

    let closing = cfg.rules.iter().find(|r| r.id == "anchor:closing").unwrap();
    let handoff = cfg.rules.iter().find(|r| r.id == "anchor:handoff").unwrap();
    let md_check = cfg
        .rules
        .iter()
        .find(|r| r.id == "anchor:md_checklist")
        .unwrap();
    let md_and_tier1 = format!(
        "{}Extra\nignored\n\n{}\n- a\n\n{}\ndone.\n\n{}handoff.",
        md_check.prefix, md_check.prefix, closing.prefix, handoff.prefix
    );
    let opts = parse_instruction_anchors(&md_and_tier1);
    assert!(opts
        .iter()
        .any(|o| o.id == "anchor:closing" && o.recommended));
    assert!(opts
        .iter()
        .any(|o| o.id == "anchor:handoff" && !o.recommended));
    assert!(opts
        .iter()
        .any(|o| o.id == "anchor:md_checklist" && !o.recommended));
    let (inserted, did_insert) =
        insert_snippet_at_anchor(&md_and_tier1, "- b", "anchor:md_checklist").unwrap();
    assert!(did_insert);
    assert!(inserted.contains(&format!(
        "{}\n- a\n- b\n\n{}",
        md_check.prefix, closing.prefix
    )));

    let t_loop = cfg
        .rules
        .iter()
        .find(|r| r.id == "anchor:ticket_loop")
        .unwrap();
    let exec = cfg
        .rules
        .iter()
        .find(|r| r.id == "anchor:execution")
        .unwrap();
    let steps = cfg.rules.iter().find(|r| r.id == "anchor:steps").unwrap();
    let tier2 = format!(
        "{}) body\n{} a\n\n{} b",
        t_loop.prefix, steps.prefix, exec.prefix
    );
    let opts2 = parse_instruction_anchors(&tier2);
    assert!(opts2
        .iter()
        .any(|o| o.id == "anchor:ticket_loop" && o.recommended));
    assert!(opts2.iter().any(|o| o.id == "anchor:execution"));
    assert!(opts2.iter().any(|o| o.id == "anchor:steps"));

    let plain = "line one\nline two\n\n";
    let opts_plain = parse_instruction_anchors(plain);
    assert_eq!(opts_plain.len(), 1);
    assert_eq!(opts_plain[0].id, "doc_tail");
    assert!(opts_plain[0].recommended);
    let (tail_out, tail_ins) = insert_snippet_at_anchor(plain, "tail note", "doc_tail").unwrap();
    assert!(tail_ins);
    assert_eq!(tail_out, "line one\nline two\ntail note");

    let empty_opts = parse_instruction_anchors("   ");
    assert_eq!(empty_opts[0].id, "doc_tail");
    assert!(empty_opts[0].recommended);
    let dup = insert_snippet_at_anchor("keep\ndup item", "  dup item  ", "doc_tail").unwrap();
    assert!(!dup.1);
    assert_eq!(dup.0, "keep\ndup item");
    assert_eq!(
        pick_default_instruction_suffix(&zh_tpl),
        cfg.default_instruction_suffix_zh
    );
    assert_eq!(
        pick_default_instruction_suffix("plain english"),
        cfg.default_instruction_suffix_en
    );
}

#[test]
fn cr_normal_rework_suppressed_and_thresholds_and_template_dedup_enforced() {
    let cfg = anchor_config();
    let zh_dedup = cfg.dedup_phrase_groups[0].join(" ");
    let env = setup_env_with_nodes(|mid| {
        let mut dev = make_node("nd-dev", "Dev", WorkflowNodeType::Agent, Some(mid));
        dev.max_reworks = 1;
        dev.instruction = zh_dedup.clone();
        let mut cr_normal = make_node("nd-cr", "Code Review", WorkflowNodeType::Agent, Some(mid));
        cr_normal.reject_to_node_id = Some("nd-dev".to_string());
        cr_normal.max_reworks = 1;
        let mut cr_limit = make_node("nd-cr-lim", "ReReview", WorkflowNodeType::Agent, Some(mid));
        cr_limit.reject_to_node_id = Some("nd-dev".to_string());
        cr_limit.max_reworks = 1;
        let mut dev_hi = make_node("nd-hi", "Integration", WorkflowNodeType::Agent, Some(mid));
        dev_hi.max_reworks = 2;
        dev_hi.require_confirm_after = false;
        dev_hi.instruction = fullstack_dev_instruction();
        vec![dev, cr_normal, cr_limit, dev_hi]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 5000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', waiting_reason = 'rework_limit_exceeded', rework_count = 1 WHERE run_id = ?1 AND node_id = 'nd-cr-lim'",
            params![run_id],
        )
        .unwrap();
    insert_tel(&env, run_id, "nd-cr", 2, 1, TelemetryOutcome::Rework);
    insert_tel(&env, run_id, "nd-dev", 4, 0, TelemetryOutcome::Succeeded);
    insert_tel(
        &env,
        run_id,
        "nd-cr-lim",
        0,
        1,
        TelemetryOutcome::WaitingApproval,
    );
    insert_tel(&env, run_id, "nd-hi", 5, 0, TelemetryOutcome::Succeeded);

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let eval = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000).unwrap();
    let has = |kind: RunEvalRecommendationKind, nid: &str| {
        eval.recommendations
            .iter()
            .any(|r| r.kind == kind && r.target_node_id.as_deref() == Some(nid))
    };
    assert!(eval
        .recommendations
        .iter()
        .all(|r| r.target_node_id.as_deref() != Some("nd-cr")));
    assert!(!has(
        RunEvalRecommendationKind::EnableRequireConfirmAfter,
        "nd-dev"
    ));
    assert!(!has(
        RunEvalRecommendationKind::AppendNodeInstruction,
        "nd-dev"
    ));
    assert!(has(
        RunEvalRecommendationKind::IncreaseMaxReworks,
        "nd-cr-lim"
    ));
    assert!(has(
        RunEvalRecommendationKind::EnableRequireConfirmAfter,
        "nd-cr-lim"
    ));
    assert!(has(
        RunEvalRecommendationKind::EnableRequireConfirmAfter,
        "nd-hi"
    ));
    assert!(!has(RunEvalRecommendationKind::IncreaseMaxReworks, "nd-hi"));

    let hi_append = eval
        .recommendations
        .iter()
        .find(|r| {
            r.target_node_id.as_deref() == Some("nd-hi")
                && r.kind == RunEvalRecommendationKind::AppendNodeInstruction
        })
        .unwrap();
    assert_eq!(
        hi_append
            .payload
            .get("instructionSuffix")
            .and_then(|v| v.as_str()),
        Some(cfg.default_instruction_suffix_zh.as_str())
    );
    assert_eq!(
        hi_append.payload.get("fieldKey").and_then(|v| v.as_str()),
        Some("instruction")
    );
    assert_eq!(
        hi_append
            .payload
            .get("failedCalls")
            .and_then(|v| v.as_i64()),
        Some(5)
    );

    let cr_lim_rec = eval
        .recommendations
        .iter()
        .find(|r| {
            r.target_node_id.as_deref() == Some("nd-cr-lim")
                && r.kind == RunEvalRecommendationKind::IncreaseMaxReworks
        })
        .unwrap();
    assert_eq!(
        cr_lim_rec.payload.get("nodeName").and_then(|v| v.as_str()),
        Some("ReReview")
    );
    assert_eq!(
        cr_lim_rec
            .payload
            .get("waitingReason")
            .and_then(|v| v.as_str()),
        Some("rework_limit_exceeded")
    );

    let applied_old = RunEvalRecommendation {
        applied: true,
        applied_at: Some(1234),
        ..cr_lim_rec.clone()
    };
    let merged = merge_preserved_applied_recommendations(
        Vec::new(),
        Some(&serde_json::to_string(&vec![applied_old]).unwrap()),
    );
    assert_eq!(merged.len(), 1);
    assert!(merged[0].applied);
    assert_eq!(merged[0].applied_at, Some(1234));
}

#[test]
fn cr_guardrails_template_override_and_dispatch_round_bounds() {
    let env = setup_env_with_nodes(|mid| {
        let mut dev = make_node("nd-dev", "Dev", WorkflowNodeType::Agent, Some(mid));
        dev.instruction = "plain instruction".to_string();
        let mut cr_zero = make_node("nd-cr-zero", "ZeroCR", WorkflowNodeType::Agent, Some(mid));
        cr_zero.reject_to_node_id = Some("nd-dev".to_string());
        cr_zero.max_reworks = 0;
        let mut cr_calls = make_node("nd-cr-calls", "CallsCR", WorkflowNodeType::Agent, Some(mid));
        cr_calls.reject_to_node_id = Some("nd-dev".to_string());
        cr_calls.max_reworks = 2;
        cr_calls.instruction = "plain instruction".to_string();
        let mut cr_fail = make_node("nd-cr-fail", "FailCR", WorkflowNodeType::Agent, Some(mid));
        cr_fail.reject_to_node_id = Some("nd-dev".to_string());
        cr_fail.max_reworks = 2;
        cr_fail.require_confirm_after = false;
        cr_fail.instruction = "plain instruction".to_string();
        let mut rw_tpl = make_node("nd-rw-tpl", "RwTpl", WorkflowNodeType::Agent, Some(mid));
        rw_tpl.max_reworks = 1;
        rw_tpl.instruction = "plain instruction".to_string();
        let mut cf_tpl = make_node("nd-cf-tpl", "CfTpl", WorkflowNodeType::Agent, Some(mid));
        cf_tpl.max_reworks = 2;
        cf_tpl.require_confirm_after = false;
        cf_tpl.instruction = "plain instruction".to_string();
        vec![dev, cr_zero, cr_calls, cr_fail, rw_tpl, cf_tpl]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 5000 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', rework_count = 1 WHERE run_id = ?1 AND node_id = 'nd-rw-tpl'",
            params![run_id],
        )
        .unwrap();
    let raw_nodes = query_text(
        &env,
        "SELECT nodes_json FROM workflow_definitions WHERE id = ?1",
        env.workflow_id,
    );
    let mut tpl_nodes = decode_workflow_nodes(&raw_nodes).unwrap();
    for node in &mut tpl_nodes {
        if node.id == "nd-rw-tpl" {
            node.max_reworks = 2;
        } else if node.id == "nd-cf-tpl" {
            node.require_confirm_after = true;
        }
    }
    env.conn
        .execute(
            "UPDATE workflow_definitions SET nodes_json = ?1 WHERE id = ?2",
            params![encode_workflow_nodes(&tpl_nodes).unwrap(), env.workflow_id],
        )
        .unwrap();

    insert_tel(
        &env,
        run_id,
        "nd-cr-zero",
        0,
        0,
        TelemetryOutcome::Succeeded,
    );
    insert_tel(
        &env,
        run_id,
        "nd-cr-calls",
        3,
        0,
        TelemetryOutcome::Succeeded,
    );
    insert_tel(&env, run_id, "nd-cr-fail", 0, 0, TelemetryOutcome::Failed);
    insert_tel(&env, run_id, "nd-rw-tpl", 0, 1, TelemetryOutcome::Rework);
    insert_tel(&env, run_id, "nd-cf-tpl", 5, 0, TelemetryOutcome::Succeeded);

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let eval = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000).unwrap();
    let has = |kind: RunEvalRecommendationKind, nid: &str| {
        eval.recommendations
            .iter()
            .any(|r| r.kind == kind && r.target_node_id.as_deref() == Some(nid))
    };
    assert!(!has(
        RunEvalRecommendationKind::IncreaseMaxReworks,
        "nd-cr-zero"
    ));
    assert!(has(
        RunEvalRecommendationKind::AppendNodeInstruction,
        "nd-cr-calls"
    ));
    assert!(!has(
        RunEvalRecommendationKind::EnableRequireConfirmAfter,
        "nd-cr-calls"
    ));
    assert!(has(
        RunEvalRecommendationKind::EnableRequireConfirmAfter,
        "nd-cr-fail"
    ));
    assert!(has(
        RunEvalRecommendationKind::AppendNodeInstruction,
        "nd-cr-fail"
    ));
    assert!(!has(
        RunEvalRecommendationKind::IncreaseMaxReworks,
        "nd-rw-tpl"
    ));
    assert!(!has(
        RunEvalRecommendationKind::EnableRequireConfirmAfter,
        "nd-cf-tpl"
    ));
    assert!(has(
        RunEvalRecommendationKind::AppendNodeInstruction,
        "nd-cf-tpl"
    ));

    let capped_recs = build_recommendations(&fresh, &[], true, None, Some(20));
    assert!(capped_recs
        .iter()
        .all(|r| r.kind != RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds));

    let snapshot_rounds = fresh.run.snapshot.execution.team.max_dispatch_rounds;
    let override_rounds = if snapshot_rounds == 12 { 10 } else { 12 };
    let override_recs = build_recommendations(&fresh, &[], true, None, Some(override_rounds));
    let team_rec = override_recs
        .iter()
        .find(|r| r.kind == RunEvalRecommendationKind::AdjustTeamMaxDispatchRounds)
        .expect("team dispatch rounds recommendation");
    assert_eq!(
        team_rec
            .payload
            .get("currentRounds")
            .and_then(|v| v.as_i64()),
        Some(override_rounds)
    );
    assert_eq!(
        team_rec
            .payload
            .get("maxDispatchRounds")
            .and_then(|v| v.as_i64()),
        Some(override_rounds + 2)
    );
}
