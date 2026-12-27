//! 打开回放：按最近的工具调用开窗，流式折叠，不把快照帧留在内存里。

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::Path;

use crate::types::agent_session::TimelineHistoryItem;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SnapshotText, ToolCallDetail,
};
use crate::types::errors::CommandError;

use super::super::service::agent_session_start_error;
use super::super::session_log_assistant::assistant_snapshot_meta;
use super::super::session_log_gzip::{is_gzip_log_path, session_log_decompressed_len_exceeds};
use super::super::session_log_line::read_session_log_line_at;
use super::super::session_log_tail::{
    for_each_session_log_line_full, for_each_session_log_line_in_tool_call_window_until,
    has_matching_line_before, has_tool_call_id, OPEN_REPLAY_TOOL_CALL_LIMIT,
};
use super::timeline_incremental::{
    prepend_missing_roster, read_structured_timeline_since_cursor, record_full_or_window_state,
    roster_id, scan_prefix_state_range, StateDelta, TimelineState, ARCHIVE_WINDOW_THRESHOLD_BYTES,
};
use super::{
    finalize_pending_reasoning_duration, push_compacted_timeline_item,
    structured_events_from_log_line, StructuredTimelineHistory,
};

pub(super) fn read_structured_timeline_log(
    path: &Path,
    since_log_offset: Option<u64>,
    is_archive_log: bool,
) -> Result<Option<StructuredTimelineHistory>, CommandError> {
    read_structured_timeline_log_with_archive_threshold(
        path,
        since_log_offset,
        is_archive_log,
        ARCHIVE_WINDOW_THRESHOLD_BYTES,
    )
}

pub(crate) fn read_structured_timeline_log_with_archive_threshold(
    path: &Path,
    since_log_offset: Option<u64>,
    is_archive_log: bool,
    archive_window_threshold: u64,
) -> Result<Option<StructuredTimelineHistory>, CommandError> {
    if let Some(cursor) = since_log_offset {
        return read_structured_timeline_since_cursor(path, cursor);
    }
    let file_meta = fs::metadata(path).ok();
    let is_gz = is_gzip_log_path(path);
    let use_full_archive = if !is_archive_log {
        false
    } else if is_gz {
        match session_log_decompressed_len_exceeds(path, archive_window_threshold) {
            Ok(exceeds) => !exceeds,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(Some(StructuredTimelineHistory::default()));
            }
            Err(error) => return Err(agent_session_start_error(error)),
        }
    } else {
        file_meta
            .as_ref()
            .is_none_or(|meta| meta.len() <= archive_window_threshold)
    };
    let mut replay = OpenReplay::default();
    let window_start = if use_full_archive {
        for_each_session_log_line_full(path, |offset, line| replay.apply_line(offset, line))
            .map(|()| 0u64)
    } else {
        for_each_session_log_line_in_tool_call_window_until(
            path,
            OPEN_REPLAY_TOOL_CALL_LIMIT,
            None,
            |offset, line| replay.apply_line(offset, line),
        )
    };
    let window_start = match window_start {
        Ok(start) => start,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(Some(StructuredTimelineHistory::default()));
        }
        Err(error) => return Err(agent_session_start_error(error)),
    };
    if !replay.saw_structured_line {
        return Ok(None);
    }
    hydrate_assistant_snapshots(path, &mut replay.history.items)
        .map_err(agent_session_start_error)?;
    let mut merged_state = if window_start > 0 {
        let (prefix_delta, _) = scan_prefix_state_range(path, 0, window_start, true)
            .map_err(agent_session_start_error)?;
        let mut state = TimelineState::default();
        prefix_delta.apply_into(&mut state);
        state
    } else {
        TimelineState::default()
    };
    replay.delta.apply_into(&mut merged_state);
    if !is_gz {
        if let Some(meta) = file_meta.as_ref() {
            record_full_or_window_state(path, meta, merged_state.clone());
        }
    }
    if window_start > 0 {
        let has_earlier = has_renderable_timeline_before(path, window_start)
            .map_err(agent_session_start_error)?;
        if has_earlier {
            replay.history.has_earlier = true;
            replay.history.window_start_offset = Some(window_start);
        }
    }
    replay.history.effort = merged_state.effort;
    replay.history.model = merged_state.model;
    replay.history.pending_permissions = merged_state.pending_permissions;
    prepend_missing_roster(&mut replay.history.items, merged_state.latest_roster);
    Ok(Some(replay.history))
}

/// 向上分页读取 `[prev_start, before_log_offset)` 区间内的最近 50 次主智能体工具调用窗口。
/// 历史页剥离全部工具调用正文并忽略花名册与待审批，避免覆盖当前实时态。
pub(super) fn read_structured_timeline_log_before(
    path: &Path,
    before_log_offset: u64,
) -> Result<StructuredTimelineHistory, CommandError> {
    let mut replay = OpenReplay {
        strip_all_tool_bodies: true,
        ignore_subagent_roster: true,
        ..OpenReplay::default()
    };
    let window_start = match for_each_session_log_line_in_tool_call_window_until(
        path,
        OPEN_REPLAY_TOOL_CALL_LIMIT,
        Some(before_log_offset),
        |offset, line| replay.apply_line(offset, line),
    ) {
        Ok(start) => start,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(StructuredTimelineHistory::default());
        }
        Err(error) => return Err(agent_session_start_error(error)),
    };
    if !replay.saw_structured_line {
        return Ok(StructuredTimelineHistory::default());
    }
    hydrate_assistant_snapshots(path, &mut replay.history.items)
        .map_err(agent_session_start_error)?;
    replay.history.pending_permissions.clear();
    if window_start > 0 {
        let has_earlier = has_renderable_timeline_before(path, window_start)
            .map_err(agent_session_start_error)?;
        if has_earlier {
            replay.history.has_earlier = true;
            replay.history.window_start_offset = Some(window_start);
        }
    }
    Ok(replay.history)
}

fn has_renderable_timeline_before(path: &Path, end_offset: u64) -> io::Result<bool> {
    has_matching_line_before(path, end_offset, line_is_renderable_timeline)
}

fn line_is_renderable_timeline(line: &[u8]) -> bool {
    const TIMELINE_MARK: &[u8] = b"\"type\":\"timeline\"";
    if !line
        .windows(TIMELINE_MARK.len())
        .any(|window| window == TIMELINE_MARK)
    {
        return false;
    }
    if assistant_snapshot_meta(line).is_some() || has_tool_call_id(line) {
        return true;
    }
    let Ok(text) = std::str::from_utf8(line) else {
        return false;
    };
    let Some(events) = structured_events_from_log_line(text.trim()) else {
        return false;
    };
    events.into_iter().any(|event| {
        matches!(event, AgentStreamEvent::Timeline { ref item, .. }
            if !matches!(item, AgentTimelineItem::SubagentRoster { .. }))
    })
}

#[derive(Default)]
pub(super) struct OpenReplay {
    pub(super) saw_structured_line: bool,
    pub(super) history: StructuredTimelineHistory,
    pub(super) delta: StateDelta,
    delta_min_offset: u64,
    track_main_tool_calls: bool,
    main_tool_call_ids: HashSet<String>,
    pending_reasoning_started_at: Option<i64>,
    current_turn_id: Option<String>,
    strip_all_tool_bodies: bool,
    ignore_subagent_roster: bool,
}

impl OpenReplay {
    pub(super) fn new_incremental(delta_min_offset: u64) -> Self {
        Self {
            delta_min_offset,
            track_main_tool_calls: true,
            ..Self::default()
        }
    }

    pub(super) fn main_tool_call_count(&self) -> usize {
        self.main_tool_call_ids.len()
    }

    pub(super) fn apply_line(&mut self, offset: u64, line: &[u8]) -> io::Result<()> {
        if line.iter().all(u8::is_ascii_whitespace) {
            return Ok(());
        }
        if let Some(meta) = assistant_snapshot_meta(line) {
            self.saw_structured_line = true;
            self.delta.saw_structured_line = true;
            self.apply_event(
                offset,
                AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::AssistantMessage {
                        text: SnapshotText::default(),
                        message_id: Some(meta.message_id),
                        subagent_id: meta.subagent_id,
                    },
                    turn_id: meta.turn_id,
                    seq: 0,
                    timestamp: meta.timestamp,
                },
            );
            return Ok(());
        }
        let Ok(text) = std::str::from_utf8(line) else {
            return Ok(());
        };
        let Some(events) = structured_events_from_log_line(text.trim()) else {
            return Ok(());
        };
        self.saw_structured_line = true;
        self.delta.saw_structured_line = true;
        for event in events {
            self.apply_event(offset, event);
        }
        Ok(())
    }

    fn apply_event(&mut self, offset: u64, event: AgentStreamEvent) {
        let record_delta = offset >= self.delta_min_offset;
        match event {
            AgentStreamEvent::TurnStarted { turn_id } => {
                self.current_turn_id = turn_id.or(self.current_turn_id.take());
            }
            AgentStreamEvent::Timeline {
                item,
                turn_id,
                timestamp,
                ..
            } => {
                if self.ignore_subagent_roster
                    && matches!(item, AgentTimelineItem::SubagentRoster { .. })
                {
                    return;
                }
                if record_delta && roster_id(&item).is_some() {
                    self.delta.record_roster(item.clone());
                }
                if self.track_main_tool_calls {
                    if let AgentTimelineItem::ToolCall {
                        call_id,
                        subagent_id,
                        ..
                    } = &item
                    {
                        if subagent_id.as_deref().is_none_or(|id| id.trim().is_empty()) {
                            self.main_tool_call_ids.insert(call_id.clone());
                        }
                    }
                }
                if turn_id.is_some() {
                    self.current_turn_id = turn_id;
                }
                if !matches!(item, AgentTimelineItem::Reasoning { .. }) {
                    finalize_pending_reasoning_duration(
                        &mut self.history.items,
                        self.pending_reasoning_started_at.take(),
                        timestamp,
                    );
                }
                let starts_reasoning_without_duration = matches!(
                    &item,
                    AgentTimelineItem::Reasoning {
                        duration_ms: None,
                        ..
                    }
                );
                let has_explicit_reasoning_duration = matches!(
                    &item,
                    AgentTimelineItem::Reasoning {
                        duration_ms: Some(_),
                        ..
                    }
                );
                let stored = push_compacted_timeline_item(
                    &mut self.history.items,
                    TimelineHistoryItem {
                        item,
                        log_offset: Some(offset),
                        turn_id: self.current_turn_id.clone(),
                    },
                );
                if self.strip_all_tool_bodies {
                    strip_all_tool_call_body(&mut stored.item);
                } else {
                    strip_subagent_tool_call_body(&mut stored.item);
                }
                if has_explicit_reasoning_duration {
                    self.pending_reasoning_started_at = None;
                } else if starts_reasoning_without_duration
                    && self.pending_reasoning_started_at.is_none()
                    && timestamp > 0
                {
                    self.pending_reasoning_started_at = Some(timestamp);
                }
            }
            AgentStreamEvent::EffortChanged { effort } => {
                if record_delta {
                    self.delta.record_effort(effort.clone());
                }
                self.history.effort = effort;
            }
            AgentStreamEvent::ModelChanged { model_id } => {
                if record_delta {
                    self.delta.record_model(model_id.clone());
                }
                self.history.model = Some(model_id);
            }
            AgentStreamEvent::PermissionRequested { request } => {
                if record_delta {
                    self.delta.record_permission_requested(request);
                }
            }
            AgentStreamEvent::PermissionResolved { request_id, .. } => {
                if record_delta {
                    self.delta.record_permission_resolved(request_id);
                }
            }
            _ => {}
        }
    }
}

pub(super) fn hydrate_assistant_snapshots(
    path: &Path,
    items: &mut [TimelineHistoryItem],
) -> io::Result<()> {
    for entry in items {
        let AgentTimelineItem::AssistantMessage { text, .. } = &entry.item else {
            continue;
        };
        if !text.is_empty() {
            continue;
        }
        let Some(offset) = entry.log_offset else {
            continue;
        };
        let line = match read_session_log_line_at(path, offset) {
            Ok(line) => line,
            Err(error) if error.kind() == io::ErrorKind::InvalidData => continue,
            Err(error) => return Err(error),
        };
        let Some(events) = structured_events_from_log_line(line.trim()) else {
            continue;
        };
        let Some(AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage { text: full, .. },
            ..
        }) = events.into_iter().find(|event| {
            matches!(
                event,
                AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::AssistantMessage { .. },
                    ..
                }
            )
        })
        else {
            continue;
        };
        let AgentTimelineItem::AssistantMessage { text, .. } = &mut entry.item else {
            continue;
        };
        *text = full;
    }
    Ok(())
}

/// 打开回放时将子智能体的工具调用正文收成占位，仅保留摘要字段与回读 `log_offset`。
/// 若摘要字段为空则保留原正文，避免触发前端 `isEmptyToolCall` 把该条目过滤掉。
fn strip_subagent_tool_call_body(item: &mut AgentTimelineItem) {
    let AgentTimelineItem::ToolCall {
        detail,
        subagent_id,
        ..
    } = item
    else {
        return;
    };
    if !subagent_id
        .as_deref()
        .is_some_and(|id| !id.trim().is_empty())
    {
        return;
    }
    strip_tool_call_detail_body(detail);
}

fn strip_all_tool_call_body(item: &mut AgentTimelineItem) {
    let AgentTimelineItem::ToolCall { detail, .. } = item else {
        return;
    };
    strip_tool_call_detail_body(detail);
}

fn strip_tool_call_detail_body(detail: &mut ToolCallDetail) {
    match detail {
        ToolCallDetail::Shell {
            command,
            output,
            exit_code,
        } => {
            if !command.trim().is_empty() || exit_code.is_some() {
                *output = None;
            }
        }
        ToolCallDetail::Read { path, content } | ToolCallDetail::Write { path, content } => {
            if !path.trim().is_empty() {
                *content = None;
            }
        }
        ToolCallDetail::Edit { path, diff } => {
            if !path.trim().is_empty() {
                *diff = None;
            }
        }
        ToolCallDetail::Search { query, matches, .. } => {
            if !query.trim().is_empty() {
                matches.clear();
            }
        }
        ToolCallDetail::Unknown {
            raw_input,
            raw_output,
        } => {
            if raw_input.as_deref().is_some_and(|v| !v.trim().is_empty()) {
                *raw_output = None;
            }
        }
        ToolCallDetail::SubAgent { .. }
        | ToolCallDetail::CollabAgent { .. }
        | ToolCallDetail::Plan { .. } => {}
    }
}
