use std::path::Path;

use crate::agent::pty_session_manager::PtySessionManager;
use crate::db::project_repository::ProjectRepository;
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::project_terminal::{
    ClearProjectTerminalsInput, ClearProjectTerminalsResult, CloseProjectTerminalsInput,
    CloseProjectTerminalsResult, EnsureProjectTerminalFailure, ListProjectTerminalsInput,
    ResetProjectTerminalsInput, ResetProjectTerminalsResult, StartProjectTerminalInput,
    StartProjectTerminalResult,
};

use super::log::remove_terminal_log_file;
use super::registry::{
    preferred_project_terminal_session, project_terminal_summary, ProjectTerminalRegistry,
};
use super::service::{
    next_project_terminal_name, open_project_database, project_terminal_database_error,
    project_terminal_delete_error, ProjectTerminalService,
};
use super::shell_kind::{default_shell_command, is_shell_like_launch_command};

impl<'connection> ProjectTerminalService<'connection> {
    /// 重置当前项目全部已配置终端：若尚无配置则初始化 1 个默认 `terminal-1`；
    /// 逐个终止旧 PTY、清理旧日志并重启，Shell 类失败记入 `shell_failures` 而不中断其余配置。
    pub fn reset_project_terminals(
        &self,
        data_dir: impl AsRef<Path>,
        input: ResetProjectTerminalsInput,
        registry: &ProjectTerminalRegistry,
        pty_sessions: &PtySessionManager,
    ) -> Result<ResetProjectTerminalsResult, CommandError> {
        let project = self.project_by_id(input.project_id)?;
        let configs = registry.with_project_lock(project.id, || {
            let mut configs = self
                .project_repository
                .list_project_terminal_configs(project.id)
                .map_err(project_terminal_database_error)?;
            if configs.is_empty() {
                let shell_command = default_shell_command();
                let terminal_name = next_project_terminal_name(std::iter::empty::<&str>());
                let default_config = self
                    .project_repository
                    .insert_project_terminal_config(
                        project.id,
                        &terminal_name,
                        &project.repo_path,
                        &shell_command,
                    )
                    .map_err(project_terminal_database_error)?;
                configs.push(default_config);
            }
            Ok(configs)
        })?;

        let mut shell_failures = Vec::new();
        for config in configs {
            let start_outcome = registry.with_config_lock(project.id, config.id, || {
                let Some(current_config) =
                    self.project_terminal_config_by_id(project.id, config.id)?
                else {
                    return Ok(None);
                };
                kill_active_config_ptys(project.id, current_config.id, registry, pty_sessions)?;
                clear_registry_and_logs(project.id, current_config.id, registry)?;
                let start_result = self.start_terminal_for_config(
                    data_dir.as_ref(),
                    &current_config,
                    registry,
                    pty_sessions,
                );
                Ok(Some((current_config, start_result)))
            })?;

            if let Some((current_config, Err(error))) = start_outcome {
                if is_shell_like_launch_command(&current_config.launch_command) {
                    shell_failures.push(EnsureProjectTerminalFailure {
                        config_id: current_config.id,
                        name: current_config.name,
                        message: error.message,
                        reason: error.reason,
                    });
                }
            }
        }

        let listed = self.list_project_terminals(
            ListProjectTerminalsInput {
                project_id: project.id,
            },
            registry,
            pty_sessions,
        )?;

        Ok(ResetProjectTerminalsResult {
            terminals: listed.terminals,
            shell_failures,
        })
    }

    pub fn reset_project_terminals_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: ResetProjectTerminalsInput,
        registry: &ProjectTerminalRegistry,
        pty_sessions: &PtySessionManager,
    ) -> Result<ResetProjectTerminalsResult, CommandError> {
        let database = open_project_database(data_dir.as_ref())?;
        let repository = ProjectRepository::new(&database.connection);
        ProjectTerminalService::new(repository).reset_project_terminals(
            data_dir,
            input,
            registry,
            pty_sessions,
        )
    }

    /// 清空当前项目全部持久化终端配置、运行中 PTY 与日志（不影响临时 Session 终端）。
    pub fn clear_project_terminals(
        &self,
        input: ClearProjectTerminalsInput,
        registry: &ProjectTerminalRegistry,
        pty_sessions: &PtySessionManager,
    ) -> Result<ClearProjectTerminalsResult, CommandError> {
        self.project_by_id(input.project_id)?;
        let configs = registry.with_project_lock(input.project_id, || {
            self.project_repository
                .list_project_terminal_configs(input.project_id)
                .map_err(project_terminal_database_error)
        })?;

        let mut deleted_config_ids = Vec::with_capacity(configs.len());
        for config in configs {
            let deleted = registry.with_config_lock(input.project_id, config.id, || {
                let Some(current_config) =
                    self.project_terminal_config_by_id(input.project_id, config.id)?
                else {
                    return Ok(false);
                };
                kill_active_config_ptys(
                    input.project_id,
                    current_config.id,
                    registry,
                    pty_sessions,
                )?;
                self.project_repository
                    .delete_project_terminal_config(input.project_id, current_config.id)
                    .map_err(project_terminal_database_error)?;
                clear_registry_and_logs(input.project_id, current_config.id, registry)?;
                Ok(true)
            })?;
            if deleted {
                deleted_config_ids.push(config.id);
            }
        }

        Ok(ClearProjectTerminalsResult { deleted_config_ids })
    }

    pub fn clear_project_terminals_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: ClearProjectTerminalsInput,
        registry: &ProjectTerminalRegistry,
        pty_sessions: &PtySessionManager,
    ) -> Result<ClearProjectTerminalsResult, CommandError> {
        let database = open_project_database(data_dir.as_ref())?;
        let repository = ProjectRepository::new(&database.connection);
        ProjectTerminalService::new(repository).clear_project_terminals(
            input,
            registry,
            pty_sessions,
        )
    }

    /// 关闭当前项目全部已配置终端的运行中 PTY、清理内存会话与日志，完整保留数据库配置（不影响临时 Session 终端）。
    pub fn close_project_terminals(
        &self,
        input: CloseProjectTerminalsInput,
        registry: &ProjectTerminalRegistry,
        pty_sessions: &PtySessionManager,
    ) -> Result<CloseProjectTerminalsResult, CommandError> {
        self.project_by_id(input.project_id)?;
        let configs = registry.with_project_lock(input.project_id, || {
            self.project_repository
                .list_project_terminal_configs(input.project_id)
                .map_err(project_terminal_database_error)
        })?;

        let mut closed_config_ids = Vec::with_capacity(configs.len());
        for config in configs {
            run_before_close_config_lock_hook(input.project_id, config.id);
            let closed = registry.with_config_lock(input.project_id, config.id, || {
                let Some(current_config) =
                    self.project_terminal_config_by_id(input.project_id, config.id)?
                else {
                    return Ok(false);
                };
                kill_active_config_ptys(
                    input.project_id,
                    current_config.id,
                    registry,
                    pty_sessions,
                )?;
                clear_registry_and_logs(input.project_id, current_config.id, registry)?;
                Ok(true)
            })?;
            if closed {
                closed_config_ids.push(config.id);
            }
        }

        Ok(CloseProjectTerminalsResult { closed_config_ids })
    }

    pub fn close_project_terminals_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: CloseProjectTerminalsInput,
        registry: &ProjectTerminalRegistry,
        pty_sessions: &PtySessionManager,
    ) -> Result<CloseProjectTerminalsResult, CommandError> {
        let database = open_project_database(data_dir.as_ref())?;
        let repository = ProjectRepository::new(&database.connection);
        ProjectTerminalService::new(repository).close_project_terminals(
            input,
            registry,
            pty_sessions,
        )
    }

    /// 在配置锁下幂等启动单个已保存项目终端配置：已有活跃且存活 PTY 时直接复用，
    /// 否则清理旧非活跃 registry 记录与旧日志并启动新 PTY，不波及其他配置、项目或临时终端。
    pub fn start_project_terminal(
        &self,
        data_dir: impl AsRef<Path>,
        input: StartProjectTerminalInput,
        registry: &ProjectTerminalRegistry,
        pty_sessions: &PtySessionManager,
    ) -> Result<StartProjectTerminalResult, CommandError> {
        self.project_by_id(input.project_id)?;
        let terminal = registry.with_config_lock(input.project_id, input.config_id, || {
            let Some(current_config) =
                self.project_terminal_config_by_id(input.project_id, input.config_id)?
            else {
                return Err(CommandError::new(
                    CommandErrorCode::ProjectTerminalValidationFailed,
                    "Project terminal not found.",
                )
                .with_reason("terminalNotFound"));
            };

            let existing_sessions =
                registry.sessions_by_config_id(input.project_id, current_config.id)?;
            if let Some((session_id, session)) =
                preferred_project_terminal_session(existing_sessions, pty_sessions)
            {
                if session.is_active && pty_sessions.contains(session_id) {
                    return Ok(project_terminal_summary(
                        current_config,
                        Some((session_id, session)),
                        pty_sessions,
                    ));
                }
            }

            clear_registry_and_logs(input.project_id, current_config.id, registry)?;
            let _ = self.start_terminal_for_config(
                data_dir.as_ref(),
                &current_config,
                registry,
                pty_sessions,
            )?;
            let session = preferred_project_terminal_session(
                registry.sessions_by_config_id(input.project_id, current_config.id)?,
                pty_sessions,
            );
            Ok(project_terminal_summary(
                current_config,
                session,
                pty_sessions,
            ))
        })?;

        Ok(StartProjectTerminalResult { terminal })
    }

    pub fn start_project_terminal_in_data_dir(
        data_dir: impl AsRef<Path>,
        input: StartProjectTerminalInput,
        registry: &ProjectTerminalRegistry,
        pty_sessions: &PtySessionManager,
    ) -> Result<StartProjectTerminalResult, CommandError> {
        let database = open_project_database(data_dir.as_ref())?;
        let repository = ProjectRepository::new(&database.connection);
        ProjectTerminalService::new(repository).start_project_terminal(
            data_dir,
            input,
            registry,
            pty_sessions,
        )
    }
}

fn kill_active_config_ptys(
    project_id: i64,
    config_id: i64,
    registry: &ProjectTerminalRegistry,
    pty_sessions: &PtySessionManager,
) -> Result<(), CommandError> {
    let sessions = registry.sessions_by_config_id(project_id, config_id)?;
    for (active_session_id, _) in sessions
        .iter()
        .filter(|(session_id, session)| session.is_active && pty_sessions.contains(*session_id))
    {
        pty_sessions
            .kill(*active_session_id)
            .map_err(project_terminal_delete_error)?;
    }
    Ok(())
}

fn clear_registry_and_logs(
    project_id: i64,
    config_id: i64,
    registry: &ProjectTerminalRegistry,
) -> Result<(), CommandError> {
    let removed = registry.remove_sessions_by_config_id(project_id, config_id)?;
    for (_, session) in removed {
        remove_terminal_log_file(&session.log_path);
    }
    Ok(())
}

#[cfg(test)]
pub(super) struct BeforeCloseConfigLockGuard {
    target: (i64, i64),
}

#[cfg(test)]
mod close_test_hooks {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex, OnceLock};

    use super::BeforeCloseConfigLockGuard;

    type BeforeCloseConfigLockHook = Arc<dyn Fn() + Send + Sync>;

    fn hooks() -> &'static Mutex<HashMap<(i64, i64), BeforeCloseConfigLockHook>> {
        static HOOKS: OnceLock<Mutex<HashMap<(i64, i64), BeforeCloseConfigLockHook>>> =
            OnceLock::new();
        HOOKS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    impl BeforeCloseConfigLockGuard {
        pub(in crate::features::project_terminal) fn install(
            project_id: i64,
            config_id: i64,
            hook: impl Fn() + Send + Sync + 'static,
        ) -> Self {
            let mut map = hooks().lock().expect("before_close_config_lock hooks");
            map.insert((project_id, config_id), Arc::new(hook));
            Self {
                target: (project_id, config_id),
            }
        }
    }

    impl Drop for BeforeCloseConfigLockGuard {
        fn drop(&mut self) {
            if let Ok(mut map) = hooks().lock() {
                map.remove(&self.target);
            }
        }
    }

    pub(super) fn run_before_close_config_lock_hook(project_id: i64, config_id: i64) {
        let hook = hooks()
            .lock()
            .ok()
            .and_then(|map| map.get(&(project_id, config_id)).cloned());
        if let Some(hook) = hook {
            hook();
        }
    }
}

#[cfg(test)]
use close_test_hooks::run_before_close_config_lock_hook;

#[cfg(not(test))]
fn run_before_close_config_lock_hook(_project_id: i64, _config_id: i64) {}
