use std::fs;
use std::sync::Arc;

use super::message::{parse_message, ClaudeStreamMessage};
use super::session::{
    build_events,
    tests::{test_config, test_state},
    ClaudeSessionHandle,
};
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session_stream::AgentStreamEvent;
use crate::types::agent_slash_command::AgentSlashCommandSource;
use serde_json::json;

#[test]
fn system_init_records_session_id_and_broadcasts_thread_started() {
    let state = test_state(None);
    let config = test_config();
    let events = build_events(
        &state,
        &config,
        &Some("t1".into()),
        ClaudeStreamMessage::SystemInit {
            session_id: "abc".into(),
            model: Some("glm-5.2".into()),
            cwd: Some("/tmp".into()),
            tools: vec![],
            slash_commands: vec![],
        },
    );
    assert_eq!(events.len(), 2);
    assert!(matches!(
        &events[0],
        AgentStreamEvent::ThreadStarted { thread_id } if thread_id == "abc"
    ));
    assert!(matches!(
        &events[1],
        AgentStreamEvent::ModelChanged { model_id } if model_id == "glm-5.2"
    ));
    let guard = state.lock().unwrap();
    assert_eq!(guard.session_id.as_deref(), Some("abc"));
    assert_eq!(guard.current_model.as_deref(), Some("glm-5.2"));
    assert_eq!(guard.last_known_cwd.as_deref(), Some("/tmp"));
}

#[test]
fn system_init_emits_available_commands_updated_and_exposes_via_handle() {
    let temp = tempfile::tempdir().expect("temp");
    let proj_cmds = temp.path().join(".claude/commands");
    fs::create_dir_all(&proj_cmds).expect("commands dir");
    fs::write(
        proj_cmds.join("deploy.md"),
        "---\ndescription: Deploy project\nargument-hint: \"[env]\"\n---\n",
    )
    .expect("write deploy");

    let mut config = test_config();
    config.cwd = temp.path().to_string_lossy().to_string();
    config.config_home = Some(temp.path().to_path_buf());
    let state = test_state(None);

    let parsed = parse_message(&json!({
        "type": "system",
        "subtype": "init",
        "session_id": "claude-1",
        "model": "sonnet",
        "cwd": config.cwd,
        "tools": ["Bash"],
        "slash_commands": ["compact", "deploy", "mcp:search"]
    }));

    let events = build_events(&state, &config, &Some("t1".into()), parsed);
    let cmd_event = events.iter().find_map(|event| match event {
        AgentStreamEvent::AvailableCommandsUpdated { commands } => Some(commands),
        _ => None,
    });
    let commands = cmd_event.expect("SystemInit should emit AvailableCommandsUpdated");
    assert_eq!(commands.len(), 3);
    assert_eq!(commands[0].name, "compact");
    assert_eq!(commands[0].source, AgentSlashCommandSource::BuiltIn);
    assert_eq!(commands[1].name, "deploy");
    assert_eq!(commands[1].source, AgentSlashCommandSource::ProjectCustom);
    assert_eq!(commands[1].input_hint.as_deref(), Some("[env]"));
    assert_eq!(commands[2].name, "mcp:search");
    assert_eq!(commands[2].source, AgentSlashCommandSource::LiveSession);

    let handle = ClaudeSessionHandle::from_parts_for_test(Arc::clone(&state), config);
    let trait_handle: &dyn AgentSessionHandle = &handle;
    let exposed = trait_handle.available_slash_commands();
    assert_eq!(exposed, *commands);
}
