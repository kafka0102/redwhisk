use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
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
use crate::agent::test_support::pty_test_lock;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::agent_session_standalone_repository::AgentSessionStandaloneRepository;
use crate::db::connection::DatabaseConfig;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::display_mode_switch::NativeSessionHomes;
use crate::features::agent_session::service::AgentSessionService;
use crate::git::worktree::branch_exists;
use crate::types::agent_session::{
    AgentMessageAttachment, AgentPermissionDecision, DeleteAgentSessionInput,
    StartStandaloneAgentSessionInput, SwitchAgentSessionDisplayModeInput,
    UpdateAgentSessionTitleInput, WorkspaceMode,
};
use crate::types::agent_session_stream::{AgentMode, AgentModel, AgentTimelineItem};
use crate::types::errors::CommandErrorCode;

struct FakeFactory {
    sends: Arc<AtomicUsize>,
}

impl AgentSessionProviderFactory for FakeFactory {
    fn start(
        &self,
        _request: AgentSessionStartRequest,
    ) -> Result<StartedSession, AgentSessionError> {
        Ok(StartedSession {
            handle: Arc::new(FakeHandle {
                sends: Arc::clone(&self.sends),
            }),
            thread_id: Some("thread-standalone-switch".to_string()),
            backfill: ThreadIdBackfill::WhenPresent,
        })
    }
}

struct FakeHandle {
    sends: Arc<AtomicUsize>,
}

impl AgentSessionHandle for FakeHandle {
    fn send_message(
        &self,
        _text: String,
        _attachments: Vec<AgentMessageAttachment>,
    ) -> Result<(), AgentSessionError> {
        self.sends.fetch_add(1, Ordering::SeqCst);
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
        Some("thread-standalone-switch".to_string())
    }
}

fn create_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo");
    run_git(repo_dir, &["init"]);
    run_git(repo_dir, &["config", "user.email", "redwhisk@example.test"]);
    run_git(repo_dir, &["config", "user.name", "RedWhisk Test"]);
    run_git(repo_dir, &["checkout", "-b", "main"]);
    fs::write(repo_dir.join("README.md"), "base\n").expect("write readme");
    run_git(repo_dir, &["add", "README.md"]);
    run_git(repo_dir, &["commit", "-m", "initial"]);
}

fn run_git(repo_dir: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(args)
        .current_dir(repo_dir)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn write_probe_script(path: &Path) {
    fs::write(path, "#!/bin/sh\nsleep 30\n").expect("write script");
    let mut perms = fs::metadata(path).expect("meta").permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).expect("chmod");
}

fn seed_db(data_dir: &Path, repo_path: &str) -> crate::db::connection::Database {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', ?1, 1, 1)",
            params![repo_path],
        )
        .expect("insert project");
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               101, 'Codex JSON', 'codex', 'codex', 'project', 1, 'full-access', 1,
               '', '', 0, 'json', 1
             )",
            [],
        )
        .expect("insert profile");
    database
}

fn build_service(connection: &Connection) -> AgentSessionService<'_> {
    AgentSessionService::new(
        IssueRepository::new(connection),
        ProjectRepository::new(connection),
        AgentProfileRepository::new(connection),
        AgentSessionRepository::new(connection),
    )
}

#[test]
fn standalone_delete_worktree_guards_running_turn_and_switch_allows_standalone() {
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let data_dir = temp.path().join("data");
    let database = seed_db(&data_dir, &repo.to_string_lossy());
    let service = build_service(&database.connection);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = FakeFactory {
        sends: Arc::new(AtomicUsize::new(0)),
    };

    let started = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 101,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("main".to_string()),
                worktree_setup_command: None,
                model: None,
                title: None,
                initial_prompt: None,
                initial_attachments: None,
                request_id: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &factory,
        )
        .expect("start standalone");

    // 1. 更新标题锁定为 user（AC-07）
    let renamed = service
        .update_standalone_session_title(UpdateAgentSessionTitleInput {
            project_id: 1,
            session_id: started.session_id,
            title: "My Standalone".to_string(),
        })
        .expect("rename");
    assert_eq!(renamed.title, "My Standalone");
    assert_eq!(
        AgentSessionStandaloneRepository::new(&database.connection)
            .title_source_for_session(started.session_id)
            .unwrap()
            .as_deref(),
        Some("user")
    );

    // 2. 切换展示形式 json -> tui（AC-05）
    let script = temp.path().join("fake-switch-tui.sh");
    write_probe_script(&script);
    database
        .connection
        .execute(
            "UPDATE agent_sessions SET command_snapshot = ?1 WHERE id = ?2",
            params![script.to_string_lossy().to_string(), started.session_id],
        )
        .expect("point snapshot at script");
    {
        let _pty_guard = pty_test_lock();
        let switched = service
            .switch_agent_session_display_mode(
                &data_dir,
                SwitchAgentSessionDisplayModeInput {
                    project_id: 1,
                    session_id: started.session_id,
                },
                &registry,
                &broadcaster,
                &pty,
                &factory,
                NativeSessionHomes::default(),
            )
            .expect("standalone switch to tui");
        assert_eq!(switched.display_mode, "tui");
        let _ = pty.kill_and_wait(started.session_id);
    }

    // 3. running turn 时，deleteWorktree: true 必须拒绝并报 standaloneWorktreeTurnRunning
    database
        .connection
        .execute(
            "UPDATE agent_sessions SET status = 'running', is_turn_running = 1 WHERE id = ?1",
            params![started.session_id],
        )
        .expect("mark turn running");
    let record = AgentSessionRepository::new(&database.connection)
        .find_by_id(started.session_id)
        .expect("find")
        .expect("record");
    let wt_path = record.workspace_path.clone().expect("wt path");
    let wt_branch = record.workspace_branch.clone().expect("wt branch");

    let err = service
        .delete_standalone_session_with_runtime(
            DeleteAgentSessionInput {
                project_id: 1,
                session_id: started.session_id,
                delete_worktree: true,
            },
            Some(&pty),
            Some(&registry),
        )
        .expect_err("running turn must block worktree deletion");
    assert_eq!(err.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(err.reason.as_deref(), Some("standaloneWorktreeTurnRunning"));
    assert!(Path::new(&wt_path).is_dir());

    // 4. 关闭 turn 后：deleteWorktree: false 保留目录与分支
    database
        .connection
        .execute(
            "UPDATE agent_sessions SET is_turn_running = 0 WHERE id = ?1",
            params![started.session_id],
        )
        .expect("clear turn running");
    service
        .delete_standalone_session_with_runtime(
            DeleteAgentSessionInput {
                project_id: 1,
                session_id: started.session_id,
                delete_worktree: false,
            },
            Some(&pty),
            Some(&registry),
        )
        .expect("delete without worktree");
    assert!(Path::new(&wt_path).is_dir());
    assert!(branch_exists(&repo, &wt_branch).expect("branch kept"));

    // 5. 工作区目录已被外部删除时，deleteWorktree: true 仍清理残留分支并软删
    let started2 = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 101,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("main".to_string()),
                worktree_setup_command: None,
                model: None,
                title: None,
                initial_prompt: None,
                initial_attachments: None,
                request_id: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &factory,
        )
        .expect("start second standalone");
    let record2 = AgentSessionRepository::new(&database.connection)
        .find_by_id(started2.session_id)
        .expect("find2")
        .expect("record2");
    let wt_path2 = record2.workspace_path.expect("wt path 2");
    let wt_branch2 = record2.workspace_branch.expect("wt branch 2");
    fs::remove_dir_all(&wt_path2).expect("remove wt dir externally");

    service
        .delete_standalone_session_with_runtime(
            DeleteAgentSessionInput {
                project_id: 1,
                session_id: started2.session_id,
                delete_worktree: true,
            },
            Some(&pty),
            Some(&registry),
        )
        .expect("delete with missing dir succeeds");
    assert!(!branch_exists(&repo, &wt_branch2).expect("branch cleaned"));
    assert_eq!(
        AgentSessionRepository::new(&database.connection)
            .find_by_id(started2.session_id)
            .expect("find deleted"),
        None
    );
}

#[test]
fn standalone_switch_tui_to_json_uses_standalone_structured_log_path() {
    let _pty_guard = pty_test_lock();
    let pty = PtySessionManager::new();
    let temp = tempdir().expect("temp");
    let repo = temp.path().join("redwhisk");
    create_git_repo(&repo);
    let data_dir = temp.path().join("data");
    let database = seed_db(&data_dir, &repo.to_string_lossy());

    let script = temp.path().join("fake-codex-tui.sh");
    write_probe_script(&script);
    database
        .connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               104, 'Codex TUI', 'codex', ?1, 'project', 1, 'full-access', 1,
               '', '', 0, 'tui', 1
             )",
            params![script.to_string_lossy().to_string()],
        )
        .expect("insert tui profile");

    let service = build_service(&database.connection);
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = FakeFactory {
        sends: Arc::new(AtomicUsize::new(0)),
    };

    let started = service
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 104,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                model: None,
                title: None,
                initial_prompt: None,
                initial_attachments: None,
                request_id: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            &factory,
        )
        .expect("start standalone tui");
    assert!(pty.contains(started.session_id));

    let provider_session_id = "thread-standalone-tui-to-json";
    database
        .connection
        .execute(
            "UPDATE agent_sessions SET provider_session_id = ?1 WHERE id = ?2",
            params![provider_session_id, started.session_id],
        )
        .expect("set provider session id");

    let codex_home = temp.path().join("codex-home");
    let sessions_dir = codex_home.join("sessions/2026/12/01");
    fs::create_dir_all(&sessions_dir).expect("sessions dir");
    let rollout_path = sessions_dir.join(format!(
        "rollout-2026-12-01T00-00-00-{provider_session_id}.jsonl"
    ));
    let rollout_lines = [
        format!(r#"{{"type":"session_meta","payload":{{"id":"{provider_session_id}","cwd":"/tmp"}}}}"#),
        r#"{"type":"event_msg","payload":{"type":"item_completed","turn_id":"t1","item":{"type":"UserMessage","content":[{"type":"text","text":"standalone prompt"}]}}}"#.to_string(),
        r#"{"type":"event_msg","payload":{"type":"item_completed","turn_id":"t1","item":{"type":"AgentMessage","content":[{"type":"text","text":"standalone reply"}]}}}"#.to_string(),
    ];
    fs::write(&rollout_path, rollout_lines.join("\n")).expect("write rollout");

    let switched = service
        .switch_agent_session_display_mode(
            &data_dir,
            SwitchAgentSessionDisplayModeInput {
                project_id: 1,
                session_id: started.session_id,
            },
            &registry,
            &broadcaster,
            &pty,
            &factory,
            NativeSessionHomes {
                codex_home: Some(&codex_home),
                user_home: None,
            },
        )
        .expect("standalone switch tui to json");

    assert_eq!(switched.display_mode, "json");
    assert_eq!(switched.provider_session_id, provider_session_id);
    assert!(!pty.contains(started.session_id));
    assert!(registry.contains(started.session_id));

    let record = AgentSessionRepository::new(&database.connection)
        .find_by_id(started.session_id)
        .expect("find")
        .expect("record");
    assert_eq!(record.display_mode, "json");
    let expected_log_path =
        crate::features::agent_session::log_path::build_standalone_runtime_structured_log_path(
            &data_dir,
            1,
            record.number,
        )
        .expect("expected standalone structured log path");
    assert_eq!(record.log_path, expected_log_path);
    assert!(Path::new(&record.log_path).is_file());
    let jsonl = fs::read_to_string(&record.log_path).expect("read backfilled jsonl");
    assert!(jsonl.contains("standalone prompt"));
    assert!(jsonl.contains("standalone reply"));

    if let Some(handle) = registry.unregister(started.session_id) {
        handle.shutdown();
    }
}
