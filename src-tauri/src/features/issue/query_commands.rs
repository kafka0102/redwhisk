use std::path::Path;

use tauri::State;

use super::archive::open_issue_database;
use super::commands::prepare_issue_data_dir;
use super::service::IssueService;
use super::validation::issue_database_error;
use crate::app_state::AppState;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{GetIssueInput, IssueRecord};

pub(crate) fn get_issue_in_data_dir(
    data_dir: impl AsRef<Path>,
    input: GetIssueInput,
) -> Result<IssueRecord, CommandError> {
    let database = open_issue_database(data_dir)?;
    let project_exists = ProjectRepository::new(&database.connection)
        .find_by_id(input.project_id)
        .map_err(issue_database_error)?
        .is_some();
    if !project_exists {
        return Err(
            CommandError::new(CommandErrorCode::ProjectNotFound, "Project not found.")
                .with_detail(ErrorDetail::new("Project").with_value("projectId", input.project_id)),
        );
    }

    // Use find_by_id_in_transaction so SQL explicitly filters `issues.del = 0`
    // (IssueRepository::find_by_id does not exclude soft-deleted rows).
    let issue = {
        let tx = database
            .connection
            .unchecked_transaction()
            .map_err(issue_database_error)?;
        IssueRepository::find_by_id_in_transaction(&tx, input.issue_id)
            .map_err(issue_database_error)?
    };
    let Some(issue) = issue.filter(|candidate| candidate.project_id == input.project_id) else {
        return Err(
            CommandError::new(CommandErrorCode::IssueNotFound, "Issue not found.")
                .with_reason("issueNotFound")
                .with_detail(ErrorDetail::new("Issue").with_value("issueId", input.issue_id)),
        );
    };

    let service = IssueService::new(
        IssueRepository::new(&database.connection),
        ProjectRepository::new(&database.connection),
    );
    service.hydrate_issue(issue)
}

#[tauri::command]
pub async fn get_issue(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: GetIssueInput,
) -> Result<IssueRecord, CommandError> {
    let data_dir = prepare_issue_data_dir(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || get_issue_in_data_dir(&data_dir, input))
        .await
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::IssuePersistenceFailed,
                "Failed to query issue.",
            )
            .with_reason("queryFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use tempfile::tempdir;

    use super::get_issue_in_data_dir;
    use crate::db::connection::DatabaseConfig;
    use crate::db::migrations::MigrationRunner;
    use crate::types::errors::CommandErrorCode;
    use crate::types::issue::GetIssueInput;

    fn seed_issue_query_fixture(data_dir: &Path) {
        let database = DatabaseConfig::new(data_dir).open().expect("open db");
        MigrationRunner::default()
            .run(&database.connection)
            .expect("run migrations");
        database
            .connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (1, 'P1', '/tmp/p1', 1, 1), (2, 'P2', '/tmp/p2', 1, 1)",
                [],
            )
            .expect("insert projects");
        database
            .connection
            .execute(
                "INSERT INTO project_labels (id, name, scope, project_id, color, workflow_skill, del)
                 VALUES (1, 'bug', 'project', 1, '#ef4444', NULL, 0),
                        (2, 'other', 'project', 2, '#3b82f6', NULL, 0)",
                [],
            )
            .expect("insert labels");
        database
            .connection
            .execute(
                "INSERT INTO issues (id, number, project_id, title, description, status, label_ids, created_at, updated_at, del)
                 VALUES (16, 1, 1, 'Issue 16', 'Detailed body', 'running', '[1,2]', 10, 20, 0),
                        (17, 2, 1, 'Deleted issue', 'Should not return', 'backlog', '[]', 10, 20, 1)",
                [],
            )
            .expect("insert issues");
        database
            .connection
            .execute(
                "INSERT INTO issue_attachments (
                    issue_id, display_name, stored_name, relative_path, absolute_path,
                    mime_type, file_size, kind, is_previewable, created_at
                 ) VALUES (16, 'shot.png', 's1.png', 'a/s1.png', '/tmp/a/s1.png', 'image/png', 128, 'image', 1, 30)",
                [],
            )
            .expect("insert attachment");
    }

    #[test]
    fn get_issue_returns_hydrated_issue_with_accessible_labels_and_attachments() {
        let dir = tempdir().expect("temp dir");
        seed_issue_query_fixture(dir.path());

        let record = get_issue_in_data_dir(
            dir.path(),
            GetIssueInput {
                project_id: 1,
                issue_id: 16,
            },
        )
        .expect("get_issue should return hydrated issue");

        assert_eq!(record.id, 16);
        assert_eq!(record.project_id, 1);
        assert_eq!(record.title, "Issue 16");
        assert_eq!(record.description, "Detailed body");
        assert_eq!(record.labels.len(), 1);
        assert_eq!(record.labels[0].id, 1);
        assert_eq!(record.labels[0].name, "bug");
        assert_eq!(record.attachments.len(), 1);
        assert_eq!(record.attachments[0].display_name, "shot.png");
    }

    #[test]
    fn get_issue_rejects_missing_project_missing_issue_deleted_issue_and_cross_project() {
        let dir = tempdir().expect("temp dir");
        seed_issue_query_fixture(dir.path());

        let missing_project = get_issue_in_data_dir(
            dir.path(),
            GetIssueInput {
                project_id: 999,
                issue_id: 16,
            },
        )
        .expect_err("get_issue must reject missing project");
        assert_eq!(missing_project.code, CommandErrorCode::ProjectNotFound);
        assert_eq!(missing_project.message, "Project not found.");

        let missing_issue = get_issue_in_data_dir(
            dir.path(),
            GetIssueInput {
                project_id: 1,
                issue_id: 999,
            },
        )
        .expect_err("get_issue must reject missing issue");
        assert_eq!(missing_issue.code, CommandErrorCode::IssueNotFound);
        assert_eq!(missing_issue.reason.as_deref(), Some("issueNotFound"));

        let deleted_issue = get_issue_in_data_dir(
            dir.path(),
            GetIssueInput {
                project_id: 1,
                issue_id: 17,
            },
        )
        .expect_err("get_issue must reject soft-deleted issue");
        assert_eq!(deleted_issue.code, CommandErrorCode::IssueNotFound);
        assert_eq!(deleted_issue.reason.as_deref(), Some("issueNotFound"));

        let cross_project = get_issue_in_data_dir(
            dir.path(),
            GetIssueInput {
                project_id: 2,
                issue_id: 16,
            },
        )
        .expect_err("get_issue must reject cross-project issue");
        assert_eq!(cross_project.code, CommandErrorCode::IssueNotFound);
        assert_eq!(cross_project.reason.as_deref(), Some("issueNotFound"));
    }
}
