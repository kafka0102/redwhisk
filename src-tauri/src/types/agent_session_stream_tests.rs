use super::*;
use serde_json::json;

#[test]
fn serializes_assistant_message_timeline_with_snake_case_type() {
    let event = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::AssistantMessage {
            text: "hello".into(),
            message_id: Some("m1".into()),
            subagent_id: None,
        },
        turn_id: None,
        seq: 3,
        timestamp: 1_700_000_000_000,
    };

    let value = serde_json::to_value(&event).unwrap();
    assert_eq!(value["type"], "timeline");
    assert_eq!(value["item"]["type"], "assistant_message");
    assert_eq!(value["item"]["text"], "hello");
    assert_eq!(value["item"]["messageId"], "m1");
    assert_eq!(value["seq"], 3);
}

#[test]
fn serializes_tool_call_with_detail_tag() {
    let event = AgentStreamEvent::Timeline {
        item: AgentTimelineItem::ToolCall {
            call_id: "c1".into(),
            name: "shell".into(),
            detail: ToolCallDetail::Shell {
                command: "ls".into(),
                output: Some("a\nb".into()),
                exit_code: Some(0),
            },
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: None,
        },
        turn_id: Some("t1".into()),
        seq: 1,
        timestamp: 1_700_000_000_000,
    };

    let value = serde_json::to_value(&event).unwrap();
    assert_eq!(value["item"]["detail"]["type"], "shell");
    assert_eq!(value["item"]["detail"]["command"], "ls");
    assert_eq!(value["item"]["detail"]["exitCode"], 0);
    assert_eq!(value["item"]["status"], "completed");
}

#[test]
fn serializes_usage_updated_with_camel_case_fields() {
    let event = AgentStreamEvent::UsageUpdated {
        usage: AgentUsage {
            input_tokens: Some(10),
            output_tokens: None,
            context_window_max_tokens: Some(200_000),
            context_window_used_tokens: Some(1_801),
            session_token_input: None,
            session_token_output: None,
            session_token_cache: None,
            session_token_merge: SessionTokenMerge::Overwrite,
        },
    };

    let value = serde_json::to_value(&event).unwrap();
    assert_eq!(value["type"], "usage_updated");
    assert_eq!(value["usage"]["inputTokens"], 10);
    assert!(value["usage"].get("outputTokens").is_none());
    assert_eq!(value["usage"]["contextWindowMaxTokens"], 200_000);
    assert_eq!(value["usage"]["contextWindowUsedTokens"], 1_801);
}

#[test]
fn serializes_envelope_with_camel_case_top_level() {
    let envelope = AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 2,
        seq: 5,
        epoch: "epoch-1".into(),
        event: AgentStreamEvent::ThreadStarted {
            thread_id: "thr_1".into(),
        },
        log_offset: None,
    };

    let value = serde_json::to_value(&envelope).unwrap();
    assert_eq!(value["projectId"], 1);
    assert_eq!(value["sessionId"], 2);
    assert_eq!(value["seq"], 5);
    assert_eq!(value["epoch"], "epoch-1");
    assert_eq!(value["event"]["type"], "thread_started");
    assert_eq!(value["event"]["threadId"], "thr_1");
    assert!(value.get("logOffset").is_none());
}

#[test]
fn permission_request_serializes_actions() {
    let request = AgentPermissionRequest {
        id: "req_1".into(),
        turn_id: Some("t1".into()),
        kind: PermissionKind::Tool,
        title: Some("Run command".into()),
        description: None,
        actions: vec![AgentPermissionAction {
            id: "accept".into(),
            label: "Allow".into(),
            behavior: PermissionBehavior::Allow,
        }],
    };

    let value = serde_json::to_value(&request).unwrap();
    assert_eq!(value["kind"], "tool");
    assert_eq!(value["actions"][0]["behavior"], "allow");
    assert!(value.get("description").is_none());
}

#[test]
fn agent_model_serializes_efforts() {
    let model = AgentModel {
        model_id: "gpt-5".into(),
        wire_model: None,
        display_name: Some("GPT-5".into()),
        is_default: Some(true),
        default_reasoning_effort: Some("medium".into()),
        supported_reasoning_efforts: vec![
            "low".into(),
            "medium".into(),
            "high".into(),
            "xhigh".into(),
        ],
        supports_reasoning_effort: None,
        cost_tier: None,
    };

    let value = serde_json::to_value(&model).unwrap();
    assert_eq!(value["modelId"], "gpt-5");
    assert_eq!(
        value["supportedReasoningEfforts"],
        json!(["low", "medium", "high", "xhigh"])
    );
    assert!(value.get("supportsReasoningEffort").is_none());
    assert!(value.get("costTier").is_none());
}

#[test]
fn agent_model_serializes_cost_tier_when_present() {
    let model = AgentModel {
        model_id: "opencode/glm-5-free".into(),
        wire_model: None,
        display_name: None,
        is_default: Some(false),
        default_reasoning_effort: None,
        supported_reasoning_efforts: vec![],
        supports_reasoning_effort: Some(false),
        cost_tier: Some(ModelCostTier::Free),
    };

    let value = serde_json::to_value(&model).unwrap();
    assert_eq!(value["supportsReasoningEffort"], false);
    assert_eq!(value["costTier"], "free");
}

#[test]
fn effort_changed_serializes_with_nullable_effort() {
    let event = AgentStreamEvent::EffortChanged {
        effort: Some("high".into()),
    };

    let value = serde_json::to_value(&event).unwrap();

    assert_eq!(value, json!({ "type": "effort_changed", "effort": "high" }));
}

#[test]
fn session_title_updated_serializes_with_camel_case_and_snake_tag() {
    let event = AgentStreamEvent::SessionTitleUpdated {
        title: "Refactor auth".into(),
    };

    let value = serde_json::to_value(&event).unwrap();

    assert_eq!(
        value,
        json!({ "type": "session_title_updated", "title": "Refactor auth" })
    );
}

#[test]
fn available_commands_updated_serializes_with_camel_case_and_snake_tag() {
    use crate::types::agent_slash_command::{AgentSlashCommand, AgentSlashCommandSource};

    let event = AgentStreamEvent::AvailableCommandsUpdated {
        commands: vec![AgentSlashCommand {
            name: "review".into(),
            description: Some("Review code".into()),
            input_hint: Some("[target]".into()),
            source: AgentSlashCommandSource::LiveSession,
        }],
    };

    let value = serde_json::to_value(&event).unwrap();
    assert_eq!(
        value,
        json!({
            "type": "available_commands_updated",
            "commands": [{
                "name": "review",
                "description": "Review code",
                "inputHint": "[target]",
                "source": "live_session"
            }]
        })
    );
}

#[test]
fn user_message_omits_attachments_key_when_empty() {
    let item = AgentTimelineItem::UserMessage {
        text: "hello".into(),
        message_id: Some("m1".into()),
        attachments: Vec::new(),
    };
    let value = serde_json::to_value(&item).expect("serialize");
    assert_eq!(value["type"], "user_message");
    assert_eq!(value["text"], "hello");
    assert_eq!(value["messageId"], "m1");
    assert!(value.get("attachments").is_none());
}

#[test]
fn user_message_serializes_attachments_with_camel_case_fields() {
    use crate::types::agent_session_attachment::AgentAttachmentKind;

    let item = AgentTimelineItem::UserMessage {
        text: "check this".into(),
        message_id: Some("m2".into()),
        attachments: vec![AgentMessageAttachment {
            path: "/tmp/agent-attachments/1/a.png".into(),
            display_name: "a.png".into(),
            kind: AgentAttachmentKind::Image,
        }],
    };
    let value = serde_json::to_value(&item).expect("serialize");
    assert_eq!(
        value,
        json!({
            "type": "user_message",
            "text": "check this",
            "messageId": "m2",
            "attachments": [{
                "path": "/tmp/agent-attachments/1/a.png",
                "displayName": "a.png",
                "kind": "image"
            }]
        })
    );
}

#[test]
fn legacy_user_message_without_attachments_deserializes_to_empty_vec() {
    let raw = json!({
        "type": "user_message",
        "text": "hi",
        "messageId": "m1"
    });
    let item: AgentTimelineItem = serde_json::from_value(raw).expect("deserialize");
    assert_eq!(
        item,
        AgentTimelineItem::UserMessage {
            text: "hi".into(),
            message_id: Some("m1".into()),
            attachments: Vec::new(),
        }
    );
}
