use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

use tempfile::tempdir;

use super::worktree::{
    create_worktree_for_branch_with_progress, create_worktree_for_issue_with_progress,
    recreate_issue_worktree_from_base_with_progress,
};
use super::worktree_include::{
    has_effective_worktree_include_file, has_repo_worktree_include_file,
};

#[test]
fn repo_worktree_include_probes_true_and_fires_after_add_before_copy() {
    let temp = tempdir().expect("tempdir");
    let repo_dir = temp.path().join("repo");
    let worktree_root = temp.path().join("worktrees");
    init_git_repo(&repo_dir);
    commit_files(
        &repo_dir,
        &[
            (".gitignore", ".env\n"),
            (".worktreeinclude", ".env\n"),
            ("base.txt", "base\n"),
        ],
        "add worktreeinclude",
    );
    write_rel(&repo_dir, ".env", "API_KEY=repo-secret\n");

    assert!(has_repo_worktree_include_file(&repo_dir));

    let branch_wt_expected = worktree_root.join("session-probe-branch");
    let branch_hits = AtomicUsize::new(0);
    let branch_cb = || {
        assert!(
            branch_wt_expected.is_dir(),
            "must fire after git worktree add"
        );
        assert!(
            !branch_wt_expected.join(".env").exists(),
            "must fire before copy_worktree_includes"
        );
        branch_hits.fetch_add(1, Ordering::SeqCst);
    };
    let branch_wt = create_worktree_for_branch_with_progress(
        &repo_dir,
        &worktree_root,
        "session-probe-branch",
        "main",
        Some(&branch_cb),
    )
    .expect("create branch worktree");
    assert_eq!(branch_hits.load(Ordering::SeqCst), 1);
    assert!(has_effective_worktree_include_file(
        &repo_dir,
        &branch_wt.workspace_path
    ));
    assert_eq!(
        fs::read_to_string(Path::new(&branch_wt.workspace_path).join(".env")).unwrap(),
        "API_KEY=repo-secret\n"
    );

    let issue_hits = AtomicUsize::new(0);
    let issue_cb = || {
        issue_hits.fetch_add(1, Ordering::SeqCst);
    };
    let issue_wt = create_worktree_for_issue_with_progress(
        &repo_dir,
        &worktree_root,
        91,
        "main",
        Some(&issue_cb),
    )
    .expect("create issue worktree");
    assert_eq!(issue_hits.load(Ordering::SeqCst), 1);
    assert_eq!(
        fs::read_to_string(Path::new(&issue_wt.workspace_path).join(".env")).unwrap(),
        "API_KEY=repo-secret\n"
    );

    let recreated_dir = worktree_root.join("recreated-issue-92");
    let recreate_hits = AtomicUsize::new(0);
    let recreate_cb = || {
        assert!(recreated_dir.is_dir(), "must fire after git worktree add");
        assert!(
            !recreated_dir.join(".env").exists(),
            "must fire before copy_worktree_includes"
        );
        recreate_hits.fetch_add(1, Ordering::SeqCst);
    };
    recreate_issue_worktree_from_base_with_progress(
        &repo_dir,
        &recreated_dir,
        "issue-92-recreate",
        "main",
        Some(&recreate_cb),
    )
    .expect("recreate issue worktree");
    assert_eq!(recreate_hits.load(Ordering::SeqCst), 1);
    assert_eq!(
        fs::read_to_string(recreated_dir.join(".env")).unwrap(),
        "API_KEY=repo-secret\n"
    );
}

#[test]
fn fallback_worktree_include_probes_effective_only_and_fires_callback() {
    let temp = tempdir().expect("tempdir");
    let repo_dir = temp.path().join("repo");
    let worktree_root = temp.path().join("worktrees");
    init_git_repo(&repo_dir);
    commit_files(
        &repo_dir,
        &[(".gitignore", ".env\n"), ("base.txt", "main\n")],
        "main",
    );
    git(&repo_dir, &["checkout", "-b", "feat-fallback"]);
    commit_files(
        &repo_dir,
        &[(".worktreeinclude", ".env\n")],
        "add fallback include",
    );
    git(&repo_dir, &["checkout", "main"]);
    write_rel(&repo_dir, ".env", "FALLBACK=ok\n");

    assert!(!has_repo_worktree_include_file(&repo_dir));

    let hits = AtomicUsize::new(0);
    let cb = || {
        hits.fetch_add(1, Ordering::SeqCst);
    };
    let branch_wt = create_worktree_for_branch_with_progress(
        &repo_dir,
        &worktree_root,
        "session-fb",
        "feat-fallback",
        Some(&cb),
    )
    .expect("branch fallback");
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    assert!(has_effective_worktree_include_file(
        &repo_dir,
        &branch_wt.workspace_path
    ));
    assert_eq!(
        fs::read_to_string(Path::new(&branch_wt.workspace_path).join(".env")).unwrap(),
        "FALLBACK=ok\n"
    );

    let recreated_dir = worktree_root.join("recreated-fb");
    recreate_issue_worktree_from_base_with_progress(
        &repo_dir,
        &recreated_dir,
        "issue-fb",
        "feat-fallback",
        Some(&cb),
    )
    .expect("recreate fallback");
    assert_eq!(hits.load(Ordering::SeqCst), 2);
    assert_eq!(
        fs::read_to_string(recreated_dir.join(".env")).unwrap(),
        "FALLBACK=ok\n"
    );
}

#[test]
fn blocked_repo_worktree_include_never_falls_back_or_fires_callback() {
    let temp = tempdir().expect("tempdir");
    let repo_dir = temp.path().join("repo");
    let worktree_root = temp.path().join("worktrees");
    init_git_repo(&repo_dir);
    commit_files(
        &repo_dir,
        &[(".gitignore", ".env\n"), ("base.txt", "main\n")],
        "main",
    );
    git(&repo_dir, &["checkout", "-b", "feat-valid"]);
    commit_files(
        &repo_dir,
        &[(".worktreeinclude", ".env\n")],
        "branch include",
    );
    git(&repo_dir, &["checkout", "main"]);
    write_rel(&repo_dir, ".env", "SECRET=blocked\n");

    #[cfg(unix)]
    {
        let outside = temp.path().join("outside-include");
        fs::write(&outside, ".env\n").expect("write outside");
        std::os::unix::fs::symlink(&outside, repo_dir.join(".worktreeinclude"))
            .expect("create escaping symlink");

        assert!(!has_repo_worktree_include_file(&repo_dir));
        let hits = AtomicUsize::new(0);
        let cb = || {
            hits.fetch_add(1, Ordering::SeqCst);
        };
        let created = create_worktree_for_branch_with_progress(
            &repo_dir,
            &worktree_root,
            "session-escaped",
            "feat-valid",
            Some(&cb),
        )
        .expect("create worktree with blocked repo include");
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        assert!(!has_effective_worktree_include_file(
            &repo_dir,
            &created.workspace_path
        ));
        assert!(!Path::new(&created.workspace_path).join(".env").exists());
        fs::remove_file(repo_dir.join(".worktreeinclude")).expect("remove symlink");
    }

    // 非常规文件（目录）同样视作 Blocked，不回退到 worktree 分支规则
    fs::create_dir_all(repo_dir.join(".worktreeinclude")).expect("dir include");
    assert!(!has_repo_worktree_include_file(&repo_dir));
    let dir_hits = AtomicUsize::new(0);
    let dir_cb = || {
        dir_hits.fetch_add(1, Ordering::SeqCst);
    };
    let created_dir = create_worktree_for_issue_with_progress(
        &repo_dir,
        &worktree_root,
        93,
        "feat-valid",
        Some(&dir_cb),
    )
    .expect("create worktree with dir include");
    assert_eq!(dir_hits.load(Ordering::SeqCst), 0);
    assert!(!has_effective_worktree_include_file(
        &repo_dir,
        &created_dir.workspace_path
    ));
    assert!(!Path::new(&created_dir.workspace_path).join(".env").exists());
}

#[test]
fn missing_worktree_include_and_existing_dir_early_return_skip_callback() {
    let temp = tempdir().expect("tempdir");
    let repo_dir = temp.path().join("repo");
    let worktree_root = temp.path().join("worktrees");
    init_git_repo(&repo_dir);
    commit_files(&repo_dir, &[("base.txt", "plain\n")], "plain");

    assert!(!has_repo_worktree_include_file(&repo_dir));
    let hits = AtomicUsize::new(0);
    let cb = || {
        hits.fetch_add(1, Ordering::SeqCst);
    };
    let created = create_worktree_for_branch_with_progress(
        &repo_dir,
        &worktree_root,
        "session-plain",
        "main",
        Some(&cb),
    )
    .expect("create plain worktree");
    assert_eq!(hits.load(Ordering::SeqCst), 0);
    assert!(!has_effective_worktree_include_file(
        &repo_dir,
        &created.workspace_path
    ));

    // 主仓补齐合法 .worktreeinclude 后，验证已存在目录早退不触发回调
    commit_files(
        &repo_dir,
        &[(".gitignore", ".env\n"), (".worktreeinclude", ".env\n")],
        "add include",
    );
    write_rel(&repo_dir, ".env", "SHOULD_NOT_COPY=1\n");
    let existing_dir = worktree_root.join("existing-issue-dir");
    write_rel(&existing_dir, ".env", "KEEP=1\n");
    recreate_issue_worktree_from_base_with_progress(
        &repo_dir,
        &existing_dir,
        "issue-existing",
        "main",
        Some(&cb),
    )
    .expect("early return on existing dir");
    assert_eq!(hits.load(Ordering::SeqCst), 0);
    assert_eq!(
        fs::read_to_string(existing_dir.join(".env")).unwrap(),
        "KEEP=1\n"
    );
}

fn init_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo dir");
    git(repo_dir, &["init"]);
    git(repo_dir, &["config", "user.email", "redwhisk@example.test"]);
    git(repo_dir, &["config", "user.name", "RedWhisk Test"]);
    git(repo_dir, &["checkout", "-b", "main"]);
}

fn commit_files(repo_dir: &Path, files: &[(&str, &str)], message: &str) {
    for (rel_path, content) in files {
        write_rel(repo_dir, rel_path, content);
    }
    let mut args = vec!["add"];
    args.extend(files.iter().map(|(rel_path, _)| *rel_path));
    git(repo_dir, &args);
    git(repo_dir, &["commit", "-m", message]);
}

fn write_rel(root: &Path, rel_path: &str, content: &str) {
    let target = root.join(rel_path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).expect("create parent dirs");
    }
    fs::write(target, content).expect("write file");
}

fn git(repo_dir: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(args)
        .current_dir(repo_dir)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&output.stderr)
    );
}
