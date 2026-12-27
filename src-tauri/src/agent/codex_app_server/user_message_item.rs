//! Codex `userMessage` thread item 解析：提取正文与结构化附件。

use std::path::Path;

use serde_json::Value;

use crate::types::agent_session::{AgentAttachmentKind, AgentMessageAttachment};
use crate::types::agent_session_attachment::attachment_kind_from_path;

/// Non-image attachment marker shared with `session::build_turn_input` (`[附件] `).
pub(super) const ATTACHMENT_TEXT_PREFIX: &str = "[\u{9644}\u{4ef6}] ";

/// Extracts display text and structured attachments from a Codex `userMessage` item.
pub(super) fn extract_user_message_parts(item: &Value) -> (String, Vec<AgentMessageAttachment>) {
    let Some(array) = item.get("content").and_then(Value::as_array) else {
        return (String::new(), Vec::new());
    };
    let mut text_parts = Vec::new();
    let mut attachments = Vec::new();
    for entry in array {
        match entry.get("type").and_then(Value::as_str) {
            Some("localImage" | "local_image") => {
                if let Some(path) = entry
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                {
                    attachments.push(AgentMessageAttachment {
                        path: path.to_string(),
                        display_name: basename_or_full_path(path),
                        kind: AgentAttachmentKind::Image,
                    });
                }
            }
            Some("text") => {
                let Some(raw_text) = entry.get("text").and_then(Value::as_str) else {
                    continue;
                };
                if let Some(attachment) = parse_attachment_text_block(raw_text) {
                    attachments.push(attachment);
                } else {
                    text_parts.push(raw_text);
                }
            }
            _ => {}
        }
    }
    (text_parts.join("\n"), attachments)
}

fn parse_attachment_text_block(raw_text: &str) -> Option<AgentMessageAttachment> {
    if raw_text.contains('\n') || raw_text.contains('\r') {
        return None;
    }
    let rest = raw_text.strip_prefix(ATTACHMENT_TEXT_PREFIX)?;
    let (raw_name, raw_path) = rest.split_once(": ")?;
    let display_name = raw_name.trim();
    let path = raw_path.trim();
    if display_name.is_empty() || path.is_empty() {
        return None;
    }
    Some(AgentMessageAttachment {
        path: path.to_string(),
        display_name: display_name.to_string(),
        kind: attachment_kind_from_path(path),
    })
}

fn basename_or_full_path(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .unwrap_or(path)
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::agent_session::AgentAttachmentKind;
    use serde_json::json;

    #[test]
    fn extracts_local_image_variants_and_skips_blank_path() {
        let item = json!({
            "type": "userMessage",
            "content": [
                { "type": "localImage", "path": " /data/a.png " },
                { "type": "local_image", "path": "/data/sub/b.jpg" },
                { "type": "localImage", "path": "/" },
                { "type": "localImage", "path": "   " },
                { "type": "local_image" },
                { "type": "text", "text": "inspect both" }
            ]
        });

        let (text, attachments) = extract_user_message_parts(&item);
        assert_eq!(text, "inspect both");
        assert_eq!(
            attachments,
            vec![
                AgentMessageAttachment {
                    path: "/data/a.png".into(),
                    display_name: "a.png".into(),
                    kind: AgentAttachmentKind::Image,
                },
                AgentMessageAttachment {
                    path: "/data/sub/b.jpg".into(),
                    display_name: "b.jpg".into(),
                    kind: AgentAttachmentKind::Image,
                },
                AgentMessageAttachment {
                    path: "/".into(),
                    display_name: "/".into(),
                    kind: AgentAttachmentKind::Image,
                },
            ]
        );
    }

    #[test]
    fn extracts_single_line_attachment_text_block_without_polluting_body() {
        let pdf_marker = format!("{ATTACHMENT_TEXT_PREFIX}spec.pdf: /data/spec.pdf");
        let md_marker = format!("{ATTACHMENT_TEXT_PREFIX}notes.md: /data/notes.md");
        let item = json!({
            "type": "userMessage",
            "content": [
                { "type": "text", "text": "review docs" },
                { "type": "text", "text": pdf_marker },
                { "type": "text", "text": md_marker }
            ]
        });

        let (text, attachments) = extract_user_message_parts(&item);
        assert_eq!(text, "review docs");
        assert_eq!(
            attachments,
            vec![
                AgentMessageAttachment {
                    path: "/data/spec.pdf".into(),
                    display_name: "spec.pdf".into(),
                    kind: AgentAttachmentKind::Pdf,
                },
                AgentMessageAttachment {
                    path: "/data/notes.md".into(),
                    display_name: "notes.md".into(),
                    kind: AgentAttachmentKind::Text,
                },
            ]
        );
    }

    #[test]
    fn keeps_multiline_untagged_and_malformed_marker_text_blocks_in_body() {
        let multiline = format!("{ATTACHMENT_TEXT_PREFIX}spec.pdf: /data/spec.pdf\nsecond line");
        let cr_multiline = format!("{ATTACHMENT_TEXT_PREFIX}spec.pdf: /data/spec.pdf\rsecond line");
        let blank_name = format!("{ATTACHMENT_TEXT_PREFIX}   : /data/spec.pdf");
        let blank_path = format!("{ATTACHMENT_TEXT_PREFIX}spec.pdf:    ");
        let no_separator = format!("{ATTACHMENT_TEXT_PREFIX}spec.pdf /data/spec.pdf");
        let item = json!({
            "type": "userMessage",
            "content": [
                { "type": "text", "text": "plain line" },
                { "type": "text", "text": multiline },
                { "type": "text", "text": cr_multiline },
                { "type": "text", "text": blank_name },
                { "type": "text", "text": blank_path },
                { "type": "text", "text": no_separator }
            ]
        });

        let (text, attachments) = extract_user_message_parts(&item);
        assert!(attachments.is_empty());
        assert_eq!(
            text,
            [
                "plain line",
                multiline.as_str(),
                cr_multiline.as_str(),
                blank_name.as_str(),
                blank_path.as_str(),
                no_separator.as_str(),
            ]
            .join("\n")
        );
    }

    #[test]
    fn attachment_only_user_message_returns_empty_text_and_attachments() {
        let item = json!({
            "type": "userMessage",
            "content": [
                { "type": "localImage", "path": "/data/only.png" }
            ]
        });

        let (text, attachments) = extract_user_message_parts(&item);
        assert_eq!(text, "");
        assert_eq!(attachments.len(), 1);
        assert_eq!(attachments[0].display_name, "only.png");
    }

    #[test]
    fn map_thread_item_populates_user_message_attachments_and_stripped_text() {
        let marker = format!("{ATTACHMENT_TEXT_PREFIX}spec.pdf: /data/spec.pdf");
        let mapped = super::super::thread_item::map_thread_item(
            &json!({
                "id": "u-att-1",
                "type": "userMessage",
                "content": [
                    { "type": "text", "text": "check" },
                    { "type": "localImage", "path": "/data/shot.png" },
                    { "type": "text", "text": marker }
                ]
            }),
            true,
        );
        assert_eq!(
            mapped,
            Some(
                crate::types::agent_session_stream::AgentTimelineItem::UserMessage {
                    text: "check".into(),
                    message_id: Some("u-att-1".into()),
                    attachments: vec![
                        AgentMessageAttachment {
                            path: "/data/shot.png".into(),
                            display_name: "shot.png".into(),
                            kind: AgentAttachmentKind::Image,
                        },
                        AgentMessageAttachment {
                            path: "/data/spec.pdf".into(),
                            display_name: "spec.pdf".into(),
                            kind: AgentAttachmentKind::Pdf,
                        },
                    ],
                }
            )
        );
    }

    #[test]
    fn build_turn_input_skips_blank_text_block_and_keeps_non_empty_text() {
        use super::super::client::TurnInput;
        use super::super::session::build_turn_input;

        let attachments = vec![AgentMessageAttachment {
            path: "/data/only.png".into(),
            display_name: "only.png".into(),
            kind: AgentAttachmentKind::Image,
        }];
        let blank_blocks = match build_turn_input("   ".into(), &attachments) {
            TurnInput::Blocks(blocks) => blocks,
            other => panic!("expected TurnInput::Blocks, got {other:?}"),
        };
        assert_eq!(
            blank_blocks,
            vec![json!({ "type": "localImage", "path": "/data/only.png", "detail": "high" })]
        );

        let text_blocks = match build_turn_input("caption".into(), &attachments) {
            TurnInput::Blocks(blocks) => blocks,
            other => panic!("expected TurnInput::Blocks, got {other:?}"),
        };
        assert_eq!(text_blocks.len(), 2);
        assert_eq!(text_blocks[0]["text"], "caption");
    }
}
