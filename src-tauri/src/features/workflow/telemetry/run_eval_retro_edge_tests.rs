use std::fs;

use rusqlite::params;

use super::collector::list_run_node_telemetry;
use super::run_eval_retro::{compute_run_eval_retro_advice, launch_run_manual_retro};
use super::run_eval_retro_launch_tests::{
    assert_readonly_redacted_prompt, setup_terminal_run_with_session, RecordingFactory,
};
use super::run_eval_retro_tests::{add_extra_member, insert_session_row, insert_telemetry};
use super::run_eval_scoring::RunEvalEventRow;
use crate::agent_skill::index::AgentSkillIndex;
use crate::features::workflow::engine::runtime_test_fixtures::{
    make_node, setup_env_with_nodes, TestRuntimeEnv,
};
use crate::features::workflow::service::save_workflow_definition_in_connection;
use crate::types::agent_team::ToolPermission;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::workflow::{SaveWorkflowDefinitionInput, WorkflowNodeType};
use crate::types::workflow_eval::{
    LaunchRunManualRetroInput, LaunchRunManualRetroMode, LaunchRunManualRetroResponse,
    RunEvalRetroAdvice, RunManualRetroCandidate, RunManualRetroCandidateMode,
};
use crate::types::workflow_run::{
    WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowWorkspaceMode,
};

type EvalRes = LaunchRunManualRetroMode;

fn assert_target_not_in_run(err: CommandError) {
    assert_eq!(err.code, CommandErrorCode::AgentProfileValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("retroTargetNotInRun"));
}

fn resume_cand<'a>(advice: &'a RunEvalRetroAdvice, node_id: &str) -> &'a RunManualRetroCandidate {
    advice
        .candidates
        .iter()
        .find(|c| c.mode == RunManualRetroCandidateMode::Resume && c.node_id == node_id)
        .unwrap()
}

fn save_wf(
    env: &TestRuntimeEnv,
    name: &str,
    nodes: Vec<crate::types::workflow::WorkflowNodeConfig>,
) -> i64 {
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
    .unwrap()
    .id
}

fn ag(id: &str, mid: i64) -> crate::types::workflow::WorkflowNodeConfig {
    make_node(id, id, WorkflowNodeType::Agent, Some(mid))
}

fn inter(id: &str, mid: i64) -> crate::types::workflow::WorkflowNodeConfig {
    make_node(id, id, WorkflowNodeType::Interactive, Some(mid))
}

fn launch(
    env: &TestRuntimeEnv,
    run_id: i64,
    target_node_id: Option<&str>,
    target_session_id: Option<i64>,
    factory: &RecordingFactory,
) -> Result<LaunchRunManualRetroResponse, CommandError> {
    let skills = AgentSkillIndex::default();
    let input = LaunchRunManualRetroInput {
        run_id,
        target_node_id: target_node_id.map(str::to_string),
        target_session_id,
        force_new_session: None,
    };
    launch_run_manual_retro(
        &env.conn,
        &env.data_dir,
        input,
        &env.pty_sessions,
        &env.agent_registry,
        &env.broadcaster,
        &skills,
        factory,
    )
}

fn setup_multi_node_terminal_run() -> (TestRuntimeEnv, i64, String) {
    let env = setup_env_with_nodes(|mid| vec![inter("nd-i", mid)]);
    let rw = add_extra_member(
        &env,
        "Dev",
        ToolPermission::ReadWrite,
        Some("claude-sonnet"),
    );
    let ro = add_extra_member(&env, "Reviewer", ToolPermission::ReadOnly, None);
    let mut skip = ag("nd-skip", ro);
    skip.optional = true;
    let wf_id = save_wf(
        &env,
        "MultiNodeRetro",
        vec![
            ag("nd-dev", rw),
            ag("nd-review", ro),
            skip,
            inter("nd-int", ro),
        ],
    );
    let mut input = env.start_input(10, WorkflowWorkspaceMode::CurrentBranch);
    input.workflow_id = Some(wf_id);
    input.skipped_node_ids = vec!["nd-skip".to_string()];
    let run_id = env.svc().start_workflow_run(input).unwrap().run.id;
    let log = env.data_dir.join("multi.log");
    fs::write(&log, "").unwrap();
    let (log_s, repo_s) = (
        log.to_string_lossy().into_owned(),
        env.repo_dir.to_string_lossy().into_owned(),
    );
    for (sid, prov) in [(711, "prov-711"), (712, "prov-712"), (721, "prov-721")] {
        insert_session_row(
            &env.conn,
            sid,
            sid,
            Some(prov),
            Some(&repo_s),
            &repo_s,
            &log_s,
        );
    }
    insert_telemetry(
        &env.conn, run_id, "nd-dev", 1, 711, rw, 20_000, 0, 0, "rework",
    );
    insert_telemetry(
        &env.conn,
        run_id,
        "nd-dev",
        2,
        712,
        rw,
        20_000,
        0,
        0,
        "succeeded",
    );
    insert_telemetry(
        &env.conn,
        run_id,
        "nd-review",
        1,
        721,
        ro,
        20_000,
        0,
        0,
        "succeeded",
    );
    env.conn
        .execute_batch(&format!(
            "UPDATE issues SET status = 'review' WHERE id = 10;
             UPDATE workflow_runs SET status = 'completed', finished_at = 500 WHERE id = {run_id};
             UPDATE workflow_run_nodes SET status = 'succeeded', attempt = 2, session_id = 712 WHERE run_id = {run_id} AND node_id = 'nd-dev';
             UPDATE workflow_run_nodes SET status = 'succeeded', attempt = 1, session_id = 721 WHERE run_id = {run_id} AND node_id = 'nd-review';"
        ))
        .unwrap();
    (env, run_id, repo_s)
}

#[test]
fn rejects_target_session_from_other_run_and_invalid_target_nodes() {
    let (env, run_id, repo_s) = setup_multi_node_terminal_run();
    let other_log = env.data_dir.join("other.log");
    fs::write(&other_log, "").unwrap();
    env.conn
        .execute_batch(&format!(
            "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
             VALUES (20, 1, 2, 'Other issue', '', 'running', '[]', 1, 1, 0);
             INSERT INTO agent_sessions (id, project_id, issue_id, agent_profile_id, provider_session_id, status, attention, working_dir, workspace_path, command_snapshot, prompt_snapshot, log_path, last_active_at, started_at, number, display_mode, del)
             VALUES (999, 1, 20, 1, 'prov-other', 'closed', 'none', '{repo_s}', '{repo_s}', 'claude', '', '{}', 100, 100, 999, 'json', 0);",
            other_log.to_string_lossy()
        ))
        .unwrap();
    let f = RecordingFactory::new(false);
    for (nid, sid) in [
        (None, Some(999)),
        (Some("nd-missing"), None),
        (Some("nd-int"), None),
        (Some("nd-skip"), None),
        (Some("nd-missing"), Some(712)),
    ] {
        assert_target_not_in_run(launch(&env, run_id, nid, sid, &f).unwrap_err());
    }
    assert!(f.starts.lock().unwrap().is_empty());
}

#[test]
fn tui_session_falls_back_to_standalone_with_non_json_display_mode() {
    let (env, run_id, sid) = setup_terminal_run_with_session(Some("prov-701"), None, "review");
    env.conn
        .execute(
            "UPDATE agent_sessions SET display_mode = 'tui' WHERE id = ?1",
            params![sid],
        )
        .unwrap();
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let telemetry = list_run_node_telemetry(&env.conn, run_id).unwrap();
    let advice = compute_run_eval_retro_advice(&env.conn, &fresh, &[], &telemetry).unwrap();
    let cand = resume_cand(&advice, "nd-dev");
    assert!(!cand.can_resume);
    assert_eq!(
        cand.cannot_resume_reason.as_deref(),
        Some("non_json_display_mode")
    );

    let factory = RecordingFactory::new(false);
    let resp = launch(&env, run_id, None, None, &factory).unwrap();
    assert_eq!(resp.mode, EvalRes::StandaloneFallback);
    assert_eq!(
        resp.fallback_reason.as_deref(),
        Some("non_json_display_mode")
    );
    assert_ne!(resp.session_id, sid);
    assert_readonly_redacted_prompt(&factory.messages.lock().unwrap());
}

#[test]
fn anomaly_events_set_should_recommend_true() {
    let (env, run_id, _) = setup_terminal_run_with_session(Some("prov-701"), None, "review");
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    for (node_id, event_type, expected) in [
        (
            Some("nd-dev".to_string()),
            WorkflowRunEventType::NodeFailed,
            "node_failed",
        ),
        (
            None,
            WorkflowRunEventType::CircuitBreakerTripped,
            "circuit_breaker_tripped",
        ),
    ] {
        let ev = [RunEvalEventRow {
            node_id,
            event_type,
            attempt: 1,
            payload: serde_json::json!({}),
        }];
        let advice = compute_run_eval_retro_advice(&env.conn, &fresh, &ev, &[]).unwrap();
        assert!(
            advice.should_recommend,
            "expected should_recommend for {expected}"
        );
        assert_eq!(advice.reason_code, expected);
    }
}

#[test]
fn primary_node_ignores_trailing_interactive_and_skipped_reject_source() {
    let env = setup_env_with_nodes(|mid| vec![inter("nd-i", mid)]);
    let ro = add_extra_member(&env, "Analyst", ToolPermission::ReadOnly, None);
    let mut skipped_cr = ag("nd-cr", ro);
    skipped_cr.optional = true;
    skipped_cr.reject_to_node_id = Some("nd-plan".to_string());
    let mut plan = ag("nd-plan", ro);
    plan.max_reworks = 1;
    let wf_id = save_wf(
        &env,
        "SkipRejectAndTrailingInteractive",
        vec![plan, ag("nd-dev", ro), skipped_cr, inter("nd-confirm", ro)],
    );
    let mut input = env.start_input(10, WorkflowWorkspaceMode::CurrentBranch);
    input.workflow_id = Some(wf_id);
    input.skipped_node_ids = vec!["nd-cr".to_string()];
    let detail = env.svc().start_workflow_run(input).unwrap();
    assert_eq!(detail.nodes[2].status, WorkflowRunNodeStatus::Skipped);
    assert_ne!(detail.nodes[3].status, WorkflowRunNodeStatus::Skipped);
    let advice = compute_run_eval_retro_advice(&env.conn, &detail, &[], &[]).unwrap();
    assert_eq!(
        advice
            .candidates
            .iter()
            .find(|c| c.is_recommended)
            .unwrap()
            .node_id,
        "nd-dev"
    );
}

#[test]
fn resume_readiness_falls_back_to_working_dir_when_workspace_blank() {
    let env = setup_env_with_nodes(|mid| vec![ag("nd-none", mid), ag("nd-blank", mid)]);
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    let repo_s = env.repo_dir.to_string_lossy().into_owned();
    let log = env.data_dir.join("ws_fallback.log");
    fs::write(&log, "").unwrap();
    let log_s = log.to_string_lossy().into_owned();
    insert_session_row(&env.conn, 811, 811, Some("prov-811"), None, &repo_s, &log_s);
    insert_session_row(
        &env.conn,
        812,
        812,
        Some("prov-812"),
        Some("   "),
        &repo_s,
        &log_s,
    );
    env.conn
        .execute_batch(&format!(
            "UPDATE workflow_run_nodes SET session_id = 811 WHERE run_id = {run_id} AND node_id = 'nd-none';
             UPDATE workflow_run_nodes SET session_id = 812 WHERE run_id = {run_id} AND node_id = 'nd-blank';
             UPDATE issues SET status = 'running' WHERE id = 10;"
        ))
        .unwrap();
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let advice = compute_run_eval_retro_advice(&env.conn, &fresh, &[], &[]).unwrap();
    for nid in ["nd-none", "nd-blank"] {
        let cand = resume_cand(&advice, nid);
        assert!(cand.can_resume, "{nid} must fall back to working_dir");
        assert_eq!(cand.cannot_resume_reason, None);
    }
}

#[test]
fn resume_readiness_uses_run_issue_fallback_and_rejects_cancelled_issue() {
    let (env, run_id, sid) = setup_terminal_run_with_session(Some("prov-701"), None, "completed");
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    env.conn
        .execute_batch(&format!(
            "UPDATE agent_sessions SET issue_id = NULL WHERE id = {sid};
             UPDATE issues SET status = 'review' WHERE id = 10;"
        ))
        .unwrap();
    let advice = compute_run_eval_retro_advice(&env.conn, &fresh, &[], &[]).unwrap();
    let cand = resume_cand(&advice, "nd-dev");
    assert!(cand.can_resume && cand.cannot_resume_reason.is_none());

    env.conn
        .execute("UPDATE issues SET status = 'cancelled' WHERE id = 10", [])
        .unwrap();
    let advice = compute_run_eval_retro_advice(&env.conn, &fresh, &[], &[]).unwrap();
    let cand = resume_cand(&advice, "nd-dev");
    assert!(!cand.can_resume);
    assert_eq!(
        cand.cannot_resume_reason.as_deref(),
        Some("issue_not_resumable")
    );
}

#[test]
fn multi_node_multi_session_target_selection_rules() {
    let (env, run_id, _) = setup_multi_node_terminal_run();
    let r1 = launch(&env, run_id, None, Some(711), &RecordingFactory::new(false)).unwrap();
    assert_eq!(
        (r1.mode, r1.target_node_id.as_str(), r1.session_id),
        (EvalRes::ResumedDevSession, "nd-dev", 711)
    );
    assert_target_not_in_run(
        launch(
            &env,
            run_id,
            Some("nd-dev"),
            Some(721),
            &RecordingFactory::new(false),
        )
        .unwrap_err(),
    );
    let r3 = launch(
        &env,
        run_id,
        Some("nd-dev"),
        None,
        &RecordingFactory::new(false),
    )
    .unwrap();
    assert_eq!(
        (r3.mode, r3.target_node_id.as_str(), r3.session_id),
        (EvalRes::ResumedDevSession, "nd-dev", 712)
    );
    let r4 = launch(
        &env,
        run_id,
        Some("nd-review"),
        None,
        &RecordingFactory::new(false),
    )
    .unwrap();
    assert_eq!(
        (r4.mode, r4.target_node_id.as_str(), r4.session_id),
        (EvalRes::ResumedDevSession, "nd-review", 721)
    );
}

#[test]
fn standalone_fallback_uses_member_profile_model_current_branch_and_maps_missing_session() {
    let env = setup_env_with_nodes(|mid| vec![ag("nd-dev", mid)]);
    env.conn
        .execute_batch(&format!(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, display_mode, del)
             VALUES (2, 'CodexAlt', 'codex', 'codex', 'global', NULL, 'full-access', 1, '', '', 'json', 0);
             INSERT INTO team_members (team_id, name, abbr, avatar_color, summary, agent_profile_id, default_model, tool_permission, instructions, sort_order, created_at, updated_at)
             VALUES ({}, 'CustomDev', 'C', '#654321', '', 2, 'gpt-5.2', 'read_write', '', 20, 1, 1);",
            env.team_id
        ))
        .unwrap();
    let custom_mid = env.conn.last_insert_rowid();
    env.conn
        .execute(
            "UPDATE workflow_definitions SET nodes_json = replace(nodes_json, '\"teamMemberId\":'||?1, '\"teamMemberId\":'||?2) WHERE id = ?3",
            params![env.member_id, custom_mid, env.workflow_id],
        )
        .unwrap();
    let run_id = env
        .start_default_run(WorkflowWorkspaceMode::CurrentBranch)
        .run
        .id;
    let repo_s = env.repo_dir.to_string_lossy().into_owned();
    let empty_log = env.data_dir.join("deleted_799.log");
    fs::write(&empty_log, "").unwrap();
    env.conn
        .execute_batch(&format!(
            "INSERT INTO agent_sessions (id, project_id, issue_id, agent_profile_id, provider_session_id, status, attention, working_dir, workspace_path, command_snapshot, prompt_snapshot, log_path, last_active_at, started_at, number, display_mode, del)
             VALUES (799, 1, 10, 2, 'prov-799', 'closed', 'none', '{repo_s}', '{repo_s}', 'codex', '', '{}', 100, 100, 799, 'json', 1);
             UPDATE workflow_runs SET status = 'completed', finished_at = 500 WHERE id = {run_id};
             UPDATE workflow_run_nodes SET status = 'succeeded', attempt = 1, session_id = 799, team_member_id = {custom_mid}, member_name_snapshot = 'CustomDev' WHERE run_id = {run_id};",
            empty_log.to_string_lossy()
        ))
        .unwrap();
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let advice = compute_run_eval_retro_advice(&env.conn, &fresh, &[], &[]).unwrap();
    assert_eq!(
        resume_cand(&advice, "nd-dev")
            .cannot_resume_reason
            .as_deref(),
        Some("missing_session")
    );

    let factory = RecordingFactory::new(false);
    let resp = launch(&env, run_id, None, None, &factory).unwrap();
    assert_eq!(resp.mode, EvalRes::StandaloneFallback);
    assert_eq!(
        resp.fallback_reason.as_deref(),
        Some("missing_provider_session_id")
    );
    let (profile_id, startup_model, ws_mode): (i64, Option<String>, String) = env
        .conn
        .query_row(
            "SELECT agent_profile_id, startup_model, workspace_mode FROM agent_sessions WHERE id = ?1",
            params![resp.session_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        (profile_id, startup_model.as_deref(), ws_mode.as_str()),
        (2, Some("gpt-5.2"), "current_branch")
    );
    assert_eq!(
        factory.starts.lock().unwrap()[0].model.as_deref(),
        Some("gpt-5.2")
    );
    assert_readonly_redacted_prompt(&factory.messages.lock().unwrap());
}
