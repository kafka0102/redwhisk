//! Antigravity ACP 子智能体后台监听与无锁订阅（`session/load` / `session/resume`）。

#[path = "subagent_tracker.rs"]
mod tracker;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::json;

use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::antigravity_streaming::session::AntigravitySessionConfig;
use crate::agent::antigravity_streaming::session_control::{
    SESSION_LOAD_METHOD, SESSION_RESUME_METHOD,
};
use crate::agent::antigravity_streaming::session_runtime::{canonical_cwd, SessionState};
use crate::agent::antigravity_streaming::subagent_discovery::{
    discover_descendants, parse_transcript_subagent_roles, resolve_antigravity_cli_dir,
    DiscoveredSubagent,
};
use crate::agent::antigravity_streaming::transcript_usage::AntigravityTreeUsageTracker;
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport,
};
use crate::agent::antigravity_streaming::usage::usage_from_tree_snapshot;
use crate::agent::session_token_usage::SessionTokenUsage;
use crate::types::agent_session_stream::{AgentStreamEvent, SubagentRosterStatus};

pub(super) use tracker::SubagentTracker;
use tracker::{process_descendants, PendingSubscription, SubscriptionMode};

pub(super) const DEFAULT_SUBAGENT_POLL_INTERVAL_MS: u64 = 200;
const SUBAGENT_LOAD_TIMEOUT_MS: u64 = 15_000;

#[derive(Default)]
pub(super) struct WatcherControl {
    pub(super) turn_active: bool,
    pub(super) detached_active: bool,
    pub(super) active_subagent_count: usize,
    pub(super) flush_pending: bool,
    pub(super) stopped: bool,
}

/// 后台子智能体发现与订阅线程句柄（空闲零轮询）。
pub(super) struct SubagentWatcher {
    control: Arc<(Mutex<WatcherControl>, Condvar)>,
    handle: Mutex<Option<JoinHandle<()>>>,
    root_session_id: String,
    config_home: Option<PathBuf>,
    tree_usage: Arc<Mutex<AntigravityTreeUsageTracker>>,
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
                turn_active: false,
                detached_active: false,
                active_subagent_count: 0,
                flush_pending: initial_has_running,
                stopped: false,
            }),
            Condvar::new(),
        ));
        let tree_usage = Arc::new(Mutex::new(AntigravityTreeUsageTracker::default()));
        let poll_interval = Duration::from_millis(resolve_poll_interval_ms(&config));
        let worker_control = Arc::clone(&control);
        let worker_root_id = root_session_id.clone();
        let worker_tree_usage = Arc::clone(&tree_usage);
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
            );
        });
        Self {
            control,
            handle: Mutex::new(Some(handle)),
            root_session_id,
            config_home,
            tree_usage,
        }
    }

    pub(super) fn poll_tree_usage_snapshot(&self) -> Option<SessionTokenUsage> {
        let cli_dir = resolve_antigravity_cli_dir(self.config_home.as_deref())?;
        let descendants = discover_descendants(&cli_dir, &self.root_session_id);
        let mut tracker = self.tree_usage.lock().ok()?;
        tracker.poll_snapshot(&cli_dir, &self.root_session_id, &descendants)
    }

    pub(super) fn note_tree_usage_emitted(&self, snapshot: SessionTokenUsage) {
        if let Ok(mut tracker) = self.tree_usage.lock() {
            tracker.note_emitted(snapshot);
        }
    }

    pub(super) fn notify_turn_started(&self) {
        let (lock, cvar) = &*self.control;
        if let Ok(mut ctrl) = lock.lock() {
            ctrl.turn_active = true;
            ctrl.detached_active = false;
            cvar.notify_all();
        }
    }

    pub(super) fn set_detached_active(&self, active: bool) {
        let (lock, cvar) = &*self.control;
        if let Ok(mut ctrl) = lock.lock() {
            let became_active = !ctrl.detached_active && active;
            ctrl.detached_active = active;
            if became_active {
                cvar.notify_all();
            }
        }
    }

    pub(super) fn handoff_turn_to_detached(&self) {
        let (lock, cvar) = &*self.control;
        if let Ok(mut ctrl) = lock.lock() {
            ctrl.turn_active = false;
            ctrl.detached_active = true;
            cvar.notify_all();
        }
    }

    pub(super) fn notify_turn_finished(&self) {
        let (lock, cvar) = &*self.control;
        if let Ok(mut ctrl) = lock.lock() {
            ctrl.turn_active = false;
            ctrl.flush_pending = true;
            cvar.notify_all();
        }
    }

    pub(super) fn notify_cancel_without_parent(&self) {
        let (lock, cvar) = &*self.control;
        if let Ok(mut ctrl) = lock.lock() {
            ctrl.active_subagent_count = 0;
            ctrl.flush_pending = true;
            cvar.notify_all();
        }
    }

    pub(super) fn update_active_count(&self, count: usize) {
        let (lock, cvar) = &*self.control;
        if let Ok(mut ctrl) = lock.lock() {
            ctrl.active_subagent_count = count;
            cvar.notify_all();
        }
    }

    pub(super) fn stop(&self) {
        let (lock, cvar) = &*self.control;
        if let Ok(mut ctrl) = lock.lock() {
            ctrl.stopped = true;
            cvar.notify_all();
        }
    }

    pub(super) fn stop_and_join(&self) {
        self.stop();
        if let Ok(mut guard) = self.handle.lock() {
            if let Some(handle) = guard.take() {
                let _ = handle.join();
            }
        }
    }
}

impl Drop for SubagentWatcher {
    fn drop(&mut self) {
        self.stop();
    }
}

fn resolve_poll_interval_ms(config: &AntigravitySessionConfig) -> u64 {
    #[cfg(test)]
    {
        return config
            .subagent_poll_interval_ms
            .unwrap_or(DEFAULT_SUBAGENT_POLL_INTERVAL_MS)
            .max(5);
    }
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
) {
    let (lock, cvar) = control;
    let mut first_wake_scan_done = false;
    loop {
        let should_scan = {
            let mut ctrl = match lock.lock() {
                Ok(guard) => guard,
                Err(_) => return,
            };
            loop {
                if ctrl.stopped {
                    return;
                }
                if ctrl.flush_pending {
                    ctrl.flush_pending = false;
                    break true;
                }
                if ctrl.turn_active || ctrl.active_subagent_count > 0 || ctrl.detached_active {
                    if !first_wake_scan_done {
                        first_wake_scan_done = true;
                        break true;
                    }
                    let Ok((next, _)) = cvar.wait_timeout(ctrl, poll_interval) else {
                        return;
                    };
                    ctrl = next;
                    if ctrl.stopped {
                        return;
                    }
                    if ctrl.flush_pending {
                        ctrl.flush_pending = false;
                        break true;
                    }
                    if ctrl.turn_active || ctrl.active_subagent_count > 0 || ctrl.detached_active {
                        break true;
                    }
                    first_wake_scan_done = false;
                    continue;
                }
                first_wake_scan_done = false;
                let Ok(next) = cvar.wait(ctrl) else {
                    return;
                };
                ctrl = next;
            }
        };
        if should_scan {
            scan_once(
                control,
                root_session_id,
                transport,
                state,
                emitter,
                config,
                tree_usage,
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn scan_once(
    control: &(Mutex<WatcherControl>, Condvar),
    root_session_id: &str,
    transport: &AntigravityStreamingTransport,
    state: &Arc<Mutex<SessionState>>,
    emitter: &AcpSessionEmitter<SessionState>,
    config: &AntigravitySessionConfig,
    tree_usage: &Arc<Mutex<AntigravityTreeUsageTracker>>,
) {
    if is_stopped(control) || transport.is_closed() {
        return;
    }
    let Some(cli_dir) = resolve_antigravity_cli_dir(config.config_home.as_deref()) else {
        return;
    };
    let descendants = discover_descendants(&cli_dir, root_session_id);
    let usage_event = tree_usage
        .lock()
        .ok()
        .and_then(|mut tracker| tracker.poll_if_changed(&cli_dir, root_session_id, &descendants))
        .map(|snapshot| AgentStreamEvent::UsageUpdated {
            usage: usage_from_tree_snapshot(snapshot),
        });
    let parent_ids = collect_candidate_parents(state, &descendants);

    let mut roles_by_parent = HashMap::new();
    for parent_id in parent_ids {
        roles_by_parent.insert(
            parent_id.clone(),
            parse_transcript_subagent_roles(&cli_dir, &parent_id),
        );
    }

    let Some(subscriptions) = emitter.run_and_emit_with(|guard| {
        if is_stopped(control) {
            return (Vec::new(), guard.mapper.next_flush_deadline(), Vec::new());
        }
        let (events, subscriptions) = process_descendants(
            guard,
            root_session_id,
            &descendants,
            &roles_by_parent,
            Instant::now(),
        );
        let active_count = guard.subagents.active_count();
        if let Ok(mut ctrl) = control.0.lock() {
            ctrl.active_subagent_count = active_count;
        }
        (events, guard.mapper.next_flush_deadline(), subscriptions)
    }) else {
        return;
    };

    if is_stopped(control) {
        return;
    }
    if let Some(event) = usage_event {
        emitter.emit_event(event);
    }

    let cwd = canonical_cwd(&config.cwd);
    for sub in subscriptions {
        if is_stopped(control) || transport.is_closed() {
            return;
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
    if is_stopped(control) || transport.is_closed() {
        return;
    }
    crate::agent::antigravity_streaming::detached_continuation::maybe_settle_detached_continuation(
        control,
        &cli_dir,
        root_session_id,
        &descendants,
        state,
        emitter,
        config,
        tree_usage,
    );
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
