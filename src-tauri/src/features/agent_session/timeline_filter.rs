//! Timeline filtering constants, validation, reasoning policy, and zero-alloc line probes.

use std::collections::HashMap;

use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SubagentRosterStatus, ToolCallDetail,
};
use crate::types::agent_session_timeline::{
    ReadAgentTimelineInput, TimelineSubagentSummary, TimelineViewScope,
};
use crate::types::errors::{CommandError, CommandErrorCode};

use super::timeline::{bytes_contain, structured_events_from_log_line};

#[path = "timeline_filter_scan.rs"]
mod scan;
use scan::scan_line_event_meta;

pub(crate) const RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES: u64 = 10 * 1024 * 1024;
pub(crate) const RUNTIME_COMPACT_MAX_REASONING_COUNT: usize = 5;
pub(crate) const RUNTIME_COMPACT_MAX_REASONING_BYTES: usize = 1024 * 1024;
pub(crate) const TIMELINE_PAGE_MAX_ITEMS: usize = 80;
pub(crate) const TIMELINE_PAGE_MAX_TOOL_CALLS: usize = 50;
pub(crate) const TIMELINE_PAGE_MAX_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const PREFIX_COLD_SCAN_TAIL_BUDGET_BYTES: u64 = 4 * 1024 * 1024;
pub(crate) const PREFIX_HEADER_PROBE_BYTES: u64 = 64 * 1024;
const SUBAGENT_SUMMARY_MAX_CHARS: usize = 120;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TimelineQueryOptions {
    pub(crate) view_scope: TimelineViewScope,
    pub(crate) subagent_id: Option<String>,
    pub(crate) max_items: usize,
    pub(crate) max_tool_calls: usize,
    pub(crate) max_bytes: u64,
}

impl Default for TimelineQueryOptions {
    fn default() -> Self {
        Self {
            view_scope: TimelineViewScope::All,
            subagent_id: None,
            max_items: TIMELINE_PAGE_MAX_ITEMS,
            max_tool_calls: TIMELINE_PAGE_MAX_TOOL_CALLS,
            max_bytes: TIMELINE_PAGE_MAX_BYTES,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReasoningPolicy {
    DropAll,
    KeepAll,
    CompactRecent { max_count: usize, max_bytes: usize },
}

pub(crate) fn validate_timeline_input(
    input: &ReadAgentTimelineInput,
) -> Result<TimelineQueryOptions, CommandError> {
    if input.before_log_offset.is_some() && input.after_log_offset.is_some() {
        return Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "beforeLogOffset and afterLogOffset cannot be provided together.",
        ));
    }
    let view_scope = input.view_scope.unwrap_or(TimelineViewScope::All);
    let subagent_id = input
        .subagent_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string);
    if view_scope == TimelineViewScope::Subagent && subagent_id.is_none() {
        return Err(CommandError::new(
            CommandErrorCode::AgentSessionValidationFailed,
            "subagentId is required when viewScope is subagent.",
        ));
    }
    let max_items = input
        .max_items
        .filter(|n| *n > 0)
        .map_or(TIMELINE_PAGE_MAX_ITEMS, |n| n.min(TIMELINE_PAGE_MAX_ITEMS));
    let max_bytes = input
        .max_bytes
        .filter(|n| *n > 0)
        .map_or(TIMELINE_PAGE_MAX_BYTES, |n| n.min(TIMELINE_PAGE_MAX_BYTES));
    Ok(TimelineQueryOptions {
        view_scope,
        subagent_id,
        max_items,
        max_tool_calls: TIMELINE_PAGE_MAX_TOOL_CALLS,
        max_bytes,
    })
}

pub(crate) fn reasoning_policy(is_archive_log: bool, log_size_bytes: u64) -> ReasoningPolicy {
    if is_archive_log {
        ReasoningPolicy::DropAll
    } else if log_size_bytes >= RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES {
        ReasoningPolicy::CompactRecent {
            max_count: RUNTIME_COMPACT_MAX_REASONING_COUNT,
            max_bytes: RUNTIME_COMPACT_MAX_REASONING_BYTES,
        }
    } else {
        ReasoningPolicy::KeepAll
    }
}

pub(crate) fn line_is_usage_updated(line: &[u8]) -> bool {
    bytes_contain(line, b"\"usage_updated\"")
        && scan_line_event_meta(line)
            .is_some_and(|m| m.event_type == Some(b"usage_updated".as_slice()))
}

pub(crate) fn line_is_reasoning(line: &[u8]) -> bool {
    bytes_contain(line, b"\"reasoning\"")
        && scan_line_event_meta(line).is_some_and(|m| {
            m.event_type == Some(b"timeline".as_slice())
                && m.item_type == Some(b"reasoning".as_slice())
        })
}

pub(crate) fn line_is_subagent_roster(line: &[u8]) -> bool {
    bytes_contain(line, b"\"subagent_roster\"")
        && scan_line_event_meta(line).is_some_and(|m| {
            m.event_type == Some(b"timeline".as_slice())
                && m.item_type == Some(b"subagent_roster".as_slice())
        })
}

pub(crate) fn line_subagent_id(line: &[u8]) -> Option<&[u8]> {
    if !bytes_contain(line, b"\"subagentId\"") {
        return None;
    }
    let meta = scan_line_event_meta(line)?;
    (meta.event_type == Some(b"timeline".as_slice())).then_some(meta.subagent_id)?
}

pub(crate) fn line_is_renderable_for_scope(
    line: &[u8],
    scope: TimelineViewScope,
    target_subagent: Option<&str>,
    drop_reasoning: bool,
) -> bool {
    if line.iter().all(u8::is_ascii_whitespace)
        || !bytes_contain(line, b"\"timeline\"")
        || line_is_usage_updated(line)
    {
        return false;
    }
    if let Some(m) = scan_line_event_meta(line) {
        if m.event_type != Some(b"timeline".as_slice())
            || m.item_type == Some(b"subagent_roster".as_slice())
            || (drop_reasoning && m.item_type == Some(b"reasoning".as_slice()))
        {
            return false;
        }
        return sub_bytes_match_scope(m.subagent_id, scope, target_subagent.map(str::as_bytes));
    }
    std::str::from_utf8(line)
        .ok()
        .and_then(|s| structured_events_from_log_line(s.trim()))
        .is_some_and(|events| {
            events.into_iter().any(|ev| match ev {
                AgentStreamEvent::Timeline { ref item, .. } => {
                    !matches!(item, AgentTimelineItem::SubagentRoster { .. })
                        && !(drop_reasoning && matches!(item, AgentTimelineItem::Reasoning { .. }))
                        && item_matches_scope(item, scope, target_subagent)
                }
                _ => false,
            })
        })
}

pub(crate) fn line_has_control_event(line: &[u8], include_permissions: bool) -> bool {
    bytes_contain(line, b"\"effort_changed\"")
        || bytes_contain(line, b"\"model_changed\"")
        || (include_permissions && bytes_contain(line, b"\"permission_"))
}

pub(crate) fn sub_bytes_match_scope(
    sub: Option<&[u8]>,
    scope: TimelineViewScope,
    target_sub_bytes: Option<&[u8]>,
) -> bool {
    match scope {
        TimelineViewScope::All => true,
        TimelineViewScope::Main => sub.is_none(),
        TimelineViewScope::Subagent => target_sub_bytes.is_some_and(|t| sub == Some(t)),
    }
}

pub(crate) fn line_scoped_tool_call_id<'a>(
    line: &'a [u8],
    scope: TimelineViewScope,
    target_subagent: Option<&str>,
    drop_reasoning: bool,
) -> Option<&'a [u8]> {
    if line_is_usage_updated(line) || (drop_reasoning && line_is_reasoning(line)) {
        return None;
    }
    if !sub_bytes_match_scope(
        line_subagent_id(line),
        scope,
        target_subagent.map(str::as_bytes),
    ) || !bytes_contain(line, b"\"type\":\"tool_call\"")
    {
        return None;
    }
    const ID_MARK: &[u8] = b"\"callId\":\"";
    let pos = line.windows(ID_MARK.len()).position(|w| w == ID_MARK)?;
    let rest = &line[pos + ID_MARK.len()..];
    let end = rest.iter().position(|b| *b == b'"')?;
    (end > 0).then_some(&rest[..end])
}

pub(crate) fn item_subagent_id(item: &AgentTimelineItem) -> Option<&str> {
    match item {
        AgentTimelineItem::AssistantMessage { subagent_id, .. }
        | AgentTimelineItem::Reasoning { subagent_id, .. }
        | AgentTimelineItem::ToolCall { subagent_id, .. }
        | AgentTimelineItem::Compaction { subagent_id, .. } => subagent_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        AgentTimelineItem::SubagentRoster { subagent_id, .. } => {
            Some(subagent_id.trim()).filter(|s| !s.is_empty())
        }
        _ => None,
    }
}

pub(crate) fn item_matches_scope(
    item: &AgentTimelineItem,
    scope: TimelineViewScope,
    target_subagent: Option<&str>,
) -> bool {
    match scope {
        TimelineViewScope::All => true,
        TimelineViewScope::Main => {
            !matches!(item, AgentTimelineItem::SubagentRoster { .. })
                && item_subagent_id(item).is_none()
        }
        TimelineViewScope::Subagent => {
            !matches!(item, AgentTimelineItem::SubagentRoster { .. })
                && target_subagent.is_some_and(|t| item_subagent_id(item) == Some(t))
        }
    }
}

pub(crate) fn extract_subagent_latest_summary(item: &AgentTimelineItem) -> Option<String> {
    let raw = match item {
        AgentTimelineItem::ToolCall { detail, .. } => match detail {
            ToolCallDetail::Shell { command, .. } => command.as_str(),
            ToolCallDetail::Read { path, .. }
            | ToolCallDetail::Edit { path, .. }
            | ToolCallDetail::Write { path, .. } => path.as_str(),
            ToolCallDetail::Search { query, .. } => query.as_str(),
            _ => return None,
        },
        AgentTimelineItem::AssistantMessage { text, .. } => text.as_str(),
        _ => return None,
    };
    let line = raw.lines().map(str::trim).find(|l| !l.is_empty())?;
    Some(line.chars().take(SUBAGENT_SUMMARY_MAX_CHARS).collect())
}

pub(crate) fn estimate_item_bytes(item: &AgentTimelineItem) -> u64 {
    let len = |s: &Option<String>| s.as_ref().map_or(0, String::len);
    let n = match item {
        AgentTimelineItem::UserMessage {
            text, attachments, ..
        } => {
            64 + text.len()
                + attachments
                    .iter()
                    .map(|a| a.path.len() + a.display_name.len() + 64)
                    .sum::<usize>()
        }
        AgentTimelineItem::AssistantMessage { text, .. }
        | AgentTimelineItem::Reasoning { text, .. } => 64 + text.len(),
        AgentTimelineItem::ToolCall {
            call_id,
            name,
            detail,
            error,
            ..
        } => {
            let db = match detail {
                ToolCallDetail::Shell {
                    command, output, ..
                } => command.len() + len(output),
                ToolCallDetail::Read { path, content }
                | ToolCallDetail::Write { path, content } => path.len() + len(content),
                ToolCallDetail::Edit { path, diff } => path.len() + len(diff),
                ToolCallDetail::Search { query, matches, .. } => {
                    query.len() + matches.iter().map(String::len).sum::<usize>()
                }
                ToolCallDetail::SubAgent { child_session_id } => len(child_session_id),
                ToolCallDetail::CollabAgent {
                    prompt,
                    receiver_thread_ids,
                    sender_thread_id,
                } => {
                    len(prompt)
                        + receiver_thread_ids.iter().map(String::len).sum::<usize>()
                        + len(sender_thread_id)
                }
                ToolCallDetail::Plan { text } => text.len(),
                ToolCallDetail::Unknown {
                    raw_input,
                    raw_output,
                } => len(raw_input) + len(raw_output),
            };
            96 + call_id.len() + name.len() + len(error) + db
        }
        AgentTimelineItem::Todo { items } => {
            32 + items.iter().map(|i| i.text.len() + 24).sum::<usize>()
        }
        AgentTimelineItem::Error { message } => 32 + message.len(),
        AgentTimelineItem::Compaction { .. } => 48,
        AgentTimelineItem::SubagentRoster { subagent_id, .. } => 48 + subagent_id.len(),
    };
    n as u64
}

#[derive(Default)]
pub(crate) struct SubagentSummaryTracker {
    entries: HashMap<String, (TimelineSubagentSummary, bool)>,
}

impl SubagentSummaryTracker {
    pub(crate) fn needs_activity_parse(&self, subagent_id: &[u8]) -> bool {
        std::str::from_utf8(subagent_id).ok().is_some_and(|k| {
            self.entries
                .get(k)
                .is_none_or(|(s, _)| s.latest_summary.is_none())
        })
    }

    pub(crate) fn record_event(
        &mut self,
        offset: u64,
        ts: i64,
        item: &AgentTimelineItem,
        reverse: bool,
    ) {
        let Some(id) = item_subagent_id(item) else {
            return;
        };
        let (sum, has_roster) = self.entries.entry(id.to_string()).or_insert_with(|| {
            (
                TimelineSubagentSummary {
                    subagent_id: id.to_string(),
                    status: SubagentRosterStatus::Running,
                    latest_summary: None,
                    started_at_ms: None,
                    ended_at_ms: None,
                    last_activity_order: None,
                },
                false,
            )
        });
        sum.last_activity_order = Some(sum.last_activity_order.map_or(offset, |o| o.max(offset)));
        match item {
            AgentTimelineItem::SubagentRoster { status, .. } => {
                if !reverse || !*has_roster {
                    (sum.status, *has_roster) = (*status, true);
                }
                if ts > 0 {
                    match status {
                        SubagentRosterStatus::Running => {
                            sum.started_at_ms = Some(sum.started_at_ms.map_or(ts, |o| o.min(ts)));
                        }
                        SubagentRosterStatus::Ended => {
                            sum.ended_at_ms = Some(sum.ended_at_ms.map_or(ts, |o| o.max(ts)));
                        }
                    }
                }
            }
            _ if !reverse || sum.latest_summary.is_none() => {
                if let Some(text) = extract_subagent_latest_summary(item) {
                    sum.latest_summary = Some(text);
                }
            }
            _ => {}
        }
    }

    pub(crate) fn seed_roster_if_missing(&mut self, item: &AgentTimelineItem) {
        let AgentTimelineItem::SubagentRoster {
            subagent_id,
            status,
        } = item
        else {
            return;
        };
        if let Some((sum, has_roster)) = self.entries.get_mut(subagent_id) {
            if !*has_roster {
                (sum.status, *has_roster) = (*status, true);
            }
        } else {
            self.entries.insert(
                subagent_id.clone(),
                (
                    TimelineSubagentSummary {
                        subagent_id: subagent_id.clone(),
                        status: *status,
                        latest_summary: None,
                        started_at_ms: None,
                        ended_at_ms: None,
                        last_activity_order: None,
                    },
                    true,
                ),
            );
        }
    }

    pub(crate) fn into_vec(self) -> Vec<TimelineSubagentSummary> {
        let mut out: Vec<_> = self.entries.into_values().map(|(s, _)| s).collect();
        out.sort_by(|a, b| {
            b.last_activity_order
                .unwrap_or(0)
                .cmp(&a.last_activity_order.unwrap_or(0))
                .then_with(|| a.subagent_id.cmp(&b.subagent_id))
        });
        out
    }
}

pub(crate) fn close_running_subagent_summaries(summaries: &mut [TimelineSubagentSummary]) {
    for s in summaries {
        if s.status == SubagentRosterStatus::Running {
            s.status = SubagentRosterStatus::Ended;
        }
    }
}
