use rusqlite::{params, Connection};

use super::service::AgentSessionService;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::agent_session::{AgentSessionKind, ListIssueAgentSessionsInput};
use crate::types::errors::CommandErrorCode;

fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open db");
    MigrationRunner::default().run(&conn).expect("migrate");
    let base_repo = std::env::temp_dir().to_string_lossy().to_string();
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', ?1, 1, 1), (2, 'Other', ?2, 2, 2)",
        params![
            format!("{base_repo}/redwhisk-p1"),
            format!("{base_repo}/redwhisk-p2")
        ],
    )
    .expect("projects");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
         VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)",
        [],
    )
    .expect("profile");
    conn
}

fn service(conn: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(conn),
        ProjectRepository::new(conn),
        AgentProfileRepository::new(conn),
        AgentSessionRepository::new(conn),
    )
}

fn seed_issue(conn: &Connection, issue_id: i64, project_id: i64, status: &str) {
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (?1, ?2, ?1, ?3, '', ?4, 1, 1, 0)",
        params![issue_id, project_id, format!("Issue {issue_id}"), status],
    )
    .expect("seed issue");
}

#[test]
fn list_issue_agent_sessions_rejects_missing_project_missing_issue_and_cross_project() {
    let conn = setup_db();
    seed_issue(&conn, 10, 1, "running");
    seed_issue(&conn, 20, 2, "running");

    let run = |project_id, issue_id| {
        service(&conn)
            .list_issue_agent_sessions(
                None,
                ListIssueAgentSessionsInput {
                    project_id,
                    issue_id,
                    include_closed: true,
                    include_deleted: false,
                },
            )
            .expect_err("expected validation failure")
    };

    let missing_project = run(999, 10);
    assert_eq!(missing_project.code, CommandErrorCode::ProjectNotFound);

    let missing_issue = run(1, 999);
    assert_eq!(missing_issue.code, CommandErrorCode::IssueNotFound);
    assert_eq!(missing_issue.reason.as_deref(), Some("issueNotFound"));

    let cross_project = run(1, 20);
    assert_eq!(
        cross_project.code,
        CommandErrorCode::AgentSessionValidationFailed
    );
    assert_eq!(cross_project.reason.as_deref(), Some("issueNotInProject"));
}

#[test]
fn list_agent_sessions_legacy_endpoint_passthrough_projects_multi_session_fields() {
    let conn = setup_db();
    seed_issue(&conn, 10, 1, "running");
    let dir = std::env::temp_dir().to_string_lossy().to_string();
    for (id, issue_id, kind, parent_id, node_id, started_at) in [
        (1, Some(10), "workflow_node", None, Some("node-1"), 100),
        (2, Some(10), "subagent", Some(1), None, 200),
        (3, None, "standalone", None, None, 300),
    ] {
        conn.execute(
            "INSERT INTO agent_sessions (
                id, project_id, number, issue_id, title, agent_profile_id, status, attention,
                working_dir, command_snapshot, prompt_snapshot, workspace_mode,
                workspace_path, log_path, session_kind, parent_session_id, workflow_run_node_id,
                list_inserted_at, last_active_at, started_at, closed_at, del
             ) VALUES (
                ?1, 1, ?1, ?2, NULL, 101, 'running', 'none',
                ?3, '', '', 'current_branch',
                NULL, ?4, ?5, ?6, ?7,
                ?8, ?8, ?8, NULL, 0
             )",
            params![
                id,
                issue_id,
                dir,
                format!("/tmp/redwhisk-legacy-sessions-{id}.jsonl"),
                kind,
                parent_id,
                node_id,
                started_at,
            ],
        )
        .expect("seed session");
    }

    let response = service(&conn)
        .list_agent_sessions(1)
        .expect("list_agent_sessions");
    assert_eq!(response.sessions.len(), 3);

    let by_id = |id: i64| {
        response
            .sessions
            .iter()
            .find(|item| item.session_id == id)
            .expect("session present")
    };
    assert_eq!(by_id(1).session_kind, AgentSessionKind::WorkflowNode);
    assert_eq!(by_id(1).parent_session_id, None);
    assert_eq!(by_id(1).workflow_run_node_id.as_deref(), Some("node-1"));

    assert_eq!(by_id(2).session_kind, AgentSessionKind::Subagent);
    assert_eq!(by_id(2).parent_session_id, Some(1));
    assert_eq!(by_id(2).workflow_run_node_id, None);

    assert_eq!(by_id(3).session_kind, AgentSessionKind::Standalone);
    assert_eq!(by_id(3).parent_session_id, None);
    assert_eq!(by_id(3).workflow_run_node_id, None);
}

#[test]
fn project_agent_session_list_item_projects_pending_permission_count_by_running_and_registry() {
    use std::sync::Arc;

    use super::issue_sessions::{project_agent_session_list_item, ListItemProjectionContext};
    use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
    use crate::agent::session_registry::AgentSessionRegistry;
    use crate::db::agent_session_repository::AgentSessionListRow;
    use crate::types::agent_profile::AgentType;
    use crate::types::agent_session::{
        AgentMessageAttachment, AgentPermissionDecision, AgentSessionAttention, AgentSessionStatus,
        WorkspaceMode, WorktreeOwner,
    };
    use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};

    struct FixedPendingHandle(usize);

    impl AgentSessionHandle for FixedPendingHandle {
        fn send_message(
            &self,
            _text: String,
            _attachments: Vec<AgentMessageAttachment>,
        ) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn cancel_turn(&self) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn respond_permission(
            &self,
            _request_id: &str,
            _decision: AgentPermissionDecision,
        ) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_model(&self, _model_id: String) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_effort(&self, _effort: Option<String>) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn set_mode(&self, _mode_id: &str) -> Result<(), AgentSessionError> {
            Ok(())
        }
        fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
            Ok(Vec::new())
        }
        fn list_modes(&self) -> Vec<AgentMode> {
            Vec::new()
        }
        fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
            Ok(Vec::new())
        }
        fn shutdown(&self) {}
        fn thread_id(&self) -> Option<String> {
            None
        }
        fn pending_permission_count(&self) -> usize {
            self.0
        }
    }

    let row = |session_id: i64, status: AgentSessionStatus| AgentSessionListRow {
        session_id,
        number: session_id,
        project_id: 1,
        issue_id: None,
        issue_number: None,
        issue_title: None,
        issue_status: None,
        issue_source: None,
        issue_external_provider: None,
        agent_profile_id: 101,
        agent_profile_name: "Codex".into(),
        title: None,
        agent_type: AgentType::Codex,
        display_mode: "json".into(),
        status,
        attention: AgentSessionAttention::None,
        is_turn_running: false,
        list_inserted_at: 1,
        turn_started_at: None,
        turn_ended_at: None,
        workspace_mode: WorkspaceMode::CurrentBranch,
        working_dir: "/tmp".into(),
        workspace_path: None,
        origin_branch: None,
        target_branch: None,
        workspace_branch: None,
        worktree_owner: WorktreeOwner::Redwhisk,
        log_path: "/tmp/s.jsonl".into(),
        runtime_log_path: None,
        latest_output: None,
        workflow_skill_name: None,
        last_active_at: 1,
        started_at: 1,
        closed_at: None,
        processing_ms: 0,
        last_output_at: None,
        startup_model: None,
        startup_model_display_name: None,
        token_input: None,
        token_output: None,
        token_cache: None,
        provider_session_id: None,
        session_kind: AgentSessionKind::Standalone,
        parent_session_id: None,
        workflow_run_node_id: None,
    };

    let registry = AgentSessionRegistry::new();
    registry.register(1, 10, Arc::new(FixedPendingHandle(2)));
    registry.register(1, 11, Arc::new(FixedPendingHandle(5)));

    let with_registry = ListItemProjectionContext {
        project_name: "RedWhisk",
        effective_data_dir: None,
        can_complete_clean_for_project: false,
        can_complete_agent_commit_for_project: false,
        now_ms: 100,
        skip_completed_fs_checks: true,
        skip_latest_output_disk_read: true,
        agent_registry: Some(&registry),
    };
    let without_registry = ListItemProjectionContext {
        agent_registry: None,
        ..with_registry
    };

    assert_eq!(
        project_agent_session_list_item(row(10, AgentSessionStatus::Running), &with_registry)
            .pending_permission_count,
        Some(2)
    );
    assert_eq!(
        project_agent_session_list_item(row(11, AgentSessionStatus::Closed), &with_registry)
            .pending_permission_count,
        Some(0)
    );
    assert_eq!(
        project_agent_session_list_item(row(10, AgentSessionStatus::Running), &without_registry)
            .pending_permission_count,
        Some(0)
    );
}
