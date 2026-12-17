use std::fs;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::process::Command;

use tempfile::tempdir;

use super::tests::{fake_path, git, git_add_worktree, init_repo, write_fake_git_raw_script};
use super::{
    copy_worktree_includes, copy_worktree_includes_with_limits, WorktreeIncludeCopyReport,
    WorktreeIncludeLimits,
};
use crate::git::command::with_interactive_path;
use crate::git::worktree_include_io::is_safe_relative_path;

#[test]
fn blocks_escaping_or_unreadable_repo_worktreeinclude_without_falling_back_to_worktree() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let outside = temp.path().join("outside-include");
    let wt_escape = temp.path().join("wt-escape");
    init_repo(&repo);

    fs::write(&outside, ".env\n").expect("outside include");
    fs::write(repo.join(".gitignore"), ".env\n").expect("gitignore");
    // worktree 里有一个合法 `.worktreeinclude`；若主仓 `.worktreeinclude` 越界，绝不静默回退到 worktree。
    fs::write(repo.join(".worktreeinclude"), ".env\n").expect("tracked include");
    git(&repo, &["add", ".gitignore", ".worktreeinclude"]);
    git(&repo, &["commit", "-m", "init"]);

    fs::write(repo.join(".env"), "SECRET=1\n").expect("env");
    fs::remove_file(repo.join(".worktreeinclude")).expect("rm tracked include");
    symlink(&outside, repo.join(".worktreeinclude")).expect("symlink outside");

    git_add_worktree(&repo, &wt_escape, "wt-escape");
    let escape_report = copy_worktree_includes(&repo, &wt_escape);
    assert_eq!(escape_report, WorktreeIncludeCopyReport::default());
    assert!(!wt_escape.join(".env").exists());

    // 主仓 `.worktreeinclude` 为目录（不可读作文件）时同样中止且不回退
    fs::remove_file(repo.join(".worktreeinclude")).expect("rm symlink");
    fs::create_dir_all(repo.join(".worktreeinclude")).expect("dir worktreeinclude");
    let wt_dir = temp.path().join("wt-dir");
    git_add_worktree(&repo, &wt_dir, "wt-dir");
    let dir_report = copy_worktree_includes(&repo, &wt_dir);
    assert_eq!(dir_report, WorktreeIncludeCopyReport::default());
    assert!(!wt_dir.join(".env").exists());
}

#[test]
fn blocks_escaping_worktree_fallback_include_file() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let outside = temp.path().join("outside-include");
    let worktree = temp.path().join("wt");
    init_repo(&repo);

    fs::write(&outside, ".env\n").expect("outside include");
    fs::write(repo.join(".gitignore"), ".env\n").expect("gitignore");
    git(&repo, &["add", ".gitignore"]);
    git(&repo, &["commit", "-m", "init"]);
    fs::write(repo.join(".env"), "SECRET=1\n").expect("env");

    git_add_worktree(&repo, &worktree, "wt-fallback-escape");
    symlink(&outside, worktree.join(".worktreeinclude")).expect("symlink wt include outside");

    let report = copy_worktree_includes(&repo, &worktree);
    assert_eq!(report, WorktreeIncludeCopyReport::default());
    assert!(!worktree.join(".env").exists());
}

#[test]
fn rejects_unsafe_dotgit_parent_dir_and_absolute_paths_from_git_output() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let worktree = temp.path().join("wt");
    let bin_dir = temp.path().join("bin");
    init_repo(&repo);

    fs::write(repo.join("base.txt"), "ok\n").expect("base");
    git(&repo, &["add", "base.txt"]);
    git(&repo, &["commit", "-m", "init"]);
    fs::write(repo.join(".env"), "OK=1\n").expect("env");
    fs::write(repo.join(".worktreeinclude"), "**\n").expect("include all");
    git_add_worktree(&repo, &worktree, "wt-unsafe");

    assert!(!is_safe_relative_path(""));
    assert!(!is_safe_relative_path("."));
    assert!(!is_safe_relative_path("sub/.git"));
    assert!(is_safe_relative_path(".github/workflows/ci.yml"));

    write_fake_git_raw_script(
        &bin_dir,
        "printf '.git/config\\0../escape\\0a/../b\\0/etc/passwd\\0.env\\0'",
    );

    with_interactive_path(Some(fake_path(&bin_dir)), || {
        let report = copy_worktree_includes(&repo, &worktree);
        assert_eq!(report.copied_files, 1);
        assert_eq!(report.skipped_entries, 4);
    });
    assert!(worktree.join(".env").exists());
}

#[test]
fn skips_repo_internal_target_worktree_and_symlinks_into_target_worktree() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    init_repo(&repo);

    fs::write(
        repo.join(".gitignore"),
        ".worktrees/\n.env\nlink-to-wt\nlink-to-wt-file\n",
    )
    .expect("gitignore");
    fs::write(repo.join("base.txt"), "ok\n").expect("base");
    git(&repo, &["add", ".gitignore", "base.txt"]);
    git(&repo, &["commit", "-m", "init"]);

    let worktree = repo.join(".worktrees/wt-internal");
    git_add_worktree(&repo, &worktree, "wt-internal");
    fs::write(repo.join(".env"), "OK=1\n").expect("env");
    fs::write(worktree.join("wt-secret.txt"), "WT_ONLY\n").expect("wt file");
    symlink(&worktree, repo.join("link-to-wt")).expect("symlink to wt");
    symlink(worktree.join("wt-secret.txt"), repo.join("link-to-wt-file"))
        .expect("symlink to wt child");
    fs::write(repo.join(".worktreeinclude"), "**\n").expect("include all");

    let report = copy_worktree_includes(&repo, &worktree);
    assert_eq!(report.copied_files, 1);
    assert!(report.skipped_entries >= 3);
    assert!(worktree.join(".env").exists());
    assert!(!worktree.join(".worktrees/wt-internal").exists());
    assert!(!worktree.join("link-to-wt").exists());
    assert!(!worktree.join("link-to-wt-file").exists());
}

#[test]
fn validates_symlinks_breaks_directory_cycles_and_copies_in_repo_file_symlink() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let outside_file = temp.path().join("outside.txt");
    let worktree = temp.path().join("wt");
    init_repo(&repo);

    fs::write(&outside_file, "OUTSIDE\n").expect("outside");
    fs::write(
        repo.join(".gitignore"),
        "broken-link\nunrelated-broken\nescape-link\ngit-link\ncycle/\nvalid-link\nlink-dir\nonly-sym-dir\nreal-dir/\nonly-real-dir/\ntarget.txt\n",
    )
    .expect("gitignore");
    fs::write(repo.join("base.txt"), "ok\n").expect("base");
    git(&repo, &["add", ".gitignore", "base.txt"]);
    git(&repo, &["commit", "-m", "init"]);

    fs::write(repo.join("target.txt"), "REAL_CONTENT\n").expect("target");
    symlink(repo.join("target.txt"), repo.join("valid-link")).expect("valid symlink");
    symlink(repo.join("missing.txt"), repo.join("broken-link")).expect("broken symlink");
    symlink(repo.join("missing.txt"), repo.join("unrelated-broken")).expect("unrelated broken");
    symlink(&outside_file, repo.join("escape-link")).expect("escape symlink");
    symlink(repo.join(".git/HEAD"), repo.join("git-link")).expect("dotgit symlink");

    fs::create_dir_all(repo.join("real-dir")).expect("mkdir real-dir");
    fs::write(repo.join("real-dir/sub.env"), "DIR_SYM=1\n").expect("sub env");
    symlink(repo.join("real-dir"), repo.join("link-dir")).expect("dir symlink");
    fs::create_dir_all(repo.join("only-real-dir")).expect("mkdir only-real-dir");
    fs::write(repo.join("only-real-dir/item.env"), "DIR_ONLY_SYM=1\n").expect("item env");
    symlink(repo.join("only-real-dir"), repo.join("only-sym-dir")).expect("dir only symlink");

    fs::create_dir_all(repo.join("cycle/sub")).expect("mkdir cycle");
    fs::write(repo.join("cycle/sub/keep.env"), "CYCLE_OK=1\n").expect("keep env");
    symlink(repo.join("cycle"), repo.join("cycle/sub/back-to-cycle")).expect("dir cycle");

    fs::write(
        repo.join(".worktreeinclude"),
        "valid-link\nbroken-link\nescape-link\ngit-link\ncycle/**\nlink-dir/sub.env\nonly-sym-dir/\n",
    )
    .expect("include");

    git_add_worktree(&repo, &worktree, "wt-symlinks");
    let report = copy_worktree_includes(&repo, &worktree);

    assert_eq!(report.copied_files, 4);
    assert_eq!(report.skipped_entries, 3);
    assert_eq!(
        fs::read_to_string(worktree.join("only-sym-dir/item.env")).expect("read dir only symlink"),
        "DIR_ONLY_SYM=1\n"
    );
    let copied_meta = fs::symlink_metadata(worktree.join("valid-link")).expect("copied link meta");
    assert!(!copied_meta.file_type().is_symlink());
    assert_eq!(
        fs::read_to_string(worktree.join("valid-link")).expect("read copied link"),
        "REAL_CONTENT\n"
    );
    assert_eq!(
        fs::read_to_string(worktree.join("link-dir/sub.env")).expect("read dir symlink"),
        "DIR_SYM=1\n"
    );
    assert_eq!(
        fs::read_to_string(worktree.join("cycle/sub/keep.env")).expect("read cycle sibling"),
        "CYCLE_OK=1\n"
    );
    assert!(!worktree.join("broken-link").exists());
    assert!(!worktree.join("escape-link").exists());
    assert!(!worktree.join("git-link").exists());
}

#[test]
fn never_overwrites_existing_destination_and_degrades_on_copy_error_and_fifo() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let worktree = temp.path().join("wt");
    init_repo(&repo);

    fs::write(
        repo.join(".gitignore"),
        ".env\nblocked/\nunreadable.env\npipe.fifo\n",
    )
    .expect("gitignore");
    git(&repo, &["add", ".gitignore"]);
    git(&repo, &["commit", "-m", "init"]);

    fs::write(repo.join(".env"), "FROM_REPO\n").expect("repo env");
    fs::write(repo.join("unreadable.env"), "SECRET\n").expect("unreadable env");
    fs::set_permissions(
        repo.join("unreadable.env"),
        fs::Permissions::from_mode(0o000),
    )
    .expect("chmod 000");
    let mkfifo_status = Command::new("mkfifo")
        .arg(repo.join("pipe.fifo"))
        .status()
        .expect("mkfifo");
    assert!(mkfifo_status.success());

    git_add_worktree(&repo, &worktree, "wt-existing");
    fs::write(worktree.join(".env"), "EXISTING_WT\n").expect("existing wt env");
    fs::write(worktree.join("blocked"), "wt-file-blocks-dir\n").expect("wt blocker");
    fs::create_dir_all(repo.join("blocked")).expect("repo dir named blocked");
    fs::write(repo.join("blocked/sub.env"), "CONFLICT\n").expect("conflict env");
    fs::write(repo.join(".worktreeinclude"), "**\n").expect("include");

    let report = copy_worktree_includes(&repo, &worktree);
    fs::set_permissions(
        repo.join("unreadable.env"),
        fs::Permissions::from_mode(0o644),
    )
    .expect("restore chmod");

    assert_eq!(
        fs::read_to_string(worktree.join(".env")).expect("wt env preserved"),
        "EXISTING_WT\n"
    );
    assert_eq!(report.copied_files, 0);
    assert!(report.skipped_entries >= 2);
}

#[test]
fn enforces_empty_dir_entry_limit_and_oversized_single_file_limit() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let wt_empty = temp.path().join("wt-empty");
    let wt_big = temp.path().join("wt-big");
    init_repo(&repo);

    fs::write(repo.join(".gitignore"), "empty_a/\nempty_b/\nz_big.bin\n").expect("gitignore");
    fs::write(repo.join("base.txt"), "ok\n").expect("base");
    git(&repo, &["add", ".gitignore", "base.txt"]);
    git(&repo, &["commit", "-m", "init"]);

    fs::create_dir_all(repo.join("empty_a")).expect("mkdir a");
    fs::create_dir_all(repo.join("empty_b")).expect("mkdir b");
    fs::write(repo.join("z_big.bin"), "1234567890").expect("big bin");
    fs::write(
        repo.join(".worktreeinclude"),
        "empty_a/\nempty_b/\nz_big.bin\n",
    )
    .expect("include");

    git_add_worktree(&repo, &wt_empty, "wt-empty-limit");
    let empty_report = copy_worktree_includes_with_limits(
        &repo,
        &wt_empty,
        WorktreeIncludeLimits {
            max_bytes: 1024,
            max_entries: 1,
        },
    );
    assert!(empty_report.limit_reached);
    assert!(wt_empty.join("empty_a").is_dir());
    assert!(!wt_empty.join("empty_b").exists());
    assert!(!wt_empty.join("z_big.bin").exists());

    fs::write(repo.join(".worktreeinclude"), "z_big.bin\n").expect("include big");
    git_add_worktree(&repo, &wt_big, "wt-big-limit");
    let big_report = copy_worktree_includes_with_limits(
        &repo,
        &wt_big,
        WorktreeIncludeLimits {
            max_bytes: 5,
            max_entries: 10,
        },
    );
    assert!(big_report.limit_reached);
    assert_eq!(big_report.copied_files, 0);
    assert!(!wt_big.join("z_big.bin").exists());
}

#[test]
fn skips_heavy_dir_symlink_pointing_to_dir_with_matching_files_without_skip_count() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let worktree = temp.path().join("wt");
    init_repo(&repo);

    fs::write(repo.join(".gitignore"), "node_modules\ndist/\n").expect("gitignore");
    fs::write(repo.join("base.txt"), "ok\n").expect("base");
    git(&repo, &["add", ".gitignore", "base.txt"]);
    git(&repo, &["commit", "-m", "init"]);

    fs::create_dir_all(repo.join("dist/real-pkg")).expect("mkdir real-pkg");
    fs::write(repo.join("dist/real-pkg/.env"), "HEAVY=1\n").expect("env");
    symlink(repo.join("dist/real-pkg"), repo.join("node_modules")).expect("nm symlink");
    fs::write(repo.join(".worktreeinclude"), "**/.env\n").expect("include");

    git_add_worktree(&repo, &worktree, "wt-heavy-symlink");
    let report = copy_worktree_includes(&repo, &worktree);

    assert_eq!(report.copied_files, 0);
    assert_eq!(report.skipped_entries, 0);
    assert!(!worktree.join("node_modules/.env").exists());
}

#[test]
fn counts_broken_symlink_matched_only_by_dir_rule_as_skipped() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let worktree = temp.path().join("wt");
    init_repo(&repo);

    fs::write(repo.join(".gitignore"), "broken-dir-link\n").expect("gitignore");
    fs::write(repo.join("base.txt"), "ok\n").expect("base");
    git(&repo, &["add", ".gitignore", "base.txt"]);
    git(&repo, &["commit", "-m", "init"]);

    symlink(repo.join("missing-dir"), repo.join("broken-dir-link")).expect("broken dir link");
    fs::write(repo.join(".worktreeinclude"), "broken-dir-link/\n").expect("include");

    git_add_worktree(&repo, &worktree, "wt-broken-dir-link");
    let report = copy_worktree_includes(&repo, &worktree);

    assert_eq!(report.copied_files, 0);
    assert_eq!(report.skipped_entries, 1);
    assert!(!worktree.join("broken-dir-link").exists());
}

#[test]
fn silently_skips_unmatched_repo_internal_target_worktree_without_skip_count() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    init_repo(&repo);

    fs::write(repo.join(".gitignore"), ".worktrees/\n.env\n").expect("gitignore");
    fs::write(repo.join("base.txt"), "ok\n").expect("base");
    git(&repo, &["add", ".gitignore", "base.txt"]);
    git(&repo, &["commit", "-m", "init"]);

    let worktree = repo.join(".worktrees/wt-target");
    git_add_worktree(&repo, &worktree, "wt-target");
    fs::write(repo.join(".env"), "OK=1\n").expect("env");
    fs::create_dir_all(worktree.join("sub")).expect("mkdir wt sub");
    fs::write(worktree.join("sub/.env"), "WT_ONLY=1\n").expect("wt nested env");
    fs::write(repo.join(".worktreeinclude"), ".env\n").expect("include");

    let report = copy_worktree_includes(&repo, &worktree);

    assert_eq!(report.copied_files, 1);
    assert_eq!(report.skipped_entries, 0);
    assert!(worktree.join(".env").exists());
    assert!(!worktree.join(".worktrees/wt-target").exists());
}
