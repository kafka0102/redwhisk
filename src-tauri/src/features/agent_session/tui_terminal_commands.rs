//! Agent Session TUI 终端 command 入口。

use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use tauri::State;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::app_state::AppState;
use crate::local_data_service::{initialize_shared_local_data, LocalDataService};
use crate::types::agent_session_terminal::{
    ReadAgentSessionTerminalInput, ReadAgentSessionTerminalResult, ResizeAgentSessionTerminalInput,
    RestoreAgentSessionTerminalInput, RestoreAgentSessionTerminalResult,
    SubscribeAgentSessionTerminalOutputInput, WriteAgentSessionTerminalInput,
};
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};

use super::commands::{build_agent_session_service, open_initialized_agent_session_database};
use super::service::{inactive_terminal_error, AgentSessionService};

pub(super) async fn run_agent_session_terminal_write_blocking<T, F>(
    task: F,
) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, CommandError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| inactive_terminal_error(error.to_string()))?
}

pub(super) async fn write_agent_session_terminal_blocking(
    input: WriteAgentSessionTerminalInput,
    pty_sessions: PtySessionManager,
) -> Result<(), CommandError> {
    run_agent_session_terminal_write_blocking(move || {
        AgentSessionService::write_agent_session_terminal(input, &pty_sessions)
    })
    .await
}

#[tauri::command]
pub async fn write_agent_session_terminal(
    state: State<'_, AppState>,
    input: WriteAgentSessionTerminalInput,
) -> Result<(), CommandError> {
    // 热路径：禁止 prepare_data_dir / open SQLite（每个按键一次），
    // 同时派发到阻塞线程池避免 PTY 缓冲区写满时卡死主线程。
    write_agent_session_terminal_blocking(input, state.pty_sessions.clone()).await
}

pub(super) async fn resize_agent_session_terminal_blocking(
    input: ResizeAgentSessionTerminalInput,
    pty_sessions: PtySessionManager,
) -> Result<(), CommandError> {
    run_agent_session_terminal_write_blocking(move || {
        AgentSessionService::resize_agent_session_terminal(input, &pty_sessions)
    })
    .await
}

pub(super) async fn subscribe_agent_session_terminal_output_blocking(
    input: SubscribeAgentSessionTerminalOutputInput,
    pty_sessions: PtySessionManager,
) -> Result<(), CommandError> {
    run_agent_session_terminal_write_blocking(move || {
        AgentSessionService::subscribe_agent_session_terminal_output(input, &pty_sessions)
    })
    .await
}

#[tauri::command]
pub async fn resize_agent_session_terminal(
    state: State<'_, AppState>,
    input: ResizeAgentSessionTerminalInput,
) -> Result<(), CommandError> {
    // 派发到阻塞线程池避免 PTY ioctl 在高负载下卡住主线程。
    resize_agent_session_terminal_blocking(input, state.pty_sessions.clone()).await
}

#[tauri::command]
pub fn restore_agent_session_terminal(
    state: State<'_, AppState>,
    input: RestoreAgentSessionTerminalInput,
) -> Result<RestoreAgentSessionTerminalResult, CommandError> {
    AgentSessionService::restore_agent_session_terminal(input, &state.pty_sessions)
}

#[tauri::command]
pub async fn subscribe_agent_session_terminal_output(
    state: State<'_, AppState>,
    input: SubscribeAgentSessionTerminalOutputInput,
) -> Result<(), CommandError> {
    // subscribe 内部触发 flush_log 写盘，必须移出主线程。
    subscribe_agent_session_terminal_output_blocking(input, state.pty_sessions.clone()).await
}

#[tauri::command]
pub fn unsubscribe_agent_session_terminal_output(
    state: State<'_, AppState>,
    input: SubscribeAgentSessionTerminalOutputInput,
) -> Result<(), CommandError> {
    AgentSessionService::unsubscribe_agent_session_terminal_output(input, &state.pty_sessions)
}

fn agent_session_terminal_read_error(cause: impl Into<String>) -> CommandError {
    CommandError::new(
        CommandErrorCode::AgentSessionPersistenceFailed,
        "Failed to read agent session terminal.",
    )
    .with_reason("queryFailed")
    .with_detail(ErrorDetail::new("Cause").with_value("message", cause.into()))
}

pub(crate) async fn read_agent_session_terminal_with_data_dir(
    local_data: Arc<RwLock<LocalDataService>>,
    pty_sessions: PtySessionManager,
    data_dir: PathBuf,
    input: ReadAgentSessionTerminalInput,
) -> Result<ReadAgentSessionTerminalResult, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        initialize_shared_local_data(&local_data, &data_dir, || {
            agent_session_terminal_read_error("local_data mutex poisoned")
        })?;
        let database = open_initialized_agent_session_database(&data_dir)?;
        let service = build_agent_session_service(&database.connection);
        service.read_agent_session_terminal(input, &pty_sessions)
    })
    .await
    .map_err(|error| agent_session_terminal_read_error(error.to_string()))?
}

#[tauri::command]
pub async fn read_agent_session_terminal(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ReadAgentSessionTerminalInput,
) -> Result<ReadAgentSessionTerminalResult, CommandError> {
    let data_dir = crate::local_data_path::redwhisk_data_dir(&app)
        .map_err(|error| agent_session_terminal_read_error(error.to_string()))?;
    read_agent_session_terminal_with_data_dir(
        state.local_data.clone(),
        state.pty_sessions.clone(),
        data_dir,
        input,
    )
    .await
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, RwLock};

    use rusqlite::params;

    use super::{agent_session_terminal_read_error, read_agent_session_terminal_with_data_dir};
    use crate::agent::pty_session_manager::PtySessionManager;
    use crate::db::connection::DatabaseConfig;
    use crate::db::migrations::MigrationRunner;
    use crate::local_data_service::LocalDataService;
    use crate::types::agent_session_terminal::ReadAgentSessionTerminalInput;
    use crate::types::errors::CommandErrorCode;

    fn seed_project_and_session(data_dir: &std::path::Path) -> (i64, i64) {
        let db = DatabaseConfig::new(data_dir).open().expect("open db");
        MigrationRunner::default()
            .run(&db.connection)
            .expect("migrate");
        db.connection
            .execute(
                "INSERT INTO projects (name, repo_path, created_at, last_opened_at)
                 VALUES ('p', '/tmp/p', 1, 1)",
                [],
            )
            .expect("insert project");
        let project_id = db.connection.last_insert_rowid();
        db.connection
            .execute(
                "INSERT INTO agent_profiles (
                    id, name, agent_type, command, scope, project_id, mode, dangerous,
                    default_skill, prompt_template, del, display_mode, enabled
                 ) VALUES (
                    101, 'Codex', 'codex', 'codex', 'project', ?1, 'full-access', 1,
                    '', '', 0, 'tui', 1
                 )",
                params![project_id],
            )
            .expect("insert profile");
        let log_path = data_dir.join("session.log");
        std::fs::write(&log_path, b"hello tui terminal").expect("write log");
        db.connection
            .execute(
                "INSERT INTO agent_sessions (
                    project_id, number, issue_id, title, agent_profile_id, provider_session_id,
                    status, attention, working_dir, command_snapshot, prompt_snapshot,
                    workspace_mode, target_branch, workspace_branch, workspace_path, origin_branch,
                    worktree_owner, log_path, last_active_at, started_at, closed_at,
                    is_turn_running, display_mode, del
                 ) VALUES (
                    ?1, 1, NULL, 'Test session', 101, 'thread-1',
                    'closed', 'none', '/tmp/p', 'codex', '',
                    'current_branch', NULL, NULL, '/tmp/p', NULL,
                    'external', ?2, 100, 10, 200,
                    0, 'tui', 0
                 )",
                params![project_id, log_path.to_string_lossy().to_string()],
            )
            .expect("insert session");
        let session_id = db.connection.last_insert_rowid();
        (project_id, session_id)
    }

    #[test]
    fn read_agent_session_terminal_with_data_dir_reads_snapshot_and_caches_local_data() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let (project_id, session_id) = seed_project_and_session(temp_dir.path());
        let local_data = Arc::new(RwLock::new(LocalDataService::new()));
        let pty_sessions = PtySessionManager::new();

        let result = tauri::async_runtime::block_on(read_agent_session_terminal_with_data_dir(
            Arc::clone(&local_data),
            pty_sessions.clone(),
            temp_dir.path().to_path_buf(),
            ReadAgentSessionTerminalInput {
                project_id,
                session_id,
                max_bytes: None,
                source: None,
            },
        ))
        .expect("should read terminal snapshot");

        assert_eq!(result.session_id, session_id);
        assert_eq!(result.snapshot, "hello tui terminal");
        assert!(!result.is_active);
        assert!(local_data
            .read()
            .expect("local_data lock")
            .is_initialized(temp_dir.path()));

        let second = tauri::async_runtime::block_on(read_agent_session_terminal_with_data_dir(
            local_data,
            pty_sessions,
            temp_dir.path().to_path_buf(),
            ReadAgentSessionTerminalInput {
                project_id,
                session_id,
                max_bytes: None,
                source: None,
            },
        ))
        .expect("second read using cached local_data should succeed");
        assert_eq!(second.snapshot, "hello tui terminal");
    }

    #[test]
    fn read_agent_session_terminal_with_data_dir_rejects_missing_session_and_poisoned_lock() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let local_data = Arc::new(RwLock::new(LocalDataService::new()));
        let pty_sessions = PtySessionManager::new();

        let missing_project_err =
            tauri::async_runtime::block_on(read_agent_session_terminal_with_data_dir(
                Arc::clone(&local_data),
                pty_sessions.clone(),
                temp_dir.path().to_path_buf(),
                ReadAgentSessionTerminalInput {
                    project_id: 999,
                    session_id: 999,
                    max_bytes: None,
                    source: None,
                },
            ))
            .expect_err("missing project should fail");
        assert_eq!(missing_project_err.code, CommandErrorCode::ProjectNotFound);

        let (project_id, _) = seed_project_and_session(temp_dir.path());
        let missing_session_err =
            tauri::async_runtime::block_on(read_agent_session_terminal_with_data_dir(
                local_data,
                pty_sessions.clone(),
                temp_dir.path().to_path_buf(),
                ReadAgentSessionTerminalInput {
                    project_id,
                    session_id: 999,
                    max_bytes: None,
                    source: None,
                },
            ))
            .expect_err("missing session should fail");
        assert_eq!(missing_session_err.code, CommandErrorCode::IssueNotFound);
        assert_eq!(
            missing_session_err.reason.as_deref(),
            Some("sessionNotFound")
        );

        let poisoned = Arc::new(RwLock::new(LocalDataService::new()));
        let poisoned_clone = Arc::clone(&poisoned);
        let _ = std::thread::spawn(move || {
            let _guard = poisoned_clone.write().expect("lock to poison");
            panic!("intentional poison");
        })
        .join();

        let lock_err = tauri::async_runtime::block_on(read_agent_session_terminal_with_data_dir(
            poisoned,
            pty_sessions,
            temp_dir.path().to_path_buf(),
            ReadAgentSessionTerminalInput {
                project_id: 1,
                session_id: 1,
                max_bytes: None,
                source: None,
            },
        ))
        .expect_err("poisoned lock should fail");
        assert_eq!(
            lock_err.code,
            CommandErrorCode::AgentSessionPersistenceFailed
        );
        assert_eq!(lock_err.message, "Failed to read agent session terminal.");
        assert_eq!(lock_err.reason.as_deref(), Some("queryFailed"));

        let join_err = agent_session_terminal_read_error("task panicked");
        assert_eq!(
            join_err.code,
            CommandErrorCode::AgentSessionPersistenceFailed
        );
        assert_eq!(join_err.message, "Failed to read agent session terminal.");
        assert_eq!(join_err.reason.as_deref(), Some("queryFailed"));
        assert_eq!(
            join_err.details,
            Some(vec![crate::types::errors::ErrorDetail::new("Cause")
                .with_value("message", "task panicked")])
        );
    }
}

#[cfg(test)]
#[path = "tui_terminal_write_tests.rs"]
mod write_tests;
