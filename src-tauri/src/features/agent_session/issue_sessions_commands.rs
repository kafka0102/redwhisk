use std::path::Path;

use tauri::State;

use super::commands::{
    build_agent_session_service, open_initialized_agent_session_database,
    prepare_agent_session_data_dir,
};
use crate::app_state::AppState;
use crate::logging::CommandResultExt;
use crate::types::agent_session_multi::{
    ListIssueAgentSessionsInput, ListIssueAgentSessionsResponse,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

pub(super) fn execute_list_issue_agent_sessions(
    data_dir: &Path,
    input: ListIssueAgentSessionsInput,
) -> Result<ListIssueAgentSessionsResponse, CommandError> {
    let database = open_initialized_agent_session_database(data_dir)?;
    let service = build_agent_session_service(&database.connection);
    service.list_issue_agent_sessions(Some(data_dir), input)
}

#[tauri::command]
pub async fn list_issue_agent_sessions(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ListIssueAgentSessionsInput,
) -> Result<ListIssueAgentSessionsResponse, CommandError> {
    let data_dir = prepare_agent_session_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        execute_list_issue_agent_sessions(&data_dir, input)
    })
    .await
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::AgentSessionPersistenceFailed,
            "Failed to query issue Agent sessions.",
        )
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?
    .log_if_error("list_issue_agent_sessions")
}

#[cfg(test)]
mod tests {
    use rusqlite::params;
    use tempfile::tempdir;

    use super::execute_list_issue_agent_sessions;
    use crate::db::connection::DatabaseConfig;
    use crate::db::migrations::MigrationRunner;
    use crate::types::agent_session_multi::ListIssueAgentSessionsInput;
    use crate::types::errors::CommandErrorCode;

    fn setup_command_data_dir() -> tempfile::TempDir {
        let dir = tempdir().expect("tempdir");
        let db = DatabaseConfig::new(dir.path()).open().expect("open db");
        MigrationRunner::default()
            .run(&db.connection)
            .expect("migrate");
        db.connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'RedWhisk', ?1, 1, 1), (2, 'Other', ?2, 2, 2)",
                params![
                    dir.path().join("p1").to_string_lossy().to_string(),
                    dir.path().join("p2").to_string_lossy().to_string()
                ],
            )
            .expect("projects");
        db.connection
            .execute(
                "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
                 VALUES (10, 1, 1, 'Issue 10', '', 'running', 1, 1, 0),
                        (20, 2, 1, 'Issue 20', '', 'running', 1, 1, 0)",
                [],
            )
            .expect("issues");
        dir
    }

    #[test]
    fn list_issue_agent_sessions_command_rejects_missing_project_issue_and_cross_project() {
        let dir = setup_command_data_dir();

        let missing_project = execute_list_issue_agent_sessions(
            dir.path(),
            ListIssueAgentSessionsInput {
                project_id: 999,
                issue_id: 10,
                include_closed: true,
                include_deleted: false,
            },
        )
        .expect_err("list_issue_agent_sessions must reject missing project");
        assert_eq!(missing_project.code, CommandErrorCode::ProjectNotFound);

        let missing_issue = execute_list_issue_agent_sessions(
            dir.path(),
            ListIssueAgentSessionsInput {
                project_id: 1,
                issue_id: 999,
                include_closed: true,
                include_deleted: false,
            },
        )
        .expect_err("list_issue_agent_sessions must reject missing issue");
        assert_eq!(missing_issue.code, CommandErrorCode::IssueNotFound);
        assert_eq!(missing_issue.reason.as_deref(), Some("issueNotFound"));

        let cross_project = execute_list_issue_agent_sessions(
            dir.path(),
            ListIssueAgentSessionsInput {
                project_id: 1,
                issue_id: 20,
                include_closed: true,
                include_deleted: false,
            },
        )
        .expect_err("list_issue_agent_sessions must reject cross-project issue");
        assert_eq!(
            cross_project.code,
            CommandErrorCode::AgentSessionValidationFailed
        );
        assert_eq!(cross_project.reason.as_deref(), Some("issueNotInProject"));
    }

    #[test]
    fn list_issue_agent_sessions_command_returns_empty_list_when_issue_has_no_sessions() {
        let dir = setup_command_data_dir();
        let response = execute_list_issue_agent_sessions(
            dir.path(),
            ListIssueAgentSessionsInput {
                project_id: 1,
                issue_id: 10,
                include_closed: true,
                include_deleted: false,
            },
        )
        .expect("list_issue_agent_sessions should succeed");
        assert!(response.sessions.is_empty());
        assert!(response.shared_worktree.is_none());
    }
}
