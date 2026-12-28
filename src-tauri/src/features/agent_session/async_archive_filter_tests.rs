use std::fs;
use std::path::Path;

use crate::types::agent_profile::AgentType;
use crate::types::agent_session_stream::{
    AgentMode, AgentPermissionAction, AgentPermissionRequest, AgentStreamEvent, AgentTimelineItem,
    AgentUsage, CompactionStatus, PermissionBehavior, PermissionKind, SubagentRosterStatus,
    TodoItem, ToolCallDetail, ToolCallStatus,
};
use crate::types::agent_slash_command::AgentSlashCommand;

use super::async_archive_tests::{
    assert_has_chunk_index, env, read_archived_envelopes, timeline_env, write_envelopes,
};
use super::codex_tui_archive::TuiSessionLogSource;
use super::log_path::build_issue_session_archive;
use super::session_log_archive::build_lossless_json_archive;
use super::session_log_archive_filter::should_retain_archive_event;
use super::session_log_line::SESSION_LOG_LINE_MAX_BYTES;

fn sample_perm() -> AgentPermissionRequest {
    AgentPermissionRequest {
        id: "perm-1".to_string(),
        turn_id: Some("t1".to_string()),
        kind: PermissionKind::Tool,
        title: Some("Approve".to_string()),
        description: None,
        actions: vec![AgentPermissionAction {
            id: "allow".to_string(),
            label: "Allow".to_string(),
            behavior: PermissionBehavior::Allow,
        }],
    }
}

#[test]
fn should_retain_archive_event_drops_noise_and_keeps_display_and_control_events() {
    let dropped = vec![
        AgentStreamEvent::UsageUpdated {
            usage: AgentUsage::default(),
        },
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Reasoning {
                text: "think".into(),
                duration_ms: Some(10),
                subagent_id: None,
            },
            turn_id: Some("t1".to_string()),
            seq: 1,
            timestamp: 1,
        },
        AgentStreamEvent::PermissionRequested {
            request: sample_perm(),
        },
        AgentStreamEvent::PermissionResolved {
            request_id: "perm-1".to_string(),
            resolution: "allow".to_string(),
        },
        AgentStreamEvent::TimelineDelta(crate::types::agent_session_delta::AgentTimelineDelta {
            kind: crate::types::agent_session_delta::AgentTimelineDeltaKind::AssistantMessage,
            message_id: Some("m1".to_string()),
            subagent_id: None,
            delta: "d".to_string(),
            base_utf16_len: 0,
            duration_ms: None,
        }),
        AgentStreamEvent::ModeChanged {
            current_mode_id: "code".to_string(),
            available_modes: vec![AgentMode {
                mode_id: "code".to_string(),
                name: None,
            }],
        },
        AgentStreamEvent::SessionTitleUpdated {
            title: "title".to_string(),
        },
        AgentStreamEvent::AvailableCommandsUpdated {
            commands: vec![AgentSlashCommand {
                name: "/help".to_string(),
                description: Some("help".to_string()),
                input_hint: None,
                source: crate::types::agent_slash_command::AgentSlashCommandSource::BuiltIn,
            }],
        },
    ];
    for event in dropped {
        assert!(
            !should_retain_archive_event(&event),
            "expected event to be dropped: {event:?}"
        );
    }

    let kept = vec![
        AgentStreamEvent::ThreadStarted {
            thread_id: "thr-1".to_string(),
        },
        AgentStreamEvent::ModelChanged {
            model_id: "gpt-5".to_string(),
        },
        AgentStreamEvent::EffortChanged {
            effort: Some("high".to_string()),
        },
        AgentStreamEvent::TurnStarted {
            turn_id: Some("t1".to_string()),
        },
        AgentStreamEvent::TurnCompleted {
            turn_id: Some("t1".to_string()),
            usage: None,
            stop_reason: Some("end_turn".to_string()),
            subtype: None,
        },
        AgentStreamEvent::TurnFailed {
            turn_id: Some("t1".to_string()),
            error: "boom".to_string(),
            code: None,
        },
        AgentStreamEvent::TurnCanceled {
            turn_id: Some("t1".to_string()),
            reason: "cancel".to_string(),
        },
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::UserMessage {
                text: "u".to_string(),
                message_id: None,
                attachments: Vec::new(),
            },
            turn_id: None,
            seq: 1,
            timestamp: 1,
        },
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                text: "a".into(),
                message_id: None,
                subagent_id: None,
            },
            turn_id: None,
            seq: 2,
            timestamp: 2,
        },
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id: "c1".to_string(),
                name: "shell".to_string(),
                detail: ToolCallDetail::Shell {
                    command: "pwd".to_string(),
                    output: None,
                    exit_code: Some(0),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
            turn_id: None,
            seq: 3,
            timestamp: 3,
        },
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Error {
                message: "err".to_string(),
            },
            turn_id: None,
            seq: 4,
            timestamp: 4,
        },
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Todo {
                items: vec![TodoItem {
                    text: "todo".to_string(),
                    completed: false,
                }],
            },
            turn_id: None,
            seq: 5,
            timestamp: 5,
        },
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::Compaction {
                status: CompactionStatus::Completed,
                subagent_id: None,
            },
            turn_id: None,
            seq: 6,
            timestamp: 6,
        },
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::SubagentRoster {
                subagent_id: "sub-1".to_string(),
                status: SubagentRosterStatus::Running,
            },
            turn_id: None,
            seq: 7,
            timestamp: 7,
        },
    ];
    for event in kept {
        assert!(
            should_retain_archive_event(&event),
            "expected event to be retained: {event:?}"
        );
    }
}

#[test]
fn build_lossless_json_archive_filters_noise_coalesces_across_usage_and_writes_chunk_index() {
    let dir = tempfile::tempdir().expect("temp dir");
    let runtime = dir.path().join("runtime.jsonl");
    let huge = format!("HEAD-{}-TAIL", "x".repeat(90 * 1024));
    let events = vec![
        timeline_env(
            30,
            1,
            AgentTimelineItem::AssistantMessage {
                text: "draft-1".into(),
                message_id: Some("m1".to_string()),
                subagent_id: None,
            },
        ),
        env(
            30,
            2,
            AgentStreamEvent::UsageUpdated {
                usage: AgentUsage {
                    input_tokens: Some(12),
                    ..AgentUsage::default()
                },
            },
        ),
        timeline_env(
            30,
            3,
            AgentTimelineItem::Reasoning {
                text: "drop-me".into(),
                duration_ms: None,
                subagent_id: None,
            },
        ),
        timeline_env(
            30,
            4,
            AgentTimelineItem::AssistantMessage {
                text: "draft-final".into(),
                message_id: Some("m1".to_string()),
                subagent_id: None,
            },
        ),
        timeline_env(
            30,
            5,
            AgentTimelineItem::ToolCall {
                call_id: "c1".to_string(),
                name: "shell".to_string(),
                detail: ToolCallDetail::Shell {
                    command: "cat huge".to_string(),
                    output: Some(huge),
                    exit_code: Some(0),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: None,
            },
        ),
        timeline_env(
            30,
            6,
            AgentTimelineItem::SubagentRoster {
                subagent_id: "sub-open".to_string(),
                status: SubagentRosterStatus::Running,
            },
        ),
    ];
    write_envelopes(&runtime, &events);

    let archive = build_issue_session_archive(
        dir.path(),
        1,
        16,
        1,
        30,
        runtime.to_string_lossy().as_ref(),
        "json",
        TuiSessionLogSource::new(Some(&AgentType::Codex), None, None::<&Path>),
    )
    .expect("build archive");
    let archive_path = Path::new(&archive.archive_path);
    assert_has_chunk_index(archive_path);

    let parsed = read_archived_envelopes(archive_path);
    assert!(
        !parsed
            .iter()
            .any(|e| matches!(&e.event, AgentStreamEvent::UsageUpdated { .. })),
        "usage_updated must be stripped"
    );
    assert!(
        !parsed.iter().any(|e| matches!(
            &e.event,
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::Reasoning { .. },
                ..
            }
        )),
        "reasoning must be stripped"
    );
    let assistants: Vec<&str> = parsed
        .iter()
        .filter_map(|e| match &e.event {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage { text, .. },
                ..
            } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(assistants, vec!["draft-final"]);

    let output = parsed.iter().find_map(|e| match &e.event {
        AgentStreamEvent::Timeline {
            item:
                AgentTimelineItem::ToolCall {
                    detail: ToolCallDetail::Shell { output, .. },
                    ..
                },
            ..
        } => output.as_deref(),
        _ => None,
    });
    let output = output.expect("tool output retained");
    assert!(output.len() <= 64 * 1024 && output.starts_with("HEAD-") && output.ends_with("-TAIL"));
    assert!(matches!(
        parsed.last().map(|e| &e.event),
        Some(AgentStreamEvent::Timeline {
            item: AgentTimelineItem::SubagentRoster {
                subagent_id,
                status: SubagentRosterStatus::Ended,
            },
            ..
        }) if subagent_id == "sub-open"
    ));
}

#[test]
fn build_lossless_json_archive_skips_line_over_32_mib_without_failing() {
    let dir = tempfile::tempdir().expect("temp dir");
    let runtime = dir.path().join("oversize.jsonl");
    let before = serde_json::to_string(&timeline_env(
        7,
        1,
        AgentTimelineItem::UserMessage {
            text: "before-giant".to_string(),
            message_id: Some("u1".to_string()),
            attachments: Vec::new(),
        },
    ))
    .expect("ser before");
    let after = serde_json::to_string(&timeline_env(
        7,
        3,
        AgentTimelineItem::AssistantMessage {
            text: "after-giant".into(),
            message_id: Some("a1".to_string()),
            subagent_id: None,
        },
    ))
    .expect("ser after");

    {
        use std::io::Write;
        let mut f = fs::File::create(&runtime).expect("create runtime");
        writeln!(f, "{before}").expect("write before");
        let giant_chunk = vec![b'a'; 64 * 1024];
        let mut remaining = SESSION_LOG_LINE_MAX_BYTES + 128;
        while remaining > 0 {
            let step = remaining.min(giant_chunk.len());
            f.write_all(&giant_chunk[..step]).expect("write giant");
            remaining -= step;
        }
        f.write_all(b"\n").expect("write giant newline");
        writeln!(f, "{after}").expect("write after");
    }

    let target = dir.path().join("out.jsonl.gz");
    let archive = build_lossless_json_archive(
        target.to_string_lossy().to_string(),
        1,
        7,
        "json",
        runtime.to_string_lossy().as_ref(),
        None,
    )
    .expect("oversize line must be skipped, not fail");
    assert_has_chunk_index(&target);
    assert_eq!(archive.latest_output.as_deref(), Some("after-giant"));

    let parsed = read_archived_envelopes(&target);
    assert_eq!(parsed.len(), 2);
}
