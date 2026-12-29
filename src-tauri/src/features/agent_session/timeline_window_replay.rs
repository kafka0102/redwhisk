//! Bidirectional windowed timeline replay with reasoning filtering and subagent summaries.

use std::collections::HashSet;
use std::io;
use std::ops::ControlFlow;
use std::path::Path;

use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};
use crate::types::agent_session_timeline::TimelineViewScope;
use crate::types::errors::CommandError;

use super::service::agent_session_start_error;
use super::session_log_assistant::assistant_snapshot_meta;
use super::session_log_window::{
    for_each_log_line_reverse, has_matching_line_in_range, log_logical_size,
};
use super::timeline::{
    cursor_needs_full_replace, strip_all_tool_call_body, strip_subagent_tool_call_body,
    StructuredTimelineHistory,
};
use super::timeline_filter::{
    close_running_subagent_summaries, estimate_item_bytes, item_matches_scope,
    line_has_control_event, line_is_reasoning, line_is_renderable_for_scope,
    line_is_subagent_roster, line_is_usage_updated, line_subagent_id, reasoning_policy,
    sub_bytes_match_scope, ReasoningPolicy, SubagentSummaryTracker, TimelineQueryOptions,
    TIMELINE_HOT_TOOL_CALL_LIMIT,
};

#[path = "timeline_window_forward.rs"]
mod forward;
#[path = "timeline_window_helpers.rs"]
mod helpers;

pub(crate) use helpers::read_timeline_since_with_options;
use helpers::{
    compact_selected_frames, fold_pending_reasoning_timestamp, is_completed_tool_call,
    maybe_record_sub_summary, merge_existing_tool_frame, merge_prefix_and_live_state,
    parse_line_events, PermEvent, PrefixMergeCtx, SeenKeys, SelectedFrame, WindowScanCtx,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TimelineWindowMode {
    Open,
    Before(u64),
    After(u64),
}

pub(crate) fn read_timeline_window(
    path: &Path,
    mode: TimelineWindowMode,
    options: &TimelineQueryOptions,
    is_archive_log: bool,
    is_running: bool,
) -> Result<(StructuredTimelineHistory, bool), CommandError> {
    if let TimelineWindowMode::Before(0) = mode {
        let log_size_bytes = log_logical_size(path).ok().map(|(s, _)| s);
        return Ok((
            StructuredTimelineHistory {
                log_size_bytes,
                ..Default::default()
            },
            false,
        ));
    }
    if let TimelineWindowMode::Before(cursor) | TimelineWindowMode::After(cursor) = mode {
        if cursor_needs_full_replace(path, Some(cursor)) {
            return Ok((StructuredTimelineHistory::default(), true));
        }
    }
    let (logical_size, is_legacy_gz) = match log_logical_size(path) {
        Ok(pair) => pair,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok((StructuredTimelineHistory::default(), false));
        }
        Err(error) => return Err(agent_session_start_error(error)),
    };
    let policy = reasoning_policy(is_archive_log, logical_size);
    match mode {
        TimelineWindowMode::After(after_offset) => forward::read_after_window(
            path,
            after_offset,
            options,
            policy,
            is_archive_log,
            is_running,
            logical_size,
        ),
        TimelineWindowMode::Open | TimelineWindowMode::Before(_) => {
            let ctx = WindowScanCtx {
                end_offset: match mode {
                    TimelineWindowMode::Before(c) => Some(c),
                    _ => None,
                },
                options,
                policy,
                is_archive_log,
                is_running,
                is_before: matches!(mode, TimelineWindowMode::Before(_)),
                logical_size,
            };
            if is_legacy_gz {
                forward::read_legacy_gzip_reverse_window(path, &ctx)
            } else {
                read_reverse_window(path, &ctx)
            }
        }
    }
}

fn read_reverse_window(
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
    let target_bytes = target_sub.map(str::as_bytes);
    let drop_reasoning = matches!(policy, ReasoningPolicy::DropAll);
    let collect_live = !is_before && !is_archive_log && is_running;
    let (mut seen, mut selected) = (SeenKeys::default(), Vec::<SelectedFrame>::new());
    let (mut pending_r_sub, mut kept_r_count, mut kept_r_bytes) =
        (None::<Option<String>>, 0usize, 0usize);
    let (mut pending_todo, mut completed_hot_tools) = (false, 0usize);
    let mut stripped_cold_tools = HashSet::<(String, Option<String>)>::new();
    let (mut budget_items, mut budget_bytes) = (0usize, 0u64);
    let (mut hit_budget, mut reasoning_omitted, mut saw_structured) = (false, false, false);
    let (mut earliest_offset, mut model, mut effort) =
        (None::<u64>, None::<String>, None::<String>);
    let (mut model_done, mut effort_done) = (false, false);
    let (mut perm_rev, mut roster_rev) = (Vec::<PermEvent>::new(), Vec::<AgentTimelineItem>::new());
    let mut summaries = SubagentSummaryTracker::default();

    let scanned = for_each_log_line_reverse(path, end_offset, |offset, line| {
        if line_is_usage_updated(line) {
            return Ok(ControlFlow::Continue(()));
        }
        if line_has_control_event(line, collect_live) {
            if let Some(events) = parse_line_events(line) {
                let mut only_control = true;
                for ev in events.into_iter().rev() {
                    match ev {
                        AgentStreamEvent::ModelChanged { model_id } if !model_done => {
                            (model, model_done, saw_structured) = (Some(model_id), true, true);
                        }
                        AgentStreamEvent::EffortChanged { effort: next } if !effort_done => {
                            (effort, effort_done, saw_structured) = (next, true, true);
                        }
                        AgentStreamEvent::PermissionRequested { request } if collect_live => {
                            perm_rev.push(PermEvent::Requested(request));
                            saw_structured = true;
                        }
                        AgentStreamEvent::PermissionResolved { request_id, .. } if collect_live => {
                            perm_rev.push(PermEvent::Resolved(request_id));
                            saw_structured = true;
                        }
                        AgentStreamEvent::ModelChanged { .. }
                        | AgentStreamEvent::EffortChanged { .. }
                        | AgentStreamEvent::PermissionRequested { .. }
                        | AgentStreamEvent::PermissionResolved { .. } => saw_structured = true,
                        _ => only_control = false,
                    }
                }
                if only_control {
                    return Ok(ControlFlow::Continue(()));
                }
            }
        }
        if line_is_reasoning(line) {
            let sub = line_subagent_id(line);
            if !sub_bytes_match_scope(sub, options.view_scope, target_bytes) {
                if !drop_reasoning && options.view_scope == TimelineViewScope::Main {
                    maybe_record_sub_summary(
                        line,
                        offset,
                        sub,
                        &mut summaries,
                        &mut saw_structured,
                    );
                }
                return Ok(ControlFlow::Continue(()));
            }
            if drop_reasoning {
                reasoning_omitted = true;
                return Ok(ControlFlow::Continue(()));
            }
            if let ReasoningPolicy::CompactRecent {
                max_count,
                max_bytes,
            } = policy
            {
                let sub_owned = sub
                    .and_then(|s| std::str::from_utf8(s).ok())
                    .map(str::to_string);
                if pending_r_sub.as_ref() == Some(&sub_owned) {
                    return Ok(ControlFlow::Continue(()));
                }
                if kept_r_count >= max_count
                    || kept_r_bytes >= max_bytes
                    || line.len().saturating_sub(256) > max_bytes.saturating_sub(kept_r_bytes)
                {
                    reasoning_omitted = true;
                    return Ok(ControlFlow::Continue(()));
                }
            }
        }
        if options.view_scope == TimelineViewScope::Main {
            if line_is_subagent_roster(line) {
                if let Some(events) = parse_line_events(line) {
                    saw_structured = true;
                    for ev in events.into_iter().rev() {
                        if let AgentStreamEvent::Timeline {
                            item, timestamp, ..
                        } = ev
                        {
                            summaries.record_event(offset, timestamp, &item, true);
                            if collect_live {
                                roster_rev.push(item);
                            }
                        }
                    }
                }
                return Ok(ControlFlow::Continue(()));
            }
            if let Some(sub_id) = line_subagent_id(line) {
                maybe_record_sub_summary(
                    line,
                    offset,
                    Some(sub_id),
                    &mut summaries,
                    &mut saw_structured,
                );
                return Ok(ControlFlow::Continue(()));
            }
        } else if options.view_scope == TimelineViewScope::Subagent
            && (line_is_subagent_roster(line) || line_subagent_id(line) != target_bytes)
        {
            return Ok(ControlFlow::Continue(()));
        }
        if let Some(meta) = assistant_snapshot_meta(line) {
            if seen.messages.contains(&(meta.message_id, meta.subagent_id)) {
                return Ok(ControlFlow::Continue(()));
            }
        }
        let Some(events) = parse_line_events(line) else {
            return Ok(ControlFlow::Continue(()));
        };
        saw_structured = true;
        for ev in events.into_iter().rev() {
            let AgentStreamEvent::Timeline {
                mut item,
                turn_id,
                timestamp,
                ..
            } = ev
            else {
                continue;
            };
            if matches!(item, AgentTimelineItem::SubagentRoster { .. }) {
                if options.view_scope == TimelineViewScope::All && !is_before {
                    if collect_live {
                        roster_rev.push(item.clone());
                    }
                    pending_r_sub = None;
                    pending_todo = false;
                    selected.push(SelectedFrame {
                        offset,
                        timestamp,
                        item,
                        turn_id,
                    });
                }
                continue;
            }
            if !item_matches_scope(&item, options.view_scope, target_sub) {
                continue;
            }
            if let AgentTimelineItem::Reasoning {
                text,
                subagent_id,
                duration_ms,
            } = &item
            {
                if drop_reasoning {
                    reasoning_omitted = true;
                    continue;
                }
                match policy {
                    ReasoningPolicy::CompactRecent {
                        max_count,
                        max_bytes,
                    } => {
                        if pending_r_sub.as_ref() == Some(subagent_id) {
                            continue;
                        }
                        if kept_r_count >= max_count
                            || kept_r_bytes.saturating_add(text.len()) > max_bytes
                        {
                            reasoning_omitted = true;
                            continue;
                        }
                    }
                    ReasoningPolicy::KeepAll => {
                        if pending_r_sub.as_ref() == Some(subagent_id) {
                            earliest_offset = Some(offset);
                            fold_pending_reasoning_timestamp(
                                &mut selected,
                                text.as_str(),
                                *duration_ms,
                                timestamp,
                            );
                            continue;
                        }
                    }
                    ReasoningPolicy::DropAll => continue,
                }
            } else if matches!(item, AgentTimelineItem::Todo { .. }) && pending_todo {
                earliest_offset = Some(offset);
                continue;
            } else if seen.contains(&item) {
                if let AgentTimelineItem::ToolCall {
                    call_id,
                    subagent_id,
                    ..
                } = &item
                {
                    if !is_before {
                        let (call_id, subagent_id) = (call_id.clone(), subagent_id.clone());
                        merge_existing_tool_frame(
                            &mut selected,
                            item,
                            &call_id,
                            &subagent_id,
                            options.view_scope,
                            &stripped_cold_tools,
                        );
                    }
                }
                continue;
            }
            let is_completed_tool = is_completed_tool_call(&item);
            let mut is_stripped_cold = false;
            if is_before {
                strip_all_tool_call_body(&mut item);
            } else {
                if options.view_scope == TimelineViewScope::All {
                    strip_subagent_tool_call_body(&mut item);
                }
                if is_completed_tool && completed_hot_tools >= TIMELINE_HOT_TOOL_CALL_LIMIT {
                    strip_all_tool_call_body(&mut item);
                    is_stripped_cold = true;
                }
            }
            let item_bytes = estimate_item_bytes(&item);
            if budget_items >= options.max_items
                || (budget_items >= 1
                    && budget_bytes.saturating_add(item_bytes) > options.max_bytes)
            {
                hit_budget = true;
                return Ok(ControlFlow::Break(()));
            }
            if is_completed_tool {
                if is_stripped_cold {
                    if let AgentTimelineItem::ToolCall {
                        call_id,
                        subagent_id,
                        ..
                    } = &item
                    {
                        stripped_cold_tools.insert((call_id.clone(), subagent_id.clone()));
                    }
                } else if !is_before {
                    completed_hot_tools += 1;
                }
            }
            match &item {
                AgentTimelineItem::Reasoning {
                    text, subagent_id, ..
                } => {
                    kept_r_count += 1;
                    kept_r_bytes = kept_r_bytes.saturating_add(text.len());
                    pending_r_sub = Some(subagent_id.clone());
                    pending_todo = false;
                }
                AgentTimelineItem::Todo { .. } => {
                    pending_r_sub = None;
                    pending_todo = true;
                }
                _ => {
                    seen.insert(&item);
                    pending_r_sub = None;
                    pending_todo = false;
                }
            }
            budget_items += 1;
            budget_bytes = budget_bytes.saturating_add(item_bytes);
            earliest_offset = Some(offset);
            selected.push(SelectedFrame {
                offset,
                timestamp,
                item,
                turn_id,
            });
        }
        Ok(ControlFlow::Continue(()))
    })
    .map_err(agent_session_start_error)?;

    if scanned.is_none() {
        return forward::read_legacy_gzip_reverse_window(path, ctx);
    }
    if !saw_structured {
        return Ok((
            StructuredTimelineHistory {
                log_size_bytes: Some(logical_size),
                reasoning_omitted,
                ..Default::default()
            },
            false,
        ));
    }
    selected.reverse();
    let mut final_items = compact_selected_frames(selected);
    let has_earlier = hit_budget;
    let window_start_offset = has_earlier.then_some(earliest_offset).flatten();
    let has_later = match end_offset {
        Some(cursor) if cursor < logical_size => {
            has_matching_line_in_range(path, cursor, None, false, |line| {
                line_is_renderable_for_scope(line, options.view_scope, target_sub, drop_reasoning)
            })
            .map_err(agent_session_start_error)?
        }
        _ => false,
    };
    let pending_permissions = if is_before {
        Vec::new()
    } else {
        merge_prefix_and_live_state(
            path,
            PrefixMergeCtx {
                window_start: earliest_offset.unwrap_or(0),
                is_archive_or_closed: is_archive_log || !is_running,
                collect_live,
                view_scope: options.view_scope,
                model: &mut model,
                effort: &mut effort,
                roster_rev,
                perm_rev,
            },
            &mut final_items,
            &mut summaries,
        )?
    };
    let mut subagent_summaries = summaries.into_vec();
    if is_archive_log || !is_running {
        close_running_subagent_summaries(&mut subagent_summaries);
    }
    Ok((
        StructuredTimelineHistory {
            items: final_items,
            effort,
            model,
            pending_permissions,
            window_start_offset,
            has_earlier,
            has_later,
            log_size_bytes: Some(logical_size),
            reasoning_omitted,
            subagent_summaries,
        },
        false,
    ))
}
