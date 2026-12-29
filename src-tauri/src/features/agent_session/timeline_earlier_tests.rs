use std::fs;

use crate::features::agent_session::lifecycle::read_timeline_for_session_with_bounds;
use crate::features::agent_session::session_log_lookup::read_timeline_item_at_log_offset;
use crate::types::agent_session::{
    AgentSessionAttention, AgentSessionKind, AgentSessionRecord, AgentSessionStatus, WorkspaceMode,
    WorktreeOwner,
};
use crate::types::agent_session_stream::{
    AgentPermissionAction, AgentPermissionRequest, AgentStreamEvent, AgentStreamEventEnvelope,
    AgentTimelineItem, PermissionBehavior, PermissionKind, SubagentRosterStatus, ToolCallDetail,
    ToolCallStatus,
};

fn sample_session(log_path: &std::path::Path, status: AgentSessionStatus) -> AgentSessionRecord {
    AgentSessionRecord {
        id: 665,
        number: 665,
        project_id: 1,
        issue_id: Some(623),
        title: Some("earlier replay".to_string()),
        agent_profile_id: 1,
        workflow_skill_name: None,
        provider_session_id: Some("root-session".to_string()),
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
        closed_at: None,
        session_kind: AgentSessionKind::SingleExecution,
        parent_session_id: None,
        workflow_run_node_id: None,
    }
}

fn timeline_env(seq: u64, item: AgentTimelineItem) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 665,
        seq,
        epoch: "epoch-earlier".to_string(),
        event: AgentStreamEvent::Timeline {
            item,
            turn_id: Some("turn-1".to_string()),
            seq,
            timestamp: seq as i64,
        },
        log_offset: None,
    }
}

fn shell_tool(call_id: &str, status: ToolCallStatus, output: Option<&str>) -> AgentTimelineItem {
    AgentTimelineItem::ToolCall {
        call_id: call_id.to_string(),
        name: "shell".to_string(),
        detail: ToolCallDetail::Shell {
            command: format!("echo {call_id}"),
            output: output.map(str::to_string),
            exit_code: (status == ToolCallStatus::Completed).then_some(0),
        },
        status,
        error: None,
        subagent_id: None,
    }
}

fn write_events(path: &std::path::Path, events: &[AgentStreamEventEnvelope]) -> Vec<u64> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent");
    }
    let mut body = String::new();
    let mut offsets = Vec::with_capacity(events.len());
    for event in events {
        offsets.push(body.len() as u64);
        body.push_str(&serde_json::to_string(event).expect("serialize"));
        body.push('\n');
    }
    fs::write(path, body).expect("write log");
    offsets
}

#[test]
fn runtime_open_replay_pages_earlier_history_and_strips_tool_bodies() {
    let dir = tempfile::tempdir().expect("temp dir");
    let log_path = dir.path().join("session-logs/runtime/project-1/s665.jsonl");
    let mut seq = 1u64;
    let mut events = vec![
        AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 665,
            seq,
            epoch: "epoch-earlier".to_string(),
            event: AgentStreamEvent::ThreadStarted {
                thread_id: "root-session".to_string(),
            },
            log_offset: None,
        },
        timeline_env(
            {
                seq += 1;
                seq
            },
            AgentTimelineItem::UserMessage {
                text: "最初的用户消息".to_string(),
                message_id: Some("user-1".to_string()),
                attachments: Vec::new(),
            },
        ),
        timeline_env(
            {
                seq += 1;
                seq
            },
            AgentTimelineItem::AssistantMessage {
                text: "早期的助手规划".to_string().into(),
                message_id: Some("asst-early".to_string()),
                subagent_id: None,
            },
        ),
        AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 665,
            seq: {
                seq += 1;
                seq
            },
            epoch: "epoch-earlier".to_string(),
            event: AgentStreamEvent::PermissionRequested {
                request: AgentPermissionRequest {
                    id: "perm-old".to_string(),
                    turn_id: Some("turn-1".to_string()),
                    kind: PermissionKind::Tool,
                    title: Some("旧审批".to_string()),
                    description: None,
                    actions: vec![AgentPermissionAction {
                        id: "allow".to_string(),
                        label: "允许".to_string(),
                        behavior: PermissionBehavior::Allow,
                    }],
                },
            },
            log_offset: None,
        },
        timeline_env(
            {
                seq += 1;
                seq
            },
            AgentTimelineItem::SubagentRoster {
                subagent_id: "sub-old".to_string(),
                status: SubagentRosterStatus::Running,
            },
        ),
    ];

    let mut call_10_completed_idx = 0usize;
    let mut call_0_completed_idx = 0usize;
    for index in 0..310 {
        events.push(timeline_env(
            {
                seq += 1;
                seq
            },
            shell_tool(&format!("call-{index}"), ToolCallStatus::Running, None),
        ));
        let completed_idx = events.len();
        events.push(timeline_env(
            {
                seq += 1;
                seq
            },
            shell_tool(
                &format!("call-{index}"),
                ToolCallStatus::Completed,
                Some(&format!("output-{index}")),
            ),
        ));
        if index == 10 {
            call_10_completed_idx = completed_idx;
        }
        if index == 0 {
            call_0_completed_idx = completed_idx;
        }
    }
    let offsets = write_events(&log_path, &events);
    let session = sample_session(&log_path, AgentSessionStatus::Running);

    let first_page =
        read_timeline_for_session_with_bounds(&session, None, None, None).expect("first page");
    assert!(
        first_page.has_earlier,
        "首开超过 300 条预算时应标记 has_earlier"
    );
    assert_eq!(
        first_page.window_start_offset,
        Some(offsets[call_10_completed_idx])
    );

    let earlier_page =
        read_timeline_for_session_with_bounds(&session, None, None, first_page.window_start_offset)
            .expect("earlier page");
    assert!(!earlier_page.reset_required);
    assert!(!earlier_page.has_earlier);
    assert_eq!(earlier_page.window_start_offset, None);
    assert!(
        earlier_page.pending_permissions.is_empty(),
        "历史页不得回灌旧审批"
    );
    assert!(
        earlier_page
            .items
            .iter()
            .all(|entry| !matches!(entry.item, AgentTimelineItem::SubagentRoster { .. })),
        "历史页不得回灌旧花名册"
    );
    assert!(earlier_page.items.iter().any(|entry| matches!(
        &entry.item,
        AgentTimelineItem::UserMessage { text, .. } if text == "最初的用户消息"
    )));
    assert!(earlier_page.items.iter().any(|entry| matches!(
        &entry.item,
        AgentTimelineItem::AssistantMessage { text, .. } if text.as_str() == "早期的助手规划"
    )));

    let call_10_running = earlier_page
        .items
        .iter()
        .find(|entry| matches!(&entry.item, AgentTimelineItem::ToolCall { call_id, .. } if call_id == "call-10"))
        .expect("call-10 earlier running frame");
    assert!(matches!(
        &call_10_running.item,
        AgentTimelineItem::ToolCall {
            status: ToolCallStatus::Running,
            ..
        }
    ));

    let call_0_entry = earlier_page
        .items
        .iter()
        .find(|entry| matches!(&entry.item, AgentTimelineItem::ToolCall { call_id, .. } if call_id == "call-0"))
        .expect("call-0 entry");
    assert!(
        matches!(
            &call_0_entry.item,
            AgentTimelineItem::ToolCall {
                detail: ToolCallDetail::Shell { output: None, .. },
                ..
            }
        ),
        "历史页工具正文应收成占位"
    );
    assert_eq!(call_0_entry.log_offset, Some(offsets[call_0_completed_idx]));
    let expanded =
        read_timeline_item_at_log_offset(&session.log_path, offsets[call_0_completed_idx])
            .expect("expand call-0");
    assert!(matches!(
        expanded,
        AgentTimelineItem::ToolCall {
            detail: ToolCallDetail::Shell { output: Some(ref out), .. },
            ..
        } if out == "output-0"
    ));
}

#[test]
fn non_renderable_prefix_does_not_report_has_earlier() {
    let dir = tempfile::tempdir().expect("temp dir");
    let log_path = dir
        .path()
        .join("session-logs/runtime/project-1/prefix.jsonl");
    let mut events = vec![
        AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 665,
            seq: 1,
            epoch: "epoch-earlier".to_string(),
            event: AgentStreamEvent::ThreadStarted {
                thread_id: "root-session".to_string(),
            },
            log_offset: None,
        },
        AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 665,
            seq: 2,
            epoch: "epoch-earlier".to_string(),
            event: AgentStreamEvent::ModelChanged {
                model_id: "gemini".to_string(),
            },
            log_offset: None,
        },
        timeline_env(
            3,
            AgentTimelineItem::SubagentRoster {
                subagent_id: "sub-only".to_string(),
                status: SubagentRosterStatus::Ended,
            },
        ),
    ];
    for index in 0..50 {
        events.push(timeline_env(
            4 + index,
            shell_tool(
                &format!("call-{index}"),
                ToolCallStatus::Completed,
                Some("ok"),
            ),
        ));
    }
    write_events(&log_path, &events);
    let session = sample_session(&log_path, AgentSessionStatus::Running);
    let page = read_timeline_for_session_with_bounds(&session, None, None, None).expect("page");
    assert!(!page.has_earlier);
    assert_eq!(page.window_start_offset, None);
}

#[test]
fn before_log_offset_handles_zero_and_invalid_cursors_and_archive_full_replay() {
    let dir = tempfile::tempdir().expect("temp dir");
    let runtime_path = dir
        .path()
        .join("session-logs/runtime/project-1/bounds.jsonl");
    let events = [timeline_env(
        1,
        shell_tool("call-0", ToolCallStatus::Completed, Some("ok")),
    )];
    let offsets = write_events(&runtime_path, &events);
    let session = sample_session(&runtime_path, AgentSessionStatus::Running);

    let zero = read_timeline_for_session_with_bounds(&session, None, None, Some(0)).expect("zero");
    assert!(zero.items.is_empty());
    assert!(!zero.has_earlier);
    assert!(!zero.reset_required);

    let past_eof = read_timeline_for_session_with_bounds(&session, None, None, Some(99_999))
        .expect("past eof");
    assert!(past_eof.reset_required);
    assert!(past_eof.items.is_empty());

    let mid_line =
        read_timeline_for_session_with_bounds(&session, None, None, Some(offsets[0] + 5))
            .expect("mid line");
    assert!(mid_line.reset_required);
    assert!(mid_line.items.is_empty());

    let archive_path = dir
        .path()
        .join("session-logs/archive/project-1/archive-bounds.jsonl");
    let mut archive_events = Vec::new();
    for index in 0..310 {
        archive_events.push(timeline_env(
            1 + index,
            shell_tool(
                &format!("call-{index}"),
                ToolCallStatus::Completed,
                Some("ok"),
            ),
        ));
    }
    write_events(&archive_path, &archive_events);
    let archive_session = sample_session(&archive_path, AgentSessionStatus::Closed);
    let archive_page =
        read_timeline_for_session_with_bounds(&archive_session, None, None, None).expect("archive");
    assert!(archive_page.has_earlier);
    assert!(archive_page.window_start_offset.is_some());
}
