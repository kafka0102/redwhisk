use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use tempfile::tempdir;

use super::{
    copy_worktree_includes, copy_worktree_includes_with_limits, WorktreeIncludeLimits,
    DEFAULT_MAX_COPY_BYTES, DEFAULT_MAX_COPY_ENTRIES,
};
use crate::git::command::with_interactive_path;

#[test]
fn copies_only_gitignored_files_empty_dirs_and_utf8_paths_with_clean_git_status() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let worktree = temp.path().join("wt");
    init_repo(&repo);

    fs::write(
        repo.join(".gitignore"),
        ".env\n中文 目录/\nempty_ignored/\n",
    )
    .expect("gitignore");
    fs::write(repo.join("tracked.txt"), "tracked\n").expect("tracked");
    git(&repo, &["add", ".gitignore", "tracked.txt"]);
    git(&repo, &["commit", "-m", "initial"]);

    fs::write(repo.join("untracked.txt"), "untracked\n").expect("untracked");
    fs::write(repo.join(".env"), "SECRET=1\n").expect("env");
    fs::create_dir_all(repo.join("中文 目录")).expect("mkdir utf8");
    fs::write(repo.join("中文 目录/密钥.env"), "KEY=2\n").expect("utf8 env");
    fs::create_dir_all(repo.join("empty_ignored")).expect("mkdir empty");
    fs::write(
        repo.join(".worktreeinclude"),
        "*\n中文 目录/\nempty_ignored/\n",
    )
    .expect("worktreeinclude");

    git_add_worktree(&repo, &worktree, "wt-branch");

    let report = copy_worktree_includes(&repo, &worktree);
    assert_eq!(report.copied_files, 2);
    assert_eq!(
        report.copied_bytes,
        ("SECRET=1\n".len() + "KEY=2\n".len()) as u64
    );
    assert_eq!(report.skipped_entries, 0);
    assert!(!report.limit_reached);
    assert_eq!(
        fs::read_to_string(worktree.join(".env")).expect("wt env"),
        "SECRET=1\n"
    );
    assert_eq!(
        fs::read_to_string(worktree.join("中文 目录/密钥.env")).expect("wt utf8"),
        "KEY=2\n"
    );
    assert!(worktree.join("empty_ignored").is_dir());
    assert!(!worktree.join("untracked.txt").exists());
    assert_eq!(git_stdout(&worktree, &["status", "--porcelain"]), "");
}

#[test]
fn prefers_repo_worktreeinclude_and_falls_back_to_worktree_when_repo_missing() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let wt_both = temp.path().join("wt-both");
    init_repo(&repo);

    fs::write(repo.join(".gitignore"), "*.env\n").expect("gitignore");
    fs::write(repo.join(".worktreeinclude"), "wt_only.env\n").expect("tracked wt include");
    git(&repo, &["add", ".gitignore", ".worktreeinclude"]);
    git(&repo, &["commit", "-m", "initial"]);

    fs::write(repo.join("repo_only.env"), "REPO=1\n").expect("repo env");
    fs::write(repo.join("wt_only.env"), "WT=1\n").expect("wt env");
    // 主仓工作区覆盖了 `.worktreeinclude`，与 worktree 检出的版本不同。
    fs::write(repo.join(".worktreeinclude"), "repo_only.env\n").expect("override repo include");

    git_add_worktree(&repo, &wt_both, "wt-both");
    let report = copy_worktree_includes(&repo, &wt_both);
    assert_eq!(report.copied_files, 1);
    assert!(wt_both.join("repo_only.env").exists());
    assert!(!wt_both.join("wt_only.env").exists());

    // 主仓缺失 `.worktreeinclude` 时回退读取 worktree 的 `.worktreeinclude`。
    fs::remove_file(repo.join(".worktreeinclude")).expect("remove repo include");
    let wt_fallback = temp.path().join("wt-fallback");
    git_add_worktree(&repo, &wt_fallback, "wt-fallback");
    let fallback_report = copy_worktree_includes(&repo, &wt_fallback);
    assert_eq!(fallback_report.copied_files, 1);
    assert!(wt_fallback.join("wt_only.env").exists());
    assert!(!wt_fallback.join("repo_only.env").exists());
}

#[test]
fn skips_git_subprocess_when_no_positive_rules_exist() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let worktree = temp.path().join("wt");
    let bin_dir = temp.path().join("bin");
    let sentinel = temp.path().join("git-invoked");
    fs::create_dir_all(&repo).expect("mkdir repo");
    fs::create_dir_all(&worktree).expect("mkdir wt");
    write_fake_git_probe(&bin_dir, &sentinel, 0, "");

    // 两处均无 `.worktreeinclude`
    with_interactive_path(Some(fake_path(&bin_dir)), || {
        let report = copy_worktree_includes(&repo, &worktree);
        assert_eq!(report, super::WorktreeIncludeCopyReport::default());
    });
    assert!(
        !sentinel.exists(),
        "git must not run when include file is absent"
    );

    // 仅含注释与 `!` 取反规则
    fs::write(repo.join(".worktreeinclude"), "# comment\n!ignored.env\n").expect("write comments");
    with_interactive_path(Some(fake_path(&bin_dir)), || {
        let report = copy_worktree_includes(&repo, &worktree);
        assert_eq!(report, super::WorktreeIncludeCopyReport::default());
    });
    assert!(
        !sentinel.exists(),
        "git must not run without positive rules"
    );
}

#[test]
fn prunes_heavy_dirs_and_expands_normal_or_anchored_ignored_dirs() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let worktree = temp.path().join("wt");
    init_repo(&repo);

    fs::write(repo.join(".gitignore"), "node_modules/\ndist/\nsecrets/\n").expect("gitignore");
    fs::write(repo.join("base.txt"), "ok\n").expect("base");
    git(&repo, &["add", ".gitignore", "base.txt"]);
    git(&repo, &["commit", "-m", "init"]);

    fs::create_dir_all(repo.join("node_modules/pkg")).expect("mkdir nm");
    fs::write(repo.join("node_modules/pkg/.env"), "SKIP=1\n").expect("nm env");
    fs::create_dir_all(repo.join("dist/assets")).expect("mkdir dist");
    fs::write(repo.join("dist/assets/config.json"), "{}\n").expect("dist asset");
    fs::write(repo.join("dist/bundle.js"), "skip\n").expect("dist bundle");
    fs::create_dir_all(repo.join("secrets/nested")).expect("mkdir secrets");
    fs::write(repo.join("secrets/nested/.env"), "KEEP=1\n").expect("secrets env");
    fs::write(repo.join(".worktreeinclude"), "**/.env\ndist/assets/**\n").expect("worktreeinclude");

    git_add_worktree(&repo, &worktree, "wt-prune");
    let report = copy_worktree_includes(&repo, &worktree);
    assert_eq!(report.copied_files, 2);
    assert!(worktree.join("secrets/nested/.env").exists());
    assert!(worktree.join("dist/assets/config.json").exists());
    assert!(!worktree.join("node_modules/pkg/.env").exists());
    assert!(!worktree.join("dist/bundle.js").exists());
}

#[test]
fn enforces_default_constants_and_max_bytes_and_max_entries_limits() {
    assert_eq!(DEFAULT_MAX_COPY_BYTES, 2 * 1024 * 1024 * 1024);
    assert_eq!(DEFAULT_MAX_COPY_ENTRIES, 50_000);

    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    init_repo(&repo);

    fs::write(repo.join(".gitignore"), "*.bin\nempty_dir_*/\n").expect("gitignore");
    fs::write(repo.join("base.txt"), "ok\n").expect("base");
    git(&repo, &["add", ".gitignore", "base.txt"]);
    git(&repo, &["commit", "-m", "init"]);

    fs::write(repo.join("a.bin"), "123456").expect("6 bytes");
    fs::write(repo.join("b.bin"), "1234").expect("4 bytes");
    fs::write(repo.join("c.bin"), "1").expect("1 byte");
    fs::write(repo.join(".worktreeinclude"), "*.bin\n").expect("include");

    // max_bytes 精确边界：6 + 4 = 10 允许，第 3 个 +1 超出即停
    let wt_bytes = temp.path().join("wt-bytes");
    git_add_worktree(&repo, &wt_bytes, "wt-bytes");
    let bytes_report = copy_worktree_includes_with_limits(
        &repo,
        &wt_bytes,
        WorktreeIncludeLimits {
            max_bytes: 10,
            max_entries: 100,
        },
    );
    assert_eq!(bytes_report.copied_files, 2);
    assert_eq!(bytes_report.copied_bytes, 10);
    assert!(bytes_report.limit_reached);
    assert!(wt_bytes.join("a.bin").exists());
    assert!(wt_bytes.join("b.bin").exists());
    assert!(!wt_bytes.join("c.bin").exists());

    // max_entries 精确边界：第 3 个触发上限
    let wt_entries = temp.path().join("wt-entries");
    git_add_worktree(&repo, &wt_entries, "wt-entries");
    let entries_report = copy_worktree_includes_with_limits(
        &repo,
        &wt_entries,
        WorktreeIncludeLimits {
            max_bytes: 1024,
            max_entries: 2,
        },
    );
    assert_eq!(entries_report.copied_files, 2);
    assert!(entries_report.limit_reached);
    assert!(!wt_entries.join("c.bin").exists());
}

#[test]
fn degrades_gracefully_on_git_failure_or_invalid_utf8_paths() {
    let temp = tempdir().expect("temp dir");
    let repo = temp.path().join("repo");
    let worktree = temp.path().join("wt");
    let bin_dir = temp.path().join("bin");
    let sentinel = temp.path().join("git-ran");
    fs::create_dir_all(&repo).expect("mkdir repo");
    fs::create_dir_all(&worktree).expect("mkdir wt");
    fs::write(repo.join(".worktreeinclude"), ".env\n").expect("include");

    write_fake_git_probe(&bin_dir, &sentinel, 1, "");
    with_interactive_path(Some(fake_path(&bin_dir)), || {
        let report = copy_worktree_includes(&repo, &worktree);
        assert_eq!(report, super::WorktreeIncludeCopyReport::default());
    });
    assert!(sentinel.exists(), "git probe should have run");

    // git 输出含非 UTF-8 路径字节时跳过异常项并继续拷贝合法项
    fs::write(repo.join(".env"), "OK=1\n").expect("env");
    write_fake_git_raw_script(&bin_dir, "printf 'bad\\377name\\0.env\\0'");
    with_interactive_path(Some(fake_path(&bin_dir)), || {
        let report = copy_worktree_includes(&repo, &worktree);
        assert_eq!(report.copied_files, 1);
        assert_eq!(report.skipped_entries, 1);
    });
    assert_eq!(
        fs::read_to_string(worktree.join(".env")).expect("copied env"),
        "OK=1\n"
    );
}

#[cfg(target_os = "macos")]
#[test]
fn clonefile_copies_and_falls_back_to_fs_copy_on_failure_or_nul_path() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let temp = tempdir().expect("temp dir");
    let src = temp.path().join("src.env");
    let dst_cloned = temp.path().join("dst-cloned.env");
    let dst_fallback = temp.path().join("dst-fallback.env");
    fs::write(&src, "DATA=42\n").expect("write src");

    crate::git::worktree_include_io::copy_file_fast(&src, &dst_cloned).expect("clonefile copy");
    assert_eq!(
        fs::read_to_string(&dst_cloned).expect("read cloned"),
        "DATA=42\n"
    );

    crate::git::worktree_include_io::copy_file_with_cloner(&src, &dst_fallback, |_, _| false)
        .expect("fallback copy");
    assert_eq!(
        fs::read_to_string(&dst_fallback).expect("read fallback"),
        "DATA=42\n"
    );

    let nul_path = Path::new(OsStr::from_bytes(b"/tmp/bad\0path"));
    assert!(!crate::git::worktree_include_io::try_clonefile(
        nul_path,
        &dst_fallback
    ));
}

pub(super) fn init_repo(repo: &Path) {
    fs::create_dir_all(repo).expect("mkdir repo");
    git(repo, &["init"]);
    git(repo, &["config", "user.email", "redwhisk@example.test"]);
    git(repo, &["config", "user.name", "RedWhisk Test"]);
    git(repo, &["checkout", "-b", "main"]);
}

pub(super) fn git_add_worktree(repo: &Path, worktree: &Path, branch: &str) {
    git(
        repo,
        &[
            "worktree",
            "add",
            "-b",
            branch,
            worktree.to_str().expect("wt str"),
            "main",
        ],
    );
}

pub(super) fn git(repo: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(args)
        .current_dir(repo)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&output.stderr)
    );
}

fn git_stdout(repo: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(repo)
        .output()
        .expect("run git");
    assert!(output.status.success());
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

pub(super) fn fake_path(bin_dir: &Path) -> OsString {
    std::env::join_paths([
        bin_dir.to_path_buf(),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
    ])
    .expect("join PATH")
}

fn write_fake_git_probe(bin_dir: &Path, sentinel: &Path, exit_code: i32, stdout_cmd: &str) {
    fs::create_dir_all(bin_dir).expect("mkdir bin");
    let script = bin_dir.join("git");
    fs::write(
        &script,
        format!(
            "#!/bin/sh\nprintf 1 > '{}'\n{stdout_cmd}\nexit {exit_code}\n",
            sentinel.display()
        ),
    )
    .expect("write fake git");
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).expect("chmod fake git");
}

pub(super) fn write_fake_git_raw_script(bin_dir: &Path, body: &str) {
    fs::create_dir_all(bin_dir).expect("mkdir bin");
    let script = bin_dir.join("git");
    fs::write(&script, format!("#!/bin/sh\n{body}\n")).expect("write fake git");
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).expect("chmod fake git");
}
