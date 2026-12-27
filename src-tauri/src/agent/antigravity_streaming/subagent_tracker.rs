//! Antigravity ACP 子智能体状态跟踪、生命周期迁移与并发 `invoke_subagent` 关联逻辑。

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use crate::agent::antigravity_streaming::session::AntigravitySessionConfig;
use crate::agent::antigravity_streaming::session_control::resume_session_id_from;
use crate::agent::antigravity_streaming::session_runtime::SessionState;
use crate::agent::antigravity_streaming::subagent_discovery::{
    discover_descendants, resolve_antigravity_cli_dir, resolve_subagent_label, DiscoveredSubagent,
    TranscriptSubagentMeta,
};
use crate::types::agent_session_stream::{AgentStreamEvent, SubagentRosterStatus};

const CANCEL_DEBOUNCE_WINDOW: Duration = Duration::from_secs(2);

#[derive(Default)]
pub(in crate::agent::antigravity_streaming) struct SubagentTracker {
    preexisting_idle: HashSet<String>,
    known_children: HashSet<String>,
    active_subagents: HashSet<String>,
    cancel_debounce: HashMap<String, Instant>,
}

impl SubagentTracker {
    /// 启动前记录续接会话的既有空闲子孙基线，避免启动后回放旧历史。
    pub(in crate::agent::antigravity_streaming) fn seed_baseline(
        config: &AntigravitySessionConfig,
        root_session_id: &str,
    ) -> (Self, bool) {
        let mut tracker = Self::default();
        if resume_session_id_from(config.resume_session_id.as_deref()).is_none() {
            return (tracker, false);
        }
        let Some(cli_dir) = resolve_antigravity_cli_dir(config.config_home.as_deref()) else {
            return (tracker, false);
        };
        let initial = discover_descendants(&cli_dir, root_session_id);
        let mut has_running = false;
        for child in initial {
            if child.is_running {
                has_running = true;
            } else {
                tracker.preexisting_idle.insert(child.conversation_id);
            }
        }
        (tracker, has_running)
    }

    pub(in crate::agent::antigravity_streaming) fn active_count(&self) -> usize {
        self.active_subagents.len()
    }

    pub(in crate::agent::antigravity_streaming) fn is_active(&self, id: &str) -> bool {
        self.active_subagents.contains(id)
    }

    #[cfg(test)]
    pub(in crate::agent::antigravity_streaming) fn insert_active_for_test(&mut self, id: String) {
        self.active_subagents.insert(id);
    }

    pub(in crate::agent::antigravity_streaming) fn drain_active(&mut self) -> Vec<String> {
        let mut ids: Vec<String> = self.active_subagents.drain().collect();
        ids.sort();
        ids
    }

    pub(in crate::agent::antigravity_streaming) fn drain_active_for_cancel(
        &mut self,
        now: Instant,
    ) -> Vec<String> {
        let ids = self.drain_active();
        for id in &ids {
            self.cancel_debounce.insert(id.clone(), now);
        }
        ids
    }

    pub(super) fn is_new_candidate(&self, child: &DiscoveredSubagent) -> bool {
        if self.known_children.contains(&child.conversation_id) {
            return false;
        }
        if self.preexisting_idle.contains(&child.conversation_id) {
            return child.is_running;
        }
        true
    }

    fn is_cancel_debounced(&self, id: &str, now: Instant) -> bool {
        self.cancel_debounce
            .get(id)
            .is_some_and(|at| now.saturating_duration_since(*at) < CANCEL_DEBOUNCE_WINDOW)
    }

    fn prune_debounce(&mut self, now: Instant) {
        self.cancel_debounce
            .retain(|_, at| now.saturating_duration_since(*at) < CANCEL_DEBOUNCE_WINDOW);
    }
}

#[derive(Clone, Copy)]
pub(super) enum SubscriptionMode {
    LoadWithResumeFallback,
    ResumeOnly,
}

pub(super) struct PendingSubscription {
    pub(super) subagent_id: String,
    pub(super) mode: SubscriptionMode,
    pub(super) fast_completed: bool,
}

pub(super) fn process_descendants(
    state: &mut SessionState,
    root_session_id: &str,
    descendants: &[DiscoveredSubagent],
    roles_by_parent: &HashMap<String, HashMap<String, TranscriptSubagentMeta>>,
    now: Instant,
) -> (Vec<AgentStreamEvent>, Vec<PendingSubscription>) {
    state.subagents.prune_debounce(now);
    let mut events = Vec::new();
    let mut subscriptions = Vec::new();

    let mut new_indices = Vec::new();
    for (idx, child) in descendants.iter().enumerate() {
        let id = &child.conversation_id;
        if state.subagents.preexisting_idle.contains(id) {
            if child.is_running {
                new_indices.push((idx, true));
            }
            continue;
        }
        if !state.subagents.known_children.contains(id) {
            new_indices.push((idx, false));
            continue;
        }
        let was_running = state.subagents.active_subagents.contains(id);
        if !was_running && child.is_running {
            if !state.subagents.is_cancel_debounced(id, now) {
                state.subagents.active_subagents.insert(id.clone());
                events.push(
                    state
                        .mapper
                        .subagent_roster_event(id.clone(), SubagentRosterStatus::Running),
                );
            }
        } else if was_running && !child.is_running {
            state.subagents.active_subagents.remove(id);
            state.subagents.cancel_debounce.remove(id);
            events.extend(state.mapper.flush_pending_at(now));
            events.push(
                state
                    .mapper
                    .subagent_roster_event(id.clone(), SubagentRosterStatus::Ended),
            );
        }
    }

    let matched_calls = match_pending_invoke_calls(
        state,
        root_session_id,
        descendants,
        &new_indices,
        roles_by_parent,
    );

    for (pos, &(idx, from_baseline)) in new_indices.iter().enumerate() {
        let child = &descendants[idx];
        let id = &child.conversation_id;
        if from_baseline {
            state.subagents.preexisting_idle.remove(id);
        }
        state.subagents.known_children.insert(id.clone());
        state.mapper.register_child_session(id);

        let meta = roles_by_parent
            .get(&child.parent_conversation_id)
            .and_then(|map| map.get(id));
        let label = resolve_subagent_label(
            meta.and_then(|m| m.role.as_deref()),
            child.title.as_deref(),
            meta.and_then(|m| m.type_name.as_deref()),
            child.agent_name.as_deref(),
        );
        events.extend(state.mapper.bind_subagent_launch_at(
            id,
            matched_calls[pos].as_deref(),
            label,
            now,
        ));

        let mode = if from_baseline {
            SubscriptionMode::ResumeOnly
        } else {
            SubscriptionMode::LoadWithResumeFallback
        };

        if child.is_running && !state.subagents.is_cancel_debounced(id, now) {
            state.subagents.active_subagents.insert(id.clone());
            events.push(
                state
                    .mapper
                    .subagent_roster_event(id.clone(), SubagentRosterStatus::Running),
            );
            subscriptions.push(PendingSubscription {
                subagent_id: id.clone(),
                mode,
                fast_completed: false,
            });
        } else if !from_baseline {
            subscriptions.push(PendingSubscription {
                subagent_id: id.clone(),
                mode,
                fast_completed: true,
            });
        }
    }

    (events, subscriptions)
}

fn match_pending_invoke_calls(
    state: &SessionState,
    root_session_id: &str,
    descendants: &[DiscoveredSubagent],
    new_indices: &[(usize, bool)],
    roles_by_parent: &HashMap<String, HashMap<String, TranscriptSubagentMeta>>,
) -> Vec<Option<String>> {
    let mut available = state.mapper.take_pending_invoke_call_ids();
    let mut matched: Vec<Option<String>> = vec![None; new_indices.len()];

    for (pos, &(idx, _)) in new_indices.iter().enumerate() {
        let child = &descendants[idx];
        if child.parent_conversation_id != root_session_id {
            continue;
        }
        let Some(meta) = roles_by_parent
            .get(&child.parent_conversation_id)
            .and_then(|map| map.get(&child.conversation_id))
        else {
            continue;
        };
        if let Some(found_idx) = find_matching_pending_index(&available, meta) {
            let (call_id, _) = available.remove(found_idx);
            matched[pos] = Some(call_id);
        }
    }

    for (pos, &(idx, _)) in new_indices.iter().enumerate() {
        if matched[pos].is_some() || available.is_empty() {
            continue;
        }
        let child = &descendants[idx];
        if child.parent_conversation_id != root_session_id {
            continue;
        }
        let meta = roles_by_parent
            .get(&child.parent_conversation_id)
            .and_then(|map| map.get(&child.conversation_id));
        let fallback_idx = match meta {
            None => Some(0),
            Some(m) if m.role.is_none() && m.type_name.is_none() => Some(0),
            Some(_) => available.iter().position(|(_, prompt)| prompt.is_none()),
        };
        if let Some(found_idx) = fallback_idx {
            let (call_id, _) = available.remove(found_idx);
            matched[pos] = Some(call_id);
        }
    }

    matched
}

fn find_matching_pending_index(
    available: &[(String, Option<String>)],
    meta: &TranscriptSubagentMeta,
) -> Option<usize> {
    if let Some(role) = meta
        .role
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(idx) = available
            .iter()
            .position(|(_, prompt)| prompt.as_deref().map(str::trim) == Some(role))
        {
            return Some(idx);
        }
    }
    if let Some(type_name) = meta
        .type_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(idx) = available
            .iter()
            .position(|(_, prompt)| prompt.as_deref().map(str::trim) == Some(type_name))
        {
            return Some(idx);
        }
    }
    None
}
