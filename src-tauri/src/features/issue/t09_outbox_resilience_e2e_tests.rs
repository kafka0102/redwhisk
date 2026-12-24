use std::fs;

use rusqlite::params;
use serde_json::json;
use tempfile::TempDir;

use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::features::workflow::engine::{
    apply_human_gate_decision, complete_interactive_node, submit_gate_result,
    CompleteInteractiveNodeInput, GateDecisionInput, HumanGateAction, SubmitGateResultInput,
};
use crate::types::issue_detail::RefreshIssueLinkCapabilitiesInput;

use super::delivery_sync::sync_session_turn_completed_progress;
use super::github_issue_mirror::{with_scripted_forge_output, ForgeIssueError};
use super::link_commands::refresh_issue_link_capabilities_on;
use super::outbox_worker::OutboxWorkerHandle;
use super::progress_sync_tests::{insert_link, seed_run, setup_db};
use super::remote_timeline::load_issue_timeline;
use super::t09_e2e_fixtures::{
    drain_scripted, gh_caps, now_ms, posted_json, start_run_and_sync, step_and_sync,
};

#[test]
fn scenario_2_offline_and_rate_limit_coalesces_card_updates_on_recovery() {
    let conn = setup_db();
    let link_id = insert_link(&conn, "acme/redwhisk", "card", "synced", 55);
    let base_now = now_ms();
    let run_id = start_run_and_sync(&conn, 1, 10, base_now);

    let (off_sum, _) = drain_scripted(&conn, base_now + 1_000, vec![Err(ForgeIssueError::Offline)]);
    assert_eq!(off_sum.failed, 1);

    step_and_sync(&conn, run_id, |s| {
        complete_interactive_node(
            s,
            CompleteInteractiveNodeInput {
                node_id: "n0".into(),
                summary: Some("v2".into()),
                now_ms: base_now + 2_000,
            },
        )
        .unwrap()
    });
    let (rl_sum, _) = drain_scripted(
        &conn,
        base_now + 2_000,
        vec![Ok(gh_caps(true)), Err(ForgeIssueError::RateLimited)],
    );
    assert_eq!(rl_sum.failed, 1);

    step_and_sync(&conn, run_id, |s| {
        submit_gate_result(
            s,
            SubmitGateResultInput {
                node_id: "n1".into(),
                attempt: 1,
                decision: GateDecisionInput::Pass,
                summary: "v3".into(),
                action_required: None,
                artifacts: vec![],
                findings: vec![],
                blocking: vec![],
                now_ms: base_now + 3_000,
            },
        )
        .unwrap()
    });
    step_and_sync(&conn, run_id, |s| {
        apply_human_gate_decision(
            s,
            HumanGateAction::Approve {
                node_id: "n2".into(),
                reason: Some("v4".into()),
            },
            base_now + 4_000,
        )
        .unwrap()
    });

    let (rec_sum, rec_calls) = drain_scripted(
        &conn,
        base_now + 120_000,
        vec![
            Ok(gh_caps(true)),
            Ok(posted_json("9100", "2026-01-01T00:05:00Z")),
        ],
    );
    assert_eq!(rec_sum.sent, 1);
    assert_eq!(rec_sum.coalesced, 3);
    assert_eq!(rec_calls.len(), 2);
    let body_arg = rec_calls[1]
        .args
        .iter()
        .find(|a| a.starts_with("body="))
        .unwrap();
    assert!(body_arg.contains(&format!("<!-- redwhisk:progress run={run_id} v=4 -->")));
    let items = IssueOutboxRepository::new(&conn)
        .list_for_issue(10)
        .unwrap();
    assert!(items
        .iter()
        .all(|i| i.link_id == link_id && i.status == "sent"));
}

#[test]
fn scenario_3_forbidden_403_pauses_read_only_and_recovers_single_link_id() {
    let conn = setup_db();
    let link_a = insert_link(&conn, "acme/one", "card", "synced", 11);
    let link_b = insert_link(&conn, "acme/two", "card", "synced", 12);
    let base_now = now_ms();
    let run_id = start_run_and_sync(&conn, 1, 10, base_now);

    let (s_ro, _) = drain_scripted(
        &conn,
        base_now + 1_000,
        vec![
            Ok(gh_caps(true)),
            Err(ForgeIssueError::Forbidden),
            Ok(gh_caps(false)),
        ],
    );
    assert_eq!(s_ro.paused_read_only, 2);
    let repo = IssueLinkRepository::new(&conn);
    assert_eq!(
        repo.find_by_id(link_a).unwrap().unwrap().sync_status,
        "read_only"
    );
    assert_eq!(
        repo.find_by_id(link_b).unwrap().unwrap().sync_status,
        "read_only"
    );

    step_and_sync(&conn, run_id, |s| {
        complete_interactive_node(
            s,
            CompleteInteractiveNodeInput {
                node_id: "n0".into(),
                summary: Some("Local unblocked".into()),
                now_ms: base_now + 2_000,
            },
        )
        .unwrap()
    });
    let local_body: String = conn
        .query_row(
            "SELECT body FROM issue_comments WHERE issue_id = 10 AND run_id = ?1 AND kind = 'progress'",
            params![run_id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(local_body.contains("v=2"));

    let worker = OutboxWorkerHandle::new();
    let (refreshed, _) = with_scripted_forge_output(vec![Ok(gh_caps(true))], || {
        refresh_issue_link_capabilities_on(
            &conn,
            &worker,
            RefreshIssueLinkCapabilitiesInput {
                project_id: 1,
                issue_id: 10,
                link_id: link_a,
            },
        )
    });
    assert_eq!(refreshed.expect("refresh link_a").sync_status, "synced");
    assert_eq!(
        repo.find_by_id(link_b).unwrap().unwrap().sync_status,
        "read_only"
    );

    let (resumed, calls) = drain_scripted(
        &conn,
        base_now + 5_000,
        vec![
            Ok(gh_caps(true)),
            Ok(posted_json("9200", "2026-01-01T00:02:00Z")),
        ],
    );
    assert_eq!(resumed.sent, 1);
    assert_eq!(resumed.coalesced, 1);
    assert!(calls
        .iter()
        .all(|c| c.args.iter().any(|a| a.contains("acme/one"))));
    let items = IssueOutboxRepository::new(&conn)
        .list_for_issue(10)
        .unwrap();
    assert!(items
        .iter()
        .filter(|i| i.link_id == link_a)
        .all(|i| i.status == "sent"));
    assert!(items
        .iter()
        .filter(|i| i.link_id == link_b)
        .any(|i| i.status == "paused_read_only"));
}

#[test]
fn scenario_4_turn_completed_dedups_workflow_node_and_delivers_standalone_session() {
    let dir = TempDir::new().expect("tempdir");
    let wf_log = dir.path().join("wf.jsonl");
    let solo_log = dir.path().join("solo.jsonl");
    let make_log = |sid: i64, turn_id: &str| {
        json!({
            "projectId": 1, "sessionId": sid, "seq": 1, "epoch": "e1",
            "event": {
                "type": "timeline", "turnId": turn_id, "seq": 1, "timestamp": 1,
                "item": {
                    "type": "assistant_message", "messageId": "m1",
                    "text": "<issue-comment>Shipped /Users/alice/repo/main.rs token ghp_secret123456</issue-comment>"
                }
            }
        })
        .to_string()
    };
    fs::write(&wf_log, format!("{}\n", make_log(101, "turn-wf"))).unwrap();
    fs::write(&solo_log, format!("{}\n", make_log(102, "turn-solo"))).unwrap();

    let conn = setup_db();
    let link_id = insert_link(&conn, "acme/redwhisk", "card", "synced", 41);
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
         VALUES (1, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO agent_sessions (id, project_id, issue_id, agent_profile_id, number, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at, started_at, del)
         VALUES (101, 1, 10, 1, 1, 'running', 'none', '/tmp', 'codex', '', ?1, 1, 1, 0),
                (102, 1, 10, 1, 2, 'running', 'none', '/tmp', 'codex', '', ?2, 1, 1, 0)",
        params![
            wf_log.to_string_lossy().to_string(),
            solo_log.to_string_lossy().to_string()
        ],
    )
    .unwrap();
    let run_id = seed_run(&conn);
    conn.execute(
        "UPDATE workflow_run_nodes SET session_id = 101 WHERE run_id = ?1 AND node_id = 'build'",
        params![run_id],
    )
    .unwrap();

    assert_eq!(
        sync_session_turn_completed_progress(&conn, 101, "initial", "turn-wf").unwrap(),
        None
    );
    assert_eq!(
        sync_session_turn_completed_progress(&conn, 102, "initial", "turn-solo").unwrap(),
        Some(10)
    );
    let base_now = now_ms();
    let (drained, calls) = drain_scripted(
        &conn,
        base_now + 5_000,
        vec![
            Ok(gh_caps(true)),
            Ok(posted_json("7701", "2026-01-01T00:05:00Z")),
        ],
    );
    assert_eq!(drained.sent, 1);
    assert_eq!(calls.len(), 2);
    let posted_body = calls[1]
        .args
        .iter()
        .find(|a| a.starts_with("body="))
        .unwrap();
    assert!(posted_body.contains("<!-- redwhisk:delivery session=102 turn=turn-solo -->"));
    assert!(!posted_body.contains("/Users/alice"));
    assert!(!posted_body.contains("ghp_secret123456"));

    let cid: i64 = conn
        .query_row(
            "SELECT id FROM issue_comments WHERE linked_session_id = 102 AND kind = 'delivery'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        IssueOutboxRepository::new(&conn)
            .find_comment_remote_post(cid, link_id)
            .unwrap()
            .as_deref(),
        Some("7701")
    );
    let timeline = load_issue_timeline(&conn, 10).unwrap();
    let delivery = timeline
        .entries
        .iter()
        .find(|e| e.comment_kind.as_deref() == Some("delivery"))
        .expect("delivery timeline entry");
    assert_eq!(delivery.source_label.as_deref(), Some("delivery"));
}
