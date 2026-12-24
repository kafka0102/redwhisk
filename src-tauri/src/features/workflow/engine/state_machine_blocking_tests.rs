use serde_json::json;

use crate::types::issue::{IssueRecord, IssueStatus};
use crate::types::workflow::WorkflowNodeType;
use crate::types::workflow_run::{WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus};

use super::node_prompt::{build_node_prompt, LaunchNodeArgs};
use super::state_machine_test_fixtures::{
    complete_node, gate_input, init_input, make_snapshot, node_cfg, reject_gate,
};
use super::*;

fn blocking_item(
    category: GateBlockingCategory,
    location: &str,
    blocking: bool,
    message: &str,
    fix_requirement: Option<&str>,
) -> GateBlockingItem {
    GateBlockingItem {
        category,
        location: location.to_string(),
        blocking,
        message: message.to_string(),
        fix_requirement: fix_requirement.map(str::to_string),
    }
}

fn sample_issue() -> IssueRecord {
    IssueRecord {
        id: 10,
        number: 42,
        project_id: 1,
        title: "Structured CR".to_string(),
        description: "Verify blocking checklist".to_string(),
        attachments: Vec::new(),
        labels: Vec::new(),
        label_ids: Vec::new(),
        status: IssueStatus::Running,
        linked_session_id: None,
        linked_session_status: None,
        linked_session_attention: None,
        linked_session_log_path: None,
        linked_session_latest_output: None,
        linked_session_agent_profile_id: None,
        linked_session_display_mode: None,
        linked_session_provider_session_id: None,
        linked_session_agent_type: None,
        created_at: 1,
        updated_at: 1,
        status_changed_at: 1,
        parent_issue_id: None,
        stage: 0,
    }
}

#[test]
fn state_machine_rework_rejects_missing_or_invalid_blocking_without_closing_session() {
    let n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    let mut n1 = node_cfg("n1", WorkflowNodeType::Agent);
    n1.reject_to_node_id = Some("n0".into());
    let mut tr =
        initialize_run(init_input(301, make_snapshot(vec![n0, n1], vec![], vec![]))).expect("init");
    tr = complete_interactive_node(tr.state, complete_node("n0", None, 2_000)).expect("n0");
    tr.state.nodes[1].session_id = Some(901);

    for bad_blocking in [
        vec![],
        vec![blocking_item(
            GateBlockingCategory::Docs,
            "docs/a.md:1",
            false,
            "note only",
            None,
        )],
        vec![blocking_item(
            GateBlockingCategory::Spec,
            "   ",
            true,
            "valid msg",
            None,
        )],
        vec![blocking_item(
            GateBlockingCategory::Spec,
            "src/a.rs:1",
            true,
            "   ",
            None,
        )],
    ] {
        let err = submit_gate_result(
            tr.state.clone(),
            SubmitGateResultInput {
                blocking: bad_blocking,
                ..gate_input("n1", 1, GateDecisionInput::Rework, "redo", 3_000)
            },
        )
        .expect_err("invalid rework blocking must fail");
        assert_eq!(err.kind, EngineErrorKind::Validation);
        assert_eq!(err.reason, "gateBlockingRequired");
    }
    assert_eq!(tr.state.nodes[1].status, WorkflowRunNodeStatus::Running);
    assert_eq!(tr.state.nodes[1].session_id, Some(901));
    assert_eq!(tr.state.nodes[1].attempt, 1);

    let make_items = |count: usize| {
        (0..count)
            .map(|i| {
                blocking_item(
                    GateBlockingCategory::Other,
                    &format!("f{i}.rs:1"),
                    true,
                    "fix",
                    None,
                )
            })
            .collect::<Vec<_>>()
    };
    let too_many = submit_gate_result(
        tr.state.clone(),
        SubmitGateResultInput {
            blocking: make_items(51),
            ..gate_input("n1", 1, GateDecisionInput::Pass, "ok", 3_000)
        },
    )
    .expect_err("51 blocking items must fail");
    assert_eq!(too_many.reason, "gateResultTooManyItems");

    let exact_50 = submit_gate_result(
        tr.state.clone(),
        SubmitGateResultInput {
            blocking: make_items(50),
            ..gate_input("n1", 1, GateDecisionInput::Pass, "ok", 3_000)
        },
    )
    .expect("50 blocking items allowed");
    assert_eq!(
        exact_50.state.nodes[1]
            .gate_result
            .as_ref()
            .expect("gate_result")["blocking"]
            .as_array()
            .unwrap()
            .len(),
        50
    );

    let passed = submit_gate_result(
        tr.state,
        SubmitGateResultInput {
            blocking: vec![blocking_item(
                GateBlockingCategory::Evidence,
                &"p".repeat(600),
                false,
                &"q".repeat(2200),
                Some("   "),
            )],
            ..gate_input("n1", 1, GateDecisionInput::Pass, "ok", 3_000)
        },
    )
    .expect("pass with note allowed");
    let stored = &passed.state.nodes[1]
        .gate_result
        .as_ref()
        .expect("gate_result")["blocking"];
    assert_eq!(stored[0]["location"].as_str().unwrap().chars().count(), 500);
    assert_eq!(stored[0]["message"].as_str().unwrap().chars().count(), 2000);
    assert!(stored[0].get("fixRequirement").is_none());
}

#[test]
fn auto_rework_persists_blocking_counts_and_forwards_full_checklist() {
    let n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    let mut n1 = node_cfg("n1", WorkflowNodeType::Agent);
    n1.reject_to_node_id = Some("n0".into());
    n1.max_reworks = 1;
    let items = vec![
        blocking_item(
            GateBlockingCategory::Correctness,
            "src/a.rs:10",
            true,
            "panic on None",
            Some("return Err"),
        ),
        blocking_item(
            GateBlockingCategory::Correctness,
            "src/a.rs:20",
            true,
            "off by one",
            None,
        ),
        blocking_item(
            GateBlockingCategory::TestQuality,
            "src/a_test.rs:5",
            true,
            "missing negative case",
            Some("add test"),
        ),
        blocking_item(
            GateBlockingCategory::Docs,
            "README.md:2",
            false,
            "minor typo",
            None,
        ),
    ];

    let mut tr =
        initialize_run(init_input(302, make_snapshot(vec![n0, n1], vec![], vec![]))).expect("init");
    tr = complete_interactive_node(tr.state, complete_node("n0", None, 2_000)).expect("n0");
    let rw1 = submit_gate_result(
        tr.state,
        SubmitGateResultInput {
            blocking: items.clone(),
            ..gate_input("n1", 1, GateDecisionInput::Rework, "CR rework", 3_000)
        },
    )
    .expect("rework 1");

    let gate_blocking = &rw1.state.nodes[1]
        .gate_result
        .as_ref()
        .expect("gate_result")["blocking"];
    assert_eq!(gate_blocking.as_array().unwrap().len(), 4);
    assert!(gate_blocking[1].get("fixRequirement").is_none());

    let rw_ev = rw1
        .events
        .iter()
        .find(|e| e.event_type == WorkflowRunEventType::Rework)
        .expect("rework event");
    assert_eq!(rw_ev.payload["blocking"].as_array().unwrap().len(), 4);
    assert_eq!(
        rw_ev.payload["blockingCategoryCounts"],
        json!({"correctness": 2, "test_quality": 1})
    );
    assert!(matches!(
        rw1.effects.iter().find(|e| matches!(e, EngineEffect::LaunchNodeSession { .. })),
        Some(EngineEffect::LaunchNodeSession {
            node_id,
            rework_source_summary,
            blocking,
            ..
        }) if node_id == "n0" && rework_source_summary.is_none() && blocking == &items
    ));

    let after_n0 =
        complete_interactive_node(rw1.state, complete_node("n0", None, 4_000)).expect("n0 v2");
    let rw2 = submit_gate_result(
        after_n0.state,
        SubmitGateResultInput {
            blocking: vec![items[0].clone(), items[3].clone()],
            ..gate_input("n1", 2, GateDecisionInput::Rework, "still broken", 5_000)
        },
    )
    .expect("rework limit exceeded");
    let wait_ev = rw2
        .events
        .iter()
        .find(|e| e.event_type == WorkflowRunEventType::GateWaiting)
        .expect("limit gate_waiting");
    assert_eq!(wait_ev.payload["waitingReason"], "rework_limit_exceeded");
    assert_eq!(wait_ev.payload["blocking"].as_array().unwrap().len(), 2);
    assert_eq!(
        wait_ev.payload["blockingCategoryCounts"],
        json!({"correctness": 1})
    );

    let mut invalid_target_node = node_cfg("x0", WorkflowNodeType::Agent);
    invalid_target_node.reject_to_node_id = None;
    let tr_inv = initialize_run(init_input(
        303,
        make_snapshot(vec![invalid_target_node], vec![], vec![]),
    ))
    .expect("init inv");
    let inv = submit_gate_result(
        tr_inv.state,
        SubmitGateResultInput {
            blocking: vec![items[2].clone(), items[3].clone()],
            ..gate_input("x0", 1, GateDecisionInput::Rework, "bad target", 2_000)
        },
    )
    .expect("invalid target");
    let inv_ev = inv
        .events
        .iter()
        .find(|e| e.event_type == WorkflowRunEventType::GateWaiting)
        .expect("invalid_reject_target event");
    assert_eq!(inv_ev.payload["waitingReason"], "invalid_reject_target");
    assert_eq!(inv_ev.payload["blocking"].as_array().unwrap().len(), 2);
    assert_eq!(
        inv_ev.payload["blockingCategoryCounts"],
        json!({"test_quality": 1})
    );
}

#[test]
fn human_reject_after_limit_forwards_blocking_only_for_in_flight_source_without_event_counts() {
    let n0 = node_cfg("n0", WorkflowNodeType::Interactive);
    let mut n1 = node_cfg("n1", WorkflowNodeType::Agent);
    n1.reject_to_node_id = Some("n0".into());
    n1.max_reworks = 0;
    let items = vec![
        blocking_item(
            GateBlockingCategory::Spec,
            "spec.md:12",
            true,
            "misses AC-08",
            Some("enforce check"),
        ),
        blocking_item(
            GateBlockingCategory::Docs,
            "doc.md:1",
            false,
            "minor wording",
            None,
        ),
    ];
    let mut tr =
        initialize_run(init_input(304, make_snapshot(vec![n0, n1], vec![], vec![]))).expect("init");
    tr = complete_interactive_node(tr.state, complete_node("n0", None, 2_000)).expect("n0");
    let waiting = submit_gate_result(
        tr.state,
        SubmitGateResultInput {
            blocking: items.clone(),
            ..gate_input("n1", 1, GateDecisionInput::Rework, "exceeded", 3_000)
        },
    )
    .expect("limit exceeded");

    let rejected = apply_human_gate_decision(
        waiting.state.clone(),
        reject_gate("n0", Some("address checklist")),
        4_000,
    )
    .expect("in-flight human reject");
    let rw_ev = rejected
        .events
        .iter()
        .find(|e| e.event_type == WorkflowRunEventType::Rework)
        .expect("human reject event");
    assert!(rw_ev.payload.get("blocking").is_none());
    assert!(rw_ev.payload.get("blockingCategoryCounts").is_none());
    assert!(matches!(
        rejected.effects.iter().find(|e| matches!(e, EngineEffect::LaunchNodeSession { .. })),
        Some(EngineEffect::LaunchNodeSession { node_id, blocking, .. })
            if node_id == "n0" && blocking == &items
    ));

    let mut no_blocking = waiting.state.clone();
    no_blocking.nodes[1].gate_result = Some(json!({"decision": "rework"}));
    let rejected_empty =
        apply_human_gate_decision(no_blocking, reject_gate("n0", Some("manual")), 4_000)
            .expect("human reject without blocking");
    assert!(matches!(
        rejected_empty.effects.iter().find(|e| matches!(e, EngineEffect::LaunchNodeSession { .. })),
        Some(EngineEffect::LaunchNodeSession { blocking, .. }) if blocking.is_empty()
    ));

    let mut completed = waiting.state;
    completed.run.status = WorkflowRunStatus::Completed;
    let review_reject =
        apply_human_gate_decision(completed, reject_gate("n0", Some("review note")), 5_000)
            .expect("review reject");
    assert!(matches!(
        review_reject.effects.iter().find(|e| matches!(e, EngineEffect::LaunchNodeSession { .. })),
        Some(EngineEffect::LaunchNodeSession { blocking, .. }) if blocking.is_empty()
    ));
}

#[test]
fn build_node_prompt_renders_checklist_dedups_summary_and_updates_footer() {
    let run = initialize_run(init_input(
        305,
        make_snapshot(
            vec![node_cfg("n0", WorkflowNodeType::Agent)],
            vec![],
            vec![],
        ),
    ))
    .expect("init")
    .state
    .run;
    let issue = sample_issue();
    let make_args = |gate_reason: Option<&str>,
                     upstream: Option<&str>,
                     blocking: Vec<GateBlockingItem>,
                     enable_gate_mcp: bool| LaunchNodeArgs {
        run_id: 305,
        node_id: "n0",
        attempt: 2,
        force_structured: true,
        enable_gate_mcp,
        workflow_run_node_id: "run:305:node:n0:attempt:2".to_string(),
        team_member_id: Some(10),
        agent_profile_id: Some(50),
        model: None,
        instruction: "Run checks".to_string(),
        gate_reason: gate_reason.map(str::to_string),
        rework_source_summary: upstream.map(str::to_string),
        blocking,
        baseline_isolation_section: None,
    };

    let same_prompt = build_node_prompt(
        &issue,
        &run,
        &make_args(
            Some("same summary"),
            Some("  same summary  "),
            vec![
                blocking_item(
                    GateBlockingCategory::Correctness,
                    "src/a.rs:10",
                    true,
                    "bad branch",
                    Some("handle None"),
                ),
                blocking_item(
                    GateBlockingCategory::Docs,
                    "README.md:2",
                    false,
                    "polish wording",
                    None,
                ),
            ],
            true,
        ),
    );
    assert_eq!(same_prompt.matches("same summary").count(), 1);
    assert!(!same_prompt.contains("Upstream feedback summary:"));
    assert!(same_prompt.contains("Blocking checklist to resolve:"));
    assert!(same_prompt
        .contains("[BLOCKING] [correctness] src/a.rs:10 — bad branch (Fix: handle None)"));
    assert!(same_prompt.contains("[NOTE] [docs] README.md:2 — polish wording"));
    assert!(!same_prompt.contains("polish wording (Fix:"));
    assert!(same_prompt.contains("rework"));
    assert!(same_prompt.contains("blocking=true"));

    let diff_prompt = build_node_prompt(
        &issue,
        &run,
        &make_args(Some("reason A"), Some("summary B"), vec![], false),
    );
    assert!(diff_prompt.contains("Rework / rerun reason:\nreason A"));
    assert!(diff_prompt.contains("Upstream feedback summary:\nsummary B"));
    assert!(!diff_prompt.contains("Blocking checklist to resolve:"));
    assert!(!diff_prompt.contains("submit_gate_result"));

    let upstream_only = build_node_prompt(
        &issue,
        &run,
        &make_args(None, Some("only upstream"), vec![], false),
    );
    assert!(!upstream_only.contains("Rework / rerun reason:"));
    assert!(upstream_only.contains("Upstream feedback summary:\nonly upstream"));
}
