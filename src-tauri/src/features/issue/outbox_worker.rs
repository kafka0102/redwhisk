use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use rusqlite::Connection;
use tauri::{AppHandle, Emitter};

use crate::db::connection::{open_initialized, DatabaseConfig};
use crate::db::issue_link_repository::IssueLinkRecord;
use crate::db::issue_outbox_repository::IssueOutboxRepository;
use crate::secret_store::SecretStore;
use crate::types::errors::CommandError;

use super::completion_comment::emit_issue_timeline_changed;
use super::github_issue_mirror::{ForgeIssueError, TrackerPort};
use super::outbox_queue::{drain_single_link, list_due_link_ids};
use super::outbox_tracker::resolve_tracker_port_for_link_with_secrets;
use super::time::current_epoch_millis;
use super::validation::issue_database_error;

const MAX_WORKER_CONCURRENCY: usize = 2;
const POLL_INTERVAL: Duration = Duration::from_secs(10);
const STALE_SENDING_LEASE_MS: i64 = 5 * 60 * 1_000;
const ISSUE_DETAIL_CHANGED_EVENT: &str = "issue-detail-changed";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct OutboxDrainSummary {
    pub processed: usize,
    pub sent: usize,
    pub failed: usize,
    pub dead: usize,
    pub paused_read_only: usize,
    pub coalesced: usize,
}

impl OutboxDrainSummary {
    pub(crate) fn merge(&mut self, other: Self) {
        self.processed += other.processed;
        self.sent += other.sent;
        self.failed += other.failed;
        self.dead += other.dead;
        self.paused_read_only += other.paused_read_only;
        self.coalesced += other.coalesced;
    }
}

#[derive(Clone, Default)]
pub struct OutboxWorkerHandle {
    inner: Arc<WorkerState>,
}

#[derive(Default)]
struct WorkerState {
    shutdown: AtomicBool,
    wake_seq: Mutex<u64>,
    wake_cv: Condvar,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl OutboxWorkerHandle {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn start(
        &self,
        app_handle: AppHandle,
        data_dir: PathBuf,
        secret_store: Arc<dyn SecretStore>,
    ) {
        let mut guard = self.inner.thread.lock().unwrap_or_else(|p| p.into_inner());
        if guard.is_some() {
            return;
        }
        self.inner.shutdown.store(false, Ordering::Release);
        let state = Arc::clone(&self.inner);
        let handle = thread::spawn(move || {
            worker_loop(state, app_handle, data_dir, secret_store);
        });
        *guard = Some(handle);
    }

    pub fn notify(&self) {
        if let Ok(mut seq) = self.inner.wake_seq.lock() {
            *seq = seq.wrapping_add(1);
            self.inner.wake_cv.notify_all();
        }
    }

    pub fn shutdown(&self) {
        self.inner.shutdown.store(true, Ordering::Release);
        self.notify();
        if let Ok(mut guard) = self.inner.thread.lock() {
            if let Some(handle) = guard.take() {
                let _ = handle.join();
            }
        }
    }
}

pub(super) fn emit_issue_detail_changed(app_handle: &AppHandle, issue_id: i64) {
    let _ = app_handle.emit(
        ISSUE_DETAIL_CHANGED_EVENT,
        serde_json::json!({ "issueId": issue_id }),
    );
}

pub(super) fn requeue_sending_on_startup(data_dir: &Path, now_ms: i64) {
    if let Ok(db) =
        DatabaseConfig::new(data_dir).open_or_migrate_with(CommandError::from, issue_database_error)
    {
        let _ = IssueOutboxRepository::new(&db.connection).requeue_all_sending_on_startup(now_ms);
    }
}

fn worker_loop(
    state: Arc<WorkerState>,
    app_handle: AppHandle,
    data_dir: PathBuf,
    secret_store: Arc<dyn SecretStore>,
) {
    if let Ok(now_ms) = current_epoch_millis() {
        requeue_sending_on_startup(&data_dir, now_ms);
    }
    let mut seen_seq = 0u64;
    while !state.shutdown.load(Ordering::Acquire) {
        if let Ok(now_ms) = current_epoch_millis() {
            let mut touched_issues = Vec::new();
            let _ = drain_outbox_in_data_dir_with_issues(
                &data_dir,
                now_ms,
                MAX_WORKER_CONCURRENCY,
                &mut touched_issues,
                |conn, link| resolve_tracker_port_for_link_with_secrets(conn, link, &*secret_store),
            );
            for (issue_id, read_only) in touched_issues {
                emit_issue_timeline_changed(&app_handle, Some(issue_id), None);
                if read_only {
                    emit_issue_detail_changed(&app_handle, issue_id);
                }
            }
        }

        let guard = state.wake_seq.lock().unwrap_or_else(|p| p.into_inner());
        if *guard != seen_seq || state.shutdown.load(Ordering::Acquire) {
            seen_seq = *guard;
            continue;
        }
        let (next_guard, _) = state
            .wake_cv
            .wait_timeout(guard, POLL_INTERVAL)
            .unwrap_or_else(|p| p.into_inner());
        seen_seq = *next_guard;
    }
}

pub(crate) fn recover_stale_sending(conn: &Connection, now_ms: i64) -> Result<usize, CommandError> {
    let stale_before = now_ms.saturating_sub(STALE_SENDING_LEASE_MS);
    IssueOutboxRepository::new(conn)
        .requeue_stale_sending(stale_before, now_ms)
        .map_err(issue_database_error)
}

#[cfg(test)]
pub(crate) fn drain_outbox_with_startup_recovery<F, P>(
    conn: &Connection,
    now_ms: i64,
    resolve_port: F,
) -> Result<OutboxDrainSummary, CommandError>
where
    F: Fn(&IssueLinkRecord) -> Result<P, ForgeIssueError>,
    P: TrackerPort,
{
    IssueOutboxRepository::new(conn)
        .requeue_all_sending_on_startup(now_ms)
        .map_err(issue_database_error)?;
    drain_outbox_once(conn, now_ms, resolve_port)
}

#[cfg(test)]
pub(crate) fn drain_outbox_once<F, P>(
    conn: &Connection,
    now_ms: i64,
    resolve_port: F,
) -> Result<OutboxDrainSummary, CommandError>
where
    F: Fn(&IssueLinkRecord) -> Result<P, ForgeIssueError>,
    P: TrackerPort,
{
    let _ = recover_stale_sending(conn, now_ms)?;
    let link_ids = list_due_link_ids(conn, now_ms)?;
    let mut summary = OutboxDrainSummary::default();
    for link_id in link_ids {
        let mut touched = Vec::new();
        let part = drain_single_link(conn, link_id, now_ms, &mut touched, &resolve_port)?;
        summary.merge(part);
    }
    Ok(summary)
}

#[cfg(test)]
pub(crate) fn drain_outbox_in_data_dir<F, P>(
    data_dir: &Path,
    now_ms: i64,
    max_concurrency: usize,
    resolve_port: F,
) -> Result<OutboxDrainSummary, CommandError>
where
    F: Fn(&IssueLinkRecord) -> Result<P, ForgeIssueError> + Sync,
    P: TrackerPort,
{
    let mut ignored = Vec::new();
    drain_outbox_in_data_dir_with_issues(
        data_dir,
        now_ms,
        max_concurrency,
        &mut ignored,
        |_c, l| resolve_port(l),
    )
}

fn drain_outbox_in_data_dir_with_issues<F, P>(
    data_dir: &Path,
    now_ms: i64,
    max_concurrency: usize,
    touched_issues: &mut Vec<(i64, bool)>,
    resolve_port: F,
) -> Result<OutboxDrainSummary, CommandError>
where
    F: Fn(&Connection, &IssueLinkRecord) -> Result<P, ForgeIssueError> + Sync,
    P: TrackerPort,
{
    let db = DatabaseConfig::new(data_dir)
        .open_or_migrate_with(CommandError::from, issue_database_error)?;
    let _ = recover_stale_sending(&db.connection, now_ms)?;
    let link_ids = list_due_link_ids(&db.connection, now_ms)?;
    drop(db);
    if link_ids.is_empty() {
        return Ok(OutboxDrainSummary::default());
    }

    let worker_count = max_concurrency
        .clamp(1, MAX_WORKER_CONCURRENCY)
        .min(link_ids.len());
    let queue = Arc::new(Mutex::new(VecDeque::from(link_ids)));
    let summary = Arc::new(Mutex::new(OutboxDrainSummary::default()));
    let touched = Arc::new(Mutex::new(Vec::<(i64, bool)>::new()));
    let first_err = Arc::new(Mutex::new(None::<CommandError>));

    thread::scope(|scope| {
        for _ in 0..worker_count {
            let queue = Arc::clone(&queue);
            let summary = Arc::clone(&summary);
            let touched = Arc::clone(&touched);
            let first_err = Arc::clone(&first_err);
            let resolve_ref = &resolve_port;
            scope.spawn(move || {
                let Ok(worker_db) = open_initialized(&DatabaseConfig::new(data_dir)) else {
                    return;
                };
                while let Some(link_id) = queue.lock().ok().and_then(|mut q| q.pop_front()) {
                    let mut local_touched = Vec::new();
                    match drain_single_link(
                        &worker_db.connection,
                        link_id,
                        now_ms,
                        &mut local_touched,
                        |link| resolve_ref(&worker_db.connection, link),
                    ) {
                        Ok(part) => {
                            if let Ok(mut s) = summary.lock() {
                                s.merge(part);
                            }
                            if let Ok(mut t) = touched.lock() {
                                t.extend(local_touched);
                            }
                        }
                        Err(err) => {
                            if let Ok(mut e) = first_err.lock() {
                                if e.is_none() {
                                    *e = Some(err);
                                }
                            }
                        }
                    }
                }
            });
        }
    });

    if let Some(err) = first_err.lock().ok().and_then(|mut e| e.take()) {
        return Err(err);
    }
    if let Ok(t) = touched.lock() {
        touched_issues.extend(t.iter().copied());
    }
    Ok(summary.lock().map(|s| *s).unwrap_or_default())
}
