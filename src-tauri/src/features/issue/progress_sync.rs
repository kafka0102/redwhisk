use rusqlite::{params, Connection, OptionalExtension, Transaction};

use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::event_repository::EventRepository;
use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_outbox_repository::{IssueOutboxRepository, NewOutboxItem};
use crate::db::workflow_run_repository::WorkflowRunRepository;
use crate::features::workflow::engine::sanitize::sanitize_text;
use crate::types::errors::CommandError;
use crate::types::issue_action::{IssueActionActor, IssueActionType};
use crate::types::workflow::WorkflowReportMode;
use crate::types::workflow_run::{WorkflowRunDetail, WorkflowRunEventRecord, WorkflowRunEventType};

use super::progress_card::{render_workflow_progress_card, DEFAULT_PROGRESS_CARD_MAX_CHARS};
use super::time::current_epoch_millis;
use super::validation::issue_database_error;

/// 同步工作流 Run 事件到本地 `issue_comments(kind='progress')` 与 `issue_sync_outbox`。
pub(crate) fn sync_workflow_progress_in_connection(
    conn: &Connection,
    run_id: i64,
    events: &[WorkflowRunEventRecord],
) -> Result<Option<i64>, CommandError> {
    if events.is_empty() {
        return Ok(None);
    }
    let now_ms = current_epoch_millis()?;
    let tx =
        crate::db::transaction::begin_immediate_transaction(conn).map_err(issue_database_error)?;
    let issue_id = sync_workflow_progress_in_transaction(&tx, run_id, events, now_ms)?;
    tx.commit().map_err(issue_database_error)?;
    Ok(issue_id)
}

pub(crate) fn sync_workflow_progress_in_transaction(
    tx: &Transaction<'_>,
    run_id: i64,
    events: &[WorkflowRunEventRecord],
    now_ms: i64,
) -> Result<Option<i64>, CommandError> {
    if events.is_empty() {
        return Ok(None);
    }
    let Some(detail) = WorkflowRunRepository::new(tx)
        .get_run_detail(run_id)
        .map_err(issue_database_error)?
    else {
        return Ok(None);
    };
    let issue_id = detail.run.issue_id;
    let existing: Option<(i64, String)> = tx
        .query_row(
            "SELECT id, body FROM issue_comments
             WHERE issue_id = ?1 AND run_id = ?2 AND kind = 'progress'
             ORDER BY id ASC LIMIT 1",
            params![issue_id, run_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(issue_database_error)?;

    let (comment_id, is_first, version, card_body) = match existing {
        Some((cid, prev_body)) => {
            let next_v = parse_card_version(&prev_body).unwrap_or(1) + 1;
            let body =
                render_workflow_progress_card(&detail, next_v, DEFAULT_PROGRESS_CARD_MAX_CHARS);
            tx.execute(
                "UPDATE issue_comments SET body = ?1, updated_at = ?2 WHERE id = ?3",
                params![body, now_ms, cid],
            )
            .map_err(issue_database_error)?;
            (cid, false, next_v, body)
        }
        None => {
            let body = render_workflow_progress_card(&detail, 1, DEFAULT_PROGRESS_CARD_MAX_CHARS);
            tx.execute(
                "INSERT INTO issue_comments (issue_id, body, kind, run_id, created_at, updated_at)
                 VALUES (?1, ?2, 'progress', ?3, ?4, ?4)",
                params![issue_id, body, run_id, now_ms],
            )
            .map_err(issue_database_error)?;
            let cid = tx.last_insert_rowid();
            let payload_json = serde_json::json!({
                "commentId": cid,
                "kind": "progress",
                "runId": run_id,
            })
            .to_string();
            insert_comment_action(
                tx,
                issue_id,
                &payload_json,
                now_ms,
                resolve_run_actor(tx, &detail),
            )?;
            (cid, true, 1, body)
        }
    };

    let links = IssueLinkRepository::new(tx)
        .list_for_issue(issue_id)
        .map_err(issue_database_error)?;
    let outbox = IssueOutboxRepository::new(tx);
    let latest_seq = events.last().map(|e| e.seq).unwrap_or(version);
    let card_payload = serde_json::json!({
        "commentId": comment_id,
        "body": card_body,
    })
    .to_string();

    for link in links {
        if matches!(link.sync_status.as_str(), "kept_local" | "unlinked") {
            continue;
        }
        let effective_mode = match link.progress_mode.as_str() {
            "card" | "card_plus_milestones"
                if !parse_can_edit_comment(&link.capabilities_snapshot) =>
            {
                "append"
            }
            other => other,
        };
        match effective_mode {
            "off" => {}
            "card" | "card_plus_milestones" => {
                let op = if is_first {
                    "post_comment"
                } else {
                    "edit_comment"
                };
                let coalesce = format!("progress_card:{run_id}");
                let idem = format!("progress_card:{run_id}:v{version}");
                outbox
                    .enqueue_idempotent(&NewOutboxItem {
                        issue_id,
                        link_id: link.id,
                        op,
                        payload_json: &card_payload,
                        idempotency_key: &idem,
                        coalesce_key: Some(&coalesce),
                        next_attempt_at: now_ms,
                        now: now_ms,
                    })
                    .map_err(issue_database_error)?;
                if link.progress_mode == "card_plus_milestones" {
                    enqueue_milestones(&outbox, &detail, link.id, events, now_ms)?;
                }
            }
            "append" => {
                if has_append_worthy_event(events) {
                    let coalesce = format!("progress_append:{run_id}");
                    let idem = format!("progress_append:{run_id}:seq{latest_seq}");
                    outbox
                        .enqueue_idempotent(&NewOutboxItem {
                            issue_id,
                            link_id: link.id,
                            op: "post_comment",
                            payload_json: &card_payload,
                            idempotency_key: &idem,
                            coalesce_key: Some(&coalesce),
                            next_attempt_at: now_ms,
                            now: now_ms,
                        })
                        .map_err(issue_database_error)?;
                }
            }
            _ => {}
        }
    }

    Ok(Some(issue_id))
}

fn enqueue_milestones(
    outbox: &IssueOutboxRepository<'_>,
    detail: &WorkflowRunDetail,
    link_id: i64,
    events: &[WorkflowRunEventRecord],
    now_ms: i64,
) -> Result<(), CommandError> {
    let run_id = detail.run.id;
    for ev in events {
        let is_comment_node_done = ev.event_type == WorkflowRunEventType::NodeSucceeded
            && ev.node_id.as_deref().is_some_and(|nid| {
                detail
                    .nodes
                    .iter()
                    .any(|n| n.node_id == nid && n.report_mode == WorkflowReportMode::Comment)
            });
        let is_milestone_ev = matches!(
            ev.event_type,
            WorkflowRunEventType::GateWaiting
                | WorkflowRunEventType::GateDecided
                | WorkflowRunEventType::Rework
                | WorkflowRunEventType::NodeFailed
                | WorkflowRunEventType::RunFinished
        );
        if !is_comment_node_done && !is_milestone_ev {
            continue;
        }
        let body = format_milestone_body(detail, ev);
        let payload = serde_json::json!({ "body": body }).to_string();
        let idem = format!(
            "milestone:{run_id}:{}:{}",
            ev.seq,
            ev.event_type.as_db_str()
        );
        outbox
            .enqueue_idempotent(&NewOutboxItem {
                issue_id: detail.run.issue_id,
                link_id,
                op: "post_comment",
                payload_json: &payload,
                idempotency_key: &idem,
                coalesce_key: None,
                next_attempt_at: now_ms,
                now: now_ms,
            })
            .map_err(issue_database_error)?;
    }
    Ok(())
}

fn format_milestone_body(detail: &WorkflowRunDetail, ev: &WorkflowRunEventRecord) -> String {
    let marker = format!(
        "<!-- redwhisk:progress run={} milestone={} -->",
        detail.run.id, ev.seq
    );
    let node_name = ev
        .node_id
        .as_deref()
        .and_then(|nid| detail.nodes.iter().find(|n| n.node_id == nid))
        .map(|n| n.name.as_str())
        .unwrap_or("workflow");
    let detail_text = ev
        .payload
        .get("summary")
        .or_else(|| ev.payload.get("reason"))
        .or_else(|| ev.payload.get("waitingReason"))
        .or_else(|| ev.payload.get("status"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let clean = sanitize_text(&format!(
        "[{}] {}: {detail_text}",
        ev.event_type.as_db_str(),
        node_name
    ));
    format!("{marker}\n{}", clean.trim())
}

fn parse_can_edit_comment(capabilities_snapshot: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(capabilities_snapshot)
        .ok()
        .and_then(|v| v.get("canEditComment").and_then(|b| b.as_bool()))
        .unwrap_or(true)
}

fn has_append_worthy_event(events: &[WorkflowRunEventRecord]) -> bool {
    events.iter().any(|ev| {
        matches!(
            ev.event_type,
            WorkflowRunEventType::RunStarted
                | WorkflowRunEventType::NodeSucceeded
                | WorkflowRunEventType::NodeFailed
                | WorkflowRunEventType::NodeSkipped
                | WorkflowRunEventType::GateWaiting
                | WorkflowRunEventType::GateDecided
                | WorkflowRunEventType::Rework
                | WorkflowRunEventType::RunFinished
        )
    })
}

fn parse_card_version(body: &str) -> Option<i64> {
    let marker_start = body.find("<!-- redwhisk:progress ")?;
    let rest = &body[marker_start..];
    let marker_end = rest.find("-->")?;
    rest[..marker_end]
        .split_whitespace()
        .find_map(|tok| tok.strip_prefix("v=").and_then(|v| v.parse::<i64>().ok()))
}

fn resolve_run_actor(conn: &Connection, detail: &WorkflowRunDetail) -> Option<IssueActionActor> {
    let session_id = detail
        .run
        .anchor_session_id
        .or_else(|| detail.nodes.iter().find_map(|n| n.session_id));
    if let Some(sid) = session_id {
        if let Ok(Some(session)) = AgentSessionRepository::new(conn).find_by_id(sid) {
            if let Ok(Some(profile)) =
                AgentProfileRepository::new(conn).find_profile_by_id(session.agent_profile_id)
            {
                return Some(IssueActionActor::Agent {
                    profile_id: profile.id,
                    name_snapshot: profile.name,
                });
            }
        }
    }
    conn.query_row(
        "SELECT id FROM user_profiles ORDER BY id ASC LIMIT 1",
        [],
        |row| row.get::<_, i64>(0),
    )
    .optional()
    .ok()
    .flatten()
    .map(|profile_id| IssueActionActor::User { profile_id })
}

fn insert_comment_action(
    tx: &Transaction<'_>,
    issue_id: i64,
    payload_json: &str,
    created_at: i64,
    actor: Option<IssueActionActor>,
) -> Result<(), CommandError> {
    if let Some(actor) = actor {
        EventRepository::insert_issue_action_in_transaction(
            tx,
            issue_id,
            IssueActionType::IssueCommentAdded,
            payload_json,
            created_at,
            actor,
        )
        .map(|_| ())
        .map_err(issue_database_error)
    } else {
        tx.execute(
            "INSERT INTO issue_actions (
                issue_id, action_type, payload_json, created_at, actor_kind, actor_agent_name_snapshot
             ) VALUES (?1, ?2, ?3, ?4, 'agent', 'RedWhisk')",
            params![
                issue_id,
                IssueActionType::IssueCommentAdded.as_str(),
                payload_json,
                created_at,
            ],
        )
        .map(|_| ())
        .map_err(issue_database_error)
    }
}
