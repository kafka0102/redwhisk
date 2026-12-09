use std::fs;
use std::path::Path;

use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::AgentSkillScope;

use super::frontmatter::parse_skill_frontmatter;
use super::{scan_global_skills, scan_project_skills, scan_skill_root, scan_workspace_skills};

#[test]
fn parse_skill_frontmatter_extracts_single_line_quoted_description_and_name() {
    let contents =
        "---\nname: \"code-review\"\ndescription: 'Review pull requests carefully'\n---\n# Body\n";
    let parsed = parse_skill_frontmatter(contents, "fallback-dir");

    assert_eq!(parsed.name, "code-review");
    assert_eq!(
        parsed.description.as_deref(),
        Some("Review pull requests carefully")
    );
    assert!(parsed.user_invocable);
    assert!(!parsed.disable_model_invocation);
}

#[test]
fn parse_skill_frontmatter_folds_multiline_yaml_descriptions_and_treats_blank_as_none() {
    let folded = "---\nname: 'tdd'\ndescription: >\n  Test driven\n  workflow\n\n  steps\n---\n";
    let parsed_folded = parse_skill_frontmatter(folded, "tdd-dir");
    assert_eq!(parsed_folded.name, "tdd");
    assert_eq!(
        parsed_folded.description.as_deref(),
        Some("Test driven workflow steps")
    );

    let literal = "---\ndescription: |\n  First line\n  Second line\n---\n";
    let parsed_literal = parse_skill_frontmatter(literal, "lit-dir");
    assert_eq!(parsed_literal.name, "lit-dir");
    assert_eq!(
        parsed_literal.description.as_deref(),
        Some("First line Second line")
    );

    let blank = "---\ndescription: |\n   \n\t\n---\n";
    let parsed_blank = parse_skill_frontmatter(blank, "blank-dir");
    assert_eq!(parsed_blank.description, None);

    let missing = "---\nname: no-desc\n---\n";
    let parsed_missing = parse_skill_frontmatter(missing, "no-desc-dir");
    assert_eq!(parsed_missing.description, None);
}

#[test]
fn parse_skill_frontmatter_parses_user_invocable_and_disable_model_invocation() {
    let disabled_user = "---\nname: 'internal'\nuser-invocable: \"  False \"\ndisable-model-invocation: 'TRUE'\n---\n";
    let parsed = parse_skill_frontmatter(disabled_user, "internal-dir");
    assert!(!parsed.user_invocable);
    assert!(parsed.disable_model_invocation);

    let explicit_defaults = "---\nuser-invocable: true\ndisable-model-invocation: false\n---\n";
    let parsed_defaults = parse_skill_frontmatter(explicit_defaults, "default-dir");
    assert!(parsed_defaults.user_invocable);
    assert!(!parsed_defaults.disable_model_invocation);

    let invalid_after_set = parse_skill_frontmatter(
        "---\nuser-invocable: false\nuser-invocable: maybe\ndisable-model-invocation: true\ndisable-model-invocation: yes\n---\n",
        "kept",
    );
    assert!(!invalid_after_set.user_invocable);
    assert!(invalid_after_set.disable_model_invocation);
}

#[test]
fn parse_skill_frontmatter_handles_yaml_block_modifiers_and_header_comments() {
    let strip = parse_skill_frontmatter(
        "---\ndescription: >-\n  Strip final\n  newline\n---\n",
        "strip",
    );
    assert_eq!(strip.description.as_deref(), Some("Strip final newline"));

    let keep = parse_skill_frontmatter(
        "---\ndescription: |+\n  Keep trailing\n  lines\n\n---\n",
        "keep",
    );
    assert_eq!(keep.description.as_deref(), Some("Keep trailing lines"));

    let indent = parse_skill_frontmatter(
        "---\ndescription: >2\n  Explicit indent\n  block\n---\n",
        "indent",
    );
    assert_eq!(indent.description.as_deref(), Some("Explicit indent block"));

    let commented = parse_skill_frontmatter(
        "---\ndescription: | # comment\n  Commented header\n  still parses\n---\n",
        "commented",
    );
    assert_eq!(
        commented.description.as_deref(),
        Some("Commented header still parses")
    );
}

#[test]
fn parse_skill_frontmatter_handles_tab_indented_nested_keys_and_block_content() {
    let tab_nested = "---\nname: top-name\ndescription: Top summary\nmetadata:\n\tname: nested-tab-name\n\tdescription: nested tab description\n---\n";
    let parsed_nested = parse_skill_frontmatter(tab_nested, "fallback");
    assert_eq!(parsed_nested.name, "top-name");
    assert_eq!(parsed_nested.description.as_deref(), Some("Top summary"));

    let tab_block =
        "---\ndescription: |\n\tFirst tab line\n\tSecond tab line\nname: after-tab-block\n---\n";
    let parsed_block = parse_skill_frontmatter(tab_block, "fallback");
    assert_eq!(
        parsed_block.description.as_deref(),
        Some("First tab line Second tab line")
    );
    assert_eq!(parsed_block.name, "after-tab-block");
}

#[test]
fn parse_skill_frontmatter_keeps_boolean_defaults_on_non_boolean_values() {
    let parsed = parse_skill_frontmatter(
        "---\nuser-invocable: maybe\ndisable-model-invocation: yes\n---\n",
        "non-bool",
    );
    assert!(parsed.user_invocable);
    assert!(!parsed.disable_model_invocation);

    let toggled = parse_skill_frontmatter(
        "---\nuser-invocable: false\nuser-invocable: true\ndisable-model-invocation: true\ndisable-model-invocation: false\n---\n",
        "toggled",
    );
    assert!(toggled.user_invocable);
    assert!(!toggled.disable_model_invocation);
}

#[test]
fn parse_skill_frontmatter_without_frontmatter_uses_fallback_defaults() {
    let parsed = parse_skill_frontmatter("just markdown\nwithout header", "plain-skill");
    assert_eq!(parsed.name, "plain-skill");
    assert_eq!(parsed.description, None);
    assert!(parsed.user_invocable);
    assert!(!parsed.disable_model_invocation);

    let unclosed = parse_skill_frontmatter("---\nname: broken\ndescription: x\n", "unclosed");
    assert_eq!(unclosed.name, "unclosed");
    assert_eq!(unclosed.description, None);

    let nested_and_gt = parse_skill_frontmatter(
        "\u{feff}---\nname: ''\ndescription: > 10MB warning\nmetadata:\n  name: nested-ignored\n  description: nested\n---\n",
        "dir-fallback",
    );
    assert_eq!(nested_and_gt.name, "dir-fallback");
    assert_eq!(nested_and_gt.description.as_deref(), Some("> 10MB warning"));
}

#[test]
fn scan_skill_root_populates_frontmatter_metadata_fields() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let root = temp_dir.path().join("skills");
    write_skill(
        &root.join("tdd-dir"),
        "---\nname: 'tdd'\ndescription: >\n  Test driven\n  workflow\nuser-invocable: false\ndisable-model-invocation: true\n---\n# Instructions",
    );

    let skills = scan_skill_root(
        &root,
        &[AgentType::Codex],
        AgentSkillScope::Project,
        Some(3),
    );
    assert_eq!(skills.len(), 1);
    let record = &skills[0];
    assert_eq!(record.name, "tdd");
    assert_eq!(record.description.as_deref(), Some("Test driven workflow"));
    assert!(!record.user_invocable);
    assert!(record.disable_model_invocation);
    assert!(!record.overrides_global);
}

#[test]
fn scanner_recognizes_antigravity_cli_global_and_project_roots_without_breaking_shared_agents() {
    let home = tempfile::tempdir().expect("home");
    write_skill(
        &home.path().join(".gemini/antigravity-cli/skills/agy-cli"),
        "---\ndescription: CLI global skill\n---\n",
    );
    write_skill(
        &home.path().join(".agents/skills/shared-global"),
        "---\ndescription: Shared global\n---\n",
    );

    let global_skills = scan_global_skills(Some(home.path()));
    let agy_cli: Vec<_> = global_skills
        .iter()
        .filter(|skill| skill.name == "agy-cli")
        .map(|skill| skill.agent_type.clone())
        .collect();
    assert_eq!(agy_cli, vec![AgentType::Antigravity]);

    let shared_agents: Vec<_> = global_skills
        .iter()
        .filter(|skill| skill.name == "shared-global")
        .map(|skill| skill.agent_type.clone())
        .collect();
    assert!(shared_agents.contains(&AgentType::Codex));
    assert!(shared_agents.contains(&AgentType::OpenCode));
    assert!(shared_agents.contains(&AgentType::Grok));
    assert!(shared_agents.contains(&AgentType::Antigravity));

    let project = tempfile::tempdir().expect("project");
    write_skill(
        &project.path().join(".gemini/skills/proj-gemini"),
        "---\ndescription: Gemini project skill\n---\n",
    );
    write_skill(
        &project.path().join(".agent/skills/proj-agent"),
        "---\ndescription: Agent project skill\n---\n",
    );
    write_skill(
        &project.path().join(".agents/skills/proj-shared"),
        "---\ndescription: Shared project skill\n---\n",
    );

    let project_skills = scan_project_skills(11, project.path());
    assert_eq!(
        project_skills
            .iter()
            .filter(|skill| skill.name == "proj-gemini")
            .map(|skill| skill.agent_type.clone())
            .collect::<Vec<_>>(),
        vec![AgentType::Antigravity]
    );
    assert_eq!(
        project_skills
            .iter()
            .filter(|skill| skill.name == "proj-agent")
            .map(|skill| skill.agent_type.clone())
            .collect::<Vec<_>>(),
        vec![AgentType::Antigravity]
    );
    let proj_shared: Vec<_> = project_skills
        .iter()
        .filter(|skill| skill.name == "proj-shared")
        .map(|skill| skill.agent_type.clone())
        .collect();
    assert!(proj_shared.contains(&AgentType::Codex));
    assert!(proj_shared.contains(&AgentType::Antigravity));
}

#[test]
fn scan_workspace_skills_scans_worktree_with_project_scope() {
    let worktree = tempfile::tempdir().expect("worktree");
    write_skill(
        &worktree.path().join(".gemini/skills/wt-agy"),
        "---\ndescription: Worktree skill\n---\n",
    );

    let skills = scan_workspace_skills(15, worktree.path());
    assert_eq!(skills.len(), 1);
    assert_eq!(skills[0].name, "wt-agy");
    assert_eq!(skills[0].agent_type, AgentType::Antigravity);
    assert_eq!(skills[0].scope, AgentSkillScope::Project);
    assert_eq!(skills[0].project_id, Some(15));
    assert_eq!(skills[0].description.as_deref(), Some("Worktree skill"));
}

fn write_skill(skill_dir: &Path, contents: &str) {
    fs::create_dir_all(skill_dir).expect("skill dir");
    fs::write(skill_dir.join("SKILL.md"), contents).expect("skill file");
}
