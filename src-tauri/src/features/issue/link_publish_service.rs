use rusqlite::{params, Connection, OptionalExtension};

use crate::db::agent_team_repository_helpers::with_savepoint;
use crate::db::issue_outbox_repository::{IssueOutboxRepository, NewOutboxItem};
use crate::features::workflow::engine::sanitize::sanitize_text;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::issue_detail::{
    IssueLinkRecord, PreviewPublishIssueInput, PreviewPublishIssueResponse,
    ProjectIssueSourceSummary, PublishIssueToRemoteInput,
};

use super::detail_read::map_link_record;
use super::link_service_helpers::{
    ensure_issue_in_project, generate_client_token, load_link_for_issue, load_source_in_project,
};
use super::outbox_worker::OutboxWorkerHandle;
use super::time::current_epoch_millis;
use super::validation::issue_database_error;

/// 生成推送本地 Issue 到远端前的脱敏预览。
pub(crate) fn preview_publish_issue_to_remote_on(
    connection: &Connection,
    input: PreviewPublishIssueInput,
) -> Result<PreviewPublishIssueResponse, CommandError> {
    let issue = ensure_issue_in_project(connection, input.project_id, input.issue_id)?;
    let source = load_source_in_project(connection, input.project_id, input.source_id)?;
    let labels = load_issue_label_names(connection, input.issue_id)?;
    let assignees = if source.tracker_kind == "multica" {
        Vec::new()
    } else {
        let default_login: Option<String> = connection
            .query_row(
                "SELECT login FROM project_forge_connections WHERE project_id = ?1",
                params![input.project_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(issue_database_error)?
            .flatten();
        default_login
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .into_iter()
            .collect()
    };
    let attachment_count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM issue_attachments WHERE issue_id = ?1",
            params![input.issue_id],
            |row| row.get(0),
        )
        .map_err(issue_database_error)?;
    let attachments_note = (attachment_count > 0).then(|| {
        format!(
            "Local attachments ({attachment_count}) are kept locally and not uploaded automatically."
        )
    });
    Ok(PreviewPublishIssueResponse {
        title: issue.title,
        body: sanitize_text(&issue.description),
        labels,
        assignees,
        attachments_note,
        target_source: source,
    })
}

/// 将本地 Issue 占位落库为 `creating` 并入队异步创建远端单。
pub(crate) fn publish_issue_to_remote_on(
    connection: &Connection,
    outbox_worker: &OutboxWorkerHandle,
    input: PublishIssueToRemoteInput,
) -> Result<IssueLinkRecord, CommandError> {
    ensure_issue_in_project(connection, input.project_id, input.issue_id)?;
    let source = load_source_in_project(connection, input.project_id, input.source_id)?;
    ensure_no_scope_link(connection, input.issue_id, &source)?;

    let now_ms = current_epoch_millis()?;
    let client_token = generate_client_token();
    let sanitized_body = sanitize_text(&input.body);
    let body_with_token = append_client_token(&sanitized_body, &client_token);
    let assignees_json =
        serde_json::to_string(&input.assignees).unwrap_or_else(|_| "[]".to_string());
    let labels_json = serde_json::to_string(&input.labels).unwrap_or_else(|_| "[]".to_string());
    let creating_key = format!("creating:{}", &client_token[..client_token.len().min(12)]);

    let link_id = with_savepoint(connection, "publish_issue_to_remote", || {
        connection.execute(
            "INSERT INTO issue_links (
                issue_id, project_id, tracker_kind, tracker_instance, scope,
                external_id, external_number, external_key, external_url, role,
                remote_assignees_json, remote_labels_json, text_sync, progress_mode,
                sync_status, client_token, remote_updated_at, synced_at, created_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                '', NULL, ?6, '', 'published',
                ?7, ?8, 'manual_push', ?9,
                'creating', ?10, 0, ?11, ?11, ?11
             )",
            params![
                input.issue_id,
                input.project_id,
                source.tracker_kind,
                source.tracker_instance.to_ascii_lowercase(),
                source.scope,
                creating_key,
                assignees_json,
                labels_json,
                source.default_progress_mode,
                client_token,
                now_ms,
            ],
        )?;
        let lid = connection.last_insert_rowid();
        let outbox = IssueOutboxRepository::new(connection);
        let create_payload = serde_json::json!({
            "title": input.title,
            "body": body_with_token,
            "labels": input.labels,
            "assignees": input.assignees,
            "clientToken": client_token,
        })
        .to_string();
        outbox.enqueue_idempotent(&NewOutboxItem {
            issue_id: input.issue_id,
            link_id: lid,
            op: "create_issue",
            payload_json: &create_payload,
            idempotency_key: &format!("create_issue:{lid}"),
            coalesce_key: None,
            next_attempt_at: now_ms,
            now: now_ms,
        })?;
        if input.backfill_progress_card {
            enqueue_latest_progress_card(connection, &outbox, input.issue_id, lid, now_ms)?;
        }
        Ok(lid)
    })
    .map_err(issue_database_error)?;

    outbox_worker.notify();
    let link = load_link_for_issue(connection, input.project_id, input.issue_id, link_id)?;
    map_link_record(connection, link)
}

pub(super) fn append_client_token(body: &str, token: &str) -> String {
    let marker = format!("<!-- redwhisk:client_token={token} -->");
    if body.contains(&format!("redwhisk:client_token={token}")) {
        body.to_string()
    } else if body.trim().is_empty() {
        marker
    } else {
        format!("{body}\n\n{marker}")
    }
}

pub(super) fn ensure_no_scope_link(
    connection: &Connection,
    issue_id: i64,
    source: &ProjectIssueSourceSummary,
) -> Result<(), CommandError> {
    let exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM issue_links WHERE issue_id = ?1 AND tracker_kind = ?2 AND tracker_instance = ?3 AND scope = ?4)",
            params![issue_id, source.tracker_kind, source.tracker_instance.to_ascii_lowercase(), source.scope],
            |r| Ok(r.get::<_, i64>(0)? != 0),
        )
        .map_err(issue_database_error)?;
    if exists {
        return Err(CommandError::new(
            CommandErrorCode::IssueValidationFailed,
            "This Issue is already linked to the selected tracker scope.",
        )
        .with_reason("issueLinkAlreadyExists"));
    }
    Ok(())
}

fn load_issue_label_names(
    connection: &Connection,
    issue_id: i64,
) -> Result<Vec<String>, CommandError> {
    let raw_ids: String = connection
        .query_row(
            "SELECT label_ids FROM issues WHERE id = ?1",
            params![issue_id],
            |r| r.get(0),
        )
        .map_err(issue_database_error)?;
    let label_ids: Vec<i64> = serde_json::from_str(&raw_ids).unwrap_or_default();
    if label_ids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; label_ids.len()].join(", ");
    let sql = format!(
        "SELECT name FROM project_labels WHERE id IN ({placeholders}) AND del = 0 ORDER BY id ASC"
    );
    let mut stmt = connection.prepare(&sql).map_err(issue_database_error)?;
    let names = stmt
        .query_map(rusqlite::params_from_iter(label_ids.iter()), |r| r.get(0))
        .map_err(issue_database_error)?
        .collect::<Result<Vec<String>, _>>()
        .map_err(issue_database_error)?;
    Ok(names)
}

fn enqueue_latest_progress_card(
    connection: &Connection,
    outbox: &IssueOutboxRepository<'_>,
    issue_id: i64,
    link_id: i64,
    now_ms: i64,
) -> rusqlite::Result<()> {
    let latest: Option<(i64, String)> = connection
        .query_row(
            "SELECT id, body FROM issue_comments WHERE issue_id = ?1 AND kind = 'progress' ORDER BY id DESC LIMIT 1",
            params![issue_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((comment_id, body)) = latest {
        let payload = serde_json::json!({ "commentId": comment_id, "body": body }).to_string();
        outbox.enqueue_idempotent(&NewOutboxItem {
            issue_id,
            link_id,
            op: "post_comment",
            payload_json: &payload,
            idempotency_key: &format!("backfill_progress:{link_id}:{comment_id}"),
            coalesce_key: None,
            next_attempt_at: now_ms,
            now: now_ms,
        })?;
    }
    Ok(())
}
