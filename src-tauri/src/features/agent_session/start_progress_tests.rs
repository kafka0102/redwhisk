use std::fs;
use std::sync::{Arc, Mutex};

use serde_json::json;
use tempfile::tempdir;

use super::multi_session_launch_tests::{
    base_input, init_git_repo, make_service, seed_issue, setup_db,
};
use super::start_progress::{
    format_git_worktree_add_command, notify_issue_session_start_progress,
    notify_standalone_session_start_progress,
};
use crate::types::agent_session::{
    IssueSessionStartProgressEvent, IssueSessionStartProgressPhase,
    StandaloneSessionStartProgressEvent, StartStandaloneAgentSessionInput, WorkspaceMode,
};

#[test]
fn format_git_worktree_add_command_handles_plain_spaces_single_quotes_and_empty() {
    assert_eq!(
        format_git_worktree_add_command("issue-486-redwhisk", "../wt/issue-486", "main"),
        "git worktree add -B issue-486-redwhisk ../wt/issue-486 main"
    );
    assert_eq!(
        format_git_worktree_add_command("issue-486", "/tmp/my wt/issue-486", "main"),
        "git worktree add -B issue-486 '/tmp/my wt/issue-486' main"
    );
    assert_eq!(
        format_git_worktree_add_command("feat/a'b", "/tmp/o'hara wt/1", "main"),
        "git worktree add -B 'feat/a'\\''b' '/tmp/o'\\''hara wt/1' main"
    );
    assert_eq!(
        format_git_worktree_add_command("", "/tmp/wt$1", "main"),
        "git worktree add -B '' '/tmp/wt$1' main"
    );
    assert_eq!(
        format_git_worktree_add_command("v1:2/a_b.c-d", "/tmp/wt_1", "origin/main"),
        "git worktree add -B v1:2/a_b.c-d /tmp/wt_1 origin/main"
    );
}

#[test]
fn notify_helpers_serialize_optional_command_and_skip_blank_request_id() {
    let issue_events = Arc::new(Mutex::new(Vec::<IssueSessionStartProgressEvent>::new()));
    let issue_sink_ref = Arc::clone(&issue_events);
    let issue_sink = move |event: IssueSessionStartProgressEvent| {
        issue_sink_ref.lock().unwrap().push(event);
    };

    notify_issue_session_start_progress(
        Some(&issue_sink),
        7,
        42,
        IssueSessionStartProgressPhase::CreatingWorktree,
        Some("git worktree add -B b p main".to_string()),
    );
    notify_issue_session_start_progress(
        Some(&issue_sink),
        7,
        42,
        IssueSessionStartProgressPhase::StartingSession,
        None,
    );

    let recorded_issue = issue_events.lock().unwrap().clone();
    assert_eq!(recorded_issue.len(), 2);
    assert_eq!(
        serde_json::to_value(&recorded_issue[0]).unwrap(),
        json!({
            "projectId": 7,
            "issueId": 42,
            "phase": "creating_worktree",
            "command": "git worktree add -B b p main"
        })
    );
    let no_cmd_issue = serde_json::to_value(&recorded_issue[1]).unwrap();
    assert_eq!(
        no_cmd_issue,
        json!({
            "projectId": 7,
            "issueId": 42,
            "phase": "starting_session"
        })
    );
    assert!(!no_cmd_issue.as_object().unwrap().contains_key("command"));

    let standalone_events = Arc::new(Mutex::new(Vec::<StandaloneSessionStartProgressEvent>::new()));
    let standalone_sink_ref = Arc::clone(&standalone_events);
    let standalone_sink = move |event: StandaloneSessionStartProgressEvent| {
        standalone_sink_ref.lock().unwrap().push(event);
    };

    notify_standalone_session_start_progress(
        Some(&standalone_sink),
        None,
        3,
        IssueSessionStartProgressPhase::CreatingWorktree,
        Some("ignored".to_string()),
    );
    notify_standalone_session_start_progress(
        Some(&standalone_sink),
        Some("   "),
        3,
        IssueSessionStartProgressPhase::CreatingWorktree,
        Some("ignored".to_string()),
    );
    notify_standalone_session_start_progress(
        Some(&standalone_sink),
        Some(" req-9 "),
        3,
        IssueSessionStartProgressPhase::RunningSetupCommand,
        Some("npm ci".to_string()),
    );
    notify_standalone_session_start_progress(
        Some(&standalone_sink),
        Some("req-9"),
        3,
        IssueSessionStartProgressPhase::StartingSession,
        None,
    );

    let recorded_standalone = standalone_events.lock().unwrap().clone();
    assert_eq!(recorded_standalone.len(), 2);
    assert_eq!(
        serde_json::to_value(&recorded_standalone[0]).unwrap(),
        json!({
            "requestId": "req-9",
            "projectId": 3,
            "phase": "running_setup_command",
            "command": "npm ci"
        })
    );
    let no_cmd_standalone = serde_json::to_value(&recorded_standalone[1]).unwrap();
    assert!(!no_cmd_standalone
        .as_object()
        .unwrap()
        .contains_key("command"));
}

#[test]
fn prepare_issue_session_launch_emits_real_commands_for_worktree_and_current_branch() {
    let temp = tempdir().expect("tempdir");
    let repo_dir = temp.path().join("repo with spaces");
    init_git_repo(&repo_dir);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");

    let conn = setup_db(&repo_dir);
    seed_issue(&conn, 1, 10, "backlog");
    seed_issue(&conn, 1, 11, "backlog");
    let svc = make_service(&conn);

    let wt_events = Arc::new(Mutex::new(Vec::<IssueSessionStartProgressEvent>::new()));
    let wt_sink_ref = Arc::clone(&wt_events);
    let wt_sink = move |event: IssueSessionStartProgressEvent| {
        wt_sink_ref.lock().unwrap().push(event);
    };

    let mut wt_input = base_input(10);
    wt_input.workspace_mode = Some(WorkspaceMode::Worktree);
    wt_input.target_branch = Some("main".to_string());
    wt_input.worktree_setup_command = Some("  echo setup-ok  ".to_string());
    let wt_launch = svc
        .prepare_issue_session_launch(&data_dir, &wt_input, Some(&wt_sink))
        .expect("prepare issue worktree launch");

    let expected_cmd = format_git_worktree_add_command(
        wt_launch
            .workspace_branch
            .as_deref()
            .expect("workspace branch"),
        wt_launch.workspace_path.as_deref().expect("workspace path"),
        "main",
    );
    assert!(expected_cmd.starts_with("git worktree add -B "));
    assert_eq!(
        wt_events.lock().unwrap().clone(),
        vec![
            IssueSessionStartProgressEvent {
                project_id: 1,
                issue_id: 10,
                phase: IssueSessionStartProgressPhase::CreatingWorktree,
                command: Some(expected_cmd),
            },
            IssueSessionStartProgressEvent {
                project_id: 1,
                issue_id: 10,
                phase: IssueSessionStartProgressPhase::RunningSetupCommand,
                command: Some("echo setup-ok".to_string()),
            },
            IssueSessionStartProgressEvent {
                project_id: 1,
                issue_id: 10,
                phase: IssueSessionStartProgressPhase::StartingSession,
                command: None,
            },
        ]
    );

    let cb_events = Arc::new(Mutex::new(Vec::<IssueSessionStartProgressEvent>::new()));
    let cb_sink_ref = Arc::clone(&cb_events);
    let cb_sink = move |event: IssueSessionStartProgressEvent| {
        cb_sink_ref.lock().unwrap().push(event);
    };
    let mut cb_input = base_input(11);
    cb_input.workspace_mode = Some(WorkspaceMode::CurrentBranch);
    cb_input.worktree_setup_command = Some("echo ignored".to_string());
    svc.prepare_issue_session_launch(&data_dir, &cb_input, Some(&cb_sink))
        .expect("prepare current branch launch");
    assert!(cb_events.lock().unwrap().is_empty());
}

#[test]
fn prepare_standalone_session_launch_emits_real_commands_and_deduplicated_path() {
    let temp = tempdir().expect("tempdir");
    let repo_dir = temp.path().join("repo");
    init_git_repo(&repo_dir);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");

    // 预占首选目录，验证 progress 里的命令与实际 -1 去重路径一致。
    let colliding = temp.path().join("repo.worktrees").join("session-1-repo");
    fs::create_dir_all(&colliding).expect("precreate colliding worktree dir");

    let conn = setup_db(&repo_dir);
    let svc = make_service(&conn);
    let events = Arc::new(Mutex::new(Vec::<StandaloneSessionStartProgressEvent>::new()));
    let sink_ref = Arc::clone(&events);
    let sink = move |event: StandaloneSessionStartProgressEvent| {
        sink_ref.lock().unwrap().push(event);
    };

    let launch = svc
        .prepare_standalone_session_launch(
            &data_dir,
            &StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 101,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("main".to_string()),
                worktree_setup_command: Some("  touch sa_setup.txt  ".to_string()),
                model: None,
                title: None,
                initial_prompt: None,
                initial_attachments: None,
                request_id: Some("req-sa-1".to_string()),
                ..Default::default()
            },
            Some(&sink),
        )
        .expect("prepare standalone launch");

    let actual_path = launch.workspace_path.as_deref().expect("workspace path");
    assert!(
        actual_path.ends_with("session-1-repo-1"),
        "expected -1 deduplicated path, got {actual_path}"
    );
    let expected_cmd = format_git_worktree_add_command(
        launch.workspace_branch.as_deref().expect("branch"),
        actual_path,
        "main",
    );
    assert_eq!(
        events.lock().unwrap().clone(),
        vec![
            StandaloneSessionStartProgressEvent {
                request_id: "req-sa-1".to_string(),
                project_id: 1,
                phase: IssueSessionStartProgressPhase::CreatingWorktree,
                command: Some(expected_cmd),
            },
            StandaloneSessionStartProgressEvent {
                request_id: "req-sa-1".to_string(),
                project_id: 1,
                phase: IssueSessionStartProgressPhase::RunningSetupCommand,
                command: Some("touch sa_setup.txt".to_string()),
            },
            StandaloneSessionStartProgressEvent {
                request_id: "req-sa-1".to_string(),
                project_id: 1,
                phase: IssueSessionStartProgressPhase::StartingSession,
                command: None,
            },
        ]
    );
}
