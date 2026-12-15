use std::fs;
use std::sync::{Arc, Mutex};

use rusqlite::params;
use tempfile::TempDir;

use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::types::workflow_run::WorkflowRunEventType;

use super::delivery_sync::sync_session_turn_completed_progress;
use super::github_issue_mirror::TrackerCapabilities;
use super::outbox_worker::drain_outbox_once;
use super::outbox_worker_tests::{MockTracker, MockTrackerState};
use super::progress_card::render_workflow_progress_card;
use super::progress_card_tests::{append_ev, sample_run_detail};
use super::progress_sync::sync_workflow_progress_in_connection;
use super::progress_sync_tests::{insert_link, seed_run, setup_db};

#[test]
fn can_edit_comment_false_enqueues_card_plus_milestones_as_append() {
    let conn = setup_db();
    let link_id = insert_link(&conn, "acme/noedit", "card_plus_milestones", "synced", 1);
    conn.execute(
        "UPDATE issue_links SET capabilities_snapshot = '{\"canWrite\":true,\"canEditComment\":false}' WHERE id = ?1",
        params![link_id],
    )
    .unwrap();
    let run_id = seed_run(&conn);

    let ev_started = append_ev(
        &conn,
        run_id,
        Some("build"),
        WorkflowRunEventType::NodeStarted,
        serde_json::json!({}),
        1_001,
    );
    sync_workflow_progress_in_connection(&conn, run_id, &[ev_started]).expect("sync started");
    assert!(
        IssueOutboxRepository::new(&conn)
            .list_for_issue(10)
            .unwrap()
            .is_empty(),
        "NodeStarted should not enqueue in append mode"
    );

    let ev_done = append_ev(
        &conn,
        run_id,
        Some("build"),
        WorkflowRunEventType::NodeSucceeded,
        serde_json::json!({"summary": "build ok"}),
        1_002,
    );
    let ev_gate = append_ev(
        &conn,
        run_id,
        Some("review"),
        WorkflowRunEventType::GateWaiting,
        serde_json::json!({"waitingReason": "review"}),
        1_003,
    );
    sync_workflow_progress_in_connection(&conn, run_id, &[ev_done, ev_gate]).expect("sync append");

    let items = IssueOutboxRepository::new(&conn)
        .list_for_issue(10)
        .unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].op, "post_comment");
    assert_eq!(
        items[0].coalesce_key.as_deref(),
        Some(format!("progress_append:{run_id}").as_str())
    );
}

#[test]
fn probe_can_edit_comment_false_persists_snapshot_for_subsequent_append() {
    let conn = setup_db();
    let link_id = insert_link(&conn, "acme/probe", "card_plus_milestones", "synced", 2);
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

    let state = Arc::new(Mutex::new(MockTrackerState {
        caps: Some(Ok(TrackerCapabilities {
            can_edit_comment: false,
            ..MockTracker::default_caps()
        })),
        ..Default::default()
    }));
    let drain_now = super::time::current_epoch_millis().unwrap() + 1_000;
    drain_outbox_once(&conn, drain_now, |link| {
        Ok(MockTracker::new(link.id, state.clone()))
    })
    .expect("drain");

    let link = IssueLinkRepository::new(&conn)
        .find_by_id(link_id)
        .unwrap()
        .unwrap();
    let snap: serde_json::Value = serde_json::from_str(&link.capabilities_snapshot).unwrap();
    assert_eq!(snap.get("canWrite").and_then(|v| v.as_bool()), Some(true));
    assert_eq!(
        snap.get("canEditComment").and_then(|v| v.as_bool()),
        Some(false)
    );

    let ev2 = append_ev(
        &conn,
        run_id,
        Some("build"),
        WorkflowRunEventType::NodeSucceeded,
        serde_json::json!({"summary": "done"}),
        1_200,
    );
    sync_workflow_progress_in_connection(&conn, run_id, &[ev2]).expect("second sync");
    let pending: Vec<_> = IssueOutboxRepository::new(&conn)
        .list_for_issue(10)
        .unwrap()
        .into_iter()
        .filter(|i| i.status == "pending")
        .collect();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].op, "post_comment");
    assert_eq!(
        pending[0].coalesce_key.as_deref(),
        Some(format!("progress_append:{run_id}").as_str())
    );
}

#[test]
fn card_report_mode_node_succeeded_skips_milestone_comment() {
    let conn = setup_db();
    let link_id = insert_link(&conn, "acme/cardms", "card_plus_milestones", "synced", 3);
    let run_id = seed_run(&conn);
    let ev1 = append_ev(
        &conn,
        run_id,
        None,
        WorkflowRunEventType::RunStarted,
        serde_json::json!({}),
        1_001,
    );
    sync_workflow_progress_in_connection(&conn, run_id, &[ev1]).expect("first");

    let ev_card_node = append_ev(
        &conn,
        run_id,
        Some("review"),
        WorkflowRunEventType::NodeSucceeded,
        serde_json::json!({"summary": "card only"}),
        1_002,
    );
    sync_workflow_progress_in_connection(&conn, run_id, &[ev_card_node]).expect("second");

    let items = IssueOutboxRepository::new(&conn)
        .list_for_issue(10)
        .unwrap();
    let milestones = items
        .iter()
        .filter(|i| i.link_id == link_id && i.coalesce_key.is_none())
        .count();
    assert_eq!(milestones, 0);
    assert_eq!(
        items
            .iter()
            .filter(|i| i.link_id == link_id && i.op == "edit_comment")
            .count(),
        1
    );
}

#[test]
fn render_progress_card_truncates_to_custom_max_chars_below_8000() {
    let detail = sample_run_detail(10, false);
    let rendered = render_workflow_progress_card(&detail, 1, 600);
    assert!(
        rendered.chars().count() <= 600,
        "expected <= 600 chars, got {}",
        rendered.chars().count()
    );
}

#[test]
fn delivery_sync_skips_unlinked_links() {
    let dir = TempDir::new().expect("tempdir");
    let solo_log = dir.path().join("solo.jsonl");
    let line = serde_json::json!({
        "projectId": 1, "sessionId": 102, "seq": 1, "epoch": "e",
        "event": {
            "type": "timeline", "turnId": "turn-unlinked-1", "seq": 1, "timestamp": 1,
            "item": {
                "type": "assistant_message", "messageId": "m1",
                "text": "<issue-comment>Delivery summary</issue-comment>"
            }
        }
    })
    .to_string();
    fs::write(&solo_log, format!("{line}\n")).expect("write log");

    let conn = setup_db();
    let link_synced = insert_link(&conn, "acme/synced", "card", "synced", 31);
    let link_unlinked = insert_link(&conn, "acme/unlinked", "card", "unlinked", 32);
    conn.execute("INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del) VALUES (1, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)", []).unwrap();
    conn.execute(
        "INSERT INTO agent_sessions (id, project_id, issue_id, agent_profile_id, number, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at, started_at, del)
         VALUES (102, 1, 10, 1, 2, 'running', 'none', '/tmp', 'codex', '', ?1, 1, 1, 0)",
        params![solo_log.to_string_lossy().to_string()],
    )
    .unwrap();

    assert_eq!(
        sync_session_turn_completed_progress(&conn, 102, "initial", "turn-unlinked-1")
            .expect("sync"),
        Some(10)
    );
    let outbox = IssueOutboxRepository::new(&conn)
        .list_for_issue(10)
        .unwrap();
    assert_eq!(
        outbox.iter().filter(|i| i.link_id == link_synced).count(),
        1
    );
    assert_eq!(
        outbox.iter().filter(|i| i.link_id == link_unlinked).count(),
        0
    );
}
