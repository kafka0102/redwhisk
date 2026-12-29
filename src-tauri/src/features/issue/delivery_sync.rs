use rusqlite::{params, Connection};
use tauri::AppHandle;

use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::{open_initialized, DatabaseConfig};
use crate::db::event_repository::EventRepository;
use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::{IssueOutboxRepository, NewOutboxItem};
use crate::features::workflow::engine::sanitize::sanitize_text;
use crate::local_data_path::redwhisk_data_dir;
use crate::types::errors::CommandError;
use crate::types::issue_action::{IssueActionActor, IssueActionType};

use super::completion_comment::{
    emit_issue_timeline_changed, extract_tagged_comment_body, is_eligible_turn_source,
    resolve_completion_comment_body,
};
use super::outbox_worker::OutboxWorkerHandle;
use super::progress_card::delivery_marker;
use super::time::current_epoch_millis;
use super::validation::issue_database_error;

/// 单会话 `TurnCompleted` 同步：归属 `workflow_run_nodes` 时严格跳过去重。
pub(crate) fn sync_session_turn_completed_progress(
    conn: &Connection,
    session_id: i64,
    turn_source: &str,
    turn_id: &str,
) -> Result<Option<i64>, CommandError> {
    let belongs_to_workflow: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM workflow_run_nodes WHERE session_id = ?1)",
            params![session_id],
            |row| row.get::<_, i64>(0),
        )
        .map(|v| v != 0)
        .map_err(issue_database_error)?;
    if belongs_to_workflow {
        return Ok(None);
    }

    let session_repo = AgentSessionRepository::new(conn);
    let Some(session) = session_repo
        .find_by_id(session_id)
        .map_err(issue_database_error)?
    else {
        return Ok(None);
    };
    let Some(issue_id) = session_repo
        .find_active_issue_id_by_session_id(session_id)
        .map_err(issue_database_error)?
    else {
        return Ok(None);
    };
    let assistant_texts =
        crate::features::agent_session::read_assistant_texts_for_turn(&session.log_path, turn_id);
    let raw_body = match extract_tagged_comment_body(&assistant_texts) {
        Some(tagged) => tagged,
        None if is_eligible_turn_source(turn_source) => {
            resolve_completion_comment_body(&assistant_texts)
        }
        None => return Ok(None),
    };

    let marker = delivery_marker(session_id, turn_id);
    let full_body = format!("{}\n\n{marker}", sanitize_text(&raw_body).trim());
    let name_snapshot = AgentProfileRepository::new(conn)
        .find_profile_by_id(session.agent_profile_id)
        .map_err(issue_database_error)?
        .map(|p| p.name)
        .unwrap_or_default();
    let now_ms = current_epoch_millis()?;

    let tx =
        crate::db::transaction::begin_immediate_transaction(conn).map_err(issue_database_error)?;
    let inserted = tx
        .execute(
            "INSERT INTO issue_comments (
                issue_id, body, kind, linked_session_id, linked_turn_id, created_at, updated_at
             ) VALUES (?1, ?2, 'delivery', ?3, ?4, ?5, ?5)
             ON CONFLICT(linked_session_id, linked_turn_id) DO NOTHING",
            params![issue_id, full_body, session_id, turn_id, now_ms],
        )
        .map_err(issue_database_error)?;
    if inserted == 0 {
        return Ok(None);
    }
    let comment_id = tx.last_insert_rowid();
    let action_payload = serde_json::json!({
        "commentId": comment_id,
        "kind": "delivery",
        "linkedSessionId": session_id,
        "linkedTurnId": turn_id,
    })
    .to_string();
    EventRepository::insert_issue_action_in_transaction(
        &tx,
        issue_id,
        IssueActionType::IssueCommentAdded,
        &action_payload,
        now_ms,
        IssueActionActor::Agent {
            profile_id: session.agent_profile_id,
            name_snapshot,
        },
    )
    .map_err(issue_database_error)?;

    let outbox = IssueOutboxRepository::new(&tx);
    let payload_json = serde_json::json!({
        "commentId": comment_id,
        "body": full_body,
    })
    .to_string();
    let idem = format!("delivery:{session_id}:{turn_id}");
    for link in IssueLinkRepository::new(&tx)
        .list_for_issue(issue_id)
        .map_err(issue_database_error)?
    {
        if matches!(link.sync_status.as_str(), "kept_local" | "unlinked")
            || link.progress_mode == "off"
        {
            continue;
        }
        outbox
            .enqueue_idempotent(&NewOutboxItem {
                issue_id,
                link_id: link.id,
                op: "post_comment",
                payload_json: &payload_json,
                idempotency_key: &idem,
                coalesce_key: None,
                next_attempt_at: now_ms,
                now: now_ms,
            })
            .map_err(issue_database_error)?;
    }
    tx.commit().map_err(issue_database_error)?;
    Ok(Some(issue_id))
}

pub(crate) fn handle_turn_completed_for_outbox(
    app_handle: &AppHandle,
    outbox_worker: &OutboxWorkerHandle,
    session_id: i64,
    turn_id: Option<String>,
) {
    let Ok(data_dir) = redwhisk_data_dir(app_handle) else {
        return;
    };
    let Ok(db) = open_initialized(&DatabaseConfig::new(&data_dir)) else {
        return;
    };
    let (turn_source, resolved_turn_id) =
        match AgentSessionRepository::new(&db.connection).find_current_turn(session_id) {
            Ok((src, tid)) => (src.unwrap_or_default(), turn_id.or(tid)),
            Err(_) => (String::new(), turn_id),
        };
    let Some(tid) = resolved_turn_id.filter(|t| !t.trim().is_empty()) else {
        return;
    };
    if let Ok(Some(issue_id)) =
        sync_session_turn_completed_progress(&db.connection, session_id, &turn_source, &tid)
    {
        emit_issue_timeline_changed(app_handle, Some(issue_id), Some(session_id));
        outbox_worker.notify();
    }
}
