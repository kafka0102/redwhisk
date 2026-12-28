use std::fs;
use std::path::Path;

use super::lifecycle::read_timeline_for_session;
use super::read_timeline_item_at_log_offset;
use crate::types::agent_session::{
    AgentSessionAttention, AgentSessionRecord, AgentSessionStatus, WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, SubagentRosterStatus,
    ToolCallDetail, ToolCallStatus,
};

fn sample_session(log_path: &Path, status: AgentSessionStatus) -> AgentSessionRecord {
    AgentSessionRecord {
        id: 7,
        number: 0,
        project_id: 1,
        issue_id: Some(16),
        title: Some("test".to_string()),
        agent_profile_id: 0,
        workflow_skill_name: None,
        provider_session_id: Some("thr_parent".to_string()),
        status,
        attention: AgentSessionAttention::None,
        working_dir: "/tmp/redwhisk".to_string(),
        command_snapshot: String::new(),
        prompt_snapshot: String::new(),
        display_mode: "json".to_string(),
        workspace_mode: WorkspaceMode::CurrentBranch,
        target_branch: None,
        workspace_branch: None,
        workspace_path: None,
        origin_branch: None,
        worktree_owner: WorktreeOwner::External,
        worktree_root_path: None,
        worktree_setup_command: None,
        log_path: log_path.to_string_lossy().to_string(),
        runtime_log_path: None,
        latest_output: None,
        last_active_at: 1,
        started_at: 1,
        closed_at: Some(2),
        session_kind: crate::types::agent_session::AgentSessionKind::SingleExecution,
        parent_session_id: None,
        workflow_run_node_id: None,
    }
}

fn write_65_tools_plus_subagent(path: &Path) {
    fs::create_dir_all(path.parent().expect("parent")).expect("create dir");
    let mut lines = Vec::new();
    for idx in 0..65 {
        lines.push(
            serde_json::to_string(&timeline_env(
                idx as u64 + 1,
                AgentTimelineItem::ToolCall {
                    call_id: format!("call-{idx}"),
                    name: "shell".to_string(),
                    detail: ToolCallDetail::Shell {
                        command: format!("echo {idx}"),
                        output: Some(format!("out-{idx}")),
                        exit_code: Some(0),
                    },
                    status: ToolCallStatus::Completed,
                    error: None,
                    subagent_id: None,
                },
            ))
            .expect("serialize"),
        );
    }
    lines.push(
        serde_json::to_string(&timeline_env(
            66,
            AgentTimelineItem::ToolCall {
                call_id: "sub-call-1".to_string(),
                name: "shell".to_string(),
                detail: ToolCallDetail::Shell {
                    command: "cat big.txt".to_string(),
                    output: Some("HUGE-SUBAGENT-PAYLOAD".to_string()),
                    exit_code: Some(0),
                },
                status: ToolCallStatus::Completed,
                error: None,
                subagent_id: Some("sub-1".to_string()),
            },
        ))
        .expect("serialize"),
    );
    fs::write(path, lines.join("\n") + "\n").expect("write log");
}

#[test]
fn archive_path_replays_over_50_tool_calls_without_window_truncation_and_allows_offset_lookup() {
    let dir = tempfile::tempdir().expect("temp dir");
    let archive_path = dir
        .path()
        .join("session-logs/archive/project-1/archive-project-1-issue-16-session-10.jsonl");
    write_65_tools_plus_subagent(&archive_path);

    let session = sample_session(&archive_path, AgentSessionStatus::Closed);
    let result = read_timeline_for_session(&session, None, None).expect("read archive timeline");
    let tool_ids: Vec<&str> = result
        .items
        .iter()
        .filter_map(|entry| match &entry.item {
            AgentTimelineItem::ToolCall { call_id, .. } => Some(call_id.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(tool_ids.len(), 50);
    assert_eq!(tool_ids.first().copied(), Some("call-16"));
    assert_eq!(tool_ids.last().copied(), Some("sub-call-1"));
    assert!(result.has_earlier);

    let sub_entry = result.items.last().expect("subagent entry present");
    assert!(matches!(
        &sub_entry.item,
        AgentTimelineItem::ToolCall {
            detail: ToolCallDetail::Shell { output: None, .. },
            ..
        }
    ));
    let sub_offset = sub_entry.log_offset.expect("subagent log_offset");
    let expanded = read_timeline_item_at_log_offset(&session.log_path, sub_offset)
        .expect("lazy expand at offset");
    assert!(matches!(
        expanded,
        AgentTimelineItem::ToolCall {
            detail: ToolCallDetail::Shell {
                output: Some(ref out),
                ..
            },
            ..
        } if out == "HUGE-SUBAGENT-PAYLOAD"
    ));

    let cursor = result.items[47].log_offset.expect("cursor offset");
    let since_res = read_timeline_for_session(&session, None, Some(cursor)).expect("since");
    assert_eq!(since_res.items.len(), 2);
    assert!(
        matches!(&since_res.items[0].item, AgentTimelineItem::ToolCall { call_id, .. } if call_id == "call-64")
    );

    let early_cursor = result.items[0].log_offset.expect("early cursor offset");
    let early_res = read_timeline_for_session(&session, None, Some(early_cursor)).expect("early");
    let early_main_ids: Vec<&str> = early_res
        .items
        .iter()
        .filter_map(|entry| match &entry.item {
            AgentTimelineItem::ToolCall {
                call_id,
                subagent_id: None,
                ..
            } => Some(call_id.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(early_main_ids.len(), 48);
    assert_eq!(early_main_ids.first().copied(), Some("call-17"));
    assert_eq!(early_main_ids.last().copied(), Some("call-64"));
}

#[test]
fn runtime_path_still_applies_50_tool_call_window_when_since_offset_none() {
    let dir = tempfile::tempdir().expect("temp dir");
    let runtime_path = dir.path().join("session-logs/runtime/project-1/run.jsonl");
    write_65_tools_plus_subagent(&runtime_path);

    let session = sample_session(&runtime_path, AgentSessionStatus::Stopped);
    let result = read_timeline_for_session(&session, None, None).expect("read runtime timeline");
    let main_tool_ids: Vec<&str> = result
        .items
        .iter()
        .filter_map(|entry| match &entry.item {
            AgentTimelineItem::ToolCall {
                call_id,
                subagent_id: None,
                ..
            } => Some(call_id.as_str()),
            _ => None,
        })
        .collect();
    // Under All scope, the 50-tool-call budget counts sub-call-1 together with 49 main calls.
    assert_eq!(main_tool_ids.len(), 49);
    assert_eq!(main_tool_ids.first().copied(), Some("call-16"));
    assert_eq!(main_tool_ids.last().copied(), Some("call-64"));
}

#[test]
fn archive_replay_does_not_mutate_archive_file_when_running_subagent_exists() {
    let dir = tempfile::tempdir().expect("temp dir");
    let archive_path = dir
        .path()
        .join("session-logs/archive/project-1/archive-project-1-issue-16-session-11.jsonl");
    fs::create_dir_all(archive_path.parent().expect("parent")).expect("create dir");
    let lines = [
        roster_line(1, "thr_parent", SubagentRosterStatus::Running),
        roster_line(2, "sub-done", SubagentRosterStatus::Running),
        roster_line(3, "sub-done", SubagentRosterStatus::Ended),
        roster_line(4, "sub-orphan", SubagentRosterStatus::Running),
    ];
    fs::write(&archive_path, lines.join("\n") + "\n").expect("write archive");
    let before_bytes = fs::read(&archive_path).expect("read before");

    let session = sample_session(&archive_path, AgentSessionStatus::Closed);
    let result = read_timeline_for_session(&session, None, None).expect("read archive");
    let after_bytes = fs::read(&archive_path).expect("read after");
    assert_eq!(before_bytes, after_bytes);
    assert!(roster_statuses_for(&result.items, "thr_parent").is_empty());
    assert_eq!(
        roster_statuses_for(&result.items, "sub-done"),
        vec![SubagentRosterStatus::Running, SubagentRosterStatus::Ended]
    );
    assert_eq!(
        roster_statuses_for(&result.items, "sub-orphan"),
        vec![SubagentRosterStatus::Running, SubagentRosterStatus::Ended]
    );
}

#[test]
fn archive_replay_keeps_running_subagent_when_session_is_running() {
    let dir = tempfile::tempdir().expect("temp dir");
    let archive_path = dir
        .path()
        .join("session-logs/archive/project-1/archive-project-1-issue-16-session-11-running.jsonl");
    fs::create_dir_all(archive_path.parent().expect("parent")).expect("create dir");
    let lines = [
        roster_line(1, "thr_parent", SubagentRosterStatus::Running),
        roster_line(2, "sub-orphan", SubagentRosterStatus::Running),
    ];
    fs::write(&archive_path, lines.join("\n") + "\n").expect("write archive");
    let before_bytes = fs::read(&archive_path).expect("read before");

    let session = sample_session(&archive_path, AgentSessionStatus::Running);
    let result = read_timeline_for_session(&session, None, None).expect("read running archive");
    let after_bytes = fs::read(&archive_path).expect("read after");
    assert_eq!(before_bytes, after_bytes);
    assert!(roster_statuses_for(&result.items, "thr_parent").is_empty());
    // Archive logs always close orphan running subagents in memory without mutating the file.
    assert_eq!(
        roster_statuses_for(&result.items, "sub-orphan"),
        vec![SubagentRosterStatus::Running, SubagentRosterStatus::Ended]
    );
}

#[test]
fn archive_replay_skips_corrupt_first_and_middle_lines_and_falls_back_on_plain_text() {
    let dir = tempfile::tempdir().expect("temp dir");
    let archive_path = dir
        .path()
        .join("session-logs/archive/project-1/archive-project-1-issue-16-session-12.jsonl");
    fs::create_dir_all(archive_path.parent().expect("parent")).expect("create dir");

    let user_line = serde_json::to_string(&timeline_env(
        1,
        AgentTimelineItem::UserMessage {
            text: "valid question".to_string(),
            message_id: Some("u1".to_string()),
            attachments: Vec::new(),
        },
    ))
    .expect("serialize");
    let assistant_line = serde_json::to_string(&timeline_env(
        2,
        AgentTimelineItem::AssistantMessage {
            text: "valid answer".into(),
            message_id: Some("a1".to_string()),
            subagent_id: None,
        },
    ))
    .expect("serialize");

    let mut raw = Vec::new();
    raw.extend_from_slice(b"broken-first-line\n");
    raw.extend_from_slice(b"{\"bad\":\xff}\n");
    raw.extend_from_slice(user_line.as_bytes());
    raw.push(b'\n');
    raw.extend_from_slice(b"{corrupt middle json\n");
    raw.extend_from_slice(assistant_line.as_bytes());
    raw.push(b'\n');
    fs::write(&archive_path, raw).expect("write archive");

    let session = sample_session(&archive_path, AgentSessionStatus::Closed);
    let result = read_timeline_for_session(&session, None, None).expect("replay mixed archive");
    assert_eq!(result.items.len(), 2);
    assert!(matches!(
        &result.items[0].item,
        AgentTimelineItem::UserMessage { text, .. } if text == "valid question"
    ));
    assert!(matches!(
        &result.items[1].item,
        AgentTimelineItem::AssistantMessage { text, .. } if text == "valid answer"
    ));

    let plain_path = dir
        .path()
        .join("session-logs/archive/project-1/plain-fallback.log");
    fs::write(&plain_path, "plain log line 1\nplain log line 2\n").expect("write plain");
    let plain_session = sample_session(&plain_path, AgentSessionStatus::Closed);
    let plain_result = read_timeline_for_session(&plain_session, None, None).expect("fallback");
    assert_eq!(plain_result.items.len(), 1);
    assert!(matches!(
        &plain_result.items[0].item,
        AgentTimelineItem::AssistantMessage {
            text,
            message_id: Some(id),
            ..
        } if id == "session-log" && text.contains("plain log line 1")
    ));
}

#[test]
fn legacy_three_type_plain_archive_log_replays_losslessly() {
    let dir = tempfile::tempdir().expect("temp dir");
    let legacy_path = dir
        .path()
        .join("session-logs/archive/project-1/archive-project-1-issue-5-session-1.log");
    fs::create_dir_all(legacy_path.parent().expect("parent")).expect("create dir");
    let legacy_items = [
        AgentTimelineItem::UserMessage {
            text: "legacy question".to_string(),
            message_id: Some("u-legacy".to_string()),
            attachments: Vec::new(),
        },
        AgentTimelineItem::AssistantMessage {
            text: "legacy answer".into(),
            message_id: Some("a-legacy".to_string()),
            subagent_id: None,
        },
        AgentTimelineItem::Error {
            message: "legacy warning".to_string(),
        },
    ];
    let body = legacy_items
        .iter()
        .enumerate()
        .map(|(idx, item)| {
            serde_json::to_string(&AgentStreamEventEnvelope {
                project_id: 1,
                session_id: 7,
                seq: idx as u64 + 1,
                epoch: "archive".to_string(),
                event: AgentStreamEvent::Timeline {
                    item: item.clone(),
                    turn_id: None,
                    seq: idx as u64 + 1,
                    timestamp: 0,
                },
                log_offset: None,
            })
            .expect("serialize")
        })
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&legacy_path, format!("{body}\n")).expect("write legacy archive");

    let session = sample_session(&legacy_path, AgentSessionStatus::Closed);
    let result = read_timeline_for_session(&session, None, None).expect("replay legacy archive");
    assert!(result.pending_permissions.is_empty());
    assert_eq!(result.items.len(), 3);
    assert_eq!(result.items[0].item, legacy_items[0]);
    assert_eq!(result.items[1].item, legacy_items[1]);
    assert_eq!(result.items[2].item, legacy_items[2]);
}

fn roster_line(seq: u64, subagent_id: &str, status: SubagentRosterStatus) -> String {
    serde_json::to_string(&timeline_env(
        seq,
        AgentTimelineItem::SubagentRoster {
            subagent_id: subagent_id.to_string(),
            status,
        },
    ))
    .expect("serialize")
}

fn roster_statuses_for(
    items: &[crate::types::agent_session::TimelineHistoryItem],
    target_id: &str,
) -> Vec<SubagentRosterStatus> {
    items
        .iter()
        .filter_map(|entry| match &entry.item {
            AgentTimelineItem::SubagentRoster {
                subagent_id,
                status,
            } if subagent_id == target_id => Some(*status),
            _ => None,
        })
        .collect()
}

fn timeline_env(seq: u64, item: AgentTimelineItem) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 7,
        seq,
        epoch: "e".to_string(),
        event: AgentStreamEvent::Timeline {
            item,
            turn_id: Some("t1".to_string()),
            seq,
            timestamp: seq as i64,
        },
        log_offset: None,
    }
}
