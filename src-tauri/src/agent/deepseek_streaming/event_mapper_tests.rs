use super::*;
use serde_json::json;

#[test]
fn committed_thought_is_finished_and_stale_prompt_does_not_end_the_next_turn() {
    let mut mapper = DeepSeekStreamMapper::new();
    let _ = mapper.begin_turn("turn-a".into());
    let thought = mapper.on_notification(
        "session/update",
        &json!({"update": {"sessionUpdate": "agent_thought_chunk", "messageId": "t1", "content": {"type": "text", "text": "先想清楚"}}}),
    );
    match &thought[0] {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::Reasoning {
                    text,
                    duration_ms: Some(duration),
                    subagent_id: _,
                },
            ..
        } => {
            assert_eq!(text, "先想清楚");
            assert!(*duration >= 1);
        }
        other => panic!("expected committed reasoning, got {other:?}"),
    }

    let _ = mapper.begin_turn("turn-b".into());
    assert!(mapper
        .on_prompt_result("turn-a", &json!({"stopReason": "end_turn"}))
        .is_empty());
    assert!(mapper.is_turn_active());
    assert!(matches!(
        mapper.on_prompt_result("turn-b", &json!({"stopReason": "end_turn"}))[0],
        AgentStreamEvent::TurnCompleted { .. }
    ));
}

#[test]
fn available_commands_update_emits_event_and_updates_snapshot() {
    use crate::types::agent_slash_command::{AgentSlashCommand, AgentSlashCommandSource};

    let mut mapper = DeepSeekStreamMapper::new();
    let events = mapper.on_notification(
        "session/update",
        &json!({
            "sessionId": "ds-1",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [
                    {
                        "name": "compact",
                        "description": "Compact context",
                        "input": { "hint": "[focus]" }
                    }
                ]
            }
        }),
    );
    assert_eq!(
        events,
        vec![AgentStreamEvent::AvailableCommandsUpdated {
            commands: vec![AgentSlashCommand {
                name: "compact".into(),
                description: Some("Compact context".into()),
                input_hint: Some("[focus]".into()),
                source: AgentSlashCommandSource::LiveSession,
            }]
        }]
    );
    assert_eq!(mapper.available_slash_commands().len(), 1);
    assert!(!mapper.is_turn_active());
}
