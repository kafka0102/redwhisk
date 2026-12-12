use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use tempfile::TempDir;

use super::{
    materialize_session_skills, rollback_session_materialization, session_control_dir,
    MaterializeSessionSkillsRequest, SkillMaterializationSource,
};
use crate::agent_skill::managed::hash::compute_skill_dir_sha256;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::WorkspaceMode;
use crate::types::managed_skill::SkillDeliveryMode;
use crate::types::saved_agent_skill::SkillSourceKind;

pub(super) fn run_git(dir: &Path, args: &[&str], extra_env: &[(String, String)]) -> String {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(dir);
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let out = cmd.output().expect("run git");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).to_string()
}

pub(super) struct GitWorktreeFixture {
    pub(super) _root: TempDir,
    pub(super) data_dir: PathBuf,
    pub(super) repo_dir: PathBuf,
    pub(super) worktree_dir: PathBuf,
}

pub(super) fn setup_git_worktree() -> GitWorktreeFixture {
    let root = tempfile::tempdir().expect("tempdir");
    let data_dir = root.path().join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("create data_dir");
    let repo_dir = root.path().join("repo");
    fs::create_dir_all(&repo_dir).expect("create repo_dir");
    run_git(&repo_dir, &["init", "-b", "main"], &[]);
    run_git(&repo_dir, &["config", "user.name", "Test"], &[]);
    run_git(
        &repo_dir,
        &["config", "user.email", "t@redwhisk.local"],
        &[],
    );
    fs::write(repo_dir.join(".gitignore"), "dist/\n").expect("write gitignore");
    run_git(&repo_dir, &["add", ".gitignore"], &[]);
    run_git(&repo_dir, &["commit", "-m", "init"], &[]);

    let worktree_dir = root.path().join("wt-1");
    run_git(
        &repo_dir,
        &[
            "worktree",
            "add",
            "-b",
            "wt-branch",
            &worktree_dir.to_string_lossy(),
        ],
        &[],
    );
    GitWorktreeFixture {
        _root: root,
        data_dir,
        repo_dir,
        worktree_dir,
    }
}

pub(super) fn seed_skill_dir(root: &Path, name: &str, body: &str) -> PathBuf {
    let dir = root.join(name);
    fs::create_dir_all(dir.join("scripts")).expect("create skill dir");
    fs::write(
        dir.join("SKILL.md"),
        format!("---\nname: {name}\ndescription: Desc\n---\n{body}\n"),
    )
    .expect("write SKILL.md");
    fs::write(dir.join("scripts/run.sh"), "#!/bin/sh\necho ok\n").expect("write script");
    dir
}

#[test]
fn current_branch_mode_skips_materialization_with_zero_writes_and_empty_receipts() {
    let fix = setup_git_worktree();
    let skill_src = seed_skill_dir(fix._root.path(), "alpha", "# Alpha");
    let out = materialize_session_skills(&MaterializeSessionSkillsRequest {
        data_dir: fix.data_dir.clone(),
        session_id: 10,
        agent_type: AgentType::Claude,
        workspace_mode: WorkspaceMode::CurrentBranch,
        worktree_path: Some(fix.repo_dir.clone()),
        skills: vec![SkillMaterializationSource {
            skill_id: Some(1),
            skill_name: "alpha".into(),
            source_kind: SkillSourceKind::Managed,
            source_dir: skill_src,
        }],
        base_codex_home: Some(fix._root.path().join("empty-codex")),
    })
    .expect("materialize current branch");

    assert!(out.extra_args.is_empty());
    assert!(out.extra_env.is_empty());
    assert!(out.receipts.is_empty());
    assert!(!session_control_dir(&fix.data_dir, 10).exists());
    assert!(run_git(&fix.repo_dir, &["status", "--porcelain"], &[])
        .trim()
        .is_empty());
}

#[test]
fn claude_worktree_materializes_pointer_plugin_without_polluting_worktree() {
    let fix = setup_git_worktree();
    let skill_src = seed_skill_dir(fix._root.path(), "Planner Skill", "# Planner");
    let out = materialize_session_skills(&MaterializeSessionSkillsRequest {
        data_dir: fix.data_dir.clone(),
        session_id: 21,
        agent_type: AgentType::Claude,
        workspace_mode: WorkspaceMode::Worktree,
        worktree_path: Some(fix.worktree_dir.clone()),
        skills: vec![SkillMaterializationSource {
            skill_id: Some(7),
            skill_name: "Planner Skill".into(),
            source_kind: SkillSourceKind::Managed,
            source_dir: skill_src,
        }],
        base_codex_home: None,
    })
    .expect("materialize claude");

    let plugin_dir = session_control_dir(&fix.data_dir, 21).join("claude-plugin");
    assert_eq!(
        out.extra_args,
        vec![
            "--plugin-dir".to_string(),
            plugin_dir.to_string_lossy().to_string()
        ]
    );
    assert!(out.extra_env.is_empty());
    assert!(plugin_dir.join(".claude-plugin/plugin.json").is_file());
    let mat_skill = plugin_dir.join("skills/planner-skill");
    assert!(mat_skill.join("SKILL.md").is_file());
    assert!(mat_skill.join("scripts/run.sh").is_file());

    assert_eq!(out.receipts.len(), 1);
    let r = &out.receipts[0];
    assert_eq!(r.delivery_mode, SkillDeliveryMode::PointerCli);
    assert!(r.verified);
    assert!(r.byte_size > 0);
    assert_eq!(
        r.content_sha256,
        compute_skill_dir_sha256(&mat_skill).unwrap()
    );
    assert!(run_git(&fix.worktree_dir, &["status", "--porcelain"], &[])
        .trim()
        .is_empty());

    rollback_session_materialization(&fix.data_dir, 21).expect("rollback");
    assert!(!session_control_dir(&fix.data_dir, 21).exists());
}

#[test]
fn codex_worktree_materializes_isolated_codex_home_copying_non_skill_config() {
    let fix = setup_git_worktree();
    let base_codex = fix._root.path().join("base-codex");
    fs::create_dir_all(base_codex.join("skills/host-skill")).expect("host skills");
    fs::write(base_codex.join("config.toml"), "model = \"gpt-5\"\n").expect("config");
    fs::write(base_codex.join("skills/host-skill/SKILL.md"), "host").expect("host skill");

    let skill_src = seed_skill_dir(fix._root.path(), "reviewer", "# Review");
    let out = materialize_session_skills(&MaterializeSessionSkillsRequest {
        data_dir: fix.data_dir.clone(),
        session_id: 31,
        agent_type: AgentType::Codex,
        workspace_mode: WorkspaceMode::Worktree,
        worktree_path: Some(fix.worktree_dir.clone()),
        skills: vec![SkillMaterializationSource {
            skill_id: Some(8),
            skill_name: "reviewer".into(),
            source_kind: SkillSourceKind::Local,
            source_dir: skill_src,
        }],
        base_codex_home: Some(base_codex.clone()),
    })
    .expect("materialize codex");

    let codex_home = session_control_dir(&fix.data_dir, 31).join("codex-home");
    assert!(out.extra_args.is_empty());
    assert_eq!(
        out.extra_env,
        vec![(
            "CODEX_HOME".to_string(),
            codex_home.to_string_lossy().to_string()
        )]
    );
    assert_eq!(
        fs::read_to_string(codex_home.join("config.toml")).unwrap(),
        "model = \"gpt-5\"\n"
    );
    assert!(!codex_home.join("skills/host-skill").exists());
    assert!(codex_home.join("skills/reviewer/SKILL.md").is_file());
    assert!(base_codex.join("skills/host-skill/SKILL.md").is_file());
    assert!(!base_codex.join("skills/reviewer").exists());
    assert_eq!(out.receipts.len(), 1);
    assert_eq!(out.receipts[0].delivery_mode, SkillDeliveryMode::CodexHome);
    assert!(out.receipts[0].verified);
    assert!(run_git(&fix.worktree_dir, &["status", "--porcelain"], &[])
        .trim()
        .is_empty());

    rollback_session_materialization(&fix.data_dir, 31).expect("rollback");
    assert!(!session_control_dir(&fix.data_dir, 31).exists());
    assert!(base_codex.join("skills/host-skill/SKILL.md").is_file());
}
