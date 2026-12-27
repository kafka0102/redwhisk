use crate::agent::broadcaster_control_events::{
    extract_control_event, route_stream_broadcast_with, AGENT_SESSION_CONTROL_EVENT,
    AGENT_SESSION_LIST_CHANGED_EVENT, AGENT_SESSION_STREAM_EVENT,
};
use crate::types::agent_session_control::{
    AgentSessionControlEvent, AgentSessionControlEventEnvelope,
};
use crate::types::agent_session_stream::{
    AgentMode, AgentPermissionAction, AgentPermissionRequest, AgentStreamEvent,
    AgentStreamEventEnvelope, AgentTimelineItem, AgentUsage, PermissionBehavior, PermissionKind,
    ToolCallDetail, ToolCallStatus,
};
use crate::types::agent_slash_command::{AgentSlashCommand, AgentSlashCommandSource};

fn sample_permission_request() -> AgentPermissionRequest {
    AgentPermissionRequest {
        id: "req-1".into(),
        turn_id: Some("turn-1".into()),
        kind: PermissionKind::Tool,
        title: Some("Run command".into()),
        description: Some("cargo test".into()),
        actions: vec![AgentPermissionAction {
            id: "allow".into(),
            label: "Allow".into(),
            behavior: PermissionBehavior::Allow,
        }],
    }
}

fn wrap_stream(event: AgentStreamEvent) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 7,
        session_id: 42,
        seq: 9,
        epoch: "epoch-42".into(),
        event,
        log_offset: Some(128),
    }
}

#[test]
fn control_event_constants_match_contract() {
    assert_eq!(AGENT_SESSION_CONTROL_EVENT, "agent-session-control-event");
    assert_eq!(AGENT_SESSION_STREAM_EVENT, "agent-session-stream-event");
    assert_eq!(
        AGENT_SESSION_LIST_CHANGED_EVENT,
        "agent-session-list-changed"
    );
}

#[test]
fn extract_control_event_keeps_only_four_control_variants_with_expected_fields() {
    let req = sample_permission_request();
    assert_eq!(
        extract_control_event(&AgentStreamEvent::PermissionRequested {
            request: req.clone(),
        }),
        Some(AgentSessionControlEvent::PermissionRequested { request: req })
    );

    assert_eq!(
        extract_control_event(&AgentStreamEvent::PermissionResolved {
            request_id: "req-1".into(),
            resolution: "approved".into(),
        }),
        Some(AgentSessionControlEvent::PermissionResolved {
            request_id: "req-1".into(),
        })
    );

    assert_eq!(
        extract_control_event(&AgentStreamEvent::TurnCompleted {
            turn_id: Some("turn-2".into()),
            usage: Some(AgentUsage::default()),
            stop_reason: Some("end_turn".into()),
            subtype: Some("success".into()),
        }),
        Some(AgentSessionControlEvent::TurnCompleted {
            turn_id: Some("turn-2".into()),
        })
    );

    assert_eq!(
        extract_control_event(&AgentStreamEvent::TurnFailed {
            turn_id: Some("turn-3".into()),
            error: "boom".into(),
            code: Some("ERR".into()),
        }),
        Some(AgentSessionControlEvent::TurnFailed {
            turn_id: Some("turn-3".into()),
            error: "boom".into(),
        })
    );
}

#[test]
fn extract_control_event_ignores_body_tool_and_metadata_events() {
    let ignored = vec![
        AgentStreamEvent::ThreadStarted {
            thread_id: "t1".into(),
        },
        AgentStreamEvent::TurnStarted {
            turn_id: Some("turn-1".into()),
        },
        AgentStreamEvent::TurnCanceled {
            turn_id: Some("turn-1".into()),
            reason: "user".into(),
        },
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                text: "hello".into(),
                message_id: Some("m1".into()),
                subagent_id: None,
            },
            turn_id: Some("turn-1".into()),
            seq: 1,
            timestamp: 1_000,
        },
        AgentStreamEvent::Timeline {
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
            turn_id: Some("turn-1".into()),
            seq: 2,
            timestamp: 2_000,
        },
        AgentStreamEvent::UsageUpdated {
            usage: AgentUsage::default(),
        },
        AgentStreamEvent::ModeChanged {
            current_mode_id: "code".into(),
            available_modes: vec![AgentMode {
                mode_id: "code".into(),
                name: None,
            }],
        },
        AgentStreamEvent::ModelChanged {
            model_id: "gpt-5".into(),
        },
        AgentStreamEvent::EffortChanged {
            effort: Some("high".into()),
        },
        AgentStreamEvent::SessionTitleUpdated {
            title: "title".into(),
        },
        AgentStreamEvent::AvailableCommandsUpdated {
            commands: vec![AgentSlashCommand {
                name: "help".into(),
                description: None,
                input_hint: None,
                source: AgentSlashCommandSource::BuiltIn,
            }],
        },
    ];

    for event in ignored {
        assert_eq!(extract_control_event(&event), None);
    }
}

#[test]
fn route_stream_broadcast_targets_main_for_stream_and_control_and_broadcasts_list_changed() {
    let stream_env = wrap_stream(AgentStreamEvent::TurnFailed {
        turn_id: Some("turn-9".into()),
        error: "timeout".into(),
        code: Some("TIMEOUT".into()),
    });

    let mut stream_calls = Vec::new();
    let mut control_calls = Vec::<(String, String, AgentSessionControlEventEnvelope)>::new();
    let mut list_calls = Vec::new();

    route_stream_broadcast_with(
        &stream_env,
        true,
        |target, name, env| stream_calls.push((target.to_string(), name.to_string(), env.seq)),
        |target, name, env| control_calls.push((target.to_string(), name.to_string(), env.clone())),
        |name| list_calls.push(name.to_string()),
    );

    assert_eq!(
        stream_calls,
        vec![(
            "main".to_string(),
            AGENT_SESSION_STREAM_EVENT.to_string(),
            9
        )]
    );
    assert_eq!(
        control_calls,
        vec![(
            "main".to_string(),
            AGENT_SESSION_CONTROL_EVENT.to_string(),
            AgentSessionControlEventEnvelope {
                project_id: 7,
                session_id: 42,
                seq: 9,
                epoch: "epoch-42".into(),
                event: AgentSessionControlEvent::TurnFailed {
                    turn_id: Some("turn-9".into()),
                    error: "timeout".into(),
                },
            },
        )]
    );
    assert_eq!(
        list_calls,
        vec![AGENT_SESSION_LIST_CHANGED_EVENT.to_string()]
    );
}

#[test]
fn route_stream_broadcast_skips_control_for_timeline_and_skips_list_when_false() {
    let stream_env = wrap_stream(AgentStreamEvent::Timeline {
        item: AgentTimelineItem::AssistantMessage {
            text: "streaming chunk".into(),
            message_id: Some("m2".into()),
            subagent_id: None,
        },
        turn_id: Some("turn-10".into()),
        seq: 10,
        timestamp: 10_000,
    });

    let mut stream_targets = Vec::new();
    let mut control_count = 0usize;
    let mut list_count = 0usize;

    route_stream_broadcast_with(
        &stream_env,
        false,
        |target, name, _| stream_targets.push((target.to_string(), name.to_string())),
        |_, _, _| control_count += 1,
        |_| list_count += 1,
    );

    assert_eq!(
        stream_targets,
        vec![("main".to_string(), AGENT_SESSION_STREAM_EVENT.to_string())]
    );
    assert_eq!(control_count, 0);
    assert_eq!(list_count, 0);
}

#[test]
fn control_event_envelope_serializes_with_camel_case_fields_and_snake_case_tags() {
    let env = AgentSessionControlEventEnvelope {
        project_id: 1,
        session_id: 2,
        seq: 3,
        epoch: "epoch-99".into(),
        event: AgentSessionControlEvent::PermissionResolved {
            request_id: "req-77".into(),
        },
    };
    let json = serde_json::to_value(&env).expect("serialize control envelope");
    assert_eq!(
        json,
        serde_json::json!({
            "projectId": 1,
            "sessionId": 2,
            "seq": 3,
            "epoch": "epoch-99",
            "event": {
                "type": "permission_resolved",
                "requestId": "req-77"
            }
        })
    );
}

#[test]
fn route_stream_broadcast_emits_permission_and_turn_completed_to_main() {
    let cases = vec![
        AgentStreamEvent::PermissionRequested {
            request: sample_permission_request(),
        },
        AgentStreamEvent::PermissionResolved {
            request_id: "req-1".into(),
            resolution: "denied".into(),
        },
        AgentStreamEvent::TurnCompleted {
            turn_id: Some("turn-done".into()),
            usage: Some(AgentUsage::default()),
            stop_reason: Some("end_turn".into()),
            subtype: Some("success".into()),
        },
    ];

    for event in cases {
        let mut captured_target = String::new();
        let mut captured_event = String::new();
        route_stream_broadcast_with(
            &wrap_stream(event),
            false,
            |_, _, _| {},
            |target, name, _| {
                captured_target = target.to_string();
                captured_event = name.to_string();
            },
            |_| {},
        );
        assert_eq!(captured_target, "main");
        assert_eq!(captured_event, AGENT_SESSION_CONTROL_EVENT);
    }
}

#[test]
fn app_setup_terminal_output_targets_main_window() {
    use crate::commands::app_setup::{emit_terminal_output_with, TerminalOutputEventPayload};

    let mut captured = None;
    emit_terminal_output_with(
        TerminalOutputEventPayload {
            project_id: 3,
            session_id: 8,
            sequence: 12,
            data: "aGVsbG8=".into(),
        },
        |target, event_name, payload| {
            captured = Some((
                target.to_string(),
                event_name.to_string(),
                payload.project_id,
                payload.session_id,
                payload.sequence,
                payload.data,
            ));
        },
    );

    assert_eq!(
        captured,
        Some((
            "main".to_string(),
            "agent-session-terminal-output".to_string(),
            3,
            8,
            12,
            "aGVsbG8=".to_string(),
        ))
    );
}
