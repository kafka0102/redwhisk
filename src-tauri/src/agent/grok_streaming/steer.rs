//! Grok ACP 运行中 Turn 插入（`_x.ai/interject`）与生命周期事件广播辅助。

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::agent::grok_streaming::argv::append_attachment_paths;
#[cfg(test)]
use crate::agent::grok_streaming::session::GrokSessionConfig;
use crate::agent::grok_streaming::session::{
    prompt_failure_message, GrokSessionHandle, SESSION_PROMPT_METHOD,
};
use crate::agent::grok_streaming::transport::GrokStreamingError;
use crate::agent::session_handle::AgentSessionError;
use crate::types::agent_session::AgentMessageAttachment;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

pub const SESSION_INTERJECT_METHOD: &str = "_x.ai/interject";

static INTERJECTION_SEQ: AtomicU64 = AtomicU64::new(1);

pub(super) fn build_interject_params(
    session_id: &str,
    text: &str,
    attachments: &[AgentMessageAttachment],
    interjection_id: &str,
) -> Value {
    json!({
        "sessionId": session_id,
        "text": append_attachment_paths(text, attachments),
        "interjectionId": interjection_id,
    })
}

pub(super) fn send_prompt_with_wire(
    handle: &GrokSessionHandle,
    display_text: String,
    wire_text: String,
    attachments: Vec<AgentMessageAttachment>,
) -> Result<(), GrokStreamingError> {
    let transport = handle.current_transport()?;
    let prompt = append_attachment_paths(&wire_text, &attachments);
    let local_turn_id = format!("grok-turn-{}", now_ms());
    let session_id = handle
        .emitter
        .run_and_emit_with(|state| {
            let sid = match state.session_id.clone() {
                Some(sid) => sid,
                None => {
                    return (
                        Vec::new(),
                        state.mapper.next_flush_deadline(),
                        Err(GrokStreamingError::Protocol(
                            "grok session missing sessionId".into(),
                        )),
                    );
                }
            };
            let mut flushed = state.mapper.flush_pending_at(Instant::now());
            state.mapper.begin_turn(local_turn_id.clone());
            flushed.push(timeline_event(
                Some(local_turn_id.clone()),
                AgentTimelineItem::UserMessage {
                    text: display_text,
                    message_id: Some(format!("user-{local_turn_id}")),
                    attachments: Vec::new(),
                },
            ));
            (flushed, state.mapper.next_flush_deadline(), Ok(sid))
        })
        .ok_or_else(|| GrokStreamingError::Protocol("session lock poisoned".into()))??;

    let emitter = handle.emitter.clone();
    let params = json!({
        "sessionId": session_id,
        "prompt": [{ "type": "text", "text": prompt }],
    });
    std::thread::spawn(move || {
        let result = transport.request(SESSION_PROMPT_METHOD, params);
        emitter.run_and_emit(|guard| {
            let now = Instant::now();
            let events = match result {
                Ok(value) => guard.mapper.on_prompt_result_at(&value, now),
                Err(error) => {
                    let message = prompt_failure_message(&error, &transport);
                    guard.mapper.on_prompt_error_at(message, now)
                }
            };
            (events, guard.mapper.next_flush_deadline())
        });
    });
    Ok(())
}

pub(super) fn steer_active_turn_with_wire(
    handle: &GrokSessionHandle,
    display_text: String,
    wire_text: String,
    attachments: Vec<AgentMessageAttachment>,
) -> Result<(), AgentSessionError> {
    let session_id = {
        let guard = handle
            .state
            .lock()
            .map_err(|_| AgentSessionError::Protocol("session lock poisoned".into()))?;
        if !guard.mapper.is_turn_active() {
            return Err(AgentSessionError::NoSteerableTurn);
        }
        guard.session_id.clone().ok_or_else(|| {
            AgentSessionError::SteerRejected("grok session missing sessionId".into())
        })?
    };

    let transport = handle
        .current_transport()
        .map_err(|error| AgentSessionError::SteerRejected(error.to_string()))?;
    let seq = INTERJECTION_SEQ.fetch_add(1, Ordering::Relaxed);
    let interjection_id = format!("grok-interject-{}-{seq}", now_ms());
    let params = build_interject_params(&session_id, &wire_text, &attachments, &interjection_id);
    let emitter = handle.emitter.clone();
    let committed = Arc::new(AtomicBool::new(false));
    let committed_cb = Arc::clone(&committed);
    transport
        .request_with_on_success(SESSION_INTERJECT_METHOD, params, move |_| {
            emitter.run_and_emit(|guard| {
                if guard.mapper.is_user_canceled() {
                    return (Vec::new(), guard.mapper.next_flush_deadline());
                }
                let (turn_id, mut events) = guard.mapper.on_steer_at(Instant::now());
                committed_cb.store(true, Ordering::Release);
                events.push(timeline_event(
                    turn_id,
                    AgentTimelineItem::UserMessage {
                        text: display_text,
                        message_id: Some(interjection_id),
                        attachments: Vec::new(),
                    },
                ));
                (events, guard.mapper.next_flush_deadline())
            });
        })
        .map_err(|error| AgentSessionError::SteerRejected(error.to_string()))?;
    if !committed.load(Ordering::Acquire) {
        return Err(AgentSessionError::SteerRejected(
            "turn canceled while steering".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
pub(super) fn emit_all(config: &GrokSessionConfig, events: Vec<AgentStreamEvent>) {
    for event in events {
        emit(config, event);
    }
}

#[cfg(test)]
pub(super) fn emit(config: &GrokSessionConfig, event: AgentStreamEvent) {
    #[cfg(test)]
    {
        if let Ok(mut log) = config.event_log.lock() {
            log.push(event.clone());
        }
    }
    config
        .broadcaster
        .emit_stream_event(config.project_id, config.session_id, event);
}

pub(super) fn timeline_event(turn_id: Option<String>, item: AgentTimelineItem) -> AgentStreamEvent {
    AgentStreamEvent::Timeline {
        item,
        turn_id,
        seq: 0,
        timestamp: now_ms(),
    }
}

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
