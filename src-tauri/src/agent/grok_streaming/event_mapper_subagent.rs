//! 子会话与父会话共用一条 stdio。子会话正文 / 工具进时间线并挂上
//! `subagent_id`，花名册记录启动与结束。这些更新不写进父助手缓冲。

use std::collections::HashSet;
use std::time::Instant;

use serde_json::Value;

#[cfg(test)]
use super::text::GrokTextKey;
use super::{
    string_field, AgentStreamEvent, AgentTimelineItem, GrokStreamMapper,
    METHOD_SESSION_NOTIFICATION, METHOD_SESSION_UPDATE,
};
use crate::types::agent_session_stream::SubagentRosterStatus;

impl GrokStreamMapper {
    pub(super) fn map_child_notification(
        &mut self,
        method: &str,
        params: &Value,
        child_session_id: Option<String>,
        now: Instant,
    ) -> Vec<AgentStreamEvent> {
        let mut events = Vec::new();
        match method {
            METHOD_SESSION_UPDATE => {
                self.map_session_update(params, &mut events, child_session_id, now)
            }
            METHOD_SESSION_NOTIFICATION | "_x.ai/session/update" => {
                self.map_session_notification(params, &mut events, now)
            }
            _ => {}
        }
        events
    }

    pub(super) fn note_subagent_spawned(&mut self, params: &Value) {
        let Some(update) = params.get("update") else {
            return;
        };
        if string_field(update, "sessionUpdate").as_deref() != Some("subagent_spawned") {
            return;
        }
        let Some(child_session_id) = string_field(update, "child_session_id")
            .or_else(|| string_field(update, "subagent_id"))
        else {
            return;
        };
        self.child_session_ids.insert(child_session_id);
    }

    pub(super) fn subagent_lifecycle_event(&self, params: &Value) -> Option<AgentStreamEvent> {
        let update = params.get("update")?;
        let child_session_id = string_field(update, "child_session_id")
            .or_else(|| string_field(update, "subagent_id"))?;
        match string_field(update, "sessionUpdate").as_deref() {
            Some("subagent_spawned") => {
                Some(self.subagent_roster_event(child_session_id, SubagentRosterStatus::Running))
            }
            Some("subagent_finished") => {
                Some(self.subagent_roster_event(child_session_id, SubagentRosterStatus::Ended))
            }
            _ => None,
        }
    }

    pub(super) fn child_session_id(&self, params: &Value) -> Option<String> {
        string_field(params, "sessionId")
            .filter(|session_id| self.child_session_ids.contains(session_id))
    }

    fn subagent_roster_event(
        &self,
        subagent_id: String,
        status: SubagentRosterStatus,
    ) -> AgentStreamEvent {
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::SubagentRoster {
                subagent_id,
                status,
            },
            turn_id: self.turn_id.clone(),
            seq: 0,
            timestamp: 0,
        }
    }

    #[cfg(test)]
    pub(super) fn child_text_is(
        &self,
        child_session_id: &str,
        assistant: &str,
        reasoning: &str,
    ) -> bool {
        self.text_accumulator
            .text(&GrokTextKey::ChildAssistant(child_session_id.to_string()))
            == Some(assistant)
            && self
                .text_accumulator
                .text(&GrokTextKey::ChildReasoning(child_session_id.to_string()))
                == Some(reasoning)
    }
}

pub(super) fn new_child_ids() -> HashSet<String> {
    HashSet::new()
}

pub(super) fn session_title_event_from_fields(
    update: &Value,
    keys: &[&str],
) -> Option<AgentStreamEvent> {
    let title = keys.iter().find_map(|key| {
        update
            .get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
    })?;
    Some(AgentStreamEvent::SessionTitleUpdated { title })
}

#[cfg(test)]
mod snapshot_tests {
    use super::GrokStreamMapper;
    use serde_json::json;

    #[test]
    fn child_text_buffer_releases_previous_snapshot() {
        let mut mapper = GrokStreamMapper::new();
        mapper.begin_turn("t".into());
        let child = "child-1";
        mapper.on_notification(
            "_x.ai/session/update",
            &json!({
                "update": {
                    "sessionUpdate": "subagent_spawned",
                    "child_session_id": child
                }
            }),
        );
        mapper.on_notification(
            "session/update",
            &json!({
                "sessionId": child,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": "先写"}
                }
            }),
        );
        mapper.on_notification(
            "session/update",
            &json!({
                "sessionId": child,
                "update": {
                    "sessionUpdate": "agent_thought_chunk",
                    "content": {"type": "text", "text": "看规格"}
                }
            }),
        );
        assert!(mapper.child_text_is(child, "先写", "看规格"));
    }
}
