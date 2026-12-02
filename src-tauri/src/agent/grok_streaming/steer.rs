//! Grok ACP 运行中 Turn 插入（`_x.ai/interject`）与生命周期事件广播辅助。

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::agent::grok_streaming::argv::append_attachment_paths;
use crate::agent::grok_streaming::session::{GrokSessionConfig, GrokSessionHandle};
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

pub(super) fn steer_active_turn(
    handle: &GrokSessionHandle,
    text: String,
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
    let params = build_interject_params(&session_id, &text, &attachments, &interjection_id);
    let state = Arc::clone(&handle.state);
    let config = handle.config.clone();
    let committed = Arc::new(AtomicBool::new(false));
    let committed_cb = Arc::clone(&committed);
    // 必须在 stdout 读线程分发响应时、读取下一条通知前推进分段并发出 UserMessage，
    // 避免后段 chunk 抢先并入前段消息或早于 UserMessage 进入时间线。
    transport
        .request_with_on_success(SESSION_INTERJECT_METHOD, params, move |_| {
            let turn_id = {
                let Ok(mut guard) = state.lock() else {
                    return;
                };
                if guard.mapper.is_user_canceled() {
                    return;
                }
                let turn_id = guard.mapper.on_steer();
                committed_cb.store(true, Ordering::Release);
                turn_id
            };
            emit(
                &config,
                timeline_event(
                    turn_id,
                    AgentTimelineItem::UserMessage {
                        text,
                        message_id: Some(interjection_id),
                    },
                ),
            );
        })
        .map_err(|error| AgentSessionError::SteerRejected(error.to_string()))?;
    if !committed.load(Ordering::Acquire) {
        return Err(AgentSessionError::SteerRejected(
            "turn canceled while steering".into(),
        ));
    }
    Ok(())
}

pub(super) fn emit_all(config: &GrokSessionConfig, events: Vec<AgentStreamEvent>) {
    for event in events {
        emit(config, event);
    }
}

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
