//! 按 Session 展示形式快照观察 timeline（json=structured；tui 不猜终端 log 格式）。

use std::sync::Arc;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::features::agent_session::lifecycle::display_mode::{
    runtime_transport_from_raw, RuntimeTransport,
};
use crate::features::agent_session::service::agent_session_error_to_command_error;
use crate::features::agent_session::timeline::{
    is_empty_standalone_thread_timeline_error, latest_effort_and_model_from_session_log,
};
use crate::features::agent_session::timeline_filter::TimelineQueryOptions;
use crate::types::agent_session::{
    AgentSessionRecord, AgentSessionStatus, ReadAgentTimelineResult, TimelineHistoryItem,
};
use crate::types::agent_session_stream::AgentTimelineItem;
use crate::types::errors::CommandError;

#[cfg(test)]
pub(crate) fn read_timeline_for_session(
    session: &AgentSessionRecord,
    handle: Option<Arc<dyn AgentSessionHandle>>,
    since_log_offset: Option<u64>,
) -> Result<ReadAgentTimelineResult, CommandError> {
    read_timeline_for_session_with_bounds(session, handle, since_log_offset, None)
}

#[cfg(test)]
pub(crate) fn read_timeline_for_session_with_bounds(
    session: &AgentSessionRecord,
    handle: Option<Arc<dyn AgentSessionHandle>>,
    since_log_offset: Option<u64>,
    before_log_offset: Option<u64>,
) -> Result<ReadAgentTimelineResult, CommandError> {
    read_timeline_for_session_with_bounds_and_broadcaster(
        session,
        handle,
        since_log_offset,
        before_log_offset,
        None,
    )
}

pub(crate) fn read_timeline_for_session_with_options(
    session: &AgentSessionRecord,
    handle: Option<Arc<dyn AgentSessionHandle>>,
    since_log_offset: Option<u64>,
    before_log_offset: Option<u64>,
    after_log_offset: Option<u64>,
    options: &TimelineQueryOptions,
    broadcaster: Option<&AgentEventBroadcaster>,
) -> Result<ReadAgentTimelineResult, CommandError> {
    let _ = broadcaster;
    match runtime_transport_from_raw(&session.display_mode)? {
        RuntimeTransport::InteractiveTui => Ok(empty_timeline_result()),
        RuntimeTransport::StructuredJson => read_json_timeline_with_options(
            session,
            handle,
            since_log_offset,
            before_log_offset,
            after_log_offset,
            options,
        ),
    }
}

#[cfg(test)]
pub(crate) fn read_timeline_for_session_with_bounds_and_broadcaster(
    session: &AgentSessionRecord,
    handle: Option<Arc<dyn AgentSessionHandle>>,
    since_log_offset: Option<u64>,
    before_log_offset: Option<u64>,
    broadcaster: Option<&AgentEventBroadcaster>,
) -> Result<ReadAgentTimelineResult, CommandError> {
    read_timeline_for_session_with_options(
        session,
        handle,
        since_log_offset,
        before_log_offset,
        None,
        &TimelineQueryOptions::default(),
        broadcaster,
    )
}

fn empty_timeline_result() -> ReadAgentTimelineResult {
    ReadAgentTimelineResult {
        items: Vec::new(),
        effort: None,
        model: None,
        window_end_offset: None,
        window_start_offset: None,
        has_earlier: false,
        has_later: false,
        reset_required: false,
        log_size_bytes: None,
        reasoning_omitted: false,
        pending_permissions: Vec::new(),
        subagent_summaries: Vec::new(),
    }
}

fn read_json_timeline_with_options(
    session: &AgentSessionRecord,
    handle: Option<Arc<dyn AgentSessionHandle>>,
    since_log_offset: Option<u64>,
    before_log_offset: Option<u64>,
    after_log_offset: Option<u64>,
    options: &TimelineQueryOptions,
) -> Result<ReadAgentTimelineResult, CommandError> {
    let is_archive_log =
        super::super::log_path::is_archive_session_log_path_segment(&session.log_path);
    let is_running = session.status == AgentSessionStatus::Running && !is_archive_log;
    let is_paged = before_log_offset.is_some() || after_log_offset.is_some();
    let (mut history, reset_required) = if let Some(before) = before_log_offset {
        crate::features::agent_session::timeline::read_timeline_from_log_path_window(
            &session.log_path,
            crate::features::agent_session::timeline_window_replay::TimelineWindowMode::Before(
                before,
            ),
            options,
            is_archive_log,
            is_running,
        )?
    } else if let Some(after) = after_log_offset {
        crate::features::agent_session::timeline::read_timeline_from_log_path_window(
            &session.log_path,
            crate::features::agent_session::timeline_window_replay::TimelineWindowMode::After(
                after,
            ),
            options,
            is_archive_log,
            is_running,
        )?
    } else if since_log_offset.is_some() {
        crate::features::agent_session::timeline_window_replay::read_timeline_since_with_options(
            &session.log_path,
            since_log_offset,
            options,
            is_archive_log,
            is_running,
        )?
    } else {
        crate::features::agent_session::timeline::read_timeline_from_log_path_window(
            &session.log_path,
            crate::features::agent_session::timeline_window_replay::TimelineWindowMode::Open,
            options,
            is_archive_log,
            is_running,
        )?
    };
    history.items =
        without_session_thread_roster(history.items, session.provider_session_id.as_deref());
    if let Some(session_thread_id) = session
        .provider_session_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        history
            .subagent_summaries
            .retain(|s| s.subagent_id != session_thread_id);
    }
    if reset_required {
        return Ok(timeline_result(history, true));
    }
    if session.status != AgentSessionStatus::Running || is_archive_log {
        // 仅在内存收口孤儿子智能体，不再向已关闭或归档日志文件 append 写回。
        crate::features::agent_session::timeline::close_running_subagents_in_memory(
            &mut history.items,
        );
        crate::features::agent_session::timeline_filter::close_running_subagent_summaries(
            &mut history.subagent_summaries,
        );
    }
    if is_paged
        || !history.items.is_empty()
        || history.effort.is_some()
        || history.model.is_some()
        || !history.subagent_summaries.is_empty()
    {
        return Ok(timeline_result(history, false));
    }

    if let Some(handle) = handle {
        match handle.read_timeline() {
            Ok(items) => {
                let mut items = without_session_thread_roster(
                    items
                        .into_iter()
                        .map(|item| TimelineHistoryItem {
                            item,
                            log_offset: None,
                            turn_id: None,
                        })
                        .collect(),
                    session.provider_session_id.as_deref(),
                );
                if options.view_scope
                    != crate::types::agent_session_timeline::TimelineViewScope::All
                {
                    items.retain(|entry| {
                        crate::features::agent_session::timeline_filter::item_matches_scope(
                            &entry.item,
                            options.view_scope,
                            options.subagent_id.as_deref(),
                        )
                    });
                }
                let (effort, model) = latest_effort_and_model_from_session_log(session);
                return Ok(ReadAgentTimelineResult {
                    items,
                    effort,
                    model,
                    ..empty_timeline_result()
                });
            }
            Err(AgentSessionError::NotRunning(_)) => {}
            Err(AgentSessionError::Protocol(message))
                if session.issue_id.is_none()
                    && is_empty_standalone_thread_timeline_error(&message) =>
            {
                let (effort, model) = latest_effort_and_model_from_session_log(session);
                return Ok(ReadAgentTimelineResult {
                    effort,
                    model,
                    ..empty_timeline_result()
                });
            }
            Err(error) => return Err(agent_session_error_to_command_error(error)),
        }
    }

    Ok(timeline_result(history, false))
}

/// 已经写进日志的父 thread 花名册不再回放。
///
/// 子线程 `interacted` 曾把本会话 thread 记成 running，且不会 ended。
/// 重开后提交按钮会一直显示运行中。真子智能体的 id 与 `provider_session_id` 不同，仍保留。
fn without_session_thread_roster(
    mut items: Vec<TimelineHistoryItem>,
    provider_session_id: Option<&str>,
) -> Vec<TimelineHistoryItem> {
    let Some(session_thread_id) = provider_session_id
        .map(str::trim)
        .filter(|id| !id.is_empty())
    else {
        return items;
    };
    items.retain(|entry| match &entry.item {
        AgentTimelineItem::SubagentRoster { subagent_id, .. } => subagent_id != session_thread_id,
        _ => true,
    });
    items
}

fn timeline_result(
    history: crate::features::agent_session::timeline::StructuredTimelineHistory,
    reset_required: bool,
) -> ReadAgentTimelineResult {
    let window_end_offset = history
        .items
        .iter()
        .filter_map(|entry| entry.log_offset)
        .max();
    ReadAgentTimelineResult {
        items: history.items,
        effort: history.effort,
        model: history.model,
        window_end_offset,
        window_start_offset: history.window_start_offset,
        has_earlier: history.has_earlier,
        has_later: history.has_later,
        reset_required,
        log_size_bytes: history.log_size_bytes,
        reasoning_omitted: history.reasoning_omitted,
        pending_permissions: history.pending_permissions,
        subagent_summaries: history.subagent_summaries,
    }
}

#[cfg(test)]
#[path = "observe_tests.rs"]
mod tests;
