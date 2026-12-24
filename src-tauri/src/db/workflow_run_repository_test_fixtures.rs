use rusqlite::{params, Connection};
use serde_json::json;

use crate::db::migrations::MigrationRunner;
use crate::db::workflow_repository::WorkflowRepository;
use crate::types::agent_profile::AgentType;
use crate::types::workflow::{WorkflowNodeType, WorkflowReportMode};
use crate::types::workflow_run::{
    CreateWorkflowRunRecord, NewWorkflowRunEventRecord, NewWorkflowRunNodeRecord,
    WorkflowNodeOverride, WorkflowRunEventType, WorkflowRunNodeStatus, WorkflowRunStatus,
    WorkflowSnapshotPayload, WorkflowWorkspaceMode,
};

pub(super) struct TestFixtures {
    pub project_id: i64,
    pub other_project_id: i64,
    pub issue_id: i64,
    pub other_issue_id: i64,
    pub workflow_id: i64,
    pub team_id: i64,
    pub session_id: i64,
    pub other_session_id: i64,
    pub snapshot: WorkflowSnapshotPayload,
}

pub(super) fn open_db_with_fixtures() -> (Connection, TestFixtures) {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("fk on");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
        .execute("INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'Alpha', '/tmp/alpha', 1, 1), (2, 'Beta', '/tmp/beta', 1, 1)", [])
        .expect("seed projects");
    connection
        .execute("INSERT INTO issues (id, project_id, number, title, description, status, label_ids, created_at, updated_at, del) VALUES (10, 1, 1, 'Issue A', '', 'running', '[]', 1, 1, 0), (11, 1, 2, 'Issue B', '', 'running', '[]', 1, 1, 0), (20, 2, 1, 'Issue C', '', 'running', '[]', 1, 1, 0)", [])
        .expect("seed issues");
    connection
        .execute("INSERT INTO agent_profiles (id, name, agent_type, command, mode, dangerous, enabled, scope, project_id, del) VALUES (1, 'Codex', 'codex', 'codex', 'full-auto', 1, 1, 'global', NULL, 0)", [])
        .expect("seed profile");
    connection
        .execute("INSERT INTO saved_agent_skills (id, name, scope, project_id, skill_paths_json, source_kind, summary, managed_path, del, created_at, updated_at) VALUES (71, 'tdd', 'global', NULL, '[]', 'local', 'TDD workflow', NULL, 0, 1, 1), (72, 'review', 'global', NULL, '[]', 'managed', 'Code review', '/tmp/skills/review', 0, 1, 1)", [])
        .expect("seed skills");
    let first_member_id: i64 = connection
        .query_row(
            "SELECT id FROM team_members WHERE del = 0 ORDER BY sort_order ASC, id ASC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .expect("seed member");
    connection
        .execute(
            "UPDATE team_members SET agent_profile_id = 1 WHERE id = ?1",
            params![first_member_id],
        )
        .expect("attach member profile");
    connection
        .execute("INSERT INTO team_member_skills (member_id, skill_id, requirement_kind, sort_order) VALUES (?1, 71, 'required', 0), (?1, 72, 'available', 1)", params![first_member_id])
        .expect("attach member skills");
    connection
        .execute("INSERT INTO agent_sessions (id, project_id, issue_id, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at, started_at, number) VALUES (100, 1, 10, 1, 'running', 'none', '/tmp/alpha', 'codex', '', '/tmp/100.log', 1, 1, 1), (101, 1, 11, 1, 'running', 'none', '/tmp/alpha', 'codex', '', '/tmp/101.log', 1, 1, 2)", [])
        .expect("seed sessions");

    let execution = WorkflowRepository::new(&connection)
        .get_execution_snapshot(None)
        .expect("query")
        .expect("snapshot");
    let (workflow_id, team_id) = (execution.workflow.id, execution.team.id);
    let snapshot = WorkflowSnapshotPayload {
        execution,
        overrides: vec![WorkflowNodeOverride {
            node_id: "nd1".to_string(),
            agent_profile_id: Some(1),
            model: Some("gpt-5".to_string()),
        }],
        skipped_node_ids: vec!["nd3".to_string()],
        workspace_mode: WorkflowWorkspaceMode::Worktree,
        target_branch: Some("main".to_string()),
        worktree_setup_command: Some("pnpm install".to_string()),
        source_context_summary: Some("carryover summary".to_string()),
        base_commit_sha: None,
    };
    (
        connection,
        TestFixtures {
            project_id: 1,
            other_project_id: 2,
            issue_id: 10,
            other_issue_id: 11,
            workflow_id,
            team_id,
            session_id: 100,
            other_session_id: 101,
            snapshot,
        },
    )
}

pub(super) fn new_run(
    fx: &TestFixtures,
    project_id: i64,
    issue_id: i64,
    status: WorkflowRunStatus,
    updated_at: i64,
) -> CreateWorkflowRunRecord {
    CreateWorkflowRunRecord {
        project_id,
        issue_id,
        workflow_definition_id: Some(fx.workflow_id),
        team_id: Some(fx.team_id),
        workflow_name_snapshot: "Standard Delivery".to_string(),
        team_name_snapshot: "Core Team".to_string(),
        snapshot: fx.snapshot.clone(),
        status,
        revision: 1,
        active_node_id: Some("nd0".to_string()),
        anchor_session_id: None,
        source_session_id: None,
        workspace_mode: WorkflowWorkspaceMode::Worktree,
        workspace_path: Some("/tmp/wt-1".to_string()),
        target_branch: Some("main".to_string()),
        parent_run_id: None,
        parent_node_id: None,
        nesting_depth: 0,
        started_at: 1000,
        finished_at: None,
        updated_at,
    }
}

pub(super) fn sample_node(
    node_id: &str,
    order: i64,
    node_type: WorkflowNodeType,
) -> NewWorkflowRunNodeRecord {
    NewWorkflowRunNodeRecord {
        node_id: node_id.to_string(),
        node_order: order,
        name: format!("Node-{node_id}"),
        node_type,
        status: WorkflowRunNodeStatus::Pending,
        attempt: 0,
        rework_count: 0,
        max_reworks: 1,
        reject_to_node_id: None,
        require_confirm_after: false,
        report_mode: WorkflowReportMode::Card,
        team_member_id: Some(1),
        member_name_snapshot: Some("Dev".to_string()),
        agent_type_snapshot: Some(AgentType::Codex),
        session_id: None,
        gate_decision: None,
        gate_reason: None,
        summary: None,
        gate_result: None,
        skip_reason: None,
        waiting_reason: None,
        started_at: None,
        finished_at: None,
        updated_at: 1000,
    }
}

pub(super) fn make_event(
    run_id: i64,
    fx: &TestFixtures,
    node_id: Option<&str>,
    event_type: WorkflowRunEventType,
    step: i64,
    ts: i64,
) -> NewWorkflowRunEventRecord {
    NewWorkflowRunEventRecord {
        run_id,
        issue_id: fx.issue_id,
        project_id: fx.project_id,
        node_id: node_id.map(str::to_string),
        event_type,
        attempt: 1,
        rework_count: 0,
        payload: json!({ "step": step }),
        created_at: ts,
    }
}
