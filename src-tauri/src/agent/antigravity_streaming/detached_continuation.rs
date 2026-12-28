//! Antigravity ACP 无在途 `session/prompt` RPC 续跑（Detached Continuation）状态机与收口协调。

use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

use super::event_mapper::{content_text, AntigravityStreamMapper, METHOD_SESSION_UPDATE};
use super::idle_turn_reconcile::maybe_settle_stalled_background_turn;
use super::session::AntigravitySessionConfig;
use super::session_runtime::SessionState;
use super::subagent_discovery::{ConversationTreeSnapshot, DiscoveredSubagent};
use super::subagent_watcher::{SubagentWatcher, WatcherControl};
use super::transcript_usage::AntigravityTreeUsageTracker;
use super::transient_retry::{detect_retryable_transient_error, RetryCoordinator};
use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::session_token_usage::SessionTokenUsage;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};

pub(super) const DEFAULT_DETACHED_QUIET_WINDOW_MS: u64 = 2_000;
pub(super) const DETACHED_IDLE_TICKS_TO_SETTLE: u8 = 2;

/// 跟踪脱离 `session/prompt` RPC 的后台续跑活跃态与空闲防抖计数。
#[derive(Debug, Default)]
pub(super) struct DetachedContinuationState {
    active: bool,
    last_activity_at: Option<Instant>,
    consecutive_idle_ticks: u8,
}

impl DetachedContinuationState {
    pub(super) fn is_active(&self) -> bool {
        self.active
    }

    pub(super) fn last_activity_at(&self) -> Option<Instant> {
        self.last_activity_at
    }

    /// 记录主会话活跃事件；首次从非活跃激活时返回 `true`。
    pub(super) fn record_activity(&mut self, now: Instant) -> bool {
        let was_active = self.active;
        self.active = true;
        self.last_activity_at = Some(now);
        self.consecutive_idle_ticks = 0;
        !was_active
    }

    /// 若当前处于 detached continuation，消费并清零状态，返回 `true`。
    pub(super) fn take_active(&mut self) -> bool {
        let was_active = self.active;
        self.clear();
        was_active
    }

    pub(super) fn clear(&mut self) {
        self.active = false;
        self.last_activity_at = None;
        self.consecutive_idle_ticks = 0;
    }

    pub(super) fn reset_idle_ticks(&mut self) {
        self.consecutive_idle_ticks = 0;
    }

    /// 评估一次后台轮询是否满足静默收口条件：仅在活跃、整树确认空闲（`Some(false)`）
    /// 且距最近主会话活跃已过静默窗时累加计数，达到防抖阈值返回 `true`。
    pub(super) fn evaluate_idle_poll(
        &mut self,
        tree_running: Option<bool>,
        now: Instant,
        quiet_window: Duration,
    ) -> bool {
        let quiet_elapsed = self
            .last_activity_at
            .is_some_and(|at| now.saturating_duration_since(at) >= quiet_window);
        if !self.active || tree_running != Some(false) || !quiet_elapsed {
            self.consecutive_idle_ticks = 0;
            return false;
        }
        self.consecutive_idle_ticks = self.consecutive_idle_ticks.saturating_add(1);
        self.consecutive_idle_ticks >= DETACHED_IDLE_TICKS_TO_SETTLE
    }
}

/// 将活跃 `session/prompt` 退避轮次交接给 Detached Continuation：关闭 `turn_open`，保留 `turn_id` 与暂存用量。
pub(super) fn handoff_mapper_to_detached(mapper: &mut AntigravityStreamMapper) {
    mapper.turn_open = false;
}

/// 结算 Detached Continuation：先刷残留尾帧，再汇总用量构造合成 `TurnCompleted`。
pub(super) fn complete_detached_mapper_turn_at(
    mapper: &mut AntigravityStreamMapper,
    tree_snapshot: Option<SessionTokenUsage>,
    now: Instant,
) -> Vec<AgentStreamEvent> {
    let mut events = mapper.flush_pending_at(now);
    let usage = mapper.usage.on_detached_completion(tree_snapshot);
    events.push(AgentStreamEvent::TurnCompleted {
        turn_id: mapper.turn_id.clone(),
        usage,
        stop_reason: None,
        subtype: None,
    });
    events
}

#[cfg(test)]
pub(super) fn complete_detached_mapper_turn(
    mapper: &mut AntigravityStreamMapper,
    tree_snapshot: Option<SessionTokenUsage>,
) -> AgentStreamEvent {
    complete_detached_mapper_turn_at(mapper, tree_snapshot, Instant::now())
        .into_iter()
        .rfind(|e| matches!(e, AgentStreamEvent::TurnCompleted { .. }))
        .expect("TurnCompleted emitted")
}

pub(super) fn detached_turn_id(mapper: &AntigravityStreamMapper) -> Option<String> {
    mapper.turn_id.clone()
}

/// 判断已映射事件流是否包含主会话活跃产出（与 `agent_event_broadcaster` 的 `ContinueRunning` 口径对齐）。
pub(super) fn stream_events_indicate_parent_active_work(events: &[AgentStreamEvent]) -> bool {
    events.iter().any(|event| match event {
        AgentStreamEvent::Timeline { item, .. } => match item {
            AgentTimelineItem::AssistantMessage {
                subagent_id: None, ..
            }
            | AgentTimelineItem::Reasoning {
                subagent_id: None, ..
            } => true,
            AgentTimelineItem::ToolCall {
                status: ToolCallStatus::Running,
                detail,
                subagent_id: None,
                ..
            } => !matches!(detail, ToolCallDetail::CollabAgent { .. }),
            _ => false,
        },
        AgentStreamEvent::TimelineDelta(delta) => delta.subagent_id.is_none(),
        _ => false,
    })
}

/// 即使主会话 chunk 在 80ms 节流窗内未立即产出事件，也视为活跃产出刷新 detached 心跳。
fn is_parent_active_work_notification(method: &str, params: &Value) -> bool {
    if method != METHOD_SESSION_UPDATE {
        return false;
    }
    let update = params.get("update").unwrap_or(&Value::Null);
    match update.get("sessionUpdate").and_then(Value::as_str) {
        Some("agent_message_chunk" | "agent_thought_chunk") => content_text(update).is_some(),
        _ => false,
    }
}

/// 判断主会话通知是否代表后台自恢复进展（而非可重试瞬时错误警告或无关元事件）。
pub(super) fn is_parent_self_recovery_notification(method: &str, params: &Value) -> bool {
    if method != METHOD_SESSION_UPDATE {
        return false;
    }
    let update = params.get("update").unwrap_or(&Value::Null);
    match update.get("sessionUpdate").and_then(Value::as_str) {
        Some("agent_thought_chunk" | "tool_call" | "tool_call_update") => true,
        Some("agent_message_chunk") => content_text(update)
            .is_some_and(|delta| detect_retryable_transient_error(&delta).is_none()),
        _ => false,
    }
}

/// 在持 `SessionState` 锁期间协调通知驱动的退避自恢复交接与 Detached 激活/续活。
pub(super) fn observe_parent_notification_lifecycle(
    guard: &mut SessionState,
    watcher: &SubagentWatcher,
    retry: &RetryCoordinator,
    is_child: bool,
    method: &str,
    params: &Value,
    events: &[AgentStreamEvent],
) {
    if is_child {
        return;
    }
    let finished_running_tool = guard.mapper.take_finished_running_tool();
    if guard.mapper.is_turn_active() && is_parent_self_recovery_notification(method, params) {
        if let Some(turn_id) = guard.mapper.current_turn_id() {
            if retry.cancel_sleeping_turn(&turn_id) {
                guard.transient.clear_error();
                handoff_mapper_to_detached(&mut guard.mapper);
                guard.detached.record_activity(Instant::now());
                watcher.handoff_turn_to_detached();
                return;
            }
        }
    }
    if !guard.mapper.is_turn_active()
        && (finished_running_tool
            || stream_events_indicate_parent_active_work(events)
            || is_parent_active_work_notification(method, params))
    {
        if guard.detached.record_activity(Instant::now()) {
            watcher.set_detached_active(true);
        }
    }
}

fn resolve_detached_quiet_window(config: &AntigravitySessionConfig) -> Duration {
    #[cfg(test)]
    if let Some(ms) = config.detached_quiet_window_ms {
        return Duration::from_millis(ms);
    }
    #[cfg(not(test))]
    let _ = config;
    Duration::from_millis(DEFAULT_DETACHED_QUIET_WINDOW_MS)
}

/// 在不持有 `SessionState` 锁时检查静默窗与整树空闲态，确认可收口后二次 CAS 补发 `TurnCompleted`；
/// 若仍处于残留后台任务导致的 `CASCADE_RUN_STATUS_IDLE + not_fully_idle=1`，则委派给 `idle_turn_reconcile`。
#[allow(clippy::too_many_arguments)]
pub(super) fn maybe_settle_detached_continuation(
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
    let tree_running = tree_snapshot.and_then(ConversationTreeSnapshot::is_tree_running);
    let observed_at = {
        let Ok(mut guard) = state.lock() else {
            return;
        };
        let detached_running = guard.detached.is_active() && !guard.mapper.is_turn_active();
        if !detached_running || tree_running != Some(false) {
            if detached_running {
                guard.detached.reset_idle_ticks();
            }
            drop(guard);
            maybe_settle_stalled_background_turn(
                control,
                cli_dir,
                root_session_id,
                descendants,
                tree_snapshot,
                state,
                emitter,
                config,
                tree_usage,
            );
            return;
        }
        let Some(observed_at) = guard.detached.last_activity_at() else {
            return;
        };
        observed_at
    };

    let quiet_window = resolve_detached_quiet_window(config);
    if Instant::now().saturating_duration_since(observed_at) < quiet_window {
        if let Ok(mut guard) = state.lock() {
            if guard.detached.last_activity_at() == Some(observed_at) {
                guard.detached.reset_idle_ticks();
            }
        }
        return;
    }

    let should_settle = {
        let Ok(mut guard) = state.lock() else {
            return;
        };
        if !guard.detached.is_active()
            || guard.mapper.is_turn_active()
            || guard.detached.last_activity_at() != Some(observed_at)
        {
            return;
        }
        guard
            .detached
            .evaluate_idle_poll(tree_running, Instant::now(), quiet_window)
    };
    if !should_settle {
        maybe_settle_stalled_background_turn(
            control,
            cli_dir,
            root_session_id,
            descendants,
            tree_snapshot,
            state,
            emitter,
            config,
            tree_usage,
        );
        return;
    }

    let snapshot = tree_usage
        .lock()
        .ok()
        .and_then(|mut tracker| tracker.poll_snapshot(cli_dir, root_session_id, descendants));

    let settled = emitter
        .run_and_emit_with(|guard| {
            if !guard.detached.is_active()
                || guard.mapper.is_turn_active()
                || guard.detached.last_activity_at() != Some(observed_at)
            {
                return (Vec::new(), guard.mapper.next_flush_deadline(), false);
            }
            let Ok(mut ctrl) = control.0.lock() else {
                return (Vec::new(), guard.mapper.next_flush_deadline(), false);
            };
            if ctrl.stopped {
                return (Vec::new(), guard.mapper.next_flush_deadline(), false);
            }
            ctrl.detached_active = false;
            guard.detached.clear();
            let events =
                complete_detached_mapper_turn_at(&mut guard.mapper, snapshot, Instant::now());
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
#[path = "detached_continuation_tests.rs"]
mod tests;
