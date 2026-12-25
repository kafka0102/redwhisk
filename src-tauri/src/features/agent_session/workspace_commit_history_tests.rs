use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};

use tempfile::TempDir;

use super::super::workspace::tests::{git, init_git_repo};
use super::super::workspace::{run_git, run_git_bytes};
use super::{read_workspace_commit_history_with, CommitHistoryGit};
use crate::types::errors::{CommandError, CommandErrorCode};
use crate::types::session_workspace::ProjectWorktreeCommitHistoryResponse;

const HEAD_AND_WORKTREE_ARGS: &[&str] = &[
    "rev-parse",
    "--path-format=absolute",
    "--git-dir",
    "--git-common-dir",
    "--symbolic-full-name",
    "HEAD",
];
const REFS_PROBE_ARGS: &[&str] = &[
    "for-each-ref",
    "--format=%(HEAD)%09%(refname)%09%(refname:short)%09%(upstream:short)%09%(upstream:track)",
    "refs/heads",
    "refs/remotes",
];

struct RecordingGit {
    commands: RefCell<Vec<Vec<String>>>,
    fail_on: RefCell<Vec<Vec<String>>>,
    stubs: RefCell<Vec<(Vec<String>, String)>>,
}

impl RecordingGit {
    fn new() -> Self {
        Self {
            commands: RefCell::new(Vec::new()),
            fail_on: RefCell::new(Vec::new()),
            stubs: RefCell::new(Vec::new()),
        }
    }

    fn with_stub(expected: &[&str], output: &str) -> Self {
        let recorder = Self::new();
        recorder.stubs.borrow_mut().push((
            expected.iter().map(|s| (*s).to_string()).collect(),
            output.to_string(),
        ));
        recorder
    }

    fn with_failure(expected: &[&str]) -> Self {
        let recorder = Self::new();
        recorder
            .fail_on
            .borrow_mut()
            .push(expected.iter().map(|s| (*s).to_string()).collect());
        recorder
    }

    fn count_exact(&self, expected: &[&str]) -> usize {
        self.commands
            .borrow()
            .iter()
            .filter(|cmd| cmd.iter().map(String::as_str).eq(expected.iter().copied()))
            .count()
    }

    fn has_exact(&self, expected: &[&str]) -> bool {
        self.count_exact(expected) > 0
    }

    fn has_prefix(&self, prefix: &[&str]) -> bool {
        self.commands.borrow().iter().any(|cmd| {
            cmd.len() >= prefix.len()
                && cmd[..prefix.len()]
                    .iter()
                    .map(String::as_str)
                    .eq(prefix.iter().copied())
        })
    }

    fn position_of(&self, expected: &[&str]) -> Option<usize> {
        self.commands
            .borrow()
            .iter()
            .position(|cmd| cmd.iter().map(String::as_str).eq(expected.iter().copied()))
    }

    fn arg_at_for(&self, cmd_name: &str, idx: usize) -> Vec<String> {
        self.commands
            .borrow()
            .iter()
            .filter(|c| c.first().map(String::as_str) == Some(cmd_name))
            .map(|c| c[idx].clone())
            .collect()
    }
    fn record_command(&self, args: &[&str]) -> Result<(), CommandError> {
        let recorded: Vec<String> = args.iter().map(|s| (*s).to_string()).collect();
        self.commands.borrow_mut().push(recorded.clone());
        if self.fail_on.borrow().contains(&recorded) {
            return Err(CommandError::new(
                CommandErrorCode::AgentSessionValidationFailed,
                format!("injected failure for {:?}", recorded),
            ));
        }
        Ok(())
    }
}

impl CommitHistoryGit for RecordingGit {
    fn run_git(&self, root: &Path, args: &[&str]) -> Result<String, CommandError> {
        self.record_command(args)?;
        let recorded: Vec<String> = args.iter().map(|s| (*s).to_string()).collect();
        if let Some((_, output)) = self.stubs.borrow().iter().find(|(cmd, _)| *cmd == recorded) {
            return Ok(output.clone());
        }
        run_git(root, args)
    }

    fn run_git_bytes(&self, root: &Path, args: &[&str]) -> Result<Vec<u8>, CommandError> {
        self.record_command(args)?;
        run_git_bytes(root, args)
    }
}

fn commit_file(root: &Path, name: &str, content: &str, msg: &str) -> String {
    fs::write(root.join(name), content).expect("write file");
    git(root, &["add", name]);
    git(root, &["commit", "-m", msg]);
    run_git(root, &["rev-parse", "HEAD"])
        .expect("head")
        .trim()
        .to_string()
}

fn init_repo_with_main(root: &Path, msg: &str) -> String {
    init_git_repo(root);
    let head = commit_file(root, "base.txt", "1\n", msg);
    git(root, &["branch", "-M", "main"]);
    head
}

fn init_main_repo(msg: &str) -> (TempDir, String) {
    let dir = tempfile::tempdir().expect("temp dir");
    let head = init_repo_with_main(dir.path(), msg);
    (dir, head)
}

fn init_worktree_repo(wt_name: &str, msg: &str) -> (TempDir, PathBuf, PathBuf, String) {
    let dir = tempfile::tempdir().expect("temp dir");
    let repo_root = dir.path().join("repo");
    let wt_path = dir.path().join(wt_name);
    fs::create_dir_all(&repo_root).expect("create repo");
    let head = init_repo_with_main(&repo_root, msg);
    (dir, repo_root, wt_path, head)
}

fn add_origin_ref(root: &Path, ref_name: &str, hash: &str) {
    if run_git(root, &["remote", "get-url", "origin"]).is_err() {
        git(
            root,
            &["remote", "add", "origin", "https://example.com/fake.git"],
        );
    }
    git(root, &["update-ref", ref_name, hash]);
}

fn set_branch_upstream(root: &Path, remote_branch: &str) {
    git(root, &["branch", "--set-upstream-to", remote_branch]);
}

fn add_worktree(repo_root: &Path, wt_path: &Path, branch: &str, base: &str) {
    let wt_str = wt_path.to_str().expect("utf-8 path");
    git(repo_root, &["worktree", "add", "-B", branch, wt_str, base]);
}

fn read_history(
    git_impl: &RecordingGit,
    root: &Path,
    base: Option<&str>,
) -> ProjectWorktreeCommitHistoryResponse {
    read_workspace_commit_history_with(git_impl, root, base, None, None).expect("read history")
}

fn assert_all_unpushed(history: &ProjectWorktreeCommitHistoryResponse) {
    assert!(!history.commits.is_empty());
    assert!(history
        .commits
        .iter()
        .all(|c| !c.is_pushed && c.pushed_to.is_none()));
}

#[test]
fn ac1_1_upstream_uses_unpushed_range_only_and_sets_pushed_to() {
    let (dir, _) = init_main_repo("base");
    let root = dir.path();
    git(root, &["checkout", "-b", "dev"]);
    let pushed_hash = commit_file(root, "a.txt", "a\n", "pushed");
    add_origin_ref(root, "refs/remotes/origin/dev", &pushed_hash);
    set_branch_upstream(root, "origin/dev");
    let local_hash = commit_file(root, "b.txt", "b\n", "local");

    let rec = RecordingGit::new();
    let history = read_history(&rec, root, None);
    assert!(!history.commits[0].is_pushed && history.commits[0].pushed_to.is_none());
    assert!(history.commits[1..]
        .iter()
        .all(|c| c.is_pushed && c.pushed_to.as_deref() == Some("origin/dev")));
    assert!(rec.has_exact(&["rev-list", "origin/dev..HEAD"]));
    assert!(!rec.has_exact(&["rev-list", "origin/dev"]));

    // 全已推送时 `<upstream>..HEAD` 返回空输出，仍应全部标记为已推送。
    add_origin_ref(root, "refs/remotes/origin/dev", &local_hash);
    let all_pushed = read_history(&RecordingGit::new(), root, None);
    assert!(all_pushed
        .commits
        .iter()
        .all(|c| c.is_pushed && c.pushed_to.as_deref() == Some("origin/dev")));
}

#[test]
fn ac1_2_no_upstream_main_with_remote_ref_checks_remote_then_not_remotes() {
    let (dir, tracked_hash) = init_main_repo("tracked");
    let root = dir.path();
    add_origin_ref(root, "refs/remotes/origin/master", &tracked_hash);
    commit_file(root, "local.txt", "2\n", "local");

    let rec = RecordingGit::new();
    let history = read_history(&rec, root, None);
    assert!(!history.commits[0].is_pushed && history.commits[0].pushed_to.is_none());
    assert!(history.commits[1].is_pushed && history.commits[1].pushed_to.is_none());

    assert_eq!(rec.count_exact(HEAD_AND_WORKTREE_ARGS), 1);
    assert_eq!(rec.count_exact(REFS_PROBE_ARGS), 1);
    assert_eq!(
        rec.count_exact(&["rev-parse", "--abbrev-ref", "@{upstream}"]),
        0
    );
    let probe_pos = rec.position_of(REFS_PROBE_ARGS).expect("refs probe");
    let rev_pos = rec
        .position_of(&["rev-list", "HEAD", "--not", "--remotes"])
        .expect("rev-list HEAD --not --remotes");
    assert!(probe_pos < rev_pos);
    assert!(!rec.has_exact(&["rev-list", "--remotes"]));
}

#[test]
fn ac1_2_no_upstream_main_without_remote_refs_skips_rev_list() {
    let (dir, _) = init_main_repo("local only");
    let rec = RecordingGit::new();
    let history = read_history(&rec, dir.path(), None);
    assert_all_unpushed(&history);
    assert_eq!(rec.count_exact(HEAD_AND_WORKTREE_ARGS), 1);
    assert_eq!(rec.count_exact(REFS_PROBE_ARGS), 1);
    assert!(!rec.has_prefix(&["rev-list"]));
}

#[test]
fn ac1_3_linked_worktree_without_upstream_skips_remote_probes() {
    let (_dir, repo_root, wt_path, head) = init_worktree_repo("wt-feature", "on remote");
    add_origin_ref(&repo_root, "refs/remotes/origin/master", &head);
    add_worktree(&repo_root, &wt_path, "feature", "main");

    let rec = RecordingGit::new();
    let history = read_history(&rec, &wt_path, Some("main"));
    assert!(history.is_worktree);
    assert_all_unpushed(&history);
    assert_eq!(rec.count_exact(HEAD_AND_WORKTREE_ARGS), 1);
    assert_eq!(rec.count_exact(REFS_PROBE_ARGS), 1);
    assert!(!rec.has_prefix(&["rev-parse", "--verify"]));
    assert!(!rec.has_exact(&["rev-list", "HEAD", "--not", "--remotes"]));
    assert!(!rec.has_exact(&["rev-list", "--remotes"]));
}

#[test]
fn ac1_3_detached_head_without_upstream_skips_remote_probes() {
    let (dir, head) = init_main_repo("on remote");
    let root = dir.path();
    add_origin_ref(root, "refs/remotes/origin/master", &head);
    git(root, &["checkout", "--detach"]);

    let rec = RecordingGit::new();
    let history = read_history(&rec, root, None);
    assert!(!history.is_worktree);
    assert_all_unpushed(&history);
    assert_eq!(rec.count_exact(HEAD_AND_WORKTREE_ARGS), 1);
    assert_eq!(rec.count_exact(REFS_PROBE_ARGS), 0);
    assert!(!rec.has_prefix(&["rev-list"]));
}

#[test]
fn ac1_4_unpushed_command_failures_degrade_to_all_unpushed() {
    let (dir1, head1) = init_main_repo("tracked");
    add_origin_ref(dir1.path(), "refs/remotes/origin/main", &head1);
    set_branch_upstream(dir1.path(), "origin/main");
    let rec1 = RecordingGit::with_failure(&["rev-list", "origin/main..HEAD"]);
    assert_all_unpushed(&read_history(&rec1, dir1.path(), None));
    assert!(rec1.has_exact(&["rev-list", "origin/main..HEAD"]));

    let (dir2, head2) = init_main_repo("tracked");
    add_origin_ref(dir2.path(), "refs/remotes/origin/master", &head2);

    let rec2 = RecordingGit::with_failure(REFS_PROBE_ARGS);
    assert_all_unpushed(&read_history(&rec2, dir2.path(), None));
    assert!(!rec2.has_exact(&["rev-list", "HEAD", "--not", "--remotes"]));

    let rec3 = RecordingGit::with_failure(&["rev-list", "HEAD", "--not", "--remotes"]);
    assert_all_unpushed(&read_history(&rec3, dir2.path(), None));
    assert!(rec3.has_exact(&["rev-list", "HEAD", "--not", "--remotes"]));
}

#[test]
fn ac1_5_current_upstream_called_once_in_non_primary_worktree() {
    let (_dir, repo_root, wt_path, base_hash) = init_worktree_repo("wt-feat", "base");
    add_worktree(&repo_root, &wt_path, "feat", "main");
    add_origin_ref(&repo_root, "refs/remotes/origin/feat", &base_hash);
    set_branch_upstream(&wt_path, "origin/feat");
    commit_file(&wt_path, "f.txt", "2\n", "feat commit");

    let rec = RecordingGit::new();
    let history = read_history(&rec, &wt_path, None);
    assert!(history.is_worktree);
    assert_eq!(history.base_branch.as_deref(), Some("origin/feat"));
    assert_eq!(rec.count_exact(HEAD_AND_WORKTREE_ARGS), 1);
    assert_eq!(rec.count_exact(REFS_PROBE_ARGS), 1);
    assert_eq!(
        rec.count_exact(&["rev-parse", "--abbrev-ref", "@{upstream}"]),
        0
    );
    assert!(!rec.has_prefix(&["rev-parse", "--verify"]));
}

#[test]
fn ac1_6_find_branch_base_priority_prefers_preferred_then_upstream_then_candidates() {
    let (_dir, repo_root, wt_path, _) = init_worktree_repo("wt-feat", "c1");
    git(&repo_root, &["branch", "devlop"]);
    let upstream_hash = commit_file(&repo_root, "c2.txt", "2\n", "c2");
    add_origin_ref(&repo_root, "refs/remotes/origin/up-base", &upstream_hash);
    git(&repo_root, &["checkout", "-b", "preferred-base"]);
    commit_file(&repo_root, "c3.txt", "3\n", "c3");

    add_worktree(&repo_root, &wt_path, "feat", "preferred-base");
    set_branch_upstream(&wt_path, "origin/up-base");
    commit_file(&wt_path, "c4.txt", "4\n", "c4");

    // 1) preferred_base 优先于 upstream（且两者指向不同 commit）
    let h1 = read_history(&RecordingGit::new(), &wt_path, Some("preferred-base"));
    assert_eq!(h1.base_branch.as_deref(), Some("preferred-base"));
    assert!(h1.commits[0].is_created_in_worktree && !h1.commits[1].is_created_in_worktree);

    // 2) preferred_base 不存在时回退到 upstream，优先于 candidates
    let h2 = read_history(&RecordingGit::new(), &wt_path, Some("missing-base"));
    assert_eq!(h2.base_branch.as_deref(), Some("origin/up-base"));
    assert!(h2.commits[0].is_created_in_worktree && h2.commits[1].is_created_in_worktree);
    assert!(!h2.commits[2].is_created_in_worktree);

    // 3) 无 upstream 时从 candidates 回退，同时存在 devlop(c1) 和 main(c2) 优先命中靠前的 devlop
    git(&wt_path, &["branch", "--unset-upstream"]);
    let h3 = read_history(&RecordingGit::new(), &wt_path, None);
    assert_eq!(h3.base_branch.as_deref(), Some("devlop"));
}

#[test]
fn ac1_6_candidate_fallback_single_for_each_ref_skips_current_missing_and_orphan() {
    let (_dir, repo_root, wt_path, _) = init_worktree_repo("wt-devlop", "main one");
    git(&repo_root, &["checkout", "--orphan", "tmp-orphan"]);
    let orphan_hash = commit_file(&repo_root, "o.txt", "o\n", "orphan");
    add_origin_ref(&repo_root, "refs/remotes/origin/devlop", &orphan_hash);
    git(&repo_root, &["checkout", "main"]);
    git(&repo_root, &["branch", "-D", "tmp-orphan"]);

    add_worktree(&repo_root, &wt_path, "devlop", "main");
    commit_file(&wt_path, "d1.txt", "2\n", "devlop change");

    let rec = RecordingGit::new();
    let history = read_history(&rec, &wt_path, None);
    assert_eq!(history.base_branch.as_deref(), Some("main"));
    assert_eq!(rec.count_exact(HEAD_AND_WORKTREE_ARGS), 1);
    assert_eq!(rec.count_exact(REFS_PROBE_ARGS), 1);
    assert_eq!(
        rec.count_exact(&["rev-parse", "--abbrev-ref", "@{upstream}"]),
        0
    );
    assert!(!rec.has_prefix(&["rev-parse", "--verify"]));
    assert_eq!(
        rec.arg_at_for("merge-base", 2),
        vec!["origin/devlop", "main"]
    );
}

#[test]
fn gone_upstream_is_ignored_and_local_branch_upstream_is_recognized() {
    let (dir, head) = init_main_repo("base");
    let root = dir.path();
    add_origin_ref(root, "refs/remotes/origin/main", &head);
    set_branch_upstream(root, "origin/main");
    git(root, &["update-ref", "-d", "refs/remotes/origin/main"]);

    let gone_rec = RecordingGit::new();
    let gone_history = read_history(&gone_rec, root, None);
    assert_all_unpushed(&gone_history);
    assert!(!gone_rec.has_prefix(&["rev-list"]));

    git(root, &["branch", "local-base"]);
    set_branch_upstream(root, "local-base");
    commit_file(root, "local.txt", "2\n", "ahead of local-base");

    let local_rec = RecordingGit::new();
    let local_history = read_history(&local_rec, root, None);
    assert!(!local_history.commits[0].is_pushed);
    assert_eq!(
        local_history.commits[1].pushed_to.as_deref(),
        Some("local-base")
    );
    assert!(local_history.commits[1].is_pushed);
    assert!(local_rec.has_exact(&["rev-list", "local-base..HEAD"]));
    assert!(!local_rec.has_prefix(&["rev-parse", "--verify"]));
}

#[test]
fn probe_helpers_validate_empty_dirs_short_ref_rows_and_gone_flag() {
    let dir = tempfile::tempdir().expect("temp dir");
    let root = dir.path();
    for bad in [
        "\n/common\nrefs/heads/main",
        "/git\n\nrefs/heads/main",
        "/git\n/common",
    ] {
        let rec = RecordingGit::with_stub(HEAD_AND_WORKTREE_ARGS, bad);
        assert!(super::probe_head_and_worktree(&rec, root).is_err());
    }
    let refs = |out| super::probe_refs(&RecordingGit::with_stub(REFS_PROBE_ARGS, out), root);
    let gone = refs(" \trefs/heads/o\to\torigin/o\t\n*\trefs/heads/m\tm\torigin/m\t[gone]\n \trefs/remotes/origin/m\torigin/m\t\t");
    assert_eq!((gone.upstream, gone.has_remote), (None, true));
    assert_eq!(
        refs(" \trefs/heads/o\to\torigin/o\t\n \trefs/remotes/origin/o\torigin/o\t\t").upstream,
        None
    );
    assert_eq!(refs("*\trefs/heads/main\tmain").upstream, None);
    assert_eq!(
        refs("*\trefs/heads/m\tm\torigin/m\n \trefs/remotes/origin/m\torigin/m\t\t")
            .upstream
            .as_deref(),
        Some("origin/m")
    );
}
