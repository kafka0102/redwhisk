//! Shared state, compaction, prefix merging, and trimming helpers for windowed replay.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use crate::types::agent_session::TimelineHistoryItem;
use crate::types::agent_session_stream::{
    AgentPermissionRequest, AgentStreamEvent, AgentTimelineItem, ToolCallStatus,
};
use crate::types::agent_session_timeline::TimelineViewScope;
use crate::types::errors::CommandError;

use super::super::service::agent_session_start_error;
use super::super::session_log_gzip::is_gzip_log_path;
use super::super::session_log_window::{log_logical_size, scan_capped_prefix_state};
use super::super::timeline::{
    merge_tool_call_timeline_item, prepend_missing_roster, record_full_or_window_state,
    strip_all_tool_call_body, strip_subagent_tool_call_body, structured_events_from_log_line,
    StateDelta, StructuredTimelineHistory, TimelineState,
};
use super::super::timeline_compact::TimelineCompactor;
use super::super::timeline_filter::{
    close_running_subagent_summaries, estimate_item_bytes, item_matches_scope, reasoning_policy,
    ReasoningPolicy, SubagentSummaryTracker, TimelineQueryOptions,
    PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES, TIMELINE_HOT_TOOL_CALL_LIMIT,
};

pub(super) struct SelectedFrame {
    pub(super) offset: u64,
    pub(super) timestamp: i64,
    pub(super) item: AgentTimelineItem,
    pub(super) turn_id: Option<String>,
}

pub(super) enum PermEvent {
    Requested(AgentPermissionRequest),
    Resolved(String),
}

#[derive(Default)]
pub(super) struct SeenKeys {
    pub(super) messages: HashSet<(String, Option<String>)>,
    users: HashSet<String>,
    tools: HashSet<(String, Option<String>)>,
}

impl SeenKeys {
    pub(super) fn contains(&self, item: &AgentTimelineItem) -> bool {
        match item {
            AgentTimelineItem::AssistantMessage {
                message_id: Some(id),
                subagent_id,
                ..
            } => self.messages.contains(&(id.clone(), subagent_id.clone())),
            AgentTimelineItem::UserMessage {
                message_id: Some(id),
                ..
            } => self.users.contains(id),
            AgentTimelineItem::ToolCall {
                call_id,
                subagent_id,
                ..
            } => self.tools.contains(&(call_id.clone(), subagent_id.clone())),
            _ => false,
        }
    }

    pub(super) fn insert(&mut self, item: &AgentTimelineItem) {
        match item {
            AgentTimelineItem::AssistantMessage {
                message_id: Some(id),
                subagent_id,
                ..
            } => {
                self.messages.insert((id.clone(), subagent_id.clone()));
            }
            AgentTimelineItem::UserMessage {
                message_id: Some(id),
                ..
            } => {
                self.users.insert(id.clone());
            }
            AgentTimelineItem::ToolCall {
                call_id,
                subagent_id,
                ..
            } => {
                self.tools.insert((call_id.clone(), subagent_id.clone()));
            }
            _ => {}
        }
    }
}

pub(super) fn compact_selected_frames(selected: Vec<SelectedFrame>) -> Vec<TimelineHistoryItem> {
    let mut compactor = TimelineCompactor::new();
    let mut r_starts = HashMap::<u64, (i64, i64)>::new();
    let mut pending_r = None::<(u64, i64, Option<String>)>;
    for frame in selected {
        match &frame.item {
            AgentTimelineItem::Reasoning {
                duration_ms: None,
                subagent_id,
                ..
            } => {
                let start_ts = match &pending_r {
                    Some((_, prev_start, prev_sub)) if prev_sub == subagent_id => *prev_start,
                    _ => frame.timestamp,
                };
                if start_ts > 0 {
                    r_starts.insert(frame.offset, (start_ts, start_ts));
                    pending_r = Some((frame.offset, start_ts, subagent_id.clone()));
                } else {
                    pending_r = None;
                }
            }
            AgentTimelineItem::Reasoning {
                duration_ms: Some(_),
                ..
            } => {
                pending_r = None;
            }
            _ => {
                if let Some((off, _, _)) = pending_r.take() {
                    if let Some((_, end_ts)) = r_starts.get_mut(&off) {
                        if frame.timestamp > *end_ts {
                            *end_ts = frame.timestamp;
                        }
                    }
                }
            }
        }
        compactor.push(TimelineHistoryItem {
            item: frame.item,
            log_offset: Some(frame.offset),
            turn_id: frame.turn_id,
        });
    }
    let mut items = compactor.into_items();
    for entry in &mut items {
        if let (Some(off), AgentTimelineItem::Reasoning { duration_ms, .. }) =
            (entry.log_offset, &mut entry.item)
        {
            if let Some(&(start_ts, end_ts)) = r_starts.get(&off) {
                if duration_ms.is_none() && end_ts > start_ts {
                    *duration_ms = Some((end_ts - start_ts) as u64);
                }
            }
        }
    }
    items
}

pub(super) fn maybe_record_sub_summary(
    line: &[u8],
    offset: u64,
    sub: Option<&[u8]>,
    summaries: &mut SubagentSummaryTracker,
    saw_structured: &mut bool,
) {
    if sub.is_some_and(|id| summaries.needs_activity_parse(id)) {
        if let Some(events) = parse_line_events(line) {
            *saw_structured = true;
            for ev in events {
                if let AgentStreamEvent::Timeline {
                    item, timestamp, ..
                } = ev
                {
                    summaries.record_event(offset, timestamp, &item, true);
                }
            }
        }
    }
}

pub(super) fn parse_line_events(line: &[u8]) -> Option<Vec<AgentStreamEvent>> {
    std::str::from_utf8(line)
        .ok()
        .and_then(|s| structured_events_from_log_line(s.trim()))
}

pub(super) struct WindowScanCtx<'a> {
    pub(super) end_offset: Option<u64>,
    pub(super) options: &'a TimelineQueryOptions,
    pub(super) policy: ReasoningPolicy,
    pub(super) is_archive_log: bool,
    pub(super) is_running: bool,
    pub(super) is_before: bool,
    pub(super) logical_size: u64,
}

pub(super) struct PrefixMergeCtx<'a> {
    pub(super) window_start: u64,
    pub(super) is_archive_or_closed: bool,
    pub(super) collect_live: bool,
    pub(super) view_scope: TimelineViewScope,
    pub(super) model: &'a mut Option<String>,
    pub(super) effort: &'a mut Option<String>,
    pub(super) roster_rev: Vec<AgentTimelineItem>,
    pub(super) perm_rev: Vec<PermEvent>,
}

pub(super) fn merge_prefix_and_live_state(
    path: &Path,
    ctx: PrefixMergeCtx<'_>,
    final_items: &mut Vec<TimelineHistoryItem>,
    summaries: &mut SubagentSummaryTracker,
) -> Result<Vec<AgentPermissionRequest>, CommandError> {
    let prefix = if ctx.window_start > 0 {
        scan_capped_prefix_state(
            path,
            ctx.window_start,
            ctx.is_archive_or_closed,
            ctx.model.is_none() || ctx.effort.is_none(),
        )
        .map_err(agent_session_start_error)?
    } else {
        TimelineState::default()
    };
    if ctx.model.is_none() {
        *ctx.model = prefix.model;
    }
    if ctx.effort.is_none() {
        *ctx.effort = prefix.effort;
    }
    if !ctx.collect_live {
        return Ok(Vec::new());
    }
    let mut delta = StateDelta::default();
    for r in ctx.roster_rev.into_iter().rev() {
        delta.record_roster(r);
    }
    for op in ctx.perm_rev.into_iter().rev() {
        match op {
            PermEvent::Requested(req) => delta.record_permission_requested(req),
            PermEvent::Resolved(id) => delta.record_permission_resolved(id),
        }
    }
    let mut merged = TimelineState {
        saw_structured_line: true,
        latest_roster: prefix.latest_roster,
        pending_permissions: prefix.pending_permissions,
        effort: ctx.effort.clone(),
        model: ctx.model.clone(),
    };
    delta.apply_into(&mut merged);
    if !is_gzip_log_path(path) && ctx.window_start <= PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES {
        if let Ok(meta) = std::fs::metadata(path) {
            record_full_or_window_state(path, &meta, merged.clone());
        }
    }
    if ctx.view_scope == TimelineViewScope::All {
        prepend_missing_roster(final_items, merged.latest_roster);
    } else if ctx.view_scope == TimelineViewScope::Main {
        for r in merged.latest_roster {
            summaries.seed_roster_if_missing(&r);
        }
    }
    Ok(merged.pending_permissions)
}

pub(super) fn is_completed_tool_call(item: &AgentTimelineItem) -> bool {
    matches!(
        item,
        AgentTimelineItem::ToolCall { status, .. } if *status != ToolCallStatus::Running
    )
}

pub(super) fn strip_cold_completed_tool_calls(items: &mut [TimelineHistoryItem]) {
    let mut hot_completed = 0usize;
    for entry in items.iter_mut().rev() {
        if !is_completed_tool_call(&entry.item) {
            continue;
        }
        if hot_completed >= TIMELINE_HOT_TOOL_CALL_LIMIT {
            strip_all_tool_call_body(&mut entry.item);
        } else {
            hot_completed += 1;
        }
    }
}

pub(super) fn merge_existing_tool_frame(
    selected: &mut [SelectedFrame],
    older_item: AgentTimelineItem,
    call_id: &str,
    subagent_id: &Option<String>,
    view_scope: TimelineViewScope,
    stripped_cold_tools: &HashSet<(String, Option<String>)>,
) {
    let Some(existing) = selected.iter_mut().find(|frame| {
        matches!(
            &frame.item,
            AgentTimelineItem::ToolCall {
                call_id: ex_id,
                subagent_id: ex_sub,
                ..
            } if ex_id == call_id && ex_sub == subagent_id
        )
    }) else {
        return;
    };
    let newer = std::mem::replace(
        &mut existing.item,
        AgentTimelineItem::Error {
            message: String::new(),
        },
    );
    existing.item = merge_tool_call_timeline_item(older_item, newer);
    if view_scope == TimelineViewScope::All {
        strip_subagent_tool_call_body(&mut existing.item);
    }
    if stripped_cold_tools.contains(&(call_id.to_string(), subagent_id.clone())) {
        strip_all_tool_call_body(&mut existing.item);
    }
}

pub(super) fn fold_pending_reasoning_timestamp(
    selected: &mut [SelectedFrame],
    text: &str,
    duration_ms: Option<u64>,
    timestamp: i64,
) {
    let Some(SelectedFrame {
        item:
            AgentTimelineItem::Reasoning {
                text: last_text,
                duration_ms: last_duration,
                ..
            },
        timestamp: last_ts,
        ..
    }) = selected.last_mut()
    else {
        return;
    };
    if last_duration.is_none() {
        if let Some(prev_duration) = duration_ms {
            if last_text.as_str() == text {
                *last_duration = Some(prev_duration);
            }
        } else if timestamp > 0 {
            *last_ts = if *last_ts > 0 {
                (*last_ts).min(timestamp)
            } else {
                timestamp
            };
        }
    }
}

pub(super) fn trim_items_tail_by_budget(
    items: &mut Vec<TimelineHistoryItem>,
    options: &TimelineQueryOptions,
    policy: ReasoningPolicy,
    reasoning_omitted: &mut bool,
) -> bool {
    if let ReasoningPolicy::CompactRecent {
        max_count,
        max_bytes,
    } = policy
    {
        let (mut rc, mut rb, mut keep) = (0usize, 0usize, vec![true; items.len()]);
        for (idx, entry) in items.iter().enumerate().rev() {
            if let AgentTimelineItem::Reasoning { text, .. } = &entry.item {
                if rc >= max_count || rb.saturating_add(text.len()) > max_bytes {
                    keep[idx] = false;
                    *reasoning_omitted = true;
                } else {
                    rc += 1;
                    rb = rb.saturating_add(text.len());
                }
            }
        }
        let mut i = 0;
        items.retain(|_| {
            let k = keep[i];
            i += 1;
            k
        });
    }
    let (mut count, mut bytes, mut cut) = (0usize, 0u64, 0usize);
    for (idx, entry) in items.iter().enumerate().rev() {
        if matches!(entry.item, AgentTimelineItem::SubagentRoster { .. }) {
            continue;
        }
        let item_bytes = estimate_item_bytes(&entry.item);
        if count >= options.max_items
            || (count >= 1 && bytes.saturating_add(item_bytes) > options.max_bytes)
        {
            cut = idx + 1;
            break;
        }
        count += 1;
        bytes = bytes.saturating_add(item_bytes);
    }
    if cut > 0 {
        items.drain(..cut);
        return true;
    }
    false
}

pub(crate) fn read_timeline_since_with_options(
    log_path: &str,
    since_log_offset: Option<u64>,
    options: &TimelineQueryOptions,
    is_archive_log: bool,
    is_running: bool,
) -> Result<(StructuredTimelineHistory, bool), CommandError> {
    let (mut history, reset) =
        super::super::timeline::read_timeline_from_log_path_since(log_path, since_log_offset)?;
    if reset {
        return Ok((history, true));
    }
    let log_size = log_logical_size(Path::new(log_path)).ok().map(|(s, _)| s);
    history.log_size_bytes = log_size;
    let policy = reasoning_policy(is_archive_log, log_size.unwrap_or(0));
    if options.view_scope == TimelineViewScope::Main {
        let mut summaries = SubagentSummaryTracker::default();
        for entry in &history.items {
            if !item_matches_scope(
                &entry.item,
                options.view_scope,
                options.subagent_id.as_deref(),
            ) {
                summaries.record_event(entry.log_offset.unwrap_or(0), 0, &entry.item, false);
            }
        }
        history.subagent_summaries = summaries.into_vec();
        if is_archive_log || !is_running {
            close_running_subagent_summaries(&mut history.subagent_summaries);
        }
    }
    if options.view_scope != TimelineViewScope::All {
        history.items.retain(|entry| {
            item_matches_scope(
                &entry.item,
                options.view_scope,
                options.subagent_id.as_deref(),
            )
        });
    }
    if matches!(policy, ReasoningPolicy::DropAll) {
        let before = history.items.len();
        history
            .items
            .retain(|e| !matches!(e.item, AgentTimelineItem::Reasoning { .. }));
        history.reasoning_omitted |= history.items.len() < before;
    } else if let ReasoningPolicy::CompactRecent {
        max_count,
        max_bytes,
    } = policy
    {
        let (mut rc, mut rb, mut keep) = (0usize, 0usize, vec![true; history.items.len()]);
        for (idx, entry) in history.items.iter().enumerate().rev() {
            if let AgentTimelineItem::Reasoning { text, .. } = &entry.item {
                if rc >= max_count || rb.saturating_add(text.len()) > max_bytes {
                    keep[idx] = false;
                    history.reasoning_omitted = true;
                } else {
                    rc += 1;
                    rb = rb.saturating_add(text.len());
                }
            }
        }
        let mut i = 0;
        history.items.retain(|_| {
            let k = keep[i];
            i += 1;
            k
        });
    }
    Ok((history, false))
}
