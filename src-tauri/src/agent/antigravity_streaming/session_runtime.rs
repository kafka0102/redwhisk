//! Antigravity ACP 会话运行时状态、事件回调与权限挂起管理。

use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::{json, Value};

use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::antigravity_streaming::detached_continuation::{
    detached_turn_id, observe_parent_notification_lifecycle,
};
use crate::agent::antigravity_streaming::pending_question::cancel_question_before_image_prompt;
use crate::agent::antigravity_streaming::prompt::build_prompt_blocks;
use crate::agent::antigravity_streaming::session::AntigravitySessionConfig;
use crate::agent::antigravity_streaming::session_control::apply_catalog_notification;
pub(super) use crate::agent::antigravity_streaming::session_emitter::{
    append_stderr_tail, canonical_cwd, emit, now_ms, prompt_failure_message, timeline_event,
    SessionState,
};
pub(super) use crate::agent::antigravity_streaming::session_permission::{
    cancel_pending_permissions, handle_server_request, resolve_permission_request,
};
use crate::agent::antigravity_streaming::subagent_watcher::SubagentWatcher;
use crate::agent::antigravity_streaming::transient_retry::{
    prepare_parent_turn_cancel, spawn_prompt_waiter, RetryCoordinator,
};
use crate::agent::antigravity_streaming::transport::{
    AntigravityStreamingError, AntigravityStreamingTransport, PendingRpcResponse,
    CLIENT_INITIATED_CLOSE_REASON,
};
use crate::agent::session_handle::AgentSessionError;
use crate::types::agent_session::AgentMessageAttachment;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SubagentRosterStatus,
};

pub(super) const SESSION_PROMPT_METHOD: &str = "session/prompt";
const SESSION_CANCEL_METHOD: &str = "session/cancel";

pub(super) fn attach_transport_handlers(
    transport: &AntigravityStreamingTransport,
    state: &Arc<Mutex<SessionState>>,
    emitter: &AcpSessionEmitter<SessionState>,
    config: &AntigravitySessionConfig,
    watcher: &Arc<SubagentWatcher>,
    retry: &Arc<RetryCoordinator>,
) {
    let (notif_emitter, notif_watcher, notif_retry) =
        (emitter.clone(), Arc::downgrade(watcher), Arc::clone(retry));
    transport.set_notification_handler(Arc::new(move |method, params| {
        let watcher = notif_watcher.upgrade();
        let lifecycle = watcher.as_deref().map(|w| (w, notif_retry.as_ref()));
        handle_notification_with_lifecycle(&notif_emitter, lifecycle, method, params);
    }));

    let (req_state, req_emitter, req_config) = (Arc::clone(state), emitter.clone(), config.clone());
    transport.set_request_handler(Arc::new(move |rpc_id, method, params| {
        handle_server_request(
            &req_state,
            &req_emitter,
            &req_config,
            rpc_id,
            method,
            params,
        )
    }));

    let (exit_emitter, exit_client, exit_watcher, exit_retry) = (
        emitter.clone(),
        transport.client(),
        Arc::downgrade(watcher),
        Arc::clone(retry),
    );
    transport.set_exit_handler(Arc::new(move |reason| {
        if reason == CLIENT_INITIATED_CLOSE_REASON {
            return;
        }
        exit_retry.notify_shutdown();
        if let Some(watcher) = exit_watcher.upgrade() {
            watcher.stop();
        }
        let error = append_stderr_tail(
            format!("antigravity process exited: {reason}"),
            &exit_client.stderr_tail(),
        );
        exit_emitter.run_and_emit(|guard| {
            let now = Instant::now();
            guard.pending_permissions.clear();
            let mut events = guard.mapper.flush_pending_at(now);
            events.extend(drain_ended_subagent_events(guard));
            let detached_was_active = guard.detached.take_active();
            guard.idle_reconcile.clear();
            let exit_events = guard.mapper.on_process_exit_at(error.clone(), now);
            if !exit_events.is_empty() {
                events.extend(exit_events);
            } else if detached_was_active {
                events.push(AgentStreamEvent::TurnFailed {
                    turn_id: detached_turn_id(&guard.mapper),
                    error,
                    code: None,
                });
            }
            (events, guard.mapper.next_flush_deadline())
        });
    }));
}

pub(super) fn begin_prompt_turn_runtime(
    emitter: &AcpSessionEmitter<SessionState>,
    transport: &AntigravityStreamingTransport,
    prompt: Vec<Value>,
    display_text: String,
    local_turn_id: &str,
) -> Result<(PendingRpcResponse, u64), AntigravityStreamingError> {
    emitter
        .run_and_emit_with(|guard| {
            if guard.mapper.is_turn_active() {
                return (
                    Vec::new(),
                    guard.mapper.next_flush_deadline(),
                    Err(AntigravityStreamingError::Protocol(
                        "prompt turn is already active".into(),
                    )),
                );
            }
            let session_id = match guard.session_id.clone() {
                Some(id) => id,
                None => {
                    return (
                        Vec::new(),
                        guard.mapper.next_flush_deadline(),
                        Err(AntigravityStreamingError::Protocol(
                            "antigravity session missing sessionId".into(),
                        )),
                    );
                }
            };
            if let Err(err) =
                cancel_question_before_image_prompt(&guard.mapper, transport, &session_id, &prompt)
            {
                return (Vec::new(), guard.mapper.next_flush_deadline(), Err(err));
            }
            let pending = match transport.start_request(
                SESSION_PROMPT_METHOD,
                json!({ "sessionId": session_id, "prompt": prompt }),
            ) {
                Ok(pending) => pending,
                Err(err) => {
                    return (Vec::new(), guard.mapper.next_flush_deadline(), Err(err));
                }
            };
            let now = Instant::now();
            let mut events = guard.mapper.flush_pending_at(now);
            guard.transient.begin_turn();
            guard.detached.clear();
            guard.idle_reconcile.begin_turn(now);
            let started = guard.mapper.begin_turn(local_turn_id.to_string());
            let prompt_gen = guard.mapper.active_prompt_gen();
            events.push(timeline_event(
                Some(local_turn_id.to_string()),
                AgentTimelineItem::UserMessage {
                    text: display_text,
                    message_id: Some(format!("user-{local_turn_id}")),
                    attachments: Vec::new(),
                },
            ));
            events.push(started);
            (
                events,
                guard.mapper.next_flush_deadline(),
                Ok((pending, prompt_gen)),
            )
        })
        .ok_or_else(|| AntigravityStreamingError::Protocol("session lock poisoned".into()))?
}

pub(super) fn drain_ended_subagent_events(state: &mut SessionState) -> Vec<AgentStreamEvent> {
    state
        .subagents
        .drain_active()
        .into_iter()
        .map(|subagent_id| {
            state
                .mapper
                .subagent_roster_event(subagent_id, SubagentRosterStatus::Ended)
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
pub(super) fn steer_active_turn_runtime(
    state: &Arc<Mutex<SessionState>>,
    emitter: &AcpSessionEmitter<SessionState>,
    config: &AntigravitySessionConfig,
    transport: &AntigravityStreamingTransport,
    watcher: &Arc<SubagentWatcher>,
    retry: &Arc<RetryCoordinator>,
    display_text: String,
    wire_text: String,
    attachments: Vec<AgentMessageAttachment>,
    images_supported: bool,
) -> Result<(), AgentSessionError> {
    {
        let guard = state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
        if !guard.mapper.is_turn_active() {
            return Err(AgentSessionError::NoSteerableTurn);
        }
    }

    let prompt = build_prompt_blocks(&wire_text, &attachments, images_supported)
        .map_err(|error| AgentSessionError::SteerRejected(error.to_string()))?;

    let (local_turn_id, next_gen, pending) = emitter
        .run_and_emit_with(|guard| {
            if !guard.mapper.is_turn_active() {
                return (
                    Vec::new(),
                    guard.mapper.next_flush_deadline(),
                    Err(AgentSessionError::NoSteerableTurn),
                );
            }
            let Some(local_turn_id) = guard.mapper.current_turn_id() else {
                return (
                    Vec::new(),
                    guard.mapper.next_flush_deadline(),
                    Err(AgentSessionError::NoSteerableTurn),
                );
            };
            let Some(session_id) = guard.session_id.clone() else {
                return (
                    Vec::new(),
                    guard.mapper.next_flush_deadline(),
                    Err(AgentSessionError::SteerRejected(
                        "antigravity session missing sessionId".into(),
                    )),
                );
            };
            let pending = match transport.start_request(
                SESSION_PROMPT_METHOD,
                json!({ "sessionId": session_id, "prompt": prompt }),
            ) {
                Ok(pending) => pending,
                Err(error) => {
                    return (
                        Vec::new(),
                        guard.mapper.next_flush_deadline(),
                        Err(AgentSessionError::SteerRejected(error.to_string())),
                    );
                }
            };
            let now = Instant::now();
            guard.transient.on_steer();
            guard.idle_reconcile.on_steer(now);
            retry.notify_superseded();
            let (next_gen, mut events) = guard.mapper.begin_steer_at(now);
            events.push(timeline_event(
                Some(local_turn_id.clone()),
                AgentTimelineItem::UserMessage {
                    text: display_text,
                    message_id: Some(format!("user-{local_turn_id}-steer-{next_gen}")),
                    attachments: Vec::new(),
                },
            ));
            (
                events,
                guard.mapper.next_flush_deadline(),
                Ok((local_turn_id, next_gen, pending)),
            )
        })
        .ok_or_else(|| AgentSessionError::Protocol("session lock poisoned".into()))??;

    spawn_prompt_waiter(
        pending,
        emitter.clone(),
        config.clone(),
        transport.clone(),
        Arc::clone(watcher),
        Arc::clone(retry),
        local_turn_id,
        next_gen,
    );
    Ok(())
}

pub(super) fn cancel_active_turn_runtime(
    emitter: &AcpSessionEmitter<SessionState>,
    transport: &AntigravityStreamingTransport,
    watcher: &SubagentWatcher,
    retry: &RetryCoordinator,
) -> Result<(), AgentSessionError> {
    let (
        parent_turn_active,
        detached_active,
        detached_turn_id,
        backoff_cancel_events,
        session_id,
        active_children,
        roster_events,
        pending_senders,
    ) = emitter
        .run_and_emit_with(|guard| {
            let now = Instant::now();
            let parent_turn_active = guard.mapper.is_turn_active();
            let detached_active = !parent_turn_active && guard.detached.take_active();
            let detached_turn_id = detached_active
                .then(|| detached_turn_id(&guard.mapper))
                .flatten();
            let active_children = guard.subagents.drain_active_for_cancel(now);
            if !parent_turn_active && !detached_active && active_children.is_empty() {
                return (
                    Vec::new(),
                    guard.mapper.next_flush_deadline(),
                    Err(AgentSessionError::NoInterruptibleTurn),
                );
            }
            let Some(session_id) = guard.session_id.clone() else {
                return (
                    Vec::new(),
                    guard.mapper.next_flush_deadline(),
                    Err(AgentSessionError::Protocol(
                        "antigravity session missing sessionId".into(),
                    )),
                );
            };
            let roster_events = active_children
                .iter()
                .map(|id| {
                    guard
                        .mapper
                        .subagent_roster_event(id.clone(), SubagentRosterStatus::Ended)
                })
                .collect::<Vec<_>>();
            let pending_senders: Vec<(String, mpsc::Sender<Value>)> = guard
                .pending_permissions
                .drain()
                .map(|(id, pending)| (id, pending.sender))
                .collect();
            let (flushed_head, backoff_cancel_events) = if parent_turn_active {
                watcher.update_active_count(0);
                if let Some(cancel_events) = prepare_parent_turn_cancel(guard, retry, now) {
                    guard.idle_reconcile.clear();
                    (Vec::new(), cancel_events)
                } else {
                    (guard.mapper.flush_pending_at(now), Vec::new())
                }
            } else {
                let flushed = guard.mapper.flush_pending_at(now);
                guard.mapper.clear_all_text_buffers();
                if detached_active {
                    guard.idle_reconcile.clear();
                    watcher.update_active_count(0);
                    watcher.set_detached_active(false);
                } else {
                    watcher.notify_cancel_without_parent();
                }
                (flushed, Vec::new())
            };
            (
                flushed_head,
                guard.mapper.next_flush_deadline(),
                Ok((
                    parent_turn_active,
                    detached_active,
                    detached_turn_id,
                    backoff_cancel_events,
                    session_id,
                    active_children,
                    roster_events,
                    pending_senders,
                )),
            )
        })
        .ok_or_else(|| AgentSessionError::Protocol("session lock poisoned".into()))??;

    cancel_pending_permissions(emitter, pending_senders);
    let mut cancel_err: Option<AgentSessionError> = None;
    for child_id in &active_children {
        if let Err(err) = transport.notify(SESSION_CANCEL_METHOD, json!({ "sessionId": child_id }))
        {
            if cancel_err.is_none() {
                cancel_err = Some(AgentSessionError::from(err));
            }
        }
    }
    emitter.emit_events(roster_events);
    if !backoff_cancel_events.is_empty() {
        emitter.emit_events(backoff_cancel_events);
        watcher.notify_turn_finished();
        return match cancel_err {
            Some(err) => Err(err),
            None => Ok(()),
        };
    }
    if parent_turn_active {
        if let Some(err) = cancel_err {
            return Err(err);
        }
        transport
            .notify(SESSION_CANCEL_METHOD, json!({ "sessionId": session_id }))
            .map_err(AgentSessionError::from)
    } else if detached_active {
        if let Err(err) =
            transport.notify(SESSION_CANCEL_METHOD, json!({ "sessionId": session_id }))
        {
            if cancel_err.is_none() {
                cancel_err = Some(AgentSessionError::from(err));
            }
        }
        emitter.emit_event(AgentStreamEvent::TurnCanceled {
            turn_id: detached_turn_id,
            reason: "user_canceled".to_string(),
        });
        watcher.notify_turn_finished();
        match cancel_err {
            Some(err) => Err(err),
            None => Ok(()),
        }
    } else {
        if let Some(err) = cancel_err {
            return Err(err);
        }
        emitter.emit_event(AgentStreamEvent::TurnCanceled {
            turn_id: None,
            reason: "canceled".to_string(),
        });
        Ok(())
    }
}

#[cfg(test)]
pub(super) fn handle_notification(
    state: &Arc<Mutex<SessionState>>,
    config: &AntigravitySessionConfig,
    method: &str,
    params: &Value,
) {
    let events = match state.lock() {
        Ok(mut guard) => {
            let mut events = guard.mapper.on_notification(method, params);
            let full_access = guard.full_access_override;
            let state_ref = &mut *guard;
            events.extend(apply_catalog_notification(
                state_ref.session_id.as_deref(),
                &mut state_ref.catalog,
                &mut state_ref.current_mode_id,
                full_access,
                method,
                params,
            ));
            events
        }
        Err(_) => return,
    };
    for event in events {
        emit(config, event);
    }
}

fn handle_notification_with_lifecycle(
    emitter: &AcpSessionEmitter<SessionState>,
    lifecycle: Option<(&SubagentWatcher, &RetryCoordinator)>,
    method: &str,
    params: &Value,
) {
    emitter.run_and_emit(|guard| {
        let now = Instant::now();
        let is_child = params
            .get("sessionId")
            .and_then(Value::as_str)
            .is_some_and(|id| guard.mapper.is_child_session(id));
        guard
            .transient
            .observe_notification(is_child, method, params);
        guard
            .idle_reconcile
            .observe_notification(is_child, method, params, now);
        let mut events = guard.mapper.on_notification_at(method, params, now);
        let full_access = guard.full_access_override;
        let state_ref = &mut *guard;
        events.extend(apply_catalog_notification(
            state_ref.session_id.as_deref(),
            &mut state_ref.catalog,
            &mut state_ref.current_mode_id,
            full_access,
            method,
            params,
        ));
        if let Some((watcher, retry)) = lifecycle {
            observe_parent_notification_lifecycle(
                guard, watcher, retry, is_child, method, params, &events,
            );
        }
        (events, guard.mapper.next_flush_deadline())
    });
}
