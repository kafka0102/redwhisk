use std::collections::{BTreeMap, HashMap};

use rusqlite::{params, Connection};

use crate::db::issue_link_repository::{IssueLinkRecord, IssueLinkRepository};
use crate::db::issue_outbox_repository::{IssueOutboxRepository, OutboxItemRecord};
use crate::types::errors::CommandError;

use super::github_issue_mirror::{ForgeIssueError, TrackerPort};
use super::outbox_ops::{execute_outbox_item, ItemOutcome};
use super::outbox_worker::OutboxDrainSummary;
use super::validation::issue_database_error;

pub(crate) fn drain_single_link<F, P>(
    conn: &Connection,
    link_id: i64,
    now_ms: i64,
    touched_issues: &mut Vec<(i64, bool)>,
    resolve_port: F,
) -> Result<OutboxDrainSummary, CommandError>
where
    F: Fn(&IssueLinkRecord) -> Result<P, ForgeIssueError>,
    P: TrackerPort,
{
    let link_repo = IssueLinkRepository::new(conn);
    let Some(mut link) = link_repo
        .find_by_id(link_id)
        .map_err(issue_database_error)?
    else {
        return Ok(OutboxDrainSummary::default());
    };
    if matches!(link.sync_status.as_str(), "kept_local" | "unlinked") {
        return Ok(OutboxDrainSummary::default());
    }

    let due_items = list_due_items_for_link(conn, link_id, now_ms)?;
    if due_items.is_empty() {
        return Ok(OutboxDrainSummary::default());
    }
    let mut summary = OutboxDrainSummary::default();
    let (items_to_run, coalesced_count) = coalesce_due_items(conn, due_items, now_ms)?;
    summary.coalesced += coalesced_count;

    if link.sync_status == "read_only" {
        let paused = IssueOutboxRepository::new(conn)
            .pause_read_only_for_link(link_id, now_ms)
            .map_err(issue_database_error)?;
        summary.paused_read_only += paused;
        return Ok(summary);
    }

    let outbox = IssueOutboxRepository::new(conn);
    for (idx, item) in items_to_run.into_iter().enumerate() {
        if idx > 0 {
            let Some(refreshed) = link_repo
                .find_by_id(link_id)
                .map_err(issue_database_error)?
            else {
                break;
            };
            link = refreshed;
            if matches!(link.sync_status.as_str(), "kept_local" | "unlinked") {
                break;
            }
            if link.sync_status == "read_only" {
                let paused = outbox
                    .pause_read_only_for_link(link_id, now_ms)
                    .map_err(issue_database_error)?;
                summary.paused_read_only += paused;
                touched_issues.push((link.issue_id, true));
                break;
            }
        }
        let Ok(port) = resolve_port(&link) else {
            continue;
        };
        outbox
            .mark_sending(item.id, now_ms)
            .map_err(issue_database_error)?;
        summary.processed += 1;
        match execute_outbox_item(conn, &link, &item, &port, now_ms)? {
            ItemOutcome::Sent => {
                summary.sent += 1;
                touched_issues.push((link.issue_id, false));
            }
            ItemOutcome::Failed => {
                summary.failed += 1;
                if item.op == "create_issue" {
                    break;
                }
            }
            ItemOutcome::Dead => {
                summary.dead += 1;
                if item.op == "create_issue" {
                    break;
                }
            }
            ItemOutcome::PausedReadOnly => {
                summary.paused_read_only += 1;
                touched_issues.push((link.issue_id, true));
                break;
            }
        }
    }
    Ok(summary)
}

fn coalesce_due_items(
    conn: &Connection,
    items: Vec<OutboxItemRecord>,
    now_ms: i64,
) -> Result<(Vec<OutboxItemRecord>, usize), CommandError> {
    let mut latest_for_key: HashMap<String, i64> = HashMap::new();
    for item in &items {
        if let Some(ref key) = item.coalesce_key {
            let entry = latest_for_key.entry(key.clone()).or_insert(item.id);
            if item.id > *entry {
                *entry = item.id;
            }
        }
    }
    let outbox = IssueOutboxRepository::new(conn);
    let mut kept = Vec::with_capacity(items.len());
    let mut coalesced = 0usize;
    for item in items {
        if let Some(ref key) = item.coalesce_key {
            if latest_for_key.get(key).copied() != Some(item.id) {
                outbox
                    .mark_sent(item.id, now_ms)
                    .map_err(issue_database_error)?;
                coalesced += 1;
                continue;
            }
        }
        kept.push(item);
    }
    Ok((kept, coalesced))
}

pub(crate) fn list_due_link_ids(conn: &Connection, now_ms: i64) -> Result<Vec<i64>, CommandError> {
    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT link_id FROM issue_sync_outbox
             WHERE (status = 'pending' OR status = 'failed') AND next_attempt_at <= ?1
             ORDER BY link_id ASC",
        )
        .map_err(issue_database_error)?;
    let rows = stmt
        .query_map(params![now_ms], |row| row.get::<_, i64>(0))
        .map_err(issue_database_error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(issue_database_error)
}

fn list_due_items_for_link(
    conn: &Connection,
    link_id: i64,
    now_ms: i64,
) -> Result<Vec<OutboxItemRecord>, CommandError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, issue_id, link_id, op, payload_json, idempotency_key, coalesce_key,
                    status, attempts, next_attempt_at, last_error, created_at, updated_at
             FROM issue_sync_outbox
             WHERE link_id = ?1 AND (status = 'pending' OR status = 'failed') AND next_attempt_at <= ?2
             ORDER BY next_attempt_at ASC, id ASC",
        )
        .map_err(issue_database_error)?;
    let rows = stmt
        .query_map(params![link_id, now_ms], |row| {
            Ok(OutboxItemRecord {
                id: row.get(0)?,
                issue_id: row.get(1)?,
                link_id: row.get(2)?,
                op: row.get(3)?,
                payload_json: row.get(4)?,
                idempotency_key: row.get(5)?,
                coalesce_key: row.get(6)?,
                status: row.get(7)?,
                attempts: row.get(8)?,
                next_attempt_at: row.get(9)?,
                last_error: row.get(10)?,
                created_at: row.get(11)?,
                updated_at: row.get(12)?,
            })
        })
        .map_err(issue_database_error)?;
    let mut dedup: BTreeMap<i64, OutboxItemRecord> = BTreeMap::new();
    for item in rows
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(issue_database_error)?
    {
        dedup.insert(item.id, item);
    }
    Ok(dedup.into_values().collect())
}
