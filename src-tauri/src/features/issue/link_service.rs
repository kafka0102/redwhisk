use rusqlite::{params, Connection};

use crate::db::agent_team_repository_helpers::with_savepoint;
use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::features::workflow::engine::sanitize::sanitize_text;
use crate::secret_store::SecretStore;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue_detail::{
    GetIssueDetailInput, IssueDetailRecord, IssueLinkRecord, PushIssueTextToRemoteInput,
    RefreshIssueLinkCapabilitiesInput, RetryIssueLinkOutboxInput, UnlinkIssueLinkInput,
};

use super::detail_read::{map_link_record, read_issue_detail};
use super::github_issue_mirror::{ForgeIssueError, TrackerPort};
use super::link_publish_service::append_client_token;
use super::link_service_helpers::{
    capabilities_snapshot_json, ensure_issue_in_project, load_link_for_issue, map_forge_error,
    read_only_capabilities,
};
use super::outbox_ops::link_issue_ref;
use super::outbox_tracker::resolve_tracker_port_for_link_with_secrets;
use super::outbox_worker::OutboxWorkerHandle;
use super::time::current_epoch_millis;
use super::validation::issue_database_error;

/// 仅探测单条 `link_id` 写权限并恢复其暂停队列。
#[cfg(test)]
pub(crate) fn refresh_issue_link_capabilities_on(
    connection: &Connection,
    outbox_worker: &OutboxWorkerHandle,
    input: RefreshIssueLinkCapabilitiesInput,
) -> Result<IssueLinkRecord, CommandError> {
    refresh_issue_link_capabilities_on_with_secrets(
        connection,
        outbox_worker,
        input,
        &crate::secret_store::InMemorySecretStore::new(),
    )
}

pub(crate) fn refresh_issue_link_capabilities_on_with_secrets(
    connection: &Connection,
    outbox_worker: &OutboxWorkerHandle,
    input: RefreshIssueLinkCapabilitiesInput,
    secret_store: &dyn SecretStore,
) -> Result<IssueLinkRecord, CommandError> {
    ensure_issue_in_project(connection, input.project_id, input.issue_id)?;
    let link = load_link_for_issue(connection, input.project_id, input.issue_id, input.link_id)?;
    let port = resolve_tracker_port_for_link_with_secrets(connection, &link, secret_store)
        .map_err(map_forge_error)?;
    let now_ms = current_epoch_millis()?;

    let (caps, can_write) = match port.capabilities() {
        Ok(c) => {
            let cw = c.can_write;
            (c, cw)
        }
        Err(ForgeIssueError::Forbidden) => (read_only_capabilities(), false),
        Err(err) => return Err(map_forge_error(err)),
    };
    let snap = capabilities_snapshot_json(&caps);
    connection
        .execute(
            "UPDATE issue_links SET capabilities_snapshot = ?1, updated_at = ?2 WHERE id = ?3",
            params![snap, now_ms, link.id],
        )
        .map_err(issue_database_error)?;

    let link_repo = IssueLinkRepository::new(connection);
    if can_write {
        if matches!(link.sync_status.as_str(), "read_only" | "error") {
            link_repo
                .update_sync_status(link.id, "synced", None, now_ms)
                .map_err(issue_database_error)?;
        }
        IssueOutboxRepository::new(connection)
            .resume_paused_for_link(link.id, now_ms)
            .map_err(issue_database_error)?;
        outbox_worker.notify();
    } else {
        link_repo
            .update_sync_status(link.id, "read_only", Some("read_only_capability"), now_ms)
            .map_err(issue_database_error)?;
    }

    let updated = load_link_for_issue(connection, input.project_id, input.issue_id, link.id)?;
    map_link_record(connection, updated)
}

/// 仅解绑指定 `link_id` 并取消其未发送 Outbox 项，不删除远端条目。
pub(crate) fn unlink_issue_link_on(
    connection: &Connection,
    input: UnlinkIssueLinkInput,
) -> Result<IssueDetailRecord, CommandError> {
    ensure_issue_in_project(connection, input.project_id, input.issue_id)?;
    let link = load_link_for_issue(connection, input.project_id, input.issue_id, input.link_id)?;
    with_savepoint(connection, "unlink_issue_link", || {
        connection.execute(
            "DELETE FROM issue_sync_outbox
             WHERE link_id = ?1 AND status IN ('pending', 'failed', 'paused_read_only')",
            params![link.id],
        )?;
        IssueLinkRepository::new(connection).delete_link(link.id)?;
        Ok(())
    })
    .map_err(issue_database_error)?;

    read_issue_detail(
        connection,
        &GetIssueDetailInput {
            project_id: input.project_id,
            issue_id: input.issue_id,
        },
    )
}

/// 将本地标题与正文写透到 `manual_push` 远端 Link，并检测远端水位冲突。
#[cfg(test)]
pub(crate) fn push_issue_text_to_remote_on(
    connection: &Connection,
    input: PushIssueTextToRemoteInput,
) -> Result<IssueLinkRecord, CommandError> {
    push_issue_text_to_remote_on_with_secrets(
        connection,
        input,
        &crate::secret_store::InMemorySecretStore::new(),
    )
}

pub(crate) fn push_issue_text_to_remote_on_with_secrets(
    connection: &Connection,
    input: PushIssueTextToRemoteInput,
    secret_store: &dyn SecretStore,
) -> Result<IssueLinkRecord, CommandError> {
    let issue = ensure_issue_in_project(connection, input.project_id, input.issue_id)?;
    let link = load_link_for_issue(connection, input.project_id, input.issue_id, input.link_id)?;
    if link.text_sync != "manual_push" {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Only manual_push links allow pushing local issue text to remote.",
        )
        .with_reason("issueLinkPushNotAllowed"));
    }
    if link.sync_status == "creating" {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Remote issue has not finished creating yet.",
        )
        .with_reason("issueLinkNotSyncedYet"));
    }
    let Ok(issue_ref) = link_issue_ref(&link) else {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "Remote issue has not finished creating yet.",
        )
        .with_reason("issueLinkNotSyncedYet"));
    };
    let port = resolve_tracker_port_for_link_with_secrets(connection, &link, secret_store)
        .map_err(map_forge_error)?;
    let remote = port.get_issue(&issue_ref).map_err(map_forge_error)?;
    let current_rev = (remote.updated_at > 0).then(|| remote.updated_at.to_string());

    if let Some(expected) = input
        .expected_rev
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !input.force_overwrite && current_rev.as_deref() != Some(expected) {
            return Err(CommandError::new(
                CommandErrorCode::IssueValidationFailed,
                "The remote issue was modified since it was last synced.",
            )
            .with_reason("issueLinkRevisionConflict"));
        }
    }

    let sanitized_body = sanitize_text(&issue.description);
    let body_to_push = match link.client_token.as_deref() {
        Some(tok) => append_client_token(&sanitized_body, tok),
        None => sanitized_body,
    };
    let updated = port
        .update_fields(
            &issue_ref,
            Some(&issue.title),
            Some(&body_to_push),
            current_rev.as_deref(),
        )
        .map_err(map_forge_error)?;
    let now_ms = current_epoch_millis()?;
    let new_rev = (updated.updated_at > 0).then(|| updated.updated_at.to_string());
    connection
        .execute(
            "UPDATE issue_links
             SET remote_revision = COALESCE(?1, remote_revision),
                 remote_updated_at = MAX(remote_updated_at, ?2),
                 synced_at = ?3, updated_at = ?3
             WHERE id = ?4",
            params![new_rev, updated.updated_at, now_ms, link.id],
        )
        .map_err(issue_database_error)?;

    let refreshed = load_link_for_issue(connection, input.project_id, input.issue_id, link.id)?;
    map_link_record(connection, refreshed)
}

/// 重置失败的 Outbox 任务为 `pending` 并立刻唤醒 Worker。
pub(crate) fn retry_issue_link_outbox_on(
    connection: &Connection,
    outbox_worker: &OutboxWorkerHandle,
    input: RetryIssueLinkOutboxInput,
) -> Result<IssueDetailRecord, CommandError> {
    ensure_issue_in_project(connection, input.project_id, input.issue_id)?;
    if let Some(lid) = input.link_id {
        let _ = load_link_for_issue(connection, input.project_id, input.issue_id, lid)?;
    }
    let now_ms = current_epoch_millis()?;
    IssueOutboxRepository::new(connection)
        .retry_failed_for_issue(input.issue_id, input.link_id, now_ms)
        .map_err(issue_database_error)?;
    outbox_worker.notify();
    read_issue_detail(
        connection,
        &GetIssueDetailInput {
            project_id: input.project_id,
            issue_id: input.issue_id,
        },
    )
}
