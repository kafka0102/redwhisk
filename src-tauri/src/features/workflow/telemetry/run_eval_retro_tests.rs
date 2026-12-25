use std::fs;

use rusqlite::params;

use super::collector::list_run_node_telemetry;
use super::run_eval::{evaluate_and_persist_run_eval, load_run_eval_events};
use super::run_eval_retro::compute_run_eval_retro_advice;
use crate::features::workflow::engine::runtime_test_fixtures::{
    make_node, setup_env_with_nodes, TestRuntimeEnv,
};
use crate::types::agent_team::ToolPermission;
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_eval::RunManualRetroCandidateMode;
use crate::types::workflow_run::{WorkflowRunEventType, WorkflowWorkspaceMode};

pub(super) fn insert_session_row(
    conn: &rusqlite::Connection,
    session_id: i64,
    number: i64,
    provider_session_id: Option<&str>,
    workspace_path: Option<&str>,
    working_dir: &str,
    log_path: &str,
) {
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, issue_id, agent_profile_id, provider_session_id, status, attention,
            working_dir, workspace_path, command_snapshot, prompt_snapshot, log_path,
            last_active_at, started_at, number, display_mode, del
         ) VALUES (?1, 1, 10, 1, ?2, 'closed', 'none', ?3, ?4, 'claude', '', ?5, 100, 100, ?6, 'json', 0)",
        params![
            session_id,
            provider_session_id,
            working_dir,
            workspace_path,
            log_path,
            number
        ],
    )
    .unwrap();
}

pub(super) fn insert_telemetry(
    conn: &rusqlite::Connection,
    run_id: i64,
    node_id: &str,
    attempt: i64,
    session_id: i64,
    member_id: i64,
    ms: i64,
    failed_calls: i64,
    rework: i64,
    outcome: &str,
) {
    conn.execute(
        "INSERT INTO workflow_run_node_telemetry (
            run_id, node_id, attempt, session_id, team_member_id, agent_type,
            processing_ms, token_input, token_output, token_cache,
            tool_calls_total, tool_calls_failed, rework_triggered, rework_reason,
            outcome, started_at, finished_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, 'claude', ?6, 1000, 500, 0, 10, ?7, ?8, NULL, ?9, 100, 200)",
        params![
            run_id,
            node_id,
            attempt,
            session_id,
            member_id,
            ms,
            failed_calls,
            rework,
            outcome
        ],
    )
    .unwrap();
}

pub(super) fn add_extra_member(
    env: &TestRuntimeEnv,
    name: &str,
    tool_permission: ToolPermission,
    default_model: Option<&str>,
) -> i64 {
    env.conn
        .execute(
            "INSERT INTO team_members (team_id, name, abbr, avatar_color, summary, agent_profile_id, default_model, tool_permission, instructions, sort_order, created_at, updated_at)
             VALUES (?1, ?2, 'M', '#123456', '', 1, ?3, ?4, '', 10, 1, 1)",
            params![env.team_id, name, default_model, tool_permission.as_db_str()],
        )
        .unwrap();
    env.conn.last_insert_rowid()
}

#[test]
fn clean_run_does_not_recommend_retro_and_hydrates_advice() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "nd-dev",
            "Dev",
            WorkflowNodeType::Agent,
            Some(mid),
        )]
    });
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let run_id = detail.run.id;
    let clean_log = env.data_dir.join("clean_never_read.log");
    fs::write(
        &clean_log,
        "CLEAN_SENTINEL_NEVER_READ cargo test failed AGENTS.md missing\n",
    )
    .unwrap();
    let repo_str = env.repo_dir.to_string_lossy().to_string();
    insert_session_row(
        &env.conn,
        501,
        501,
        Some("prov-clean"),
        Some(&repo_str),
        &repo_str,
        &clean_log.to_string_lossy(),
    );
    insert_telemetry(
        &env.conn,
        run_id,
        "nd-dev",
        1,
        501,
        env.member_id,
        10_000,
        0,
        0,
        "succeeded",
    );
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 300 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', session_id = 501 WHERE run_id = ?1",
            params![run_id],
        )
        .unwrap();

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let eval = evaluate_and_persist_run_eval(&env.conn, &fresh, 400).unwrap();
    let advice = eval.retro_advice.expect("retro_advice must be hydrated");
    assert!(!advice.should_recommend);
    assert_eq!(advice.high_friction_session_count, 0);
    assert!(advice.evidence_summary_by_dim.is_empty());
    assert_eq!(advice.candidates[0].node_id, "nd-dev");
    assert_eq!(
        advice.candidates[0].mode,
        RunManualRetroCandidateMode::Resume
    );
    assert!(advice.candidates[0].is_recommended);
    assert_eq!(advice.candidates[1].node_id, "nd-dev");
    assert_eq!(advice.candidates[1].mode, RunManualRetroCandidateMode::New);
}

#[test]
fn high_friction_run_recommends_retro_and_never_reads_clean_session_log() {
    let env = setup_env_with_nodes(|mid| {
        vec![make_node(
            "nd-dev",
            "Dev",
            WorkflowNodeType::Agent,
            Some(mid),
        )]
    });
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let run_id = detail.run.id;
    let clean_log = env.data_dir.join("clean_sentinel.log");
    let dirty_log = env.data_dir.join("dirty_hf.log");
    // Put a unique AGENTS.md keyword ONLY in the clean log so reading it would add AgentsMd dimension.
    fs::write(
        &clean_log,
        "AGENTS.md CLEAN_SENTINEL_NEVER_READ missing rule\n",
    )
    .unwrap();
    fs::write(
        &dirty_log,
        "error: vitest failed in auth module sk-secret-abc123\n",
    )
    .unwrap();
    let repo_str = env.repo_dir.to_string_lossy().to_string();
    insert_session_row(
        &env.conn,
        601,
        601,
        Some("prov-clean"),
        Some(&repo_str),
        &repo_str,
        &clean_log.to_string_lossy(),
    );
    insert_session_row(
        &env.conn,
        602,
        602,
        Some("prov-dirty"),
        Some(&repo_str),
        &repo_str,
        &dirty_log.to_string_lossy(),
    );
    insert_telemetry(
        &env.conn,
        run_id,
        "nd-dev",
        1,
        601,
        env.member_id,
        10_000,
        0,
        0,
        "succeeded",
    );
    insert_telemetry(
        &env.conn,
        run_id,
        "nd-dev",
        2,
        602,
        env.member_id,
        350_000,
        4,
        1,
        "rework",
    );
    env.conn
        .execute(
            "INSERT INTO workflow_run_events (run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at)
             VALUES (?1, 10, 1, 'nd-dev', ?2, 2, 1, '{\"reason\":\"fix\"}', 250)",
            params![run_id, WorkflowRunEventType::Rework.as_db_str()],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_runs SET status = 'completed', finished_at = 300 WHERE id = ?1",
            params![run_id],
        )
        .unwrap();
    env.conn
        .execute(
            "UPDATE workflow_run_nodes SET status = 'succeeded', attempt = 2, session_id = 602 WHERE run_id = ?1",
            params![run_id],
        )
        .unwrap();

    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let telemetry = list_run_node_telemetry(&env.conn, run_id).unwrap();
    let events = load_run_eval_events(&env.conn, run_id).unwrap();
    let advice = compute_run_eval_retro_advice(&env.conn, &fresh, &events, &telemetry).unwrap();

    assert!(advice.should_recommend);
    assert_eq!(advice.high_friction_session_count, 1);
    assert!(
        advice.evidence_summary_by_dim.iter().any(
            |d| d.dimension == crate::types::workflow_eval::RetroDimensionKey::AutomationChecks
        ),
        "dirty log evidence should be counted"
    );
    assert!(
        !advice
            .evidence_summary_by_dim
            .iter()
            .any(|d| d.dimension == crate::types::workflow_eval::RetroDimensionKey::AgentsMd),
        "clean session log must never be read"
    );
    // Latest attempt (2) is recommended first; prior attempt (1) is also listed.
    assert_eq!(advice.candidates[0].attempt, Some(2));
    assert_eq!(advice.candidates[0].session_id, Some(602));
    assert!(advice.candidates[0].is_recommended);
    assert_eq!(
        advice.recommended_target_id.as_deref(),
        Some(advice.candidates[0].target_id.as_str())
    );
    assert!(advice
        .candidates
        .iter()
        .any(|c| c.mode == RunManualRetroCandidateMode::Resume
            && c.attempt == Some(1)
            && c.session_id == Some(601)));
}

#[test]
fn dev_node_resolution_respects_three_tier_priority() {
    // Tier 1: reject_to_node_id target beats ReadWrite permission and last agent.
    let env1 = setup_env_with_nodes(|mid| {
        let mut plan = make_node("nd-plan", "Plan", WorkflowNodeType::Agent, Some(mid));
        let dev = make_node("nd-dev", "Dev", WorkflowNodeType::Agent, Some(mid));
        let mut cr = make_node("nd-cr", "CR", WorkflowNodeType::Agent, Some(mid));
        cr.reject_to_node_id = Some("nd-plan".to_string());
        plan.max_reworks = 1;
        vec![plan, dev, cr]
    });
    let detail1 = env1.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let advice1 = compute_run_eval_retro_advice(&env1.conn, &detail1, &[], &[]).unwrap();
    let rec1 = advice1
        .candidates
        .iter()
        .find(|c| c.is_recommended)
        .expect("recommended");
    assert_eq!(rec1.node_id, "nd-plan");

    // Tier 2: ReadWrite member beats trailing ReadOnly agent when no reject_to target exists.
    let env2 = setup_env_with_nodes(|mid| {
        vec![make_node(
            "nd-init",
            "Init",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let rw_mid = add_extra_member(&env2, "Coder", ToolPermission::ReadWrite, None);
    let ro_mid = add_extra_member(&env2, "Reviewer", ToolPermission::ReadOnly, None);
    let wf2_id = crate::features::workflow::service::save_workflow_definition_in_connection(
        &env2.conn,
        crate::types::workflow::SaveWorkflowDefinitionInput {
            id: None,
            name: "Tier2".to_string(),
            default_team_id: env2.team_id,
            template_key: None,
            nodes: vec![
                make_node("nd-ro-1", "Plan", WorkflowNodeType::Agent, Some(ro_mid)),
                make_node("nd-rw", "Code", WorkflowNodeType::Agent, Some(rw_mid)),
                make_node("nd-ro-2", "Review", WorkflowNodeType::Agent, Some(ro_mid)),
            ],
        },
    )
    .unwrap()
    .id;
    let mut in2 = env2.start_input(10, WorkflowWorkspaceMode::CurrentBranch);
    in2.workflow_id = Some(wf2_id);
    let detail2 = env2.svc().start_workflow_run(in2).unwrap();
    let advice2 = compute_run_eval_retro_advice(&env2.conn, &detail2, &[], &[]).unwrap();
    let rec2 = advice2
        .candidates
        .iter()
        .find(|c| c.is_recommended)
        .expect("recommended");
    assert_eq!(rec2.node_id, "nd-rw");

    // Tier 3: Last non-skipped agent wins when all agents are ReadOnly and no reject_to target.
    let env3 = setup_env_with_nodes(|mid| {
        vec![make_node(
            "nd-init",
            "Init",
            WorkflowNodeType::Interactive,
            Some(mid),
        )]
    });
    let ro3_mid = add_extra_member(&env3, "Analyst", ToolPermission::ReadOnly, None);
    let wf3_id = crate::features::workflow::service::save_workflow_definition_in_connection(
        &env3.conn,
        crate::types::workflow::SaveWorkflowDefinitionInput {
            id: None,
            name: "Tier3".to_string(),
            default_team_id: env3.team_id,
            template_key: None,
            nodes: {
                let mut skipped =
                    make_node("nd-a3", "Skipped", WorkflowNodeType::Agent, Some(ro3_mid));
                skipped.optional = true;
                vec![
                    make_node("nd-a1", "First", WorkflowNodeType::Agent, Some(ro3_mid)),
                    make_node("nd-a2", "Second", WorkflowNodeType::Agent, Some(ro3_mid)),
                    skipped,
                ]
            },
        },
    )
    .unwrap()
    .id;
    let mut in3 = env3.start_input(10, WorkflowWorkspaceMode::CurrentBranch);
    in3.workflow_id = Some(wf3_id);
    in3.skipped_node_ids = vec!["nd-a3".to_string()];
    let detail3 = env3.svc().start_workflow_run(in3).unwrap();
    assert_eq!(
        detail3.nodes[2].status,
        crate::types::workflow_run::WorkflowRunNodeStatus::Skipped
    );
    let advice3 = compute_run_eval_retro_advice(&env3.conn, &detail3, &[], &[]).unwrap();
    let rec3 = advice3
        .candidates
        .iter()
        .find(|c| c.is_recommended)
        .expect("recommended");
    assert_eq!(rec3.node_id, "nd-a2");
}

#[test]
fn candidates_mark_all_cannot_resume_reasons() {
    let env = setup_env_with_nodes(|mid| {
        vec![
            make_node("nd-none", "NoSession", WorkflowNodeType::Agent, Some(mid)),
            make_node("nd-noprov", "NoProv", WorkflowNodeType::Agent, Some(mid)),
            make_node(
                "nd-missing-ws",
                "MissingWs",
                WorkflowNodeType::Agent,
                Some(mid),
            ),
            make_node("nd-ok", "Ok", WorkflowNodeType::Agent, Some(mid)),
        ]
    });
    let detail = env.start_default_run(WorkflowWorkspaceMode::CurrentBranch);
    let run_id = detail.run.id;
    let repo_str = env.repo_dir.to_string_lossy().to_string();
    let empty_log = env.data_dir.join("empty.log");
    fs::write(&empty_log, "").unwrap();
    insert_session_row(
        &env.conn,
        801,
        801,
        None,
        Some(&repo_str),
        &repo_str,
        &empty_log.to_string_lossy(),
    );
    insert_session_row(
        &env.conn,
        802,
        802,
        Some("prov-ws"),
        Some("/nonexistent/missing-ws"),
        &repo_str,
        &empty_log.to_string_lossy(),
    );
    insert_session_row(
        &env.conn,
        803,
        803,
        Some("prov-ok"),
        Some(&repo_str),
        &repo_str,
        &empty_log.to_string_lossy(),
    );
    for (nid, sid) in [
        ("nd-none", None),
        ("nd-noprov", Some(801)),
        ("nd-missing-ws", Some(802)),
        ("nd-ok", Some(803)),
    ] {
        env.conn
            .execute(
                "UPDATE workflow_run_nodes SET session_id = ?1 WHERE run_id = ?2 AND node_id = ?3",
                params![sid, run_id, nid],
            )
            .unwrap();
    }
    env.conn
        .execute("UPDATE issues SET status = 'completed' WHERE id = 10", [])
        .unwrap();
    let fresh = env.svc().get_workflow_run(run_id).unwrap();
    let advice = compute_run_eval_retro_advice(&env.conn, &fresh, &[], &[]).unwrap();
    let reason_of = |nid: &str| {
        advice
            .candidates
            .iter()
            .find(|c| c.mode == RunManualRetroCandidateMode::Resume && c.node_id == nid)
            .unwrap()
            .cannot_resume_reason
            .clone()
    };
    assert_eq!(reason_of("nd-none").as_deref(), Some("missing_session"));
    assert_eq!(
        reason_of("nd-noprov").as_deref(),
        Some("missing_provider_session_id")
    );
    assert_eq!(
        reason_of("nd-missing-ws").as_deref(),
        Some("workspace_missing")
    );
    assert_eq!(reason_of("nd-ok").as_deref(), Some("issue_not_resumable"));
}
