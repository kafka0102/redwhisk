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
