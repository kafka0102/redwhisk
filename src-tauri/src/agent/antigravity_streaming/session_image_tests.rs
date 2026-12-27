//! Antigravity 图片多模态输入测试：支持时内联 base64 `image` 块，不支持时报错拒发。

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::session::AntigravitySessionHandle;
use super::session_test_support::{base_config, turn_completed_count, wait_until, write_script};
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::types::agent_session::{AgentAttachmentKind, AgentMessageAttachment};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

fn image_acp_script(image_cap: bool) -> String {
    format!(
        r#"#!/usr/bin/env bash
log="__LOG__"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"protocolVersion":1,"agentCapabilities":{{"promptCapabilities":{{"image":{image_cap}}}}}}}}}\n' "$id"
      ;;
    session/new)
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"sessionId":"ag-img-1"}}}}\n' "$id"
      ;;
    session/prompt)
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"stopReason":"end_turn"}}}}\n' "$id"
      ;;
  esac
done
"#
    )
}

#[test]
fn image_attachment_sends_base64_image_block_when_supported() {
    let temp = tempfile::tempdir().expect("temp");
    let png_path = temp.path().join("shot.png");
    let txt_path = temp.path().join("notes.txt");
    fs::write(&png_path, b"\x89PNG\r\n\x1a\n").expect("write png");
    fs::write(&txt_path, b"hello").expect("write txt");

    let log_path = temp.path().join("img-ok.log");
    let binary = write_script(
        temp.path(),
        "fake-img-ok.sh",
        &image_acp_script(true).replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    AgentSessionHandle::send_message(
        &handle,
        "inspect screenshot".to_string(),
        vec![
            AgentMessageAttachment {
                path: png_path.to_string_lossy().into_owned(),
                display_name: "shot.png".to_string(),
                kind: AgentAttachmentKind::Image,
            },
            AgentMessageAttachment {
                path: txt_path.to_string_lossy().into_owned(),
                display_name: "notes.txt".to_string(),
                kind: AgentAttachmentKind::Text,
            },
        ],
    )
    .expect("send with image");

    wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });

    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(traffic.contains("\"type\":\"image\""), "{traffic}");
    assert!(traffic.contains("\"mimeType\":\"image/png\""), "{traffic}");
    assert!(traffic.contains("\"data\":\"iVBORw0KGgo=\""), "{traffic}");
    assert!(traffic.contains("notes.txt:"), "{traffic}");
    let emitted = event_log.lock().expect("events");
    let user_messages: Vec<(String, Vec<AgentMessageAttachment>)> = emitted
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
    assert_eq!(
        user_messages,
        vec![(
            "inspect screenshot".to_string(),
            vec![
                AgentMessageAttachment {
                    path: png_path.to_string_lossy().into_owned(),
                    display_name: "shot.png".to_string(),
                    kind: AgentAttachmentKind::Image,
                },
                AgentMessageAttachment {
                    path: txt_path.to_string_lossy().into_owned(),
                    display_name: "notes.txt".to_string(),
                    kind: AgentAttachmentKind::Text,
                },
            ],
        )]
    );
    drop(emitted);
    handle.shutdown();
}

#[test]
fn empty_text_with_image_attachment_omits_empty_text_block_and_emits_attachments() {
    let temp = tempfile::tempdir().expect("temp");
    let png_path = temp.path().join("only.png");
    fs::write(&png_path, b"\x89PNG\r\n\x1a\n").expect("write png");
    let attachment = AgentMessageAttachment {
        path: png_path.to_string_lossy().into_owned(),
        display_name: "only.png".to_string(),
        kind: AgentAttachmentKind::Image,
    };

    let log_path = temp.path().join("img-empty.log");
    let binary = write_script(
        temp.path(),
        "fake-img-empty.sh",
        &image_acp_script(true).replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    AgentSessionHandle::send_message(&handle, "   ".to_string(), vec![attachment.clone()])
        .expect("send image only");

    wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });

    let prompt_req: serde_json::Value = fs::read_to_string(&log_path)
        .expect("log")
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .find(|value| value["method"] == "session/prompt")
        .expect("session/prompt request");
    let blocks = prompt_req["params"]["prompt"].as_array().expect("blocks");
    assert_eq!(blocks.len(), 1);
    assert_eq!(blocks[0]["type"], "image");

    let emitted = event_log.lock().expect("events");
    let user_attachments: Vec<Vec<AgentMessageAttachment>> = emitted
        .iter()
        .filter_map(|event| match event {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::UserMessage { attachments, .. },
                ..
            } => Some(attachments.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(user_attachments, vec![vec![attachment]]);
    drop(emitted);
    handle.shutdown();
}

#[test]
fn image_attachment_is_rejected_when_server_does_not_declare_image_capability() {
    let temp = tempfile::tempdir().expect("temp");
    let png_path = temp.path().join("shot.png");
    fs::write(&png_path, b"\x89PNG").expect("write png");

    let log_path = temp.path().join("img-deny.log");
    let binary = write_script(
        temp.path(),
        "fake-img-deny.sh",
        &image_acp_script(false).replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    let error = AgentSessionHandle::send_message(
        &handle,
        "inspect screenshot".to_string(),
        vec![AgentMessageAttachment {
            path: png_path.to_string_lossy().into_owned(),
            display_name: "shot.png".to_string(),
            kind: AgentAttachmentKind::Image,
        }],
    )
    .expect_err("must reject image when unsupported");

    assert!(matches!(error, AgentSessionError::Protocol(_)), "{error:?}");
    assert!(error
        .to_string()
        .contains("image input is not supported by this connection"));

    let events = event_log.lock().expect("events").clone();
    assert!(events
        .iter()
        .all(|event| !matches!(event, AgentStreamEvent::TurnStarted { .. })));
    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(!traffic.contains("\"method\":\"session/prompt\""));
    handle.shutdown();
}
