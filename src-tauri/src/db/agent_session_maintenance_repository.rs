use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};

use super::agent_session_repository::{AgentSessionRepository, PrunedSessionDiskTarget};
use super::event_repository::EventRepository;
use super::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::types::session_event::SessionEventType;

pub const SOFT_DELETE_GC_TTL_MS: i64 = 30 * 24 * 60 * 60 * 1000;
pub const SOFT_DELETE_GC_BATCH_SIZE: usize = 100;
pub const SOFT_DELETE_GC_STARTUP_MAX_ROWS: usize = 500;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrphanRunningSessionTarget {
    pub session_id: i64,
    pub project_id: i64,
    pub provider_session_id: Option<String>,
    pub log_path: String,
}

struct RunningSessionCandidate {
    session_id: i64,
    project_id: i64,
    issue_id: Option<i64>,
    provider_session_id: Option<String>,
    log_path: String,
}

pub struct AgentSessionMaintenanceRepository<'connection> {
    connection: &'connection Connection,
}

impl<'connection> AgentSessionMaintenanceRepository<'connection> {
    pub fn new(connection: &'connection Connection) -> Self {
        Self { connection }
    }

    pub fn prune_completed_over_limit(
        &self,
        project_id: i64,
        keep_completed_count: usize,
        deleted_at: i64,
    ) -> rusqlite::Result<Vec<PrunedSessionDiskTarget>> {
        AgentSessionRepository::new(self.connection).prune_completed_over_limit(
            project_id,
            keep_completed_count,
            deleted_at,
        )
    }

    pub fn prune_broken_structured_standalone_sessions(
        &self,
        project_id: i64,
        deleted_at: i64,
    ) -> rusqlite::Result<Vec<PrunedSessionDiskTarget>> {
        AgentSessionRepository::new(self.connection)
            .prune_broken_structured_standalone_sessions(project_id, deleted_at)
    }

    pub fn soft_delete_in_transaction(
        transaction: &Transaction<'_>,
        session_id: i64,
        deleted_at: i64,
    ) -> rusqlite::Result<bool> {
        AgentSessionRepository::soft_delete_in_transaction(transaction, session_id, deleted_at)
    }

    pub fn find_runtime_log_path_for_cleanup(
        &self,
        session_id: i64,
    ) -> rusqlite::Result<Option<String>> {
        self.connection
            .query_row(
                "SELECT runtime_log_path FROM agent_sessions WHERE id = ?1",
                params![session_id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()
            .map(|opt| opt.flatten())
    }

    pub fn list_runtime_cleanup_candidates_for_projects(
        &self,
        project_ids: &[i64],
        session_ids: &[i64],
    ) -> rusqlite::Result<Vec<i64>> {
        if project_ids.is_empty() || session_ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut by_id: std::collections::HashMap<i64, (i64, String, i64)> =
            std::collections::HashMap::with_capacity(session_ids.len());
        for chunk in session_ids.chunks(500) {
            let placeholders = vec!["?"; chunk.len()].join(", ");
            let sql = format!(
                "SELECT id, project_id, status, del FROM agent_sessions WHERE id IN ({placeholders})"
            );
            let mut statement = self.connection.prepare(&sql)?;
            let rows = statement.query_map(rusqlite::params_from_iter(chunk.iter()), |row| {
                Ok((row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?)))
            })?;
            for entry in rows {
                let (id, meta) = entry?;
                by_id.insert(id, meta);
            }
        }
        let mut cleanup_ids = Vec::new();
        for session_id in session_ids {
            match by_id.get(session_id) {
                Some((row_project_id, status, del))
                    if project_ids.contains(row_project_id)
                        && (*del != 0 || status != "running") =>
                {
                    cleanup_ids.push(*session_id);
                }
                None => cleanup_ids.push(*session_id),
                _ => {}
            }
        }
        Ok(cleanup_ids)
    }

    pub fn stop_running_sessions_for_project_in_transaction(
        transaction: &Transaction<'_>,
        project_id: i64,
        stopped_at: i64,
    ) -> rusqlite::Result<usize> {
        transaction.execute(
            "UPDATE agent_sessions
             SET status = 'stopped',
                 is_turn_running = 0,
                 turn_started_at = NULL,
                 turn_ended_at = NULL,
                 closed_at = COALESCE(closed_at, ?2),
                 last_active_at = MAX(last_active_at + 1, ?2)
             WHERE project_id = ?1 AND del = 0 AND status = 'running'",
            params![project_id, stopped_at],
        )
    }

    pub fn reconcile_orphan_running_sessions_globally(
        &self,
        active_session_ids: &HashSet<i64>,
        now_ms: i64,
    ) -> rusqlite::Result<Vec<OrphanRunningSessionTarget>> {
        self.reconcile_orphan_running_sessions_globally_with(
            |session_id| active_session_ids.contains(&session_id),
            now_ms,
        )
    }

    /// Converges all non-deleted `running` sessions (including removed projects)
    /// that are no longer active in memory to `stopped` in a single transaction.
    pub fn reconcile_orphan_running_sessions_globally_with<F>(
        &self,
        is_active: F,
        now_ms: i64,
    ) -> rusqlite::Result<Vec<OrphanRunningSessionTarget>>
    where
        F: Fn(i64) -> bool,
    {
        let candidates = {
            let mut statement = self.connection.prepare(
                "SELECT id, project_id, issue_id, provider_session_id, log_path
                 FROM agent_sessions
                 WHERE del = 0 AND status = 'running'
                 ORDER BY last_active_at DESC, started_at DESC, id DESC",
            )?;
            let rows = statement
                .query_map([], |row| {
                    Ok(RunningSessionCandidate {
                        session_id: row.get(0)?,
                        project_id: row.get(1)?,
                        issue_id: row.get(2)?,
                        provider_session_id: row.get(3)?,
                        log_path: row.get(4)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };

        let orphans: Vec<RunningSessionCandidate> = candidates
            .into_iter()
            .filter(|candidate| !is_active(candidate.session_id))
            .collect();
        if orphans.is_empty() {
            return Ok(Vec::new());
        }

        let transaction = self.connection.unchecked_transaction()?;
        let mut reconciled = Vec::with_capacity(orphans.len());
        for session in orphans {
            let changed = transaction.execute(
                "UPDATE agent_sessions
                 SET status = 'stopped',
                     is_turn_running = 0,
                     turn_started_at = NULL,
                     turn_ended_at = NULL,
                     closed_at = COALESCE(closed_at, ?1),
                     last_active_at = MAX(last_active_at + 1, ?1)
                 WHERE id = ?2 AND del = 0 AND status = 'running'",
                params![now_ms, session.session_id],
            )?;
            if changed == 0 {
                continue;
            }
            let payload = json!({
                "sessionId": session.session_id,
                "issueId": session.issue_id,
                "status": "stopped",
                "exitCode": Value::Null,
                "reason": "app_restarted_no_active_pty",
                "logPath": session.log_path,
            })
            .to_string();
            EventRepository::insert_session_event_in_transaction(
                &transaction,
                session.session_id,
                SessionEventType::SessionExited,
                &payload,
                now_ms,
            )?;
            reconciled.push(OrphanRunningSessionTarget {
                session_id: session.session_id,
                project_id: session.project_id,
                provider_session_id: session.provider_session_id,
                log_path: session.log_path,
            });
        }
        transaction.commit()?;
        Ok(reconciled)
    }

    /// Physically deletes up to `batch_size` expired soft-deleted sessions while
    /// preserving per-project `MAX(number)` sentinels, latest history/worktree
    /// sessions for live issues, audit-table references, and worktree refcounts.
    pub fn purge_expired_soft_deleted_sessions_batch(
        &self,
        now_ms: i64,
        ttl_ms: i64,
        batch_size: usize,
    ) -> rusqlite::Result<Vec<PrunedSessionDiskTarget>> {
        if batch_size == 0 {
            return Ok(Vec::new());
        }
        let cutoff_ms = now_ms.saturating_sub(ttl_ms);
        let transaction = self.connection.unchecked_transaction()?;
        let targets = {
            let mut statement = transaction.prepare(
                "SELECT s.id, s.log_path, s.runtime_log_path
                 FROM agent_sessions AS s
                 WHERE s.del = 1
                   AND COALESCE(s.deleted_at, s.last_active_at) < ?1
                   AND s.id != (
                     SELECT max_row.id
                     FROM agent_sessions AS max_row
                     WHERE max_row.project_id = s.project_id
                     ORDER BY max_row.number DESC, max_row.id DESC
                     LIMIT 1
                   )
                   AND NOT (
                     s.issue_id IS NOT NULL
                     AND EXISTS (
                       SELECT 1 FROM issues AS i
                       WHERE i.id = s.issue_id AND i.del = 0
                     )
                     AND (
                       s.id = (
                         SELECT latest.id
                         FROM agent_sessions AS latest
                         WHERE latest.issue_id = s.issue_id
                         ORDER BY latest.id DESC
                         LIMIT 1
                       )
                       OR (
                         s.workspace_mode = 'worktree'
                         AND s.id = (
                           SELECT latest_wt.id
                           FROM agent_sessions AS latest_wt
                           WHERE latest_wt.issue_id = s.issue_id
                             AND latest_wt.workspace_mode = 'worktree'
                           ORDER BY latest_wt.id DESC
                           LIMIT 1
                         )
                       )
                     )
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM completion_attempts AS ca
                     WHERE ca.session_id = s.id
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM issue_comments AS ic
                     WHERE ic.linked_session_id = s.id
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM workflow_run_node_telemetry AS wt
                     WHERE wt.session_id = s.id
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM retro_reports AS rr
                     WHERE rr.deep_dive_session_id = s.id
                   )
                 ORDER BY COALESCE(s.deleted_at, s.last_active_at) ASC, s.id ASC
                 LIMIT ?2",
            )?;
            let rows = statement
                .query_map(
                    params![cutoff_ms, i64::try_from(batch_size).unwrap_or(i64::MAX)],
                    pruned_session_disk_target_from_row,
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        if targets.is_empty() {
            return Ok(Vec::new());
        }

        let mut deleted = Vec::with_capacity(targets.len());
        for target in targets {
            WorktreeRefcountRepository::release_lease_for_session_in_transaction(
                &transaction,
                target.session_id,
                now_ms,
            )?;
            let changed = transaction.execute(
                "DELETE FROM agent_sessions WHERE id = ?1 AND del = 1",
                params![target.session_id],
            )?;
            if changed > 0 {
                deleted.push(target);
            }
        }
        transaction.commit()?;
        Ok(deleted)
    }

    pub fn purge_expired_soft_deleted_sessions_capped(
        &self,
        now_ms: i64,
        ttl_ms: i64,
        batch_size: usize,
        max_rows: usize,
    ) -> rusqlite::Result<Vec<PrunedSessionDiskTarget>> {
        if batch_size == 0 || max_rows == 0 {
            return Ok(Vec::new());
        }
        let mut all_deleted = Vec::new();
        while all_deleted.len() < max_rows {
            let remaining = max_rows - all_deleted.len();
            let request = remaining.min(batch_size);
            let batch = self.purge_expired_soft_deleted_sessions_batch(now_ms, ttl_ms, request)?;
            let batch_len = batch.len();
            all_deleted.extend(batch);
            if batch_len < request {
                break;
            }
        }
        Ok(all_deleted)
    }
}

fn pruned_session_disk_target_from_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<PrunedSessionDiskTarget> {
    Ok(PrunedSessionDiskTarget {
        session_id: row.get(0)?,
        log_path: row.get(1)?,
        runtime_log_path: row.get(2)?,
    })
}

#[cfg(test)]
#[path = "agent_session_maintenance_repository_tests.rs"]
mod tests;
