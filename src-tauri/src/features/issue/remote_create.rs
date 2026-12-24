use std::path::PathBuf;

use rusqlite::params;
use serde_json::json;

use crate::db::event_repository::EventRepository;
use crate::db::issue_external_ref_repository::{normalize_forge_host, NewIssueExternalRef};
use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::issue_stage_repository::IssueStageRepository;
use crate::db::project_issue_source_repository::ProjectIssueSourceRepository;
#[cfg(test)]
use crate::db::project_repository::ProjectRepository;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{issue_status_to_str, CreateIssueInput, IssueRecord, IssueStatus};
use crate::types::issue_action::{IssueActionActor, IssueActionType};
use crate::types::project_issue_source::{
    ForgeAuthStatus, ForgeProvider, IssueCreateSource, IssueSourceMode, ProjectIssueSourceSettings,
};

use super::attachment::{
    cleanup_created_files, persist_new_attachments, rewrite_attachment_tokens,
};
use super::attachment_draft_cleanup::{
    cleanup_consumed_attachment_drafts, consumed_attachment_source_paths,
};
use super::github_issue_mirror::{
    ForgeIssueDraft, ForgeIssueError, ForgeIssuePort, ProjectIssueForge, RemoteIssue,
};
use super::service::IssueService;
use super::time::current_epoch_millis;
use super::validation::{
    issue_database_error, issue_not_found, serialize_label_ids, validate_title,
};

struct RemoteTarget {
    provider: ForgeProvider,
    host: String,
    repo: String,
}

struct MirrorFields {
    provider: String,
    host: String,
    repo: String,
    external_id: String,
    external_number: i64,
    external_url: String,
    remote_state: String,
    author_login: Option<String>,
    assignees_json: String,
    labels_json: String,
    remote_created_at: i64,
    remote_updated_at: i64,
    synced_at: i64,
}

enum Decision {
    Local,
    Remote(RemoteTarget),
}

pub(crate) fn create_issue(
    service: &IssueService<'_>,
    input: CreateIssueInput,
) -> Result<IssueRecord, CommandError> {
    dispatch(service, input, None, |_| Ok(()))
}

pub(crate) fn create_local_issue(
    service: &IssueService<'_>,
    input: CreateIssueInput,
) -> Result<IssueRecord, CommandError> {
    service.require_project(input.project_id)?;
    let initial_status = super::stage_transition::resolve_initial_issue_status(
        service.issue_repository.connection(),
        input.status,
    )?;
    let created = insert_created_issue(service, &input, initial_status, None, None)?;
    service.touch_project_issue_activity(created.project_id)?;
    Ok(created)
}

#[cfg(test)]
pub(crate) fn create_issue_with_forge(
    service: &IssueService<'_>,
    input: CreateIssueInput,
    forge: &dyn ForgeIssuePort,
    refresh: impl FnOnce(i64) -> Result<(), CommandError>,
) -> Result<IssueRecord, CommandError> {
    dispatch(service, input, Some(forge), refresh)
}

#[cfg(test)]
pub(crate) fn create_in_data_dir_with_forge(
    data_dir: impl AsRef<std::path::Path>,
    input: CreateIssueInput,
    forge: &dyn ForgeIssuePort,
) -> Result<IssueRecord, CommandError> {
    let database = super::archive::open_issue_database(data_dir)?;
    let service = IssueService::new(
        IssueRepository::new(&database.connection),
        ProjectRepository::new(&database.connection),
    );
    create_issue_with_forge(&service, input, forge, |_| Ok(()))
}

fn dispatch(
    service: &IssueService<'_>,
    input: CreateIssueInput,
    forge: Option<&dyn ForgeIssuePort>,
    refresh: impl FnOnce(i64) -> Result<(), CommandError>,
) -> Result<IssueRecord, CommandError> {
    let initial_status = super::stage_transition::resolve_initial_issue_status(
        service.issue_repository.connection(),
        input.status,
    )?;
    let created = match decide(service, input.project_id)? {
        Decision::Local => insert_created_issue(service, &input, initial_status, None, None),
        Decision::Remote(target) => {
            create_remote(service, input, initial_status, target, forge, refresh)
        }
    }?;
    service.touch_project_issue_activity(created.project_id)?;
    Ok(created)
}

fn create_remote(
    service: &IssueService<'_>,
    input: CreateIssueInput,
    initial_status: IssueStatus,
    target: RemoteTarget,
    forge: Option<&dyn ForgeIssuePort>,
    refresh: impl FnOnce(i64) -> Result<(), CommandError>,
) -> Result<IssueRecord, CommandError> {
    let title = validate_title(&input.title)?;
    let project_names = super::remote_label_attach::project_label_names(
        service,
        input.project_id,
        &input.label_ids,
    )?;
    let live;
    let port: &dyn ForgeIssuePort = if let Some(forge) = forge {
        forge
    } else {
        let project = service.require_project(input.project_id)?;
        live = ProjectIssueForge::new(Some(target.provider), PathBuf::from(project.repo_path));
        &live
    };
    let host_labels = port.list_labels().map_err(forge_create_error)?;
    let body = super::host_attachment_body::remote_host_body(&input, target.provider)?;
    let draft = ForgeIssueDraft {
        title,
        body: body.clone(),
        labels: super::remote_label_attach::attach_existing_host_labels(
            &project_names,
            &host_labels,
        ),
        assignees: Vec::new(),
        ..Default::default()
    };
    let created = port.create_issue(&draft).map_err(forge_create_error)?;
    reject_unreadable(&created)?;
    let synced_at =
        current_epoch_millis().map_err(|error| attach_remote_url(error, &created.url))?;
    let mirror = mirror_fields(&created, &target, synced_at);
    let saved = insert_created_issue(
        service,
        &input,
        initial_status,
        Some(&mirror),
        super::host_attachment_body::saved_host_body(&input, target.provider, &body),
    )
    .map_err(|error| attach_remote_url(error, &created.url))?;
    let _ = refresh(saved.id);
    Ok(saved)
}
fn decide(service: &IssueService<'_>, project_id: i64) -> Result<Decision, CommandError> {
    service.require_project(project_id)?;
    let settings = ProjectIssueSourceRepository::new(service.issue_repository.connection())
        .get(project_id)
        .map_err(issue_database_error)?
        .ok_or_else(|| {
            CommandError::new(CommandErrorCode::ProjectNotFound, "Project not found.")
                .with_detail(ErrorDetail::new("Project").with_value("projectId", project_id))
        })?;
    if !wants_remote(&settings) {
        return Ok(Decision::Local);
    }
    ready_target(&settings)
        .map(Decision::Remote)
        .ok_or_else(remote_unavailable)
}

fn wants_remote(settings: &ProjectIssueSourceSettings) -> bool {
    match settings.issue_source_mode {
        IssueSourceMode::Local => false,
        IssueSourceMode::Remote => true,
        IssueSourceMode::Mixed => settings.issue_create_source == IssueCreateSource::Remote,
    }
}

fn ready_target(settings: &ProjectIssueSourceSettings) -> Option<RemoteTarget> {
    if settings.connection.auth_status != ForgeAuthStatus::Ready {
        return None;
    }
    let provider = settings.connection.provider?;
    let host_url = settings.connection.host_url.as_deref()?.trim();
    let repo = settings.connection.repo_path.as_deref()?.trim();
    if host_url.is_empty() || repo.is_empty() {
        return None;
    }
    let host = normalize_forge_host(host_url);
    if host.is_empty() {
        return None;
    }
    Some(RemoteTarget {
        provider,
        host,
        repo: repo.to_string(),
    })
}

fn reject_unreadable(remote: &RemoteIssue) -> Result<(), CommandError> {
    if remote.url.trim().is_empty() || remote.number <= 0 || remote.external_id.trim().is_empty() {
        return Err(CommandError::new(
            CommandErrorCode::ForgeUnavailable,
            "Remote issue creation returned an unreadable issue.",
        )
        .with_reason("remoteCreateInvalid"));
    }
    Ok(())
}

fn mirror_fields(remote: &RemoteIssue, target: &RemoteTarget, synced_at: i64) -> MirrorFields {
    MirrorFields {
        provider: target.provider.as_str().to_string(),
        host: target.host.clone(),
        repo: target.repo.clone(),
        external_id: remote.external_id.clone(),
        external_number: remote.number,
        external_url: remote.url.clone(),
        remote_state: remote.state.as_str().to_string(),
        author_login: remote.author_login.clone(),
        assignees_json: serde_json::to_string(&remote.assignees)
            .unwrap_or_else(|_| "[]".to_string()),
        labels_json: serde_json::to_string(&remote.labels).unwrap_or_else(|_| "[]".to_string()),
        remote_created_at: remote.created_at,
        remote_updated_at: remote.updated_at,
        synced_at,
    }
}

fn insert_created_issue(
    service: &IssueService<'_>,
    input: &CreateIssueInput,
    initial_status: IssueStatus,
    mirror: Option<&MirrorFields>,
    host_body: Option<&str>,
) -> Result<IssueRecord, CommandError> {
    let title = validate_title(&input.title)?;
    let description =
        host_body.map_or_else(|| input.description.trim().to_string(), str::to_string);
    let label_ids = service.validate_issue_label_ids(input.project_id, &input.label_ids)?;
    let label_ids_json = serialize_label_ids(&label_ids)?;
    let transaction = service
        .issue_repository
        .connection()
        .unchecked_transaction()
        .map_err(issue_database_error)?;
    let issue = IssueStageRepository::insert_issue_with_status_in_transaction(
        &transaction,
        input.project_id,
        &title,
        &description,
        &label_ids_json,
        initial_status,
    )
    .map_err(issue_database_error)?;
    let (created_files, saved_issue) = match persist_new_attachments(
        &transaction,
        service.data_dir(),
        issue.id,
        issue.number,
        &input.attachments,
    ) {
        Ok((attachments, files)) => {
            let saved_issue = if attachments.is_empty() || host_body.is_some() {
                issue
            } else {
                let rewritten = rewrite_attachment_tokens(&description, &attachments)?;
                IssueRepository::update_title_and_description_in_transaction(
                    &transaction,
                    input.project_id,
                    issue.id,
                    &title,
                    &rewritten,
                    &label_ids_json,
                )
                .map_err(issue_database_error)?
                .ok_or_else(|| issue_not_found(issue.id))?
            };
            (files, saved_issue)
        }
        Err(error) => {
            cleanup_created_files(&[]);
            return Err(error);
        }
    };
    if let Some(mirror) = mirror {
        if let Err(error) = write_mirror(&transaction, saved_issue.id, input.project_id, mirror) {
            cleanup_created_files(&created_files);
            return Err(error);
        }
    }
    let payload_json = json!({
        "title": saved_issue.title,
        "description": saved_issue.description,
        "labelIds": label_ids,
        "status": issue_status_to_str(&saved_issue.status),
    })
    .to_string();
    let created_action_at = mirror
        .filter(|m| m.remote_created_at > 0)
        .map_or(saved_issue.created_at, |m| m.remote_created_at);
    EventRepository::insert_issue_action_in_transaction(
        &transaction,
        saved_issue.id,
        IssueActionType::IssueCreated,
        &payload_json,
        created_action_at,
        IssueActionActor::User { profile_id: 1 },
    )
    .map_err(issue_database_error)?;
    if let Err(error) = transaction.commit() {
        cleanup_created_files(&created_files);
        return Err(issue_database_error(error));
    }
    cleanup_consumed_attachment_drafts(
        service.data_dir(),
        &consumed_attachment_source_paths(&input.attachments),
    );
    service
        .issue_repository
        .find_by_id(saved_issue.id)
        .map_err(issue_database_error)?
        .ok_or_else(|| issue_not_found(saved_issue.id))
        .and_then(|issue| service.hydrate_issue(issue))
}

#[cfg(test)]
pub(crate) fn write_mirror_for_test(
    transaction: &rusqlite::Transaction<'_>,
    issue_id: i64,
    project_id: i64,
    provider: &str,
    host: &str,
    repo: &str,
    external_id: &str,
    external_number: i64,
    external_url: &str,
) -> Result<(), CommandError> {
    let mirror = MirrorFields {
        provider: provider.to_string(),
        host: host.to_string(),
        repo: repo.to_string(),
        external_id: external_id.to_string(),
        external_number,
        external_url: external_url.to_string(),
        remote_state: "open".to_string(),
        author_login: None,
        assignees_json: "[]".to_string(),
        labels_json: "[]".to_string(),
        remote_created_at: 0,
        remote_updated_at: 100,
        synced_at: 100,
    };
    write_mirror(transaction, issue_id, project_id, &mirror)
}

fn write_mirror(
    transaction: &rusqlite::Transaction<'_>,
    issue_id: i64,
    project_id: i64,
    mirror: &MirrorFields,
) -> Result<(), CommandError> {
    transaction
        .execute(
            "UPDATE issues SET source = 'remote', created_at = CASE WHEN ?2 > 0 THEN ?2 ELSE created_at END WHERE id = ?1",
            params![issue_id, mirror.remote_created_at],
        )
        .map_err(issue_database_error)?;
    transaction
        .execute(
            "INSERT INTO issue_external_refs (
                issue_id, project_id, provider, host, repo, external_id, external_number,
                external_url, remote_state, remote_author_login, remote_assignees_json,
                remote_labels_json, remote_updated_at, synced_at, sync_status,
                remote_closed_while_running, remote_reopened
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 'synced', 0, 0
             )",
            params![
                issue_id,
                project_id,
                mirror.provider,
                mirror.host,
                mirror.repo,
                mirror.external_id,
                mirror.external_number,
                mirror.external_url,
                mirror.remote_state,
                mirror.author_login,
                mirror.assignees_json,
                mirror.labels_json,
                mirror.remote_updated_at,
                mirror.synced_at,
            ],
        )
        .map_err(issue_database_error)?;
    IssueLinkRepository::upsert_from_external_ref(
        transaction,
        &NewIssueExternalRef {
            issue_id,
            project_id,
            provider: &mirror.provider,
            host: &mirror.host,
            repo: &mirror.repo,
            external_id: &mirror.external_id,
            external_number: mirror.external_number,
            external_url: &mirror.external_url,
            remote_state: &mirror.remote_state,
            author_login: mirror.author_login.as_deref(),
            assignees_json: &mirror.assignees_json,
            labels_json: &mirror.labels_json,
            remote_updated_at: mirror.remote_updated_at,
            synced_at: mirror.synced_at,
            sync_status: "synced",
            remote_closed_while_running: false,
            remote_reopened: false,
        },
        "origin",
    )
    .map_err(issue_database_error)?;
    Ok(())
}

fn forge_create_error(error: ForgeIssueError) -> CommandError {
    let (reason, message) = match error {
        ForgeIssueError::Unauthenticated => (
            "remoteCreateUnauthenticated",
            "Remote issue creation failed authentication.",
        ),
        ForgeIssueError::Forbidden => {
            ("remoteCreateForbidden", "Remote issue creation was denied.")
        }
        ForgeIssueError::Offline => (
            "remoteCreateOffline",
            "Remote issue creation failed because the network is unavailable.",
        ),
        ForgeIssueError::Unparseable => (
            "remoteCreateInvalid",
            "Remote issue creation returned an unreadable issue.",
        ),
        ForgeIssueError::CliMissing
        | ForgeIssueError::RateLimited
        | ForgeIssueError::CommandFailed
        | ForgeIssueError::NotFound
        | ForgeIssueError::Gone => (
            "remoteCreateUnavailable",
            "Remote issue creation is unavailable.",
        ),
    };
    CommandError::new(CommandErrorCode::ForgeUnavailable, message).with_reason(reason)
}

fn remote_unavailable() -> CommandError {
    CommandError::new(
        CommandErrorCode::ForgeUnavailable,
        "Remote issue creation is unavailable.",
    )
    .with_reason("remoteCreateUnavailable")
}

fn attach_remote_url(error: CommandError, url: &str) -> CommandError {
    CommandError::new(
        CommandErrorCode::IssuePersistenceFailed,
        format!("Remote issue was created but the local mirror was not saved: {url}"),
    )
    .with_reason("remoteCreateMirrorFailed")
    .with_detail(ErrorDetail::new("RemoteIssue").with_value("url", url.to_string()))
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.message))
}

#[cfg(test)]
#[path = "remote_create_mirror_tests.rs"]
mod tests;
