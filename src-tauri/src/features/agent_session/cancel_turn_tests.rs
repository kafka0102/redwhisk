use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::execute_cancel_agent_turn;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::migrations::MigrationRunner;
use crate::types::agent_session::{AgentMessageAttachment, AgentPermissionDecision};
use crate::types::agent_session_stream::{
    AgentMode, AgentModel, AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
    SubagentRosterStatus,
};
use crate::types::errors::CommandErrorCode;

struct FakeCancelHandle {
    result: Mutex<Result<(), AgentSessionError>>,
    shutdown_count: AtomicUsize,
}

impl FakeCancelHandle {
    fn returning(result: Result<(), AgentSessionError>) -> Arc<Self> {
        Arc::new(Self {
            result: Mutex::new(result),
            shutdown_count: AtomicUsize::new(0),
        })
    }

    fn shutdown_count(&self) -> usize {
        self.shutdown_count.load(Ordering::Acquire)
    }
}

impl AgentSessionHandle for FakeCancelHandle {
    fn send_message(
        &self,
        _text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }

    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        match &*self.result.lock().expect("lock result") {
            Ok(()) => Ok(()),
            Err(AgentSessionError::NoInterruptibleTurn) => {
                Err(AgentSessionError::NoInterruptibleTurn)
            }
            Err(AgentSessionError::NotRunning(msg)) => {
                Err(AgentSessionError::NotRunning(msg.clone()))
            }
            Err(AgentSessionError::Protocol(msg)) => Err(AgentSessionError::Protocol(msg.clone())),
            Err(AgentSessionError::Other(msg)) => Err(AgentSessionError::Other(msg.clone())),
            Err(AgentSessionError::NoSteerableTurn) => Err(AgentSessionError::NoSteerableTurn),
            Err(AgentSessionError::SteerRejected(msg)) => {
                Err(AgentSessionError::SteerRejected(msg.clone()))
            }
            Err(AgentSessionError::UnsupportedMode(msg)) => {
                Err(AgentSessionError::UnsupportedMode(msg.clone()))
            }
        }
    }

    fn respond_permission(
        &self,
        _request_id: &str,
        _decision: AgentPermissionDecision,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }

    fn set_model(&self, _model_id: String) -> Result<(), AgentSessionError> {
        Ok(())
    }

    fn set_effort(&self, _effort: Option<String>) -> Result<(), AgentSessionError> {
        Ok(())
    }

    fn set_mode(&self, _mode_id: &str) -> Result<(), AgentSessionError> {
        Ok(())
    }

    fn list_models(&self) -> Result<Vec<AgentModel>, AgentSessionError> {
        Ok(Vec::new())
    }

    fn list_modes(&self) -> Vec<AgentMode> {
        Vec::new()
    }

    fn read_timeline(&self) -> Result<Vec<AgentTimelineItem>, AgentSessionError> {
        Ok(Vec::new())
    }

    fn shutdown(&self) {
        self.shutdown_count.fetch_add(1, Ordering::AcqRel);
    }

    fn thread_id(&self) -> Option<String> {
        Some("parent-thread-1".to_string())
    }
}

fn setup_db_with_session(
    log_path: &Path,
    is_turn_running: i64,
    turn_ended_at: Option<i64>,
) -> Connection {
    let conn = Connection::open_in_memory().expect("open in-memory sqlite");
    MigrationRunner::default()
        .run(&conn)
        .expect("run migrations");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
        [],
    )
    .expect("insert project");
    conn.execute(
        "INSERT INTO agent_profiles (
           id, name, agent_type, command, scope, project_id, mode, dangerous,
           default_skill, prompt_template, del
         ) VALUES (10, 'Antigravity', 'antigravity', 'agy', 'project', 1, 'full-access', 1, '', '', 0)",
        [],
    )
    .expect("insert profile");
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, agent_profile_id, provider_session_id, status, attention,
           working_dir, command_snapshot, prompt_snapshot, log_path, last_active_at,
           started_at, del, display_mode, is_turn_running, turn_ended_at
         ) VALUES (
           42, 1, 1, 10, 'parent-thread-1', 'running', 'none',
           '/tmp/redwhisk', '', '', ?1, 1, 1, 0, 'json', ?2, ?3
         )",
        params![log_path.to_string_lossy(), is_turn_running, turn_ended_at],
    )
    .expect("insert session");
    conn
}

fn seed_orphan_subagent_log(log_path: &Path) {
    let envelope = AgentStreamEventEnvelope {
        project_id: 1,
        session_id: 42,
        seq: 1,
        epoch: "epoch-1".to_string(),
        event: AgentStreamEvent::Timeline {
            item: AgentTimelineItem::SubagentRoster {
                subagent_id: "orphan-sub-1".to_string(),
                status: SubagentRosterStatus::Running,
            },
            turn_id: Some("t-1".to_string()),
            seq: 0,
            timestamp: 0,
        },
        log_offset: None,
    };
    let line = serde_json::to_string(&envelope).expect("serialize envelope");
    fs::write(log_path, format!("{line}\n")).expect("write log");
}

#[test]
fn no_interruptible_turn_with_stale_running_db_heals_and_closes_orphan_subagents() {
    let dir = tempdir().expect("temp");
    let log_path = dir.path().join("session.jsonl");
    seed_orphan_subagent_log(&log_path);
    let conn = setup_db_with_session(&log_path, 1, None);
    let registry = AgentSessionRegistry::new();
    let handle = FakeCancelHandle::returning(Err(AgentSessionError::NoInterruptibleTurn));
    registry.register(1, 42, Arc::clone(&handle) as Arc<dyn AgentSessionHandle>);

    let mut emitted = Vec::new();
    execute_cancel_agent_turn(&conn, &registry, 1, 42, |ev| emitted.push(ev))
        .expect("stale running turn should heal");

    assert!(matches!(
        emitted.as_slice(),
        [AgentStreamEvent::TurnCanceled { turn_id: None, reason }] if reason == "no_interruptible_turn"
    ));
    let log_text = fs::read_to_string(&log_path).expect("read log");
    assert!(log_text.contains("\"status\":\"ended\""));
    assert_eq!(handle.shutdown_count(), 0);
}

#[test]
fn no_interruptible_turn_during_grace_window_also_heals() {
    let dir = tempdir().expect("temp");
    let log_path = dir.path().join("session.jsonl");
    let conn = setup_db_with_session(&log_path, 0, Some(12345));
    let registry = AgentSessionRegistry::new();
    let handle = FakeCancelHandle::returning(Err(AgentSessionError::NoInterruptibleTurn));
    registry.register(1, 42, Arc::clone(&handle) as Arc<dyn AgentSessionHandle>);

    let mut emitted = Vec::new();
    execute_cancel_agent_turn(&conn, &registry, 1, 42, |ev| emitted.push(ev))
        .expect("grace window should heal");
    assert_eq!(emitted.len(), 1);
    assert_eq!(handle.shutdown_count(), 0);
}

#[test]
fn no_interruptible_turn_when_db_idle_returns_validation_error() {
    let dir = tempdir().expect("temp");
    let log_path = dir.path().join("session.jsonl");
    let conn = setup_db_with_session(&log_path, 0, None);
    let registry = AgentSessionRegistry::new();
    let handle = FakeCancelHandle::returning(Err(AgentSessionError::NoInterruptibleTurn));
    registry.register(1, 42, Arc::clone(&handle) as Arc<dyn AgentSessionHandle>);

    let mut emitted = Vec::new();
    let err = execute_cancel_agent_turn(&conn, &registry, 1, 42, |ev| emitted.push(ev))
        .expect_err("idle db should still reject cancel");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("noInterruptibleTurn"));
    assert!(emitted.is_empty());
    assert_eq!(handle.shutdown_count(), 0);
}

#[test]
fn not_running_unregisters_and_heals_only_when_db_still_in_progress() {
    let dir = tempdir().expect("temp");
    let log_running = dir.path().join("running.jsonl");
    seed_orphan_subagent_log(&log_running);
    let conn_running = setup_db_with_session(&log_running, 1, None);
    let reg_running = AgentSessionRegistry::new();
    let running_handle =
        FakeCancelHandle::returning(Err(AgentSessionError::NotRunning("closed".into())));
    reg_running.register(
        1,
        42,
        Arc::clone(&running_handle) as Arc<dyn AgentSessionHandle>,
    );
    let mut emitted_running = Vec::new();
    execute_cancel_agent_turn(&conn_running, &reg_running, 1, 42, |ev| {
        emitted_running.push(ev)
    })
    .expect("not running with running db heals");
    assert!(reg_running.get(42).is_none());
    assert_eq!(emitted_running.len(), 1);
    assert_eq!(
        running_handle.shutdown_count(),
        1,
        "NotRunning with active db turn must shutdown removed handle once"
    );

    let log_idle = dir.path().join("idle.jsonl");
    let conn_idle = setup_db_with_session(&log_idle, 0, None);
    let reg_idle = AgentSessionRegistry::new();
    let idle_handle =
        FakeCancelHandle::returning(Err(AgentSessionError::NotRunning("closed".into())));
    reg_idle.register(
        1,
        42,
        Arc::clone(&idle_handle) as Arc<dyn AgentSessionHandle>,
    );
    let mut emitted_idle = Vec::new();
    execute_cancel_agent_turn(&conn_idle, &reg_idle, 1, 42, |ev| emitted_idle.push(ev))
        .expect("not running with idle db succeeds");
    assert!(reg_idle.get(42).is_none());
    assert!(emitted_idle.is_empty());
    assert_eq!(
        idle_handle.shutdown_count(),
        1,
        "NotRunning with idle db turn must shutdown removed handle once"
    );
}

#[test]
fn cancel_handles_missing_handle_ok_and_protocol_error() {
    let dir = tempdir().expect("temp");
    let log_missing = dir.path().join("missing.jsonl");
    seed_orphan_subagent_log(&log_missing);
    let conn = setup_db_with_session(&log_missing, 1, None);
    let registry = AgentSessionRegistry::new();

    let mut emitted = Vec::new();
    execute_cancel_agent_turn(&conn, &registry, 1, 42, |ev| emitted.push(ev))
        .expect("missing handle reconciles");
    assert_eq!(emitted.len(), 1);

    let ok_handle = FakeCancelHandle::returning(Ok(()));
    registry.register(1, 42, Arc::clone(&ok_handle) as Arc<dyn AgentSessionHandle>);
    let mut emitted_ok = Vec::new();
    execute_cancel_agent_turn(&conn, &registry, 1, 42, |ev| emitted_ok.push(ev))
        .expect("active handle ok");
    assert!(emitted_ok.is_empty());
    assert_eq!(ok_handle.shutdown_count(), 0);

    registry.register(
        1,
        42,
        FakeCancelHandle::returning(Err(AgentSessionError::Protocol("rpc failed".into()))),
    );
    let err = execute_cancel_agent_turn(&conn, &registry, 1, 42, |_| {})
        .expect_err("protocol error must propagate");
    assert_eq!(err.code, CommandErrorCode::AgentSessionStreamFailed);
}
