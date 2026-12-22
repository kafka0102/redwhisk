use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::params;

use super::service::AgentSessionService;
use super::skill_materialization_tests::{
    make_svc, run_git, seed_managed_and_local_skills, setup_env, CapturingFactory,
};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::{PtyExitStatus, PtySessionManager};
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::materialization::session_control_dir;
use crate::db::agent_profile_repository::AgentProfileRepository;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::IssueService;
use crate::types::agent_session::{
    DeleteAgentSessionInput, StartStandaloneAgentSessionInput, WorkspaceMode, WorktreeOwner,
};
use crate::types::agent_session_standalone_complete::CompleteStandaloneAgentSessionInput;
use crate::types::issue::{AdvanceIssueStatusInput, IssueStatus};
use crate::types::issue_completion::DirtyWorkspaceOption;
use crate::types::managed_skill::SkillDeliveryMode;

#[test]
fn current_branch_claude_codex_and_launch_failure_rollback_work_end_to_end() {
    let env = setup_env();
    let (m_id, _) = seed_managed_and_local_skills(&env);
    fs::create_dir_all(env._root.path().join(".codex")).unwrap();
    fs::write(
        env._root.path().join(".codex/config.toml"),
        "model = \"gpt-5\"\n",
    )
    .unwrap();

    let svc = make_svc(&env.conn);
    let pty = PtySessionManager::new();
    let reg = AgentSessionRegistry::new();
    let bc = AgentEventBroadcaster::new();

    // 1. CurrentBranch skips materialization
    let f_cb = CapturingFactory::new(false);
    let cb = svc
        .start_standalone_agent_session(
            &env.data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 1,
                workspace_mode: Some(WorkspaceMode::CurrentBranch),
                skill_ids: vec![m_id],
                ..Default::default()
            },
            &pty,
            &reg,
            &bc,
            &f_cb,
        )
        .expect("current branch");
    assert!(f_cb.captured.lock().unwrap()[0]
        .spawn_overrides
        .extra_args
        .is_empty());
    assert!(svc
        .list_session_skill_receipts(cb.session_id)
        .unwrap()
        .receipts
        .is_empty());
    assert!(run_git(&env.repo_dir, &["status", "--porcelain"], &[])
        .trim()
        .is_empty());

    // 2. Claude + Worktree -> --plugin-dir + pointer_cli receipt
    let f_cl = CapturingFactory::new(false);
    let cl = svc
        .start_standalone_agent_session(
            &env.data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 1,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("main".into()),
                skill_ids: vec![m_id],
                ..Default::default()
            },
            &pty,
            &reg,
            &bc,
            &f_cl,
        )
        .expect("claude worktree");
    let cl_req = &f_cl.captured.lock().unwrap()[0];
    assert_eq!(cl_req.spawn_overrides.extra_args[0], "--plugin-dir");
    assert!(Path::new(&cl_req.spawn_overrides.extra_args[1])
        .join(".claude-plugin/plugin.json")
        .is_file());
    assert!(
        run_git(&PathBuf::from(&cl_req.cwd), &["status", "--porcelain"], &[])
            .trim()
            .is_empty()
    );
    let receipts = svc
        .list_session_skill_receipts(cl.session_id)
        .unwrap()
        .receipts;
    assert_eq!(receipts.len(), 1);
    assert_eq!(receipts[0].delivery_mode, SkillDeliveryMode::PointerCli);
    assert!(receipts[0].verified);

    // 3. Codex + Worktree -> CODEX_HOME + codex_home receipt
    let f_cx = CapturingFactory::new(false);
    let cx = svc
        .start_standalone_agent_session(
            &env.data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 2,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("main".into()),
                skill_ids: vec![m_id],
                ..Default::default()
            },
            &pty,
            &reg,
            &bc,
            &f_cx,
        )
        .expect("codex worktree");
    let cx_req = &f_cx.captured.lock().unwrap()[0];
    assert_eq!(cx_req.spawn_overrides.extra_env[0].0, "CODEX_HOME");
    assert!(Path::new(&cx_req.spawn_overrides.extra_env[0].1)
        .join("config.toml")
        .is_file());
    assert!(Path::new(&cx_req.spawn_overrides.extra_env[0].1)
        .join("skills/managed-a/SKILL.md")
        .is_file());
    assert_eq!(
        svc.list_session_skill_receipts(cx.session_id)
            .unwrap()
            .receipts[0]
            .delivery_mode,
        SkillDeliveryMode::CodexHome
    );

    // 4. Launch failure auto-rolls back control_dir + worktree fallback + receipts
    let f_fail = CapturingFactory::new(true);
    svc.start_standalone_agent_session(
        &env.data_dir,
        StartStandaloneAgentSessionInput {
            project_id: 1,
            agent_profile_id: 3,
            workspace_mode: Some(WorkspaceMode::Worktree),
            target_branch: Some("main".into()),
            skill_ids: vec![m_id],
            ..Default::default()
        },
        &pty,
        &reg,
        &bc,
        &f_fail,
    )
    .expect_err("forced start fail");
    let failed_req = &f_fail.captured.lock().unwrap()[0];
    assert!(!session_control_dir(&env.data_dir, failed_req.session_id).exists());
    assert!(svc
        .list_session_skill_receipts(failed_req.session_id)
        .is_err());

    // 5. Complete & delete rollback control_dir
    svc.complete_standalone_agent_session(
        &env.data_dir,
        CompleteStandaloneAgentSessionInput {
            project_id: 1,
            session_id: cl.session_id,
            dirty_decision: Some(DirtyWorkspaceOption::Skip),
            ignore_dirty: Some(true),
            branch_name: None,
            actual_path: None,
            continue_after_commit: None,
            worktree_cleanup_decision: Some(false),
        },
        &pty,
        &reg,
        None,
    )
    .expect("complete standalone");
    assert!(!session_control_dir(&env.data_dir, cl.session_id).exists());
    svc.delete_standalone_session_with_runtime(
        DeleteAgentSessionInput {
            project_id: 1,
            session_id: cx.session_id,
            delete_worktree: false,
        },
        Some(&pty),
        Some(&reg),
    )
    .expect("delete standalone");
    assert!(!session_control_dir(&env.data_dir, cx.session_id).exists());
}

#[test]
fn issue_shared_worktree_and_seven_stage_cancelled_rollback_preserve_active_sibling() {
    let env = setup_env();
    let (m_id, _) = seed_managed_and_local_skills(&env);
    env.conn
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (10, 1, 1, 'Issue 10', '', 'backlog', 1, 1, 0)",
            [],
        )
        .unwrap();
    let svc = make_svc(&env.conn);
    let pty = PtySessionManager::new();
    let reg = AgentSessionRegistry::new();
    let bc = AgentEventBroadcaster::new();
    let sa1 = svc
        .start_standalone_agent_session(
            &env.data_dir,
            StartStandaloneAgentSessionInput {
                project_id: 1,
                agent_profile_id: 3,
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("main".into()),
                skill_ids: vec![m_id],
                ..Default::default()
            },
            &pty,
            &reg,
            &bc,
            &CapturingFactory::new(false),
        )
        .unwrap();
    let wt_path = AgentSessionRepository::new(&env.conn)
        .find_by_id(sa1.session_id)
        .unwrap()
        .unwrap()
        .workspace_path
        .unwrap();
    assert!(Path::new(&wt_path)
        .join(".opencode/skills/managed-a/SKILL.md")
        .is_file());

    AgentSessionService::record_session_termination_in_data_dir(
        &env.data_dir,
        sa1.session_id,
        PtyExitStatus { exit_code: Some(0) },
    )
    .unwrap();
    assert!(!Path::new(&wt_path)
        .join(".opencode/skills/managed-a")
        .exists());
    assert!(
        run_git(Path::new(&wt_path), &["status", "--porcelain"], &[])
            .trim()
            .is_empty()
    );

    let fake_launch = super::service::SessionLaunchContext {
        profile: AgentProfileRepository::new(&env.conn)
            .find_profile_by_id(4)
            .unwrap()
            .unwrap(),
        working_dir: wt_path.clone(),
        log_path: env.data_dir.join("s.log").to_string_lossy().into(),
        command_snapshot: "grok".into(),
        started_at: 1,
        workspace_mode: WorkspaceMode::Worktree,
        target_branch: Some("main".into()),
        workspace_branch: Some("b".into()),
        workspace_path: Some(wt_path.clone()),
        origin_branch: Some("main".into()),
        worktree_owner: WorktreeOwner::Redwhisk,
        worktree_root_path: None,
        worktree_setup_command: None,
        reused_existing_worktree: false,
    };
    for (sid, num, kind) in [(777, 2, "single_execution"), (778, 3, "subagent")] {
        env.conn
            .execute(
                "INSERT INTO agent_sessions (id, project_id, issue_id, agent_profile_id, status, attention, working_dir, command_snapshot, prompt_snapshot, workspace_mode, workspace_path, log_path, last_active_at, started_at, number, session_kind)
                 VALUES (?1, 1, 10, 4, 'running', 'none', ?2, 'grok', 'hi', 'worktree', ?2, '/tmp/s.log', 1, 1, ?3, ?4)",
                params![sid, wt_path, num, kind],
            )
            .unwrap();
        svc.materialize_structured_skills(&env.data_dir, sid, &fake_launch, &[m_id], None)
            .unwrap();
    }
    assert!(Path::new(&wt_path)
        .join(".grok/skills/managed-a/SKILL.md")
        .is_file());
    AgentSessionService::record_session_termination_in_data_dir(
        &env.data_dir,
        778,
        PtyExitStatus { exit_code: Some(0) },
    )
    .unwrap();
    assert!(
        Path::new(&wt_path)
            .join(".grok/skills/managed-a/SKILL.md")
            .is_file(),
        "S1 still running must keep fallback"
    );
    assert!(!session_control_dir(&env.data_dir, 778).exists());

    let issue_svc = IssueService::new(
        IssueRepository::new(&env.conn),
        ProjectRepository::new(&env.conn),
    );
    issue_svc
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id: 1,
            issue_id: 10,
            target_status: IssueStatus::Cancelled,
            skip_remote_close: false,
        })
        .unwrap();
    assert!(!Path::new(&wt_path).join(".grok/skills/managed-a").exists());
    assert!(!session_control_dir(&env.data_dir, 777).exists());
    assert!(
        run_git(Path::new(&wt_path), &["status", "--porcelain"], &[])
            .trim()
            .is_empty()
    );
}
