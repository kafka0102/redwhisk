use serde::Deserialize;
use serde_json::Value;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use crate::types::agent_session::TimelineHistoryItem;
use crate::types::agent_session_stream::{
    AgentPermissionRequest, AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
};
use crate::types::errors::CommandError;

#[path = "timeline_orphan_subagents.rs"]
mod timeline_orphan_subagents;

#[cfg(test)]
pub(crate) use timeline_orphan_subagents::close_running_subagents_from_items_in_log;
pub(crate) use timeline_orphan_subagents::{
    close_running_subagents_in_log, close_running_subagents_in_log_with_broadcaster,
    close_running_subagents_in_memory,
};

use super::service::{agent_session_start_error, strip_terminal_control_sequences};
#[path = "timeline_incremental.rs"]
mod timeline_incremental;
#[path = "timeline_replay.rs"]
mod timeline_replay;
#[path = "timeline_tool_merge.rs"]
mod timeline_tool_merge;

use super::timeline_compact::push_compacted_timeline_item;
pub(super) use timeline_incremental::{
    cursor_needs_full_replace, discard_line_until_newline, prepend_missing_roster,
    read_bounded_line, record_full_or_window_state, scan_prefix_state_range, StateDelta,
    TimelineState,
};
use timeline_incremental::{preflight_cursor, CursorPreflight};
#[cfg(test)]
pub(super) use timeline_incremental::{
    take_last_incremental_read_stats, test_file_identity, IncrementalReadStats, StateCache,
};
#[cfg(test)]
pub(super) use timeline_replay::read_structured_timeline_log_with_archive_threshold;
pub(super) use timeline_replay::{
    hydrate_assistant_snapshots, strip_all_tool_call_body, strip_subagent_tool_call_body,
};

pub(super) fn merge_tool_call_timeline_item(
    previous: AgentTimelineItem,
    incoming: AgentTimelineItem,
) -> AgentTimelineItem {
    timeline_tool_merge::merge_tool_call_timeline_item(previous, incoming)
}

pub(super) const TIMELINE_LOG_SNAPSHOT_MAX_BYTES: usize = 262_144;
const LATEST_OUTPUT_MAX_CHARS: usize = 500;
pub(super) const EFFORT_CHANGED_MARKER: &[u8] = b"\"effort_changed\"";
pub(super) const MODEL_CHANGED_MARKER: &[u8] = b"\"model_changed\"";
const REVERSE_SCAN_CHUNK_BYTES: usize = 64 * 1024;

pub(super) fn bytes_contain(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct StructuredTimelineHistory {
    pub(crate) items: Vec<TimelineHistoryItem>,
    pub(crate) effort: Option<String>,
    pub(crate) model: Option<String>,
    /// 窗口内仍待用户审批的请求，按到达顺序。已被解决的不在这里。
    pub(crate) pending_permissions: Vec<AgentPermissionRequest>,
    /// 本次返回窗口的起始字节（仅当此前仍有可渲染历史时填写）。
    pub(crate) window_start_offset: Option<u64>,
    /// 窗口之前是否仍有可渲染的历史条目。
    pub(crate) has_earlier: bool,
    /// 窗口之后是否仍有可渲染的较新条目。
    pub(crate) has_later: bool,
    /// 会话日志逻辑字节大小。
    pub(crate) log_size_bytes: Option<u64>,
    /// 本次读取是否因过滤策略省略了部分 reasoning 条目。
    pub(crate) reasoning_omitted: bool,
    /// Main 视图沿途汇聚的子智能体轻量摘要。
    pub(crate) subagent_summaries:
        Vec<crate::types::agent_session_timeline::TimelineSubagentSummary>,
}

#[cfg(test)]
pub(crate) fn read_timeline_from_log_path(
    log_path: &str,
) -> Result<StructuredTimelineHistory, CommandError> {
    read_timeline_from_log_path_since(log_path, None).map(|(history, _)| history)
}

pub(crate) fn read_timeline_from_log_path_since(
    log_path: &str,
    since_log_offset: Option<u64>,
) -> Result<(StructuredTimelineHistory, bool), CommandError> {
    if log_path.trim().is_empty() {
        return Ok((StructuredTimelineHistory::default(), false));
    }

    let path = Path::new(log_path);
    if let Some(cursor) = since_log_offset {
        match preflight_cursor(path, cursor) {
            CursorPreflight::Proceed => {}
            CursorPreflight::ResetRequired => {
                return Ok((StructuredTimelineHistory::default(), true));
            }
            CursorPreflight::UnstructuredFallback => {
                return read_terminal_history(path);
            }
        }
    }
    let is_archive_log = super::log_path::is_archive_session_log_path_segment(log_path);
    if since_log_offset.is_some() {
        if let Some(history) =
            timeline_replay::read_structured_timeline_log(path, since_log_offset, is_archive_log)?
        {
            return Ok((history, false));
        }
        return read_terminal_history(path);
    }
    let (history, reset) = super::timeline_window_replay::read_timeline_window(
        path,
        super::timeline_window_replay::TimelineWindowMode::Open,
        &super::timeline_filter::TimelineQueryOptions::default(),
        is_archive_log,
        !is_archive_log,
    )?;
    if reset || !history.items.is_empty() || history.model.is_some() || history.effort.is_some() {
        return Ok((history, reset));
    }
    if path.exists() {
        if let Ok((fallback, _)) = read_terminal_history(path) {
            if !fallback.items.is_empty() {
                return Ok((fallback, false));
            }
        }
    }
    Ok((history, false))
}

pub(crate) fn read_timeline_from_log_path_window(
    log_path: &str,
    mode: super::timeline_window_replay::TimelineWindowMode,
    options: &super::timeline_filter::TimelineQueryOptions,
    is_archive_log: bool,
    is_running: bool,
) -> Result<(StructuredTimelineHistory, bool), CommandError> {
    if log_path.trim().is_empty() {
        return Ok((StructuredTimelineHistory::default(), false));
    }
    let path = Path::new(log_path);
    let (history, reset) = super::timeline_window_replay::read_timeline_window(
        path,
        mode,
        options,
        is_archive_log,
        is_running,
    )?;
    if reset
        || !matches!(
            mode,
            super::timeline_window_replay::TimelineWindowMode::Open
        )
        || !history.items.is_empty()
        || history.model.is_some()
        || history.effort.is_some()
        || !history.subagent_summaries.is_empty()
        || options.view_scope != crate::types::agent_session_timeline::TimelineViewScope::All
    {
        return Ok((history, reset));
    }
    if path.exists() {
        if let Ok((fallback, _)) = read_terminal_history(path) {
            if !fallback.items.is_empty() {
                return Ok((fallback, false));
            }
        }
    }
    Ok((history, false))
}

fn read_terminal_history(path: &Path) -> Result<(StructuredTimelineHistory, bool), CommandError> {
    let items = read_terminal_timeline_log(path)?
        .into_iter()
        .map(|item| TimelineHistoryItem {
            item,
            log_offset: None,
            turn_id: None,
        })
        .collect();
    Ok((
        StructuredTimelineHistory {
            items,
            effort: None,
            model: None,
            pending_permissions: Vec::new(),
            window_start_offset: None,
            has_earlier: false,
            has_later: false,
            log_size_bytes: None,
            reasoning_omitted: false,
            subagent_summaries: Vec::new(),
        },
        false,
    ))
}

#[cfg(test)]
pub(crate) fn read_timeline_from_log_path_before(
    log_path: &str,
    before_log_offset: u64,
) -> Result<(StructuredTimelineHistory, bool), CommandError> {
    if log_path.trim().is_empty() || before_log_offset == 0 {
        return Ok((StructuredTimelineHistory::default(), false));
    }
    let path = Path::new(log_path);
    let is_archive_log = super::log_path::is_archive_session_log_path_segment(log_path);
    super::timeline_window_replay::read_timeline_window(
        path,
        super::timeline_window_replay::TimelineWindowMode::Before(before_log_offset),
        &super::timeline_filter::TimelineQueryOptions::default(),
        is_archive_log,
        !is_archive_log,
    )
}

pub(super) fn structured_events_from_log_line(line: &str) -> Option<Vec<AgentStreamEvent>> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(envelope) = serde_json::from_str::<AgentStreamEventEnvelope>(trimmed) {
        return Some(vec![envelope.event]);
    }
    let stream = serde_json::Deserializer::from_str(trimmed).into_iter::<Value>();
    let mut saw_value = false;
    let mut events = Vec::new();
    for value in stream {
        saw_value = true;
        events.push(stream_event_from_log_value(value.ok()?)?);
    }
    saw_value.then_some(events)
}

fn finalize_pending_reasoning_duration(
    items: &mut [TimelineHistoryItem],
    started_at: Option<i64>,
    end_timestamp: i64,
) {
    let Some(started_at) = started_at else {
        return;
    };
    if end_timestamp <= started_at {
        return;
    }
    let Some(AgentTimelineItem::Reasoning { duration_ms, .. }) =
        items.last_mut().map(|entry| &mut entry.item)
    else {
        return;
    };
    if duration_ms.is_none() {
        *duration_ms = Some((end_timestamp - started_at) as u64);
    }
}

pub(super) fn merge_reasoning_timeline_item(
    previous: AgentTimelineItem,
    incoming: AgentTimelineItem,
) -> AgentTimelineItem {
    match (previous, incoming) {
        (
            AgentTimelineItem::Reasoning {
                text: previous_text,
                duration_ms: previous_duration_ms,
                subagent_id,
            },
            AgentTimelineItem::Reasoning {
                text,
                duration_ms: None,
                ..
            },
        ) if previous_duration_ms.is_some() && previous_text == text => {
            AgentTimelineItem::Reasoning {
                text,
                duration_ms: previous_duration_ms,
                subagent_id,
            }
        }
        (_, incoming) => incoming,
    }
}

fn stream_event_from_log_value(value: Value) -> Option<AgentStreamEvent> {
    if let Ok(envelope) = AgentStreamEventEnvelope::deserialize(&value) {
        return Some(envelope.event);
    }
    let Value::Object(mut map) = value else {
        return None;
    };
    let event_value = map.remove("event")?;
    if let Ok(event) = AgentStreamEvent::deserialize(&event_value) {
        return Some(event);
    }
    let Value::Object(mut event_map) = event_value else {
        return None;
    };
    let Some(Value::String(event_type)) = event_map.remove("type") else {
        return None;
    };
    match event_type.as_str() {
        "timeline" => Some(AgentStreamEvent::Timeline {
            item: serde_json::from_value(event_map.remove("item")?).ok()?,
            turn_id: take_str(&mut event_map, "turnId"),
            seq: 0,
            timestamp: 0,
        }),
        "effort_changed" => Some(AgentStreamEvent::EffortChanged {
            effort: take_str(&mut event_map, "effort"),
        }),
        "model_changed" => Some(AgentStreamEvent::ModelChanged {
            model_id: take_str(&mut event_map, "modelId")?,
        }),
        _ => None,
    }
}

fn take_str(map: &mut serde_json::Map<String, Value>, key: &str) -> Option<String> {
    match map.remove(key) {
        Some(Value::String(value)) => Some(value),
        _ => None,
    }
}

pub(crate) fn latest_effort_and_model_from_session_log(
    session: &crate::types::agent_session::AgentSessionRecord,
) -> (Option<String>, Option<String>) {
    scan_latest_effort_and_model(&session.log_path).unwrap_or((None, None))
}

fn scan_latest_effort_and_model(log_path: &str) -> Option<(Option<String>, Option<String>)> {
    if log_path.trim().is_empty() {
        return None;
    }
    let path = Path::new(log_path);
    if super::session_log_gzip::is_gzip_log_path(path) {
        return super::session_log_gzip::scan_gzip_latest_effort_and_model(path).ok();
    }
    let mut file = std::fs::File::open(path).ok()?;
    let mut cursor = file.metadata().ok()?.len();
    let (mut effort, mut model) = (None, None);
    let (mut effort_done, mut model_done) = (false, false);
    let mut carry: Vec<u8> = Vec::new();
    while cursor > 0 && !(effort_done && model_done) {
        let start = cursor.saturating_sub(REVERSE_SCAN_CHUNK_BYTES as u64);
        let chunk_len = (cursor - start) as usize;
        if file.seek(SeekFrom::Start(start)).is_err() {
            break;
        }
        let mut buffer = vec![0u8; chunk_len + carry.len()];
        if file.read_exact(&mut buffer[..chunk_len]).is_err() {
            break;
        }
        buffer[chunk_len..].copy_from_slice(&carry);
        carry.clear();
        cursor = start;
        let mut lines = buffer.rsplit(|byte| *byte == b'\n');
        let incomplete_head = if start > 0 { lines.next_back() } else { None };
        for line in lines {
            let hit = (!effort_done && bytes_contain(line, EFFORT_CHANGED_MARKER))
                || (!model_done && bytes_contain(line, MODEL_CHANGED_MARKER));
            let Some(events) = hit
                .then(|| std::str::from_utf8(line).ok())
                .flatten()
                .and_then(|text| structured_events_from_log_line(text.trim()))
            else {
                continue;
            };
            for event in events.into_iter().rev() {
                match event {
                    AgentStreamEvent::EffortChanged { effort: next } if !effort_done => {
                        effort = next;
                        effort_done = true;
                    }
                    AgentStreamEvent::ModelChanged { model_id } if !model_done => {
                        model = Some(model_id);
                        model_done = true;
                    }
                    _ => {}
                }
                if effort_done && model_done {
                    return Some((effort, model));
                }
            }
        }
        if let Some(head) = incomplete_head {
            carry.extend_from_slice(head);
        }
    }
    Some((effort, model))
}

pub(crate) fn is_empty_standalone_thread_timeline_error(message: &str) -> bool {
    message.contains("includeTurns is unavailable before first user message")
        || message.contains("is not materialized yet")
}

fn read_terminal_timeline_log(path: &Path) -> Result<Vec<AgentTimelineItem>, CommandError> {
    let snapshot = match super::session_log_gzip::read_terminal_snapshot_compat(
        path,
        TIMELINE_LOG_SNAPSHOT_MAX_BYTES,
    ) {
        Ok(snapshot) => snapshot,
        Err(error) if error.contains("No such file") || error.contains("not found") => {
            return Ok(Vec::new());
        }
        Err(error) => return Err(agent_session_start_error(error)),
    };
    let text = strip_terminal_control_sequences(&snapshot)
        .replace('\r', "\n")
        .lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string();

    if text.is_empty() {
        return Ok(Vec::new());
    }

    Ok(vec![AgentTimelineItem::AssistantMessage {
        text: text.into(),
        message_id: Some("session-log".to_string()),
        subagent_id: None,
    }])
}

#[cfg(test)]
pub(super) fn latest_output_from_session_log(log_path: &str) -> Option<String> {
    super::session_log_latest_output::latest_output_from_session_log_for_status(log_path, false)
}

pub(super) fn latest_output_from_timeline_item(item: &AgentTimelineItem) -> Option<String> {
    use crate::types::agent_session_stream::ToolCallDetail;

    let text = match item {
        AgentTimelineItem::AssistantMessage { text, .. }
        | AgentTimelineItem::Reasoning { text, .. } => text.as_str(),
        AgentTimelineItem::UserMessage { text, .. } => text.as_str(),
        AgentTimelineItem::ToolCall { name, detail, .. } => match detail {
            ToolCallDetail::Shell { command, .. } => command.as_str(),
            ToolCallDetail::Read { path, .. }
            | ToolCallDetail::Edit { path, .. }
            | ToolCallDetail::Write { path, .. } => path.as_str(),
            ToolCallDetail::Search { query, .. } => query.as_str(),
            ToolCallDetail::Plan { text } => text.as_str(),
            ToolCallDetail::SubAgent { .. }
            | ToolCallDetail::Unknown { .. }
            | ToolCallDetail::CollabAgent { .. } => name.as_str(),
        },
        AgentTimelineItem::Todo { .. } => "Plan updated",
        AgentTimelineItem::Error { message } => message.as_str(),
        AgentTimelineItem::Compaction { .. } => "Context compacted",
        AgentTimelineItem::SubagentRoster { .. } => return None,
    };

    latest_output_from_text(text)
}

pub(super) fn latest_output_from_text(text: &str) -> Option<String> {
    let latest_line = text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    Some(latest_line.chars().take(LATEST_OUTPUT_MAX_CHARS).collect())
}
