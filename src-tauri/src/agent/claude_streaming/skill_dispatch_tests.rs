use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::time::{Duration, Instant};

use serde_json::Value;
use tempfile::tempdir;

use super::super::session::{ClaudeSessionConfig, ClaudeSessionHandle};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionHandle, ResolvedSkillMention,
};
use crate::types::agent_session::{AgentAttachmentKind, AgentMessageAttachment};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

fn spawn_mock_claude_handle(
    temp: &tempfile::TempDir,
    prefix: &str,
) -> (
    ClaudeSessionHandle,
    std::path::PathBuf,
    std::path::PathBuf,
    std::path::PathBuf,
) {
    let argv_log = temp.path().join(format!("{prefix}-argv.log"));
    let stdin_log = temp.path().join(format!("{prefix}-stdin.log"));
    let done_flag = temp.path().join(format!("{prefix}-stdin.eof"));
    let script_path = temp.path().join(format!("{prefix}-mock-claude.sh"));
    let script = format!(
        r#"#!/bin/sh
printf '%s\n' "$*" > "{}"
cat > "{}"
touch "{}"
printf '%s\n' '{{"type":"system","subtype":"init","session_id":"claude-skill-1","model":"sonnet","cwd":"/tmp","tools":[],"slash_commands":[]}}'
printf '%s\n' '{{"type":"result","subtype":"success","is_error":false,"session_id":"claude-skill-1"}}'
"#,
        argv_log.display(),
        stdin_log.display(),
        done_flag.display()
    );
    fs::write(&script_path, script).expect("write script");
    let mut perms = fs::metadata(&script_path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&script_path, perms).expect("chmod");

    let handle = ClaudeSessionHandle::start(ClaudeSessionConfig {
        project_id: 1,
        session_id: 2,
        binary: script_path.to_string_lossy().into_owned(),
        cwd: temp.path().to_string_lossy().into_owned(),
        model: None,
        broadcaster: AgentEventBroadcaster::new(),
        resume_session_id: None,
        config_home: Some(temp.path().to_path_buf()),
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("start claude handle");
    (handle, argv_log, stdin_log, done_flag)
}

#[test]
fn send_message_with_context_uses_stream_json_closes_stdin_and_keeps_raw_user_bubble() {
    let temp = tempdir().expect("temp");
    let (handle, argv_log, stdin_log, done_flag) = spawn_mock_claude_handle(&temp, "claude");

    let raw_text = "First run $alpha then $beta arg1".to_string();
    let ctx = AgentMessageDispatchContext {
        resolved_skills: vec![
            ResolvedSkillMention {
                name: "alpha".into(),
                path: "/repo/.claude/skills/alpha/SKILL.md".into(),
                disable_model_invocation: true,
            },
            ResolvedSkillMention {
                name: "beta".into(),
                path: "/repo/.claude/skills/beta/SKILL.md".into(),
                disable_model_invocation: false,
            },
        ],
    };

    let h: &dyn AgentSessionHandle = &handle;
    h.send_message_with_context(raw_text.clone(), Vec::new(), ctx)
        .expect("send message with context");

    let deadline = Instant::now() + Duration::from_secs(5);
    while !done_flag.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(
        done_flag.exists(),
        "claude stdin must be closed so cat reaches EOF"
    );

    let argv = fs::read_to_string(&argv_log).expect("argv");
    assert!(argv.contains("--input-format stream-json"), "argv: {argv}");

    let stdin_raw = fs::read_to_string(&stdin_log).expect("stdin");
    let event: Value = serde_json::from_str(stdin_raw.trim()).expect("valid json line");
    let blocks = event["message"]["content"]
        .as_array()
        .expect("content blocks");
    assert_eq!(blocks.len(), 2);
    assert!(blocks[0]["text"]
        .as_str()
        .unwrap()
        .starts_with("First run /alpha then"));
    assert!(blocks[0]["text"]
        .as_str()
        .unwrap()
        .contains("/repo/.claude/skills/alpha/SKILL.md"));
    assert_eq!(blocks[1]["text"], "/beta arg1");

    let emitted = handle.emitted_events.lock().expect("emitted");
    let user_texts: Vec<&str> = emitted
        .iter()
        .filter_map(|e| match e {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::UserMessage { text, .. },
                ..
            } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(user_texts, vec![raw_text.as_str()]);
    drop(emitted);
    handle.shutdown();
}

#[test]
fn non_image_attachment_without_skill_uses_stream_json_and_emits_attachments() {
    let temp = tempdir().expect("temp");
    let (handle, argv_log, stdin_log, done_flag) = spawn_mock_claude_handle(&temp, "claude-pdf");
    let attachments = vec![AgentMessageAttachment {
        path: "/tmp/spec.pdf".into(),
        display_name: "spec.pdf".into(),
        kind: AgentAttachmentKind::Pdf,
    }];

    let h: &dyn AgentSessionHandle = &handle;
    h.send_message_with_context(
        "review attached pdf".into(),
        attachments.clone(),
        AgentMessageDispatchContext::default(),
    )
    .expect("send pdf without skill");

    let deadline = Instant::now() + Duration::from_secs(5);
    while !done_flag.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(
        done_flag.exists(),
        "claude stdin must be closed when sending non-image attachment without skill"
    );

    let argv = fs::read_to_string(&argv_log).expect("argv");
    assert!(argv.contains("--input-format stream-json"), "argv: {argv}");

    let stdin_raw = fs::read_to_string(&stdin_log).expect("stdin");
    let event: Value = serde_json::from_str(stdin_raw.trim()).expect("valid json line");
    let blocks = event["message"]["content"]
        .as_array()
        .expect("content blocks");
    assert_eq!(blocks.len(), 2);
    assert_eq!(blocks[0]["text"], "review attached pdf");
    assert!(blocks[1]["text"]
        .as_str()
        .unwrap()
        .contains("/tmp/spec.pdf"));

    let emitted = handle.emitted_events.lock().expect("emitted");
    let user_messages: Vec<(String, Vec<AgentMessageAttachment>)> = emitted
        .iter()
        .filter_map(|e| match e {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::UserMessage {
                        text, attachments, ..
                    },
                ..
            } => Some((text.clone(), attachments.clone())),
            _ => None,
        })
        .collect();
    assert_eq!(
        user_messages,
        vec![("review attached pdf".into(), attachments)]
    );
    drop(emitted);
    handle.shutdown();
}

#[test]
fn empty_text_with_non_image_attachment_without_skill_omits_empty_text_block() {
    let temp = tempdir().expect("temp");
    let (handle, argv_log, stdin_log, done_flag) = spawn_mock_claude_handle(&temp, "claude-empty");
    let attachments = vec![AgentMessageAttachment {
        path: "/tmp/notes.txt".into(),
        display_name: "notes.txt".into(),
        kind: AgentAttachmentKind::Text,
    }];

    let h: &dyn AgentSessionHandle = &handle;
    h.send_message_with_context(
        "   ".into(),
        attachments.clone(),
        AgentMessageDispatchContext::default(),
    )
    .expect("send empty text with attachment");

    let deadline = Instant::now() + Duration::from_secs(5);
    while !done_flag.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(done_flag.exists(), "claude stdin must reach EOF");

    let argv = fs::read_to_string(&argv_log).expect("argv");
    assert!(argv.contains("--input-format stream-json"), "argv: {argv}");

    let stdin_raw = fs::read_to_string(&stdin_log).expect("stdin");
    let event: Value = serde_json::from_str(stdin_raw.trim()).expect("valid json line");
    let blocks = event["message"]["content"]
        .as_array()
        .expect("content blocks");
    assert_eq!(blocks.len(), 1);
    assert!(blocks[0]["text"]
        .as_str()
        .unwrap()
        .contains("/tmp/notes.txt"));

    let emitted = handle.emitted_events.lock().expect("emitted");
    let user_messages: Vec<(String, Vec<AgentMessageAttachment>)> = emitted
        .iter()
        .filter_map(|e| match e {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::UserMessage {
                        text, attachments, ..
                    },
                ..
            } => Some((text.clone(), attachments.clone())),
            _ => None,
        })
        .collect();
    assert_eq!(user_messages, vec![("   ".into(), attachments)]);
    drop(emitted);
    handle.shutdown();
}
