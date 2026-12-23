use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

use crate::git::remote::{pull_with_progress, push_with_progress, RemoteProgressUpdate};
use crate::types::workspace_remote_progress::WorkspaceRemoteProgressPhase;

pub(super) struct RemoteRepoFixture {
    pub(super) _temp_dir: tempfile::TempDir,
    pub(super) local: PathBuf,
    other: PathBuf,
}

impl RemoteRepoFixture {
    pub(super) fn new() -> Self {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let seed = temp_dir.path().join("seed");
        let bare = temp_dir.path().join("remote.git");
        let local = temp_dir.path().join("local");
        let other = temp_dir.path().join("other");

        init_base_repo(&seed);
        git(
            temp_dir.path(),
            &[
                "clone",
                "--bare",
                seed.to_string_lossy().as_ref(),
                bare.to_string_lossy().as_ref(),
            ],
        );
        git(
            temp_dir.path(),
            &[
                "clone",
                bare.to_string_lossy().as_ref(),
                local.to_string_lossy().as_ref(),
            ],
        );
        git(
            temp_dir.path(),
            &[
                "clone",
                bare.to_string_lossy().as_ref(),
                other.to_string_lossy().as_ref(),
            ],
        );
        configure_git_user(&local);
        configure_git_user(&other);

        Self {
            _temp_dir: temp_dir,
            local,
            other,
        }
    }

    pub(super) fn commit_and_push_other(&self, file: &str, content: &str, message: &str) {
        fs::write(self.other.join(file), content).expect("write other");
        git(&self.other, &["add", file]);
        git(&self.other, &["commit", "-m", message]);
        git(&self.other, &["push"]);
    }

    pub(super) fn commit_local(&self, file: &str, content: &str, message: &str) {
        fs::write(self.local.join(file), content).expect("write local");
        git(&self.local, &["add", file]);
        git(&self.local, &["commit", "-m", message]);
    }
}

fn init_base_repo(repo_root: &Path) {
    fs::create_dir_all(repo_root).expect("create repo dir");
    git(repo_root, &["init"]);
    configure_git_user(repo_root);
    fs::write(repo_root.join("README.md"), "base\n").expect("write");
    git(repo_root, &["add", "README.md"]);
    git(repo_root, &["commit", "-m", "base"]);
    git(repo_root, &["branch", "-M", "main"]);
}

fn configure_git_user(root: &Path) {
    git(root, &["config", "user.email", "test@example.com"]);
    git(root, &["config", "user.name", "Test User"]);
}

pub(super) fn git(root: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(args)
        .current_dir(root)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

pub(super) fn git_output(root: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(root)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn assert_all_ascii_updates(updates: &[RemoteProgressUpdate]) {
    for update in updates {
        if let Some(detail) = &update.detail {
            assert!(detail.is_ascii(), "detail must be pure ASCII: {detail}");
        }
    }
}

#[test]
fn pull_and_push_without_upstream_emit_zero_events() {
    let fx = RemoteRepoFixture::new();
    git(&fx.local, &["checkout", "-b", "no-upstream"]);
    fs::write(fx.local.join("new.txt"), "hello\n").expect("write");
    git(&fx.local, &["add", "new.txt"]);
    git(&fx.local, &["commit", "-m", "new branch commit"]);

    let pull_updates = Mutex::new(Vec::<RemoteProgressUpdate>::new());
    let pull_sink = |update| pull_updates.lock().unwrap().push(update);
    assert!(pull_with_progress(&fx.local, Some(&pull_sink)).is_err());
    assert!(pull_updates.into_inner().unwrap().is_empty());

    let push_updates = Mutex::new(Vec::<RemoteProgressUpdate>::new());
    let push_sink = |update| push_updates.lock().unwrap().push(update);
    push_with_progress(&fx.local, Some(&push_sink)).expect("push without upstream");
    assert!(push_updates.into_inner().unwrap().is_empty());
}

#[test]
fn pull_with_upstream_emits_two_steps_for_rebase_and_merge() {
    use WorkspaceRemoteProgressPhase as Phase;

    let fx_rebase = RemoteRepoFixture::new();
    fx_rebase.commit_and_push_other("remote.txt", "from-other\n", "remote commit");
    git(&fx_rebase.local, &["config", "pull.rebase", "true"]);

    let rebase_updates = Mutex::new(Vec::<RemoteProgressUpdate>::new());
    let rebase_sink = |update| rebase_updates.lock().unwrap().push(update);
    pull_with_progress(&fx_rebase.local, Some(&rebase_sink)).expect("rebase pull");
    let rebase_events = rebase_updates.into_inner().unwrap();
    assert_all_ascii_updates(&rebase_events);
    assert_eq!(
        rebase_events,
        vec![
            RemoteProgressUpdate {
                phase: Phase::FetchingRemote,
                steps: vec![Phase::FetchingRemote, Phase::IntegratingRemote],
                detail: Some("git fetch origin main".to_string()),
            },
            RemoteProgressUpdate {
                phase: Phase::IntegratingRemote,
                steps: vec![Phase::FetchingRemote, Phase::IntegratingRemote],
                detail: Some("git rebase origin/main".to_string()),
            },
        ]
    );

    let fx_merge = RemoteRepoFixture::new();
    fx_merge.commit_and_push_other("remote.txt", "from-other\n", "remote commit");
    git(&fx_merge.local, &["config", "pull.rebase", "false"]);

    let merge_updates = Mutex::new(Vec::<RemoteProgressUpdate>::new());
    let merge_sink = |update| merge_updates.lock().unwrap().push(update);
    pull_with_progress(&fx_merge.local, Some(&merge_sink)).expect("merge pull");
    let merge_events = merge_updates.into_inner().unwrap();
    assert_all_ascii_updates(&merge_events);
    assert_eq!(
        merge_events,
        vec![
            RemoteProgressUpdate {
                phase: Phase::FetchingRemote,
                steps: vec![Phase::FetchingRemote, Phase::IntegratingRemote],
                detail: Some("git fetch origin main".to_string()),
            },
            RemoteProgressUpdate {
                phase: Phase::IntegratingRemote,
                steps: vec![Phase::FetchingRemote, Phase::IntegratingRemote],
                detail: Some("git merge --no-edit origin/main".to_string()),
            },
        ]
    );
}

#[test]
fn push_with_upstream_equal_and_ahead_emit_two_steps() {
    use WorkspaceRemoteProgressPhase as Phase;

    let fx = RemoteRepoFixture::new();
    let equal_updates = Mutex::new(Vec::<RemoteProgressUpdate>::new());
    let equal_sink = |update| equal_updates.lock().unwrap().push(update);
    push_with_progress(&fx.local, Some(&equal_sink)).expect("equal push");
    let equal_events = equal_updates.into_inner().unwrap();
    assert_all_ascii_updates(&equal_events);
    assert_eq!(
        equal_events,
        vec![
            RemoteProgressUpdate {
                phase: Phase::FetchingRemote,
                steps: vec![Phase::FetchingRemote, Phase::PushingRemote],
                detail: Some("git fetch origin".to_string()),
            },
            RemoteProgressUpdate {
                phase: Phase::PushingRemote,
                steps: vec![Phase::FetchingRemote, Phase::PushingRemote],
                detail: Some("git push origin HEAD:main".to_string()),
            },
        ]
    );

    fx.commit_local("ahead.txt", "ahead\n", "ahead commit");
    let ahead_updates = Mutex::new(Vec::<RemoteProgressUpdate>::new());
    let ahead_sink = |update| ahead_updates.lock().unwrap().push(update);
    push_with_progress(&fx.local, Some(&ahead_sink)).expect("ahead push");
    let ahead_events = ahead_updates.into_inner().unwrap();
    assert_all_ascii_updates(&ahead_events);
    assert_eq!(ahead_events, equal_events);
}

#[test]
fn push_with_upstream_behind_only_expands_to_three_steps_and_fast_forwards() {
    use WorkspaceRemoteProgressPhase as Phase;

    let fx = RemoteRepoFixture::new();
    fx.commit_and_push_other("remote.txt", "remote\n", "remote commit");
    let remote_tip = git_output(&fx.other, &["rev-parse", "HEAD"]);

    let updates = Mutex::new(Vec::<RemoteProgressUpdate>::new());
    let sink = |update| updates.lock().unwrap().push(update);
    push_with_progress(&fx.local, Some(&sink)).expect("behind-only ff push");

    let recorded = updates.into_inner().unwrap();
    assert_all_ascii_updates(&recorded);
    assert_eq!(
        recorded,
        vec![
            RemoteProgressUpdate {
                phase: Phase::FetchingRemote,
                steps: vec![Phase::FetchingRemote, Phase::PushingRemote],
                detail: Some("git fetch origin".to_string()),
            },
            RemoteProgressUpdate {
                phase: Phase::FastForwarding,
                steps: vec![
                    Phase::FetchingRemote,
                    Phase::FastForwarding,
                    Phase::PushingRemote,
                ],
                detail: Some("git merge --ff-only origin/main".to_string()),
            },
            RemoteProgressUpdate {
                phase: Phase::PushingRemote,
                steps: vec![
                    Phase::FetchingRemote,
                    Phase::FastForwarding,
                    Phase::PushingRemote,
                ],
                detail: Some("git push origin HEAD:main".to_string()),
            },
        ]
    );
    assert_eq!(git_output(&fx.local, &["rev-parse", "HEAD"]), remote_tip);
}
