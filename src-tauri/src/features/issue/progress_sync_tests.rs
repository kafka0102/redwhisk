use std::fs;

use rusqlite::{params, Connection};
use tempfile::TempDir;

use crate::db::issue_link_repository::{IssueLinkRepository, NewIssueLink};
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::types::agent_team::AgentTeamRecord;
use crate::types::workflow::{
    WorkflowDefinitionRecord, WorkflowExecutionSnapshot, WorkflowNodeType, WorkflowReportMode,
};
use crate::types::workflow_run::{
    CreateWorkflowRunRecord, NewWorkflowRunNodeRecord, WorkflowRunNodeStatus, WorkflowRunStatus,
    WorkflowSnapshotPayload, WorkflowWorkspaceMode,
};

use super::delivery_sync::sync_session_turn_completed_progress;
use super::stage_transition_sessions::cancel_active_workflow_runs_for_issue_in_transaction;

pub(super) fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    MigrationRunner::default().run(&conn).expect("migrations");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
        [],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, source, created_at, updated_at, del)
         VALUES (10, 1, 42, 'Outbox sync', 'desc', 'running', 'local', 1, 1, 0)",
        [],
    )
    .expect("issue");
    conn
}

pub(super) fn insert_link(
    conn: &Connection,
    scope: &str,
    mode: &str,
    sync_status: &str,
    num: i64,
) -> i64 {
    let link_id = IssueLinkRepository::new(conn)
        .insert(&NewIssueLink {
            issue_id: 10,
            project_id: 1,
            tracker_kind: "github",
            tracker_instance: "github.com",
            scope,
            external_id: &format!("EXT_{num}"),
            external_number: Some(num),
            external_key: &format!("GH #{num}"),
            external_url: &format!("https://github.com/{scope}/issues/{num}"),
            role: "published",
            sync_status,
            client_token: None,
            now: 10,
        })
        .expect("insert link");
    conn.execute(
        "UPDATE issue_links SET progress_mode = ?1 WHERE id = ?2",
        params![mode, link_id],
    )
    .expect("set progress_mode");
    link_id
}

pub(super) fn sample_snapshot() -> WorkflowSnapshotPayload {
    WorkflowSnapshotPayload {
        execution: WorkflowExecutionSnapshot {
            workflow: WorkflowDefinitionRecord {
                id: 1,
                name: "Build & Verify".to_string(),
                default_team_id: 1,
                template_key: None,
                is_default: true,
                nodes: Vec::new(),
                bound_project_names: Vec::new(),
                run_stats: None,
                created_at: 1,
                updated_at: 1,
            },
            team: AgentTeamRecord {
                id: 1,
                name: "Core Team".to_string(),
                description: String::new(),
                is_default: true,
                enable_leader: false,
                leader_member_id: None,
                max_dispatch_rounds: 6,
                members: Vec::new(),
                run_count: None,
                created_at: 1,
                updated_at: 1,
            },
            members: Vec::new(),
        },
        overrides: Vec::new(),
        skipped_node_ids: Vec::new(),
        workspace_mode: WorkflowWorkspaceMode::CurrentBranch,
        target_branch: None,
        worktree_setup_command: None,
        source_context_summary: None,
        base_commit_sha: None,
    }
}

pub(super) fn seed_run(conn: &Connection) -> i64 {
    let repo = WorkflowRunRepository::new(conn);
    let node = |node_id: &str, order: i64, name: &str, node_type, status, report_mode| {
        NewWorkflowRunNodeRecord {
            node_id: node_id.to_string(),
            node_order: order,
            name: name.to_string(),
            node_type,
            status,
            attempt: 1,
            rework_count: 0,
            max_reworks: 1,
            reject_to_node_id: None,
            require_confirm_after: false,
            report_mode,
            team_member_id: None,
            member_name_snapshot: Some("Dev".to_string()),
            agent_type_snapshot: None,
            session_id: None,
            gate_decision: None,
            gate_reason: None,
            summary: Some("ok".to_string()),
            gate_result: None,
            skip_reason: None,
            waiting_reason: None,
            started_at: Some(1_000),
            finished_at: None,
            updated_at: 1_000,
        }
    };
    repo.create_run(
        CreateWorkflowRunRecord {
            project_id: 1,
            issue_id: 10,
            workflow_definition_id: None,
            team_id: None,
            workflow_name_snapshot: "CI Flow".to_string(),
            team_name_snapshot: "Core".to_string(),
            snapshot: sample_snapshot(),
            status: WorkflowRunStatus::Running,
            revision: 1,
            active_node_id: Some("build".to_string()),
            anchor_session_id: None,
            source_session_id: None,
            workspace_mode: WorkflowWorkspaceMode::CurrentBranch,
            workspace_path: None,
            target_branch: None,
            parent_run_id: None,
            parent_node_id: None,
            nesting_depth: 0,
            started_at: 1_000,
            finished_at: None,
            updated_at: 1_000,
        },
        &[
            node(
                "build",
                0,
                "Build",
                WorkflowNodeType::Agent,
                WorkflowRunNodeStatus::Running,
                WorkflowReportMode::Comment,
            ),
            node(
                "review",
                1,
                "Review",
                WorkflowNodeType::Approval,
                WorkflowRunNodeStatus::Pending,
                WorkflowReportMode::Card,
            ),
        ],
        &[],
    )
    .expect("create run")
    .run
    .id
}

#[test]
fn stage_transition_cancel_bypass_updates_progress_card_to_cancelled() {
    let conn = setup_db();
    let link_id = insert_link(&conn, "acme/cancel", "card", "synced", 11);
    let run_id = seed_run(&conn);
    let tx = conn.unchecked_transaction().expect("tx");
    let cancelled = cancel_active_workflow_runs_for_issue_in_transaction(&tx, 10, "moved", 2_000)
        .expect("cancel runs");
    tx.commit().expect("commit");
    assert_eq!(cancelled, vec![run_id]);

    let body: String = conn
        .query_row(
            "SELECT body FROM issue_comments WHERE issue_id = 10 AND run_id = ?1 AND kind = 'progress'",
            params![run_id],
            |r| r.get(0),
        )
        .expect("cancelled progress comment");
    assert!(body.to_ascii_lowercase().contains("cancelled"));
    let outbox = IssueOutboxRepository::new(&conn)
        .list_for_issue(10)
        .expect("outbox");
    assert!(outbox.iter().any(|i| i.link_id == link_id));
}

#[test]
fn turn_completed_deduplicates_workflow_session_and_enqueues_standalone_delivery() {
    let dir = TempDir::new().expect("tempdir");
    let wf_log = dir.path().join("wf.jsonl");
    let solo_log = dir.path().join("solo.jsonl");
    let make_log = |sid: i64, turn_id: &str| {
        serde_json::json!({
            "projectId": 1, "sessionId": sid, "seq": 1, "epoch": "e",
            "event": {
                "type": "timeline", "turnId": turn_id, "seq": 1, "timestamp": 1,
                "item": {
                    "type": "assistant_message", "messageId": "m1",
                    "text": "<issue-comment>Fixed /Users/alice/repo/secret.txt using ghp_secret123</issue-comment>"
                }
            }
        }).to_string()
    };
    fs::write(&wf_log, format!("{}\n", make_log(101, "turn-wf-1"))).expect("write wf log");
    fs::write(&solo_log, format!("{}\n", make_log(102, "turn-solo-1"))).expect("write solo log");

    let conn = setup_db();
    let link_id = insert_link(&conn, "acme/solo", "card", "synced", 21);
    let link_off = insert_link(&conn, "acme/solo-off", "off", "synced", 22);
    let link_local = insert_link(&conn, "acme/solo-local", "card", "kept_local", 23);
    conn.execute("INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del) VALUES (1, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)", []).expect("profile");
    conn.execute(
        "INSERT INTO agent_sessions (id, project_id, issue_id, agent_profile_id, number, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at, started_at, del)
         VALUES (101, 1, 10, 1, 1, 'running', 'none', '/tmp', 'codex', '', ?1, 1, 1, 0),
                (102, 1, 10, 1, 2, 'running', 'none', '/tmp', 'codex', '', ?2, 1, 1, 0)",
        params![wf_log.to_string_lossy().to_string(), solo_log.to_string_lossy().to_string()],
    ).expect("sessions");
    let run_id = seed_run(&conn);
    conn.execute(
        "UPDATE workflow_run_nodes SET session_id = 101 WHERE run_id = ?1 AND node_id = 'build'",
        params![run_id],
    )
    .expect("attach session");

    assert_eq!(
        sync_session_turn_completed_progress(&conn, 101, "initial", "turn-wf-1").expect("wf turn"),
        None
    );
    assert_eq!(
        sync_session_turn_completed_progress(&conn, 102, "initial", "turn-solo-1")
            .expect("solo turn"),
        Some(10)
    );
    assert_eq!(
        sync_session_turn_completed_progress(&conn, 102, "initial", "turn-solo-1")
            .expect("dup solo turn"),
        None
    );

    let body: String = conn
        .query_row(
            "SELECT body FROM issue_comments WHERE linked_session_id = 102 AND kind = 'delivery'",
            [],
            |r| r.get(0),
        )
        .expect("delivery comment");
    assert!(body.contains("<!-- redwhisk:delivery session=102 turn=turn-solo-1 -->"));
    assert!(body.contains("[REDACTED_PATH]"));
    assert!(body.contains("[REDACTED_SECRET]"));
    assert!(!body.contains("/Users/alice"));
    assert!(!body.contains("ghp_secret123"));

    let outbox = IssueOutboxRepository::new(&conn)
        .list_for_issue(10)
        .expect("outbox");
    assert_eq!(
        outbox
            .iter()
            .filter(|i| i.link_id == link_id && i.op == "post_comment")
            .count(),
        1
    );
    assert!(outbox
        .iter()
        .all(|i| i.link_id != link_off && i.link_id != link_local));
}
