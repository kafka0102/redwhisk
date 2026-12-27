//! Antigravity steer attachment emission tests.

use std::fs;
use std::sync::{Arc, Mutex};

use serde_json::Value;

use super::session_steer_tests::{send_ok, start_handle, wait_assistant, wait_completed};
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session::{AgentAttachmentKind, AgentMessageAttachment};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

#[test]
fn steer_with_empty_text_and_image_omits_empty_text_block_and_emits_attachments() {
    let temp = tempfile::tempdir().expect("temp");
    let png = temp.path().join("steer.png");
    fs::write(&png, b"\x89PNG\r\n\x1a\n").expect("write png");
    let image = AgentMessageAttachment {
        path: png.to_string_lossy().into_owned(),
        display_name: "steer.png".into(),
        kind: AgentAttachmentKind::Image,
    };

    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let (handle, log_path, _) = start_handle(temp.path(), true, &event_log);
    let h: &dyn AgentSessionHandle = &handle;

    let gate = temp.path().join("steer-att.gate");
    send_ok(h, format!("hold_step1:{}:nowin", gate.display()));
    wait_assistant(&event_log, "part 1", 1);

    h.steer_turn("".into(), vec![image.clone()])
        .expect("steer image only");
    fs::write(&gate, b"go").expect("release gate");
    let events = wait_completed(&event_log, 1);

    let steer_prompt: Value = fs::read_to_string(&log_path)
        .expect("traffic")
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|value| value["method"] == "session/prompt")
        .nth(1)
        .expect("second session/prompt request");
    let blocks = steer_prompt["params"]["prompt"].as_array().expect("blocks");
    assert_eq!(blocks.len(), 1);
    assert_eq!(blocks[0]["type"], "image");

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
    assert_eq!(user_messages.len(), 2);
    assert_eq!(user_messages[1], ("".into(), vec![image]));
    handle.shutdown();
}
