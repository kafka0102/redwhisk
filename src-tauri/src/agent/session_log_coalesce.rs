//! 助手 / 推理快照落盘合并。
//!
//! Grok 每一帧都带上当前完整正文。逐帧追加会让一份几十万字节的回复写成十几 GB。
//! 同一条快照只在正文至少增长一个步长、或被下一条别的事件打断时才追加一行。

use std::borrow::Cow;
use std::fs::File;
use std::io::{self, Seek, SeekFrom, Write};

use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, ToolCallDetail,
};

/// 同一条快照再次落盘前，正文至少要增长这么多字节。
const SNAPSHOT_PERSIST_STRIDE: usize = 16 * 1024;
/// 单条 `shell.output` 或 `unknown.raw_input` / `raw_output` 落盘上限（64 KiB）。
const MAX_TOOL_PAYLOAD_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
enum SnapshotKey {
    Assistant {
        message_id: String,
        subagent_id: Option<String>,
    },
    Reasoning {
        subagent_id: Option<String>,
    },
}

#[derive(Debug)]
struct PendingSnapshot {
    key: SnapshotKey,
    persisted_len: usize,
    persisted_has_duration: bool,
    envelope: AgentStreamEventEnvelope,
}

#[derive(Debug, Default)]
pub(crate) struct SnapshotLogState {
    log_path: Option<String>,
    pending: Option<PendingSnapshot>,
}

impl SnapshotLogState {
    pub(crate) fn reset_for_path(&mut self, log_path: String) {
        self.log_path = Some(log_path);
        self.pending = None;
    }

    pub(crate) fn log_path(&self) -> Option<&str> {
        self.log_path.as_deref()
    }

    /// 写入 `envelope`。跳过中间帧时返回 `None`；真正落盘时返回该行起始偏移。
    pub(crate) fn write_envelope(
        &mut self,
        file: &mut File,
        envelope: &AgentStreamEventEnvelope,
    ) -> io::Result<Option<u64>> {
        let Some(key) = snapshot_key(&envelope.event) else {
            self.flush_pending(file)?;
            let bounded = truncate_oversize_tool_payload(envelope);
            return append_line(file, bounded.as_ref()).map(Some);
        };
        if self
            .pending
            .as_ref()
            .is_some_and(|pending| pending.key != key)
        {
            self.flush_pending(file)?;
        }
        let (persisted_len, persisted_has_duration) = self
            .pending
            .as_ref()
            .filter(|pending| pending.key == key)
            .map(|pending| (pending.persisted_len, pending.persisted_has_duration))
            .unwrap_or((0, false));
        self.pending = Some(PendingSnapshot {
            key,
            persisted_len,
            persisted_has_duration,
            envelope: envelope.clone(),
        });
        let text_len = snapshot_text_len(&envelope.event);
        if persisted_len == 0 || text_len.saturating_sub(persisted_len) >= SNAPSHOT_PERSIST_STRIDE {
            return self.flush_pending(file);
        }
        Ok(None)
    }

    fn flush_pending(&mut self, file: &mut File) -> io::Result<Option<u64>> {
        let Some(pending) = self.pending.as_mut() else {
            return Ok(None);
        };
        let text_len = snapshot_text_len(&pending.envelope.event);
        let incoming_has_duration = event_has_reasoning_duration(&pending.envelope.event);
        if pending.persisted_len > 0
            && text_len <= pending.persisted_len
            && !(!pending.persisted_has_duration && incoming_has_duration)
        {
            return Ok(None);
        }
        let offset = append_line(file, &pending.envelope)?;
        pending.persisted_len = text_len;
        pending.persisted_has_duration = incoming_has_duration;
        Ok(Some(offset))
    }
}

fn snapshot_key(event: &AgentStreamEvent) -> Option<SnapshotKey> {
    match event {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::AssistantMessage {
                    message_id: Some(message_id),
                    subagent_id,
                    ..
                },
            ..
        } => Some(SnapshotKey::Assistant {
            message_id: message_id.clone(),
            subagent_id: subagent_id.clone(),
        }),
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning { subagent_id, .. },
            ..
        } => Some(SnapshotKey::Reasoning {
            subagent_id: subagent_id.clone(),
        }),
        _ => None,
    }
}

fn snapshot_text_len(event: &AgentStreamEvent) -> usize {
    match event {
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text, .. },
            ..
        }
        | AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning { text, .. },
            ..
        } => text.as_str().len(),
        _ => 0,
    }
}

fn event_has_reasoning_duration(event: &AgentStreamEvent) -> bool {
    matches!(
        event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning {
                duration_ms: Some(_),
                ..
            },
            ..
        }
    )
}

fn append_line(file: &mut File, envelope: &AgentStreamEventEnvelope) -> io::Result<u64> {
    let offset = file.seek(SeekFrom::End(0))?;
    let line = serde_json::to_string(envelope)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    file.write_all(line.as_bytes())?;
    file.write_all(b"\n")?;
    file.flush()?;
    Ok(offset)
}

fn truncate_oversize_tool_payload(
    envelope: &AgentStreamEventEnvelope,
) -> Cow<'_, AgentStreamEventEnvelope> {
    let AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall { detail, .. },
        ..
    } = &envelope.event
    else {
        return Cow::Borrowed(envelope);
    };

    let needs_truncation = match detail {
        ToolCallDetail::Shell {
            output: Some(output),
            ..
        } => output.len() > MAX_TOOL_PAYLOAD_BYTES,
        ToolCallDetail::Unknown {
            raw_input,
            raw_output,
        } => {
            raw_input
                .as_ref()
                .is_some_and(|text| text.len() > MAX_TOOL_PAYLOAD_BYTES)
                || raw_output
                    .as_ref()
                    .is_some_and(|text| text.len() > MAX_TOOL_PAYLOAD_BYTES)
        }
        _ => false,
    };

    if !needs_truncation {
        return Cow::Borrowed(envelope);
    }

    let mut cloned = envelope.clone();
    if let AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall { detail, .. },
        ..
    } = &mut cloned.event
    {
        match detail {
            ToolCallDetail::Shell {
                output: Some(output),
                ..
            } => {
                if let Some(truncated) = truncate_utf8_middle(output, MAX_TOOL_PAYLOAD_BYTES) {
                    *output = truncated;
                }
            }
            ToolCallDetail::Unknown {
                raw_input,
                raw_output,
            } => {
                if let Some(input) = raw_input.as_mut() {
                    if let Some(truncated) = truncate_utf8_middle(input, MAX_TOOL_PAYLOAD_BYTES) {
                        *input = truncated;
                    }
                }
                if let Some(output) = raw_output.as_mut() {
                    if let Some(truncated) = truncate_utf8_middle(output, MAX_TOOL_PAYLOAD_BYTES) {
                        *output = truncated;
                    }
                }
            }
            _ => {}
        }
    }
    Cow::Owned(cloned)
}

fn truncate_utf8_middle(text: &str, max_bytes: usize) -> Option<String> {
    if text.len() <= max_bytes {
        return None;
    }

    let worst_notice_len = format!("\n... [truncated {} bytes] ...\n", text.len()).len();
    if max_bytes <= worst_notice_len {
        let end = floor_char_boundary(text, max_bytes);
        return Some(text[..end].to_string());
    }

    let payload_budget = max_bytes - worst_notice_len;
    let head_budget = payload_budget / 2;
    let tail_budget = payload_budget - head_budget;

    let head_end = floor_char_boundary(text, head_budget);
    let tail_start = ceil_char_boundary(text, text.len().saturating_sub(tail_budget));
    let omitted = tail_start.saturating_sub(head_end);
    let notice = format!("\n... [truncated {omitted} bytes] ...\n");

    let mut result = String::with_capacity(head_end + notice.len() + (text.len() - tail_start));
    result.push_str(&text[..head_end]);
    result.push_str(&notice);
    result.push_str(&text[tail_start..]);
    Some(result)
}

fn floor_char_boundary(text: &str, index: usize) -> usize {
    if index >= text.len() {
        return text.len();
    }
    let mut i = index;
    while i > 0 && !text.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn ceil_char_boundary(text: &str, index: usize) -> usize {
    if index >= text.len() {
        return text.len();
    }
    let mut i = index;
    while i < text.len() && !text.is_char_boundary(i) {
        i += 1;
    }
    i
}

#[cfg(test)]
#[path = "session_log_coalesce_tests.rs"]
mod tests;
