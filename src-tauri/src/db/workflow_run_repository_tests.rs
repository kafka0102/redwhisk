use serde_json::json;

use super::workflow_run_repository_test_fixtures::{
    make_event, new_run, open_db_with_fixtures, sample_node,
};
use super::WorkflowRunRepository;
use crate::types::agent_profile::AgentType;
use crate::types::saved_agent_skill::SkillSourceKind;
use crate::types::workflow::{
    WorkflowNodeType, WorkflowSnapshotAgentProfile, WorkflowSnapshotSkill,
};
use crate::types::workflow_run::{
    WorkflowGateDecision, WorkflowRunEventType, WorkflowRunListFilter, WorkflowRunNodeStatus,
    WorkflowRunNodeUpdate, WorkflowRunStatus,
};

#[test]
fn create_run_persists_snapshot_ordered_nodes_events_and_rolls_back_on_error() {
    let (connection, fx) = open_db_with_fixtures();
    let repo = WorkflowRunRepository::new(&connection);

    let mut nd1 = sample_node("nd1", 1, WorkflowNodeType::Agent);
    nd1.require_confirm_after = true;
    nd1.reject_to_node_id = Some("nd0".to_string());
    nd1.gate_result = Some(json!({ "decision": "pass", "summary": "ready" }));
    let nd0 = sample_node("nd0", 0, WorkflowNodeType::Interactive);
    let nd2 = sample_node("nd2", 2, WorkflowNodeType::Approval);

    let detail = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.issue_id,
                WorkflowRunStatus::Running,
                1000,
            ),
            &[nd2, nd0, nd1],
            &[make_event(
                0,
                &fx,
                None,
                WorkflowRunEventType::RunStarted,
                0,
                1000,
            )],
        )
        .expect("create run");

    assert_eq!(detail.run.snapshot, fx.snapshot);
    let m0 = &detail.run.snapshot.execution.members[0];
    assert_eq!(
        m0.agent_profile,
        Some(WorkflowSnapshotAgentProfile {
            id: 1,
            name: "Codex".to_string(),
            agent_type: AgentType::Codex,
            command: "codex".to_string(),
            mode: "full-auto".to_string(),
            dangerous: true,
            enabled: true,
        })
    );
    assert_eq!(
        m0.required_skills,
        vec![WorkflowSnapshotSkill {
            id: 71,
            name: "tdd".to_string(),
            source_kind: SkillSourceKind::Local,
            summary: "TDD workflow".to_string(),
            managed_path: None,
        }]
    );
    assert_eq!(
        m0.available_skills,
        vec![WorkflowSnapshotSkill {
            id: 72,
            name: "review".to_string(),
            source_kind: SkillSourceKind::Managed,
            summary: "Code review".to_string(),
            managed_path: Some("/tmp/skills/review".to_string()),
        }]
    );
    assert_eq!(
        detail
            .nodes
            .iter()
            .map(|n| n.node_id.as_str())
            .collect::<Vec<_>>(),
        vec!["nd0", "nd1", "nd2"]
    );
    assert!(detail.nodes[1].require_confirm_after);
    assert_eq!(detail.nodes[1].reject_to_node_id.as_deref(), Some("nd0"));
    assert_eq!(
        detail.nodes[1].gate_result,
        Some(json!({ "decision": "pass", "summary": "ready" }))
    );
    assert_eq!(repo.get_run_detail(999_999).expect("missing query"), None);

    let events = repo
        .list_events(detail.run.id, None, None)
        .expect("list initial events");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event_type, WorkflowRunEventType::RunStarted);

    let dup_err = repo.create_run(
        new_run(
            &fx,
            fx.project_id,
            fx.issue_id,
            WorkflowRunStatus::Running,
            2000,
        ),
        &[
            sample_node("dup", 0, WorkflowNodeType::Agent),
            sample_node("dup", 1, WorkflowNodeType::Script),
        ],
        &[],
    );
    assert!(
        dup_err.is_err(),
        "duplicate node_id must fail and roll back"
    );
    let run_count: i64 = connection
        .query_row("SELECT COUNT(*) FROM workflow_runs", [], |r| r.get(0))
        .expect("count");
    assert_eq!(run_count, 1, "failed create_run must not leave partial row");
}

#[test]
fn list_runs_filters_by_project_issue_status_and_sorts_desc() {
    let (connection, fx) = open_db_with_fixtures();
    let repo = WorkflowRunRepository::new(&connection);

    let r1 = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.issue_id,
                WorkflowRunStatus::Running,
                2000,
            ),
            &[],
            &[],
        )
        .expect("r1")
        .run;
    let r2 = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.other_issue_id,
                WorkflowRunStatus::Completed,
                1000,
            ),
            &[],
            &[],
        )
        .expect("r2")
        .run;
    let r3 = repo
        .create_run(
            new_run(
                &fx,
                fx.other_project_id,
                20,
                WorkflowRunStatus::WaitingApproval,
                2000,
            ),
            &[],
            &[],
        )
        .expect("r3")
        .run;

    let list_ids = |filter: WorkflowRunListFilter| -> Vec<i64> {
        repo.list_runs(&filter)
            .expect("list")
            .into_iter()
            .map(|r| r.id)
            .collect()
    };
    assert_eq!(
        list_ids(WorkflowRunListFilter::default()),
        vec![r3.id, r1.id, r2.id]
    );
    assert_eq!(
        list_ids(WorkflowRunListFilter {
            project_id: Some(fx.project_id),
            ..Default::default()
        }),
        vec![r1.id, r2.id]
    );
    assert_eq!(
        list_ids(WorkflowRunListFilter {
            issue_id: Some(fx.other_issue_id),
            ..Default::default()
        }),
        vec![r2.id]
    );
    assert!(list_ids(WorkflowRunListFilter {
        project_id: Some(fx.other_project_id),
        issue_id: Some(fx.issue_id),
        ..Default::default()
    })
    .is_empty());
    assert_eq!(
        list_ids(WorkflowRunListFilter {
            project_id: Some(fx.project_id),
            statuses: Some(vec![WorkflowRunStatus::Running]),
            ..Default::default()
        }),
        vec![r1.id]
    );
    assert!(list_ids(WorkflowRunListFilter {
        statuses: Some(Vec::new()),
        ..Default::default()
    })
    .is_empty());
}

#[test]
fn update_node_and_run_fields_persists_clears_and_rejects_missing_ids() {
    let (connection, fx) = open_db_with_fixtures();
    let repo = WorkflowRunRepository::new(&connection);
    let created = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.issue_id,
                WorkflowRunStatus::Running,
                1000,
            ),
            &[sample_node("nd0", 0, WorkflowNodeType::Agent)],
            &[],
        )
        .expect("create run");

    let updated = repo
        .update_node(&WorkflowRunNodeUpdate {
            run_id: created.run.id,
            node_id: "nd0".to_string(),
            status: WorkflowRunNodeStatus::WaitingApproval,
            attempt: 2,
            rework_count: 1,
            session_id: Some(fx.session_id),
            gate_decision: Some(WorkflowGateDecision::Human),
            gate_reason: Some("needs review".to_string()),
            summary: Some("done part 1".to_string()),
            gate_result: Some(json!({ "decision": "human", "actionRequired": "approve" })),
            skip_reason: None,
            waiting_reason: Some("agent_human".to_string()),
            started_at: Some(1100),
            finished_at: Some(1200),
            updated_at: 1200,
        })
        .expect("update node");
    assert_eq!(
        (
            updated.status,
            updated.attempt,
            updated.rework_count,
            updated.session_id
        ),
        (
            WorkflowRunNodeStatus::WaitingApproval,
            2,
            1,
            Some(fx.session_id)
        )
    );
    assert_eq!(updated.waiting_reason.as_deref(), Some("agent_human"));

    let mut cleared = WorkflowRunNodeUpdate::from_node(&updated, 1300);
    cleared.status = WorkflowRunNodeStatus::Running;
    cleared.gate_decision = None;
    cleared.gate_result = None;
    cleared.waiting_reason = None;
    cleared.finished_at = None;
    let cleared_node = repo.update_node(&cleared).expect("clear nullable fields");
    assert_eq!(
        (
            cleared_node.gate_decision,
            cleared_node.gate_result,
            cleared_node.waiting_reason,
            cleared_node.finished_at
        ),
        (None, None, None, None)
    );

    assert_eq!(
        repo.update_anchor_session_id(created.run.id, Some(fx.session_id), 1400)
            .expect("anchor")
            .anchor_session_id,
        Some(fx.session_id)
    );
    assert_eq!(
        repo.update_workspace_path(created.run.id, Some("/tmp/wt-updated"), 1500)
            .expect("ws")
            .workspace_path
            .as_deref(),
        Some("/tmp/wt-updated")
    );
    let state = repo
        .update_run_state(
            created.run.id,
            WorkflowRunStatus::Completed,
            None,
            2,
            Some(1600),
            1600,
        )
        .expect("state");
    assert_eq!(
        (
            state.status,
            state.revision,
            state.active_node_id,
            state.finished_at
        ),
        (WorkflowRunStatus::Completed, 2, None, Some(1600))
    );

    assert!(repo.update_anchor_session_id(99999, None, 1).is_err());
    assert!(repo.update_workspace_path(99999, None, 1).is_err());
    assert!(repo
        .update_run_state(99999, WorkflowRunStatus::Failed, None, 1, None, 1)
        .is_err());
    let mut missing_node = cleared.clone();
    missing_node.node_id = "missing-node".to_string();
    assert!(repo.update_node(&missing_node).is_err());
    cleared.run_id = 99999;
    assert!(repo.update_node(&cleared).is_err());
}

#[test]
fn get_run_detail_and_list_run_details_populate_initial_prompt_variants() {
    let (connection, fx) = open_db_with_fixtures();
    connection
        .execute(
            "UPDATE issues SET description = '  Full description  ' WHERE id = ?1",
            [fx.issue_id],
        )
        .expect("update issue A desc");
    connection
        .execute(
            "UPDATE issues SET description = '   ' WHERE id = ?1",
            [fx.other_issue_id],
        )
        .expect("update issue B blank desc");
    connection
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del)
             VALUES (12, 1, 3, 'Issue C', 'Only desc', 'running', '[]', 1, 1, 0),
                    (13, 1, 4, 'Deleted Issue', 'Should hide', 'running', '[]', 1, 1, 1)",
            [],
        )
        .expect("seed issues 12 and 13");

    let repo = WorkflowRunRepository::new(&connection);
    let r_full = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.issue_id,
                WorkflowRunStatus::Running,
                4000,
            ),
            &[],
            &[],
        )
        .expect("r_full");
    let mut trimmed_ctx = new_run(
        &fx,
        fx.project_id,
        fx.issue_id,
        WorkflowRunStatus::Running,
        3500,
    );
    trimmed_ctx.snapshot.source_context_summary = Some("  carryover  ".to_string());
    let r_trimmed_ctx = repo
        .create_run(trimmed_ctx, &[], &[])
        .expect("r_trimmed_ctx");
    let r_no_desc = repo
        .create_run(
            new_run(
                &fx,
                fx.project_id,
                fx.other_issue_id,
                WorkflowRunStatus::Running,
                3000,
            ),
            &[],
            &[],
        )
        .expect("r_no_desc");
    let mut no_ctx = new_run(&fx, fx.project_id, 12, WorkflowRunStatus::Running, 2000);
    no_ctx.snapshot.source_context_summary = None;
    let r_no_ctx = repo.create_run(no_ctx, &[], &[]).expect("r_no_ctx");
    let mut blank_ctx = new_run(&fx, fx.project_id, 12, WorkflowRunStatus::Running, 1500);
    blank_ctx.snapshot.source_context_summary = Some("   ".to_string());
    let r_blank_ctx = repo.create_run(blank_ctx, &[], &[]).expect("r_blank_ctx");
    let r_missing = repo
        .create_run(
            new_run(&fx, fx.project_id, 13, WorkflowRunStatus::Running, 1000),
            &[],
            &[],
        )
        .expect("r_missing");

    let expected_full =
        "Issue #1: Issue A\n\nDescription:\nFull description\n\nContext from previous session:\ncarryover summary";
    let expected_trimmed_ctx =
        "Issue #1: Issue A\n\nDescription:\nFull description\n\nContext from previous session:\ncarryover";
    let expected_no_desc = "Issue #2: Issue B\n\nContext from previous session:\ncarryover summary";
    let expected_no_ctx = "Issue #3: Issue C\n\nDescription:\nOnly desc";

    let prompt_json = |detail: &crate::types::workflow_run::WorkflowRunDetail| {
        serde_json::to_value(detail)
            .expect("serialize detail")
            .get("initialPrompt")
            .and_then(serde_json::Value::as_str)
            .map(str::to_string)
    };

    assert_eq!(
        prompt_json(&repo.get_run_detail(r_full.run.id).unwrap().unwrap()).as_deref(),
        Some(expected_full)
    );
    assert_eq!(
        prompt_json(&repo.get_run_detail(r_trimmed_ctx.run.id).unwrap().unwrap()).as_deref(),
        Some(expected_trimmed_ctx)
    );
    assert_eq!(
        prompt_json(&repo.get_run_detail(r_no_desc.run.id).unwrap().unwrap()).as_deref(),
        Some(expected_no_desc)
    );
    assert_eq!(
        prompt_json(&repo.get_run_detail(r_no_ctx.run.id).unwrap().unwrap()).as_deref(),
        Some(expected_no_ctx)
    );
    assert_eq!(
        prompt_json(&repo.get_run_detail(r_blank_ctx.run.id).unwrap().unwrap()).as_deref(),
        Some(expected_no_ctx)
    );
    let missing_detail = repo.get_run_detail(r_missing.run.id).unwrap().unwrap();
    assert_eq!(missing_detail.initial_prompt, None);
    assert!(
        !serde_json::to_value(&missing_detail)
            .expect("serialize missing detail")
            .as_object()
            .expect("object")
            .contains_key("initialPrompt"),
        "None initial_prompt must be omitted when serialized"
    );

    let listed = repo
        .list_run_details(&WorkflowRunListFilter {
            project_id: Some(fx.project_id),
            ..Default::default()
        })
        .expect("list_run_details");
    assert_eq!(listed.len(), 6);
    assert_eq!(prompt_json(&listed[0]).as_deref(), Some(expected_full));
    assert_eq!(
        prompt_json(&listed[1]).as_deref(),
        Some(expected_trimmed_ctx)
    );
    assert_eq!(prompt_json(&listed[2]).as_deref(), Some(expected_no_desc));
    assert_eq!(prompt_json(&listed[3]).as_deref(), Some(expected_no_ctx));
    assert_eq!(prompt_json(&listed[4]).as_deref(), Some(expected_no_ctx));
    assert_eq!(prompt_json(&listed[5]), None);

    assert!(repo
        .list_run_details(&WorkflowRunListFilter {
            statuses: Some(Vec::new()),
            ..Default::default()
        })
        .expect("empty list_run_details")
        .is_empty());
}
