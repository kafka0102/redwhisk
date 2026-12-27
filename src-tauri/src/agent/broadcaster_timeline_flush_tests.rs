use std::fs;
use std::path::Path;
use std::sync::Arc;

use rusqlite::{params, Connection};

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::stream_flush_scheduler::StreamFlushScheduler;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::AgentSessionService;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{AgentStreamEvent, AgentTimelineItem};

fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open db");
    MigrationRunner::default().run(&conn).expect("migrate");
    let base_repo = std::env::temp_dir().to_string_lossy().to_string();
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', ?1, 1, 1)",
        params![format!("{base_repo}/redwhisk-timeline-flush")],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
         VALUES (101, 'Codex', 'codex', 'codex', 'project', 1, 'full-auto', 1, '', '', 0)",
        [],
    )
    .expect("profile");
    conn
}

fn seed_running_session(conn: &Connection, session_id: i64, log_path: &str) {
    let dir = std::env::temp_dir().to_string_lossy().to_string();
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, number, issue_id, title, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, workspace_mode,
            workspace_path, log_path, session_kind, display_mode,
            list_inserted_at, last_active_at, started_at, closed_at, del
         ) VALUES (
            ?1, 1, ?1, NULL, NULL, 101, 'running', 'none',
            ?2, '', '', 'current_branch',
            NULL, ?3, 'standalone', 'json',
            1, 1, 1, NULL, 0
         )",
        params![session_id, dir, log_path],
    )
    .expect("seed session");
}

fn service(conn: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(conn),
        ProjectRepository::new(conn),
        AgentProfileRepository::new(conn),
        AgentSessionRepository::new(conn),
    )
}

fn prepare_broadcaster_with_pending_tail(
    session_id: i64,
    log_path: &str,
    base_text: &str,
    delta_text: &str,
) -> AgentEventBroadcaster {
    if let Some(parent) = Path::new(log_path).parent() {
        fs::create_dir_all(parent).expect("create log parent dir");
    }
    let broadcaster = AgentEventBroadcaster::with_scheduler(Arc::new(StreamFlushScheduler::new()));
    broadcaster.register_session(session_id);
    broadcaster
        .persistence
        .lock()
        .expect("persistence")
        .get_mut(&session_id)
        .expect("registered session")
        .log_path = Some(log_path.to_string());

    broadcaster.emit_prepared_stream_event(
        1,
        session_id,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::AssistantMessage {
                text: base_text.into(),
                message_id: Some("m1".to_string()),
                subagent_id: None,
            },
            turn_id: Some("turn-1".into()),
            seq: 1,
            timestamp: 1_000,
        },
    );
    broadcaster.emit_prepared_stream_event(
        1,
        session_id,
        AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
            kind: AgentTimelineDeltaKind::AssistantMessage,
            message_id: Some("m1".to_string()),
            subagent_id: None,
            delta: delta_text.to_string(),
            base_utf16_len: base_text.encode_utf16().count(),
            duration_ms: None,
        }),
    );

    let full_text = format!("{base_text}{delta_text}");
    let raw_before = fs::read_to_string(log_path).expect("read initial log");
    assert!(raw_before.contains(base_text));
    assert!(
        !raw_before.contains(&full_text),
        "tail chunk must stay buffered (< 16 KiB) before flush: {raw_before}"
    );
    broadcaster
}

#[test]
fn read_agent_timeline_flushes_pending_runtime_tail_from_broadcaster() {
    let dir = tempfile::tempdir().expect("temp dir");
    let log_path = dir
        .path()
        .join("session-logs/runtime/project-1/project-1-standalone-session-801.jsonl")
        .to_string_lossy()
        .into_owned();
    let conn = setup_db();
    seed_running_session(&conn, 801, &log_path);
    let broadcaster = prepare_broadcaster_with_pending_tail(801, &log_path, "初段", "-尾块");

    let result = service(&conn)
        .read_agent_timeline_with_bounds_and_broadcaster(
            1,
            801,
            None,
            None,
            None,
            Some(&broadcaster),
        )
        .expect("read timeline");

    assert_eq!(result.items.len(), 1);
    assert!(matches!(
        &result.items[0].item,
        AgentTimelineItem::AssistantMessage { text, message_id: Some(id), .. }
        if id == "m1" && text.as_ref() == "初段-尾块"
    ));
}

#[test]
fn read_agent_timeline_skips_flush_for_blank_log_path() {
    let dir = tempfile::tempdir().expect("temp dir");
    let probe_path = dir
        .path()
        .join("session-logs/runtime/project-1/probe-802.jsonl")
        .to_string_lossy()
        .into_owned();
    let conn = setup_db();
    seed_running_session(&conn, 802, "   ");
    let broadcaster =
        prepare_broadcaster_with_pending_tail(802, &probe_path, "blank-base", "-pending");

    let _ = service(&conn).read_agent_timeline_with_bounds_and_broadcaster(
        1,
        802,
        None,
        None,
        None,
        Some(&broadcaster),
    );

    let raw_after = fs::read_to_string(&probe_path).expect("read probe log");
    assert!(!raw_after.contains("blank-base-pending"));

    broadcaster.flush_session_log(802);
    let raw_flushed = fs::read_to_string(&probe_path).expect("read flushed probe log");
    assert!(raw_flushed.contains("blank-base-pending"));
}

#[test]
fn read_agent_timeline_skips_flush_for_archive_log_path() {
    let dir = tempfile::tempdir().expect("temp dir");
    let archive_path = dir
        .path()
        .join("session-logs/archive/project-1/project-1-standalone-session-803.jsonl")
        .to_string_lossy()
        .into_owned();
    let conn = setup_db();
    seed_running_session(&conn, 803, &archive_path);
    let broadcaster =
        prepare_broadcaster_with_pending_tail(803, &archive_path, "arch-base", "-pending");

    let result = service(&conn)
        .read_agent_timeline_with_bounds_and_broadcaster(
            1,
            803,
            None,
            None,
            None,
            Some(&broadcaster),
        )
        .expect("read archive timeline");

    assert_eq!(result.items.len(), 1);
    assert!(matches!(
        &result.items[0].item,
        AgentTimelineItem::AssistantMessage { text, .. } if text.as_ref() == "arch-base"
    ));
    let raw_after = fs::read_to_string(&archive_path).expect("read archive log");
    assert!(!raw_after.contains("arch-base-pending"));

    broadcaster.flush_session_log(803);
    let raw_flushed = fs::read_to_string(&archive_path).expect("read flushed archive log");
    assert!(raw_flushed.contains("arch-base-pending"));
}
