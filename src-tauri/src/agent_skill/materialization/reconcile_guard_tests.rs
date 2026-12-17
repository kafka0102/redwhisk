use std::fs;
use std::path::{Path, PathBuf};

use super::fallback_manifest::{
    allocate_and_register_fallback_paths, fallback_skills_rel_dir, worktree_manifest_path,
    worktree_manifests_dir, WorktreeMaterializationManifest,
};
use super::materialization_tests::{
    run_git, seed_skill_dir, setup_git_worktree, GitWorktreeFixture,
};
use super::reconcile_guard::move_path_via_copy_and_remove;
use super::{prepare_worktree_fallback_reconcile, WorktreeFallbackReconcileGuard};
use crate::git::worktree::{reconcile_worktree, WorktreeReconcileRequest};
use crate::types::agent_profile::AgentType;

fn git_commit_file(dir: &Path, rel_path: &str, content: &str, msg: &str) {
    let target = dir.join(rel_path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).expect("create parent");
    }
    fs::write(&target, content).expect("write git file");
    run_git(dir, &["add", "-f", rel_path], &[]);
    run_git(dir, &["commit", "-m", msg], &[]);
}

fn info_exclude_path(repo_dir: &Path) -> PathBuf {
    repo_dir.join(".git/info/exclude")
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

fn single_manifest(data_dir: &Path) -> (PathBuf, WorktreeMaterializationManifest) {
    let path = manifest_files(data_dir)
        .into_iter()
        .find(|p| p.extension().and_then(|ext| ext.to_str()) == Some("json"))
        .expect("expected manifest json");
    let raw = fs::read_to_string(&path).expect("read manifest json");
    (path, serde_json::from_str(&raw).expect("parse manifest"))
}

fn seed_fallback(
    fx: &GitWorktreeFixture,
    sid: i64,
    agent: &AgentType,
    names: &[&str],
) -> &'static str {
    let rel_dir = fallback_skills_rel_dir(agent).expect("fallback rel dir");
    let owned: Vec<String> = names.iter().map(|s| (*s).to_string()).collect();
    allocate_and_register_fallback_paths(&fx.data_dir, &fx.worktree_dir, sid, rel_dir, &owned)
        .expect("allocate");
    let root = fx.worktree_dir.join(rel_dir);
    for name in names {
        seed_skill_dir(&root, name, &format!("{name} body"));
    }
    rel_dir
}

fn patch_manifest(data_dir: &Path, entries: &[(&str, i64)]) -> PathBuf {
    let (path, mut manifest) = single_manifest(data_dir);
    for (rel, sid) in entries {
        manifest.entries.insert((*rel).to_string(), vec![*sid]);
    }
    let bytes = serde_json::to_vec_pretty(&manifest).expect("serialize");
    fs::write(&path, bytes).expect("write manifest");
    path
}

fn reconcile_req<'a>(fx: &'a GitWorktreeFixture) -> WorktreeReconcileRequest<'a> {
    WorktreeReconcileRequest {
        repo_path: &fx.repo_dir,
        workspace_path: &fx.worktree_dir,
        workspace_branch: "wt-branch",
        target_branch: "main",
    }
}

#[test]
fn tracked_conflict_path_reconcile_succeeds_with_guard_and_cleans_state() {
    let fx = setup_git_worktree();
    seed_fallback(&fx, 101, &AgentType::Antigravity, &["managed-a"]);
    git_commit_file(&fx.worktree_dir, "feature.txt", "from wt\n", "wt feature");
    git_commit_file(
        &fx.repo_dir,
        ".agent/skills/managed-a/SKILL.md",
        "tracked on main\n",
        "main tracked skill",
    );

    let guard: WorktreeFallbackReconcileGuard =
        prepare_worktree_fallback_reconcile(&fx.data_dir, &fx.worktree_dir, &[101]).expect("guard");
    assert!(!fx.worktree_dir.join(".agent/skills/managed-a").exists());
    assert!(!fx.worktree_dir.join(".agent").exists());

    reconcile_worktree(reconcile_req(&fx)).expect("reconcile succeeds after guard staging");
    guard.commit();

    assert!(!fx.worktree_dir.exists());
    assert!(fx.repo_dir.join("feature.txt").is_file());
    let main_skill = fx.repo_dir.join(".agent/skills/managed-a/SKILL.md");
    assert_eq!(fs::read_to_string(main_skill).unwrap(), "tracked on main\n");
    assert!(manifest_files(&fx.data_dir).is_empty());
    assert!(!fx.data_dir.join("runtime/reconcile-staging").exists());
    let exclude_text = fs::read_to_string(info_exclude_path(&fx.repo_dir)).unwrap_or_default();
    assert!(!exclude_text.contains(".agent/skills/managed-a"));
    assert!(!exclude_text.contains("redwhisk-skill-materialization"));
}

#[test]
fn reconcile_failure_drops_guard_and_restores_skills_and_manifest() {
    let fx = setup_git_worktree();
    seed_fallback(&fx, 101, &AgentType::Antigravity, &["managed-a"]);
    git_commit_file(
        &fx.repo_dir,
        "conflict.txt",
        "main version\n",
        "main conflict",
    );
    git_commit_file(
        &fx.worktree_dir,
        "conflict.txt",
        "wt version\n",
        "wt conflict",
    );
    let exclude_before = fs::read_to_string(info_exclude_path(&fx.repo_dir)).expect("exclude");

    {
        let _guard =
            prepare_worktree_fallback_reconcile(&fx.data_dir, &fx.worktree_dir, &[101]).unwrap();
        assert!(!fx.worktree_dir.join(".agent/skills/managed-a").exists());
        let _err = reconcile_worktree(reconcile_req(&fx)).expect_err("conflict must fail");
    }

    assert!(fx
        .worktree_dir
        .join(".agent/skills/managed-a/SKILL.md")
        .is_file());
    assert!(fx
        .worktree_dir
        .join(".agent/skills/managed-a/scripts/run.sh")
        .is_file());
    let exclude_after = fs::read_to_string(info_exclude_path(&fx.repo_dir)).expect("exclude");
    assert_eq!(exclude_after, exclude_before);
    assert!(!fx.data_dir.join("runtime/reconcile-staging").exists());
    let (_, manifest) = single_manifest(&fx.data_dir);
    assert_eq!(
        manifest.entries.get(".agent/skills/managed-a"),
        Some(&vec![101])
    );
}

#[test]
fn shared_sibling_path_is_protected_until_all_referencing_sessions_close() {
    let fx = setup_git_worktree();
    seed_fallback(&fx, 201, &AgentType::Grok, &["shared", "only-a"]);
    seed_fallback(&fx, 202, &AgentType::Grok, &["shared"]);

    {
        let _guard_a =
            prepare_worktree_fallback_reconcile(&fx.data_dir, &fx.worktree_dir, &[201]).unwrap();
        assert!(fx
            .worktree_dir
            .join(".grok/skills/shared/SKILL.md")
            .is_file());
        assert!(!fx.worktree_dir.join(".grok/skills/only-a").exists());
    }
    assert!(fx
        .worktree_dir
        .join(".grok/skills/only-a/SKILL.md")
        .is_file());

    let guard_both =
        prepare_worktree_fallback_reconcile(&fx.data_dir, &fx.worktree_dir, &[201, 202]).unwrap();
    assert!(!fx.worktree_dir.join(".grok/skills/shared").exists());
    assert!(!fx.worktree_dir.join(".grok/skills/only-a").exists());
    guard_both.commit();

    assert!(manifest_files(&fx.data_dir).is_empty());
    let exclude_text = fs::read_to_string(info_exclude_path(&fx.repo_dir)).unwrap_or_default();
    assert!(!exclude_text.contains(".grok/skills/shared"));
    assert!(!exclude_text.contains(".grok/skills/only-a"));
}

#[test]
fn noop_when_closing_ids_empty_or_worktree_missing_and_drop_skips_missing_worktree() {
    let fx = setup_git_worktree();
    seed_fallback(&fx, 301, &AgentType::Antigravity, &["managed-a"]);
    let canonical_wt = fx
        .worktree_dir
        .canonicalize()
        .expect("canonicalize worktree");
    let (manifest_path, _) = single_manifest(&fx.data_dir);

    {
        let guard =
            prepare_worktree_fallback_reconcile(&fx.data_dir, &fx.worktree_dir, &[301]).unwrap();
        assert!(!fx.worktree_dir.join(".agent/skills/managed-a").exists());
        fs::remove_dir_all(&fx.worktree_dir).expect("remove worktree");
        drop(guard);
    }
    assert!(!fx.worktree_dir.exists());
    assert!(!canonical_wt.exists());
    assert!(!fx.data_dir.join("runtime/reconcile-staging").exists());

    fs::write(&manifest_path, "{corrupt json").expect("corrupt manifest");
    assert_eq!(
        worktree_manifest_path(&fx.data_dir, &canonical_wt),
        manifest_path
    );
    prepare_worktree_fallback_reconcile(&fx.data_dir, &canonical_wt, &[301])
        .expect("missing worktree should noop")
        .commit();

    let fx2 = setup_git_worktree();
    seed_fallback(&fx2, 302, &AgentType::Antigravity, &["managed-b"]);
    let (manifest_path_2, _) = single_manifest(&fx2.data_dir);
    fs::write(&manifest_path_2, "{corrupt json").expect("corrupt manifest 2");
    prepare_worktree_fallback_reconcile(&fx2.data_dir, &fx2.worktree_dir, &[])
        .expect("empty closing ids short-circuits")
        .commit();
}

#[test]
fn skips_unsafe_and_missing_paths_and_rolls_back_mid_prepare_error() {
    let fx = setup_git_worktree();
    let rel_dir = seed_fallback(&fx, 401, &AgentType::Antigravity, &["present"]);
    let outside_dir = fx.worktree_dir.parent().unwrap().join("escaped-skill");
    fs::create_dir_all(&outside_dir).expect("create outside");
    fs::write(outside_dir.join("secret.txt"), "keep me").expect("write outside");

    patch_manifest(
        &fx.data_dir,
        &[("../escaped-skill", 401), (".agent/skills/missing", 401)],
    );
    let guard =
        prepare_worktree_fallback_reconcile(&fx.data_dir, &fx.worktree_dir, &[401]).unwrap();
    assert!(outside_dir.join("secret.txt").is_file());
    assert!(!fx.worktree_dir.join(".agent/skills/present").exists());
    guard.commit();

    seed_fallback(&fx, 402, &AgentType::Antigravity, &["alpha"]);
    seed_skill_dir(
        &fx.worktree_dir.join(rel_dir).join("alpha"),
        "nested",
        "nested body",
    );
    patch_manifest(&fx.data_dir, &[(".agent/skills/alpha/nested", 402)]);

    let _err = prepare_worktree_fallback_reconcile(&fx.data_dir, &fx.worktree_dir, &[402])
        .expect_err("nested path after parent move must fail and roll back");
    assert!(fx
        .worktree_dir
        .join(".agent/skills/alpha/SKILL.md")
        .is_file());
    assert!(fx
        .worktree_dir
        .join(".agent/skills/alpha/nested/SKILL.md")
        .is_file());
    assert!(!fx.data_dir.join("runtime/reconcile-staging").exists());
}

#[test]
fn copy_and_remove_fallback_moves_directory_and_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    let src_dir = dir.path().join("src-dir");
    fs::create_dir_all(src_dir.join("nested")).expect("create src");
    fs::write(src_dir.join("nested/a.txt"), "hello").expect("write a");
    let dst_dir = dir.path().join("dst-dir");
    move_path_via_copy_and_remove(&src_dir, &dst_dir).expect("move dir");
    assert!(!src_dir.exists());
    assert_eq!(
        fs::read_to_string(dst_dir.join("nested/a.txt")).unwrap(),
        "hello"
    );

    let src_file = dir.path().join("single.txt");
    fs::write(&src_file, "file-body").expect("write file");
    let dst_file = dir.path().join("sub/single.txt");
    move_path_via_copy_and_remove(&src_file, &dst_file).expect("move file");
    assert!(!src_file.exists());
    assert_eq!(fs::read_to_string(&dst_file).unwrap(), "file-body");
}
