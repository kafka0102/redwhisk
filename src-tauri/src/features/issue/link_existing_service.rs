use rusqlite::{params, Connection, OptionalExtension};

use crate::db::agent_team_repository_helpers::with_savepoint;
use crate::db::issue_link_dual_write::sync_legacy_ref_for_link;
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue_detail::{
    IssueLinkRecord, LinkExistingRemoteIssueInput, ProjectIssueSourceSummary,
};

use super::detail_read::map_link_record;
use super::github_issue_mirror::{ForgeIssueError, RemoteIssueState, TrackerPort};
use super::link_publish_service::ensure_no_scope_link;
use super::link_service_helpers::{
    build_source_tracker_port_with_secrets, capabilities_snapshot_json, ensure_issue_in_project,
    format_external_key, load_link_for_issue, load_source_in_project, map_forge_error,
    parse_remote_ref_for_source, read_only_capabilities, ParsedRemoteRef,
};
use super::remote_timeline_sync::sync_remote_issue_timeline_ref_with_port;
use super::time::current_epoch_millis;
use super::validation::issue_database_error;

/// 关联已有远端条目，按冲突策略同步正文并立即拉取远端评论/事件。
#[cfg(test)]
pub(crate) fn link_existing_remote_issue_on(
    connection: &Connection,
    input: LinkExistingRemoteIssueInput,
) -> Result<IssueLinkRecord, CommandError> {
    link_existing_remote_issue_on_with_secrets(
        connection,
        input,
        &crate::secret_store::InMemorySecretStore::new(),
    )
}

pub(crate) fn link_existing_remote_issue_on_with_secrets(
    connection: &Connection,
    input: LinkExistingRemoteIssueInput,
    secret_store: &dyn SecretStore,
) -> Result<IssueLinkRecord, CommandError> {
    if !matches!(input.conflict_strategy.as_str(), "pull" | "manual_push") {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Invalid conflict strategy; expected pull or manual_push.",
        )
        .with_reason("issueLinkConflictStrategyInvalid"));
    }
    ensure_issue_in_project(connection, input.project_id, input.issue_id)?;
    let source = load_source_in_project(connection, input.project_id, input.source_id)?;
    ensure_no_scope_link(connection, input.issue_id, &source)?;
    let query_ref = match parse_remote_ref_for_source(&input.remote_ref_or_url, &source)? {
        ParsedRemoteRef::Number(number) => {
            ensure_number_not_occupied(
                connection,
                input.project_id,
                input.issue_id,
                &source,
                number,
            )?;
            number.to_string()
        }
        ParsedRemoteRef::MulticaRef {
            query_ref,
            external_number,
        } => {
            if let Some(number) = external_number {
                ensure_number_not_occupied(
                    connection,
                    input.project_id,
                    input.issue_id,
                    &source,
                    number,
                )?;
            } else {
                ensure_external_id_not_occupied(
                    connection,
                    input.project_id,
                    input.issue_id,
                    &source,
                    &query_ref,
                )?;
            }
            query_ref
        }
    };

    let port = build_source_tracker_port_with_secrets(
        connection,
        input.project_id,
        &source,
        secret_store,
    )?;
    let remote = port.get_issue(&query_ref).map_err(map_forge_error)?;
    let (caps, sync_status) = match port.capabilities() {
        Ok(c) => (c.clone(), if c.can_write { "synced" } else { "read_only" }),
        Err(ForgeIssueError::Forbidden) => (read_only_capabilities(), "read_only"),
        Err(err) => return Err(map_forge_error(err)),
    };
    ensure_external_id_not_occupied(
        connection,
        input.project_id,
        input.issue_id,
        &source,
        &remote.external_id,
    )?;

    let now_ms = current_epoch_millis()?;
    let role =
        resolve_existing_link_role(connection, input.issue_id).map_err(issue_database_error)?;
    let lifecycle = match remote.state {
        RemoteIssueState::Closed => "closed",
        RemoteIssueState::Open => "unstarted",
    };
    let rev = (remote.updated_at > 0).then(|| remote.updated_at.to_string());
    let ext_key = format_external_key(&source.tracker_kind, remote.number, &remote.external_id);
    let stored_number = if source.tracker_kind == "multica" {
        (remote.number > 0).then_some(remote.number)
    } else {
        Some(remote.number)
    };
    let assignees_json =
        serde_json::to_string(&remote.assignees).unwrap_or_else(|_| "[]".to_string());
    let labels_json = serde_json::to_string(&remote.labels).unwrap_or_else(|_| "[]".to_string());
    let caps_json = capabilities_snapshot_json(&caps);

    let link_id = with_savepoint(connection, "link_existing_remote_issue", || {
        connection.execute(
            "INSERT INTO issue_links (
                issue_id, project_id, tracker_kind, tracker_instance, scope,
                external_id, external_number, external_key, external_url, role,
                remote_lifecycle, remote_status_raw, remote_revision, remote_author_login,
                remote_assignees_json, remote_labels_json, text_sync, progress_mode,
                capabilities_snapshot, sync_status, remote_updated_at, synced_at, created_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?22, ?22
             )",
            params![
                input.issue_id,
                input.project_id,
                source.tracker_kind,
                source.tracker_instance.to_ascii_lowercase(),
                source.scope,
                remote.external_id,
                stored_number,
                ext_key,
                remote.url,
                role,
                lifecycle,
                remote.state.as_str(),
                rev,
                remote.author_login,
                assignees_json,
                labels_json,
                input.conflict_strategy,
                source.default_progress_mode,
                caps_json,
                sync_status,
                remote.updated_at,
                now_ms,
            ],
        )?;
        let lid = connection.last_insert_rowid();
        sync_legacy_ref_for_link(connection, lid)?;
        if input.conflict_strategy == "pull" {
            connection.execute(
                "UPDATE issues SET title = ?1, description = ?2, updated_at = ?3 WHERE id = ?4",
                params![remote.title, remote.body, now_ms, input.issue_id],
            )?;
        }
        Ok(lid)
    })
    .map_err(issue_database_error)?;

    let timeline_ref = if source.tracker_kind == "multica" {
        remote.external_id.clone()
    } else {
        remote.number.to_string()
    };
    let _ = sync_remote_issue_timeline_ref_with_port(
        connection,
        input.issue_id,
        &source.tracker_kind,
        Some(link_id),
        &timeline_ref,
        &port,
    );
    let link = load_link_for_issue(connection, input.project_id, input.issue_id, link_id)?;
    map_link_record(connection, link)
}

fn ensure_number_not_occupied(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    source: &ProjectIssueSourceSummary,
    number: i64,
) -> Result<(), CommandError> {
    let occupied: Option<i64> = connection
        .query_row(
            "SELECT issue_id FROM issue_links WHERE project_id = ?1 AND tracker_kind = ?2 AND tracker_instance = ?3 AND scope = ?4 AND external_number = ?5 AND issue_id != ?6 LIMIT 1",
            params![project_id, source.tracker_kind, source.tracker_instance.to_ascii_lowercase(), source.scope, number, issue_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(issue_database_error)?;
    if occupied.is_some() {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "This remote issue is already linked to another local Issue in the project.",
        )
        .with_reason("issueLinkOccupiedByOtherIssue"));
    }
    Ok(())
}

fn ensure_external_id_not_occupied(
    connection: &Connection,
    project_id: i64,
    issue_id: i64,
    source: &ProjectIssueSourceSummary,
    external_id: &str,
) -> Result<(), CommandError> {
    if external_id.is_empty() {
        return Ok(());
    }
    let occupied: Option<i64> = connection
        .query_row(
            "SELECT issue_id FROM issue_links WHERE project_id = ?1 AND tracker_kind = ?2 AND tracker_instance = ?3 AND external_id = ?4 AND issue_id != ?5 LIMIT 1",
            params![project_id, source.tracker_kind, source.tracker_instance.to_ascii_lowercase(), external_id, issue_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(issue_database_error)?;
    if occupied.is_some() {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "This remote issue is already linked to another local Issue in the project.",
        )
        .with_reason("issueLinkOccupiedByOtherIssue"));
    }
    Ok(())
}

fn resolve_existing_link_role(
    connection: &Connection,
    issue_id: i64,
) -> rusqlite::Result<&'static str> {
    let has_origin: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM issue_links WHERE issue_id = ?1 AND role = 'origin')",
        params![issue_id],
        |r| Ok(r.get::<_, i64>(0)? != 0),
    )?;
    Ok(if has_origin { "mirror" } else { "origin" })
}
