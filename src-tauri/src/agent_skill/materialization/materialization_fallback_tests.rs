use std::fs;
use std::path::Path;

use super::materialization_tests::{run_git, seed_skill_dir, setup_git_worktree};
use super::{
    materialize_session_skills, rollback_session_materialization, session_control_dir,
    MaterializeSessionSkillsRequest, SkillMaterializationSource,
};
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::WorkspaceMode;
use crate::types::managed_skill::SkillDeliveryMode;
use crate::types::saved_agent_skill::SkillSourceKind;

fn make_wt_req(
    data_dir: &Path,
    session_id: i64,
    agent_type: AgentType,
    worktree_dir: &Path,
    skill_src: &Path,
) -> MaterializeSessionSkillsRequest {
    MaterializeSessionSkillsRequest {
        data_dir: data_dir.to_path_buf(),
        session_id,
        agent_type,
        workspace_mode: WorkspaceMode::Worktree,
        worktree_path: Some(worktree_dir.to_path_buf()),
        skills: vec![SkillMaterializationSource {
            skill_id: Some(15),
            skill_name: "shared-skill".into(),
            source_kind: SkillSourceKind::Managed,
            source_dir: skill_src.to_path_buf(),
        }],
        base_codex_home: None,
    }
}

#[test]
fn fallback_provider_writes_discovery_dir_with_git_excludes_and_avoids_overwrite() {
    let fix = setup_git_worktree();
    let gitignore_before = fs::read(fix.worktree_dir.join(".gitignore")).unwrap();
    let info_exclude_path = fix.repo_dir.join(".git/info/exclude");
    let info_exclude_before = fs::read(&info_exclude_path).unwrap();

    // User already has .opencode/skills/my-skill in worktree (committed so git status stays clean)
    let user_skill = fix.worktree_dir.join(".opencode/skills/my-skill");
    fs::create_dir_all(&user_skill).unwrap();
    fs::write(user_skill.join("SKILL.md"), "user-owned").unwrap();
    run_git(&fix.worktree_dir, &["add", ".opencode"], &[]);
    run_git(&fix.worktree_dir, &["commit", "-m", "user skill"], &[]);

    let skill_src = seed_skill_dir(fix._root.path(), "my-skill", "# Session Skill");
    let out = materialize_session_skills(&MaterializeSessionSkillsRequest {
        data_dir: fix.data_dir.clone(),
        session_id: 41,
        agent_type: AgentType::OpenCode,
        workspace_mode: WorkspaceMode::Worktree,
        worktree_path: Some(fix.worktree_dir.clone()),
        skills: vec![SkillMaterializationSource {
            skill_id: Some(9),
            skill_name: "my-skill".into(),
            source_kind: SkillSourceKind::Managed,
            source_dir: skill_src.clone(),
        }],
        base_codex_home: None,
    })
    .expect("materialize opencode");

    assert_eq!(
        fs::read_to_string(user_skill.join("SKILL.md")).unwrap(),
        "user-owned"
    );
    let renamed = fix.worktree_dir.join(".opencode/skills/my-skill-rw-41");
    assert!(renamed.join("SKILL.md").is_file());
    assert!(out.extra_args.is_empty());

    let excludes_file = session_control_dir(&fix.data_dir, 41).join("git-excludes");
    assert_eq!(
        out.extra_env,
        vec![
            ("GIT_CONFIG_COUNT".into(), "1".into()),
            ("GIT_CONFIG_KEY_0".into(), "core.excludesFile".into()),
            (
                "GIT_CONFIG_VALUE_0".into(),
                excludes_file.to_string_lossy().to_string()
            ),
        ]
    );
    let excludes_content = fs::read_to_string(&excludes_file).unwrap();
    assert!(excludes_content.contains("/.opencode/skills/my-skill-rw-41"));
    assert!(
        run_git(
            &fix.worktree_dir,
            &["status", "--porcelain"],
            &out.extra_env
        )
        .trim()
        .is_empty(),
        "git status with GIT_CONFIG excludes must be clean"
    );
    assert_eq!(
        fs::read(fix.worktree_dir.join(".gitignore")).unwrap(),
        gitignore_before
    );
    let info_exclude_during = fs::read_to_string(&info_exclude_path).unwrap();
    assert!(info_exclude_during.contains("# >>> redwhisk-skill-materialization >>>"));
    assert!(info_exclude_during.contains("/.opencode/skills/my-skill-rw-41"));
    assert!(info_exclude_during.contains("# <<< redwhisk-skill-materialization <<<"));
    assert!(
        run_git(&fix.worktree_dir, &["status", "--porcelain"], &[])
            .trim()
            .is_empty(),
        "bare git status must be clean while info/exclude managed block is active"
    );
    assert_eq!(
        out.receipts[0].delivery_mode,
        SkillDeliveryMode::WorktreeNativeFallback
    );
    assert!(out.receipts[0].verified);

    for (sid, agent, expected_dir) in [
        (42, AgentType::DeepSeek, ".agents/skills/shared-skill"),
        (43, AgentType::Antigravity, ".agent/skills/shared-skill"),
    ] {
        materialize_session_skills(&make_wt_req(
            &fix.data_dir,
            sid,
            agent,
            &fix.worktree_dir,
            &skill_src,
        ))
        .expect("fallback");
        assert!(fix
            .worktree_dir
            .join(expected_dir)
            .join("SKILL.md")
            .is_file());
        rollback_session_materialization(&fix.data_dir, sid).expect("rollback other");
        assert!(!fix.worktree_dir.join(expected_dir).exists());
    }

    rollback_session_materialization(&fix.data_dir, 41).expect("rollback opencode");
    assert!(!renamed.exists());
    assert_eq!(fs::read(&info_exclude_path).unwrap(), info_exclude_before);
    assert_eq!(
        fs::read_to_string(user_skill.join("SKILL.md")).unwrap(),
        "user-owned"
    );
}

#[test]
fn shared_worktree_two_sessions_refcount_preserves_fallback_until_last_rollback() {
    let fix = setup_git_worktree();
    let skill_src = seed_skill_dir(fix._root.path(), "shared-skill", "# Shared");
    let s1 = materialize_session_skills(&make_wt_req(
        &fix.data_dir,
        101,
        AgentType::Grok,
        &fix.worktree_dir,
        &skill_src,
    ))
    .expect("s1");
    let s2 = materialize_session_skills(&make_wt_req(
        &fix.data_dir,
        102,
        AgentType::Grok,
        &fix.worktree_dir,
        &skill_src,
    ))
    .expect("s2");
    let shared_path = fix.worktree_dir.join(".grok/skills/shared-skill");
    assert!(shared_path.join("SKILL.md").is_file());
    assert!(
        run_git(&fix.worktree_dir, &["status", "--porcelain"], &s1.extra_env)
            .trim()
            .is_empty()
    );
    assert!(
        run_git(&fix.worktree_dir, &["status", "--porcelain"], &s2.extra_env)
            .trim()
            .is_empty()
    );

    rollback_session_materialization(&fix.data_dir, 101).expect("rollback s1");
    assert!(!session_control_dir(&fix.data_dir, 101).exists());
    assert!(
        shared_path.join("SKILL.md").is_file(),
        "S2 is still active so shared fallback skill must remain"
    );
    assert!(
        run_git(&fix.worktree_dir, &["status", "--porcelain"], &s2.extra_env)
            .trim()
            .is_empty()
    );

    rollback_session_materialization(&fix.data_dir, 102).expect("rollback s2");
    assert!(!session_control_dir(&fix.data_dir, 102).exists());
    assert!(!shared_path.exists());
    assert!(!fix.worktree_dir.join(".grok").exists());
    assert!(
        run_git(&fix.worktree_dir, &["status", "--porcelain"], &[])
            .trim()
            .is_empty(),
        "plain git status must be clean after last session rolls back"
    );
}
