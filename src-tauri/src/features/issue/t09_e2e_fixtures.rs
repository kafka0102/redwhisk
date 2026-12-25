use rusqlite::{params, Connection};
use serde_json::json;

use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::workflow::engine::{
    initialize_run, EngineState, EngineTransition, InitializeRunInput,
};
use crate::types::agent_team::AgentTeamRecord;
use crate::types::workflow::{
    WorkflowDefinitionRecord, WorkflowExecutionSnapshot, WorkflowNodeConfig, WorkflowNodeType,
    WorkflowReportMode,
};
use crate::types::workflow_run::{
    CreateWorkflowRunRecord, NewWorkflowRunNodeRecord, WorkflowRunNodeUpdate,
    WorkflowSnapshotPayload, WorkflowWorkspaceMode,
};

use super::github_issue_mirror::{with_scripted_forge_output, ForgeInvocation, ForgeIssueError};
use super::outbox_tracker::resolve_tracker_port_for_link;
use super::outbox_worker::{drain_outbox_once, OutboxDrainSummary};
use super::progress_sync::sync_workflow_progress_in_connection;

pub(super) fn now_ms() -> i64 {
    super::time::current_epoch_millis().expect("epoch millis")
}

pub(super) fn gh_caps(can_write: bool) -> String {
    json!({ "permissions": { "push": can_write, "triage": can_write } }).to_string()
}

pub(super) fn gl_caps(level: i64) -> String {
    json!({ "permissions": { "project_access": { "access_level": level } } }).to_string()
}

pub(super) fn posted_json(id: &str, updated_at: &str) -> String {
    json!({ "id": id, "updated_at": updated_at }).to_string()
}

pub(super) fn gh_comment_json(
    id: i64,
    body: &str,
    login: &str,
    updated_at: &str,
) -> serde_json::Value {
    json!({
        "id": id,
        "body": body,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": updated_at,
        "user": { "login": login, "avatar_url": format!("https://avatars.githubusercontent.com/u/{id}") }
    })
}

pub(super) fn gl_note_json(
    id: i64,
    system: bool,
    body: &str,
    login: &str,
    avatar: &str,
) -> serde_json::Value {
    json!({
        "id": id,
        "system": system,
        "body": body,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
        "author": { "username": login, "avatar_url": avatar }
    })
}

pub(super) fn drain_scripted(
    conn: &Connection,
    at_ms: i64,
    outputs: Vec<Result<String, ForgeIssueError>>,
) -> (OutboxDrainSummary, Vec<ForgeInvocation>) {
    let (res, calls) = with_scripted_forge_output(outputs, || {
        drain_outbox_once(conn, at_ms, |l| resolve_tracker_port_for_link(conn, l))
    });
    (res.expect("drain outbox"), calls)
}

pub(super) fn insert_source(
    conn: &Connection,
    project_id: i64,
    kind: &str,
    instance: &str,
    scope: &str,
    progress_mode: &str,
) -> i64 {
    conn.execute(
        "INSERT INTO project_issue_sources (
            project_id, tracker_kind, tracker_instance, scope, enabled,
            writeback_close_on_complete, writeback_close_on_pr_merge, writeback_comment,
            default_progress_mode, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, 1, 1, 1, 1, ?5, 1, 1)",
        params![project_id, kind, instance, scope, progress_mode],
    )
    .expect("insert source");
    conn.last_insert_rowid()
}

fn wf_node(
    id: &str,
    name: &str,
    ty: WorkflowNodeType,
    report: WorkflowReportMode,
) -> WorkflowNodeConfig {
    WorkflowNodeConfig {
        id: id.into(),
        name: name.into(),
        node_type: ty,
        enabled: true,
        optional: false,
        reject_to_node_id: (id == "n1").then(|| "n0".into()),
        max_reworks: 2,
        report_mode: report,
        instruction: format!("Do {name}"),
        team_member_id: Some(1),
        model_override: None,
        require_confirm_after: false,
        command: String::new(),
        timeout_sec: 10,
        approval_checklist: String::new(),
        sub_workflow_id: None,
        gate_evidence_mode: crate::types::workflow::WorkflowGateEvidenceMode::Auto,
        pre_submit_check_command: None,
    }
}

pub(super) fn start_run_and_sync(
    conn: &Connection,
    project_id: i64,
    issue_id: i64,
    at_ms: i64,
) -> i64 {
    let nodes = vec![
        wf_node(
            "n0",
            "Plan",
            WorkflowNodeType::Interactive,
            WorkflowReportMode::Card,
        ),
        wf_node(
            "n1",
            "Build",
            WorkflowNodeType::Agent,
            WorkflowReportMode::Comment,
        ),
        wf_node(
            "n2",
            "Gate",
            WorkflowNodeType::Approval,
            WorkflowReportMode::Card,
        ),
    ];
    let snapshot = WorkflowSnapshotPayload {
        execution: WorkflowExecutionSnapshot {
            workflow: WorkflowDefinitionRecord {
                id: 1,
                name: "Ship Flow".into(),
                default_team_id: 1,
                template_key: None,
                is_default: true,
                nodes,
                bound_project_names: Vec::new(),
                run_stats: None,
                created_at: 1,
                updated_at: 1,
            },
            team: AgentTeamRecord {
                id: 1,
                name: "Core".into(),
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
    };
    let tr = initialize_run(InitializeRunInput {
        run_id: 0,
        project_id,
        issue_id,
        workflow_definition_id: None,
        team_id: None,
        snapshot,
        source_session_id: None,
        workspace_path: None,
        parent_run_id: None,
        parent_node_id: None,
        nesting_depth: 0,
        now_ms: at_ms,
    })
    .expect("init run");
    let new_nodes: Vec<_> = tr
        .state
        .nodes
        .iter()
        .map(|n| NewWorkflowRunNodeRecord {
            node_id: n.node_id.clone(),
            node_order: n.node_order,
            name: n.name.clone(),
            node_type: n.node_type,
            status: n.status,
            attempt: n.attempt,
            rework_count: n.rework_count,
            max_reworks: n.max_reworks,
            reject_to_node_id: n.reject_to_node_id.clone(),
            require_confirm_after: n.require_confirm_after,
            report_mode: n.report_mode,
            team_member_id: n.team_member_id,
            member_name_snapshot: n.member_name_snapshot.clone(),
            agent_type_snapshot: n.agent_type_snapshot.clone(),
            session_id: n.session_id,
            gate_decision: n.gate_decision,
            gate_reason: n.gate_reason.clone(),
            summary: n.summary.clone(),
            gate_result: n.gate_result.clone(),
            skip_reason: n.skip_reason.clone(),
            waiting_reason: n.waiting_reason.clone(),
            started_at: n.started_at,
            finished_at: n.finished_at,
            updated_at: n.updated_at,
        })
        .collect();
    let repo = WorkflowRunRepository::new(conn);
    let created = repo
        .create_run(
            CreateWorkflowRunRecord {
                project_id,
                issue_id,
                workflow_definition_id: None,
                team_id: None,
                workflow_name_snapshot: tr.state.run.workflow_name_snapshot.clone(),
                team_name_snapshot: tr.state.run.team_name_snapshot.clone(),
                snapshot: tr.state.run.snapshot.clone(),
                status: tr.state.run.status,
                revision: tr.state.run.revision,
                active_node_id: tr.state.run.active_node_id.clone(),
                anchor_session_id: None,
                source_session_id: None,
                workspace_mode: WorkflowWorkspaceMode::CurrentBranch,
                workspace_path: None,
                target_branch: None,
                parent_run_id: None,
                parent_node_id: None,
                nesting_depth: 0,
                started_at: at_ms,
                finished_at: None,
                updated_at: at_ms,
            },
            &new_nodes,
            &[],
        )
        .expect("create run");
    let persisted: Vec<_> = tr
        .events
        .iter()
        .map(|ev| {
            let mut rec = ev.to_new_record();
            rec.run_id = created.run.id;
            repo.append_event(&rec).expect("append start event")
        })
        .collect();
    sync_workflow_progress_in_connection(conn, created.run.id, &persisted).expect("sync start");
    created.run.id
}

pub(super) fn step_and_sync(
    conn: &Connection,
    run_id: i64,
    op: impl FnOnce(EngineState) -> EngineTransition,
) {
    let repo = WorkflowRunRepository::new(conn);
    let prev = repo.get_run_detail(run_id).unwrap().unwrap();
    let tr = op(EngineState {
        run: prev.run,
        nodes: prev.nodes,
    });
    repo.update_run_state(
        run_id,
        tr.state.run.status,
        tr.state.run.active_node_id.as_deref(),
        tr.state.run.revision,
        tr.state.run.finished_at,
        tr.state.run.updated_at,
    )
    .unwrap();
    for n in &tr.state.nodes {
        repo.update_node(&WorkflowRunNodeUpdate::from_node(
            n,
            tr.state.run.updated_at,
        ))
        .unwrap();
    }
    let persisted: Vec<_> = tr
        .events
        .iter()
        .map(|ev| repo.append_event(&ev.to_new_record()).unwrap())
        .collect();
    sync_workflow_progress_in_connection(conn, run_id, &persisted).unwrap();
}
