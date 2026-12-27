//! 工具调用大载荷截断（64 KiB 上限，保持 UTF-8 字符边界与头尾摘要）。

use std::borrow::Cow;

use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, ToolCallDetail,
};

/// 工具调用载荷落盘上限（64 KiB）。
#[cfg(test)]
pub(super) const MAX_TOOL_PAYLOAD_BYTES: usize = 64 * 1024;
#[cfg(not(test))]
const MAX_TOOL_PAYLOAD_BYTES: usize = 64 * 1024;

fn option_payload_exceeds_limit(field: &Option<String>) -> bool {
    field
        .as_ref()
        .is_some_and(|text| text.len() > MAX_TOOL_PAYLOAD_BYTES)
}

fn truncate_option_payload(field: &mut Option<String>) {
    if let Some(text) = field.as_mut() {
        if let Some(truncated) = truncate_utf8_middle(text, MAX_TOOL_PAYLOAD_BYTES) {
            *text = truncated;
        }
    }
}

fn search_matches_total_bytes(matches: &[String]) -> usize {
    matches.iter().map(String::len).sum()
}

pub(super) fn truncate_search_matches(matches: &[String], max_bytes: usize) -> Option<Vec<String>> {
    let total_bytes = search_matches_total_bytes(matches);
    if total_bytes <= max_bytes {
        return None;
    }
    if matches.len() == 1 {
        return truncate_utf8_middle(&matches[0], max_bytes).map(|item| vec![item]);
    }

    let worst_notice_len = format!(
        "... [truncated {} matches / {total_bytes} bytes] ...",
        matches.len()
    )
    .len();
    if max_bytes <= worst_notice_len {
        let end = floor_char_boundary(&matches[0], max_bytes);
        return Some(vec![matches[0][..end].to_string()]);
    }

    let payload_budget = max_bytes - worst_notice_len;
    let head_budget = payload_budget / 2;
    let tail_budget = payload_budget - head_budget;

    let mut head = Vec::new();
    let mut head_bytes = 0usize;
    for item in matches {
        if head_bytes + item.len() > head_budget {
            break;
        }
        head_bytes += item.len();
        head.push(item.clone());
    }
    let complete_head_count = head.len();
    if head.is_empty() {
        if let Some(truncated) = truncate_utf8_middle(&matches[0], head_budget) {
            head_bytes = truncated.len();
            head.push(truncated);
        }
    }

    let mut tail_rev = Vec::new();
    let mut tail_bytes = 0usize;
    for item in matches[head.len()..].iter().rev() {
        if tail_bytes + item.len() > tail_budget {
            break;
        }
        tail_bytes += item.len();
        tail_rev.push(item.clone());
    }

    let omitted_matches = matches.len() - complete_head_count - tail_rev.len();
    let omitted_bytes = total_bytes.saturating_sub(head_bytes + tail_bytes);
    let notice = format!("... [truncated {omitted_matches} matches / {omitted_bytes} bytes] ...");

    let mut result = head;
    result.push(notice);
    result.extend(tail_rev.into_iter().rev());
    Some(result)
}

fn detail_needs_truncation(detail: &ToolCallDetail) -> bool {
    match detail {
        ToolCallDetail::Shell { output, .. }
        | ToolCallDetail::Read {
            content: output, ..
        }
        | ToolCallDetail::Edit { diff: output, .. }
        | ToolCallDetail::Write {
            content: output, ..
        } => option_payload_exceeds_limit(output),
        ToolCallDetail::Unknown {
            raw_input,
            raw_output,
        } => option_payload_exceeds_limit(raw_input) || option_payload_exceeds_limit(raw_output),
        ToolCallDetail::Search { matches, .. } => {
            search_matches_total_bytes(matches) > MAX_TOOL_PAYLOAD_BYTES
        }
        _ => false,
    }
}

pub(crate) fn truncate_oversize_tool_payload(
    envelope: &AgentStreamEventEnvelope,
) -> Cow<'_, AgentStreamEventEnvelope> {
    let AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall { detail, .. },
        ..
    } = &envelope.event
    else {
        return Cow::Borrowed(envelope);
    };

    if !detail_needs_truncation(detail) {
        return Cow::Borrowed(envelope);
    }

    let mut cloned = envelope.clone();
    if let AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall { detail, .. },
        ..
    } = &mut cloned.event
    {
        match detail {
            ToolCallDetail::Shell { output, .. }
            | ToolCallDetail::Read {
                content: output, ..
            }
            | ToolCallDetail::Edit { diff: output, .. }
            | ToolCallDetail::Write {
                content: output, ..
            } => truncate_option_payload(output),
            ToolCallDetail::Unknown {
                raw_input,
                raw_output,
            } => {
                truncate_option_payload(raw_input);
                truncate_option_payload(raw_output);
            }
            ToolCallDetail::Search { matches, .. } => {
                if let Some(truncated) = truncate_search_matches(matches, MAX_TOOL_PAYLOAD_BYTES) {
                    *matches = truncated;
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
        // `floor_char_boundary` 保障边界合法，使用 `.get(..)` 以满足 `check-rust-prod-safety.sh` 对新增文本切片的约束。
        return Some(text.get(..end).unwrap_or_default().to_string());
    }

    let payload_budget = max_bytes - worst_notice_len;
    let head_budget = payload_budget / 2;
    let tail_budget = payload_budget - head_budget;

    let head_end = floor_char_boundary(text, head_budget);
    let tail_start = ceil_char_boundary(text, text.len().saturating_sub(tail_budget));
    let omitted = tail_start.saturating_sub(head_end);
    let notice = format!("\n... [truncated {omitted} bytes] ...\n");

    let mut result = String::with_capacity(head_end + notice.len() + (text.len() - tail_start));
    // `floor_char_boundary` 保障边界合法，使用 `.get(..)` 以满足 `check-rust-prod-safety.sh` 对新增文本切片的约束。
    result.push_str(text.get(..head_end).unwrap_or_default());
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
