//! Antigravity ACP 活跃 Turn 阻塞等待、可中断退避重试与重试耗尽收尾（`transient_retry` 私有子模块）。

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::{
    resolve_retry_delays_ms, RetryCoordinator, RETRY_CONTINUATION_PROMPT,
    TRANSIENT_ERROR_EXHAUSTED_CODE,
};
use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::antigravity_streaming::session::AntigravitySessionConfig;
use crate::agent::antigravity_streaming::session_runtime::{
    prompt_failure_message, SessionState, SESSION_PROMPT_METHOD,
};
use crate::agent::antigravity_streaming::subagent_watcher::SubagentWatcher;
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport, PendingRpcResponse,
};
use crate::agent::session_token_usage::SessionTokenUsage;
use crate::types::agent_session_stream::AgentStreamEvent;

enum PromptWaitDecision {
    Settled {
        finished: bool,
        completed: bool,
        snapshot: Option<SessionTokenUsage>,
    },
    Retry(Duration, u64, String),
}

#[allow(clippy::too_many_arguments)]
pub(in crate::agent::antigravity_streaming) fn spawn_prompt_waiter(
    pending: PendingRpcResponse,
    emitter: AcpSessionEmitter<SessionState>,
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
            emitter: &emitter,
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
    emitter: &'a AcpSessionEmitter<SessionState>,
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
            match self.evaluate_and_emit_outcome(result, tree_snapshot, prompt_gen, retry_attempt) {
                PromptWaitDecision::Settled {
                    finished,
                    completed,
                    snapshot,
                } => {
                    self.notify_settled(finished, completed, snapshot);
                    return;
                }
                PromptWaitDecision::Retry(delay, wake_seq, session_id) => {
                    if !self
                        .retry
                        .wait_backoff(delay, self.local_turn_id, prompt_gen, wake_seq)
                    {
                        self.flush_canceled_after_backoff(prompt_gen);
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

    fn evaluate_and_emit_outcome(
        &self,
        result: Result<Value, AntigravityStreamingError>,
        tree_snapshot: Option<SessionTokenUsage>,
        prompt_gen: u64,
        retry_attempt: usize,
    ) -> PromptWaitDecision {
        self.emitter
            .run_and_emit_with(|guard| {
                let now = Instant::now();
                let value = match result {
                    Ok(value) => value,
                    Err(error) => {
                        guard.transient.clear_error();
                        if self.retry.is_shutdown() {
                            return (
                                Vec::new(),
                                guard.mapper.next_flush_deadline(),
                                PromptWaitDecision::Settled {
                                    finished: false,
                                    completed: false,
                                    snapshot: None,
                                },
                            );
                        }
                        let msg = prompt_failure_message(&error, self.transport);
                        let events = self.fail_events(guard, prompt_gen, msg, None, now);
                        return (
                            events.clone(),
                            guard.mapper.next_flush_deadline(),
                            settled_decision(&events, None),
                        );
                    }
                };
                if !guard.mapper.is_turn_active()
                    || guard.mapper.current_turn_id().as_deref() != Some(self.local_turn_id)
                {
                    return (
                        Vec::new(),
                        guard.mapper.next_flush_deadline(),
                        PromptWaitDecision::Settled {
                            finished: false,
                            completed: false,
                            snapshot: None,
                        },
                    );
                }
                if prompt_gen != guard.mapper.active_prompt_gen() {
                    guard.mapper.record_retry_attempt_usage(&value);
                    return (
                        Vec::new(),
                        guard.mapper.next_flush_deadline(),
                        PromptWaitDecision::Settled {
                            finished: false,
                            completed: false,
                            snapshot: None,
                        },
                    );
                }

                let stop_reason = value.get("stopReason").and_then(Value::as_str);
                let transient_error = guard.transient.take_error();
                let is_transient_end_turn = stop_reason == Some("end_turn")
                    && !guard.mapper.has_pending_question()
                    && transient_error.is_some();

                if !is_transient_end_turn {
                    let events = guard.mapper.on_prompt_result_for_gen_with_tree_usage_at(
                        self.local_turn_id,
                        prompt_gen,
                        &value,
                        tree_snapshot,
                        now,
                    );
                    let decision = settled_decision(&events, tree_snapshot);
                    return (events, guard.mapper.next_flush_deadline(), decision);
                }

                let err_text = transient_error.unwrap_or_default();
                if guard.transient.is_cancel_requested(self.local_turn_id) {
                    let events = guard.mapper.on_cancel_at(now);
                    let decision = settled_decision(&events, None);
                    return (events, guard.mapper.next_flush_deadline(), decision);
                }
                if self.retry.is_shutdown() {
                    return (
                        Vec::new(),
                        guard.mapper.next_flush_deadline(),
                        PromptWaitDecision::Settled {
                            finished: false,
                            completed: false,
                            snapshot: None,
                        },
                    );
                }
                if let Some(delay_ms) = self
                    .delays_ms
                    .get(retry_attempt)
                    .copied()
                    .filter(|_| !self.transport.is_closed())
                {
                    if let Some(session_id) = guard.session_id.clone() {
                        if let Some(wake_seq) =
                            self.retry.enter_backoff(self.local_turn_id, prompt_gen)
                        {
                            guard.mapper.record_retry_attempt_usage(&value);
                            return (
                                Vec::new(),
                                guard.mapper.next_flush_deadline(),
                                PromptWaitDecision::Retry(
                                    Duration::from_millis(delay_ms),
                                    wake_seq,
                                    session_id,
                                ),
                            );
                        }
                    }
                }

                let error = format_exhausted_error(retry_attempt, &err_text);
                let events = self.fail_events(
                    guard,
                    prompt_gen,
                    error,
                    Some(TRANSIENT_ERROR_EXHAUSTED_CODE),
                    now,
                );
                let decision = settled_decision(&events, None);
                (events, guard.mapper.next_flush_deadline(), decision)
            })
            .unwrap_or(PromptWaitDecision::Settled {
                finished: false,
                completed: false,
                snapshot: None,
            })
    }

    fn flush_canceled_after_backoff(&self, prompt_gen: u64) {
        let settled = self.emitter.run_and_emit_with(|guard| {
            self.retry.clear_sleeping_if(self.local_turn_id, prompt_gen);
            if self.retry.is_shutdown()
                || !owns_active_prompt(guard, self.local_turn_id, prompt_gen)
                || !guard.transient.is_cancel_requested(self.local_turn_id)
            {
                return (Vec::new(), guard.mapper.next_flush_deadline(), false);
            }
            guard.transient.clear_error();
            let cancel_events = guard.mapper.on_cancel_at(Instant::now());
            let finished = !cancel_events.is_empty();
            (cancel_events, guard.mapper.next_flush_deadline(), finished)
        });
        if settled == Some(true) {
            self.watcher.notify_turn_finished();
        }
    }

    fn dispatch_retry(
        &self,
        prompt_gen: u64,
        session_id: &str,
    ) -> Option<(PendingRpcResponse, u64)> {
        let mut notify_finished = false;
        let out = self
            .emitter
            .run_and_emit_with(|guard| {
                self.retry.clear_sleeping_if(self.local_turn_id, prompt_gen);
                if self.retry.is_shutdown()
                    || !owns_active_prompt(guard, self.local_turn_id, prompt_gen)
                {
                    return (Vec::new(), guard.mapper.next_flush_deadline(), None);
                }
                let now = Instant::now();
                if guard.transient.is_cancel_requested(self.local_turn_id) {
                    guard.transient.clear_error();
                    let cancel_events = guard.mapper.on_cancel_at(now);
                    notify_finished = !cancel_events.is_empty();
                    return (cancel_events, guard.mapper.next_flush_deadline(), None);
                }
                match self.transport.start_request(
                    SESSION_PROMPT_METHOD,
                    json!({
                        "sessionId": session_id,
                        "prompt": [{ "type": "text", "text": RETRY_CONTINUATION_PROMPT }],
                    }),
                ) {
                    Ok(pending) => {
                        guard.transient.clear_error();
                        let (next_gen, flushed) = guard.mapper.begin_steer_at(now);
                        (
                            flushed,
                            guard.mapper.next_flush_deadline(),
                            Some((pending, next_gen)),
                        )
                    }
                    Err(error) => {
                        let msg = prompt_failure_message(&error, self.transport);
                        let events = self.fail_events(guard, prompt_gen, msg, None, now);
                        notify_finished = !events.is_empty();
                        (events, guard.mapper.next_flush_deadline(), None)
                    }
                }
            })
            .flatten();
        if notify_finished {
            self.watcher.notify_turn_finished();
        }
        out
    }

    fn fail_events(
        &self,
        guard: &mut SessionState,
        prompt_gen: u64,
        message: String,
        failure_code: Option<&str>,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let mut events =
            guard
                .mapper
                .on_prompt_error_for_gen_at(self.local_turn_id, prompt_gen, message, now);
        if let Some(failure_code) = failure_code {
            for event in &mut events {
                if let AgentStreamEvent::TurnFailed { code, .. } = event {
                    *code = Some(failure_code.to_string());
                }
            }
        }
        events
    }

    fn notify_settled(
        &self,
        finished: bool,
        completed: bool,
        tree_snapshot: Option<SessionTokenUsage>,
    ) {
        if let (true, Some(snapshot)) = (completed, tree_snapshot) {
            self.watcher.note_tree_usage_emitted(snapshot);
        }
        if finished {
            self.watcher.notify_turn_finished();
        }
    }
}

fn settled_decision(
    events: &[AgentStreamEvent],
    snapshot: Option<SessionTokenUsage>,
) -> PromptWaitDecision {
    let finished = !events.is_empty();
    let completed = events
        .iter()
        .any(|e| matches!(e, AgentStreamEvent::TurnCompleted { .. }));
    PromptWaitDecision::Settled {
        finished,
        completed,
        snapshot,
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
