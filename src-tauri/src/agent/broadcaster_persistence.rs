//! Broadcaster 持久化、per-session 日志锁、连接复用与列表刷新收敛。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
#[cfg(test)]
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::Connection;

use crate::agent::agent_event_broadcaster::{SessionCursor, SessionPersistenceState};
use crate::agent::broadcaster_lifecycle::TurnRunningDecision;
use crate::agent::session_log_coalesce::SnapshotLogState;
use crate::agent::session_title_persist::persist_sanitized_title;
use crate::agent::session_token_usage::{
    persist_session_token_usage_with, SessionTokenAccumulator,
};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::{open_initialized, open_initialized_fresh, DatabaseConfig};
#[cfg(test)]
use crate::db::connection::{pool_stats_for_dir, Database};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentStreamEventEnvelope};

/// Usage 更新触发 `agent-session-list-changed` 的最小节流间隔（5 秒）。
pub(super) const USAGE_LIST_BROADCAST_INTERVAL: Duration = Duration::from_secs(5);

#[derive(Debug, Default)]
pub(super) struct SessionLogLocks {
    locks: Mutex<HashMap<i64, Arc<Mutex<()>>>>,
}

impl SessionLogLocks {
    pub(super) fn lock_for(&self, session_id: i64) -> Arc<Mutex<()>> {
        let mut guard = self.locks.lock().unwrap_or_else(|err| err.into_inner());
        Arc::clone(
            guard
                .entry(session_id)
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    }

    pub(super) fn remove(&self, session_id: i64) {
        if let Ok(mut guard) = self.locks.lock() {
            guard.remove(&session_id);
        }
    }

    #[cfg(test)]
    pub(super) fn contains(&self, session_id: i64) -> bool {
        self.locks
            .lock()
            .map(|guard| guard.contains_key(&session_id))
            .unwrap_or(false)
    }
}

#[derive(Default)]
pub(crate) struct BroadcasterDbPool {
    #[cfg(test)]
    broken_once: Mutex<HashMap<std::path::PathBuf, Database>>,
    #[cfg(test)]
    open_count: AtomicUsize,
}

impl BroadcasterDbPool {
    pub(crate) fn with_connection<T, F>(&self, data_dir: &Path, mut op: F) -> Result<T, String>
    where
        F: FnMut(&Connection) -> rusqlite::Result<T>,
    {
        let config = DatabaseConfig::new(data_dir);
        #[cfg(test)]
        let injected_broken = self
            .broken_once
            .lock()
            .ok()
            .and_then(|mut map| map.remove(data_dir));

        #[cfg(test)]
        if let Some(broken) = injected_broken {
            if let Ok(value) = op(&broken.connection) {
                return Ok(value);
            }
            drop(broken);
            return self.retry_with_fresh(&config, &mut op);
        }

        #[cfg(test)]
        let cold_before = pool_stats_for_dir(data_dir).cold_opens;
        let db = open_initialized(&config).map_err(|err| err.to_string())?;
        #[cfg(test)]
        if pool_stats_for_dir(data_dir).cold_opens > cold_before {
            self.open_count.fetch_add(1, Ordering::SeqCst);
        }

        match op(&db.connection) {
            Ok(value) => Ok(value),
            Err(_) => {
                db.discard();
                self.retry_with_fresh(&config, &mut op)
            }
        }
    }

    fn retry_with_fresh<T, F>(&self, config: &DatabaseConfig, op: &mut F) -> Result<T, String>
    where
        F: FnMut(&Connection) -> rusqlite::Result<T>,
    {
        let retry_db = open_initialized_fresh(config).map_err(|err| err.to_string())?;
        #[cfg(test)]
        self.open_count.fetch_add(1, Ordering::SeqCst);
        match op(&retry_db.connection) {
            Ok(value) => Ok(value),
            Err(err) => {
                retry_db.discard();
                Err(err.to_string())
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn open_count(&self) -> usize {
        self.open_count.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn invalidate_connection_for_test(&self, data_dir: &Path) {
        if let Ok(mut guard) = self.broken_once.lock() {
            if let Ok(broken) = Connection::open_in_memory() {
                guard.insert(
                    data_dir.to_path_buf(),
                    Database {
                        path: data_dir.join("broken-in-memory.sqlite3"),
                        connection: broken,
                    },
                );
            }
        }
    }
}

#[derive(Debug, Default)]
pub(super) struct UsageListBroadcastThrottle {
    last_broadcast_at: HashMap<i64, Instant>,
}

impl UsageListBroadcastThrottle {
    pub(super) fn should_broadcast(&mut self, session_id: i64, now: Instant) -> bool {
        let allow = match self.last_broadcast_at.get(&session_id) {
            Some(&last) => now.saturating_duration_since(last) >= USAGE_LIST_BROADCAST_INTERVAL,
            None => true,
        };
        if allow {
            self.last_broadcast_at.insert(session_id, now);
        }
        allow
    }

    pub(super) fn remove(&mut self, session_id: i64) {
        self.last_broadcast_at.remove(&session_id);
    }

    #[cfg(test)]
    pub(super) fn contains(&self, session_id: i64) -> bool {
        self.last_broadcast_at.contains_key(&session_id)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ListRefreshSignals {
    pub decision: TurnRunningDecision,
    pub resumed_turn_running: bool,
    pub title_updated: bool,
    pub usage_updated: bool,
}

pub(super) fn should_broadcast_session_list_refresh(
    signals: &ListRefreshSignals,
    session_id: i64,
    usage_throttle: &mut UsageListBroadcastThrottle,
    now: Instant,
) -> bool {
    let turn_state_changed = match signals.decision {
        TurnRunningDecision::Running
        | TurnRunningDecision::EndedWithGrace
        | TurnRunningDecision::EndedImmediately => true,
        TurnRunningDecision::ContinueRunning => signals.resumed_turn_running,
        TurnRunningDecision::None => false,
    };
    if turn_state_changed || signals.title_updated {
        return true;
    }
    if signals.usage_updated {
        return usage_throttle.should_broadcast(session_id, now);
    }
    false
}

pub(super) struct StreamDbPersistInput<'a> {
    pub session_id: i64,
    pub event: &'a AgentStreamEvent,
    pub decision: TurnRunningDecision,
    pub latest_output: Option<&'a str>,
    pub resume_session_id: Option<&'a str>,
    pub has_session_token_usage: bool,
    pub title_candidate: Option<&'a str>,
    pub updated_at: i64,
    pub capture_turn_source: bool,
    pub token_accumulator: SessionTokenAccumulator,
}

pub(super) struct StreamDbPersistOutput {
    pub token_accumulator: SessionTokenAccumulator,
    pub turn_source: Option<String>,
    pub should_refresh_list: bool,
}

pub(super) fn persist_stream_event_to_db(
    db_pool: &BroadcasterDbPool,
    data_dir: &Path,
    usage_throttle: &Mutex<UsageListBroadcastThrottle>,
    input: StreamDbPersistInput<'_>,
    now: Instant,
) -> Option<StreamDbPersistOutput> {
    let decision = input.decision.clone();
    let (resumed_turn_running, title_updated, usage_updated, turn_source, next_accumulator) =
        db_pool
            .with_connection(data_dir, |conn| {
                let tx = crate::db::transaction::begin_immediate_transaction(conn)?;
                let result = {
                    let repository = AgentSessionRepository::new(&tx);
                    let mut accumulator = input.token_accumulator;
                    if let Some(latest_output) = input.latest_output {
                        repository.update_latest_output(input.session_id, latest_output)?;
                    }
                    let mut resumed = false;
                    let mut turn_source = None;
                    match &decision {
                        TurnRunningDecision::Running => {
                            repository.update_turn_running(
                                input.session_id,
                                true,
                                input.updated_at,
                            )?;
                            repository.clear_turn_ended_at(input.session_id)?;
                            repository
                                .update_turn_started_at(input.session_id, input.updated_at)?;
                            // 写入 TurnStarted 携带的 turn_id，供 TurnCompleted 提取任务做配对校验。
                            if let AgentStreamEvent::TurnStarted { turn_id: Some(t) } = input.event
                            {
                                repository.update_current_turn_id(input.session_id, t)?;
                            }
                        }
                        TurnRunningDecision::EndedWithGrace => {
                            repository.record_turn_completed(input.session_id, input.updated_at)?;
                            if input.capture_turn_source {
                                turn_source = repository
                                    .find_current_turn(input.session_id)
                                    .ok()
                                    .and_then(|(source, _)| source);
                            }
                        }
                        TurnRunningDecision::EndedImmediately => {
                            repository.update_turn_running(
                                input.session_id,
                                false,
                                input.updated_at,
                            )?;
                            repository.clear_turn_ended_at(input.session_id)?;
                        }
                        // 仅与 latest_output 写入（节流）同路径到达：按需把被 spurious
                        // turn_completed 落到 idle / grace 的 turn 恢复成 running。
                        TurnRunningDecision::ContinueRunning => {
                            resumed = repository
                                .ensure_turn_running(input.session_id, input.updated_at)?;
                        }
                        TurnRunningDecision::None => {}
                    }
                    if let Some(resume_id) = input.resume_session_id {
                        repository.set_provider_session_id_if_empty(input.session_id, resume_id)?;
                    }
                    let usage_updated = if input.has_session_token_usage {
                        persist_session_token_usage_with(
                            &repository,
                            input.session_id,
                            input.event,
                            &mut accumulator,
                        )?
                    } else {
                        false
                    };
                    let title_updated = persist_sanitized_title(
                        &tx,
                        input.session_id,
                        input.title_candidate,
                        input.updated_at,
                    );
                    (
                        resumed,
                        title_updated,
                        usage_updated,
                        turn_source,
                        accumulator,
                    )
                };
                tx.commit()?;
                Ok(result)
            })
            .ok()?;

    let should_refresh_list = match usage_throttle.lock() {
        Ok(mut throttle) => should_broadcast_session_list_refresh(
            &ListRefreshSignals {
                decision,
                resumed_turn_running,
                title_updated,
                usage_updated,
            },
            input.session_id,
            &mut throttle,
            now,
        ),
        Err(_) => false,
    };

    Some(StreamDbPersistOutput {
        token_accumulator: next_accumulator,
        turn_source,
        should_refresh_list,
    })
}

pub(super) fn append_log_envelope_with_locks(
    log_locks: &SessionLogLocks,
    cursors: &Mutex<HashMap<i64, SessionCursor>>,
    snapshot_logs: &Mutex<HashMap<i64, Arc<Mutex<SnapshotLogState>>>>,
    envelope: &mut AgentStreamEventEnvelope,
    log_path: &str,
) {
    let session_lock = log_locks.lock_for(envelope.session_id);
    let Ok(_write_guard) = session_lock.lock() else {
        return;
    };
    let is_registered = cursors.lock().is_ok_and(|map| {
        map.get(&envelope.session_id)
            .is_some_and(|cursor| cursor.registered)
    });
    if !is_registered {
        let mut ephemeral = SnapshotLogState::default();
        ephemeral.append_for_broadcaster(envelope, log_path);
        return;
    }
    let Ok(mut logs) = snapshot_logs.lock() else {
        return;
    };
    let state_arc = Arc::clone(
        logs.entry(envelope.session_id)
            .or_insert_with(|| Arc::new(Mutex::new(SnapshotLogState::default()))),
    );
    drop(logs);
    if let Ok(mut state) = state_arc.lock() {
        state.append_for_broadcaster(envelope, log_path);
    };
}

pub(super) fn collect_active_log_paths(
    persistence: &Mutex<HashMap<i64, SessionPersistenceState>>,
    snapshot_logs: &Mutex<HashMap<i64, Arc<Mutex<SnapshotLogState>>>>,
) -> HashSet<PathBuf> {
    let mut paths = HashSet::new();
    // 严格遵守既有锁序：先 persistence，释放后再锁 snapshot_logs 克隆 Arc，最后逐个锁 state_arc。
    if let Ok(guard) = persistence.lock() {
        for state in guard.values() {
            if let Some(path) = state.log_path.as_deref() {
                if !path.trim().is_empty() {
                    paths.insert(PathBuf::from(path));
                }
            }
        }
    }
    let log_states: Vec<Arc<Mutex<SnapshotLogState>>> = snapshot_logs
        .lock()
        .map(|logs| logs.values().cloned().collect())
        .unwrap_or_default();
    for state_arc in log_states {
        if let Ok(state) = state_arc.lock() {
            if let Some(path) = state.log_path() {
                if !path.trim().is_empty() {
                    paths.insert(PathBuf::from(path));
                }
            }
        }
    }
    paths
}

pub(super) fn invalidate_session_log_handle(
    log_locks: &SessionLogLocks,
    snapshot_logs: &Mutex<HashMap<i64, Arc<Mutex<SnapshotLogState>>>>,
    session_id: i64,
) {
    let has_entry = snapshot_logs
        .lock()
        .is_ok_and(|logs| logs.contains_key(&session_id));
    if !has_entry {
        return;
    }
    let session_lock = log_locks.lock_for(session_id);
    let Ok(_write_guard) = session_lock.lock() else {
        return;
    };
    let state_arc = snapshot_logs
        .lock()
        .ok()
        .and_then(|logs| logs.get(&session_id).cloned());
    if let Some(state_arc) = state_arc {
        if let Ok(mut state) = state_arc.lock() {
            state.invalidate_handle();
        }
    }
}

#[cfg(test)]
#[path = "broadcaster_persistence_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "broadcaster_persistence_db_tests.rs"]
mod db_tests;

#[cfg(test)]
#[path = "broadcaster_persistence_tx_tests.rs"]
mod tx_tests;
