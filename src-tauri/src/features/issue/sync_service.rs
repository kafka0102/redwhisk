use std::path::Path;

use super::github_issue_mirror::sync_connected_issues_with_options;
#[cfg(test)]
use crate::secret_store::InMemorySecretStore;
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue_mirror::{IssueSyncResult, IssueSyncStatus};

#[cfg(test)]
pub fn sync_project_issues_in_data_dir(
    data_dir: &Path,
    project_id: i64,
) -> Result<IssueSyncResult, CommandError> {
    sync_project_issues_in_data_dir_with_secrets(
        data_dir,
        project_id,
        &InMemorySecretStore::new(),
        false,
    )
}

pub fn sync_project_issues_in_data_dir_with_secrets(
    data_dir: &Path,
    project_id: i64,
    secret_store: &dyn SecretStore,
    full_sync: bool,
) -> Result<IssueSyncResult, CommandError> {
    let database = super::archive::open_issue_database(data_dir)?;
    let repo_dir = crate::db::project_repository::ProjectRepository::new(&database.connection)
        .find_by_id(project_id)
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::IssuePersistenceFailed,
                "Failed to sync GitHub issues.",
            )
            .with_reason("syncFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?
        .map(|project| std::path::PathBuf::from(project.repo_path))
        .unwrap_or_default();
    sync_connected_issues_with_options(
        &database.connection,
        project_id,
        repo_dir,
        now_millis(),
        secret_store,
        full_sync,
    )
}

pub fn get_issue_sync_status_in_data_dir(
    data_dir: &Path,
    project_id: i64,
) -> Result<IssueSyncStatus, CommandError> {
    let database = super::archive::open_issue_database(data_dir)?;
    let settings = crate::db::project_issue_source_repository::ProjectIssueSourceRepository::new(
        &database.connection,
    )
    .get(project_id)
    .map_err(|error| {
        CommandError::new(
            CommandErrorCode::IssuePersistenceFailed,
            "Failed to read GitHub issue sync status.",
        )
        .with_reason("queryFailed")
        .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
    })?;
    if settings.is_none() {
        return Err(
            CommandError::new(CommandErrorCode::ProjectNotFound, "Project not found.")
                .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id)),
        );
    }
    let (last_synced_at, sync_error) =
        crate::db::issue_external_ref_repository::IssueExternalRefRepository::new(
            &database.connection,
        )
        .sync_clock(project_id)
        .map_err(|error| {
            CommandError::new(
                CommandErrorCode::IssuePersistenceFailed,
                "Failed to read GitHub issue sync status.",
            )
            .with_reason("queryFailed")
            .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
        })?;
    Ok(IssueSyncStatus {
        last_synced_at,
        sync_error,
    })
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
