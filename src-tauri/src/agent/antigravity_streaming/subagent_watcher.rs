//! Antigravity ACP 子智能体后台监听与无锁订阅（`session/load` / `session/resume`）。

#[path = "subagent_poll_backoff.rs"]
mod poll_backoff;
#[path = "subagent_tracker.rs"]
mod tracker;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::json;

use super::detached_continuation::maybe_settle_detached_continuation;
use super::session::AntigravitySessionConfig;
use super::session_control::{SESSION_LOAD_METHOD, SESSION_RESUME_METHOD};
use super::session_runtime::{canonical_cwd, SessionState};
use super::subagent_discovery::{
    parse_transcript_subagent_roles, query_cached_tree_snapshot, resolve_antigravity_cli_dir,
    ConversationTreeSnapshot, DiscoveredSubagent,
};
use super::summaries_db_cache::SummariesDbCache;
use super::transcript_usage::AntigravityTreeUsageTracker;
use super::transport::{AntigravityStreamingError, AntigravityStreamingTransport};
use super::usage::usage_from_tree_snapshot;
use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::session_token_usage::SessionTokenUsage;
use crate::types::agent_session_stream::{AgentStreamEvent, SubagentRosterStatus};

pub(super) use poll_backoff::{is_scan_changed, PollBackoff};
pub(super) use tracker::SubagentTracker;
use tracker::{process_descendants, PendingSubscription, SubscriptionMode};

pub(super) const DEFAULT_SUBAGENT_POLL_INTERVAL_MS: u64 = 500;
const SUBAGENT_LOAD_TIMEOUT_MS: u64 = 15_000;

#[derive(Default)]
pub(super) struct WatcherControl {
    pub(super) turn_active: bool,
    pub(super) detached_active: bool,
    pub(super) active_subagent_count: usize,
    pub(super) flush_pending: bool,
    pub(super) reset_backoff: bool,
    pub(super) stopped: bool,
}

/// 后台子智能体发现与订阅线程句柄（空闲零轮询）。
pub(super) struct SubagentWatcher {
    control: Arc<(Mutex<WatcherControl>, Condvar)>,
    handle: Mutex<Option<JoinHandle<()>>>,
    root_session_id: String,
    config_home: Option<PathBuf>,
    tree_usage: Arc<Mutex<AntigravityTreeUsageTracker>>,
    tree_cache: Arc<Mutex<SummariesDbCache<ConversationTreeSnapshot>>>,
}

impl SubagentWatcher {
    pub(super) fn start(
        root_session_id: String,
        transport: AntigravityStreamingTransport,
        state: Arc<Mutex<SessionState>>,
        emitter: AcpSessionEmitter<SessionState>,
        config: AntigravitySessionConfig,
        initial_has_running: bool,
    ) -> Self {
        let control = Arc::new((
            Mutex::new(WatcherControl {
                flush_pending: initial_has_running,
                ..WatcherControl::default()
            }),
            Condvar::new(),
        ));
        let tree_usage = Arc::new(Mutex::new(AntigravityTreeUsageTracker::default()));
        let tree_cache = Arc::new(Mutex::new(SummariesDbCache::default()));
        let poll_interval = Duration::from_millis(resolve_poll_interval_ms(&config));
        let worker_control = Arc::clone(&control);
        let worker_root_id = root_session_id.clone();
        let worker_tree_usage = Arc::clone(&tree_usage);
        let worker_tree_cache = Arc::clone(&tree_cache);
        let config_home = config.config_home.clone();
        let handle = thread::spawn(move || {
            run_watcher_loop(
                &worker_control,
                poll_interval,
                &worker_root_id,
                &transport,
                &state,
                &emitter,
                &config,
                &worker_tree_usage,
                &worker_tree_cache,
            );
        });
        Self {
            control,
            handle: Mutex::new(Some(handle)),
            root_session_id,
            config_home,
            tree_usage,
            tree_cache,
        }
    }

    pub(super) fn poll_tree_usage_snapshot(&self) -> Option<SessionTokenUsage> {
        let cli_dir = resolve_antigravity_cli_dir(self.config_home.as_deref())?;
        let (snapshot, _) = self.tree_cache.lock().ok().map(|mut cache| {
            query_cached_tree_snapshot(&mut cache, &cli_dir, &self.root_session_id)
        })?;
        let descendants = snapshot
            .as_ref()
            .map(|snap| snap.descendants.as_slice())
            .unwrap_or(&[]);
        let mut tracker = self.tree_usage.lock().ok()?;
        tracker.poll_snapshot(&cli_dir, &self.root_session_id, descendants)
    }

    pub(super) fn note_tree_usage_emitted(&self, snapshot: SessionTokenUsage) {
        if let Ok(mut tracker) = self.tree_usage.lock() {
            tracker.note_emitted(snapshot);
        }
    }

    fn update_control(&self, f: impl FnOnce(&mut WatcherControl) -> bool) {
        update_watcher_control(&self.control, f);
    }

    pub(super) fn notify_turn_started(&self) {
        self.update_control(apply_turn_started);
    }

    pub(super) fn set_detached_active(&self, active: bool) {
        self.update_control(|ctrl| {
            let became_active = !ctrl.detached_active && active;
            ctrl.detached_active = active;
            became_active
        });
    }

    pub(super) fn handoff_turn_to_detached(&self) {
        self.update_control(|ctrl| {
            ctrl.turn_active = false;
            ctrl.detached_active = true;
            true
        });
    }

    pub(super) fn notify_turn_finished(&self) {
        self.update_control(|ctrl| {
            ctrl.turn_active = false;
            ctrl.flush_pending = true;
            true
        });
    }

    pub(super) fn notify_cancel_without_parent(&self) {
        self.update_control(|ctrl| {
            ctrl.active_subagent_count = 0;
            ctrl.flush_pending = true;
            true
        });
    }

    pub(super) fn update_active_count(&self, count: usize) {
        self.update_control(|ctrl| {
            ctrl.active_subagent_count = count;
            true
        });
    }

    pub(super) fn stop(&self) {
        self.update_control(|ctrl| {
            ctrl.stopped = true;
            true
        });
    }

    pub(super) fn stop_and_join(&self) {
        self.stop();
        if let Some(handle) = self.handle.lock().ok().and_then(|mut g| g.take()) {
            let _ = handle.join();
        }
    }
}

impl Drop for SubagentWatcher {
    fn drop(&mut self) {
        self.stop();
    }
}

fn update_watcher_control(
    control: &(Mutex<WatcherControl>, Condvar),
    f: impl FnOnce(&mut WatcherControl) -> bool,
) {
    let (lock, cvar) = control;
    if let Ok(mut ctrl) = lock.lock() {
        if f(&mut ctrl) {
            cvar.notify_all();
        }
    }
}

fn apply_turn_started(ctrl: &mut WatcherControl) -> bool {
    ctrl.turn_active = true;
    ctrl.detached_active = false;
    ctrl.reset_backoff = true;
    true
}

#[cfg(test)]
pub(super) fn notify_turn_started_on(control: &(Mutex<WatcherControl>, Condvar)) {
    update_watcher_control(control, apply_turn_started);
}

pub(super) fn resolve_poll_interval_ms(config: &AntigravitySessionConfig) -> u64 {
    #[cfg(test)]
    return config
        .subagent_poll_interval_ms
        .unwrap_or(DEFAULT_SUBAGENT_POLL_INTERVAL_MS)
        .max(5);
    #[cfg(not(test))]
    {
        let _ = config;
        DEFAULT_SUBAGENT_POLL_INTERVAL_MS
    }
}

fn is_stopped(control: &(Mutex<WatcherControl>, Condvar)) -> bool {
    control.0.lock().map(|ctrl| ctrl.stopped).unwrap_or(true)
}

#[allow(clippy::too_many_arguments)]
fn run_watcher_loop(
    control: &(Mutex<WatcherControl>, Condvar),
    poll_interval: Duration,
    root_session_id: &str,
    transport: &AntigravityStreamingTransport,
    state: &Arc<Mutex<SessionState>>,
    emitter: &AcpSessionEmitter<SessionState>,
    config: &AntigravitySessionConfig,
    tree_usage: &Arc<Mutex<AntigravityTreeUsageTracker>>,
    tree_cache: &Arc<Mutex<SummariesDbCache<ConversationTreeSnapshot>>>,
) {
    run_watcher_loop_with(
        control,
        poll_interval,
        |_| {},
        || {
            scan_once(
                control,
                root_session_id,
                transport,
                state,
                emitter,
                config,
                tree_usage,
                tree_cache,
            )
        },
    );
}

pub(super) fn run_watcher_loop_with(
    control: &(Mutex<WatcherControl>, Condvar),
    poll_interval: Duration,
    mut on_wait: impl FnMut(Duration),
    mut scan: impl FnMut() -> bool,
) {
    let (lock, cvar) = control;
    let mut first_wake_scan_done = false;
    let mut backoff = PollBackoff::new(poll_interval);
    loop {
        let mut from_timeout = false;
        let Ok(mut ctrl) = lock.lock() else { return };
        loop {
            if ctrl.stopped {
                return;
            }
            if ctrl.reset_backoff {
                ctrl.reset_backoff = false;
                backoff.reset();
            }
            if ctrl.flush_pending {
                ctrl.flush_pending = false;
                backoff.reset();
                break;
            }
            if ctrl.turn_active || ctrl.active_subagent_count > 0 || ctrl.detached_active {
                if from_timeout || !first_wake_scan_done {
                    if !first_wake_scan_done {
                        backoff.reset();
                    }
                    first_wake_scan_done = true;
                    break;
                }
                let interval = backoff.current_interval();
                on_wait(interval);
                let Ok((next, _)) = cvar.wait_timeout(ctrl, interval) else {
                    return;
                };
                ctrl = next;
                from_timeout = true;
                continue;
            }
            first_wake_scan_done = false;
            let Ok(next) = cvar.wait(ctrl) else { return };
            ctrl = next;
            from_timeout = false;
        }
        drop(ctrl);
        let changed = scan();
        backoff.record_scan(changed);
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn scan_once(
    control: &(Mutex<WatcherControl>, Condvar),
    root_session_id: &str,
    transport: &AntigravityStreamingTransport,
    state: &Arc<Mutex<SessionState>>,
    emitter: &AcpSessionEmitter<SessionState>,
    config: &AntigravitySessionConfig,
    tree_usage: &Arc<Mutex<AntigravityTreeUsageTracker>>,
    tree_cache: &Arc<Mutex<SummariesDbCache<ConversationTreeSnapshot>>>,
) -> bool {
    if is_stopped(control) || transport.is_closed() {
        return false;
    }
    let Some(cli_dir) = resolve_antigravity_cli_dir(config.config_home.as_deref()) else {
        return false;
    };
    let (tree_snapshot, snapshot_refreshed) = tree_cache
        .lock()
        .ok()
        .map(|mut c| query_cached_tree_snapshot(&mut c, &cli_dir, root_session_id))
        .unwrap_or((None, false));
    let descendants = tree_snapshot.as_ref().map_or(&[][..], |s| &s.descendants);
    let tree_running = tree_snapshot
        .as_ref()
        .and_then(ConversationTreeSnapshot::is_tree_running);
    let usage_event = tree_usage
        .lock()
        .ok()
        .and_then(|mut tracker| tracker.poll_if_changed(&cli_dir, root_session_id, descendants))
        .map(|snapshot| AgentStreamEvent::UsageUpdated {
            usage: usage_from_tree_snapshot(snapshot),
        });
    let parent_ids = collect_candidate_parents(state, descendants);

    let mut roles_by_parent = HashMap::new();
    for parent_id in parent_ids {
        roles_by_parent.insert(
            parent_id.clone(),
            parse_transcript_subagent_roles(&cli_dir, &parent_id),
        );
    }

    let Some((subscriptions, had_events)) = emitter.run_and_emit_with(|guard| {
        if is_stopped(control) {
            return (
                Vec::new(),
                guard.mapper.next_flush_deadline(),
                (Vec::new(), false),
            );
        }
        let (events, subs) = process_descendants(
            guard,
            root_session_id,
            descendants,
            &roles_by_parent,
            Instant::now(),
        );
        let had_events = !events.is_empty();
        if let Ok(mut ctrl) = control.0.lock() {
            ctrl.active_subagent_count = guard.subagents.active_count();
        }
        (
            events,
            guard.mapper.next_flush_deadline(),
            (subs, had_events),
        )
    }) else {
        return false;
    };

    if is_stopped(control) {
        return false;
    }
    let changed = is_scan_changed(
        snapshot_refreshed,
        usage_event.is_some(),
        had_events,
        !subscriptions.is_empty(),
    );
    if let Some(event) = usage_event {
        emitter.emit_event(event);
    }

    let cwd = canonical_cwd(&config.cwd);
    for sub in subscriptions {
        if is_stopped(control) || transport.is_closed() {
            return true;
        }
        subscribe_child(transport, &cwd, &sub);
        if sub.fast_completed && !is_stopped(control) {
            emitter.run_and_emit(|guard| {
                if guard.subagents.is_active(&sub.subagent_id) {
                    return (Vec::new(), guard.mapper.next_flush_deadline());
                }
                let mut events = guard.mapper.flush_pending_at(Instant::now());
                events.push(
                    guard.mapper.subagent_roster_event(
                        sub.subagent_id.clone(),
                        SubagentRosterStatus::Ended,
                    ),
                );
                (events, guard.mapper.next_flush_deadline())
            });
        }
    }
    if !is_stopped(control) && !transport.is_closed() {
        maybe_settle_detached_continuation(
            control,
            &cli_dir,
            root_session_id,
            descendants,
            tree_running,
            state,
            emitter,
            config,
            tree_usage,
        );
    }
    changed
}

fn collect_candidate_parents(
    state: &Arc<Mutex<SessionState>>,
    descendants: &[DiscoveredSubagent],
) -> Vec<String> {
    let Ok(guard) = state.lock() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut parents = Vec::new();
    for child in descendants {
        if guard.subagents.is_new_candidate(child)
            && seen.insert(child.parent_conversation_id.clone())
        {
            parents.push(child.parent_conversation_id.clone());
        }
    }
    parents
}

fn subscribe_child(
    transport: &AntigravityStreamingTransport,
    cwd: &str,
    sub: &PendingSubscription,
) {
    let params = json!({
        "sessionId": sub.subagent_id,
        "cwd": cwd,
        "mcpServers": [],
    });
    match sub.mode {
        SubscriptionMode::LoadWithResumeFallback => {
            match transport.request_with_timeout(
                SESSION_LOAD_METHOD,
                params.clone(),
                SUBAGENT_LOAD_TIMEOUT_MS,
            ) {
                Ok(_) | Err(AntigravityStreamingError::Closed(_)) => {}
                Err(_) => {
                    let _ = transport.request_with_timeout(
                        SESSION_RESUME_METHOD,
                        params,
                        SUBAGENT_LOAD_TIMEOUT_MS,
                    );
                }
            }
        }
        SubscriptionMode::ResumeOnly => {
            let _ = transport.request_with_timeout(
                SESSION_RESUME_METHOD,
                params,
                SUBAGENT_LOAD_TIMEOUT_MS,
            );
        }
    }
}
