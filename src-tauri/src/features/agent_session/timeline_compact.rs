//! O(1) 索引化时间轴条目归并器与兼容封装。

use std::collections::HashMap;

use crate::types::agent_session::TimelineHistoryItem;
use crate::types::agent_session_stream::AgentTimelineItem;

use super::timeline::{merge_reasoning_timeline_item, merge_tool_call_timeline_item};

pub struct TimelineCompactor {
    items: Vec<TimelineHistoryItem>,
    assistant_indices: HashMap<(String, Option<String>), usize>,
    user_indices: HashMap<String, usize>,
    tool_call_indices: HashMap<(String, Option<String>), usize>,
}

impl TimelineCompactor {
    pub fn new() -> Self {
        Self {
            items: Vec::new(),
            assistant_indices: HashMap::new(),
            user_indices: HashMap::new(),
            tool_call_indices: HashMap::new(),
        }
    }

    pub fn push(&mut self, incoming: TimelineHistoryItem) -> &mut TimelineHistoryItem {
        match &incoming.item {
            AgentTimelineItem::AssistantMessage {
                message_id: Some(message_id),
                subagent_id,
                ..
            } => {
                let key = (message_id.clone(), subagent_id.clone());
                if let Some(&index) = self.assistant_indices.get(&key) {
                    if index + 1 == self.items.len() {
                        self.items[index] = incoming;
                        return &mut self.items[index];
                    }
                    // Grok 整轮共用 messageId，非尾项更新需挪到尾部并修正受影响元素索引。
                    self.items.remove(index);
                    self.items.push(incoming);
                    self.reindex_from(index);
                    let last = self.items.len() - 1;
                    return &mut self.items[last];
                }
                let last = self.items.len();
                self.assistant_indices.insert(key, last);
            }
            AgentTimelineItem::UserMessage {
                message_id: Some(message_id),
                ..
            } => {
                if let Some(&index) = self.user_indices.get(message_id) {
                    self.items[index] = incoming;
                    return &mut self.items[index];
                }
                let last = self.items.len();
                self.user_indices.insert(message_id.clone(), last);
            }
            AgentTimelineItem::Reasoning { subagent_id, .. } => {
                if matches_tail_reasoning(&self.items, subagent_id) {
                    let last = self.items.len() - 1;
                    merge_reasoning_slot(&mut self.items[last], incoming);
                    return &mut self.items[last];
                }
            }
            AgentTimelineItem::ToolCall {
                call_id,
                subagent_id,
                ..
            } => {
                let key = (call_id.clone(), subagent_id.clone());
                if let Some(&index) = self.tool_call_indices.get(&key) {
                    merge_tool_call_slot(&mut self.items[index], incoming);
                    return &mut self.items[index];
                }
                let last = self.items.len();
                self.tool_call_indices.insert(key, last);
            }
            AgentTimelineItem::Todo { .. } => {
                if matches_tail_todo(&self.items) {
                    let last = self.items.len() - 1;
                    merge_todo_slot(&mut self.items[last], incoming);
                    return &mut self.items[last];
                }
            }
            _ => {}
        }

        self.items.push(incoming);
        let last = self.items.len() - 1;
        &mut self.items[last]
    }

    fn reindex_from(&mut self, start: usize) {
        for index in start..self.items.len() {
            match &self.items[index].item {
                AgentTimelineItem::AssistantMessage {
                    message_id: Some(message_id),
                    subagent_id,
                    ..
                } => {
                    self.assistant_indices
                        .insert((message_id.clone(), subagent_id.clone()), index);
                }
                AgentTimelineItem::UserMessage {
                    message_id: Some(message_id),
                    ..
                } => {
                    self.user_indices.insert(message_id.clone(), index);
                }
                AgentTimelineItem::ToolCall {
                    call_id,
                    subagent_id,
                    ..
                } => {
                    self.tool_call_indices
                        .insert((call_id.clone(), subagent_id.clone()), index);
                }
                _ => {}
            }
        }
    }

    pub fn into_items(self) -> Vec<TimelineHistoryItem> {
        self.items
    }
}

pub(super) fn push_compacted_timeline_item(
    items: &mut Vec<TimelineHistoryItem>,
    incoming: TimelineHistoryItem,
) -> &mut TimelineHistoryItem {
    match &incoming.item {
        AgentTimelineItem::AssistantMessage {
            message_id: Some(message_id),
            subagent_id,
            ..
        } => {
            if let Some(index) = items.iter().rposition(|existing| {
                matches!(
                    &existing.item,
                    AgentTimelineItem::AssistantMessage {
                        message_id: Some(existing_id),
                        subagent_id: existing_source,
                        ..
                    } if existing_id == message_id && existing_source == subagent_id
                )
            }) {
                if index + 1 == items.len() {
                    items[index] = incoming;
                    return &mut items[index];
                }
                items.remove(index);
                items.push(incoming);
                let last_index = items.len() - 1;
                return &mut items[last_index];
            }
        }
        AgentTimelineItem::UserMessage {
            message_id: Some(message_id),
            ..
        } => {
            if let Some(index) = items.iter().rposition(|existing| {
                matches!(
                    &existing.item,
                    AgentTimelineItem::UserMessage {
                        message_id: Some(existing_id),
                        ..
                    } if existing_id == message_id
                )
            }) {
                items[index] = incoming;
                return &mut items[index];
            }
        }
        AgentTimelineItem::Reasoning { subagent_id, .. } => {
            if matches_tail_reasoning(items, subagent_id) {
                let last_index = items.len() - 1;
                merge_reasoning_slot(&mut items[last_index], incoming);
                return &mut items[last_index];
            }
        }
        AgentTimelineItem::ToolCall {
            call_id,
            subagent_id,
            ..
        } => {
            if let Some(index) = items.iter().rposition(|existing| {
                matches!(
                    &existing.item,
                    AgentTimelineItem::ToolCall {
                        call_id: existing_id,
                        subagent_id: existing_source,
                        ..
                    } if existing_id == call_id && existing_source == subagent_id
                )
            }) {
                merge_tool_call_slot(&mut items[index], incoming);
                return &mut items[index];
            }
        }
        AgentTimelineItem::Todo { .. } => {
            if matches_tail_todo(items) {
                let last_index = items.len() - 1;
                merge_todo_slot(&mut items[last_index], incoming);
                return &mut items[last_index];
            }
        }
        _ => {}
    }

    items.push(incoming);
    let last_index = items.len() - 1;
    &mut items[last_index]
}

fn matches_tail_reasoning(items: &[TimelineHistoryItem], subagent_id: &Option<String>) -> bool {
    matches!(
        items.last().map(|entry| &entry.item),
        Some(AgentTimelineItem::Reasoning {
            subagent_id: existing_source,
            ..
        }) if existing_source == subagent_id
    )
}

fn matches_tail_todo(items: &[TimelineHistoryItem]) -> bool {
    matches!(
        items.last().map(|entry| &entry.item),
        Some(AgentTimelineItem::Todo { .. })
    )
}

fn merge_reasoning_slot(slot: &mut TimelineHistoryItem, incoming: TimelineHistoryItem) {
    let previous = slot.item.clone();
    slot.item = merge_reasoning_timeline_item(previous, incoming.item);
    slot.log_offset = incoming.log_offset.or(slot.log_offset);
    slot.turn_id = incoming.turn_id.or(slot.turn_id.clone());
}

fn merge_tool_call_slot(slot: &mut TimelineHistoryItem, incoming: TimelineHistoryItem) {
    let previous = slot.item.clone();
    slot.item = merge_tool_call_timeline_item(previous, incoming.item);
    slot.log_offset = incoming.log_offset.or(slot.log_offset);
    slot.turn_id = incoming.turn_id.or(slot.turn_id.clone());
}

fn merge_todo_slot(slot: &mut TimelineHistoryItem, incoming: TimelineHistoryItem) {
    slot.item = incoming.item;
    slot.log_offset = incoming.log_offset.or(slot.log_offset);
    slot.turn_id = incoming.turn_id.or(slot.turn_id.clone());
}
