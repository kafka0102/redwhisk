use std::path::Path;

use crate::agent::pty_session_manager::{
    PtyCommandMode, PtyRegisterError, PtySessionManager, PtySpawnRequest,
};
use crate::types::errors::CommandError;
use crate::types::project_terminal::CreateTemporaryProjectTerminalResult;

use super::log::terminal_log_path;
use super::registry::{ProjectTerminalRegistry, ProjectTerminalSession};
use super::service::{
    project_terminal_start_error, ProjectTerminalService, STARTUP_CHECK_INTERVAL_MS,
    STARTUP_CHECK_TOTAL_MS, TEMPORARY_PROJECT_TERMINAL_CONFIG_ID,
};

impl<'connection> ProjectTerminalService<'connection> {
    pub(crate) fn spawn_temporary_terminal_command(
        data_dir: &Path,
        project_id: i64,
        name: String,
        working_dir: String,
        spawn_command: String,
        display_launch_command: String,
        extra_env: Vec<(String, String)>,
        registry: &ProjectTerminalRegistry,
        pty_sessions: &PtySessionManager,
    ) -> Result<CreateTemporaryProjectTerminalResult, CommandError> {
        let session_id = registry.allocate_session_id();
        let log_path = terminal_log_path(data_dir, project_id, session_id)?;
        let log_path_str = log_path.to_string_lossy().to_string();

        let pending = pty_sessions
            .spawn_pending(&PtySpawnRequest {
                mode: PtyCommandMode::InteractiveRun,
                command: spawn_command,
                working_dir: working_dir.clone(),
                log_path: log_path_str.clone(),
                discard_log: false,
                initial_prompt: None,
                rows: 32,
                cols: 120,
                startup_check_total_ms: STARTUP_CHECK_TOTAL_MS,
                startup_check_interval_ms: STARTUP_CHECK_INTERVAL_MS,
                extra_env,
            })
            .map_err(project_terminal_start_error)?;

        if let Err(error) = registry.insert(
            session_id,
            ProjectTerminalSession {
                project_id,
                config_id: TEMPORARY_PROJECT_TERMINAL_CONFIG_ID,
                name: name.clone(),
                log_path: log_path_str,
                is_active: true,
            },
        ) {
            pending.terminate();
            return Err(error);
        }

        let registry_on_exit = registry.clone();
        if let Err(PtyRegisterError { message, pending }) =
            pty_sessions.register_for_project(project_id, session_id, pending, move |_| {
                registry_on_exit.mark_inactive(session_id);
            })
        {
            let _ = registry.remove(project_id, session_id);
            pending.terminate();
            return Err(project_terminal_start_error(message));
        }

        Ok(CreateTemporaryProjectTerminalResult {
            session_id,
            name,
            working_dir,
            launch_command: display_launch_command,
        })
    }
}
