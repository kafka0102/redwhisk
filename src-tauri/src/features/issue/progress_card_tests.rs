use rusqlite::{params, Connection};

use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::workflow::{WorkflowNodeType, WorkflowReportMode};
use crate::types::workflow_run::{
    NewWorkflowRunEventRecord, WorkflowRunDetail, WorkflowRunEventRecord, WorkflowRunEventType,
    WorkflowRunNodeRecord, WorkflowRunNodeStatus, WorkflowRunRecord, WorkflowRunStatus,
    WorkflowWorkspaceMode,
};

use super::progress_card::{render_workflow_progress_card, PROGRESS_CARD_HEADER};
use super::progress_sync::sync_workflow_progress_in_connection;
use super::progress_sync_tests::{insert_link, sample_snapshot, seed_run, setup_db};

pub(super) fn sample_run_detail(node_count: usize, with_secrets: bool) -> WorkflowRunDetail {
    let nodes = (0..node_count)
        .map(|idx| {
            let is_last = idx + 1 == node_count;
            let summary = if with_secrets {
                Some(format!(
                    "checked /Users/alice/repo/secret.txt with token ghp_secret123 step {idx}"
                ))
            } else {
                Some(format!("step-{idx} payload {}", "x".repeat(220)))
            };
            WorkflowRunNodeRecord {
                id: (idx + 1) as i64,
                run_id: 99,
                node_id: format!("n-{idx}"),
                node_order: idx as i64,
                name: format!("Step {idx}"),
                node_type: WorkflowNodeType::Agent,
                status: if is_last && !with_secrets {
                    WorkflowRunNodeStatus::Running
                } else {
                    WorkflowRunNodeStatus::Succeeded
                },
                attempt: 1,
                rework_count: 0,
                max_reworks: 2,
                reject_to_node_id: None,
                require_confirm_after: false,
                report_mode: WorkflowReportMode::Card,
                team_member_id: None,
                member_name_snapshot: Some("Reviewer".to_string()),
                agent_type_snapshot: None,
                session_id: None,
                gate_decision: None,
                gate_reason: None,
                summary,
                gate_result: None,
                skip_reason: None,
                waiting_reason: None,
                started_at: Some(1_000),
                finished_at: if is_last && !with_secrets {
                    None
                } else {
                    Some(2_000)
                },
                updated_at: 2_000,
            }
        })
        .collect();
    WorkflowRunDetail {
        initial_prompt: None,
        pending_plan_revision_count: 0,
        run: WorkflowRunRecord {
            id: 99,
            project_id: 1,
            issue_id: 10,
            workflow_definition_id: None,
            team_id: None,
            workflow_name_snapshot: if with_secrets {
                "Deploy /Users/alice/repo/secret.txt ghp_secret123".to_string()
            } else {
                "Long Workflow".to_string()
            },
            team_name_snapshot: "Core".to_string(),
            snapshot: sample_snapshot(),
            status: WorkflowRunStatus::Running,
            revision: 1,
            active_node_id: Some(format!("n-{}", node_count.saturating_sub(1))),
            anchor_session_id: None,
            source_session_id: None,
            workspace_mode: WorkflowWorkspaceMode::CurrentBranch,
            workspace_path: Some("/Users/alice/repo/secret.txt".to_string()),
            target_branch: None,
            parent_run_id: None,
            parent_node_id: None,
            nesting_depth: 0,
            directive_rounds_used: 0,
            last_directive_pair: None,
            consecutive_pair_rounds: 0,
            started_at: 1_000,
            finished_at: None,
            updated_at: 2_000,
        },
        nodes,
    }
}

pub(super) fn append_ev(
    conn: &Connection,
    run_id: i64,
    node_id: Option<&str>,
    event_type: WorkflowRunEventType,
    payload: serde_json::Value,
    created_at: i64,
) -> WorkflowRunEventRecord {
    WorkflowRunRepository::new(conn)
        .append_event(&NewWorkflowRunEventRecord {
            run_id,
            issue_id: 10,
            project_id: 1,
            node_id: node_id.map(str::to_string),
            event_type,
            attempt: 1,
            rework_count: 0,
            payload,
            created_at,
        })
        .expect("append event")
}

#[test]
fn progress_card_sanitizes_paths_and_secrets_and_collapses_over_8000_chars() {
    let rendered = render_workflow_progress_card(&sample_run_detail(2, true), 1, 10_000);
    let lines: Vec<&str> = rendered.lines().collect();
    assert_eq!(lines[0], PROGRESS_CARD_HEADER);
    assert_eq!(lines[1], "<!-- redwhisk:progress run=99 v=1 -->");
    assert!(rendered.contains("[REDACTED_PATH]"));
    assert!(rendered.contains("[REDACTED_SECRET]"));
    assert!(!rendered.contains("/Users/alice"));
    assert!(!rendered.contains("ghp_secret123"));

    let collapsed = render_workflow_progress_card(&sample_run_detail(60, false), 2, 12_000);
    assert!(collapsed.chars().count() <= 8_000);
    assert!(collapsed.contains("Collapsed"));
    assert!(collapsed.contains("RedWhisk"));
}

#[test]
fn workflow_progress_sync_respects_all_four_progress_modes_and_milestones() {
    let conn = setup_db();
    let link_off = insert_link(&conn, "acme/off", "off", "synced", 1);
    let link_card = insert_link(&conn, "acme/card", "card", "synced", 2);
    let link_ms = insert_link(&conn, "acme/ms", "card_plus_milestones", "synced", 3);
    let link_append = insert_link(&conn, "acme/app", "append", "synced", 4);
    let link_local = insert_link(&conn, "acme/local", "card", "kept_local", 5);
    let run_id = seed_run(&conn);

    let ev1 = append_ev(
        &conn,
        run_id,
        None,
        WorkflowRunEventType::RunStarted,
        serde_json::json!({}),
        1_001,
    );
    sync_workflow_progress_in_connection(&conn, run_id, &[ev1]).expect("first sync");
    let items = IssueOutboxRepository::new(&conn)
        .list_for_issue(10)
        .expect("outbox");
    assert!(items
        .iter()
        .all(|i| i.link_id != link_off && i.link_id != link_local));
    assert_eq!(
        items.iter().find(|i| i.link_id == link_card).unwrap().op,
        "post_comment"
    );
    assert_eq!(
        items
            .iter()
            .find(|i| i.link_id == link_append)
            .unwrap()
            .coalesce_key
            .as_deref(),
        Some(format!("progress_append:{run_id}").as_str())
    );

    let batch = vec![
        append_ev(
            &conn,
            run_id,
            Some("build"),
            WorkflowRunEventType::NodeSucceeded,
            serde_json::json!({"summary":"build ok"}),
            1_002,
        ),
        append_ev(
            &conn,
            run_id,
            Some("review"),
            WorkflowRunEventType::GateWaiting,
            serde_json::json!({"waitingReason":"please review"}),
            1_003,
        ),
        append_ev(
            &conn,
            run_id,
            Some("review"),
            WorkflowRunEventType::GateDecided,
            serde_json::json!({"reason":"approved"}),
            1_004,
        ),
        append_ev(
            &conn,
            run_id,
            Some("review"),
            WorkflowRunEventType::Rework,
            serde_json::json!({"reason":"fix"}),
            1_005,
        ),
        append_ev(
            &conn,
            run_id,
            Some("build"),
            WorkflowRunEventType::NodeFailed,
            serde_json::json!({"summary":"boom"}),
            1_006,
        ),
        append_ev(
            &conn,
            run_id,
            None,
            WorkflowRunEventType::RunFinished,
            serde_json::json!({"status":"completed"}),
            1_007,
        ),
    ];
    sync_workflow_progress_in_connection(&conn, run_id, &batch).expect("second sync");
    let after = IssueOutboxRepository::new(&conn)
        .list_for_issue(10)
        .expect("outbox after");
    assert_eq!(
        after
            .iter()
            .filter(|i| i.link_id == link_card && i.op == "edit_comment")
            .count(),
        1
    );
    let ms_posts = after
        .iter()
        .filter(|i| i.link_id == link_ms && i.op == "post_comment" && i.coalesce_key.is_none())
        .count();
    assert_eq!(ms_posts, 6, "comment node + 5 milestone events");
    let local_comments: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM issue_comments WHERE issue_id = 10 AND run_id = ?1 AND kind = 'progress'",
            params![run_id],
            |r| r.get(0),
        )
        .expect("count");
    assert_eq!(local_comments, 1);
}
