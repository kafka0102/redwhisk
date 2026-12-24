use std::fs;
use std::path::Path;

use super::baseline_rules::{
    detect_changed_rule_additions, find_blocking_citing_new_rule_in_additions,
    format_baseline_isolation_section, is_rule_asset_path, is_valid_git_sha, resolve_git_head_sha,
    ChangedRuleFileAdditions,
};
use super::effects::{GateBlockingCategory, GateBlockingItem};
use super::runtime_test_fixtures::run_git;

pub(super) fn write_and_commit(repo: &Path, rel: &str, content: &str, msg: &str) {
    let target = repo.join(rel);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).expect("create parent dirs");
    }
    fs::write(&target, content).expect("write file");
    run_git(repo, &["add", rel]);
    run_git(repo, &["commit", "-m", msg]);
}

pub(super) fn git_head(repo: &Path) -> String {
    let out = std::process::Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(repo)
        .output()
        .expect("git rev-parse");
    assert!(out.status.success());
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn blocking_item(
    location: &str,
    blocking: bool,
    message: &str,
    fix: Option<&str>,
) -> GateBlockingItem {
    GateBlockingItem {
        category: GateBlockingCategory::Spec,
        location: location.to_string(),
        blocking,
        message: message.to_string(),
        fix_requirement: fix.map(str::to_string),
    }
}

#[test]
fn is_valid_git_sha_enforces_40_ascii_hex_chars() {
    let valid = "0123456789abcdef0123456789abcdef01234567";
    assert!(is_valid_git_sha(valid));
    assert!(!is_valid_git_sha(&valid[..39]));
    assert!(!is_valid_git_sha(&format!("{valid}a")));
    assert!(!is_valid_git_sha(&format!("{}g", &valid[..39])));
}

#[test]
fn resolve_git_head_sha_handles_valid_repo_and_non_git_dir() {
    let root = tempfile::tempdir().expect("tempdir");
    let repo = root.path().join("repo");
    fs::create_dir_all(&repo).unwrap();
    run_git(&repo, &["init", "-b", "main"]);
    assert_eq!(resolve_git_head_sha(&repo.to_string_lossy()), None);

    run_git(&repo, &["config", "user.name", "Test"]);
    run_git(&repo, &["config", "user.email", "t@redwhisk.local"]);
    write_and_commit(&repo, "README.md", "hi\n", "init");
    let expected = git_head(&repo);
    assert_eq!(
        resolve_git_head_sha(&repo.to_string_lossy()),
        Some(expected)
    );

    let plain = root.path().join("plain");
    fs::create_dir_all(&plain).unwrap();
    assert_eq!(resolve_git_head_sha(&plain.to_string_lossy()), None);
    assert_eq!(resolve_git_head_sha(""), None);
    assert_eq!(
        resolve_git_head_sha(&root.path().join("missing").to_string_lossy()),
        None
    );
}

#[test]
fn is_rule_asset_path_matches_documented_patterns_only() {
    for allowed in [
        "AGENTS.md",
        "CLAUDE.md",
        "./AGENTS.md",
        "docs/agents/review-standards.md",
        r"docs\standards\coding-style.md",
        "eslint-rules/no-foo.js",
        "scripts/check-rust-gates.sh",
    ] {
        assert!(is_rule_asset_path(allowed), "expected match: {allowed}");
    }
    for ignored in [
        "src/lib.rs",
        "src/AGENTS.md",
        "docs/architecture-design/tauri-contract.md",
        "scripts/run-cargo-filter.sh",
    ] {
        assert!(!is_rule_asset_path(ignored), "expected ignore: {ignored}");
    }
}

#[test]
fn detect_changed_rule_additions_parses_added_ranges_and_skips_deletions() {
    let root = tempfile::tempdir().expect("tempdir");
    let repo = root.path().join("repo");
    fs::create_dir_all(&repo).unwrap();
    run_git(&repo, &["init", "-b", "main"]);
    run_git(&repo, &["config", "user.name", "Test"]);
    run_git(&repo, &["config", "user.email", "t@redwhisk.local"]);
    write_and_commit(&repo, "docs/agents/rules.md", "r1\nr2\nr3\nr4\nr5\n", "b1");
    write_and_commit(&repo, "docs/agents/del_only.md", "d1\nd2\nd3\n", "b2");
    write_and_commit(&repo, "docs/agents/removed.md", "x1\nx2\n", "b3");
    write_and_commit(&repo, "scripts/other.sh", "echo 1\n", "b4");
    let base = git_head(&repo);

    write_and_commit(
        &repo,
        "docs/agents/rules.md",
        "r1\naddedA\naddedB\nr2\nr3\nr4\nchanged5\n",
        "modify rules",
    );
    write_and_commit(&repo, "docs/agents/del_only.md", "d1\nd3\n", "delete line");
    fs::remove_file(repo.join("docs/agents/removed.md")).unwrap();
    run_git(&repo, &["add", "-u", "docs/agents/removed.md"]);
    run_git(&repo, &["commit", "-m", "remove file"]);
    write_and_commit(&repo, "AGENTS.md", "a1\na2\n", "add AGENTS");
    write_and_commit(&repo, "scripts/other.sh", "echo 2\n", "non-rule script");

    let ws = repo.to_string_lossy();
    let changes = detect_changed_rule_additions(&ws, &base);
    assert_eq!(
        changes,
        vec![
            ChangedRuleFileAdditions {
                rel_path: "AGENTS.md".to_string(),
                added_ranges: vec![(1, 2)],
            },
            ChangedRuleFileAdditions {
                rel_path: "docs/agents/rules.md".to_string(),
                added_ranges: vec![(2, 3), (7, 7)],
            },
        ]
    );
    assert!(detect_changed_rule_additions(&ws, "not-a-sha").is_empty());
    assert!(detect_changed_rule_additions(&ws, &base[..8]).is_empty());
    assert!(detect_changed_rule_additions(&ws, &"g".repeat(40)).is_empty());
    assert!(detect_changed_rule_additions(&ws, &"0".repeat(40)).is_empty());
    assert!(detect_changed_rule_additions("", &base).is_empty());
    assert!(
        detect_changed_rule_additions(&root.path().join("missing").to_string_lossy(), &base)
            .is_empty()
    );
}

#[test]
fn format_baseline_isolation_section_formats_empty_and_changed_ranges() {
    let base = "a".repeat(40);
    let empty = format_baseline_isolation_section(&base, &[]);
    assert!(empty.starts_with("Baseline review standard (Auto Retro isolation):"));
    assert!(empty.contains(&base));
    assert!(empty.contains(&format!("git show {base}:<path>")));
    assert!(empty.contains("none"));

    let with_changes = format_baseline_isolation_section(
        &base,
        &[ChangedRuleFileAdditions {
            rel_path: "docs/agents/review-standards.md".to_string(),
            added_ranges: vec![(5, 5), (10, 12)],
        }],
    );
    assert!(with_changes.contains("docs/agents/review-standards.md: L5, L10-L12"));
}

#[test]
fn find_blocking_citing_new_rule_in_additions_covers_formats_fields_and_boundaries() {
    let additions = vec![
        ChangedRuleFileAdditions {
            rel_path: "AGENTS.md".to_string(),
            added_ranges: vec![(10, 12)],
        },
        ChangedRuleFileAdditions {
            rel_path: "docs/agents/review-standards.md".to_string(),
            added_ranges: vec![(42, 43)],
        },
        ChangedRuleFileAdditions {
            rel_path: "docs/agents/same.md".to_string(),
            added_ranges: vec![(5, 5)],
        },
        ChangedRuleFileAdditions {
            rel_path: "docs/standards/same.md".to_string(),
            added_ranges: vec![(5, 5)],
        },
    ];

    let hit_loc = find_blocking_citing_new_rule_in_additions(
        &additions,
        &[blocking_item(
            "docs/agents/review-standards.md:42",
            true,
            "bad",
            None,
        )],
    )
    .expect("hit location :42");
    assert_eq!(hit_loc.field, "location");
    assert_eq!(hit_loc.rel_path, "docs/agents/review-standards.md");
    assert_eq!(hit_loc.line, 42);

    let hit_msg = find_blocking_citing_new_rule_in_additions(
        &additions,
        &[blocking_item(
            "src/lib.rs:1",
            true,
            "see docs/agents/review-standards.md:L43",
            None,
        )],
    )
    .expect("hit message :L43");
    assert_eq!(hit_msg.field, "message");
    assert_eq!(hit_msg.line, 43);

    let hit_fix = find_blocking_citing_new_rule_in_additions(
        &additions,
        &[blocking_item(
            "src/lib.rs:1",
            true,
            "ok",
            Some("follow AGENTS.md#L11"),
        )],
    )
    .expect("hit fix #L11");
    assert_eq!(hit_fix.field, "fixRequirement");
    assert_eq!(hit_fix.rel_path, "AGENTS.md");
    assert_eq!(hit_fix.line, 11);

    let hit_basename = find_blocking_citing_new_rule_in_additions(
        &additions,
        &[blocking_item("review-standards.md:42", true, "bad", None)],
    )
    .expect("unique basename hit");
    assert_eq!(hit_basename.rel_path, "docs/agents/review-standards.md");

    let hit_backslash = find_blocking_citing_new_rule_in_additions(
        &additions,
        &[blocking_item(
            r"docs\agents\review-standards.md:42",
            true,
            "bad",
            None,
        )],
    )
    .expect("backslash normalized hit");
    assert_eq!(hit_backslash.rel_path, "docs/agents/review-standards.md");

    for non_hit in [
        blocking_item("docs/agents/review-standards.md:42", false, "note", None),
        blocking_item("docs/agents/review-standards.md:1", true, "old line", None),
        blocking_item("AGENTS.md:9", true, "below range", None),
        blocking_item("AGENTS.md:13", true, "above range", None),
        blocking_item("src/lib.rs:42", true, "business file", None),
        blocking_item("other/AGENTS.md:11", true, "wrong dir", None),
        blocking_item("same.md:5", true, "ambiguous basename", None),
        blocking_item("docs/agents/review-standards.md:0", true, "line zero", None),
    ] {
        assert_eq!(
            find_blocking_citing_new_rule_in_additions(&additions, &[non_hit.clone()]),
            None,
            "expected no hit for {non_hit:?}"
        );
    }
}
