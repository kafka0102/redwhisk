//! Antigravity ACP 活跃 Turn 阻塞等待、可中断退避重试与重试耗尽收尾（`transient_retry` 私有子模块）。

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::{json, Value};

use super::{
    resolve_retry_delays_ms, RetryCoordinator, RETRY_CONTINUATION_PROMPT,
    TRANSIENT_ERROR_EXHAUSTED_CODE,
};
use crate::agent::antigravity_streaming::session::AntigravitySessionConfig;
use crate::agent::antigravity_streaming::session_runtime::{
    emit, prompt_failure_message, SessionState, SESSION_PROMPT_METHOD,
};
use crate::agent::antigravity_streaming::subagent_watcher::SubagentWatcher;
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport, PendingRpcResponse,
};
use crate::agent::session_token_usage::SessionTokenUsage;
use crate::types::agent_session_stream::AgentStreamEvent;

enum PromptWaitDecision {
    Settled(Vec<AgentStreamEvent>, Option<SessionTokenUsage>),
    Retry(Duration, u64, String),
}

pub(in crate::agent::antigravity_streaming) fn spawn_prompt_waiter(
    pending: PendingRpcResponse,
    state: Arc<Mutex<SessionState>>,
    config: AntigravitySessionConfig,
    transport: AntigravityStreamingTransport,
    watcher: Arc<SubagentWatcher>,
    retry: Arc<RetryCoordinator>,
    local_turn_id: String,
    prompt_gen: u64,
) {
    std::thread::spawn(move || {
        let delays_ms = resolve_retry_delays_ms(&config);
        PromptWaiter {
            state: &state,
            config: &config,
            transport: &transport,
            watcher: &watcher,
            retry: &retry,
            local_turn_id: &local_turn_id,
            delays_ms: &delays_ms,
        }
        .run(pending, prompt_gen);
    });
}

struct PromptWaiter<'a> {
    state: &'a Arc<Mutex<SessionState>>,
    config: &'a AntigravitySessionConfig,
    transport: &'a AntigravityStreamingTransport,
    watcher: &'a SubagentWatcher,
    retry: &'a RetryCoordinator,
    local_turn_id: &'a str,
    delays_ms: &'a [u64],
}

impl PromptWaiter<'_> {
    fn run(&self, mut pending: PendingRpcResponse, mut prompt_gen: u64) {
        let mut retry_attempt = 0usize;
        loop {
            let result = pending.wait();
            let tree_snapshot = result
                .is_ok()
                .then(|| self.watcher.poll_tree_usage_snapshot())
                .flatten();
            match self.evaluate_outcome(result, tree_snapshot, prompt_gen, retry_attempt) {
                PromptWaitDecision::Settled(events, snapshot) => {
                    self.settle(events, snapshot);
                    return;
                }
                PromptWaitDecision::Retry(delay, wake_seq, session_id) => {
                    if !self
                        .retry
                        .wait_backoff(delay, self.local_turn_id, prompt_gen, wake_seq)
                    {
                        let _ = self.take_uncanceled_after_backoff(prompt_gen);
                        return;
                    }
                    let Some((next, next_gen)) = self.dispatch_retry(prompt_gen, &session_id)
                    else {
                        return;
                    };
                    pending = next;
                    prompt_gen = next_gen;
                    retry_attempt += 1;
                }
            }
        }
    }

    fn evaluate_outcome(
        &self,
        result: Result<Value, AntigravityStreamingError>,
        tree_snapshot: Option<SessionTokenUsage>,
        prompt_gen: u64,
        retry_attempt: usize,
    ) -> PromptWaitDecision {
        let Ok(mut guard) = self.state.lock() else {
            return PromptWaitDecision::Settled(Vec::new(), None);
        };
        let value = match result {
            Ok(value) => value,
            Err(error) => {
                guard.transient.clear_error();
                let msg = prompt_failure_message(&error, self.transport);
                return PromptWaitDecision::Settled(
                    self.fail_events(&mut guard, prompt_gen, msg, None),
                    None,
                );
            }
        };
        if !guard.mapper.is_turn_active()
            || guard.mapper.current_turn_id().as_deref() != Some(self.local_turn_id)
        {
            return PromptWaitDecision::Settled(Vec::new(), None);
        }
        if prompt_gen != guard.mapper.active_prompt_gen() {
            guard.mapper.record_retry_attempt_usage(&value);
            return PromptWaitDecision::Settled(Vec::new(), None);
        }

        let stop_reason = value.get("stopReason").and_then(Value::as_str);
        let transient_error = guard.transient.take_error();
        let is_transient_end_turn = stop_reason == Some("end_turn")
            && !guard.mapper.has_pending_question()
            && transient_error.is_some();

        if !is_transient_end_turn {
            let events = guard.mapper.on_prompt_result_for_gen_with_tree_usage(
                self.local_turn_id,
                prompt_gen,
                &value,
                tree_snapshot,
            );
            return PromptWaitDecision::Settled(events, tree_snapshot);
        }

        let err_text = transient_error.unwrap_or_default();
        if guard.transient.is_cancel_requested(self.local_turn_id) {
            return PromptWaitDecision::Settled(
                guard.mapper.on_cancel().into_iter().collect(),
                None,
            );
        }
        if self.retry.is_shutdown() {
            return PromptWaitDecision::Settled(Vec::new(), None);
        }
        if let Some(delay_ms) = self
            .delays_ms
            .get(retry_attempt)
            .copied()
            .filter(|_| !self.transport.is_closed())
        {
            if let Some(session_id) = guard.session_id.clone() {
                if let Some(wake_seq) = self.retry.enter_backoff(self.local_turn_id, prompt_gen) {
                    guard.mapper.record_retry_attempt_usage(&value);
                    return PromptWaitDecision::Retry(
                        Duration::from_millis(delay_ms),
                        wake_seq,
                        session_id,
                    );
                }
            }
        }

        let error = format_exhausted_error(retry_attempt, &err_text);
        let events = self.fail_events(
            &mut guard,
            prompt_gen,
            error,
            Some(TRANSIENT_ERROR_EXHAUSTED_CODE),
        );
        PromptWaitDecision::Settled(events, None)
    }

    fn take_uncanceled_after_backoff(
        &self,
        prompt_gen: u64,
    ) -> Option<MutexGuard<'_, SessionState>> {
        let Ok(mut guard) = self.state.lock() else {
            self.retry.clear_sleeping_if(self.local_turn_id, prompt_gen);
            return None;
        };
        self.retry.clear_sleeping_if(self.local_turn_id, prompt_gen);
        if self.retry.is_shutdown() || !owns_active_prompt(&guard, self.local_turn_id, prompt_gen) {
            return None;
        }
        if guard.transient.is_cancel_requested(self.local_turn_id) {
            guard.transient.clear_error();
            let cancel_events: Vec<_> = guard.mapper.on_cancel().into_iter().collect();
            drop(guard);
            self.settle(cancel_events, None);
            return None;
        }
        Some(guard)
    }

    fn dispatch_retry(
        &self,
        prompt_gen: u64,
        session_id: &str,
    ) -> Option<(PendingRpcResponse, u64)> {
        let mut guard = self.take_uncanceled_after_backoff(prompt_gen)?;
        match self.transport.start_request(
            SESSION_PROMPT_METHOD,
            json!({
                "sessionId": session_id,
                "prompt": [{ "type": "text", "text": RETRY_CONTINUATION_PROMPT }],
            }),
        ) {
            Ok(pending) => {
                guard.transient.clear_error();
                Some((pending, guard.mapper.begin_steer()))
            }
            Err(error) => {
                let msg = prompt_failure_message(&error, self.transport);
                let events = self.fail_events(&mut guard, prompt_gen, msg, None);
                drop(guard);
                self.settle(events, None);
                None
            }
        }
    }

    fn fail_events(
        &self,
        guard: &mut SessionState,
        prompt_gen: u64,
        message: String,
        failure_code: Option<&str>,
    ) -> Vec<AgentStreamEvent> {
        let mut events =
            guard
                .mapper
                .on_prompt_error_for_gen(self.local_turn_id, prompt_gen, message);
        if let Some(failure_code) = failure_code {
            for event in &mut events {
                if let AgentStreamEvent::TurnFailed { code, .. } = event {
                    *code = Some(failure_code.to_string());
                }
            }
        }
        events
    }

    fn settle(&self, events: Vec<AgentStreamEvent>, tree_snapshot: Option<SessionTokenUsage>) {
        let finished = !events.is_empty();
        let completed = events
            .iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnCompleted { .. }));
        for event in events {
            emit(self.config, event);
        }
        if let (true, Some(snapshot)) = (completed, tree_snapshot) {
            self.watcher.note_tree_usage_emitted(snapshot);
        }
        if finished {
            self.watcher.notify_turn_finished();
        }
    }
}

fn owns_active_prompt(guard: &SessionState, turn_id: &str, prompt_gen: u64) -> bool {
    guard.mapper.is_turn_active()
        && guard.mapper.current_turn_id().as_deref() == Some(turn_id)
        && guard.mapper.active_prompt_gen() == prompt_gen
}

fn format_exhausted_error(retries_attempted: usize, err_text: &str) -> String {
    if retries_attempted == 0 {
        format!("antigravity transient error: {err_text}")
    } else {
        format!(
            "antigravity transient error persisted after {retries_attempted} automatic retries: {err_text}"
        )
    }
}
