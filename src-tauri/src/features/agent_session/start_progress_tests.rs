use std::fs;
use std::sync::Mutex;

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
    IssueSessionStartProgressEvent, IssueSessionStartProgressPhase, ProjectGitBranchListInput,
    StandaloneSessionStartProgressEvent, StartAgentSessionInput, StartStandaloneAgentSessionInput,
    WorkspaceMode,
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
    use IssueSessionStartProgressPhase as Phase;

    let issue_events = Mutex::new(Vec::<IssueSessionStartProgressEvent>::new());
    let issue_sink = |event| issue_events.lock().unwrap().push(event);
    notify_issue_session_start_progress(
        Some(&issue_sink),
        7,
        42,
        Phase::CopyingWorktreeIncludes,
        Some(".worktreeinclude".to_string()),
    );
    notify_issue_session_start_progress(Some(&issue_sink), 7, 42, Phase::StartingSession, None);

    let recorded_issue = issue_events.into_inner().unwrap();
    assert_eq!(
        serde_json::to_value(&recorded_issue).unwrap(),
        json!([
            { "projectId": 7, "issueId": 42, "phase": "copying_worktree_includes", "command": ".worktreeinclude" },
            { "projectId": 7, "issueId": 42, "phase": "starting_session" }
        ])
    );

    let standalone_events = Mutex::new(Vec::<StandaloneSessionStartProgressEvent>::new());
    let standalone_sink = |event| standalone_events.lock().unwrap().push(event);
    notify_standalone_session_start_progress(
        Some(&standalone_sink),
        None,
        3,
        Phase::CreatingWorktree,
        Some("ignored".to_string()),
    );
    notify_standalone_session_start_progress(
        Some(&standalone_sink),
        Some("   "),
        3,
        Phase::CreatingWorktree,
        Some("ignored".to_string()),
    );
    notify_standalone_session_start_progress(
        Some(&standalone_sink),
        Some(" req-9 "),
        3,
        Phase::RunningSetupCommand,
        Some("npm ci".to_string()),
    );
    notify_standalone_session_start_progress(
        Some(&standalone_sink),
        Some("req-9"),
        3,
        Phase::StartingSession,
        None,
    );

    let recorded_standalone = standalone_events.into_inner().unwrap();
    assert_eq!(
        serde_json::to_value(&recorded_standalone).unwrap(),
        json!([
            { "requestId": "req-9", "projectId": 3, "phase": "running_setup_command", "command": "npm ci" },
            { "requestId": "req-9", "projectId": 3, "phase": "starting_session" }
        ])
    );
}

type PhaseCmdList = Vec<(IssueSessionStartProgressPhase, Option<String>)>;

fn run_issue_launch_phases(
    svc: &super::service::AgentSessionService<'_>,
    data_dir: &std::path::Path,
    input: &StartAgentSessionInput,
) -> (super::service::SessionLaunchContext, PhaseCmdList) {
    let events = Mutex::new(Vec::<IssueSessionStartProgressEvent>::new());
    let sink = |e| events.lock().unwrap().push(e);
    let launch = svc
        .prepare_issue_session_launch(data_dir, input, Some(&sink))
        .expect("prepare issue launch");
    let recorded = events
        .into_inner()
        .unwrap()
        .into_iter()
        .map(|e| {
            assert_eq!(
                (e.project_id, e.issue_id),
                (input.project_id, input.issue_id)
            );
            (e.phase, e.command)
        })
        .collect();
    (launch, recorded)
}

fn run_standalone_launch_phases(
    svc: &super::service::AgentSessionService<'_>,
    data_dir: &std::path::Path,
    input: &StartStandaloneAgentSessionInput,
) -> (super::service::SessionLaunchContext, PhaseCmdList) {
    let events = Mutex::new(Vec::<StandaloneSessionStartProgressEvent>::new());
    let sink = |e| events.lock().unwrap().push(e);
    let launch = svc
        .prepare_standalone_session_launch(data_dir, input, Some(&sink))
        .expect("prepare standalone launch");
    let recorded = events
        .into_inner()
        .unwrap()
        .into_iter()
        .map(|e| {
            assert_eq!(e.project_id, input.project_id);
            assert_eq!(Some(e.request_id.as_str()), input.request_id.as_deref());
            (e.phase, e.command)
        })
        .collect();
    (launch, recorded)
}

fn wt_add_cmd(launch: &super::service::SessionLaunchContext) -> String {
    format_git_worktree_add_command(
        launch.workspace_branch.as_deref().unwrap(),
        launch.workspace_path.as_deref().unwrap(),
        "main",
    )
}

fn assert_phase_cmds(
    actual: &[(IssueSessionStartProgressPhase, Option<String>)],
    expected: &[(IssueSessionStartProgressPhase, Option<&str>)],
) {
    let actual_ref: Vec<_> = actual.iter().map(|(p, c)| (*p, c.as_deref())).collect();
    assert_eq!(actual_ref, expected);
}

#[test]
fn prepare_issue_session_launch_emits_real_commands_for_worktree_and_current_branch() {
    use IssueSessionStartProgressPhase as Phase;

    let temp = tempdir().expect("tempdir");
    let repo_dir = temp.path().join("repo with spaces");
    init_git_repo(&repo_dir);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");

    let conn = setup_db(&repo_dir);
    seed_issue(&conn, 1, 10, "backlog");
    seed_issue(&conn, 1, 11, "backlog");
    let svc = make_service(&conn);

    let mut wt_input = base_input(10);
    wt_input.workspace_mode = Some(WorkspaceMode::Worktree);
    wt_input.target_branch = Some("main".to_string());
    wt_input.worktree_setup_command = Some("  echo setup-ok  ".to_string());
    let (wt_launch, wt_phases) = run_issue_launch_phases(&svc, &data_dir, &wt_input);
    let expected_cmd = wt_add_cmd(&wt_launch);
    assert!(expected_cmd.starts_with("git worktree add -B "));
    assert_phase_cmds(
        &wt_phases,
        &[
            (Phase::CreatingWorktree, Some(expected_cmd.as_str())),
            (Phase::RunningSetupCommand, Some("echo setup-ok")),
            (Phase::StartingSession, None),
        ],
    );

    let mut cb_input = base_input(11);
    cb_input.workspace_mode = Some(WorkspaceMode::CurrentBranch);
    cb_input.worktree_setup_command = Some("echo ignored".to_string());
    let (_, cb_phases) = run_issue_launch_phases(&svc, &data_dir, &cb_input);
    assert!(cb_phases.is_empty());
}

#[test]
fn prepare_standalone_session_launch_emits_real_commands_and_deduplicated_path() {
    use IssueSessionStartProgressPhase as Phase;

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
    let (launch, sa_phases) = run_standalone_launch_phases(
        &svc,
        &data_dir,
        &StartStandaloneAgentSessionInput {
            project_id: 1,
            agent_profile_id: 101,
            workspace_mode: Some(WorkspaceMode::Worktree),
            target_branch: Some("main".to_string()),
            worktree_setup_command: Some("  touch sa_setup.txt  ".to_string()),
            request_id: Some("req-sa-1".to_string()),
            ..Default::default()
        },
    );

    let actual_path = launch.workspace_path.as_deref().expect("workspace path");
    assert!(
        actual_path.ends_with("session-1-repo-1"),
        "expected -1 deduplicated path, got {actual_path}"
    );
    let expected_cmd = wt_add_cmd(&launch);
    assert_phase_cmds(
        &sa_phases,
        &[
            (Phase::CreatingWorktree, Some(expected_cmd.as_str())),
            (Phase::RunningSetupCommand, Some("touch sa_setup.txt")),
            (Phase::StartingSession, None),
        ],
    );
}

#[test]
fn prepare_launches_and_branch_list_reflect_worktreeinclude_presence() {
    use IssueSessionStartProgressPhase as Phase;

    let temp = tempdir().expect("tempdir");
    let repo_dir = temp.path().join("repo");
    init_git_repo(&repo_dir);
    let data_dir = temp.path().join("data");
    fs::create_dir_all(&data_dir).expect("data dir");

    let conn = setup_db(&repo_dir);
    seed_issue(&conn, 1, 20, "backlog");
    seed_issue(&conn, 1, 21, "backlog");
    let svc = make_service(&conn);

    let probe = || {
        svc.get_project_git_branches(ProjectGitBranchListInput { project_id: 1 })
            .unwrap()
    };
    assert!(!probe().has_worktree_include);
    fs::create_dir_all(repo_dir.join(".worktreeinclude")).unwrap();
    assert!(!probe().has_worktree_include);
    fs::remove_dir(repo_dir.join(".worktreeinclude")).unwrap();

    fs::write(repo_dir.join(".gitignore"), ".env\n").unwrap();
    fs::write(repo_dir.join(".worktreeinclude"), ".env\n").unwrap();
    fs::write(repo_dir.join(".env"), "WT_INC=1\n").unwrap();
    assert!(probe().has_worktree_include);

    for (issue_id, setup_cmd, has_setup) in [(20, Some("test -f .env"), true), (21, None, false)] {
        let mut wt_input = base_input(issue_id);
        wt_input.workspace_mode = Some(WorkspaceMode::Worktree);
        wt_input.target_branch = Some("main".to_string());
        wt_input.worktree_setup_command = setup_cmd.map(str::to_string);
        let (wt_launch, issue_phases) = run_issue_launch_phases(&svc, &data_dir, &wt_input);
        let expected_wt_cmd = wt_add_cmd(&wt_launch);
        let mut expected = vec![
            (Phase::CreatingWorktree, Some(expected_wt_cmd.as_str())),
            (Phase::CopyingWorktreeIncludes, Some(".worktreeinclude")),
        ];
        if has_setup {
            expected.push((Phase::RunningSetupCommand, Some("test -f .env")));
        }
        expected.push((Phase::StartingSession, None));
        assert_phase_cmds(&issue_phases, &expected);
    }

    let (sa_launch, sa_phases) = run_standalone_launch_phases(
        &svc,
        &data_dir,
        &StartStandaloneAgentSessionInput {
            project_id: 1,
            agent_profile_id: 101,
            workspace_mode: Some(WorkspaceMode::Worktree),
            target_branch: Some("main".to_string()),
            request_id: Some("req-inc-1".to_string()),
            ..Default::default()
        },
    );
    let expected_sa_cmd = wt_add_cmd(&sa_launch);
    assert_phase_cmds(
        &sa_phases,
        &[
            (Phase::CreatingWorktree, Some(expected_sa_cmd.as_str())),
            (Phase::CopyingWorktreeIncludes, Some(".worktreeinclude")),
            (Phase::StartingSession, None),
        ],
    );
}
