use std::fs;
use std::path::{Path, PathBuf};

use super::skill_materialization_tests::{
    make_svc, run_git, seed_managed_and_local_skills, setup_env, CapturingFactory,
};
use super::workflow_launch::InternalSessionLaunchExtras;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::materialization::fallback_manifest::worktree_manifests_dir;
use crate::agent_skill::materialization::session_control_dir;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::features::issue::IssueService;
use crate::types::agent_session::{
    StartAgentSessionInput, StartStandaloneAgentSessionInput, WorkspaceMode,
};
use crate::types::agent_session_standalone_complete::CompleteStandaloneAgentSessionInput;
use crate::types::issue_completion::{CompleteIssueFlowAction, CompleteIssueFlowInput};

fn commit_file(dir: &Path, rel: &str, content: &str, msg: &str) {
    let target = dir.join(rel);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).expect("create parent");
    }
    fs::write(&target, content).expect("write file");
    run_git(dir, &["add", "-f", rel], &[]);
    run_git(dir, &["commit", "-m", msg], &[]);
}

fn manifest_files(data_dir: &Path) -> Vec<PathBuf> {
    let dir = worktree_manifests_dir(data_dir);
    if !dir.is_dir() {
        return Vec::new();
    }
    fs::read_dir(dir)
        .expect("read manifests dir")
        .filter_map(|e| e.ok().map(|entry| entry.path()))
        .collect()
}

fn info_exclude_text(repo_dir: &Path) -> String {
    fs::read_to_string(repo_dir.join(".git/info/exclude")).unwrap_or_default()
}

#[test]
fn issue_completion_stages_antigravity_fallback_and_completes_without_ignore_dirty() {
    let env = setup_env();
    let (m_id, _) = seed_managed_and_local_skills(&env);
    env.conn
        .execute(
            "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, display_mode, del)
             VALUES (5, 'antigravity', 'antigravity', 'antigravity', 'global', NULL, 'full-access', 1, '', '', 'json', 0)",
            [],
        )
        .unwrap();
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
    let started = svc
        .start_agent_session_with_runtime_and_extras(
            &env.data_dir,
            StartAgentSessionInput {
                project_id: 1,
                issue_id: 10,
                agent_profile_id: 5,
                prompt_snapshot: "implement".into(),
                workspace_mode: Some(WorkspaceMode::Worktree),
                target_branch: Some("main".into()),
                worktree_setup_command: None,
                model: None,
                skill_ids: vec![m_id],
                workflow_skill_name: None,
                session_kind: None,
                parent_session_id: None,
                workflow_run_node_id: None,
                reuse_existing_worktree: false,
            },
            &pty,
            &reg,
            &bc,
            None,
            &InternalSessionLaunchExtras::default(),
            &CapturingFactory::new(false),
        )
        .expect("start antigravity issue session");

    let wt_path = AgentSessionRepository::new(&env.conn)
        .find_by_id(started.session_id)
        .unwrap()
        .unwrap()
        .workspace_path
        .unwrap();
    assert!(Path::new(&wt_path)
        .join(".agent/skills/managed-a/SKILL.md")
        .is_file());
    assert!(session_control_dir(&env.data_dir, started.session_id).exists());
    assert!(!manifest_files(&env.data_dir).is_empty());
    assert!(info_exclude_text(&env.repo_dir).contains(".agent/skills/managed-a"));

    commit_file(
        Path::new(&wt_path),
        "issue-feature.txt",
        "from issue\n",
        "issue commit",
    );
    commit_file(
        &env.repo_dir,
        ".agent/skills/managed-a/SKILL.md",
        "tracked on main\n",
        "main tracked skill",
    );

    let result = IssueService::complete_issue_flow_in_data_dir(
        &env.data_dir,
        CompleteIssueFlowInput {
            project_id: 1,
            issue_id: 10,
            dirty_decision: None,
            ignore_dirty: None,
            branch_name: None,
            actual_path: None,
            continue_after_commit: None,
            worktree_cleanup_decision: None,
            closeout_action: None,
            closeout_base: None,
            closeout_draft: None,
            remote_close_decision: None,
        },
        &pty,
        &reg,
    )
    .expect("complete issue flow");

    assert_eq!(result.action, CompleteIssueFlowAction::Completed);
    assert!(env.repo_dir.join("issue-feature.txt").is_file());
    assert!(!Path::new(&wt_path).exists());
    assert!(manifest_files(&env.data_dir).is_empty());
    assert!(!session_control_dir(&env.data_dir, started.session_id).exists());
    assert!(!env.data_dir.join("runtime/reconcile-staging").exists());
    let exclude_after = info_exclude_text(&env.repo_dir);
    assert!(!exclude_after.contains(".agent/skills/managed-a"));
    assert!(!exclude_after.contains("redwhisk-skill-materialization"));
}

#[test]
fn standalone_completion_succeeds_without_ignore_dirty_and_restores_on_block() {
    let env = setup_env();
    let (m_id, _) = seed_managed_and_local_skills(&env);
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
        .expect("start standalone 1");
    let wt1 = AgentSessionRepository::new(&env.conn)
        .find_by_id(sa1.session_id)
        .unwrap()
        .unwrap()
        .workspace_path
        .unwrap();
    assert!(Path::new(&wt1)
        .join(".opencode/skills/managed-a/SKILL.md")
        .is_file());

    commit_file(
        Path::new(&wt1),
        "standalone-feature.txt",
        "from standalone\n",
        "standalone commit",
    );
    commit_file(
        &env.repo_dir,
        ".opencode/skills/managed-a/SKILL.md",
        "tracked on main\n",
        "main tracked opencode skill",
    );

    let completed = svc
        .complete_standalone_agent_session(
            &env.data_dir,
            CompleteStandaloneAgentSessionInput {
                project_id: 1,
                session_id: sa1.session_id,
                dirty_decision: None,
                ignore_dirty: None,
                branch_name: None,
                actual_path: None,
                continue_after_commit: None,
                worktree_cleanup_decision: None,
            },
            &pty,
            &reg,
            None,
        )
        .expect("complete standalone 1");
    assert_eq!(completed.action, CompleteIssueFlowAction::Completed);
    assert!(completed.worktree_cleaned);
    assert!(env.repo_dir.join("standalone-feature.txt").is_file());
    assert!(!Path::new(&wt1).exists());
    assert!(manifest_files(&env.data_dir).is_empty());
    assert!(!session_control_dir(&env.data_dir, sa1.session_id).exists());
    assert!(!info_exclude_text(&env.repo_dir).contains("redwhisk-skill-materialization"));

    let sa2 = svc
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
        .expect("start standalone 2");
    let wt2 = AgentSessionRepository::new(&env.conn)
        .find_by_id(sa2.session_id)
        .unwrap()
        .unwrap()
        .workspace_path
        .unwrap();
    let exclude_before = info_exclude_text(&env.repo_dir);
    assert!(exclude_before.contains(".opencode/skills/managed-a"));

    commit_file(&env.repo_dir, "conflict.txt", "main\n", "main conflict");
    commit_file(Path::new(&wt2), "conflict.txt", "wt\n", "wt conflict");

    let blocked = svc
        .complete_standalone_agent_session(
            &env.data_dir,
            CompleteStandaloneAgentSessionInput {
                project_id: 1,
                session_id: sa2.session_id,
                dirty_decision: None,
                ignore_dirty: None,
                branch_name: None,
                actual_path: None,
                continue_after_commit: None,
                worktree_cleanup_decision: None,
            },
            &pty,
            &reg,
            None,
        )
        .expect("blocked standalone 2");
    assert_eq!(blocked.action, CompleteIssueFlowAction::Blocked);
    assert!(Path::new(&wt2)
        .join(".opencode/skills/managed-a/SKILL.md")
        .is_file());
    assert!(!manifest_files(&env.data_dir).is_empty());
    assert_eq!(info_exclude_text(&env.repo_dir), exclude_before);
    assert!(!env.data_dir.join("runtime/reconcile-staging").exists());
}
