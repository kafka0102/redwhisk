use std::fs;
use std::path::Path;
use std::process::Command;

use super::{
    format_status_porcelain, parse_changed_files_z, parse_head_and_git_dir,
    parse_porcelain_z_display_paths, read_git_snapshot, read_git_snapshot_with, run_git,
    run_git_bytes, GitChangedFile, GitOperationState, GitStatusError,
};

fn git(repo: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(repo)
        .output()
        .expect("run git");
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn init_repo_with_commit(repo: &Path) {
    git(repo, &["init", "-b", "main"]);
    git(repo, &["config", "user.email", "test@example.com"]);
    git(repo, &["config", "user.name", "Tester"]);
    fs::write(repo.join("tracked.txt"), "initial\n").expect("write tracked");
    git(repo, &["add", "tracked.txt"]);
    git(repo, &["commit", "-m", "initial"]);
}

fn entry(status: &str, path: &str, old_path: Option<&str>) -> GitChangedFile {
    GitChangedFile {
        status: status.to_string(),
        path: path.to_string(),
        old_path: old_path.map(str::to_string),
    }
}

#[test]
fn parses_copy_entries_from_porcelain_z() {
    let files = parse_changed_files_z(b"C  copied file.txt\0original file.txt\0")
        .expect("parse copy entry");

    assert_eq!(files.len(), 1);
    assert_eq!(files[0].status, "C ");
    assert_eq!(files[0].path, "copied file.txt");
    assert_eq!(files[0].old_path.as_deref(), Some("original file.txt"));
}

#[test]
fn parses_rename_entries_with_tabs_and_quotes_from_porcelain_z() {
    let files = parse_changed_files_z(b"R  renamed file\t\"quoted\".txt\0tracked.txt\0")
        .expect("parse rename entry");

    assert_eq!(files.len(), 1);
    assert_eq!(files[0].status, "R ");
    assert_eq!(files[0].path, "renamed file\t\"quoted\".txt");
    assert_eq!(files[0].old_path.as_deref(), Some("tracked.txt"));
}

#[test]
fn rejects_malformed_porcelain_z_entries() {
    let error = parse_changed_files_z(b"M\0").expect_err("parse should fail");

    assert!(matches!(error, GitStatusError::GitStatusParseFailed(_)));
}

#[test]
fn read_git_snapshot_runs_single_rev_parse_and_single_status_z() {
    let temp = tempfile::tempdir().expect("temp dir");
    init_repo_with_commit(temp.path());
    fs::write(temp.path().join("tracked.txt"), "edited\n").expect("write tracked");
    fs::write(temp.path().join("new.txt"), "new\n").expect("write new");

    let calls: std::cell::RefCell<Vec<Vec<String>>> = std::cell::RefCell::new(Vec::new());
    let record = |args: &[&str]| {
        calls
            .borrow_mut()
            .push(args.iter().map(|s| (*s).to_string()).collect());
    };
    let snapshot = read_git_snapshot_with(
        temp.path(),
        |repo, args| {
            record(args);
            run_git(repo, args)
        },
        |repo, args| {
            record(args);
            run_git_bytes(repo, args)
        },
    )
    .expect("snapshot");

    assert_eq!(
        *calls.borrow(),
        vec![
            vec!["rev-parse", "HEAD", "--git-dir"],
            vec!["status", "--porcelain=v1", "-z"],
        ]
    );
    assert_eq!(snapshot.head.len(), 40);
    assert!(!snapshot.is_clean);
    assert_eq!(snapshot.changed_files.len(), 2);
    assert_eq!(snapshot.status_porcelain, " M tracked.txt\n?? new.txt");
}

#[test]
fn parse_head_and_git_dir_resolves_relative_and_absolute_paths() {
    let temp = tempfile::tempdir().expect("temp dir");
    let repo = temp.path();

    let (head, git_dir) =
        parse_head_and_git_dir(repo, "abc123\r\n.git\r\n").expect("relative git-dir");
    assert_eq!(head, "abc123");
    assert_eq!(git_dir, repo.join(".git"));

    let abs = repo.join("abs-git-dir");
    let input = format!("def456\n{}", abs.display());
    let (head, git_dir) = parse_head_and_git_dir(repo, &input).expect("absolute git-dir");
    assert_eq!(head, "def456");
    assert_eq!(git_dir, abs);
}

#[test]
fn parse_head_and_git_dir_handles_trailing_newlines_and_preserves_git_dir_spaces() {
    let temp = tempfile::tempdir().expect("temp dir");
    let repo = temp.path();

    for (input, expected_head, expected_dir) in [
        ("abc123\n.git", "abc123", ".git"),
        ("abc123\n.git\n", "abc123", ".git"),
        ("abc123\n.git\r\n", "abc123", ".git"),
        ("abc123\r\n.git\r\n", "abc123", ".git"),
        ("abc123\nworktree dir ", "abc123", "worktree dir "),
        ("abc123\nworktree dir \n", "abc123", "worktree dir "),
    ] {
        let (head, git_dir) = parse_head_and_git_dir(repo, input)
            .unwrap_or_else(|error| panic!("expected valid output for {input:?}: {error}"));
        assert_eq!(head, expected_head, "head mismatch for {input:?}");
        assert_eq!(
            git_dir,
            repo.join(expected_dir),
            "git_dir mismatch for {input:?}"
        );
    }
}

#[test]
fn parse_head_and_git_dir_rejects_missing_empty_or_extra_lines() {
    let repo = Path::new("/tmp");
    for bad in [
        "abc123",
        "\n.git",
        "   \n.git",
        "abc123\rfoo\n.git",
        "abc123\r\r\n.git",
        "abc123\n   ",
        "abc123\n\n.git",
        "abc123\r\n\r\n.git\r\n",
        "abc123\n.git\n   ",
        "abc123\n.git\n\n",
        "abc123\n.git\nextra",
        "abc123\n.git\rextra",
    ] {
        assert!(
            matches!(
                parse_head_and_git_dir(repo, bad),
                Err(GitStatusError::GitOutputInvalid { .. })
            ),
            "expected invalid output for {bad:?}"
        );
    }
}

#[test]
fn format_status_porcelain_handles_empty_plain_rename_copy_and_multi() {
    assert_eq!(format_status_porcelain(&[]), "");
    assert_eq!(
        format_status_porcelain(&[
            entry(" M", "tracked.txt", None),
            entry("??", "new.txt", None),
        ]),
        " M tracked.txt\n?? new.txt"
    );
    assert_eq!(
        format_status_porcelain(&[
            entry("R ", "new.txt", Some("old.txt")),
            entry("C ", "dst.txt", Some("src.txt")),
        ]),
        "R  old.txt -> new.txt\nC  src.txt -> dst.txt"
    );
    assert_eq!(
        format_status_porcelain(&[
            entry(" M", "a.txt", None),
            entry("R ", "c.txt", Some("b.txt")),
            entry("??", "d.txt", None),
        ]),
        " M a.txt\nR  b.txt -> c.txt\n?? d.txt"
    );
}

#[test]
fn read_git_snapshot_works_in_linked_worktree_including_merge_conflict() {
    let temp = tempfile::tempdir().expect("temp dir");
    let main_repo = temp.path().join("main");
    let wt_repo = temp.path().join("wt");
    fs::create_dir_all(&main_repo).expect("mkdir main");
    init_repo_with_commit(&main_repo);

    git(&main_repo, &["branch", "side"]);
    git(
        &main_repo,
        &["worktree", "add", wt_repo.to_str().expect("wt str"), "side"],
    );
    assert!(read_git_snapshot(&wt_repo).expect("clean wt").is_clean);

    fs::write(main_repo.join("tracked.txt"), "main-change\n").expect("main edit");
    git(&main_repo, &["commit", "-am", "main change"]);

    fs::write(wt_repo.join("tracked.txt"), "dirty\n").expect("dirty wt");
    let dirty = read_git_snapshot(&wt_repo).expect("dirty wt snapshot");
    assert!(!dirty.is_clean);
    assert_eq!(dirty.status_porcelain, " M tracked.txt");
    assert_eq!(dirty.operation_state, GitOperationState::None);

    fs::write(wt_repo.join("tracked.txt"), "side-change\n").expect("side edit");
    git(&wt_repo, &["commit", "-am", "side change"]);

    let merge_out = Command::new("git")
        .args(["merge", "main"])
        .current_dir(&wt_repo)
        .output()
        .expect("run merge");
    assert!(!merge_out.status.success(), "expected merge conflict");

    let conflicted = read_git_snapshot(&wt_repo).expect("conflicted wt snapshot");
    assert_eq!(
        conflicted.operation_state,
        GitOperationState::MergeInProgress
    );
    assert!(conflicted.status_porcelain.contains("UU tracked.txt"));
    assert!(conflicted
        .changed_files
        .iter()
        .any(|f| f.status == "UU" && f.path == "tracked.txt"));
}

#[test]
fn parse_porcelain_z_display_paths_handles_utf8_quotes_and_empty_records() {
    assert_eq!(parse_porcelain_z_display_paths(b""), Vec::<String>::new());
    assert_eq!(
        parse_porcelain_z_display_paths("?? docs/中文 \"a\".md\0".as_bytes()),
        vec!["docs/中文 \"a\".md"]
    );
    assert_eq!(
        parse_porcelain_z_display_paths(b"\0\0 M a.txt\0\0"),
        vec!["a.txt"]
    );
}

#[test]
fn parse_porcelain_z_display_paths_formats_rename_copy_and_missing_source() {
    assert_eq!(
        parse_porcelain_z_display_paths("R  docs/新名.md\0docs/旧名.md\0".as_bytes()),
        vec!["docs/旧名.md -> docs/新名.md"]
    );
    assert_eq!(
        parse_porcelain_z_display_paths("C  docs/副本.md\0docs/原件.md\0".as_bytes()),
        vec!["docs/原件.md -> docs/副本.md"]
    );
    assert_eq!(
        parse_porcelain_z_display_paths("R  docs/新名.md\0".as_bytes()),
        vec!["docs/新名.md"]
    );
    assert_eq!(
        parse_porcelain_z_display_paths("C  docs/副本.md\0".as_bytes()),
        vec!["docs/副本.md"]
    );
}

#[test]
fn parse_porcelain_z_display_paths_handles_short_and_non_space_separator_records() {
    // 复合条件 record.len() < 4 || record[2] != b' ' 独立正反例：
    // 1. 仅左子条件为真（len == 3 且 record[2] == b' '）。
    assert_eq!(parse_porcelain_z_display_paths(b"M  \0"), vec!["M"]);
    assert_eq!(
        parse_porcelain_z_display_paths(b"   \0"),
        Vec::<String>::new()
    );
    // 2. 仅右子条件为真（len >= 4 且 record[2] != b' '）。
    assert_eq!(
        parse_porcelain_z_display_paths(b"M__path\0"),
        vec!["M__path"]
    );
    assert_eq!(
        parse_porcelain_z_display_paths(b"\t\t\t\t\0"),
        Vec::<String>::new()
    );
    // 3. 左右子条件皆真（len < 4 且非空格分隔）。
    assert_eq!(parse_porcelain_z_display_paths(b"M \0"), vec!["M"]);
    assert_eq!(parse_porcelain_z_display_paths(b"x\0"), vec!["x"]);
    // 4. 左右子条件皆假（len == 4 且 record[2] == b' '，常规条目）。
    assert_eq!(parse_porcelain_z_display_paths(b" M a\0"), vec!["a"]);
}
