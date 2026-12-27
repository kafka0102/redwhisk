use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::time::{Duration, Instant};

use tempfile::tempdir;

use super::*;
use crate::agent::session_handle::{
    AgentMessageDispatchContext, AgentSessionError, AgentSessionHandle, ResolvedSkillMention,
};
use crate::types::agent_session::AgentPermissionDecision;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

#[test]
fn start_with_resume_exposes_thread_id() {
    let handle = OpenCodeSessionHandle::start(OpenCodeSessionConfig {
        project_id: 1,
        session_id: 2,
        binary: "opencode".into(),
        cwd: "/tmp".into(),
        model: None,
        dangerous: false,
        mode_id: None,
        broadcaster: AgentEventBroadcaster::new(),
        resume_session_id: Some("ses_resume".into()),
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("start");
    assert_eq!(handle.thread_id().as_deref(), Some("ses_resume"));
}

#[test]
fn start_without_resume_has_no_thread_id_yet() {
    let handle = OpenCodeSessionHandle::start(OpenCodeSessionConfig {
        project_id: 1,
        session_id: 2,
        binary: "opencode".into(),
        cwd: "/tmp".into(),
        model: Some("x".into()),
        dangerous: true,
        mode_id: Some("full-access".into()),
        broadcaster: AgentEventBroadcaster::new(),
        resume_session_id: None,
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("start");
    assert!(handle.thread_id().is_none());
}

#[test]
fn handle_rejects_permission_and_modes() {
    let handle = OpenCodeSessionHandle::start(OpenCodeSessionConfig {
        project_id: 1,
        session_id: 2,
        binary: "opencode".into(),
        cwd: "/tmp".into(),
        model: None,
        dangerous: false,
        mode_id: None,
        broadcaster: AgentEventBroadcaster::new(),
        resume_session_id: None,
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("start");
    let as_trait: &dyn AgentSessionHandle = &handle;
    assert!(matches!(
        as_trait.respond_permission("r1", AgentPermissionDecision::Accept),
        Err(AgentSessionError::NotRunning(_))
    ));
    assert!(matches!(
        as_trait.set_mode("auto"),
        Err(AgentSessionError::UnsupportedMode(_))
    ));
    assert!(matches!(
        as_trait.set_effort(Some("high".into())),
        Err(AgentSessionError::UnsupportedMode(_))
    ));
}

#[test]
fn send_message_with_context_appends_skill_instructions_to_argv_without_polluting_user_message() {
    let temp = tempdir().expect("temp");
    let argv_log = temp.path().join("opencode-argv.log");
    let done_flag = temp.path().join("opencode.done");
    let script_path = temp.path().join("mock-opencode.sh");
    let script = format!(
        r#"#!/bin/sh
printf '%s\n' "$@" > "{}"
touch "{}"
printf '%s\n' '{{"type":"step_finish","part":{{"reason":"stop"}}}}'
"#,
        argv_log.display(),
        done_flag.display()
    );
    fs::write(&script_path, script).expect("write");
    let mut perms = fs::metadata(&script_path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&script_path, perms).expect("chmod");

    let handle = OpenCodeSessionHandle::start(OpenCodeSessionConfig {
        project_id: 1,
        session_id: 2,
        binary: script_path.to_string_lossy().into_owned(),
        cwd: temp.path().to_string_lossy().into_owned(),
        model: None,
        dangerous: false,
        mode_id: None,
        broadcaster: AgentEventBroadcaster::new(),
        resume_session_id: None,
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("start");
    let h: &dyn AgentSessionHandle = &handle;

    let raw_text = "explain $tdd flow".to_string();
    let ctx = AgentMessageDispatchContext {
        resolved_skills: vec![ResolvedSkillMention {
            name: "tdd".into(),
            path: "/repo/.agents/skills/tdd/SKILL.md".into(),
            disable_model_invocation: false,
        }],
    };
    h.send_message_with_context(raw_text.clone(), Vec::new(), ctx)
        .expect("send with context");

    let deadline = Instant::now() + Duration::from_secs(5);
    while !done_flag.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(15));
    }
    assert!(done_flag.exists(), "opencode script did not run");

    let argv = fs::read_to_string(&argv_log).expect("argv");
    assert!(argv.contains("[Explicitly invoked skills"));
    assert!(argv.contains("- $tdd: /repo/.agents/skills/tdd/SKILL.md"));
    assert!(!argv.contains("--command"));

    let emitted = handle.emitted_events.lock().expect("events");
    let user_texts: Vec<String> = emitted
        .iter()
        .filter_map(|e| match e {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::UserMessage { text, .. },
                ..
            } => Some(text.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(user_texts, vec![raw_text]);
    drop(emitted);
    handle.shutdown();
}

#[test]
fn send_message_with_empty_text_and_attachment_omits_leading_blank_lines_and_emits_attachments() {
    use crate::types::agent_session::AgentAttachmentKind;

    let temp = tempdir().expect("temp");
    let argv_log = temp.path().join("opencode-att-argv.log");
    let done_flag = temp.path().join("opencode-att.done");
    let script_path = temp.path().join("mock-opencode-att.sh");
    let script = format!(
        r#"#!/bin/sh
printf '%s\n' "$@" > "{}"
touch "{}"
printf '%s\n' '{{"type":"step_finish","part":{{"reason":"stop"}}}}'
"#,
        argv_log.display(),
        done_flag.display()
    );
    fs::write(&script_path, script).expect("write");
    let mut perms = fs::metadata(&script_path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&script_path, perms).expect("chmod");

    let handle = OpenCodeSessionHandle::start(OpenCodeSessionConfig {
        project_id: 1,
        session_id: 3,
        binary: script_path.to_string_lossy().into_owned(),
        cwd: temp.path().to_string_lossy().into_owned(),
        model: None,
        dangerous: false,
        mode_id: None,
        broadcaster: AgentEventBroadcaster::new(),
        resume_session_id: None,
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("start");
    let attachment = AgentMessageAttachment {
        path: "/tmp/spec.pdf".into(),
        display_name: "spec.pdf".into(),
        kind: AgentAttachmentKind::Pdf,
    };

    handle
        .send_message("".into(), vec![attachment.clone()])
        .expect("send with attachment");

    let deadline = Instant::now() + Duration::from_secs(5);
    while !done_flag.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(15));
    }
    assert!(done_flag.exists(), "opencode script did not run");

    let argv = fs::read_to_string(&argv_log).expect("argv");
    assert!(argv.contains("json\nAttachments:\n- spec.pdf: /tmp/spec.pdf\n"));
    assert!(!argv.contains("json\n\n\nAttachments:"));

    let emitted = handle.emitted_events.lock().expect("events");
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
    assert_eq!(user_messages, vec![("".into(), vec![attachment])]);
    drop(emitted);
    handle.shutdown();
}
