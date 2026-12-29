use std::path::Path;

use rusqlite::{params, Connection};
use serde_json::{json, Value};

use crate::db::event_repository::EventRepository;
use crate::db::issue_link_repository::{IssueLinkRecord, IssueLinkRepository};
use crate::db::issue_outbox_repository::{IssueOutboxRepository, NewOutboxItem};
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::features::workflow::engine::sanitize::sanitize_text;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{
    issue_status_to_str, ChildIssueListResponse, CreateChildIssueInput, IssueRecord,
    ListChildIssuesInput,
};
use crate::types::issue_action::{IssueActionActor, IssueActionType};

use super::archive::open_issue_database;
use super::attachment::{
    cleanup_created_files, persist_new_attachments, rewrite_attachment_tokens,
};
use super::attachment_draft_cleanup::{
    cleanup_consumed_attachment_drafts, consumed_attachment_source_paths,
};
use super::link_publish_service::append_client_token;
use super::link_service_helpers::generate_client_token;
use super::outbox_ops::link_issue_ref;
use super::service::IssueService;
use super::stage_transition::resolve_initial_issue_status;
use super::time::current_epoch_millis;
use super::validation::{
    issue_database_error, issue_not_found, serialize_label_ids, validate_title,
};

pub fn create_child_issue_record(
    connection: &Connection,
    input: CreateChildIssueInput,
) -> Result<IssueRecord, CommandError> {
    let service = IssueService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
    );
    let data_dir = service.data_dir().to_path_buf();
    create_child_issue_record_with_service(&service, &data_dir, input)
}

fn create_child_issue_record_with_service(
    service: &IssueService<'_>,
    data_dir: &Path,
    input: CreateChildIssueInput,
) -> Result<IssueRecord, CommandError> {
    if input.stage < 0 {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Child issue stage must be non-negative.",
        )
        .with_reason("childIssueStageInvalid")
        .with_detail(ErrorDetail::new("Field").with_value("name", "stage")));
    }

    let connection = service.issue_repository.connection();
    service.require_project(input.project_id)?;
    let title = validate_title(&input.title)?;
    let description = input.description.trim().to_string();
    let label_ids = service.validate_issue_label_ids(input.project_id, &input.label_ids)?;
    let label_ids_json = serialize_label_ids(&label_ids)?;
    let initial_status = resolve_initial_issue_status(connection, input.status)?;

    let now_ms = current_epoch_millis()?;
    let tx = crate::db::transaction::begin_immediate_transaction(connection)
        .map_err(issue_database_error)?;

    let parent = IssueRepository::find_by_id_in_transaction(&tx, input.parent_issue_id)
        .map_err(issue_database_error)?
        .ok_or_else(|| issue_not_found(input.parent_issue_id))?;
    if parent.project_id != input.project_id {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Parent issue does not belong to this project.",
        )
        .with_reason("issueNotInProject")
        .with_detail(ErrorDetail::new("Issue").with_value("issueId", input.parent_issue_id)));
    }

    let inserted = IssueRepository::insert_child_in_transaction(
        &tx,
        input.project_id,
        parent.id,
        input.stage,
        &title,
        &description,
        &label_ids_json,
        initial_status,
    )
    .map_err(issue_database_error)?;

    let (attachments, created_files) = persist_new_attachments(
        &tx,
        data_dir,
        inserted.id,
        inserted.number,
        &input.attachments,
    )?;
    let child = if attachments.is_empty() {
        inserted
    } else {
        let rewritten = match rewrite_attachment_tokens(&description, &attachments) {
            Ok(rewritten) => rewritten,
            Err(error) => {
                cleanup_created_files(&created_files);
                return Err(error);
            }
        };
        match IssueRepository::update_title_and_description_in_transaction(
            &tx,
            input.project_id,
            inserted.id,
            &title,
            &rewritten,
            &label_ids_json,
        ) {
            Ok(Some(saved)) => saved,
            Ok(None) => {
                cleanup_created_files(&created_files);
                return Err(issue_not_found(inserted.id));
            }
            Err(error) => {
                cleanup_created_files(&created_files);
                return Err(issue_database_error(error));
            }
        }
    };

    let created_payload = json!({
        "title": child.title,
        "status": issue_status_to_str(&child.status),
        "parentIssueId": parent.id,
        "stage": child.stage,
    })
    .to_string();
    if let Err(error) = EventRepository::insert_issue_action_in_transaction(
        &tx,
        child.id,
        IssueActionType::IssueCreated,
        &created_payload,
        child.created_at,
        IssueActionActor::User { profile_id: 1 },
    )
    .map_err(issue_database_error)
    {
        cleanup_created_files(&created_files);
        return Err(error);
    }

    if let Err(error) = enqueue_child_outbox_for_parent_links(&tx, &parent, &child, now_ms) {
        cleanup_created_files(&created_files);
        return Err(error);
    }

    if let Err(error) = tx.commit() {
        cleanup_created_files(&created_files);
        return Err(issue_database_error(error));
    }
    cleanup_consumed_attachment_drafts(
        data_dir,
        &consumed_attachment_source_paths(&input.attachments),
    );
    service.hydrate_issue(child)
}

pub fn list_child_issues_for_parent(
    connection: &Connection,
    project_id: i64,
    parent_issue_id: i64,
) -> Result<Vec<IssueRecord>, CommandError> {
    let service = IssueService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
    );
    service.require_project(project_id)?;
    let children =
        IssueRepository::list_children_by_parent_id(connection, project_id, parent_issue_id)
            .map_err(issue_database_error)?;
    children
        .into_iter()
        .map(|issue| service.hydrate_issue(issue))
        .collect()
}

pub(crate) fn create_child_issue_in_data_dir(
    data_dir: &Path,
    input: CreateChildIssueInput,
) -> Result<IssueRecord, CommandError> {
    let db = open_issue_database(data_dir)?;
    let service = IssueService::new(
        IssueRepository::new(&db.connection),
        ProjectRepository::new(&db.connection),
    );
    create_child_issue_record_with_service(&service, data_dir, input)
}

pub(crate) fn list_child_issues_in_data_dir(
    data_dir: &Path,
    input: ListChildIssuesInput,
) -> Result<ChildIssueListResponse, CommandError> {
    let db = open_issue_database(data_dir)?;
    let issues =
        list_child_issues_for_parent(&db.connection, input.project_id, input.parent_issue_id)?;
    Ok(ChildIssueListResponse { issues })
}

fn enqueue_child_outbox_for_parent_links(
    connection: &Connection,
    parent: &IssueRecord,
    child: &IssueRecord,
    now_ms: i64,
) -> Result<(), CommandError> {
    let parent_links = IssueLinkRepository::new(connection)
        .list_for_issue(parent.id)
        .map_err(issue_database_error)?;
    let outbox = IssueOutboxRepository::new(connection);

    for parent_link in parent_links {
        if matches!(parent_link.sync_status.as_str(), "kept_local" | "unlinked") {
            continue;
        }
        if !link_supports_parent_child(&parent_link) {
            continue;
        }
        let Some(parent_ref) = resolve_parent_ref(&parent_link) else {
            continue;
        };

        let client_token = generate_client_token();
        let sanitized_body = sanitize_text(&child.description);
        let body_with_token = append_client_token(&sanitized_body, &client_token);
        let creating_key = format!("creating:{}", &client_token[..client_token.len().min(12)]);

        connection
            .execute(
                "INSERT INTO issue_links (
                    issue_id, project_id, tracker_kind, tracker_instance, scope,
                    external_id, external_number, external_key, external_url, role,
                    remote_assignees_json, remote_labels_json, text_sync, progress_mode,
                    capabilities_snapshot, sync_status, client_token,
                    remote_updated_at, synced_at, created_at, updated_at
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5,
                    '', NULL, ?6, '', 'published',
                    '[]', '[]', 'manual_push', ?7,
                    ?8, 'creating', ?9,
                    0, ?10, ?10, ?10
                 )",
                params![
                    child.id,
                    child.project_id,
                    parent_link.tracker_kind,
                    parent_link.tracker_instance,
                    parent_link.scope,
                    creating_key,
                    parent_link.progress_mode,
                    parent_link.capabilities_snapshot,
                    client_token,
                    now_ms,
                ],
            )
            .map_err(issue_database_error)?;
        let child_link_id = connection.last_insert_rowid();

        let create_payload = json!({
            "title": child.title,
            "body": body_with_token,
            "labels": [],
            "assignees": [],
            "clientToken": client_token,
            "parentIssueRef": parent_ref,
            "stage": child.stage,
        })
        .to_string();
        outbox
            .enqueue_idempotent(&NewOutboxItem {
                issue_id: child.id,
                link_id: child_link_id,
                op: "create_issue",
                payload_json: &create_payload,
                idempotency_key: &format!("create_issue:{child_link_id}"),
                coalesce_key: None,
                next_attempt_at: now_ms,
                now: now_ms,
            })
            .map_err(issue_database_error)?;

        let set_parent_payload = json!({
            "parentIssueRef": parent_ref,
            "stage": child.stage,
            "childIssueId": child.id,
        })
        .to_string();
        outbox
            .enqueue_idempotent(&NewOutboxItem {
                issue_id: child.id,
                link_id: child_link_id,
                op: "set_parent",
                payload_json: &set_parent_payload,
                idempotency_key: &format!(
                    "set_parent:{child_link_id}:{parent_ref}:{}",
                    child.stage
                ),
                coalesce_key: Some(&format!("set_parent:{child_link_id}")),
                next_attempt_at: now_ms,
                now: now_ms,
            })
            .map_err(issue_database_error)?;
    }

    Ok(())
}

fn link_supports_parent_child(link: &IssueLinkRecord) -> bool {
    if let Ok(caps) = serde_json::from_str::<Value>(&link.capabilities_snapshot) {
        if let Some(flag) = caps
            .get("supportsParentChild")
            .or_else(|| caps.get("supports_parent_child"))
            .and_then(Value::as_bool)
        {
            return flag;
        }
    }
    link.tracker_kind == "multica"
}

fn resolve_parent_ref(link: &IssueLinkRecord) -> Option<String> {
    if link.tracker_kind == "multica" {
        let ext = link.external_id.trim();
        if !ext.is_empty() {
            return Some(ext.to_string());
        }
    }
    link_issue_ref(link).ok()
}
