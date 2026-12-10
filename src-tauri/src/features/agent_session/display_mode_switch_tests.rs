use std::fs;
use std::path::Path;
use std::sync::Arc;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, AgentSessionStartRequest, StartedSession, ThreadIdBackfill,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_handle::{AgentSessionError, AgentSessionHandle};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, SwitchAgentSessionDisplayModeInput,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::errors::CommandErrorCode;

use super::super::log_path::build_standalone_archive_log_path;
use super::super::tui_start_tests::{
    create_git_repo, open_db, service, test_pty, write_sleep_script,
};
use super::NativeSessionHomes;

struct StubFactory;

impl AgentSessionProviderFactory for StubFactory {
    fn start(
        &self,
        request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        Ok(StartedSession {
            handle: Arc::new(StubHandle {
                thread_id: request.resume_thread_id.clone().unwrap_or_default(),
            }),
            thread_id: request.resume_thread_id,
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

struct StubHandle {
    thread_id: String,
}

impl AgentSessionHandle for StubHandle {
    fn send_message(
        &self,
        _text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        Ok(())
    }
    fn cancel_turn(&self) -> Result<(), AgentSessionError> {
        Ok(())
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
    fn shutdown(&self) {}
    fn thread_id(&self) -> Option<String> {
        Some(self.thread_id.clone())
    }
}

pub(super) fn seed_standalone(
    connection: &Connection,
    repo_path: &str,
    command: &str,
    status: &str,
    display_mode: &str,
    log_path: &str,
) -> i64 {
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'Demo', ?1, 1, 1)",
            params![repo_path],
        )
        .expect("project");
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (101, 'Codex', 'codex', ?1, 'project', 1, 'full-access', 1, '', '', 0, ?2, 1)",
            params![command, display_mode],
        )
        .expect("profile");
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot, log_path,
               last_active_at, started_at, display_mode, del
             ) VALUES (
               40, 1, 1, NULL, NULL, 101, 'thread-standalone-switch',
               ?1, 'none', ?2, ?3, '', ?4, 1, 1, ?5, 0
             )",
            params![status, repo_path, command, log_path, display_mode],
        )
        .expect("session");
    40
}

pub(super) fn call_switch(
    connection: &Connection,
    data_dir: &Path,
    session_id: i64,
    pty: &PtySessionManager,
) -> Result<
    crate::types::agent_session::SwitchAgentSessionDisplayModeResult,
    crate::types::errors::CommandError,
> {
    service(connection).switch_agent_session_display_mode(
        data_dir,
        SwitchAgentSessionDisplayModeInput {
            project_id: 1,
            session_id,
        },
        &AgentSessionRegistry::new(),
        &AgentEventBroadcaster::new(),
        pty,
        &StubFactory,
        NativeSessionHomes {
            codex_home: None,
            user_home: None,
        },
    )
}

#[test]
fn switch_rejects_completed_archived_standalone_session() {
    let (_pty_guard, pty) = test_pty();
    let temp = tempdir().expect("temp");
    let repo_dir = temp.path().join("repo");
    create_git_repo(&repo_dir);
    let database = open_db(temp.path());
    let archive_path = build_standalone_archive_log_path(temp.path(), 1, 1).expect("archive path");
    fs::write(&archive_path, "done\n").expect("write archive");
    let session_id = seed_standalone(
        &database.connection,
        &repo_dir.to_string_lossy(),
        "codex",
        "closed",
        "tui",
        &archive_path,
    );

    let err = call_switch(&database.connection, temp.path(), session_id, &pty)
        .expect_err("completed archived standalone must reject switch");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(
        err.reason.as_deref(),
        Some("standaloneSessionNotSwitchable")
    );
    assert_eq!(
        AgentSessionRepository::new(&database.connection)
            .find_by_id(session_id)
            .expect("find")
            .expect("session")
            .display_mode,
        "tui"
    );
}

#[test]
fn switch_allows_unarchived_closed_and_stopped_standalone_sessions() {
    let (_pty_guard, pty) = test_pty();

    // Case 1: 未归档 Closed（TUI exit 0，日志仍在 runtime/）应允许切到 json。
    let temp_runtime = tempdir().expect("temp runtime");
    let repo_runtime = temp_runtime.path().join("repo");
    create_git_repo(&repo_runtime);
    let db_runtime = open_db(temp_runtime.path());
    let runtime_log = temp_runtime
        .path()
        .join("session-logs/runtime/project-1/standalone-1.log");
    fs::create_dir_all(runtime_log.parent().expect("parent")).expect("dir");
    fs::write(&runtime_log, "exited 0\n").expect("write runtime");
    let sid_runtime = seed_standalone(
        &db_runtime.connection,
        &repo_runtime.to_string_lossy(),
        "codex",
        "closed",
        "tui",
        runtime_log.to_string_lossy().as_ref(),
    );
    let res_runtime = call_switch(
        &db_runtime.connection,
        temp_runtime.path(),
        sid_runtime,
        &pty,
    )
    .expect("unarchived closed standalone should switch");
    assert_eq!(res_runtime.display_mode, "json");

    // Case 2: Stopped（即使 log_path 指向 archive/）应允许切到 tui。
    let temp_stopped = tempdir().expect("temp stopped");
    let repo_stopped = temp_stopped.path().join("repo");
    create_git_repo(&repo_stopped);
    let script = temp_stopped.path().join("codex-sleep");
    write_sleep_script(&script);
    let db_stopped = open_db(temp_stopped.path());
    let archive_path =
        build_standalone_archive_log_path(temp_stopped.path(), 1, 1).expect("archive path");
    fs::write(&archive_path, "").expect("write archive");
    let sid_stopped = seed_standalone(
        &db_stopped.connection,
        &repo_stopped.to_string_lossy(),
        script.to_string_lossy().as_ref(),
        "stopped",
        "json",
        &archive_path,
    );
    let res_stopped = call_switch(
        &db_stopped.connection,
        temp_stopped.path(),
        sid_stopped,
        &pty,
    )
    .expect("stopped standalone should switch");
    assert_eq!(res_stopped.display_mode, "tui");
    let _ = pty.kill(sid_stopped);
}
