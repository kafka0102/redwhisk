use super::*;
use crate::types::agent_session::{
    AgentSessionAttention, AgentSessionStatus, WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem, SubagentRosterStatus,
};
use std::fs;

fn sample_session(display_mode: &str, log_path: &str) -> AgentSessionRecord {
    AgentSessionRecord {
        id: 7,
        number: 0,
        project_id: 1,
        issue_id: None,
        title: Some("test".to_string()),
        agent_profile_id: 0,
        workflow_skill_name: None,
        provider_session_id: None,
        status: AgentSessionStatus::Stopped,
        attention: AgentSessionAttention::None,
        working_dir: "/tmp/redwhisk".to_string(),
        command_snapshot: String::new(),
        prompt_snapshot: String::new(),
        display_mode: display_mode.to_string(),
        workspace_mode: WorkspaceMode::CurrentBranch,
        target_branch: None,
        workspace_branch: None,
        workspace_path: None,
        origin_branch: None,
        worktree_owner: WorktreeOwner::External,
        worktree_root_path: None,
        worktree_setup_command: None,
        log_path: log_path.to_string(),
        runtime_log_path: None,
        latest_output: None,
        last_active_at: 1,
        started_at: 1,
        closed_at: Some(2),
        session_kind: crate::types::agent_session::AgentSessionKind::Standalone,
        parent_session_id: None,
        workflow_run_node_id: None,
    }
}

#[test]
fn tui_snapshot_does_not_parse_terminal_log_as_timeline() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("tui.log");
    fs::write(&log, b"\x1b[32mhello\x1b[0m\nnot-json\n").unwrap();
    let session = sample_session("tui", log.to_string_lossy().as_ref());
    let result = read_timeline_for_session(&session, None, None).unwrap();
    assert!(result.items.is_empty());
    assert!(result.effort.is_none());
    assert!(result.model.is_none());
}

#[test]
fn json_snapshot_reads_structured_log() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("structured.jsonl");
    let event = AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 7,
        seq: 1,
        epoch: "epoch-test".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                text: ("本地历史".to_string()).into(),
                message_id: Some("msg-local".to_string()),
                subagent_id: None,
            },
            turn_id: None,
            seq: 0,
            timestamp: 1,
        },
        log_offset: None,
    };
    fs::write(
        &log,
        format!(
            "{}\n",
            serde_json::to_string(&event).expect("serialize event")
        ),
    )
    .expect("write structured log");

    let session = sample_session("json", log.to_string_lossy().as_ref());
    let result = read_timeline_for_session(&session, None, None).unwrap();
    assert_eq!(
        result
            .items
            .into_iter()
            .map(|entry| entry.item)
            .collect::<Vec<_>>(),
        vec![AgentTimelineItem::AssistantMessage {
            text: ("本地历史".to_string()).into(),
            message_id: Some("msg-local".to_string()),
            subagent_id: None,
        }]
    );
    assert!(result.effort.is_none());
    assert!(result.model.is_none());
}

#[test]
fn json_snapshot_reads_session_model_from_log() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("structured.jsonl");
    let events = [
        AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 7,
            seq: 1,
            epoch: "epoch-test".to_string(),
            event: AgentStreamEvent::ModelChanged {
                model_id: "gpt-5.2".to_string(),
            },
            log_offset: None,
        },
        AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 7,
            seq: 2,
            epoch: "epoch-test".to_string(),
            event: AgentStreamEvent::ModelChanged {
                model_id: "gpt-5.5".to_string(),
            },
            log_offset: None,
        },
    ];
    let lines = events
        .iter()
        .map(|event| serde_json::to_string(event).expect("serialize event"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&log, format!("{lines}\n")).expect("write structured log");

    let session = sample_session("json", log.to_string_lossy().as_ref());
    let result = read_timeline_for_session(&session, None, None).unwrap();
    assert!(result.items.is_empty());
    assert_eq!(result.model.as_deref(), Some("gpt-5.5"));
}

#[test]
fn invalid_display_mode_is_validation_error() {
    let session = sample_session("pty", "");
    let err = read_timeline_for_session(&session, None, None).unwrap_err();
    assert_eq!(err.reason.as_deref(), Some("invalidDisplayMode"));
}

#[test]
fn json_snapshot_drops_roster_entry_for_the_session_thread() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("structured.jsonl");
    let events = [
        AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 7,
            seq: 1,
            epoch: "epoch-test".to_string(),
            event: AgentStreamEvent::Timeline {
                item: AgentTimelineItem::SubagentRoster {
                    subagent_id: "thr_parent".to_string(),
                    status: crate::types::agent_session_stream::SubagentRosterStatus::Running,
                },
                turn_id: None,
                seq: 0,
                timestamp: 1,
            },
            log_offset: None,
        },
        AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 7,
            seq: 2,
            epoch: "epoch-test".to_string(),
            event: AgentStreamEvent::Timeline {
                item: AgentTimelineItem::SubagentRoster {
                    subagent_id: "thr_child".to_string(),
                    status: crate::types::agent_session_stream::SubagentRosterStatus::Ended,
                },
                turn_id: None,
                seq: 0,
                timestamp: 2,
            },
            log_offset: None,
        },
    ];
    let lines = events
        .iter()
        .map(|event| serde_json::to_string(event).expect("serialize event"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&log, format!("{lines}\n")).expect("write structured log");

    let mut session = sample_session("json", log.to_string_lossy().as_ref());
    session.provider_session_id = Some("thr_parent".to_string());
    let result = read_timeline_for_session(&session, None, None).unwrap();
    assert_eq!(
        result
            .items
            .into_iter()
            .map(|entry| entry.item)
            .collect::<Vec<_>>(),
        vec![AgentTimelineItem::SubagentRoster {
            subagent_id: "thr_child".to_string(),
            status: crate::types::agent_session_stream::SubagentRosterStatus::Ended,
        }]
    );
}

#[test]
fn stopped_json_session_reopen_ends_subagent_left_running_when_the_app_died() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("structured.jsonl");
    let events = [
        roster_envelope("thr_done", SubagentRosterStatus::Running, 1),
        roster_envelope("thr_done", SubagentRosterStatus::Ended, 2),
        roster_envelope("thr_live", SubagentRosterStatus::Running, 3),
        AgentStreamEventEnvelope {
            project_id: 1,
            session_id: 7,
            seq: 4,
            epoch: "epoch-test".to_string(),
            event: AgentStreamEvent::TurnCanceled {
                turn_id: None,
                reason: "no_interruptible_turn".to_string(),
            },
            log_offset: None,
        },
    ];
    let lines = events
        .iter()
        .map(|event| serde_json::to_string(event).expect("serialize event"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&log, format!("{lines}\n")).expect("write structured log");

    let mut session = sample_session("json", log.to_string_lossy().as_ref());
    session.status = AgentSessionStatus::Stopped;
    session.provider_session_id = Some("thr_parent".to_string());
    let result = read_timeline_for_session(&session, None, None).unwrap();
    let live = result
        .items
        .iter()
        .rev()
        .find_map(|entry| match &entry.item {
            AgentTimelineItem::SubagentRoster {
                subagent_id,
                status,
            } if subagent_id == "thr_live" => Some(*status),
            _ => None,
        });
    assert_eq!(live, Some(SubagentRosterStatus::Ended));
    let persisted = fs::read_to_string(&log).expect("read log");
    let ended_live = persisted
        .lines()
        .filter(|line| {
            line.contains("\"subagentId\":\"thr_live\"") && line.contains("\"status\":\"ended\"")
        })
        .count();
    assert_eq!(ended_live, 0, "已停止会话只做内存收口，不再向日志写回");
}

#[test]
fn running_json_session_keeps_live_subagent_roster() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("structured.jsonl");
    let events = [roster_envelope(
        "thr_live",
        SubagentRosterStatus::Running,
        1,
    )];
    let lines = events
        .iter()
        .map(|event| serde_json::to_string(event).expect("serialize event"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&log, format!("{lines}\n")).expect("write structured log");

    let mut session = sample_session("json", log.to_string_lossy().as_ref());
    session.status = AgentSessionStatus::Running;
    let before = fs::read_to_string(&log).expect("read log");
    let result = read_timeline_for_session(&session, None, None).unwrap();
    let live = result.items.iter().find_map(|entry| match &entry.item {
        AgentTimelineItem::SubagentRoster {
            subagent_id,
            status,
        } if subagent_id == "thr_live" => Some(*status),
        _ => None,
    });
    assert_eq!(live, Some(SubagentRosterStatus::Running));
    assert_eq!(fs::read_to_string(&log).expect("read log"), before);
}

fn roster_envelope(
    subagent_id: &str,
    status: SubagentRosterStatus,
    seq: u64,
) -> AgentStreamEventEnvelope {
    AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 7,
        seq,
        epoch: "epoch-test".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::SubagentRoster {
                subagent_id: subagent_id.to_string(),
                status,
            },
            turn_id: None,
            seq: 0,
            timestamp: seq as i64,
        },
        log_offset: None,
    }
}
