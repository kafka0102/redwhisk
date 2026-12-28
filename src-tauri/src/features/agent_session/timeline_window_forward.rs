//! Forward (`after_log_offset`) window scan and legacy single-stream gzip fallback.

use std::collections::{HashSet, VecDeque};
use std::ops::ControlFlow;
use std::path::Path;

use crate::types::agent_session::TimelineHistoryItem;
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem, SnapshotText};
use crate::types::agent_session_timeline::TimelineViewScope;
use crate::types::errors::CommandError;

use super::super::service::agent_session_start_error;
use super::super::session_log_assistant::assistant_snapshot_meta;
use super::super::session_log_gzip::for_each_gzip_tool_call_window_with_meta_until;
use super::super::session_log_window::{for_each_log_line_forward, has_matching_line_in_range};
use super::super::timeline::{
    hydrate_assistant_snapshots, strip_all_tool_call_body, strip_subagent_tool_call_body,
    StructuredTimelineHistory,
};
use super::super::timeline_compact::TimelineCompactor;
use super::super::timeline_filter::{
    close_running_subagent_summaries, estimate_item_bytes, item_matches_scope,
    line_has_control_event, line_is_reasoning, line_is_renderable_for_scope,
    line_is_subagent_roster, line_is_usage_updated, line_scoped_tool_call_id, line_subagent_id,
    sub_bytes_match_scope, ReasoningPolicy, SubagentSummaryTracker, TimelineQueryOptions,
};
use super::helpers::{parse_line_events, trim_items_tail_by_budget, SeenKeys, WindowScanCtx};

pub(super) fn read_after_window(
    path: &Path,
    after_offset: u64,
    options: &TimelineQueryOptions,
    policy: ReasoningPolicy,
    is_archive_log: bool,
    is_running: bool,
    logical_size: u64,
) -> Result<(StructuredTimelineHistory, bool), CommandError> {
    let target_sub = options.subagent_id.as_deref();
    let target_bytes = target_sub.map(str::as_bytes);
    let drop_reasoning = matches!(policy, ReasoningPolicy::DropAll);
    let (mut skipped_anchor, mut anchor_renderable, mut saw_structured) = (false, false, false);
    let (mut compactor, mut seen, mut summaries) = (
        TimelineCompactor::new(),
        SeenKeys::default(),
        SubagentSummaryTracker::default(),
    );
    let (mut r_ring, mut r_bytes, mut dropped_r) = (
        VecDeque::<(u64, usize)>::new(),
        0usize,
        HashSet::<u64>::new(),
    );
    let (mut budget_items, mut budget_tools, mut budget_bytes) = (0usize, 0usize, 0u64);
    let (mut has_later, mut reasoning_omitted, mut first_offset) = (false, false, None::<u64>);
    let (mut model, mut effort, mut current_turn_id) =
        (None::<String>, None::<String>, None::<String>);

    for_each_log_line_forward(path, after_offset, None, |offset, line| {
        if !skipped_anchor && offset == after_offset {
            skipped_anchor = true;
            anchor_renderable =
                line_is_renderable_for_scope(line, options.view_scope, target_sub, drop_reasoning);
            return Ok(ControlFlow::Continue(()));
        }
        if line_is_usage_updated(line) {
            return Ok(ControlFlow::Continue(()));
        }
        if line_has_control_event(line, false) {
            if let Some(events) = parse_line_events(line) {
                let mut only_control = true;
                for ev in events {
                    match ev {
                        AgentStreamEvent::ModelChanged { model_id } => {
                            (model, saw_structured) = (Some(model_id), true);
                        }
                        AgentStreamEvent::EffortChanged { effort: next } => {
                            (effort, saw_structured) = (next, true);
                        }
                        AgentStreamEvent::TurnStarted { turn_id } => {
                            (current_turn_id, saw_structured) =
                                (turn_id.or(current_turn_id.take()), true);
                        }
                        _ => only_control = false,
                    }
                }
                if only_control {
                    return Ok(ControlFlow::Continue(()));
                }
            }
        }
        if line_is_reasoning(line) {
            if !sub_bytes_match_scope(line_subagent_id(line), options.view_scope, target_bytes)
                || drop_reasoning
            {
                if drop_reasoning {
                    reasoning_omitted = true;
                }
                return Ok(ControlFlow::Continue(()));
            }
            if matches!(policy, ReasoningPolicy::CompactRecent { max_bytes, .. } if line.len().saturating_sub(256) > max_bytes)
            {
                reasoning_omitted = true;
                return Ok(ControlFlow::Continue(()));
            }
        }
        if options.view_scope == TimelineViewScope::Main {
            if line_is_subagent_roster(line) || line_subagent_id(line).is_some() {
                if let Some(events) = parse_line_events(line) {
                    saw_structured = true;
                    for ev in events {
                        if let AgentStreamEvent::Timeline {
                            item, timestamp, ..
                        } = ev
                        {
                            summaries.record_event(offset, timestamp, &item, false);
                        }
                    }
                }
                return Ok(ControlFlow::Continue(()));
            }
        } else if options.view_scope == TimelineViewScope::Subagent
            && (line_is_subagent_roster(line) || line_subagent_id(line) != target_bytes)
        {
            return Ok(ControlFlow::Continue(()));
        }
        if let Some(meta) = assistant_snapshot_meta(line) {
            let key = (meta.message_id.clone(), meta.subagent_id.clone());
            let est = line.len() as u64;
            if !seen.messages.contains(&key)
                && (budget_items >= options.max_items
                    || (budget_items >= 1 && budget_bytes.saturating_add(est) > options.max_bytes))
            {
                has_later = true;
                return Ok(ControlFlow::Break(()));
            }
            saw_structured = true;
            compactor.push(TimelineHistoryItem {
                item: AgentTimelineItem::AssistantMessage {
                    text: SnapshotText::default(),
                    message_id: Some(meta.message_id),
                    subagent_id: meta.subagent_id,
                },
                log_offset: Some(offset),
                turn_id: meta.turn_id.or_else(|| current_turn_id.clone()),
            });
            if seen.messages.insert(key) {
                budget_items += 1;
                budget_bytes = budget_bytes.saturating_add(est);
                first_offset.get_or_insert(offset);
            }
            return Ok(ControlFlow::Continue(()));
        }
        let Some(events) = parse_line_events(line) else {
            return Ok(ControlFlow::Continue(()));
        };
        saw_structured = true;
        for ev in events {
            match ev {
                AgentStreamEvent::TurnStarted { turn_id } => {
                    current_turn_id = turn_id.or(current_turn_id.take());
                }
                AgentStreamEvent::Timeline {
                    mut item, turn_id, ..
                } => {
                    if turn_id.is_some() {
                        current_turn_id = turn_id;
                    }
                    if matches!(item, AgentTimelineItem::SubagentRoster { .. }) {
                        if options.view_scope == TimelineViewScope::All {
                            compactor.push(TimelineHistoryItem {
                                item,
                                log_offset: Some(offset),
                                turn_id: current_turn_id.clone(),
                            });
                        }
                        continue;
                    }
                    if !item_matches_scope(&item, options.view_scope, target_sub) {
                        continue;
                    }
                    if let AgentTimelineItem::Reasoning { text, .. } = &item {
                        match policy {
                            ReasoningPolicy::DropAll => {
                                reasoning_omitted = true;
                                continue;
                            }
                            ReasoningPolicy::CompactRecent {
                                max_count,
                                max_bytes,
                            } => {
                                if text.len() > max_bytes {
                                    reasoning_omitted = true;
                                    continue;
                                }
                                while r_ring.len() >= max_count
                                    || r_bytes.saturating_add(text.len()) > max_bytes
                                {
                                    let Some((old_off, old_len)) = r_ring.pop_front() else {
                                        break;
                                    };
                                    dropped_r.insert(old_off);
                                    r_bytes = r_bytes.saturating_sub(old_len);
                                    budget_items = budget_items.saturating_sub(1);
                                    budget_bytes =
                                        budget_bytes.saturating_sub(old_len as u64 + 64);
                                    reasoning_omitted = true;
                                }
                                r_ring.push_back((offset, text.len()));
                                r_bytes = r_bytes.saturating_add(text.len());
                            }
                            ReasoningPolicy::KeepAll => {}
                        }
                    }
                    if options.view_scope == TimelineViewScope::All {
                        strip_subagent_tool_call_body(&mut item);
                    }
                    if !seen.contains(&item) {
                        let is_tool = matches!(item, AgentTimelineItem::ToolCall { .. });
                        let item_bytes = estimate_item_bytes(&item);
                        if budget_items >= options.max_items
                            || (is_tool && budget_tools >= options.max_tool_calls)
                            || (budget_items >= 1
                                && budget_bytes.saturating_add(item_bytes) > options.max_bytes)
                        {
                            has_later = true;
                            return Ok(ControlFlow::Break(()));
                        }
                        seen.insert(&item);
                        budget_tools += usize::from(is_tool);
                        budget_items += 1;
                        budget_bytes = budget_bytes.saturating_add(item_bytes);
                        first_offset.get_or_insert(offset);
                    }
                    compactor.push(TimelineHistoryItem {
                        item,
                        log_offset: Some(offset),
                        turn_id: current_turn_id.clone(),
                    });
                }
                _ => {}
            }
        }
        Ok(ControlFlow::Continue(()))
    })
    .map_err(agent_session_start_error)?;

    if !saw_structured {
        return Ok((
            StructuredTimelineHistory {
                has_earlier: anchor_renderable,
                log_size_bytes: Some(logical_size),
                ..Default::default()
            },
            false,
        ));
    }
    let mut items = compactor.into_items();
    if !dropped_r.is_empty() {
        items.retain(|e| {
            !matches!(e.item, AgentTimelineItem::Reasoning { .. })
                || !e.log_offset.is_some_and(|o| dropped_r.contains(&o))
        });
    }
    hydrate_assistant_snapshots(path, &mut items).map_err(agent_session_start_error)?;
    let first_kept = items
        .iter()
        .filter_map(|e| e.log_offset)
        .min()
        .or(first_offset);
    let has_earlier = anchor_renderable
        || (after_offset > 0
            && has_matching_line_in_range(path, 0, Some(after_offset), true, |line| {
                line_is_renderable_for_scope(line, options.view_scope, target_sub, drop_reasoning)
            })
            .map_err(agent_session_start_error)?);
    let mut subagent_summaries = summaries.into_vec();
    if is_archive_log || !is_running {
        close_running_subagent_summaries(&mut subagent_summaries);
    }
    Ok((
        StructuredTimelineHistory {
            items,
            effort,
            model,
            pending_permissions: Vec::new(),
            window_start_offset: has_earlier.then_some(first_kept).flatten(),
            has_earlier,
            has_later,
            log_size_bytes: Some(logical_size),
            reasoning_omitted,
            subagent_summaries,
        },
        false,
    ))
}

pub(super) fn read_legacy_gzip_reverse_window(
    path: &Path,
    ctx: &WindowScanCtx<'_>,
) -> Result<(StructuredTimelineHistory, bool), CommandError> {
    let (end_offset, options, policy) = (ctx.end_offset, ctx.options, ctx.policy);
    let (is_archive_log, is_running, is_before, logical_size) = (
        ctx.is_archive_log,
        ctx.is_running,
        ctx.is_before,
        ctx.logical_size,
    );
    let target_sub = options.subagent_id.as_deref();
    let drop_reasoning = matches!(policy, ReasoningPolicy::DropAll);
    let (mut compactor, mut summaries) =
        (TimelineCompactor::new(), SubagentSummaryTracker::default());
    let (mut reasoning_omitted, mut saw_structured, mut current_turn_id) =
        (false, false, None::<String>);
    let scan_meta = for_each_gzip_tool_call_window_with_meta_until(
        path,
        options.max_tool_calls,
        end_offset,
        |line| line_scoped_tool_call_id(line, options.view_scope, target_sub, drop_reasoning),
        &mut |offset, line| {
            if line_is_usage_updated(line) {
                return Ok(());
            }
            if drop_reasoning && line_is_reasoning(line) {
                reasoning_omitted = true;
                return Ok(());
            }
            let Some(events) = parse_line_events(line) else {
                return Ok(());
            };
            saw_structured = true;
            for ev in events {
                match ev {
                    AgentStreamEvent::TurnStarted { turn_id } => {
                        current_turn_id = turn_id.or(current_turn_id.take());
                    }
                    AgentStreamEvent::Timeline {
                        mut item,
                        turn_id,
                        timestamp,
                        ..
                    } => {
                        if turn_id.is_some() {
                            current_turn_id = turn_id;
                        }
                        if options.view_scope == TimelineViewScope::Main
                            && !item_matches_scope(&item, options.view_scope, target_sub)
                        {
                            summaries.record_event(offset, timestamp, &item, false);
                            continue;
                        }
                        if matches!(item, AgentTimelineItem::SubagentRoster { .. })
                            && (is_before || options.view_scope == TimelineViewScope::Subagent)
                        {
                            continue;
                        }
                        if !item_matches_scope(&item, options.view_scope, target_sub) {
                            continue;
                        }
                        if is_before {
                            strip_all_tool_call_body(&mut item);
                        } else if options.view_scope == TimelineViewScope::All {
                            strip_subagent_tool_call_body(&mut item);
                        }
                        compactor.push(TimelineHistoryItem {
                            item,
                            log_offset: Some(offset),
                            turn_id: current_turn_id.clone(),
                        });
                    }
                    _ => {}
                }
            }
            Ok(())
        },
    )
    .map_err(agent_session_start_error)?;
    if !saw_structured {
        return Ok((
            StructuredTimelineHistory {
                log_size_bytes: Some(logical_size),
                ..Default::default()
            },
            false,
        ));
    }
    let mut items = compactor.into_items();
    let trimmed = trim_items_tail_by_budget(&mut items, options, policy, &mut reasoning_omitted);
    let has_earlier = trimmed || scan_meta.window_start > 0;
    let window_start_offset = has_earlier
        .then(|| items.iter().filter_map(|e| e.log_offset).min())
        .flatten();
    let mut subagent_summaries = summaries.into_vec();
    if is_archive_log || !is_running {
        close_running_subagent_summaries(&mut subagent_summaries);
    }
    Ok((
        StructuredTimelineHistory {
            items,
            effort: scan_meta.latest_effort,
            model: scan_meta.latest_model,
            pending_permissions: Vec::new(),
            window_start_offset,
            has_earlier,
            has_later: end_offset.is_some(),
            log_size_bytes: Some(logical_size),
            reasoning_omitted,
            subagent_summaries,
        },
        false,
    ))
}
