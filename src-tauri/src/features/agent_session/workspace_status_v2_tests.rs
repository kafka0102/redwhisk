//! Tests for porcelain v2 workspace status parsing and git subprocess counts.

use std::cell::RefCell;
use std::fs;
use std::path::Path;

use tempfile::TempDir;

use super::workspace::tests::{git, init_git_repo};
use super::workspace::{read_workspace_changes_with, run_git_bytes};
use super::workspace_status::{
    has_tracked_changes, parse_porcelain_v2_status, resolve_branch_sync_from_v2_with,
    PorcelainV2BranchInfo,
};
use crate::types::errors::CommandError;
use crate::types::session_workspace::{BranchSyncStatus, WorkspaceChangeKind};

fn setup_repo_with_origin() -> (TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().expect("temp dir");
    let seed = dir.path().join("seed");
    let bare = dir.path().join("bare.git");
    let local = dir.path().join("local");

    fs::create_dir_all(&seed).expect("create seed dir");
    init_git_repo(&seed);
    fs::write(seed.join("base.txt"), "base\n").expect("write base");
    git(&seed, &["add", "base.txt"]);
    git(&seed, &["commit", "-m", "initial"]);
    git(&seed, &["branch", "-M", "main"]);

    git(
        dir.path(),
        &[
            "clone",
            "--bare",
            seed.to_string_lossy().as_ref(),
            bare.to_string_lossy().as_ref(),
        ],
    );
    git(
        dir.path(),
        &[
            "clone",
            bare.to_string_lossy().as_ref(),
            local.to_string_lossy().as_ref(),
        ],
    );
    git(&local, &["config", "user.email", "redwhisk@example.test"]);
    git(&local, &["config", "user.name", "RedWhisk Test"]);
    (dir, local)
}

fn read_changes_counted(
    root: &Path,
) -> (
    crate::types::session_workspace::ProjectWorktreeChangesResponse,
    Vec<Vec<String>>,
) {
    let calls: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
    let response = read_workspace_changes_with(
        root,
        |repo, args| {
            calls
                .borrow_mut()
                .push(args.iter().map(|arg| (*arg).to_string()).collect());
            run_git_bytes(repo, args)
        },
        |repo| {
            let args = ["rev-list", "--count", "HEAD", "--not", "--remotes"];
            calls
                .borrow_mut()
                .push(args.iter().map(|arg| (*arg).to_string()).collect());
            run_git_bytes(repo, &args)
                .ok()
                .and_then(|out| String::from_utf8(out).ok())
                .and_then(|text| text.trim().parse::<usize>().ok())
        },
    )
    .expect("read workspace changes");
    (response, calls.into_inner())
}

#[test]
fn porcelain_v2_parses_branch_headers_and_all_entry_types() {
    let raw = b"\
# branch.oid 1234567890abcdef\0\
# branch.head feature/perf\0\
# branch.upstream origin/feature/perf\0\
# branch.ab +3 -2\0\
# stash 1\0\
1 .M N... 100644 100644 100644 aaa bbb src/with space/\xe4\xb8\xad\xe6\x96\x87.rs\0\
1 A. N... 000000 100644 100644 000 ccc added.rs\0\
2 R. N... 100644 100644 100644 ddd eee R100 new dir/\xe6\x96\xb0.rs\0old dir/\xe6\x97\xa7.rs\0\
2 C. N... 100644 100644 100644 fff ggg C090 copied.rs\0origin.rs\0\
u UU N... 100644 100644 100644 100644 h1 h2 h3 conflict file.rs\0\
? untracked dir/note.txt\0\
! ignored.log\0";

    use WorkspaceChangeKind as K;
    let parsed = parse_porcelain_v2_status(raw).expect("parse porcelain v2");
    assert_eq!(parsed.branch.oid.as_deref(), Some("1234567890abcdef"));
    assert_eq!(parsed.branch.head.as_deref(), Some("feature/perf"));
    assert_eq!(
        parsed.branch.upstream.as_deref(),
        Some("origin/feature/perf")
    );
    assert_eq!(parsed.branch.ahead_behind, Some((3, 2)));
    let got: Vec<_> = parsed
        .entries
        .iter()
        .map(|e| (&*e.status, e.kind.clone(), &*e.path, e.old_path.as_deref()))
        .collect();
    let exp = [
        (
            " M",
            K::Modified,
            "src/with space/\u{4e2d}\u{6587}.rs",
            None,
        ),
        ("A ", K::Added, "added.rs", None),
        (
            "R ",
            K::Renamed,
            "new dir/\u{65b0}.rs",
            Some("old dir/\u{65e7}.rs"),
        ),
        ("C ", K::Copied, "copied.rs", Some("origin.rs")),
        ("UU", K::Modified, "conflict file.rs", None),
        ("??", K::Untracked, "untracked dir/note.txt", None),
    ];
    assert_eq!(got, exp);
}

#[test]
fn porcelain_v2_rejects_malformed_records_with_unparseable_reason() {
    let cases: &[&[u8]] = &[
        b"1 .M N... 100644\0",
        b"1 M N... 100644 100644 100644 a b path.rs\0",
        b"1 .M N... 100644 100644 100644 a b \0",
        b"2 R. N... 100644 100644 100644 a b R100 new.rs\0",
        b"2 R. N... 100644 100644 100644 a b R100 new.rs\0\0",
        b"2 R. N... 100644 100644 100644 a b R100 \0old.rs\0",
        b"u UU N... 100644\0",
        b"u UU N... 100644 100644 100644 100644 a b c \0",
        b"? \0",
        b"!\0",
        b"x unknown\0",
        b"# branch.ab invalid\0",
        b"# branch.ab +x -1\0",
        b"# branch.ab +1 -x\0",
        b"# branch.oid \0",
    ];
    for raw in cases {
        let err: CommandError =
            parse_porcelain_v2_status(raw).expect_err("malformed status should fail");
        assert_eq!(
            err.reason.as_deref(),
            Some("gitStatusUnparseable"),
            "unexpected error for {:?}",
            String::from_utf8_lossy(raw)
        );
    }
}

#[test]
fn has_tracked_changes_and_branch_sync_resolution_cover_all_gates() {
    let added = parse_porcelain_v2_status(
        b"# branch.oid (initial)\0# branch.head main\0\
          1 A. N... 000000 100644 100644 000 aaa staged.txt\0",
    )
    .expect("parse unborn");
    assert!(!has_tracked_changes(&added.entries, &added.branch));

    let mut called = false;
    let sync = resolve_branch_sync_from_v2_with(&added.branch, || {
        called = true;
        Some(5)
    });
    assert_eq!(sync, None);
    assert!(!called);

    let branch_info =
        |head: &str, upstream: Option<&str>, ab: Option<(u64, u64)>| PorcelainV2BranchInfo {
            oid: Some("abc".to_string()),
            head: Some(head.to_string()),
            upstream: upstream.map(ToOwned::to_owned),
            ahead_behind: ab,
        };
    let mut sync = |head: &str, up: Option<&str>, ab: Option<(u64, u64)>, n: usize| {
        resolve_branch_sync_from_v2_with(&branch_info(head, up, ab), || {
            called = true;
            Some(n)
        })
    };
    let st = |u: &str, ahead, behind| {
        Some(BranchSyncStatus {
            upstream: u.into(),
            ahead,
            behind,
        })
    };
    assert_eq!(
        sync("(detached)", Some("origin/main"), Some((1, 0)), 2),
        None
    );
    assert_eq!(sync("", Some("origin/main"), Some((1, 0)), 2), None);
    assert_eq!(sync("HEAD", Some("origin/main"), Some((1, 0)), 2), None);
    assert_eq!(
        sync("main", Some("origin/main"), Some((4, 1)), 99),
        st("origin/main", 4, 1)
    );
    assert!(!called);
    assert_eq!(
        resolve_branch_sync_from_v2_with(&branch_info("feat", Some("origin/feat"), None), || Some(
            2
        )),
        st("origin/feat", 2, 0)
    );
    assert_eq!(
        resolve_branch_sync_from_v2_with(&branch_info("topic", None, None), || Some(0)),
        None
    );
    assert_eq!(
        resolve_branch_sync_from_v2_with(&branch_info("topic", None, None), || Some(3)),
        st("origin/topic", 3, 0)
    );
    let untracked = parse_porcelain_v2_status(b"# branch.oid abc\0? new.txt\0").expect("untracked");
    let tracked = parse_porcelain_v2_status(
        b"# branch.oid abc\01 .M N... 100644 100644 100644 a b file.rs\0",
    )
    .expect("tracked");
    assert!(!has_tracked_changes(&untracked.entries, &untracked.branch));
    assert!(has_tracked_changes(&tracked.entries, &tracked.branch));
}

#[test]
fn read_workspace_changes_counts_git_subprocesses_with_upstream() {
    let (_dir, repo) = setup_repo_with_origin();

    let (clean, clean_calls) = read_changes_counted(&repo);
    assert_eq!(clean_calls.len(), 1);
    assert!(clean.files.is_empty());
    assert_eq!(
        clean
            .branch_sync
            .as_ref()
            .map(|s| (&*s.upstream, s.ahead, s.behind)),
        Some(("origin/main", 0, 0))
    );

    fs::write(repo.join("notes.txt"), "one\ntwo\nthree\n").expect("write notes");
    fs::write(repo.join("blob.bin"), b"a\0b\n").expect("write bin");
    let (untracked, untracked_calls) = read_changes_counted(&repo);
    assert_eq!(untracked_calls.len(), 1);
    let notes = untracked
        .files
        .iter()
        .find(|f| f.file_path == "notes.txt")
        .expect("notes");
    assert_eq!(
        (notes.additions, notes.deletions, notes.is_binary),
        (3, 0, false)
    );
    assert!(
        untracked
            .files
            .iter()
            .find(|f| f.file_path == "blob.bin")
            .expect("blob")
            .is_binary
    );

    fs::write(repo.join("base.txt"), "base\nupdated\n").expect("modify base");
    let (tracked, tracked_calls) = read_changes_counted(&repo);
    assert_eq!(tracked_calls.len(), 2);
    assert!(tracked_calls
        .iter()
        .any(|args| args.first().map(String::as_str) == Some("diff")));
    let base = tracked
        .files
        .iter()
        .find(|f| f.file_path == "base.txt")
        .expect("base");
    assert_eq!((base.additions, base.deletions), (1, 0));
}

#[test]
fn read_workspace_changes_counts_subprocesses_without_upstream_detached_and_unborn() {
    let (_dir, repo) = setup_repo_with_origin();

    git(&repo, &["checkout", "-b", "contained"]);
    let (contained, contained_calls) = read_changes_counted(&repo);
    assert_eq!(contained_calls.len(), 2);
    assert_eq!(contained.branch_sync, None);

    fs::write(repo.join("local.txt"), "x\n").expect("write local");
    git(&repo, &["add", "local.txt"]);
    git(&repo, &["commit", "-m", "local commit"]);
    let (clean_ahead, clean_ahead_calls) = read_changes_counted(&repo);
    assert_eq!(clean_ahead_calls.len(), 2);
    assert_eq!(
        clean_ahead
            .branch_sync
            .as_ref()
            .map(|s| (&*s.upstream, s.ahead, s.behind)),
        Some(("origin/contained", 1, 0))
    );

    fs::write(repo.join("temp.txt"), "u1\nu2\n").expect("write temp");
    assert_eq!(read_changes_counted(&repo).1.len(), 2);

    fs::write(repo.join("local.txt"), "x\ny\n").expect("modify local");
    assert_eq!(read_changes_counted(&repo).1.len(), 3);

    fs::remove_file(repo.join("temp.txt")).expect("remove temp");
    git(&repo, &["checkout", "--", "local.txt"]);
    git(&repo, &["checkout", "--detach", "HEAD"]);
    let (detached, detached_calls) = read_changes_counted(&repo);
    assert_eq!(detached_calls.len(), 1);
    assert_eq!(detached.branch_sync, None);

    let unborn_dir = tempfile::tempdir().expect("unborn dir");
    init_git_repo(unborn_dir.path());
    fs::write(unborn_dir.path().join("first.txt"), "l1\nl2\n").expect("write first");
    git(unborn_dir.path(), &["add", "first.txt"]);
    let (unborn, unborn_calls) = read_changes_counted(unborn_dir.path());
    assert_eq!(
        (
            unborn_calls.len(),
            unborn.branch_sync,
            unborn.files[0].additions
        ),
        (1, None, 2)
    );

    fs::write(repo.join("local.txt"), "x\ny\nz\n").expect("modify for fallback");
    let mut diff_failed = false;
    let fallback = read_workspace_changes_with(
        &repo,
        |r, args| {
            if args.first() == Some(&"diff") {
                diff_failed = true;
                return Err(CommandError::new(
                    crate::types::errors::CommandErrorCode::AgentSessionValidationFailed,
                    "numstat failed",
                ));
            }
            run_git_bytes(r, args)
        },
        |_| None,
    )
    .expect("numstat failure falls back");
    assert!(diff_failed);
    assert_eq!(fallback.files[0].additions, 3);
}
