use std::fs;
use std::path::Path;

use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::AgentSkillScope;

use super::ignore::{DirDecision, GitignoreStack};
use super::{find_project_skill_roots, scan_project_skills};

#[test]
fn agent_skill_scanner_skips_all_extended_ignored_directories() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let project = temp_dir.path();
    let ignored_dirs = [
        ".git",
        "node_modules",
        "target",
        "dist",
        "build",
        "out",
        ".worktrees",
        ".venv",
        "venv",
        "vendor",
        ".gradle",
        "Pods",
        "DerivedData",
        ".cache",
        "coverage",
        "__pycache__",
        ".next",
        ".nuxt",
        ".turbo",
        ".vite",
        ".pnpm-store",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
    ];

    for dir in ignored_dirs {
        let skill_name = format!("ignored-{}", dir.trim_start_matches('.'));
        write_skill(
            &project.join(dir).join(".agents/skills").join(&skill_name),
            &skill_name,
        );
    }
    write_skill(
        &project.join("packages/app/.agents/skills/valid-skill"),
        "Valid Skill",
    );

    let roots = find_project_skill_roots(project, ".agents/skills");
    let skills = scan_project_skills(7, project);

    assert_eq!(
        roots,
        vec![canonical_path(&project.join("packages/app/.agents/skills"))]
    );
    assert!(skills.iter().any(|skill| skill.name == "valid-skill"));
    for dir in ignored_dirs {
        let skill_name = format!("ignored-{}", dir.trim_start_matches('.'));
        assert!(
            !skills.iter().any(|skill| skill.name == skill_name),
            "expected ignored dir {dir} to be pruned"
        );
    }
}

#[test]
fn agent_skill_scanner_prunes_root_gitignore_and_honors_negation() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let project = temp_dir.path();
    fs::write(
        project.join(".gitignore"),
        "generated/\nignored_parent/\n!ignored_parent/keep/\n",
    )
    .expect("write root gitignore");

    write_skill(&project.join("generated/.agents/skills/gen-skill"), "Gen");
    write_skill(
        &project.join("ignored_parent/drop/.agents/skills/drop-skill"),
        "Drop",
    );
    write_skill(
        &project.join("ignored_parent/.agents/skills/parent-ignored-skill"),
        "Parent Ignored",
    );
    write_skill(
        &project.join("ignored_parent/keep/.agents/skills/keep-skill"),
        "Keep",
    );

    let skills = scan_project_skills(9, project);

    assert!(skills.iter().any(|skill| skill.name == "keep-skill"));
    assert!(!skills.iter().any(|skill| skill.name == "gen-skill"));
    assert!(!skills.iter().any(|skill| skill.name == "drop-skill"));
    assert!(!skills
        .iter()
        .any(|skill| skill.name == "parent-ignored-skill"));
}

#[test]
fn agent_skill_scanner_handles_gitignore_comments_doublestar_and_negated_skill_root() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let project = temp_dir.path();
    fs::write(
        project.join(".gitignore"),
        "# comment line\n   \t  \n!\n!/\n!unanchored_keep/\n!/root_single/\n!**/leading_ds/\nignored_deep/\n!ignored_deep/**/keep/\n!ignored_deep/direct/.agents/skills/\n",
    )
    .expect("write root gitignore");

    write_skill(
        &project.join("ignored_deep/a/keep/.agents/skills/ds-keep"),
        "DS Keep",
    );
    write_skill(
        &project.join("ignored_deep/a/drop/.agents/skills/ds-drop"),
        "DS Drop",
    );
    write_skill(
        &project.join("ignored_deep/direct/.agents/skills/direct-negated"),
        "Direct Negated",
    );
    write_skill(
        &project.join("ignored_deep/direct/other/.agents/skills/direct-other"),
        "Direct Other",
    );
    fs::write(project.join("ignored_deep/a/README.md"), "readme").expect("write readme");

    let skills = scan_project_skills(14, project);

    assert!(skills.iter().any(|skill| skill.name == "ds-keep"));
    assert!(skills.iter().any(|skill| skill.name == "direct-negated"));
    assert!(!skills.iter().any(|skill| skill.name == "ds-drop"));
    assert!(!skills.iter().any(|skill| skill.name == "direct-other"));
}

#[test]
fn agent_skill_scanner_prunes_nested_gitignore_only_within_subtree() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let project = temp_dir.path();
    fs::create_dir_all(project.join("packages/sub")).expect("create sub dir");
    fs::write(project.join("packages/sub/.gitignore"), "tmp_pkg/\n")
        .expect("write nested gitignore");

    write_skill(
        &project.join("packages/sub/tmp_pkg/.agents/skills/sub-ignored"),
        "Sub Ignored",
    );
    write_skill(
        &project.join("packages/sub/src/.agents/skills/sub-kept"),
        "Sub Kept",
    );
    write_skill(
        &project.join("packages/other/tmp_pkg/.agents/skills/sibling-kept"),
        "Sibling Kept",
    );

    let skills = scan_project_skills(10, project);

    assert!(!skills.iter().any(|skill| skill.name == "sub-ignored"));
    assert!(skills.iter().any(|skill| skill.name == "sub-kept"));
    assert!(skills.iter().any(|skill| skill.name == "sibling-kept"));
}

#[test]
fn agent_skill_scanner_exempts_skill_convention_dirs_from_gitignore() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let project = temp_dir.path();
    fs::write(
        project.join(".gitignore"),
        ".agents/\n.claude/\n.codex/\n.opencode/\n.grok/\n.gemini/\n.agent/\nblocked_dir/\n",
    )
    .expect("write root gitignore");

    write_skill(&project.join(".agents/skills/ex-agents"), "Agents");
    write_skill(&project.join(".claude/skills/ex-claude"), "Claude");
    write_skill(&project.join(".codex/skills/ex-codex"), "Codex");
    write_skill(&project.join(".opencode/skills/ex-opencode"), "OpenCode");
    write_skill(&project.join(".grok/skills/ex-grok"), "Grok");
    write_skill(&project.join(".gemini/skills/ex-gemini"), "Gemini");
    write_skill(&project.join(".agent/skills/ex-agent"), "Agent");
    write_skill(
        &project.join("blocked_dir/.agents/skills/blocked-skill"),
        "Blocked",
    );

    let skills = scan_project_skills(11, project);

    for expected in [
        "ex-agents",
        "ex-claude",
        "ex-codex",
        "ex-opencode",
        "ex-grok",
        "ex-gemini",
        "ex-agent",
    ] {
        assert!(
            skills.iter().any(|skill| skill.name == expected),
            "expected exempt skill {expected} to be discovered"
        );
    }
    assert!(!skills.iter().any(|skill| skill.name == "blocked-skill"));
}

#[test]
fn agent_skill_scanner_enforces_max_project_scan_depth_boundary() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let project = temp_dir.path();

    // depth = 6: project(0)/a(1)/b(2)/c(3)/d(4)/.agents(5)/skills(6)
    write_skill(&project.join("a/b/c/d/.agents/skills/d6"), "Depth Six");
    // depth = 7: project(0)/a(1)/b(2)/c(3)/d(4)/e(5)/.agents(6)/skills(7)
    write_skill(&project.join("a/b/c/d/e/.agents/skills/d7"), "Depth Seven");

    let roots = find_project_skill_roots(project, ".agents/skills");
    let skills = scan_project_skills(12, project);

    assert_eq!(
        roots,
        vec![canonical_path(&project.join("a/b/c/d/.agents/skills"))]
    );
    assert!(skills.iter().any(|skill| skill.name == "d6"));
    assert!(!skills.iter().any(|skill| skill.name == "d7"));
}

#[cfg(unix)]
#[test]
fn agent_skill_scanner_symlink_guards_and_loop_safety() {
    use std::os::unix::fs::symlink;

    let temp_dir = tempfile::tempdir().expect("temp dir");
    let project = temp_dir.path().join("project");
    let external = temp_dir.path().join("external");
    fs::create_dir_all(project.join(".claude")).expect("claude dir");
    fs::create_dir_all(project.join(".codex")).expect("codex dir");
    fs::create_dir_all(project.join("loop_dir")).expect("loop dir");
    fs::create_dir_all(project.join("a/b/c/d/e/.claude")).expect("deep claude dir");

    write_skill(&project.join(".agents/skills/shared"), "Shared");
    write_skill(
        &external.join("external-skills/ext-codex"),
        "External Codex",
    );
    write_skill(
        &external.join(".agents/skills/ext-dir-skill"),
        "External Dir",
    );

    // 1. 项目内合法软链 skill root：.claude/skills -> ../.agents/skills
    symlink(
        project.join(".agents/skills"),
        project.join(".claude/skills"),
    )
    .expect("valid symlink root");

    // 2. 越界软链 skill root：.codex/skills -> external/external-skills
    symlink(
        external.join("external-skills"),
        project.join(".codex/skills"),
    )
    .expect("escaping symlink root");

    // 3. 非 skill-root 软链目录（指向外部 + 项目内循环软链）
    symlink(&external, project.join("linked-external")).expect("non-root external symlink");
    symlink(&project, project.join("loop_dir/self_loop")).expect("loop symlink");

    // 4. 超出 depth=6 的软链 skill root 同样应被深度上限剪枝；悬空软链 root 静默跳过
    symlink(
        project.join(".agents/skills"),
        project.join("a/b/c/d/e/.claude/skills"),
    )
    .expect("deep symlink root");
    fs::create_dir_all(project.join(".opencode")).expect("opencode dir");
    symlink(
        project.join("missing-target"),
        project.join(".opencode/skills"),
    )
    .expect("broken symlink root");

    let skills = scan_project_skills(13, &project);

    assert_eq!(
        skills
            .iter()
            .filter(|skill| skill.name == "shared" && skill.agent_type == AgentType::Claude)
            .count(),
        1
    );
    assert!(skills
        .iter()
        .any(|skill| skill.name == "shared" && skill.agent_type == AgentType::Codex));
    assert!(!skills.iter().any(|skill| skill.name == "ext-codex"));
    assert!(!skills.iter().any(|skill| skill.name == "ext-dir-skill"));
    assert!(skills
        .iter()
        .all(|skill| skill.scope == AgentSkillScope::Project && skill.project_id == Some(13)));
    let shared_roots = find_project_skill_roots(&project, ".agents/skills");
    assert_eq!(shared_roots.len(), 2);
}

#[test]
fn agent_skill_scanner_ignores_regular_file_matching_skill_root_suffix() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let project = temp_dir.path();
    fs::create_dir_all(project.join(".gemini")).expect("create .gemini dir");
    fs::write(project.join(".gemini/skills"), "not a directory").expect("write regular file");
    write_skill(&project.join(".agents/skills/real-skill"), "Real Skill");

    let gemini_roots = find_project_skill_roots(project, ".gemini/skills");
    let agent_roots = find_project_skill_roots(project, ".agents/skills");

    assert!(gemini_roots.is_empty());
    assert_eq!(
        agent_roots,
        vec![canonical_path(&project.join(".agents/skills"))]
    );
}

#[test]
fn gitignore_stack_does_not_expand_ignored_dir_for_leading_doublestar_negation() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let project = temp_dir.path();
    fs::write(
        project.join(".gitignore"),
        "ignored_other/\n!**/leading_ds/\n",
    )
    .expect("write root gitignore");

    let mut stack = GitignoreStack::default();
    assert!(stack.push_if_present(project, ""));
    assert_eq!(
        stack.decide_dir("ignored_other", "ignored_other", false),
        DirDecision::Skip
    );
}

fn write_skill(skill_dir: &Path, contents: &str) {
    fs::create_dir_all(skill_dir).expect("skill dir");
    fs::write(skill_dir.join("SKILL.md"), contents).expect("skill file");
}

fn canonical_path(path: &Path) -> std::path::PathBuf {
    path.canonicalize().expect("canonical path")
}
