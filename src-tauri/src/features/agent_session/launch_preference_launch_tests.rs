use std::ffi::OsString;
use std::fs;
use std::path::Path;

use tempfile::tempdir;

use super::launch_preference_test_support::{
    build_service, create_git_repo, open_db, seed_project_and_profiles, write_sleep_script,
    FakeFactory, TestEnvGuard,
};
use super::read_last_used_agent_launch_from_connection;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::command_detector::pin_test_interactive_shell_path;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::features::agent_session::launch_preference_commands::get_last_used_agent_launch_in_data_dir;
use crate::types::agent_launch_preference::LastUsedAgentLaunchPreference;
use crate::types::agent_session::{
    StartAgentSessionInput, StartStandaloneAgentSessionInput, WorkspaceMode,
};

#[test]
fn start_standalone_json_and_tui_record_last_used_agent_launch() {
    let _pty_guard = pty_test_lock();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let temp = tempdir().expect("temp");
    let shell_home = temp.path().join("shell-home");
    fs::create_dir_all(&shell_home).expect("shell home");
    let _env = TestEnvGuard::set(&[
        ("SHELL", Path::new("/bin/zsh")),
        ("ZDOTDIR", &shell_home),
        ("HOME", &shell_home),
    ]);
    let data_dir = temp.path().join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("data dir");
    fs::create_dir_all(temp.path().join(".codex")).expect("codex dir");
    fs::write(
        temp.path().join(".codex/config.toml"),
        "model = \"gpt-5.5\"\n",
    )
    .expect("cfg");
    let repo = temp.path().join("repo");
    create_git_repo(&repo);
    let script = temp.path().join("fake-tui.sh");
    write_sleep_script(&script);

    let db = open_db(&data_dir);
    seed_project_and_profiles(&db.connection, &repo, &script);
    let svc = build_service(&db.connection);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = FakeFactory { fail_start: false };

    let json_started = svc
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 101,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                model: Some("  gpt-6-astra  ".to_string()),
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
        .expect("start json standalone");
    assert!(registry.contains(json_started.session_id));
    assert_eq!(
        get_last_used_agent_launch_in_data_dir(&data_dir).expect("read after json"),
        LastUsedAgentLaunchPreference {
            agent_profile_id: Some(101),
            model_id: Some("gpt-6-astra".to_string()),
        }
    );

    let tui_started = svc
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 102,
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
        .expect("start tui standalone");
    let _ = pty.kill_and_wait(tui_started.session_id);
    assert_eq!(
        get_last_used_agent_launch_in_data_dir(&data_dir).expect("read after tui"),
        LastUsedAgentLaunchPreference {
            agent_profile_id: Some(102),
            model_id: Some("gpt-5.5".to_string()),
        }
    );

    // 无模型目录的 provider（DeepSeek）未指定 model 时 model_id 落盘为 None
    let deepseek_started = svc
        .start_standalone_agent_session(
            &data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 103,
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
        .expect("start deepseek standalone");
    assert!(registry.contains(deepseek_started.session_id));
    assert_eq!(
        get_last_used_agent_launch_in_data_dir(&data_dir).expect("read after deepseek"),
        LastUsedAgentLaunchPreference {
            agent_profile_id: Some(103),
            model_id: None,
        }
    );
}

#[test]
fn start_issue_session_records_and_failed_starts_preserve_last_used_agent_launch() {
    let _pty_guard = pty_test_lock();
    let _pin =
        pin_test_interactive_shell_path(Some(OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")));
    let temp = tempdir().expect("temp");
    let shell_home = temp.path().join("shell-home");
    fs::create_dir_all(&shell_home).expect("shell home");
    let _env = TestEnvGuard::set(&[
        ("SHELL", Path::new("/bin/zsh")),
        ("ZDOTDIR", &shell_home),
        ("HOME", &shell_home),
    ]);
    let data_dir = temp.path().join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("data dir");
    let repo = temp.path().join("repo");
    create_git_repo(&repo);
    let script = temp.path().join("fake-tui.sh");
    write_sleep_script(&script);

    let db = open_db(&data_dir);
    seed_project_and_profiles(&db.connection, &repo, &script);
    let svc = build_service(&db.connection);
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();

    let issue_started = svc
        .start_agent_session_with_runtime_progress(
            &data_dir,
            StartAgentSessionInput {
                model: Some("gpt-5.6-sol".to_string()),
                project_id: 1,
                issue_id: 11,
                agent_profile_id: 102,
                prompt_snapshot: "fix issue".to_string(),
                workflow_skill_name: None,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                target_branch: None,
                worktree_setup_command: None,
                ..Default::default()
            },
            &pty,
            &registry,
            &broadcaster,
            None,
        )
        .expect("start issue tui");
    let _ = pty.kill_and_wait(issue_started.session_id);
    let expected = LastUsedAgentLaunchPreference {
        agent_profile_id: Some(102),
        model_id: Some("gpt-5.6-sol".to_string()),
    };
    assert_eq!(
        read_last_used_agent_launch_from_connection(&db.connection).expect("after issue"),
        expected
    );

    let failing_factory = FakeFactory { fail_start: true };
    svc.start_standalone_agent_session(
        &data_dir,
        StartStandaloneAgentSessionInput {
            project_id: 1,
            agent_profile_id: 101,
            workspace_mode: Some(WorkspaceMode::CurrentBranch),
            target_branch: None,
            worktree_setup_command: None,
            model: Some("should-not-save".to_string()),
            title: None,
            initial_prompt: None,
            initial_attachments: None,
            request_id: None,
            ..Default::default()
        },
        &pty,
        &registry,
        &broadcaster,
        &failing_factory,
    )
    .expect_err("failing factory must fail start");
    svc.start_standalone_agent_session(
        &data_dir,
        StartStandaloneAgentSessionInput {
            project_id: 999,
            agent_profile_id: 101,
            workspace_mode: None,
            target_branch: None,
            worktree_setup_command: None,
            model: Some("should-not-save".to_string()),
            title: None,
            initial_prompt: None,
            initial_attachments: None,
            request_id: None,
            ..Default::default()
        },
        &pty,
        &registry,
        &broadcaster,
        &failing_factory,
    )
    .expect_err("missing project must fail start");
    svc.start_agent_session_with_runtime_progress(
        &data_dir,
        StartAgentSessionInput {
            model: Some("should-not-save".to_string()),
            project_id: 1,
            issue_id: 999,
            agent_profile_id: 102,
            prompt_snapshot: "missing issue".to_string(),
            workflow_skill_name: None,
            workspace_mode: Some(WorkspaceMode::CurrentBranch),
            target_branch: None,
            worktree_setup_command: None,
            ..Default::default()
        },
        &pty,
        &registry,
        &broadcaster,
        None,
    )
    .expect_err("missing issue must fail start");
    assert_eq!(
        read_last_used_agent_launch_from_connection(&db.connection).expect("preserved"),
        expected
    );
}
