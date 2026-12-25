//! Antigravity ACP 瞬时错误识别、可中断退避协调与单轮内自动续跑。

use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

use super::event_mapper::{content_text, METHOD_SESSION_UPDATE};
use super::session::AntigravitySessionConfig;
use super::session_runtime::SessionState;
use crate::types::agent_session_stream::AgentStreamEvent;

#[path = "transient_retry_waiter.rs"]
mod waiter;

pub(super) use waiter::spawn_prompt_waiter;

pub(crate) const TRANSIENT_ERROR_EXHAUSTED_CODE: &str = "transient_error_exhausted";
pub(super) const DEFAULT_RETRY_DELAYS_MS: &[u64] = &[2_000, 5_000, 10_000];
pub(super) const RETRY_CONTINUATION_PROMPT: &str = "The previous model request was interrupted by a transient backend error. Please continue directly from where you left off without repeating already completed steps.";

/// 判定单条 `agent_message_chunk` 原始文本增量是否为可自动重试的上游瞬时错误提示。
///
/// 只匹配单块纯警告文本，避免正文引用错误消息或配额/模型配置错误触发误重试。
pub(crate) fn detect_retryable_transient_error(delta: &str) -> Option<String> {
    let trimmed = delta.trim();
    if trimmed.is_empty() || trimmed.contains('\n') || trimmed.contains('\r') {
        return None;
    }
    let body = trimmed.strip_prefix("⚠ ")?;
    let retryable = matches!(
        body,
        "NOT_FOUND (code 404): Requested entity was not found."
            | "NOT_FOUND (code 404): Requested entity was not found"
            | "There was a network issue connecting to the server, please try again."
            | "There was a network issue connecting to the server, please try again"
    ) || body.starts_with("Our servers are experiencing high traffic right now")
        || body.starts_with("UNAVAILABLE (code 503):");
    retryable.then(|| trimmed.to_string())
}

/// 跟踪主会话当前 `session/prompt` 最近收到的可重试瞬时错误与取消意图。
#[derive(Default)]
pub(super) struct TransientTurnState {
    last_error: Option<String>,
    cancel_requested_turn_id: Option<String>,
}

impl TransientTurnState {
    pub(super) fn begin_turn(&mut self) {
        self.last_error = None;
        self.cancel_requested_turn_id = None;
    }

    pub(super) fn on_steer(&mut self) {
        self.begin_turn();
    }

    pub(super) fn clear_error(&mut self) {
        self.last_error = None;
    }

    pub(super) fn mark_cancel_requested(&mut self, turn_id: String) {
        self.cancel_requested_turn_id = Some(turn_id);
    }

    pub(super) fn is_cancel_requested(&self, turn_id: &str) -> bool {
        self.cancel_requested_turn_id.as_deref() == Some(turn_id)
    }

    pub(super) fn take_error(&mut self) -> Option<String> {
        self.last_error.take()
    }

    pub(super) fn has_pending_error(&self) -> bool {
        self.last_error.is_some()
    }

    /// 观察主会话通知；子会话消息完全隔离，仅父会话正文/思考/工具进展会更新或清除标记。
    pub(super) fn observe_notification(&mut self, is_child: bool, method: &str, params: &Value) {
        if is_child || method != METHOD_SESSION_UPDATE {
            return;
        }
        let update = params.get("update").unwrap_or(&Value::Null);
        match update.get("sessionUpdate").and_then(Value::as_str) {
            Some("agent_message_chunk") => {
                if let Some(delta) = content_text(update) {
                    self.last_error = detect_retryable_transient_error(&delta);
                }
            }
            Some("agent_thought_chunk" | "tool_call" | "tool_call_update") => {
                self.last_error = None
            }
            _ => {}
        }
    }
}

#[derive(Default)]
struct RetryCoordinatorState {
    sleeping: Option<(String, u64)>,
    wake_seq: u64,
    shutdown: bool,
}

impl RetryCoordinatorState {
    fn matches_entry(&self, turn_id: &str, prompt_gen: u64) -> bool {
        matches!(self.sleeping.as_ref(), Some((id, gen)) if id == turn_id && *gen == prompt_gen)
    }
}

/// 可中断退避协调器；锁序严格为 `SessionState` → `RetryCoordinator::inner`。
#[derive(Default)]
pub(super) struct RetryCoordinator {
    inner: Mutex<RetryCoordinatorState>,
    cvar: Condvar,
}

impl RetryCoordinator {
    /// 须在持有 `SessionState` 锁期间调用，使退避登记与取消检查原子衔接。
    pub(super) fn enter_backoff(&self, turn_id: &str, prompt_gen: u64) -> Option<u64> {
        let mut guard = self.inner.lock().ok()?;
        if guard.shutdown {
            return None;
        }
        guard.sleeping = Some((turn_id.to_string(), prompt_gen));
        Some(guard.wake_seq)
    }

    /// 在释放 `SessionState` 锁后阻塞等待退避；被取消、插话或关闭唤醒时返回 `false`。
    pub(super) fn wait_backoff(
        &self,
        delay: Duration,
        turn_id: &str,
        prompt_gen: u64,
        wake_seq: u64,
    ) -> bool {
        let deadline = Instant::now() + delay;
        let Ok(mut guard) = self.inner.lock() else {
            return false;
        };
        loop {
            let matches_entry = guard.matches_entry(turn_id, prompt_gen);
            if guard.shutdown || guard.wake_seq != wake_seq || !matches_entry {
                if matches_entry {
                    guard.sleeping = None;
                }
                return false;
            }
            let now = Instant::now();
            if now >= deadline {
                return true;
            }
            let Ok((next, _)) = self.cvar.wait_timeout(guard, deadline - now) else {
                return false;
            };
            guard = next;
        }
    }

    pub(super) fn cancel_sleeping_turn(&self, turn_id: &str) -> bool {
        let mut hit = false;
        if let Ok(mut guard) = self.inner.lock() {
            if matches!(guard.sleeping.as_ref(), Some((id, _)) if id == turn_id) {
                hit = true;
                guard.wake_seq = guard.wake_seq.saturating_add(1);
                guard.sleeping = None;
            }
        }
        if hit {
            self.cvar.notify_all();
        }
        hit
    }

    fn wake_inner(&self, shutdown: bool) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.shutdown |= shutdown;
            guard.wake_seq = guard.wake_seq.saturating_add(1);
            guard.sleeping = None;
        }
        self.cvar.notify_all();
    }

    pub(super) fn notify_superseded(&self) {
        self.wake_inner(false);
    }

    pub(super) fn notify_shutdown(&self) {
        self.wake_inner(true);
    }

    pub(super) fn clear_sleeping_if(&self, turn_id: &str, prompt_gen: u64) {
        if let Ok(mut guard) = self.inner.lock() {
            if guard.matches_entry(turn_id, prompt_gen) {
                guard.sleeping = None;
            }
        }
    }

    pub(super) fn is_shutdown(&self) -> bool {
        self.inner.lock().map(|g| g.shutdown).unwrap_or(true)
    }

    pub(super) fn is_sleeping(&self) -> bool {
        self.inner
            .lock()
            .map(|g| g.sleeping.is_some())
            .unwrap_or(false)
    }
}

/// 取消活跃父 Turn：若正处于退避睡眠期直接收口并返回 `TurnCanceled`（含尾帧），否则登记取消意图。
pub(super) fn prepare_parent_turn_cancel(
    state: &mut SessionState,
    retry: &RetryCoordinator,
    now: Instant,
) -> Option<Vec<AgentStreamEvent>> {
    let turn_id = state.mapper.current_turn_id()?;
    if retry.cancel_sleeping_turn(&turn_id) {
        state.transient.clear_error();
        return Some(state.mapper.on_cancel_at(now));
    }
    state.transient.mark_cancel_requested(turn_id);
    None
}

pub(super) fn resolve_retry_delays_ms(config: &AntigravitySessionConfig) -> Vec<u64> {
    #[cfg(test)]
    if let Some(delays) = config.transient_retry_delays_ms.as_ref() {
        return delays.clone();
    }
    #[cfg(not(test))]
    let _ = config;
    DEFAULT_RETRY_DELAYS_MS.to_vec()
}

#[cfg(test)]
#[path = "transient_retry_tests.rs"]
mod tests;
