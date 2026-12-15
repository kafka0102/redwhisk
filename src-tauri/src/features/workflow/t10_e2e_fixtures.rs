use std::fs;
use std::io::Cursor;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde_json::{json, Value};

use super::engine::runtime_test_fixtures::{make_node, TestRuntimeEnv};
use super::gate_mcp::protocol::{GateMcpMode, GateSubmissionOutcome};
use super::gate_mcp::server::{run_gate_mcp_stdio, GateMcpProcessEnv};
use super::gate_mcp::socket::{DirectiveDispatchMemberArgs, GateSocketAction, GateSocketRequest};
use super::service::save_workflow_definition_in_connection;
use crate::db::project_issue_source_multi_repository::{
    NewProjectIssueSource, ProjectIssueSourceMultiRepository,
};
use crate::features::issue::child_issue_service::create_child_issue_record;
use crate::features::issue::github_issue_mirror::{
    ForgeIssueDraft, RemoteTargetState, TrackerPort,
};
use crate::features::issue::multica::MulticaTrackerClient;
use crate::features::issue::outbox_worker::drain_outbox_once;
use crate::features::issue::resolve_tracker_port_for_link_with_secrets;
use crate::secret_store::{InMemorySecretStore, SecretStore};
use crate::types::issue::CreateChildIssueInput;
use crate::types::project_issue_source::{
    CreateMulticaIssueSourceInput, IssueProgressMode, IssueSyncScope,
};
use crate::types::workflow::{SaveWorkflowDefinitionInput, WorkflowNodeType};
use crate::types::workflow_run::ListWorkflowRunsInput;

pub(super) fn future_ms() -> i64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    now + 60_000
}

pub(super) fn call_directive_mcp(
    sock_path: &Path,
    run_id: i64,
    member_id: i64,
    tool: &str,
    arguments: Value,
) -> GateSubmissionOutcome {
    let rpc = json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": tool, "arguments": arguments }
    });
    let mut out = Vec::new();
    let code = run_gate_mcp_stdio(
        Cursor::new(format!("{rpc}\n").into_bytes()),
        &mut out,
        &GateMcpProcessEnv {
            socket_path: sock_path.to_string_lossy().into_owned(),
            token: "test-gate-token".to_string(),
            run_id,
            node_id: "directive".to_string(),
            attempt: 1,
            gate_mode: GateMcpMode::Directive,
            directive_member_id: Some(member_id),
        },
    );
    assert_eq!(code, 0, "directive gate-mcp failed");
    let resp: Value = serde_json::from_slice(&out).expect("rpc json");
    serde_json::from_str(resp["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
}

pub(super) fn dispatch_via_socket(
    env: &TestRuntimeEnv,
    run_id: i64,
    from_m: i64,
    to_m: i64,
    prompt: &str,
) -> GateSubmissionOutcome {
    env.svc().handle_gate_socket_request(GateSocketRequest {
        token: "test-gate-token".into(),
        mode: GateMcpMode::Directive,
        run_id,
        node_id: "directive".into(),
        attempt: 1,
        member_id: Some(from_m),
        action: GateSocketAction::DispatchMemberDirective(DirectiveDispatchMemberArgs {
            target_member_id: Some(to_m),
            target_member_name: None,
            prompt: prompt.into(),
        }),
    })
}

pub(super) fn drain_with_secrets(conn: &Connection, secrets: &InMemorySecretStore) -> usize {
    drain_outbox_once(conn, future_ms(), |l| {
        resolve_tracker_port_for_link_with_secrets(conn, l, secrets)
    })
    .expect("drain outbox")
    .sent
}

pub(super) fn multica_source_input(base_url: String) -> CreateMulticaIssueSourceInput {
    CreateMulticaIssueSourceInput {
        project_id: 1,
        base_url,
        pat: Some("mul_pat_secret".into()),
        workspace_id: "ws-1".into(),
        workspace_name: Some("Acme".into()),
        remote_project_id: "proj-1".into(),
        remote_project_name: Some("Core".into()),
        enabled: Some(true),
        sync_scope: Some(IssueSyncScope::Project),
        sync_filter_json: None,
        sync_interval_seconds: Some(90),
        create_default: Some(true),
        writeback_close_on_complete: Some(true),
        writeback_close_on_pr_merge: Some(true),
        writeback_comment: Some(true),
        default_progress_mode: Some(IssueProgressMode::Card),
        account_login: Some("alice".into()),
    }
}

pub(super) fn exercise_multica_redline_client(base_url: &str) {
    let client = MulticaTrackerClient::new(
        base_url,
        "mul_pat_secret",
        Some("ws-1".into()),
        Some("proj-1".into()),
    )
    .unwrap();
    client
        .create_issue_with_token(&ForgeIssueDraft {
            title: "Redline1".into(),
            body: "B".into(),
            assignees: vec!["agent:coder".into(), "squad:ops".into(), "human-1".into()],
            ..Default::default()
        })
        .unwrap();
    client
        .set_state("uuid-12", RemoteTargetState::Custom("in_progress".into()))
        .unwrap();
    client
        .post_comment("uuid-12", "Ping @alice on PR", None)
        .unwrap();
}

pub(super) fn seed_parent_multica_link(
    conn: &Connection,
    secrets: &InMemorySecretStore,
    base_url: &str,
    parent_issue_id: i64,
) {
    let inst = base_url.trim_start_matches("http://");
    let repo = ProjectIssueSourceMultiRepository::new(conn);
    let sid = repo
        .create_source(&NewProjectIssueSource {
            project_id: 1,
            tracker_kind: "multica",
            tracker_instance: inst,
            scope: "ws-1/proj-1",
            enabled: true,
            sync_scope: IssueSyncScope::Project,
            sync_filter_json: "{}",
            sync_interval_seconds: 90,
            create_default: false,
            writeback_close_on_complete: true,
            writeback_close_on_pr_merge: true,
            writeback_comment: true,
            default_progress_mode: IssueProgressMode::Off,
            base_url,
            workspace_id: "ws-1",
            workspace_name: "Acme",
            remote_project_id: "proj-1",
            remote_project_name: "Core",
            credential_ref: "multica:source:1",
            auth_status: "ready",
            account_login: Some("alice"),
            now: 1,
        })
        .unwrap();
    let cred_ref = format!("multica:source:{sid}");
    repo.set_credential_ref(sid, &cred_ref).unwrap();
    secrets.set_secret(&cred_ref, "mul_p").unwrap();
    conn.execute(
        "INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_key, external_url, role, capabilities_snapshot, sync_status, created_at, updated_at)
         VALUES (?1, 1, 'multica', ?2, 'ws-1/proj-1', 'uuid-parent', 'MUL-10', 'http://local/MUL-10', 'origin', '{\"supportsParentChild\":true}', 'synced', 1, 1)",
        params![parent_issue_id, inst],
    )
    .unwrap();
}

pub(super) fn mk_child_issue(conn: &Connection, parent_id: i64, title: &str, stage: i64) -> i64 {
    create_child_issue_record(
        conn,
        CreateChildIssueInput {
            project_id: 1,
            parent_issue_id: parent_id,
            title: title.into(),
            description: String::new(),
            stage,
            attachments: vec![],
            label_ids: vec![],
            status: None,
        },
    )
    .expect("child")
    .id
}

pub(super) fn complete_child_and_sync(env: &TestRuntimeEnv, child_id: i64) {
    env.conn
        .execute(
            "UPDATE issues SET status = 'completed' WHERE id = ?1",
            params![child_id],
        )
        .unwrap();
    env.svc()
        .sync_child_issue_stage_barrier_for_child(child_id)
        .unwrap();
}

pub(super) fn run_count(env: &TestRuntimeEnv, issue_id: i64) -> usize {
    env.svc()
        .list_workflow_runs(ListWorkflowRunsInput {
            issue_id: Some(issue_id),
            ..Default::default()
        })
        .unwrap()
        .runs
        .len()
}

pub(super) fn seed_retro_logs_and_telemetry(
    conn: &Connection,
    data_dir: &Path,
    run_id: i64,
    member_id: i64,
) {
    let (clean_log, dirty_log) = (data_dir.join("clean.log"), data_dir.join("dirty.log"));
    fs::write(&clean_log, "CLEAN_SHOULD_NOT_BE_READ sk-clean123\n").unwrap();
    fs::write(
        &dirty_log,
        "fatal: no such file src/missing.ts\nerror: vitest failed with sk-dirtysecret and mul_pat_secret\nconvention naming conflict\nAGENTS.md rule missing\ntool permission denied exit code 1\ngate reject rework triggered\npanic timeout circuit breaker tripped\n",
    )
    .unwrap();
    for (sid, path, attempt, rework, failed_calls, outcome) in [
        (701, &clean_log, 2, 0, 0, "succeeded"),
        (702, &dirty_log, 3, 1, 4, "rework"),
    ] {
        conn.execute(
            "INSERT INTO agent_sessions (id, project_id, issue_id, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at, started_at, number, display_mode, del)
             VALUES (?1, 1, 10, 1, 'closed', 'none', '/tmp', 'claude', '', ?2, 100, 100, ?1, 'json', 0)",
            params![sid, path.to_string_lossy().to_string()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO workflow_run_node_telemetry (run_id, node_id, attempt, session_id, team_member_id, agent_type, processing_ms, token_input, token_output, token_cache, tool_calls_total, tool_calls_failed, rework_triggered, outcome, started_at, finished_at)
             VALUES (?1, 'n0', ?2, ?3, ?4, 'claude', 12000, 1000, 500, 0, 8, ?5, ?6, ?7, 100, 200)",
            params![run_id, attempt, sid, member_id, failed_calls, rework, outcome],
        )
        .unwrap();
    }
}

pub(super) fn save_sub_and_barrier_wf(env: &TestRuntimeEnv) -> i64 {
    let mut sub = make_node("p_sub", "SubFlow", WorkflowNodeType::SubWorkflow, None);
    sub.sub_workflow_id = Some(env.workflow_id);
    save_workflow_definition_in_connection(
        &env.conn,
        SaveWorkflowDefinitionInput {
            id: None,
            name: "Parent Sub + Barrier".into(),
            default_team_id: env.team_id,
            template_key: None,
            nodes: vec![
                sub,
                make_node("p_bar", "Children", WorkflowNodeType::ChildIssues, None),
            ],
        },
    )
    .unwrap()
    .id
}

pub(super) fn query_wf_text(env: &TestRuntimeEnv, sql: &str, id: i64) -> String {
    env.conn.query_row(sql, params![id], |r| r.get(0)).unwrap()
}

pub(super) fn assert_multica_reqs(reqs: &[(String, String)], card_header: &str) {
    assert!(reqs
        .iter()
        .any(|(l, b)| l.starts_with("POST /api/issues/12/comments")
            && b.contains(card_header)
            && b.contains("\"suppress_agent_ids\":[\"*\"]")));
    assert!(reqs
        .iter()
        .any(|(l, _)| l.starts_with("POST /api/comments/cm-card-1/pin")));
    assert!(reqs
        .iter()
        .any(|(l, b)| l.starts_with("PUT /api/comments/cm-card-1")
            && b.contains(card_header)
            && b.contains("\"suppress_agent_ids\":[\"*\"]")));
    assert!(reqs.iter().any(|(l, b)| l.starts_with("POST /api/issues ")
        && b.contains("\"assignees\":[\"human-1\"]")
        && !b.contains("agent:coder")));
    assert!(reqs
        .iter()
        .any(|(l, b)| l.starts_with("PUT /api/issues/uuid-12")
            && b.contains("\"assignee_type\":\"member\"")));
    assert!(reqs
        .iter()
        .any(|(l, b)| l.starts_with("POST /api/issues/uuid-12/comments")
            && b.contains("/note Ping @alice on PR")));
}

pub(super) fn assert_retro_7d_clean_and_redacted(
    retro: &crate::types::workflow_eval::RetroReportRecord,
    prompt: &str,
) {
    assert_eq!(
        (
            retro.analyzed_session_count,
            retro.skipped_clean_session_count
        ),
        (1, 1)
    );
    let retro_json = serde_json::to_string(retro).unwrap();
    assert!(
        !retro_json.contains("CLEAN_SHOULD_NOT_BE_READ")
            && !retro_json.contains("sk-dirtysecret")
            && !retro_json.contains("mul_pat_secret")
            && retro_json.contains("[REDACTED_SECRET]")
    );
    for dim in crate::types::workflow_eval::RetroDimensionKey::ALL {
        assert!(!retro
            .dimensions
            .iter()
            .find(|d| d.dimension == dim)
            .unwrap()
            .items
            .is_empty());
    }
    assert!(!prompt.contains("sk-dirtysecret") && !prompt.contains("mul_pat_secret"));
}
