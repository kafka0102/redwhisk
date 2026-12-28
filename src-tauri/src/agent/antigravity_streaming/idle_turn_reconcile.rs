//! Antigravity ACP 残留后台 Shell 任务导致 `CASCADE_RUN_STATUS_IDLE + not_fully_idle=1` 滞留时的静默自愈收口。

#[path = "idle_turn_reconcile_probe.rs"]
mod probe;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant};

use serde_json::Value;

use super::detached_continuation::complete_detached_mapper_turn_at;
use super::event_mapper::{content_text, METHOD_SESSION_UPDATE};
use super::session::AntigravitySessionConfig;
use super::session_runtime::SessionState;
use super::subagent_discovery::{ConversationTreeSnapshot, DiscoveredSubagent};
use super::subagent_watcher::WatcherControl;
use super::summaries_db_cache::FileSignature;
use super::transcript_usage::AntigravityTreeUsageTracker;
use super::transient_retry::detect_retryable_transient_error;
use crate::agent::acp_session_flush::AcpSessionEmitter;

#[cfg(test)]
use probe::{detect_optional_summary_columns, is_safe_session_id};
use probe::{
    has_immediate_running_generic_step, is_plain_final_planner_response, read_tail_lines,
    resolve_transcript_with_sig, tasks_dir_signature, TasksDirSignature,
};
pub(super) use probe::{
    has_running_spawned_descendant_on_conn, query_root_summary_status_on_conn, RootSummaryStatus,
};

pub(super) const DEFAULT_STALLED_BG_IDLE_QUIET_WINDOW_MS: u64 = 15_000;
pub(super) const STALLED_BG_IDLE_TICKS_TO_SETTLE: u8 = 2;
const TRANSCRIPT_TAIL_CONTEXT_LINES: usize = 16;

#[derive(Debug, Default, Clone)]
struct TranscriptTerminalCache {
    path: Option<PathBuf>,
    signature: Option<FileSignature>,
    is_plain_done_response: bool,
}

/// 跟踪残留后台任务静默收口状态机与 transcript 尾行签名缓存。
#[derive(Debug, Default)]
pub(super) struct IdleTurnReconcileState {
    pub(super) parent_last_work_was_assistant: bool,
    last_activity_at: Option<Instant>,
    last_tasks_sig: Option<TasksDirSignature>,
    consecutive_idle_ticks: u8,
    transcript_cache: TranscriptTerminalCache,
}

impl IdleTurnReconcileState {
    pub(super) fn begin_turn(&mut self, now: Instant) {
        self.parent_last_work_was_assistant = false;
        self.last_activity_at = Some(now);
        self.last_tasks_sig = None;
        self.consecutive_idle_ticks = 0;
    }

    pub(super) fn on_steer(&mut self, now: Instant) {
        self.begin_turn(now);
    }

    pub(super) fn clear(&mut self) {
        self.parent_last_work_was_assistant = false;
        self.last_activity_at = None;
        self.last_tasks_sig = None;
        self.consecutive_idle_ticks = 0;
    }

    pub(super) fn reset_idle_ticks(&mut self) {
        self.consecutive_idle_ticks = 0;
        self.last_tasks_sig = None;
    }

    pub(super) fn last_activity_at(&self) -> Option<Instant> {
        self.last_activity_at
    }

    fn cached_transcript_result(&self, path: &Path, sig: FileSignature) -> Option<bool> {
        (self.transcript_cache.path.as_deref() == Some(path)
            && self.transcript_cache.signature == Some(sig))
        .then_some(self.transcript_cache.is_plain_done_response)
    }

    fn store_transcript_result(&mut self, path: PathBuf, sig: FileSignature, is_plain_done: bool) {
        self.transcript_cache = TranscriptTerminalCache {
            path: Some(path),
            signature: Some(sig),
            is_plain_done_response: is_plain_done,
        };
    }

    pub(super) fn observe_notification(
        &mut self,
        is_child: bool,
        method: &str,
        params: &Value,
        now: Instant,
    ) {
        if is_child || method != METHOD_SESSION_UPDATE {
            return;
        }
        let update = params.get("update").unwrap_or(&Value::Null);
        match update.get("sessionUpdate").and_then(Value::as_str) {
            Some("agent_message_chunk") => {
                if let Some(delta) = content_text(update) {
                    self.last_activity_at = Some(now);
                    self.consecutive_idle_ticks = 0;
                    self.last_tasks_sig = None;
                    self.parent_last_work_was_assistant =
                        detect_retryable_transient_error(&delta).is_none();
                }
            }
            Some("agent_thought_chunk") => {
                if content_text(update).is_some() {
                    self.last_activity_at = Some(now);
                    self.consecutive_idle_ticks = 0;
                    self.last_tasks_sig = None;
                    self.parent_last_work_was_assistant = false;
                }
            }
            Some("tool_call" | "tool_call_update") => {
                self.last_activity_at = Some(now);
                self.consecutive_idle_ticks = 0;
                self.last_tasks_sig = None;
                self.parent_last_work_was_assistant = false;
            }
            _ => {}
        }
    }

    fn evaluate_poll(
        &mut self,
        candidate_idle: bool,
        tasks_sig: TasksDirSignature,
        now: Instant,
        quiet_window: Duration,
    ) -> bool {
        if !candidate_idle || !self.parent_last_work_was_assistant {
            self.reset_idle_ticks();
            return false;
        }
        if self.last_tasks_sig.is_some_and(|prev| prev != tasks_sig) {
            self.last_tasks_sig = Some(tasks_sig);
            self.last_activity_at = Some(now);
            self.consecutive_idle_ticks = 0;
            return false;
        }
        if self.last_tasks_sig.is_none() {
            self.last_tasks_sig = Some(tasks_sig);
        }
        let quiet_elapsed = self
            .last_activity_at
            .is_some_and(|at| now.saturating_duration_since(at) >= quiet_window);
        if !quiet_elapsed {
            self.consecutive_idle_ticks = 0;
            return false;
        }
        self.consecutive_idle_ticks = self.consecutive_idle_ticks.saturating_add(1);
        self.consecutive_idle_ticks >= STALLED_BG_IDLE_TICKS_TO_SETTLE
    }
}

fn is_transcript_tail_plain_done(path: &Path) -> bool {
    let Some(lines) = read_tail_lines(path, TRANSCRIPT_TAIL_CONTEXT_LINES) else {
        return false;
    };
    let Some((last, preceding)) = lines.split_last() else {
        return false;
    };
    serde_json::from_str::<Value>(last.trim())
        .ok()
        .is_some_and(|value| is_plain_final_planner_response(&value))
        && !has_immediate_running_generic_step(preceding)
}

fn check_transcript_plain_done_cached(
    cli_dir: &Path,
    root_session_id: &str,
    state: &Arc<Mutex<SessionState>>,
) -> bool {
    let Some((path, sig)) = resolve_transcript_with_sig(cli_dir, root_session_id) else {
        return false;
    };
    if let Ok(guard) = state.lock() {
        if let Some(cached) = guard.idle_reconcile.cached_transcript_result(&path, sig) {
            return cached;
        }
    }
    let is_plain_done = is_transcript_tail_plain_done(&path);
    if let Ok(mut guard) = state.lock() {
        guard
            .idle_reconcile
            .store_transcript_result(path, sig, is_plain_done);
    }
    is_plain_done
}

/// 锁序严格为 `SessionState` → `RetryCoordinator::inner`，调用方不得在持有 `WatcherControl` 时进入。
fn can_reconcile_stalled_turn(guard: &SessionState) -> bool {
    let active = guard.mapper.is_turn_active() || guard.detached.is_active();
    if !active
        || !guard.pending_permissions.is_empty()
        || guard.transient.has_pending_error()
        || guard.mapper.has_running_non_shell_async_tool()
        || !guard.idle_reconcile.parent_last_work_was_assistant
    {
        return false;
    }
    !guard
        .retry
        .as_ref()
        .and_then(Weak::upgrade)
        .is_some_and(|retry| retry.is_sleeping())
}

fn resolve_stalled_bg_quiet_window(config: &AntigravitySessionConfig) -> Duration {
    #[cfg(test)]
    if let Some(ms) = config.stalled_bg_idle_quiet_window_ms {
        return Duration::from_millis(ms);
    }
    #[cfg(not(test))]
    let _ = config;
    Duration::from_millis(DEFAULT_STALLED_BG_IDLE_QUIET_WINDOW_MS)
}

fn reset_idle_ticks_for_observed(state: &Arc<Mutex<SessionState>>, observed_at: Instant) {
    if let Ok(mut guard) = state.lock() {
        if guard.idle_reconcile.last_activity_at() == Some(observed_at) {
            guard.idle_reconcile.reset_idle_ticks();
        }
    }
}

/// 在不持有 `SessionState` 锁时检查根 `CASCADE_RUN_STATUS_IDLE`、无运行中后代、tasks 静止与
/// transcript 终态正文，全部满足且连续确认后通过二次 CAS 补发合成 `TurnCompleted`。
#[allow(clippy::too_many_arguments)]
pub(super) fn maybe_settle_stalled_background_turn(
    control: &(Mutex<WatcherControl>, Condvar),
    cli_dir: &Path,
    root_session_id: &str,
    descendants: &[DiscoveredSubagent],
    tree_snapshot: Option<&ConversationTreeSnapshot>,
    state: &Arc<Mutex<SessionState>>,
    emitter: &AcpSessionEmitter<SessionState>,
    config: &AntigravitySessionConfig,
    tree_usage: &Arc<Mutex<AntigravityTreeUsageTracker>>,
) {
    let observed_at = {
        let Ok(mut guard) = state.lock() else {
            return;
        };
        let tree_idle_candidate = tree_snapshot.is_some_and(
            ConversationTreeSnapshot::is_root_cascade_idle_without_running_descendants,
        );
        if !tree_idle_candidate || !can_reconcile_stalled_turn(&guard) {
            guard.idle_reconcile.reset_idle_ticks();
            return;
        }
        let Some(observed_at) = guard.idle_reconcile.last_activity_at() else {
            return;
        };
        observed_at
    };

    let tasks_sig = tasks_dir_signature(cli_dir, root_session_id);
    if !check_transcript_plain_done_cached(cli_dir, root_session_id, state) {
        reset_idle_ticks_for_observed(state, observed_at);
        return;
    }

    let quiet_window = resolve_stalled_bg_quiet_window(config);
    let should_settle = {
        let Ok(mut guard) = state.lock() else {
            return;
        };
        if !can_reconcile_stalled_turn(&guard)
            || guard.idle_reconcile.last_activity_at() != Some(observed_at)
        {
            return;
        }
        guard
            .idle_reconcile
            .evaluate_poll(true, tasks_sig, Instant::now(), quiet_window)
    };
    if !should_settle {
        return;
    }

    let snapshot = tree_usage
        .lock()
        .ok()
        .and_then(|mut tracker| tracker.poll_snapshot(cli_dir, root_session_id, descendants));

    let settled = emitter
        .run_and_emit_with(|guard| {
            if !can_reconcile_stalled_turn(guard)
                || guard.idle_reconcile.last_activity_at() != Some(observed_at)
            {
                return (Vec::new(), guard.mapper.next_flush_deadline(), false);
            }
            let Ok(mut ctrl) = control.0.lock() else {
                return (Vec::new(), guard.mapper.next_flush_deadline(), false);
            };
            if ctrl.stopped {
                return (Vec::new(), guard.mapper.next_flush_deadline(), false);
            }
            ctrl.turn_active = false;
            ctrl.detached_active = false;
            guard.detached.clear();
            guard.idle_reconcile.clear();
            guard.transient.clear_error();
            let events =
                complete_detached_mapper_turn_at(&mut guard.mapper, snapshot, Instant::now());
            guard.mapper.turn_open = false;
            (events, guard.mapper.next_flush_deadline(), true)
        })
        .unwrap_or(false);

    if settled {
        if let Some(snap) = snapshot {
            if let Ok(mut tracker) = tree_usage.lock() {
                tracker.note_emitted(snap);
            }
        }
    }
}

#[cfg(test)]
#[path = "idle_turn_reconcile_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "idle_turn_reconcile_tail_tests.rs"]
mod tail_tests;
