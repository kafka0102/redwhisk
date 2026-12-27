//! 出站 `session/prompt` 内容块构造。
//!
//! 当 `initialize` 显式声明 `promptCapabilities.image == true` 时，受支持的图片
//! （PNG/JPEG/WebP/GIF）读盘并编码为 ACP base64 `image` 块；其它附件拼文本路径。
//! 未声明图片能力时，带图片的发送必须失败，绝不静默丢图。

use std::fs;
use std::path::Path;

use base64::Engine;
use serde_json::{json, Value};

use crate::agent::antigravity_streaming::transport::AntigravityStreamingError;
use crate::types::agent_session::AgentMessageAttachment;
use crate::types::agent_session_stream::AgentTimelineItem;

const IMAGE_UNSUPPORTED_ERROR: &str = "image input is not supported by this connection";

pub(super) fn user_message_timeline_item(
    text: String,
    message_id: String,
    attachments: Vec<AgentMessageAttachment>,
) -> AgentTimelineItem {
    AgentTimelineItem::UserMessage {
        text,
        message_id: Some(message_id),
        attachments,
    }
}

/// 仅当 `initialize` 结果显式声明 `/agentCapabilities/promptCapabilities/image == true`
/// 时才认为对端支持图片多模态输入。
pub fn declares_image_input(initialize_result: &Value) -> bool {
    initialize_result
        .pointer("/agentCapabilities/promptCapabilities/image")
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// 将用户文本与附件组装为 ACP `session/prompt` 的 `prompt` 块数组。
pub fn build_prompt_blocks(
    text: &str,
    attachments: &[AgentMessageAttachment],
    images_supported: bool,
) -> Result<Vec<Value>, AntigravityStreamingError> {
    if !images_supported
        && attachments
            .iter()
            .any(|attachment| supported_image_mime(&attachment.path).is_some())
    {
        return Err(AntigravityStreamingError::Protocol(
            IMAGE_UNSUPPORTED_ERROR.to_string(),
        ));
    }

    let mut blocks = Vec::new();
    if !text.trim().is_empty() || attachments.is_empty() {
        blocks.push(json!({ "type": "text", "text": text }));
    }
    for attachment in attachments {
        if let Some(mime) = supported_image_mime(&attachment.path) {
            blocks.push(image_block(attachment, mime)?);
        } else {
            blocks.push(json!({
                "type": "text",
                "text": format!("{}: {}", attachment.display_name, attachment.path),
            }));
        }
    }
    Ok(blocks)
}

fn supported_image_mime(path: &str) -> Option<&'static str> {
    let extension = Path::new(path.trim())
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match extension.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn image_block(
    attachment: &AgentMessageAttachment,
    mime: &str,
) -> Result<Value, AntigravityStreamingError> {
    let path = Path::new(attachment.path.trim());
    let bytes = fs::read(path).map_err(|error| {
        AntigravityStreamingError::Protocol(format!(
            "failed to read image attachment {}: {error}",
            attachment.path
        ))
    })?;
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(json!({
        "type": "image",
        "mimeType": mime,
        "data": data,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::agent_session::AgentAttachmentKind;

    fn attachment(
        path: &Path,
        display_name: &str,
        kind: AgentAttachmentKind,
    ) -> AgentMessageAttachment {
        AgentMessageAttachment {
            path: path.to_string_lossy().into_owned(),
            display_name: display_name.to_string(),
            kind,
        }
    }

    #[test]
    fn declares_image_input_requires_explicit_boolean_true() {
        assert!(declares_image_input(&json!({
            "agentCapabilities": { "promptCapabilities": { "image": true } }
        })));
        assert!(!declares_image_input(&json!({
            "agentCapabilities": { "promptCapabilities": { "image": false } }
        })));
        assert!(!declares_image_input(&json!({
            "agentCapabilities": { "promptCapabilities": { "image": "true" } }
        })));
        assert!(!declares_image_input(&json!({ "protocolVersion": 1 })));
    }

    #[test]
    fn encodes_supported_images_as_base64_and_keeps_non_images_as_text_paths() {
        let temp = tempfile::tempdir().expect("tempdir");
        let png = temp.path().join("shot.PNG");
        let jpg = temp.path().join("a.jpg");
        let jpeg = temp.path().join("b.jpeg");
        let webp = temp.path().join("c.webp");
        let gif = temp.path().join("d.gif");
        let pdf = temp.path().join("doc.pdf");
        let txt = temp.path().join("notes.txt");

        fs::write(&png, b"\x89PNG\r\n\x1a\n").expect("png");
        fs::write(&jpg, b"\xff\xd8\xff\xd9").expect("jpg");
        fs::write(&jpeg, b"\xff\xd8\xff\xdb").expect("jpeg");
        fs::write(&webp, b"RIFF\x00\x00\x00\x00WEBP").expect("webp");
        fs::write(&gif, b"GIF89a").expect("gif");
        fs::write(&pdf, b"%PDF-1.4").expect("pdf");
        fs::write(&txt, b"hello").expect("txt");

        let blocks = build_prompt_blocks(
            "inspect attachments",
            &[
                attachment(&png, "shot.PNG", AgentAttachmentKind::Image),
                attachment(&jpg, "a.jpg", AgentAttachmentKind::Image),
                attachment(&jpeg, "b.jpeg", AgentAttachmentKind::Image),
                attachment(&webp, "c.webp", AgentAttachmentKind::Image),
                attachment(&gif, "d.gif", AgentAttachmentKind::Image),
                attachment(&pdf, "doc.pdf", AgentAttachmentKind::Pdf),
                attachment(&txt, "notes.txt", AgentAttachmentKind::Text),
            ],
            true,
        )
        .expect("prompt blocks");

        assert_eq!(
            blocks,
            vec![
                json!({ "type": "text", "text": "inspect attachments" }),
                json!({ "type": "image", "mimeType": "image/png", "data": "iVBORw0KGgo=" }),
                json!({ "type": "image", "mimeType": "image/jpeg", "data": "/9j/2Q==" }),
                json!({ "type": "image", "mimeType": "image/jpeg", "data": "/9j/2w==" }),
                json!({ "type": "image", "mimeType": "image/webp", "data": "UklGRgAAAABXRUJQ" }),
                json!({ "type": "image", "mimeType": "image/gif", "data": "R0lGODlh" }),
                json!({ "type": "text", "text": format!("doc.pdf: {}", pdf.display()) }),
                json!({ "type": "text", "text": format!("notes.txt: {}", txt.display()) }),
            ]
        );
    }

    #[test]
    fn rejects_image_attachments_with_english_protocol_error_when_unsupported() {
        let temp = tempfile::tempdir().expect("tempdir");
        let png = temp.path().join("shot.png");
        fs::write(&png, b"\x89PNG").expect("png");

        let error = build_prompt_blocks(
            "look",
            &[attachment(&png, "shot.png", AgentAttachmentKind::Image)],
            false,
        )
        .expect_err("must reject unsupported image");

        assert!(matches!(error, AntigravityStreamingError::Protocol(_)));
        assert!(error
            .to_string()
            .contains("image input is not supported by this connection"));
    }

    #[test]
    fn allows_non_image_attachments_when_images_are_unsupported() {
        let temp = tempfile::tempdir().expect("tempdir");
        let pdf = temp.path().join("report.pdf");
        fs::write(&pdf, b"%PDF").expect("pdf");

        let blocks = build_prompt_blocks(
            "read pdf",
            &[attachment(&pdf, "report.pdf", AgentAttachmentKind::Pdf)],
            false,
        )
        .expect("non-image allowed");

        assert_eq!(
            blocks,
            vec![
                json!({ "type": "text", "text": "read pdf" }),
                json!({ "type": "text", "text": format!("report.pdf: {}", pdf.display()) }),
            ]
        );
    }

    #[test]
    fn returns_protocol_error_when_image_file_is_unreadable() {
        let temp = tempfile::tempdir().expect("tempdir");
        let missing = temp.path().join("missing.png");

        let error = build_prompt_blocks(
            "look",
            &[attachment(
                &missing,
                "missing.png",
                AgentAttachmentKind::Image,
            )],
            true,
        )
        .expect_err("missing image must fail");

        assert!(matches!(error, AntigravityStreamingError::Protocol(_)));
        assert!(error
            .to_string()
            .contains("failed to read image attachment"));
    }

    #[test]
    fn omits_empty_text_block_when_attachments_present_and_keeps_it_when_empty() {
        let temp = tempfile::tempdir().expect("tempdir");
        let pdf = temp.path().join("report.pdf");
        fs::write(&pdf, b"%PDF").expect("pdf");

        let with_att = build_prompt_blocks(
            "   ",
            &[attachment(&pdf, "report.pdf", AgentAttachmentKind::Pdf)],
            false,
        )
        .expect("blocks with attachment");
        assert_eq!(
            with_att,
            vec![json!({ "type": "text", "text": format!("report.pdf: {}", pdf.display()) })]
        );

        let without_att = build_prompt_blocks("", &[], false).expect("empty fallback");
        assert_eq!(without_att, vec![json!({ "type": "text", "text": "" })]);
    }
}
