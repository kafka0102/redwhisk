use rusqlite::{params, Connection};

use crate::db::issue_external_ref_repository::IssueExternalRefRepository;
use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::issue_stage_repository::IssueStageRepository;
use crate::db::project_issue_source_multi_repository::StoredProjectIssueSource;
use crate::features::issue::github_issue_mirror::{
    decide, json_list, resolve_remote_import_timestamps, RemoteIssue, RemoteIssueState,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::issue::{issue_status_from_str, issue_status_to_str, IssueStatus};

pub(super) fn upsert_multica_issue(
    connection: &Connection,
    source: &StoredProjectIssueSource,
    remote: &RemoteIssue,
    caps_json: &str,
    now_ms: i64,
    imported_count: &mut usize,
    updated_count: &mut usize,
) -> Result<Option<(i64, i64, bool)>, CommandError> {
    if remote.title.trim().is_empty() {
        return Ok(None);
    }
    let project_id = source.record.project_id;
    let instance = source.record.tracker_instance.to_ascii_lowercase();
    let existing = IssueLinkRepository::new(connection)
        .find_by_external_id(project_id, "multica", &instance, &remote.external_id)
        .map_err(persistence)?;

    let ext_number = (remote.number > 0).then_some(remote.number);
    let ext_key = if remote.number > 0 {
        format!("MUL-{}", remote.number)
    } else {
        remote.external_id.clone()
    };
    let lifecycle = match remote.state {
        RemoteIssueState::Closed => "closed",
        RemoteIssueState::Open => "unstarted",
    };
    let rev = (remote.updated_at > 0).then(|| remote.updated_at.to_string());
    let assignees_json = serde_json::to_string(&remote.assignees).unwrap_or_else(|_| "[]".into());
    let labels_json = json_list(&remote.labels);

    if let Some(link) = existing {
        if matches!(link.sync_status.as_str(), "kept_local" | "unlinked") {
            return Ok(None);
        }
        let refs = IssueExternalRefRepository::new(connection);
        let Some(identity) = refs.issue_identity(link.issue_id).map_err(persistence)? else {
            return Ok(None);
        };
        if identity.deleted {
            return Ok(None);
        }
        let local = issue_status_from_str(&identity.status).map_err(persistence)?;
        let has_session = refs
            .linked_session_count(project_id, link.issue_id)
            .map_err(persistence)?
            > 0;
        let previously_closed = matches!(link.remote_lifecycle.as_str(), "closed" | "done")
            || matches!(link.remote_status_raw.as_str(), "closed" | "done");
        let decision = decide(
            local,
            remote.state == RemoteIssueState::Open,
            has_session,
            previously_closed,
        );
        let tx = connection.unchecked_transaction().map_err(persistence)?;
        refs.update_visible_text(link.issue_id, remote.title.trim(), &remote.body)
            .map_err(persistence)?;
        if link.role == "origin" {
            refs.sync_remote_created_at(link.issue_id, remote.created_at)
                .map_err(persistence)?;
        }
        if decision.next != local {
            IssueRepository::update_status_in_transaction(
                &tx,
                project_id,
                link.issue_id,
                decision.next,
            )
            .map_err(persistence)?;
        }
        if decision.write_action {
            refs.insert_remote_status_action(
                link.issue_id,
                issue_status_to_str(&local),
                issue_status_to_str(&decision.next),
                now_ms,
            )
            .map_err(persistence)?;
        }
        tx.execute(
            "UPDATE issue_links
             SET external_number = ?1, external_key = ?2, external_url = ?3,
                 remote_lifecycle = ?4, remote_status_raw = ?5, remote_revision = ?6,
                 remote_author_login = ?7, remote_assignees_json = ?8, remote_labels_json = ?9,
                 sync_status = 'synced', last_error = NULL,
                 remote_closed_while_running = ?10, remote_reopened = ?11,
                 remote_updated_at = ?12, synced_at = ?13, updated_at = ?13
             WHERE id = ?14",
            params![
                ext_number,
                ext_key,
                remote.url,
                lifecycle,
                remote.state.as_str(),
                rev,
                remote.author_login,
                assignees_json,
                labels_json,
                i64::from(decision.remote_closed_while_running),
                i64::from(decision.remote_reopened),
                remote.updated_at,
                now_ms,
                link.id,
            ],
        )
        .map_err(persistence)?;
        tx.commit().map_err(persistence)?;
        *updated_count += 1;
        let needs_timeline = link.remote_updated_at != remote.updated_at || link.synced_at == 0;
        Ok(Some((link.issue_id, link.id, needs_timeline)))
    } else {
        let decision = decide(
            IssueStatus::Backlog,
            remote.state == RemoteIssueState::Open,
            false,
            false,
        );
        let (created_at, updated_at) = resolve_remote_import_timestamps(remote, now_ms);
        let tx = connection.unchecked_transaction().map_err(persistence)?;
        let issue_id = IssueStageRepository::insert_remote_mirror_in_transaction(
            &tx,
            project_id,
            remote.title.trim(),
            &remote.body,
            decision.next,
            created_at,
            updated_at,
        )
        .map_err(persistence)?;
        tx.execute(
            "INSERT INTO issue_links (
                issue_id, project_id, tracker_kind, tracker_instance, scope,
                external_id, external_number, external_key, external_url, role,
                remote_lifecycle, remote_status_raw, remote_revision,
                remote_author_login, remote_assignees_json, remote_labels_json,
                text_sync, progress_mode, capabilities_snapshot, sync_status,
                remote_updated_at, synced_at, created_at, updated_at
             ) VALUES (
                ?1, ?2, 'multica', ?3, ?4,
                ?5, ?6, ?7, ?8, 'origin',
                ?9, ?10, ?11,
                ?12, ?13, ?14,
                'pull', ?15, ?16, 'synced',
                ?17, ?18, ?18, ?18
             )",
            params![
                issue_id,
                project_id,
                instance,
                source.record.scope,
                remote.external_id,
                ext_number,
                ext_key,
                remote.url,
                lifecycle,
                remote.state.as_str(),
                rev,
                remote.author_login,
                assignees_json,
                labels_json,
                source.record.default_progress_mode.as_str(),
                caps_json,
                remote.updated_at,
                now_ms,
            ],
        )
        .map_err(persistence)?;
        let link_id = tx.last_insert_rowid();
        tx.commit().map_err(persistence)?;
        *imported_count += 1;
        Ok(Some((issue_id, link_id, true)))
    }
}

pub(super) fn persistence(error: rusqlite::Error) -> CommandError {
    CommandError::new(
        CommandErrorCode::IssuePersistenceFailed,
        "Failed to sync Multica issues.",
    )
    .with_reason("syncFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", error.to_string()))
}
