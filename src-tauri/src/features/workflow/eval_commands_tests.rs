use std::fs;

use rusqlite::params;

use super::engine::runtime_test_fixtures::{make_node, setup_env_with_nodes, CapturingFactory};
use super::eval_commands::{
    apply_run_eval_recommendation_in_connection, generate_retro_report_in_connection,
    get_workflow_run_telemetry_and_eval_in_connection,
    launch_retro_deep_dive_session_in_connection, launch_run_manual_retro_in_connection,
    list_retro_reports_in_connection, preview_run_eval_recommendation_in_connection,
};
use crate::agent_skill::index::AgentSkillIndex;
use crate::types::errors::CommandErrorCode;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::{
    ApplyRunEvalRecommendationInput, GenerateRetroReportInput, LaunchRetroDeepDiveInput,
    LaunchRunManualRetroInput, ListRetroReportsInput, PreviewRunEvalRecommendationInput,
};
use crate::types::workflow_run::WorkflowWorkspaceMode;

#[test]
fn get_workflow_run_telemetry_and_eval_returns_records_and_rejects_missing_run() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Step",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    env.svc()
        .complete_interactive_node(run.id, "n0", Some("completed cleanly".to_string()))
        .unwrap();

    let resp = get_workflow_run_telemetry_and_eval_in_connection(&env.conn, run.id)
        .expect("get telemetry and eval");
    assert_eq!(resp.run_id, run.id);
    assert_eq!(resp.telemetry.len(), 1);
    assert!(resp.eval.is_some());

    let err = get_workflow_run_telemetry_and_eval_in_connection(&env.conn, 999_999)
        .expect_err("missing run_id must fail");
    assert_eq!(err.reason.as_deref(), Some("workflowRunNotFound"));
}

#[test]
fn apply_run_eval_recommendation_command_validates_missing_ids_and_duplicate_apply() {
    let env = setup_env_with_nodes(|mid| {
        let mut n0 = make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid));
        n0.max_reworks = 0;
        vec![n0]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;

    let missing_eval_err = apply_run_eval_recommendation_in_connection(
        &env.conn,
        ApplyRunEvalRecommendationInput {
            eval_id: 999_999,
            recommendation_id: "rec:x".to_string(),
            anchor_id: None,
            instruction_text: None,
        },
    )
    .expect_err("missing eval_id must fail");
    assert_eq!(missing_eval_err.reason.as_deref(), Some("runEvalNotFound"));

    env.conn
        .execute(
            "INSERT INTO workflow_run_evals (run_id, workflow_definition_id, project_id, total_score, passed_threshold, dimensions_json, recommendations_json, summary, created_at)
             VALUES (?1, ?2, 1, 60, 0, '[]', '[{\"id\":\"rec:increase_max_reworks:n0\",\"kind\":\"increase_max_reworks\",\"title\":\"t\",\"description\":\"d\",\"targetNodeId\":\"n0\",\"targetTeamId\":null,\"payload\":{\"maxReworks\":2},\"applied\":false,\"appliedAt\":null}]', 's', 1)",
            params![run.id, env.workflow_id],
        )
        .unwrap();
    let eval_id = env.conn.last_insert_rowid();

    let missing_rec_err = apply_run_eval_recommendation_in_connection(
        &env.conn,
        ApplyRunEvalRecommendationInput {
            eval_id,
            recommendation_id: "rec:missing".to_string(),
            anchor_id: None,
            instruction_text: None,
        },
    )
    .expect_err("missing recommendation_id must fail");
    assert_eq!(
        missing_rec_err.reason.as_deref(),
        Some("runEvalRecommendationNotFound")
    );

    let applied = apply_run_eval_recommendation_in_connection(
        &env.conn,
        ApplyRunEvalRecommendationInput {
            eval_id,
            recommendation_id: "rec:increase_max_reworks:n0".to_string(),
            anchor_id: None,
            instruction_text: None,
        },
    )
    .expect("apply recommendation");
    assert!(applied.recommendations[0].applied);

    let dup = apply_run_eval_recommendation_in_connection(
        &env.conn,
        ApplyRunEvalRecommendationInput {
            eval_id,
            recommendation_id: "rec:increase_max_reworks:n0".to_string(),
            anchor_id: None,
            instruction_text: None,
        },
    )
    .expect_err("reapply must fail");
    assert_eq!(
        dup.reason.as_deref(),
        Some("runEvalRecommendationAlreadyApplied")
    );
}

#[test]
fn generate_and_list_retro_reports_validate_project_run_and_workflow() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "n0",
            "Code",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;

    let missing_project = generate_retro_report_in_connection(
        &env.conn,
        GenerateRetroReportInput {
            project_id: 999_999,
            workflow_definition_id: None,
            run_id: None,
        },
    )
    .expect_err("missing project must fail");
    assert_eq!(missing_project.code, CommandErrorCode::ProjectNotFound);

    let missing_run = generate_retro_report_in_connection(
        &env.conn,
        GenerateRetroReportInput {
            project_id: 1,
            workflow_definition_id: None,
            run_id: Some(999_999),
        },
    )
    .expect_err("missing run must fail");
    assert_eq!(missing_run.reason.as_deref(), Some("workflowRunNotFound"));

    env.conn
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (2, 'P2', '/tmp/p2', 1, 1)",
            [],
        )
        .unwrap();
    let cross_project = generate_retro_report_in_connection(
        &env.conn,
        GenerateRetroReportInput {
            project_id: 2,
            workflow_definition_id: None,
            run_id: Some(run.id),
        },
    )
    .expect_err("cross-project run must fail");
    assert_eq!(
        cross_project.reason.as_deref(),
        Some("workflowRunNotInProject")
    );

    let list_missing_project = list_retro_reports_in_connection(
        &env.conn,
        ListRetroReportsInput {
            project_id: 999_999,
            workflow_definition_id: None,
            run_id: None,
            limit: None,
        },
    )
    .expect_err("list missing project must fail");
    assert_eq!(list_missing_project.code, CommandErrorCode::ProjectNotFound);
}

#[test]
fn launch_retro_deep_dive_session_creates_session_links_report_and_rejects_errors() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    let sid = env.svc().get_workflow_run(run.id).unwrap().nodes[0]
        .session_id
        .expect("session");
    let log_file = env.data_dir.join("deep_dive_source.log");
    fs::write(&log_file, "error: cargo test failed on auth\n").unwrap();
    env.conn
        .execute(
            "UPDATE agent_sessions SET log_path = ?1 WHERE id = ?2",
            params![log_file.to_string_lossy().to_string(), sid],
        )
        .unwrap();
    env.conn
        .execute(
            "INSERT INTO workflow_run_node_telemetry (
                run_id, node_id, attempt, session_id, processing_ms, token_input, token_output,
                token_cache, tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
                outcome, started_at, finished_at
             ) VALUES (?1, 'n0', 1, ?2, 350000, 1000, 500, 0, 5, 4, 1, 'test fail', 'failed', 100, 200)",
            params![run.id, sid],
        )
        .unwrap();

    let report = generate_retro_report_in_connection(
        &env.conn,
        GenerateRetroReportInput {
            project_id: 1,
            workflow_definition_id: Some(env.workflow_id),
            run_id: Some(run.id),
        },
    )
    .unwrap();

    let skills = AgentSkillIndex::default();
    let factory = CapturingFactory::new();

    let missing_report = launch_retro_deep_dive_session_in_connection(
        &env.conn,
        &env.data_dir,
        LaunchRetroDeepDiveInput {
            report_id: 999_999,
            agent_profile_id: None,
        },
        &env.pty_sessions,
        &env.agent_registry,
        &env.broadcaster,
        &skills,
        &factory,
    )
    .expect_err("missing report must fail");
    assert_eq!(
        missing_report.reason.as_deref(),
        Some("retroReportNotFound")
    );

    let (launched, project_id) = launch_retro_deep_dive_session_in_connection(
        &env.conn,
        &env.data_dir,
        LaunchRetroDeepDiveInput {
            report_id: report.id,
            agent_profile_id: None,
        },
        &env.pty_sessions,
        &env.agent_registry,
        &env.broadcaster,
        &skills,
        &factory,
    )
    .expect("launch retro deep dive session");
    assert_eq!(project_id, 1);
    assert_eq!(launched.report_id, report.id);
    assert!(launched.session_id > 0);
    assert!(env.agent_registry.contains(launched.session_id));

    let linked_sid: Option<i64> = env
        .conn
        .query_row(
            "SELECT deep_dive_session_id FROM retro_reports WHERE id = ?1",
            params![report.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(linked_sid, Some(launched.session_id));

    env.conn
        .execute("UPDATE agent_profiles SET enabled = 0", [])
        .unwrap();
    let no_profile = launch_retro_deep_dive_session_in_connection(
        &env.conn,
        &env.data_dir,
        LaunchRetroDeepDiveInput {
            report_id: report.id,
            agent_profile_id: None,
        },
        &env.pty_sessions,
        &env.agent_registry,
        &env.broadcaster,
        &skills,
        &factory,
    )
    .expect_err("no enabled profile must fail");
    assert_eq!(no_profile.reason.as_deref(), Some("profileNotFound"));
}

#[test]
fn preview_run_eval_recommendation_validates_errors_and_is_read_only() {
    let env = setup_env_with_nodes(|mid| {
        let mut n0 = make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid));
        n0.instruction = "## Checklist\n- lint".to_string();
        vec![n0]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    let missing_eval = preview_run_eval_recommendation_in_connection(
        &env.conn,
        PreviewRunEvalRecommendationInput {
            eval_id: 999_999,
            recommendation_id: "rec:x".to_string(),
            anchor_id: None,
            instruction_text: None,
        },
    )
    .expect_err("missing eval_id must fail");
    assert_eq!(missing_eval.reason.as_deref(), Some("runEvalNotFound"));

    env.conn
        .execute(
            "INSERT INTO workflow_run_evals (run_id, workflow_definition_id, project_id, total_score, passed_threshold, dimensions_json, recommendations_json, summary, created_at)
             VALUES (?1, ?2, 1, 60, 0, '[]', '[{\"id\":\"rec:append_node_instruction:n0\",\"kind\":\"append_node_instruction\",\"title\":\"t\",\"description\":\"d\",\"targetNodeId\":\"n0\",\"targetTeamId\":null,\"payload\":{\"instructionSuffix\":\"- check\"},\"applied\":false,\"appliedAt\":null}]', 's', 1)",
            params![run.id, env.workflow_id],
        )
        .unwrap();
    let eval_id = env.conn.last_insert_rowid();

    let missing_rec = preview_run_eval_recommendation_in_connection(
        &env.conn,
        PreviewRunEvalRecommendationInput {
            eval_id,
            recommendation_id: "rec:missing".to_string(),
            anchor_id: None,
            instruction_text: None,
        },
    )
    .expect_err("missing recommendation_id must fail");
    assert_eq!(
        missing_rec.reason.as_deref(),
        Some("runEvalRecommendationNotFound")
    );

    let invalid_anchor = preview_run_eval_recommendation_in_connection(
        &env.conn,
        PreviewRunEvalRecommendationInput {
            eval_id,
            recommendation_id: "rec:append_node_instruction:n0".to_string(),
            anchor_id: Some("anchor:missing".to_string()),
            instruction_text: None,
        },
    )
    .expect_err("invalid anchor must fail");
    assert_eq!(
        invalid_anchor.reason.as_deref(),
        Some("runEvalInvalidAnchor")
    );

    let preview = preview_run_eval_recommendation_in_connection(
        &env.conn,
        PreviewRunEvalRecommendationInput {
            eval_id,
            recommendation_id: "rec:append_node_instruction:n0".to_string(),
            anchor_id: None,
            instruction_text: None,
        },
    )
    .expect("preview should succeed");
    assert_eq!(
        preview.selected_anchor_id.as_deref(),
        Some("anchor:md_checklist")
    );
    assert_eq!(preview.after_value, "## Checklist\n- lint\n- check");
    assert!(!preview.applied);
}

#[test]
fn launch_run_manual_retro_validates_missing_and_non_terminal_runs() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node("n0", "Code", WorkflowNodeType::Agent, Some(mid))]
    });
    let run = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run;
    let skills = AgentSkillIndex::default();
    let factory = CapturingFactory::new();

    let missing_err = launch_run_manual_retro_in_connection(
        &env.conn,
        &env.data_dir,
        LaunchRunManualRetroInput {
            run_id: 999_999,
            target_node_id: None,
            target_session_id: None,
            force_new_session: None,
        },
        &env.pty_sessions,
        &env.agent_registry,
        &env.broadcaster,
        &skills,
        &factory,
    )
    .expect_err("missing run_id must fail");
    assert_eq!(missing_err.reason.as_deref(), Some("workflowRunNotFound"));

    let non_terminal_err = launch_run_manual_retro_in_connection(
        &env.conn,
        &env.data_dir,
        LaunchRunManualRetroInput {
            run_id: run.id,
            target_node_id: None,
            target_session_id: None,
            force_new_session: None,
        },
        &env.pty_sessions,
        &env.agent_registry,
        &env.broadcaster,
        &skills,
        &factory,
    )
    .expect_err("non-terminal run must fail");
    assert_eq!(
        non_terminal_err.reason.as_deref(),
        Some("runEvalNotTerminal")
    );

    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'failed', finished_at = 4000 WHERE id = ?1",
            params![run.id],
        )
        .unwrap();
    let failed_err = launch_run_manual_retro_in_connection(
        &env.conn,
        &env.data_dir,
        LaunchRunManualRetroInput {
            run_id: run.id,
            target_node_id: None,
            target_session_id: None,
            force_new_session: Some(true),
        },
        &env.pty_sessions,
        &env.agent_registry,
        &env.broadcaster,
        &skills,
        &factory,
    )
    .expect_err("failed run must fail with runEvalNotTerminal");
    assert_eq!(failed_err.reason.as_deref(), Some("runEvalNotTerminal"));

    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'cancelled', finished_at = 4500 WHERE id = ?1",
            params![run.id],
        )
        .unwrap();
    let cancelled_resp = launch_run_manual_retro_in_connection(
        &env.conn,
        &env.data_dir,
        LaunchRunManualRetroInput {
            run_id: run.id,
            target_node_id: None,
            target_session_id: None,
            force_new_session: Some(true),
        },
        &env.pty_sessions,
        &env.agent_registry,
        &env.broadcaster,
        &skills,
        &factory,
    )
    .expect("cancelled run manual retro must succeed");
    assert_eq!(cancelled_resp.0.run_id, run.id);
}
