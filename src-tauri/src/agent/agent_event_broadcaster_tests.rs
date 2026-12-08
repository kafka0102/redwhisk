use super::{session_id_from_thread_started, AgentEventBroadcaster, AGENT_SESSION_STREAM_EVENT};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

#[test]
fn advance_cursor_increments_seq_per_session() {
    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(7);
    let (seq1, epoch1) = broadcaster.advance_cursor(7);
    let (seq2, epoch2) = broadcaster.advance_cursor(7);
    assert_eq!(seq1, 1);
    assert_eq!(seq2, 2);
    assert_eq!(epoch1, epoch2);

    let (seq_other, _) = broadcaster.advance_cursor(8);
    assert_eq!(seq_other, 1);
}

#[test]
fn unregister_removes_cursor() {
    let broadcaster = AgentEventBroadcaster::new();
    broadcaster.register_session(7);
    broadcaster.advance_cursor(7);
    broadcaster.unregister_session(7);
    let (seq, epoch) = broadcaster.advance_cursor(7);
    assert_eq!(seq, 1);
    assert_eq!(epoch, "epoch-unknown");
}

#[test]
fn event_name_is_kebab_case() {
    assert_eq!(AGENT_SESSION_STREAM_EVENT, "agent-session-stream-event");
}

#[test]
fn latest_output_updates_are_throttled_for_timeline_events() {
    let broadcaster = AgentEventBroadcaster::new();
    let event = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::AssistantMessage {
            text: "hello".into(),
            message_id: Some("a1".into()),
            subagent_id: None,
        },
        turn_id: None,
        seq: 0,
        timestamp: 0,
    };

    assert!(broadcaster.should_update_latest_output(7, &event));
    assert!(!broadcaster.should_update_latest_output(7, &event));

    let important = AgentStreamEvent::ModelChanged {
        model_id: "gpt-5".into(),
    };
    assert!(broadcaster.should_update_latest_output(7, &important));
}

#[test]
fn session_id_from_thread_started_extracts_non_empty_thread_id() {
    let event = AgentStreamEvent::ThreadStarted {
        thread_id: "thr_abc".into(),
    };
    assert_eq!(session_id_from_thread_started(&event), Some("thr_abc"));
}

#[test]
fn session_id_from_thread_started_rejects_empty_thread_id() {
    let event = AgentStreamEvent::ThreadStarted {
        thread_id: String::new(),
    };
    assert_eq!(session_id_from_thread_started(&event), None);
}

#[test]
fn session_id_from_thread_started_returns_none_for_other_events() {
    assert_eq!(
        session_id_from_thread_started(&AgentStreamEvent::TurnStarted { turn_id: None }),
        None
    );
    assert_eq!(
        session_id_from_thread_started(&AgentStreamEvent::ModelChanged {
            model_id: "gpt-5".into(),
        }),
        None
    );
}

#[test]
fn available_commands_handler_receives_updates_for_registered_session_and_cleans_on_unregister() {
    use crate::agent::acp_commands::AgentSlashCommandCache;
    use crate::types::agent_profile::AgentType;
    use crate::types::agent_slash_command::{AgentSlashCommand, AgentSlashCommandSource};

    let broadcaster = AgentEventBroadcaster::new();
    let cache = AgentSlashCommandCache::new();
    let cache_for_handler = cache.clone();
    broadcaster.set_available_commands_handler(move |agent_type, project_id, commands| {
        cache_for_handler.update(agent_type, project_id, commands.to_vec());
    });
    broadcaster.register_session(42);
    broadcaster.register_session_agent_type(42, AgentType::Grok);

    broadcaster.emit_stream_event(
        7,
        42,
        AgentStreamEvent::AvailableCommandsUpdated {
            commands: vec![AgentSlashCommand {
                name: "review".into(),
                description: Some("Review changes".into()),
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            }],
        },
    );

    let cached = cache.get(AgentType::Grok, 7).expect("cached commands");
    assert_eq!(cached.len(), 1);
    assert_eq!(cached[0].name, "review");
    assert_eq!(cached[0].source, AgentSlashCommandSource::CachedSession);

    broadcaster.unregister_session(42);
    broadcaster.emit_stream_event(
        7,
        42,
        AgentStreamEvent::AvailableCommandsUpdated {
            commands: vec![AgentSlashCommand {
                name: "other".into(),
                description: None,
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            }],
        },
    );
    let still_cached = cache.get(AgentType::Grok, 7).expect("unregistered ignored");
    assert_eq!(still_cached[0].name, "review");
}
