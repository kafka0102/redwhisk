use rusqlite::params;

use super::run_eval::{
    apply_run_eval_recommendation, evaluate_and_persist_run_eval, preview_run_eval_recommendation,
};
use super::run_eval_anchor::{anchor_config, parse_instruction_anchors};
use super::run_eval_anchor_tests::{fullstack_dev_instruction, insert_tel, query_text};
use crate::db::workflow_node_codec::decode_workflow_nodes;
use crate::features::workflow::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{RunEvalRecommendationKind, TelemetryOutcome};
use crate::types::workflow_run::WorkflowWorkspaceMode;

#[test]
fn preview_and_apply_with_anchor_custom_snippet_errors_and_legacy_fallback() {
    let cfg = anchor_config();
    let zh_tpl = fullstack_dev_instruction();
    let exec_header = &cfg
        .rules
        .iter()
        .find(|r| r.id == "anchor:execution")
        .unwrap()
        .prefix;
    let handoff_header = &cfg
        .rules
        .iter()
        .find(|r| r.id == "anchor:handoff")
        .unwrap()
        .prefix;
    let with_blank = zh_tpl.replace(handoff_header, &format!("\n{handoff_header}"));
    assert!(with_blank.contains(exec_header));

    let env = setup_env_with_nodes(|mid| {
        let mut dev = make_node("nd-dev", "DevImpl", WorkflowNodeType::Agent, Some(mid));
        dev.instruction = with_blank.clone();
        vec![dev]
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
    insert_tel(&env, run_id, "nd-dev", 5, 0, TelemetryOutcome::Failed);

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let eval = evaluate_and_persist_run_eval(&env.conn, &fresh, 6_000).unwrap();
    let rec_id = eval
        .recommendations
        .iter()
        .find(|r| r.kind == RunEvalRecommendationKind::AppendNodeInstruction)
        .expect("append instruction rec")
        .id
        .clone();

    let tpl_before = query_text(
        &env,
        "SELECT nodes_json FROM workflow_definitions WHERE id = ?1",
        env.workflow_id,
    );
    let preview = preview_run_eval_recommendation(
        &env.conn,
        eval.id,
        &rec_id,
        Some("anchor:execution"),
        Some("  note: run focused tests.  "),
    )
    .expect("preview should succeed");
    assert_eq!(
        preview.selected_anchor_id.as_deref(),
        Some("anchor:execution")
    );
    assert_eq!(preview.position_key, "anchor_selected");
    assert_eq!(preview.impact_key, "workflow_template");
    assert_eq!(preview.field_key, "instruction");
    assert!(preview
        .anchor_options
        .iter()
        .any(|o| o.id == "anchor:handoff" && o.recommended));
    assert!(preview.anchor_options.iter().any(|o| o.id == "doc_tail"));
    assert!(preview
        .after_value
        .contains(&format!("note: run focused tests.\n\n{handoff_header}")));
    assert_eq!(
        query_text(
            &env,
            "SELECT nodes_json FROM workflow_definitions WHERE id = ?1",
            env.workflow_id
        ),
        tpl_before
    );

    let empty_preview =
        preview_run_eval_recommendation(&env.conn, eval.id, &rec_id, None, Some("   ")).unwrap();
    assert_eq!(empty_preview.after_value, empty_preview.before_value);
    assert!(!empty_preview.already_satisfied);

    assert_eq!(
        preview_run_eval_recommendation(&env.conn, 999_999, &rec_id, None, None)
            .unwrap_err()
            .reason
            .as_deref(),
        Some("runEvalNotFound")
    );
    assert_eq!(
        preview_run_eval_recommendation(&env.conn, eval.id, "rec:missing", None, None)
            .unwrap_err()
            .reason
            .as_deref(),
        Some("runEvalRecommendationNotFound")
    );
    assert_eq!(
        preview_run_eval_recommendation(&env.conn, eval.id, &rec_id, Some("anchor:nope"), None)
            .unwrap_err()
            .reason
            .as_deref(),
        Some("runEvalInvalidAnchor")
    );
    assert_eq!(
        apply_run_eval_recommendation(
            &env.conn,
            eval.id,
            &rec_id,
            Some("anchor:execution"),
            Some("   "),
            7_000
        )
        .unwrap_err()
        .reason
        .as_deref(),
        Some("runEvalInstructionSnippetEmpty")
    );
    assert_eq!(
        apply_run_eval_recommendation(
            &env.conn,
            eval.id,
            &rec_id,
            Some("anchor:nope"),
            Some("x"),
            7_000
        )
        .unwrap_err()
        .reason
        .as_deref(),
        Some("runEvalInvalidAnchor")
    );

    apply_run_eval_recommendation(
        &env.conn,
        eval.id,
        &rec_id,
        Some("anchor:execution"),
        Some("  note: run focused tests.  "),
        7_100,
    )
    .expect("apply with anchor and custom snippet");
    let updated_nodes = decode_workflow_nodes(&query_text(
        &env,
        "SELECT nodes_json FROM workflow_definitions WHERE id = ?1",
        env.workflow_id,
    ))
    .unwrap();
    assert_eq!(updated_nodes[0].instruction, preview.after_value);
    assert_eq!(
        query_text(
            &env,
            "SELECT snapshot_json FROM workflow_runs WHERE id = ?1",
            run_id
        ),
        snapshot_before
    );

    let legacy_json = serde_json::json!([
        {"id":"rec:legacy:inst","kind":"append_node_instruction","title":"legacy","description":"legacy","targetNodeId":"nd-dev","targetTeamId":null,"payload":{"instructionSuffix":cfg.default_instruction_suffix_en},"applied":false,"appliedAt":null},
        {"id":"rec:legacy:node","kind":"append_node_instruction","title":"gone","description":"gone","targetNodeId":"deleted","targetTeamId":null,"payload":{},"applied":false,"appliedAt":null},
        {"id":"rec:legacy:team","kind":"adjust_team_max_dispatch_rounds","title":"team","description":"team","targetNodeId":null,"targetTeamId":999999,"payload":{"maxDispatchRounds":8},"applied":false,"appliedAt":null}
    ]).to_string();
    env.conn
        .execute(
            "UPDATE workflow_run_evals SET recommendations_json = ?1 WHERE id = ?2",
            params![legacy_json, eval.id],
        )
        .unwrap();
    let leg_preview =
        preview_run_eval_recommendation(&env.conn, eval.id, "rec:legacy:inst", None, None).unwrap();
    assert_eq!(leg_preview.target_node_name.as_deref(), Some("DevImpl"));
    assert_eq!(leg_preview.position_key, "anchor_recommended");
    assert!(!leg_preview.field_label.is_empty());
    assert!(!leg_preview.trigger_reason.is_empty());
    assert_eq!(
        preview_run_eval_recommendation(&env.conn, eval.id, "rec:legacy:node", None, None)
            .unwrap_err()
            .reason
            .as_deref(),
        Some("workflowNodeNotFound")
    );
    assert_eq!(
        preview_run_eval_recommendation(&env.conn, eval.id, "rec:legacy:team", None, None)
            .unwrap_err()
            .reason
            .as_deref(),
        Some("agentTeamNotFound")
    );
    let inst_before = updated_nodes[0].instruction.clone();
    let dedup_applied = apply_run_eval_recommendation(
        &env.conn,
        eval.id,
        "rec:legacy:inst",
        None,
        Some("note: run focused tests."),
        7_200,
    )
    .unwrap();
    assert!(dedup_applied
        .recommendations
        .iter()
        .any(|r| r.id == "rec:legacy:inst" && r.applied));
    let nodes_after = decode_workflow_nodes(&query_text(
        &env,
        "SELECT nodes_json FROM workflow_definitions WHERE id = ?1",
        env.workflow_id,
    ))
    .unwrap();
    assert_eq!(nodes_after[0].instruction, inst_before);
}

#[test]
fn preview_covers_numeric_toggle_team_equiv_satisfied_and_duplicate_headings() {
    let cfg = anchor_config();
    let closing = &cfg
        .rules
        .iter()
        .find(|r| r.id == "anchor:closing")
        .unwrap()
        .prefix;
    let dup_opts = parse_instruction_anchors(&format!("{closing} A\n{closing} B"));
    assert!(dup_opts
        .iter()
        .any(|o| o.id == "anchor:closing" && o.recommended));
    assert!(dup_opts
        .iter()
        .any(|o| o.id == "anchor:closing-2" && !o.recommended));

    let env = setup_env_with_nodes(|mid| {
        let mut dev = make_node("nd-dev", "DevImpl", WorkflowNodeType::Agent, Some(mid));
        dev.max_reworks = 1;
        dev.require_confirm_after = false;
        dev.instruction = cfg.dedup_phrase_groups[1].join(" ");
        vec![dev]
    });
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    let recs_json = serde_json::json!([
        {"id":"r:rw","kind":"increase_max_reworks","title":"t","description":"d","targetNodeId":"nd-dev","targetTeamId":null,"payload":{"maxReworks":2},"applied":false,"appliedAt":null},
        {"id":"r:cf","kind":"enable_require_confirm_after","title":"t","description":"d","targetNodeId":"nd-dev","targetTeamId":null,"payload":{"requireConfirmAfter":true},"applied":false,"appliedAt":null},
        {"id":"r:eq","kind":"append_node_instruction","title":"t","description":"d","targetNodeId":"nd-dev","targetTeamId":null,"payload":{"instructionSuffix":cfg.default_instruction_suffix_en},"applied":false,"appliedAt":null},
        {"id":"r:tm","kind":"adjust_team_max_dispatch_rounds","title":"t","description":"d","targetNodeId":null,"targetTeamId":env.team_id,"payload":{"maxDispatchRounds":8},"applied":false,"appliedAt":null}
    ]).to_string();
    env.conn
        .execute(
            "INSERT INTO workflow_run_evals (run_id, workflow_definition_id, project_id, total_score, passed_threshold, dimensions_json, recommendations_json, summary, created_at)
             VALUES (?1, ?2, 1, 70, 0, '[]', ?3, 's', 1)",
            params![run_id, env.workflow_id, recs_json],
        )
        .unwrap();
    let eval_id = env.conn.last_insert_rowid();

    let rw = preview_run_eval_recommendation(&env.conn, eval_id, "r:rw", None, None).unwrap();
    assert_eq!(
        (
            rw.before_value.as_str(),
            rw.after_value.as_str(),
            rw.already_satisfied
        ),
        ("1", "2", false)
    );
    assert_eq!(rw.position_key, "field_update");
    let cf = preview_run_eval_recommendation(&env.conn, eval_id, "r:cf", None, None).unwrap();
    assert_eq!(
        (
            cf.before_value.as_str(),
            cf.after_value.as_str(),
            cf.already_satisfied
        ),
        ("false", "true", false)
    );
    let eq = preview_run_eval_recommendation(&env.conn, eval_id, "r:eq", None, None).unwrap();
    assert!(eq.already_satisfied);
    assert_eq!(eq.before_value, eq.after_value);
    assert_eq!(eq.position_key, "doc_tail");
    let tm = preview_run_eval_recommendation(&env.conn, eval_id, "r:tm", None, None).unwrap();
    assert_eq!(tm.target_team_id, Some(env.team_id));
    assert_eq!(tm.after_value, "8");
    assert_eq!(tm.impact_key, "team_template");
    assert!(!tm.already_satisfied);
}

#[test]
fn apply_skips_equiv_default_and_team_downgrade_and_preview_allows_custom_text() {
    let cfg = anchor_config();
    let equiv_inst = cfg.dedup_phrase_groups[1].join(" ");
    assert!(!equiv_inst.contains(&cfg.default_instruction_suffix_en));

    let env = setup_env_with_nodes(|mid| {
        let mut dev = make_node("nd-dev", "DevImpl", WorkflowNodeType::Agent, Some(mid));
        dev.instruction = equiv_inst.clone();
        vec![dev]
    });
    env.conn
        .execute(
            "UPDATE agent_teams SET max_dispatch_rounds = 10 WHERE id = ?1",
            params![env.team_id],
        )
        .unwrap();
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    let recs_json = serde_json::json!([
        {"id":"r:eq","kind":"append_node_instruction","title":"t","description":"d","targetNodeId":"nd-dev","targetTeamId":null,"payload":{"instructionSuffix":cfg.default_instruction_suffix_en},"applied":false,"appliedAt":null},
        {"id":"r:eq_custom","kind":"append_node_instruction","title":"t","description":"d","targetNodeId":"nd-dev","targetTeamId":null,"payload":{"instructionSuffix":cfg.default_instruction_suffix_en},"applied":false,"appliedAt":null},
        {"id":"r:tm_down","kind":"adjust_team_max_dispatch_rounds","title":"t","description":"d","targetNodeId":null,"targetTeamId":env.team_id,"payload":{"maxDispatchRounds":8},"applied":false,"appliedAt":null}
    ]).to_string();
    env.conn
        .execute(
            "INSERT INTO workflow_run_evals (run_id, workflow_definition_id, project_id, total_score, passed_threshold, dimensions_json, recommendations_json, summary, created_at)
             VALUES (?1, ?2, 1, 70, 0, '[]', ?3, 's', 1)",
            params![run_id, env.workflow_id, recs_json],
        )
        .unwrap();
    let eval_id = env.conn.last_insert_rowid();

    let custom_preview =
        preview_run_eval_recommendation(&env.conn, eval_id, "r:eq", None, Some("custom line"))
            .unwrap();
    assert!(!custom_preview.already_satisfied);
    assert!(custom_preview.after_value.contains("custom line"));

    let eq_applied =
        apply_run_eval_recommendation(&env.conn, eval_id, "r:eq", None, None, 8_000).unwrap();
    let eq_rec = eq_applied
        .recommendations
        .iter()
        .find(|r| r.id == "r:eq")
        .unwrap();
    assert!(eq_rec.applied);
    assert_eq!(eq_rec.applied_at, Some(8_000));
    let nodes_after = decode_workflow_nodes(&query_text(
        &env,
        "SELECT nodes_json FROM workflow_definitions WHERE id = ?1",
        env.workflow_id,
    ))
    .unwrap();
    assert_eq!(nodes_after[0].instruction, equiv_inst);

    let eq_custom_applied = apply_run_eval_recommendation(
        &env.conn,
        eval_id,
        "r:eq_custom",
        None,
        Some("custom line"),
        8_050,
    )
    .unwrap();
    let eq_custom_rec = eq_custom_applied
        .recommendations
        .iter()
        .find(|r| r.id == "r:eq_custom")
        .unwrap();
    assert!(eq_custom_rec.applied);
    assert_eq!(eq_custom_rec.applied_at, Some(8_050));
    let nodes_after_custom = decode_workflow_nodes(&query_text(
        &env,
        "SELECT nodes_json FROM workflow_definitions WHERE id = ?1",
        env.workflow_id,
    ))
    .unwrap();
    assert!(nodes_after_custom[0].instruction.contains("custom line"));

    let tm_preview =
        preview_run_eval_recommendation(&env.conn, eval_id, "r:tm_down", None, None).unwrap();
    assert_eq!(tm_preview.before_value, "10");
    assert_eq!(tm_preview.after_value, "10");
    assert!(tm_preview.already_satisfied);

    let tm_applied =
        apply_run_eval_recommendation(&env.conn, eval_id, "r:tm_down", None, None, 8_100).unwrap();
    assert!(tm_applied
        .recommendations
        .iter()
        .any(|r| r.id == "r:tm_down" && r.applied && r.applied_at == Some(8_100)));
    let rounds_after: i64 = env
        .conn
        .query_row(
            "SELECT max_dispatch_rounds FROM agent_teams WHERE id = ?1",
            params![env.team_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(rounds_after, 10);
}
