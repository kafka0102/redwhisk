use serde_json::json;

use super::*;
use crate::types::agent_slash_command::{AgentSlashCommand, AgentSlashCommandSource};

#[test]
fn main_session_available_commands_update_emits_event_and_overwrites_snapshot() {
    let mut mapper = AntigravityStreamMapper::new();
    mapper.set_parent_session_id("parent-1".into());

    let first = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "parent-1",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [
                    {
                        "name": "review",
                        "description": "Review code",
                        "input": { "hint": "[scope]" }
                    }
                ]
            }
        }),
    );
    assert_eq!(
        first,
        vec![AgentStreamEvent::AvailableCommandsUpdated {
            commands: vec![AgentSlashCommand {
                name: "review".into(),
                description: Some("Review code".into()),
                input_hint: Some("[scope]".into()),
                source: AgentSlashCommandSource::LiveSession,
            }],
        }]
    );
    assert_eq!(mapper.available_slash_commands().len(), 1);

    // Child session updates remain ignored (ADR-0068).
    let child = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "child-1",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [{ "name": "child_cmd" }]
            }
        }),
    );
    assert!(child.is_empty());
    assert_eq!(mapper.available_slash_commands()[0].name, "review");

    // Empty push (both availableCommands and fallback commands key) overwrites existing snapshot idempotently.
    let cleared = mapper.on_notification(
        METHOD_SESSION_UPDATE,
        &json!({
            "sessionId": "parent-1",
            "update": {
                "sessionUpdate": "available_commands_update",
                "commands": []
            }
        }),
    );
    assert_eq!(
        cleared,
        vec![AgentStreamEvent::AvailableCommandsUpdated {
            commands: Vec::new(),
        }]
    );
    assert!(mapper.available_slash_commands().is_empty());
}
