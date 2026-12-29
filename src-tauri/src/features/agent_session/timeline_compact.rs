//! O(1) 索引化时间轴条目归并器与兼容封装。

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet, VecDeque};

use crate::types::agent_session::TimelineHistoryItem;
use crate::types::agent_session_stream::AgentTimelineItem;

use super::timeline::{
    merge_reasoning_timeline_item, merge_tool_call_timeline_item, strip_all_tool_call_body,
};
use super::timeline_filter::{estimate_item_bytes, TIMELINE_HOT_TOOL_CALL_LIMIT};

#[derive(Default)]
pub(crate) struct ColdToolWindowState {
    hot_completed: VecDeque<(String, Option<String>)>,
    hot_completed_set: HashSet<(String, Option<String>)>,
    stripped_cold: HashSet<(String, Option<String>)>,
}

impl ColdToolWindowState {
    pub(crate) fn is_stripped(&self, key: &(String, Option<String>)) -> bool {
        self.stripped_cold.contains(key)
    }

    pub(crate) fn reclaimable_key(&self, is_completed: bool) -> Option<&(String, Option<String>)> {
        self.hot_completed
            .front()
            .filter(|_| is_completed && self.hot_completed.len() >= TIMELINE_HOT_TOOL_CALL_LIMIT)
    }
}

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

    pub(crate) fn tool_call_bytes_by_key(&self, call_id: &str, subagent_id: Option<&str>) -> u64 {
        let key = (call_id.to_string(), subagent_id.map(str::to_string));
        self.tool_call_indices
            .get(&key)
            .map_or(0, |&index| estimate_item_bytes(&self.items[index].item))
    }

    pub(crate) fn push_tool_call_synced(
        &mut self,
        incoming: TimelineHistoryItem,
        key: (String, Option<String>),
        was_seen: bool,
        is_completed: bool,
        cold: &mut ColdToolWindowState,
        budget_bytes: &mut u64,
    ) {
        if was_seen {
            let prev_bytes = self.tool_call_bytes_by_key(&key.0, key.1.as_deref());
            self.push(incoming);
            if cold.stripped_cold.contains(&key) {
                let _ = self.strip_tool_call_body_by_key(&key.0, key.1.as_deref());
            }
            let new_bytes = self.tool_call_bytes_by_key(&key.0, key.1.as_deref());
            match new_bytes.cmp(&prev_bytes) {
                Ordering::Greater => {
                    *budget_bytes = budget_bytes.saturating_add(new_bytes - prev_bytes);
                }
                Ordering::Less => {
                    *budget_bytes = budget_bytes.saturating_sub(prev_bytes - new_bytes);
                }
                Ordering::Equal => {}
            }
        } else {
            self.push(incoming);
        }
        if is_completed
            && !cold.stripped_cold.contains(&key)
            && cold.hot_completed_set.insert(key.clone())
        {
            cold.hot_completed.push_back(key);
            while cold.hot_completed.len() > TIMELINE_HOT_TOOL_CALL_LIMIT {
                let Some(evicted) = cold.hot_completed.pop_front() else {
                    break;
                };
                cold.hot_completed_set.remove(&evicted);
                let freed = self.strip_tool_call_body_by_key(&evicted.0, evicted.1.as_deref());
                cold.stripped_cold.insert(evicted);
                *budget_bytes = budget_bytes.saturating_sub(freed);
            }
        }
    }

    pub(crate) fn strip_tool_call_body_by_key(
        &mut self,
        call_id: &str,
        subagent_id: Option<&str>,
    ) -> u64 {
        let key = (call_id.to_string(), subagent_id.map(str::to_string));
        let Some(&index) = self.tool_call_indices.get(&key) else {
            return 0;
        };
        let before = estimate_item_bytes(&self.items[index].item);
        strip_all_tool_call_body(&mut self.items[index].item);
        let after = estimate_item_bytes(&self.items[index].item);
        before.saturating_sub(after)
    }

    pub(crate) fn peek_strip_tool_call_bytes(
        &self,
        call_id: &str,
        subagent_id: Option<&str>,
    ) -> u64 {
        let key = (call_id.to_string(), subagent_id.map(str::to_string));
        let Some(&index) = self.tool_call_indices.get(&key) else {
            return 0;
        };
        let before = estimate_item_bytes(&self.items[index].item);
        let mut cloned = self.items[index].item.clone();
        strip_all_tool_call_body(&mut cloned);
        before.saturating_sub(estimate_item_bytes(&cloned))
    }

    pub(crate) fn try_fold_tail(
        &mut self,
        incoming: TimelineHistoryItem,
        fold_reasoning: bool,
    ) -> Result<(u64, u64), TimelineHistoryItem> {
        let should_fold = match &incoming.item {
            AgentTimelineItem::Reasoning { subagent_id, .. } if fold_reasoning => {
                matches_tail_reasoning(&self.items, subagent_id)
            }
            AgentTimelineItem::Todo { .. } => matches_tail_todo(&self.items),
            _ => false,
        };
        if !should_fold {
            return Err(incoming);
        }
        let last = self.items.len() - 1;
        let prev_bytes = estimate_item_bytes(&self.items[last].item);
        match &incoming.item {
            AgentTimelineItem::Reasoning { .. } => {
                merge_reasoning_slot(&mut self.items[last], incoming);
            }
            AgentTimelineItem::Todo { .. } => {
                merge_todo_slot(&mut self.items[last], incoming);
            }
            _ => unreachable!(),
        }
        let new_bytes = estimate_item_bytes(&self.items[last].item);
        Ok((prev_bytes, new_bytes))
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
