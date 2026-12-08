use serde_json::json;

use super::*;
use crate::types::agent_slash_command::{AgentSlashCommand, AgentSlashCommandSource};

#[test]
fn available_commands_update_overwrites_snapshot_across_mcp_pushes_and_never_starts_turn() {
    let mut mapper = GrokStreamMapper::new();

    let first = mapper.on_notification(
        "session/update",
        &json!({
            "sessionId": "grok-1",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [
                    { "name": "help", "description": "Show help" }
                ]
            }
        }),
    );
    assert_eq!(
        first,
        vec![AgentStreamEvent::AvailableCommandsUpdated {
            commands: vec![AgentSlashCommand {
                name: "help".into(),
                description: Some("Show help".into()),
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            }]
        }]
    );
    assert!(!mapper.is_turn_active());

    let second = mapper.on_notification(
        "session/update",
        &json!({
            "sessionId": "grok-1",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [
                    { "name": "help", "description": "Show help" },
                    { "name": "mcp_search", "description": "MCP search", "input": { "hint": "query" } }
                ]
            }
        }),
    );
    assert_eq!(second.len(), 1);
    assert_eq!(mapper.available_slash_commands().len(), 2);
    assert_eq!(mapper.available_slash_commands()[1].name, "mcp_search");
    assert_eq!(
        mapper.available_slash_commands()[1].input_hint.as_deref(),
        Some("query")
    );
}

#[test]
fn child_session_available_commands_update_is_ignored_and_does_not_pollute_parent() {
    let mut mapper = GrokStreamMapper::new();
    let parent_events = mapper.on_notification(
        "session/update",
        &json!({
            "sessionId": "grok-parent",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [{ "name": "parent_help", "description": "Parent help" }]
            }
        }),
    );
    assert_eq!(parent_events.len(), 1);

    let _ = mapper.on_notification(
        "_x.ai/session/update",
        &json!({
            "sessionId": "grok-parent",
            "update": {
                "sessionUpdate": "subagent_spawned",
                "child_session_id": "grok-child-1"
            }
        }),
    );

    let child_events = mapper.on_notification(
        "session/update",
        &json!({
            "sessionId": "grok-child-1",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [{ "name": "child_only", "description": "Child command" }]
            }
        }),
    );
    assert!(
        child_events.is_empty(),
        "registered child session available_commands_update must emit no events"
    );
    let current = mapper.available_slash_commands();
    assert_eq!(current.len(), 1);
    assert_eq!(current[0].name, "parent_help");
}
