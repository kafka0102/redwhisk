//! JSON 归档事件过滤策略：仅保留有效可展示内容与会话控制边界。

use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

/// 判断结构化事件是否应写入归档。
/// 在进入归档合并状态机前过滤噪声事件（如 `UsageUpdated`、`Reasoning`、临时审批与增量帧），
/// 以避免被丢弃事件打断连续 `AssistantMessage` 快照合并。
pub(super) fn should_retain_archive_event(event: &AgentStreamEvent) -> bool {
    match event {
        AgentStreamEvent::ThreadStarted { .. }
        | AgentStreamEvent::TurnStarted { .. }
        | AgentStreamEvent::TurnCompleted { .. }
        | AgentStreamEvent::TurnFailed { .. }
        | AgentStreamEvent::TurnCanceled { .. }
        | AgentStreamEvent::ModelChanged { .. }
        | AgentStreamEvent::EffortChanged { .. } => true,
        AgentStreamEvent::Timeline { item, .. } => should_retain_archive_timeline_item(item),
        AgentStreamEvent::TimelineDelta(_)
        | AgentStreamEvent::UsageUpdated { .. }
        | AgentStreamEvent::PermissionRequested { .. }
        | AgentStreamEvent::PermissionResolved { .. }
        | AgentStreamEvent::ModeChanged { .. }
        | AgentStreamEvent::SessionTitleUpdated { .. }
        | AgentStreamEvent::AvailableCommandsUpdated { .. } => false,
    }
}

fn should_retain_archive_timeline_item(item: &AgentTimelineItem) -> bool {
    match item {
        AgentTimelineItem::UserMessage { .. }
        | AgentTimelineItem::AssistantMessage { .. }
        | AgentTimelineItem::ToolCall { .. }
        | AgentTimelineItem::Todo { .. }
        | AgentTimelineItem::Error { .. }
        | AgentTimelineItem::Compaction { .. }
        | AgentTimelineItem::SubagentRoster { .. } => true,
        AgentTimelineItem::Reasoning { .. } => false,
    }
}
