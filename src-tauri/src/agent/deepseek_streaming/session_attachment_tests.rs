//! Attachment-only user message emission tests for DeepSeek ACP sessions.

use std::fs;
use std::sync::{Arc, Mutex};

use serde_json::Value;

use super::session::{DeepSeekSessionConfig, DeepSeekSessionHandle};
use super::session_tests::{wait_for_turn_completed, write_fake_dsh};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session::{AgentAttachmentKind, AgentMessageAttachment};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

#[test]
fn send_message_with_empty_text_and_attachment_omits_empty_block_and_emits_attachments() {
    let temp = tempfile::tempdir().expect("temp");
    let (binary, log) = write_fake_dsh(temp.path());
    let pdf = temp.path().join("spec.pdf");
    fs::write(&pdf, b"%PDF").expect("write pdf");
    let attachment = AgentMessageAttachment {
        path: pdf.to_string_lossy().into_owned(),
        display_name: "spec.pdf".into(),
        kind: AgentAttachmentKind::Pdf,
    };

    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle = DeepSeekSessionHandle::start(DeepSeekSessionConfig {
        project_id: 7,
        session_id: 10,
        binary: binary.to_string_lossy().into_owned(),
        cwd: temp.path().to_string_lossy().into_owned(),
        dangerous: false,
        mode_id: None,
        resume_session_id: None,
        broadcaster: AgentEventBroadcaster::new(),
        spawn_overrides: ProviderSpawnOverrides::default(),
        event_log: Arc::clone(&event_log),
    })
    .expect("start");

    let h: &dyn AgentSessionHandle = &handle;
    h.send_message("  ".into(), vec![attachment.clone()])
        .expect("send with attachment");

    let events = wait_for_turn_completed(&event_log);
    let user_messages: Vec<(String, Vec<AgentMessageAttachment>)> = events
        .iter()
        .filter_map(|event| match event {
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
    assert_eq!(user_messages, vec![("  ".into(), vec![attachment])]);

    let prompt_req: Value = fs::read_to_string(&log)
        .expect("log")
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|value| value["method"] == "session/prompt")
        .expect("session/prompt");
    let blocks = prompt_req["params"]["prompt"].as_array().expect("blocks");
    assert_eq!(blocks.len(), 1);
    assert_eq!(blocks[0]["text"], format!("spec.pdf: {}", pdf.display()));
    handle.shutdown();
}
