use std::fs;
use std::path::Path;

use crate::features::agent_session::timeline_filter::{
    extract_subagent_latest_summary, line_is_reasoning, line_is_usage_updated, line_subagent_id,
    reasoning_policy, validate_timeline_input, ReasoningPolicy, TimelineQueryOptions,
    RUNTIME_COMPACT_MAX_REASONING_BYTES, RUNTIME_COMPACT_MAX_REASONING_COUNT,
    RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES,
};
use crate::features::agent_session::timeline_window_replay::{
    read_timeline_window, TimelineWindowMode,
};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, AgentUsage, SearchMode,
    SubagentRosterStatus, ToolCallDetail, ToolCallStatus,
};
use crate::types::agent_session_timeline::{ReadAgentTimelineInput, TimelineViewScope};
use crate::types::errors::CommandErrorCode;

pub(super) fn msg(seq: u64, id: &str, text: &str, sub: Option<&str>) -> AgentStreamEventEnvelope {
    tl(
        seq,
        seq as i64 * 10,
        AgentTimelineItem::AssistantMessage {
            text: text.to_string().into(),
            message_id: Some(id.to_string()),
            subagent_id: sub.map(str::to_string),
        },
    )
}

fn reasoning(seq: u64, text: &str, sub: Option<&str>) -> AgentStreamEventEnvelope {
    tl(
        seq,
        seq as i64 * 10,
        AgentTimelineItem::Reasoning {
            text: text.to_string().into(),
            duration_ms: Some(10),
            subagent_id: sub.map(str::to_string),
        },
    )
}

fn usage(seq: u64) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::UsageUpdated {
            usage: AgentUsage::default(),
        },
    )
}

pub(super) fn shell_tool(
    seq: u64,
    id: &str,
    cmd: &str,
    out: &str,
    sub: Option<&str>,
) -> AgentStreamEventEnvelope {
    tl(
        seq,
        seq as i64 * 10,
        AgentTimelineItem::ToolCall {
            call_id: id.to_string(),
            name: "shell".to_string(),
            detail: ToolCallDetail::Shell {
                command: cmd.to_string(),
                output: Some(out.to_string()),
                exit_code: Some(0),
            },
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: sub.map(str::to_string),
        },
    )
}

pub(super) fn roster(
    seq: u64,
    ts: i64,
    sub: &str,
    status: SubagentRosterStatus,
) -> AgentStreamEventEnvelope {
    tl(
        seq,
        ts,
        AgentTimelineItem::SubagentRoster {
            subagent_id: sub.to_string(),
            status,
        },
    )
}

pub(super) fn model(seq: u64, id: &str) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::ModelChanged {
            model_id: id.to_string(),
        },
    )
}

pub(super) fn write_events(path: &Path, events: &[AgentStreamEventEnvelope]) -> Vec<u64> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("mkdir");
    }
    let mut body = String::new();
    let mut offsets = Vec::with_capacity(events.len());
    for e in events {
        offsets.push(body.len() as u64);
        body.push_str(&serde_json::to_string(e).expect("json"));
        body.push('\n');
    }
    fs::write(path, body).expect("write");
    offsets
}

pub(super) fn msg_ids(items: &[crate::types::agent_session::TimelineHistoryItem]) -> Vec<&str> {
    items
        .iter()
        .filter_map(|e| match &e.item {
            AgentTimelineItem::AssistantMessage {
                message_id: Some(id),
                ..
            } => Some(id.as_str()),
            _ => None,
        })
        .collect()
}

fn env(seq: u64, event: AgentStreamEvent) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 644,
        seq,
        epoch: "e-644".to_string(),
        event,
        log_offset: None,
    }
}

fn tl(seq: u64, ts: i64, item: AgentTimelineItem) -> AgentStreamEventEnvelope {
    env(
        seq,
        AgentStreamEvent::Timeline {
            item,
            turn_id: Some("turn-1".to_string()),
            seq,
            timestamp: ts,
        },
    )
}

#[test]
fn dto_serde_is_backward_compatible_and_validates_invalid_inputs() {
    let minimal: ReadAgentTimelineInput =
        serde_json::from_str(r#"{"projectId":1,"sessionId":2}"#).expect("compat deserialize");
    assert_eq!(minimal.after_log_offset, None);
    assert_eq!(minimal.view_scope, None);
    assert_eq!(minimal.subagent_id, None);
    assert_eq!(minimal.max_bytes, None);
    assert_eq!(minimal.max_items, None);
    assert_eq!(
        serde_json::to_string(&TimelineViewScope::All).unwrap(),
        r#""all""#
    );
    assert_eq!(
        serde_json::to_string(&TimelineViewScope::Main).unwrap(),
        r#""main""#
    );
    assert_eq!(
        serde_json::to_string(&TimelineViewScope::Subagent).unwrap(),
        r#""subagent""#
    );

    let missing_sub = ReadAgentTimelineInput {
        project_id: 1,
        session_id: 2,
        since_log_offset: None,
        before_log_offset: None,
        after_log_offset: None,
        view_scope: Some(TimelineViewScope::Subagent),
        subagent_id: Some("   ".to_string()),
        max_bytes: None,
        max_items: None,
    };
    let err = validate_timeline_input(&missing_sub).expect_err("blank subagent_id");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);

    let both_bounds = ReadAgentTimelineInput {
        before_log_offset: Some(10),
        after_log_offset: Some(20),
        view_scope: Some(TimelineViewScope::All),
        subagent_id: None,
        ..missing_sub
    };
    let err = validate_timeline_input(&both_bounds).expect_err("conflicting bounds");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
}

#[test]
fn byte_predicates_and_subagent_summary_extraction_avoid_false_positives() {
    let usage_line = serde_json::to_vec(&usage(1)).unwrap();
    let fake_usage = serde_json::to_vec(&msg(2, "m", r#"{"type":"usage_updated"}"#, None)).unwrap();
    assert!(line_is_usage_updated(&usage_line));
    assert!(!line_is_usage_updated(&fake_usage));

    let reason_line = serde_json::to_vec(&reasoning(3, "thinking", None)).unwrap();
    let fake_reason =
        serde_json::to_vec(&shell_tool(4, "c1", "ls", r#"{"type":"reasoning"}"#, None)).unwrap();
    assert!(line_is_reasoning(&reason_line));
    assert!(!line_is_reasoning(&fake_reason));

    let sub_line = serde_json::to_vec(&msg(5, "ms", "hi", Some("sub-1"))).unwrap();
    let escaped_sub = serde_json::to_vec(&msg(6, "me", r#"{"subagentId":"fake"}"#, None)).unwrap();
    assert_eq!(line_subagent_id(&sub_line), Some(b"sub-1".as_slice()));
    assert_eq!(line_subagent_id(&escaped_sub), None);

    let long_cmd = "中".repeat(150);
    let summary = extract_subagent_latest_summary(&AgentTimelineItem::ToolCall {
        call_id: "c".into(),
        name: "shell".into(),
        detail: ToolCallDetail::Shell {
            command: long_cmd,
            output: None,
            exit_code: None,
        },
        status: ToolCallStatus::Completed,
        error: None,
        subagent_id: Some("sub-1".into()),
    })
    .expect("shell summary");
    assert_eq!(summary.chars().count(), 120);
    assert_eq!(
        extract_subagent_latest_summary(&AgentTimelineItem::ToolCall {
            call_id: "r".into(),
            name: "read".into(),
            detail: ToolCallDetail::Read {
                path: "src/lib.rs".into(),
                content: None,
            },
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: Some("sub-1".into()),
        })
        .as_deref(),
        Some("src/lib.rs")
    );
    assert_eq!(
        extract_subagent_latest_summary(&AgentTimelineItem::ToolCall {
            call_id: "s".into(),
            name: "search".into(),
            detail: ToolCallDetail::Search {
                query: "needle".into(),
                mode: SearchMode::Content,
                matches: vec![],
            },
            status: ToolCallStatus::Completed,
            error: None,
            subagent_id: Some("sub-1".into()),
        })
        .as_deref(),
        Some("needle")
    );
    assert_eq!(
        extract_subagent_latest_summary(&AgentTimelineItem::AssistantMessage {
            text: "\nfirst line\nsecond line".into(),
            message_id: Some("m".into()),
            subagent_id: Some("sub-1".into()),
        })
        .as_deref(),
        Some("first line")
    );
}

#[test]
fn reasoning_policy_filters_archive_and_compacts_large_runtime_both_directions() {
    assert_eq!(reasoning_policy(true, 100), ReasoningPolicy::DropAll);
    assert_eq!(
        reasoning_policy(false, RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES - 1),
        ReasoningPolicy::KeepAll
    );
    assert_eq!(
        reasoning_policy(false, RUNTIME_REASONING_COMPACT_THRESHOLD_BYTES),
        ReasoningPolicy::CompactRecent {
            max_count: RUNTIME_COMPACT_MAX_REASONING_COUNT,
            max_bytes: RUNTIME_COMPACT_MAX_REASONING_BYTES,
        }
    );

    let dir = tempfile::tempdir().unwrap();
    let archive = dir.path().join("archive/project-1/a.jsonl");
    write_events(
        &archive,
        &[
            usage(1),
            reasoning(2, "secret", None),
            msg(3, "m1", "ok", None),
        ],
    );
    let (h, reset) = read_timeline_window(
        &archive,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        true,
        false,
    )
    .unwrap();
    assert!(!reset);
    assert!(h.reasoning_omitted);
    assert_eq!(msg_ids(&h.items), vec!["m1"]);
    assert!(h
        .items
        .iter()
        .all(|e| !matches!(e.item, AgentTimelineItem::Reasoning { .. })));

    let big_rt = dir.path().join("runtime/project-1/big.jsonl");
    let mut events = vec![msg(1, "pad", &"p".repeat(10 * 1024 * 1024), None)];
    let mut seq = 2u64;
    for i in 0..7 {
        events.push(reasoning(seq, &format!("r-{i}"), None));
        seq += 1;
        events.push(msg(seq, &format!("m-{i}"), &format!("t-{i}"), None));
        seq += 1;
    }
    let offs = write_events(&big_rt, &events);
    let (rt_open, _) = read_timeline_window(
        &big_rt,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert!(rt_open.reasoning_omitted);
    let r_count = rt_open
        .items
        .iter()
        .filter(|e| matches!(e.item, AgentTimelineItem::Reasoning { .. }))
        .count();
    assert_eq!(r_count, RUNTIME_COMPACT_MAX_REASONING_COUNT);

    let (rt_after, _) = read_timeline_window(
        &big_rt,
        TimelineWindowMode::After(offs[0]),
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert!(rt_after.reasoning_omitted);
    let r_after_count = rt_after
        .items
        .iter()
        .filter(|e| matches!(e.item, AgentTimelineItem::Reasoning { .. }))
        .count();
    assert_eq!(r_after_count, RUNTIME_COMPACT_MAX_REASONING_COUNT);
}

#[test]
fn view_scope_main_subagent_and_all_isolate_items_and_build_summaries() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("runtime/project-1/scope.jsonl");
    write_events(
        &p,
        &[
            roster(1, 100, "sub-a", SubagentRosterStatus::Running),
            msg(2, "main-1", "hello", None),
            shell_tool(3, "sa-1", "cargo test", "ok", Some("sub-a")),
            roster(4, 200, "sub-a", SubagentRosterStatus::Ended),
            msg(5, "sb-1", "sub-b note", Some("sub-b")),
            msg(6, "main-2", "done", None),
        ],
    );
    let main_opts = TimelineQueryOptions {
        view_scope: TimelineViewScope::Main,
        ..TimelineQueryOptions::default()
    };
    let (main_h, _) =
        read_timeline_window(&p, TimelineWindowMode::Open, &main_opts, false, true).unwrap();
    assert_eq!(msg_ids(&main_h.items), vec!["main-1", "main-2"]);
    assert_eq!(main_h.subagent_summaries.len(), 2);
    let sub_a = main_h
        .subagent_summaries
        .iter()
        .find(|s| s.subagent_id == "sub-a")
        .expect("sub-a summary");
    assert_eq!(sub_a.status, SubagentRosterStatus::Ended);
    assert_eq!(sub_a.latest_summary.as_deref(), Some("cargo test"));
    assert_eq!(sub_a.started_at_ms, Some(100));
    assert_eq!(sub_a.ended_at_ms, Some(200));
    assert!(sub_a.last_activity_order.is_some());

    let sub_opts = TimelineQueryOptions {
        view_scope: TimelineViewScope::Subagent,
        subagent_id: Some("sub-a".into()),
        ..TimelineQueryOptions::default()
    };
    let (sub_h, _) =
        read_timeline_window(&p, TimelineWindowMode::Open, &sub_opts, false, true).unwrap();
    assert_eq!(sub_h.items.len(), 1);
    assert!(matches!(
        &sub_h.items[0].item,
        AgentTimelineItem::ToolCall { call_id, subagent_id: Some(id), .. }
            if call_id == "sa-1" && id == "sub-a"
    ));

    let (all_h, _) = read_timeline_window(
        &p,
        TimelineWindowMode::Open,
        &TimelineQueryOptions::default(),
        false,
        true,
    )
    .unwrap();
    assert_eq!(all_h.items.len(), 6);
}
