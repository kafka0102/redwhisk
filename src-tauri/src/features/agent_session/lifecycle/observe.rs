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

pub(crate) fn read_timeline_for_session_with_bounds_and_broadcaster(
    session: &AgentSessionRecord,
    handle: Option<Arc<dyn AgentSessionHandle>>,
    since_log_offset: Option<u64>,
    before_log_offset: Option<u64>,
    broadcaster: Option<&AgentEventBroadcaster>,
) -> Result<ReadAgentTimelineResult, CommandError> {
    match runtime_transport_from_raw(&session.display_mode)? {
        RuntimeTransport::InteractiveTui => Ok(ReadAgentTimelineResult {
            items: Vec::new(),
            effort: None,
            model: None,
            window_end_offset: None,
            window_start_offset: None,
            has_earlier: false,
            reset_required: false,
            pending_permissions: Vec::new(),
        }),
        RuntimeTransport::StructuredJson => read_json_timeline(
            session,
            handle,
            since_log_offset,
            before_log_offset,
            broadcaster,
        ),
    }
}

fn read_json_timeline(
    session: &AgentSessionRecord,
    handle: Option<Arc<dyn AgentSessionHandle>>,
    since_log_offset: Option<u64>,
    before_log_offset: Option<u64>,
    broadcaster: Option<&AgentEventBroadcaster>,
) -> Result<ReadAgentTimelineResult, CommandError> {
    if let Some(before) = before_log_offset {
        let (mut history, reset_required) =
            crate::features::agent_session::timeline::read_timeline_from_log_path_before(
                &session.log_path,
                before,
            )?;
        history.items =
            without_session_thread_roster(history.items, session.provider_session_id.as_deref());
        if session.status != AgentSessionStatus::Running {
            crate::features::agent_session::timeline::close_running_subagents_in_memory(
                &mut history.items,
            );
        }
        return Ok(timeline_result(history, reset_required));
    }
    let is_archive_log =
        super::super::log_path::is_archive_session_log_path_segment(&session.log_path);
    let (mut history, reset_required) =
        crate::features::agent_session::timeline::read_timeline_from_log_path_since(
            &session.log_path,
            since_log_offset,
        )?;
    history.items =
        without_session_thread_roster(history.items, session.provider_session_id.as_deref());
    if reset_required {
        return Ok(timeline_result(history, true));
    }
    if session.status != AgentSessionStatus::Running {
        if !is_archive_log {
            crate::features::agent_session::timeline::close_running_subagents_from_items_in_log_with_broadcaster(
                &session.log_path,
                &history.items,
                session.provider_session_id.as_deref(),
                session.project_id,
                session.id,
                broadcaster,
            )?;
        }
        crate::features::agent_session::timeline::close_running_subagents_in_memory(
            &mut history.items,
        );
    }
    if !history.items.is_empty() || history.effort.is_some() || history.model.is_some() {
        return Ok(timeline_result(history, false));
    }

    if let Some(handle) = handle {
        match handle.read_timeline() {
            Ok(items) => {
                let items = without_session_thread_roster(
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
                let (effort, model) = latest_effort_and_model_from_session_log(session);
                return Ok(ReadAgentTimelineResult {
                    items,
                    effort,
                    model,
                    window_end_offset: None,
                    window_start_offset: None,
                    has_earlier: false,
                    reset_required: false,
                    pending_permissions: Vec::new(),
                });
            }
            Err(AgentSessionError::NotRunning(_)) => {}
            Err(AgentSessionError::Protocol(message))
                if session.issue_id.is_none()
                    && is_empty_standalone_thread_timeline_error(&message) =>
            {
                let (effort, model) = latest_effort_and_model_from_session_log(session);
                return Ok(ReadAgentTimelineResult {
                    items: Vec::new(),
                    effort,
                    model,
                    window_end_offset: None,
                    window_start_offset: None,
                    has_earlier: false,
                    reset_required: false,
                    pending_permissions: Vec::new(),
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
        reset_required,
        pending_permissions: history.pending_permissions,
    }
}

#[cfg(test)]
#[path = "observe_tests.rs"]
mod tests;
