use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::db::connection::DatabaseConfig;
use crate::db::issue_external_ref_repository::normalize_forge_host;
use crate::db::migrations::MigrationRunner;
use crate::db::project_issue_source_multi_repository::{
    hydrate_source_record, NewProjectIssueSource, ProjectIssueSourceMultiRepository,
    StoredProjectIssueSource, UpdateProjectIssueSource,
};
use crate::db::project_repository::ProjectRepository;
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::project_issue_source::{
    CreateMulticaIssueSourceInput, IssueProgressMode, IssueSyncScope, ProjectIssueSourceRecord,
    UpdateMulticaIssueSourceInput,
};

pub(super) fn open_database(
    data_dir: impl AsRef<Path>,
) -> Result<crate::db::connection::Database, CommandError> {
    let database = DatabaseConfig::new(data_dir)
        .open()
        .map_err(CommandError::from)?;
    MigrationRunner::default()
        .run(&database.connection)
        .map_err(database_error)?;
    Ok(database)
}

pub(super) fn ensure_project_exists(
    conn: &rusqlite::Connection,
    project_id: i64,
) -> Result<(), CommandError> {
    if ProjectRepository::new(conn)
        .find_by_id(project_id)
        .map_err(database_error)?
        .is_none()
    {
        return Err(
            CommandError::new(CommandErrorCode::ProjectNotFound, "Project not found.")
                .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id)),
        );
    }
    Ok(())
}

pub(super) fn load_multica_source_in_project(
    repo: &ProjectIssueSourceMultiRepository<'_>,
    project_id: i64,
    source_id: i64,
) -> Result<StoredProjectIssueSource, CommandError> {
    let source = repo.find_by_id(source_id).map_err(database_error)?;
    match source {
        Some(s) if s.record.project_id == project_id && s.record.tracker_kind == "multica" => Ok(s),
        _ => Err(source_not_found()),
    }
}

pub(super) fn list_sources_impl(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    project_id: i64,
) -> Result<Vec<ProjectIssueSourceRecord>, CommandError> {
    let db = open_database(data_dir)?;
    ensure_project_exists(&db.connection, project_id)?;
    let stored = ProjectIssueSourceMultiRepository::new(&db.connection)
        .list_for_project(project_id)
        .map_err(database_error)?;
    Ok(stored
        .into_iter()
        .map(|s| hydrate_source_record(s, secret_store))
        .collect())
}

pub(super) fn create_multica_source_impl(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    input: CreateMulticaIssueSourceInput,
) -> Result<ProjectIssueSourceRecord, CommandError> {
    let db = open_database(data_dir)?;
    ensure_project_exists(&db.connection, input.project_id)?;
    let base_url = normalize_http_base_url(&input.base_url)?;
    let instance = normalize_forge_host(&base_url);
    if instance.is_empty() {
        return Err(invalid_base_url());
    }
    let workspace_id = require_nonempty(&input.workspace_id)?;
    let remote_project_id = require_nonempty(&input.remote_project_id)?;
    let workspace_name = input
        .workspace_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&workspace_id)
        .to_string();
    let remote_project_name = input
        .remote_project_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&remote_project_id)
        .to_string();
    let scope = format!("{workspace_id}/{remote_project_id}");
    let sync_scope = input.sync_scope.unwrap_or(IssueSyncScope::Project);
    let sync_filter_json = normalize_filter_json(sync_scope, input.sync_filter_json.as_deref())?;
    let sync_interval = validate_interval(input.sync_interval_seconds.unwrap_or(90))?;

    let repo = ProjectIssueSourceMultiRepository::new(&db.connection);
    if repo
        .find_by_scope(input.project_id, "multica", &instance, &scope)
        .map_err(database_error)?
        .is_some()
    {
        return Err(duplicate_source());
    }

    let pat_trimmed = input
        .pat
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let auth_status = if pat_trimmed.is_some() {
        "ready"
    } else {
        "unconfigured"
    };
    let account_login = input
        .account_login
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let now = now_millis();

    let source_id = repo
        .create_source(&NewProjectIssueSource {
            project_id: input.project_id,
            tracker_kind: "multica",
            tracker_instance: &instance,
            scope: &scope,
            enabled: input.enabled.unwrap_or(true),
            sync_scope,
            sync_filter_json: &sync_filter_json,
            sync_interval_seconds: sync_interval,
            create_default: input.create_default.unwrap_or(false),
            writeback_close_on_complete: input.writeback_close_on_complete.unwrap_or(true),
            writeback_close_on_pr_merge: input.writeback_close_on_pr_merge.unwrap_or(true),
            writeback_comment: input.writeback_comment.unwrap_or(true),
            default_progress_mode: input
                .default_progress_mode
                .unwrap_or(IssueProgressMode::CardPlusMilestones),
            base_url: &base_url,
            workspace_id: &workspace_id,
            workspace_name: &workspace_name,
            remote_project_id: &remote_project_id,
            remote_project_name: &remote_project_name,
            credential_ref: "",
            auth_status,
            account_login,
            now,
        })
        .map_err(database_error)?;

    let cred_ref = format!("multica:source:{source_id}");
    repo.set_credential_ref(source_id, &cred_ref)
        .map_err(database_error)?;
    if let Some(pat) = pat_trimmed {
        if let Err(err) = secret_store.set_secret(&cred_ref, &pat) {
            let _ = repo.delete_source(input.project_id, source_id);
            return Err(secret_store_error(&err.to_string()));
        }
    }
    let stored = repo
        .find_by_id(source_id)
        .map_err(database_error)?
        .ok_or_else(source_not_found)?;
    Ok(hydrate_source_record(stored, secret_store))
}

pub(super) fn update_multica_source_impl(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    input: UpdateMulticaIssueSourceInput,
) -> Result<ProjectIssueSourceRecord, CommandError> {
    let db = open_database(data_dir)?;
    ensure_project_exists(&db.connection, input.project_id)?;
    let repo = ProjectIssueSourceMultiRepository::new(&db.connection);
    let current = load_multica_source_in_project(&repo, input.project_id, input.source_id)?;

    let base_url = match input.base_url.as_deref() {
        Some(raw) => normalize_http_base_url(raw)?,
        None => current.record.base_url.clone(),
    };
    let instance = normalize_forge_host(&base_url);
    if instance.is_empty() {
        return Err(invalid_base_url());
    }
    let workspace_id = match input.workspace_id.as_deref() {
        Some(raw) => require_nonempty(raw)?,
        None => current.record.workspace_id.clone(),
    };
    let remote_project_id = match input.remote_project_id.as_deref() {
        Some(raw) => require_nonempty(raw)?,
        None => current.record.remote_project_id.clone(),
    };
    let workspace_name = input
        .workspace_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| current.record.workspace_name.clone());
    let remote_project_name = input
        .remote_project_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| current.record.remote_project_name.clone());
    let scope = format!("{workspace_id}/{remote_project_id}");
    if let Some(dup) = repo
        .find_by_scope(input.project_id, "multica", &instance, &scope)
        .map_err(database_error)?
    {
        if dup.record.id != current.record.id {
            return Err(duplicate_source());
        }
    }
    let sync_scope = input.sync_scope.unwrap_or(current.record.sync_scope);
    let sync_filter_json = normalize_filter_json(
        sync_scope,
        input
            .sync_filter_json
            .as_deref()
            .or(Some(current.record.sync_filter_json.as_str())),
    )?;
    let sync_interval = validate_interval(
        input
            .sync_interval_seconds
            .unwrap_or(current.record.sync_interval_seconds),
    )?;

    let cred_ref = if current.credential_ref.trim().is_empty() {
        format!("multica:source:{}", current.record.id)
    } else {
        current.credential_ref.clone()
    };
    let new_pat = input
        .pat
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let auth_status = if let Some(pat) = new_pat {
        secret_store
            .set_secret(&cred_ref, &pat)
            .map_err(|e| secret_store_error(&e.to_string()))?;
        "ready".to_string()
    } else {
        current.record.auth_status.clone()
    };
    let account_login = input
        .account_login
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or(current.record.account_login.clone());

    repo.update_source(
        current.record.id,
        &UpdateProjectIssueSource {
            tracker_instance: &instance,
            scope: &scope,
            enabled: input.enabled.unwrap_or(current.record.enabled),
            sync_scope,
            sync_filter_json: &sync_filter_json,
            sync_interval_seconds: sync_interval,
            create_default: input
                .create_default
                .unwrap_or(current.record.create_default),
            writeback_close_on_complete: input
                .writeback_close_on_complete
                .unwrap_or(current.record.writeback_close_on_complete),
            writeback_close_on_pr_merge: input
                .writeback_close_on_pr_merge
                .unwrap_or(current.record.writeback_close_on_pr_merge),
            writeback_comment: input
                .writeback_comment
                .unwrap_or(current.record.writeback_comment),
            default_progress_mode: input
                .default_progress_mode
                .unwrap_or(current.record.default_progress_mode),
            base_url: &base_url,
            workspace_id: &workspace_id,
            workspace_name: &workspace_name,
            remote_project_id: &remote_project_id,
            remote_project_name: &remote_project_name,
            credential_ref: &cred_ref,
            auth_status: &auth_status,
            account_login: account_login.as_deref(),
            now: now_millis(),
        },
    )
    .map_err(database_error)?;
    let updated = repo
        .find_by_id(current.record.id)
        .map_err(database_error)?
        .ok_or_else(source_not_found)?;
    Ok(hydrate_source_record(updated, secret_store))
}

pub(super) fn delete_source_impl(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    project_id: i64,
    source_id: i64,
) -> Result<(), CommandError> {
    let db = open_database(data_dir)?;
    ensure_project_exists(&db.connection, project_id)?;
    let cred_ref = ProjectIssueSourceMultiRepository::new(&db.connection)
        .delete_source(project_id, source_id)
        .map_err(database_error)?
        .ok_or_else(source_not_found)?;
    if !cred_ref.trim().is_empty() {
        secret_store
            .delete_secret(&cred_ref)
            .map_err(|e| secret_store_error(&e.to_string()))?;
    }
    Ok(())
}

pub(super) fn clear_pat_impl(
    data_dir: &Path,
    secret_store: &dyn SecretStore,
    project_id: i64,
    source_id: i64,
) -> Result<ProjectIssueSourceRecord, CommandError> {
    let db = open_database(data_dir)?;
    ensure_project_exists(&db.connection, project_id)?;
    let repo = ProjectIssueSourceMultiRepository::new(&db.connection);
    let current = load_multica_source_in_project(&repo, project_id, source_id)?;
    if !current.credential_ref.trim().is_empty() {
        secret_store
            .delete_secret(&current.credential_ref)
            .map_err(|e| secret_store_error(&e.to_string()))?;
    }
    repo.update_auth_state(current.record.id, "unconfigured", None, now_millis())
        .map_err(database_error)?;
    let updated = repo
        .find_by_id(current.record.id)
        .map_err(database_error)?
        .ok_or_else(source_not_found)?;
    Ok(hydrate_source_record(updated, secret_store))
}

pub(super) fn normalize_http_base_url(raw: &str) -> Result<String, CommandError> {
    let trimmed = raw.trim().trim_end_matches('/');
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err(invalid_base_url());
    }
    let host = normalize_forge_host(trimmed);
    if host.is_empty() {
        return Err(invalid_base_url());
    }
    Ok(trimmed.to_string())
}

fn require_nonempty(raw: &str) -> Result<String, CommandError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CommandError::new(
            CommandErrorCode::ProjectValidationFailed,
            "Multica workspace and project are required.",
        )
        .with_reason("multicaScopeRequired"));
    }
    Ok(trimmed.to_string())
}

fn normalize_filter_json(scope: IssueSyncScope, raw: Option<&str>) -> Result<String, CommandError> {
    let text = raw.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("{}");
    if scope == IssueSyncScope::Label {
        let label = serde_json::from_str::<serde_json::Value>(text)
            .ok()
            .and_then(|v| {
                v.get("label")
                    .and_then(|l| l.as_str())
                    .map(str::trim)
                    .map(str::to_string)
            })
            .unwrap_or_default();
        if label.is_empty() {
            return Err(CommandError::new(
                CommandErrorCode::ProjectValidationFailed,
                "Issue sync label is required.",
            )
            .with_reason("issueSyncLabelRequired"));
        }
    }
    Ok(text.to_string())
}

fn validate_interval(interval: i64) -> Result<i64, CommandError> {
    if interval < 60 {
        return Err(CommandError::new(
            CommandErrorCode::ProjectValidationFailed,
            "Issue sync interval must be an integer of at least 60 seconds.",
        )
        .with_reason("issueSyncIntervalInvalid"));
    }
    Ok(interval)
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn invalid_base_url() -> CommandError {
    CommandError::new(
        CommandErrorCode::ProjectValidationFailed,
        "Multica base URL must start with http:// or https:// and include a valid host.",
    )
    .with_reason("multicaBaseUrlInvalid")
}

fn duplicate_source() -> CommandError {
    CommandError::new(
        CommandErrorCode::ProjectValidationFailed,
        "This issue source is already configured for the current Project.",
    )
    .with_reason("issueSourceAlreadyExists")
}

pub(super) fn source_not_found() -> CommandError {
    CommandError::new(
        CommandErrorCode::ProjectValidationFailed,
        "Issue source not found in the current Project.",
    )
    .with_reason("issueSourceNotFound")
}

fn secret_store_error(msg: &str) -> CommandError {
    CommandError::new(
        CommandErrorCode::ProjectPersistenceFailed,
        "Failed to access the secure credential store.",
    )
    .with_reason("secretStoreFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", msg.to_string()))
}

pub(super) fn database_error(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::ProjectPersistenceFailed,
        "Failed to access project issue sources.",
    )
    .with_reason("saveFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
