use std::path::Path;

use crate::agent::pty_session_manager::{
    PtyCommandMode, PtyRegisterError, PtySessionManager, PtySpawnRequest,
};
use crate::types::errors::CommandError;
use crate::types::project_terminal::CreateTemporaryProjectTerminalResult;

use super::log::{remove_terminal_log_file, terminal_log_path};
use super::registry::{ProjectTerminalRegistry, ProjectTerminalSession};
use super::service::{
    project_terminal_start_error, ProjectTerminalService, STARTUP_CHECK_INTERVAL_MS,
    STARTUP_CHECK_TOTAL_MS, TEMPORARY_PROJECT_TERMINAL_CONFIG_ID,
};

impl<'connection> ProjectTerminalService<'connection> {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn spawn_temporary_terminal_command(
        data_dir: &Path,
        project_id: i64,
        agent_session_id: Option<i64>,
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
                agent_session_id,
                name: name.clone(),
                log_path: log_path_str,
                is_active: true,
                last_access_seq: 0,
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

    /// 关闭并清理指定 Agent Session 关联的全部临时终端（PTY、注册表与日志文件）。
    pub fn close_temporary_terminals_for_agent_session(
        registry: &ProjectTerminalRegistry,
        pty_sessions: &PtySessionManager,
        agent_session_id: i64,
    ) -> Vec<i64> {
        let removed = registry.remove_temporary_sessions_for_agent_session(agent_session_id);
        let mut closed_ids = Vec::with_capacity(removed.len());
        for (terminal_session_id, session) in removed {
            if session.is_active || pty_sessions.contains(terminal_session_id) {
                let _ = pty_sessions.kill_and_wait(terminal_session_id);
            }
            remove_terminal_log_file(&session.log_path);
            closed_ids.push(terminal_session_id);
        }
        closed_ids.sort_unstable();
        closed_ids
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;
    use crate::agent::test_support::pty_test_lock;
    use crate::db::agent_profile_repository::AgentProfileRepository;
    use crate::db::agent_session_repository::AgentSessionRepository;
    use crate::db::connection::DatabaseConfig;
    use crate::db::issue_repository::IssueRepository;
    use crate::db::migrations::MigrationRunner;
    use crate::db::project_repository::ProjectRepository;
    use crate::features::project::ProjectService;
    use crate::features::project_terminal::log::terminal_log_path;
    use crate::types::agent_profile::{AgentScope, AgentType};
    use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
    use crate::types::project::{CreateProjectInput, ProjectWorktreeLocation};
    use crate::types::project_terminal::{
        CreateProjectTerminalInput, CreateTemporaryProjectTerminalInput, ListProjectTerminalsInput,
        ReadProjectTerminalInput,
    };

    fn setup_project_and_two_sessions(data_dir: &Path, repo_dir: &Path) -> (i64, i64, i64) {
        std::fs::create_dir_all(repo_dir.join(".git")).expect("create git dir");
        let project = ProjectService::create_project_in_data_dir(
            data_dir,
            CreateProjectInput {
                name: "repo".to_string(),
                repo_path: repo_dir.to_string_lossy().to_string(),
                worktree_location: ProjectWorktreeLocation::RepoSibling,
                worktree_setup_command: String::new(),
                ..Default::default()
            },
        )
        .expect("create project");

        let database = DatabaseConfig::new(data_dir).open().expect("open db");
        MigrationRunner::default()
            .run(&database.connection)
            .expect("migrations");
        let profile = AgentProfileRepository::new(&database.connection)
            .save_profile(
                None,
                "Codex",
                AgentType::Codex,
                "codex",
                &AgentScope::Project,
                Some(project.id),
                "full-auto",
                false,
                "",
                "",
                "json",
                true,
            )
            .expect("save profile");
        let tx = database.connection.unchecked_transaction().expect("tx");
        let issue1 = IssueRepository::insert_in_transaction(&tx, project.id, "Issue 1", "", "[]")
            .expect("insert issue 1");
        let issue2 = IssueRepository::insert_in_transaction(&tx, project.id, "Issue 2", "", "[]")
            .expect("insert issue 2");
        let session1 = AgentSessionRepository::insert_in_transaction(
            &tx,
            project.id,
            issue1.id,
            profile.id,
            None,
            &repo_dir.to_string_lossy(),
            "codex",
            "",
            &WorkspaceMode::CurrentBranch,
            None,
            None,
            None,
            None,
            WorktreeOwner::External,
            None,
            None,
            &data_dir.join("s1.log").to_string_lossy(),
            "json",
            1,
        )
        .expect("insert session 1");
        let session2 = AgentSessionRepository::insert_in_transaction(
            &tx,
            project.id,
            issue2.id,
            profile.id,
            None,
            &repo_dir.to_string_lossy(),
            "codex",
            "",
            &WorkspaceMode::CurrentBranch,
            None,
            None,
            None,
            None,
            WorktreeOwner::External,
            None,
            None,
            &data_dir.join("s2.log").to_string_lossy(),
            "json",
            1,
        )
        .expect("insert session 2");
        tx.commit().expect("commit");
        (project.id, session1.id, session2.id)
    }

    #[test]
    fn close_temporary_terminals_for_agent_session_only_closes_target_session_terminals() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let data_dir = temp_dir.path().join("data");
        let repo_dir = temp_dir.path().join("repo");
        std::fs::create_dir_all(&data_dir).expect("data dir");

        let (project_id, session1_id, session2_id) =
            setup_project_and_two_sessions(&data_dir, &repo_dir);
        let database = DatabaseConfig::new(&data_dir).open().expect("open db");
        let service = ProjectTerminalService::new(ProjectRepository::new(&database.connection));
        let registry = ProjectTerminalRegistry::new();
        let _pty_guard = pty_test_lock();
        let pty = PtySessionManager::new();

        let project_term = service
            .create_terminal(
                &data_dir,
                CreateProjectTerminalInput { project_id },
                &registry,
                &pty,
            )
            .expect("create project terminal");
        let temp_s1 = service
            .create_temporary_terminal_for_agent_session(
                &data_dir,
                CreateTemporaryProjectTerminalInput {
                    project_id,
                    agent_session_id: session1_id,
                },
                &registry,
                &pty,
            )
            .expect("create temp s1");
        let temp_s2 = service
            .create_temporary_terminal_for_agent_session(
                &data_dir,
                CreateTemporaryProjectTerminalInput {
                    project_id,
                    agent_session_id: session2_id,
                },
                &registry,
                &pty,
            )
            .expect("create temp s2");

        let log_s1 =
            terminal_log_path(&data_dir, project_id, temp_s1.session_id).expect("log path");
        assert!(log_s1.exists());

        let listed_before = service
            .list_project_terminals(ListProjectTerminalsInput { project_id }, &registry, &pty)
            .expect("list before");
        assert_eq!(
            listed_before.active_temporary_session_ids,
            Some(vec![temp_s2.session_id, temp_s1.session_id])
        );

        let closed = ProjectTerminalService::close_temporary_terminals_for_agent_session(
            &registry,
            &pty,
            session1_id,
        );
        assert_eq!(closed, vec![temp_s1.session_id]);
        assert!(!pty.contains(temp_s1.session_id));
        assert!(!log_s1.exists());

        let snapshot_err = ProjectTerminalService::read_terminal_snapshot(
            ReadProjectTerminalInput {
                project_id,
                session_id: temp_s1.session_id,
                max_bytes: Some(1024),
            },
            &registry,
            &pty,
        )
        .expect_err("closed temp terminal must be removed from registry");
        assert_eq!(snapshot_err.reason.as_deref(), Some("terminalNotFound"));

        // 不误伤其他 session 临时终端与普通项目终端
        assert!(pty.contains(temp_s2.session_id));
        assert!(pty.contains(project_term.session_id));

        let listed_after = service
            .list_project_terminals(ListProjectTerminalsInput { project_id }, &registry, &pty)
            .expect("list after");
        assert_eq!(
            listed_after.active_temporary_session_ids,
            Some(vec![temp_s2.session_id])
        );

        let _ = pty.kill_and_wait(project_term.session_id);
        let _ = pty.kill_and_wait(temp_s2.session_id);
    }

    #[test]
    fn active_temporary_session_ids_excludes_exited_shell_terminal() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let data_dir = temp_dir.path().join("data");
        let repo_dir = temp_dir.path().join("repo");
        std::fs::create_dir_all(&data_dir).expect("data dir");

        let (project_id, session1_id, _) = setup_project_and_two_sessions(&data_dir, &repo_dir);
        let database = DatabaseConfig::new(&data_dir).open().expect("open db");
        let service = ProjectTerminalService::new(ProjectRepository::new(&database.connection));
        let registry = ProjectTerminalRegistry::new();
        let _pty_guard = pty_test_lock();
        let pty = PtySessionManager::new();

        let created = service
            .create_temporary_terminal_for_agent_session(
                &data_dir,
                CreateTemporaryProjectTerminalInput {
                    project_id,
                    agent_session_id: session1_id,
                },
                &registry,
                &pty,
            )
            .expect("create temporary terminal");

        let listed_before = service
            .list_project_terminals(ListProjectTerminalsInput { project_id }, &registry, &pty)
            .expect("list before exit");
        assert_eq!(
            listed_before.active_temporary_session_ids,
            Some(vec![created.session_id])
        );

        // 模拟终端进程直接退出（未经 close_temporary_terminals_for_agent_session，
        // registry 仍留存条目但已被 on_exit 回调标记 inactive 且已从 pty 移除）。
        pty.kill_and_wait(created.session_id)
            .expect("kill temporary pty");
        assert!(!pty.contains(created.session_id));

        let listed = service
            .list_project_terminals(ListProjectTerminalsInput { project_id }, &registry, &pty)
            .expect("list after exit");
        assert_eq!(listed.active_temporary_session_ids, Some(Vec::new()));
    }
}
