use std::sync::{Arc, Mutex};

use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};

/// Multi-subscriber turn lifecycle events dispatched independently of Tauri `AppHandle` presence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentTurnLifecycleEvent {
    TurnCompleted {
        project_id: i64,
        session_id: i64,
        turn_id: Option<String>,
    },
    TurnFailed {
        project_id: i64,
        session_id: i64,
        turn_id: Option<String>,
        error: String,
    },
    TurnCanceled {
        project_id: i64,
        session_id: i64,
        turn_id: Option<String>,
        reason: String,
    },
}

type TurnLifecycleHook = Arc<dyn Fn(&AgentTurnLifecycleEvent) + Send + Sync>;

#[derive(Clone, Default)]
pub struct AgentTurnLifecycleRegistry {
    hooks: Arc<Mutex<Vec<TurnLifecycleHook>>>,
}

impl AgentTurnLifecycleRegistry {
    pub fn register<F>(&self, handler: F)
    where
        F: Fn(&AgentTurnLifecycleEvent) + Send + Sync + 'static,
    {
        if let Ok(mut guard) = self.hooks.lock() {
            guard.push(Arc::new(handler));
        }
    }

    pub fn dispatch_stream_event(
        &self,
        project_id: i64,
        session_id: i64,
        event: &AgentStreamEvent,
    ) {
        let Some(lifecycle_event) = lifecycle_event_from_stream(project_id, session_id, event)
        else {
            return;
        };
        let subscribers = match self.hooks.lock() {
            Ok(guard) => guard.clone(),
            Err(_) => return,
        };
        for hook in subscribers {
            hook(&lifecycle_event);
        }
    }
}

fn lifecycle_event_from_stream(
    project_id: i64,
    session_id: i64,
    event: &AgentStreamEvent,
) -> Option<AgentTurnLifecycleEvent> {
    match event {
        AgentStreamEvent::TurnCompleted { turn_id, .. } => {
            Some(AgentTurnLifecycleEvent::TurnCompleted {
                project_id,
                session_id,
                turn_id: turn_id.clone(),
            })
        }
        AgentStreamEvent::TurnFailed { turn_id, error, .. } => {
            Some(AgentTurnLifecycleEvent::TurnFailed {
                project_id,
                session_id,
                turn_id: turn_id.clone(),
                error: error.clone(),
            })
        }
        AgentStreamEvent::TurnCanceled { turn_id, reason } => {
            Some(AgentTurnLifecycleEvent::TurnCanceled {
                project_id,
                session_id,
                turn_id: turn_id.clone(),
                reason: reason.clone(),
            })
        }
        _ => None,
    }
}

/// turn 运行态决策，供 `persist_stream_event` 决定如何写 DB。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum TurnRunningDecision {
    Running,
    EndedWithGrace,
    EndedImmediately,
    ContinueRunning,
    None,
}

fn timeline_item_indicates_active_work(item: &AgentTimelineItem) -> bool {
    if timeline_item_belongs_to_subagent(item) {
        return false;
    }
    match item {
        AgentTimelineItem::AssistantMessage { .. } | AgentTimelineItem::Reasoning { .. } => true,
        AgentTimelineItem::ToolCall {
            status: ToolCallStatus::Running,
            detail,
            ..
        } => !matches!(detail, ToolCallDetail::CollabAgent { .. }),
        _ => false,
    }
}

fn timeline_item_belongs_to_subagent(item: &AgentTimelineItem) -> bool {
    match item {
        AgentTimelineItem::AssistantMessage { subagent_id, .. }
        | AgentTimelineItem::Reasoning { subagent_id, .. }
        | AgentTimelineItem::ToolCall { subagent_id, .. }
        | AgentTimelineItem::Compaction { subagent_id, .. } => subagent_id.is_some(),
        _ => false,
    }
}

pub(super) fn turn_running_from_stream_event(event: &AgentStreamEvent) -> TurnRunningDecision {
    match event {
        AgentStreamEvent::TurnStarted { .. } => TurnRunningDecision::Running,
        AgentStreamEvent::TurnCompleted { .. } => TurnRunningDecision::EndedWithGrace,
        AgentStreamEvent::TurnFailed { error, .. } => {
            if error.trim().is_empty() {
                TurnRunningDecision::EndedWithGrace
            } else {
                TurnRunningDecision::EndedImmediately
            }
        }
        AgentStreamEvent::TurnCanceled { .. } => TurnRunningDecision::EndedImmediately,
        AgentStreamEvent::Timeline { item, .. } => {
            if timeline_item_indicates_active_work(item) {
                TurnRunningDecision::ContinueRunning
            } else {
                TurnRunningDecision::None
            }
        }
        AgentStreamEvent::TimelineDelta(delta) => {
            if delta.subagent_id.is_some() {
                TurnRunningDecision::None
            } else {
                TurnRunningDecision::ContinueRunning
            }
        }
        _ => TurnRunningDecision::None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn broadcaster_notifies_multiple_lifecycle_hooks_without_app_handle() {
        let broadcaster = AgentEventBroadcaster::new();
        let count_a = Arc::new(AtomicUsize::new(0));
        let count_b = Arc::new(AtomicUsize::new(0));
        let received_a = Arc::new(Mutex::new(Vec::new()));

        let ca = Arc::clone(&count_a);
        let ra = Arc::clone(&received_a);
        broadcaster.register_turn_lifecycle_hook(move |evt| {
            ca.fetch_add(1, Ordering::SeqCst);
            ra.lock().unwrap().push(evt.clone());
        });
        let cb = Arc::clone(&count_b);
        broadcaster.register_turn_lifecycle_hook(move |_| {
            cb.fetch_add(1, Ordering::SeqCst);
        });

        broadcaster.emit_stream_event(
            1,
            42,
            AgentStreamEvent::TurnCompleted {
                turn_id: None,
                usage: None,
                stop_reason: None,
                subtype: None,
            },
        );
        broadcaster.emit_stream_event(
            1,
            42,
            AgentStreamEvent::TurnFailed {
                turn_id: Some("t2".into()),
                error: "boom".into(),
                code: None,
            },
        );
        broadcaster.emit_stream_event(
            1,
            42,
            AgentStreamEvent::TurnCanceled {
                turn_id: None,
                reason: "user".into(),
            },
        );
        broadcaster.emit_stream_event(
            1,
            42,
            AgentStreamEvent::TurnStarted {
                turn_id: Some("t3".into()),
            },
        );

        assert_eq!(count_a.load(Ordering::SeqCst), 3);
        assert_eq!(count_b.load(Ordering::SeqCst), 3);
        let events = received_a.lock().unwrap();
        assert_eq!(
            events.as_slice(),
            &[
                AgentTurnLifecycleEvent::TurnCompleted {
                    project_id: 1,
                    session_id: 42,
                    turn_id: None,
                },
                AgentTurnLifecycleEvent::TurnFailed {
                    project_id: 1,
                    session_id: 42,
                    turn_id: Some("t2".into()),
                    error: "boom".into(),
                },
                AgentTurnLifecycleEvent::TurnCanceled {
                    project_id: 1,
                    session_id: 42,
                    turn_id: None,
                    reason: "user".into(),
                },
            ]
        );
    }
}
