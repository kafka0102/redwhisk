use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

use rusqlite::params;
use serde_json::json;

use super::workspace::SessionWorkspaceService;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::git::remote::{
    pull_with_progress, push_with_progress, RemoteProgressUpdate, PULL_ABORTED_DUE_TO_CONFLICT,
    PUSH_REQUIRES_MANUAL_SYNC,
};
use crate::types::errors::CommandErrorCode;
use crate::types::session_workspace::ProjectWorkspaceInput;
use crate::types::workspace_remote_progress::{
    WorkspaceRemoteOperation, WorkspaceRemoteProgressEvent, WorkspaceRemoteProgressPhase,
};

struct RemoteRepoFixture {
    _temp_dir: tempfile::TempDir,
    local: PathBuf,
    other: PathBuf,
}

impl RemoteRepoFixture {
    fn new() -> Self {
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

    fn commit_and_push_other(&self, file: &str, content: &str, message: &str) {
        fs::write(self.other.join(file), content).expect("write other");
        git(&self.other, &["add", file]);
        git(&self.other, &["commit", "-m", message]);
        git(&self.other, &["push"]);
    }

    fn commit_local(&self, file: &str, content: &str, message: &str) {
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

fn git(root: &Path, args: &[&str]) {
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

fn git_output(root: &Path, args: &[&str]) -> String {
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

fn open_db_with_project(repo_path: &str) -> rusqlite::Connection {
    let connection = rusqlite::Connection::open_in_memory().expect("open db");
    MigrationRunner::default()
        .run(&connection)
        .expect("migrate");
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'p1', ?1, 0, 0)",
            params![repo_path],
        )
        .expect("insert project");
    connection
}

fn make_service(connection: &rusqlite::Connection) -> SessionWorkspaceService<'_> {
    SessionWorkspaceService::new(
        ProjectRepository::new(connection),
        AgentSessionRepository::new(connection),
    )
}

fn workspace_input(project_id: i64, workspace_path: Option<String>) -> ProjectWorkspaceInput {
    ProjectWorkspaceInput {
        project_id,
        session_id: None,
        workspace_path,
        limit: None,
        offset: None,
        directory_path: None,
    }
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
fn pull_conflict_aborts_and_emits_conflict_reason() {
    use WorkspaceRemoteProgressPhase as Phase;

    let fx = RemoteRepoFixture::new();
    fx.commit_and_push_other("README.md", "remote-change\n", "remote change");
    fx.commit_local("README.md", "local-change\n", "local change");
    git(&fx.local, &["config", "pull.rebase", "false"]);

    let repo_canonical = fx
        .local
        .canonicalize()
        .expect("canonical")
        .to_string_lossy()
        .to_string();
    let connection = open_db_with_project(&repo_canonical);
    let service = make_service(&connection);

    let events = Mutex::new(Vec::<WorkspaceRemoteProgressEvent>::new());
    let sink = |event| events.lock().unwrap().push(event);
    let error = service
        .pull_with_progress(workspace_input(1, Some(repo_canonical)), Some(&sink))
        .expect_err("pull conflict must fail");
    assert_eq!(error.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(error.reason.as_deref(), Some(PULL_ABORTED_DUE_TO_CONFLICT));
    assert!(git_output(&fx.local, &["status", "--porcelain"]).is_empty());

    let recorded = events.into_inner().unwrap();
    let phases: Vec<_> = recorded.iter().map(|event| event.phase).collect();
    assert_eq!(
        phases,
        vec![Phase::FetchingRemote, Phase::IntegratingRemote]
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

#[test]
fn push_with_upstream_diverged_stops_after_fetching_remote() {
    use WorkspaceRemoteProgressPhase as Phase;

    let fx = RemoteRepoFixture::new();
    fx.commit_and_push_other("remote.txt", "remote\n", "remote commit");
    fx.commit_local("local.txt", "local\n", "local commit");

    let repo_canonical = fx
        .local
        .canonicalize()
        .expect("canonical")
        .to_string_lossy()
        .to_string();
    let connection = open_db_with_project(&repo_canonical);
    let service = make_service(&connection);

    let events = Mutex::new(Vec::<WorkspaceRemoteProgressEvent>::new());
    let sink = |event| events.lock().unwrap().push(event);
    let error = service
        .push_with_progress(workspace_input(1, Some(repo_canonical)), Some(&sink))
        .expect_err("diverged push must fail");
    assert_eq!(error.code, CommandErrorCode::AgentSessionValidationFailed);
    assert_eq!(error.reason.as_deref(), Some(PUSH_REQUIRES_MANUAL_SYNC));

    let recorded = events.into_inner().unwrap();
    assert_eq!(recorded.len(), 1);
    assert_eq!(recorded[0].operation, WorkspaceRemoteOperation::Push);
    assert_eq!(recorded[0].phase, Phase::FetchingRemote);
    assert_eq!(
        recorded[0].steps,
        vec![Phase::FetchingRemote, Phase::PushingRemote]
    );
    assert_eq!(recorded[0].detail.as_deref(), Some("git fetch origin"));
}

#[test]
fn service_preserves_request_workspace_path_and_serializes_expected_json() {
    let fx = RemoteRepoFixture::new();
    let raw_repo_path = fx.local.to_string_lossy().to_string();
    let connection = open_db_with_project(&raw_repo_path);
    let service = make_service(&connection);

    let roots = service
        .list_code_workspace_roots(1)
        .expect("list workspace roots")
        .roots;
    let main_root_path = roots
        .into_iter()
        .find(|root| root.is_project_root)
        .expect("project root")
        .path;

    let explicit_events = Mutex::new(Vec::<WorkspaceRemoteProgressEvent>::new());
    let explicit_sink = |event| explicit_events.lock().unwrap().push(event);
    service
        .push_with_progress(
            workspace_input(1, Some(main_root_path.clone())),
            Some(&explicit_sink),
        )
        .expect("push with explicit path");
    let recorded_explicit = explicit_events.into_inner().unwrap();
    assert_eq!(recorded_explicit.len(), 2);
    assert_eq!(
        serde_json::to_value(&recorded_explicit[0]).expect("serialize"),
        json!({
            "projectId": 1,
            "workspacePath": main_root_path,
            "operation": "push",
            "phase": "fetching_remote",
            "steps": ["fetching_remote", "pushing_remote"],
            "detail": "git fetch origin"
        })
    );

    let fallback_events = Mutex::new(Vec::<WorkspaceRemoteProgressEvent>::new());
    let fallback_sink = |event| fallback_events.lock().unwrap().push(event);
    service
        .push_with_progress(workspace_input(1, None), Some(&fallback_sink))
        .expect("push with fallback path");
    let recorded_fallback = fallback_events.into_inner().unwrap();
    assert!(recorded_fallback
        .iter()
        .all(|event| event.workspace_path == main_root_path));

    service
        .push(workspace_input(1, Some(main_root_path)))
        .expect("push convenience wrapper without callback");
}

#[cfg(unix)]
#[test]
fn service_returns_listed_workspace_path_without_canonical_drift() {
    let fx = RemoteRepoFixture::new();
    let canonical_path = fx.local.canonicalize().expect("canonical");
    let symlink_path = fx._temp_dir.path().join("repo-link");
    std::os::unix::fs::symlink(&canonical_path, &symlink_path).expect("symlink");
    let symlink_str = symlink_path.to_string_lossy().to_string();
    let canonical_str = canonical_path.to_string_lossy().to_string();
    assert_ne!(symlink_str, canonical_str);

    let connection = open_db_with_project(&symlink_str);
    let service = make_service(&connection);
    let listed_path = service
        .list_code_workspace_roots(1)
        .expect("roots")
        .roots
        .into_iter()
        .find(|root| root.is_project_root)
        .expect("root")
        .path;

    let events = Mutex::new(Vec::<WorkspaceRemoteProgressEvent>::new());
    let sink = |event| events.lock().unwrap().push(event);
    service
        .push_with_progress(workspace_input(1, Some(symlink_str.clone())), Some(&sink))
        .expect("push with symlink path");
    let recorded = events.into_inner().unwrap();
    assert!(!recorded.is_empty());
    assert!(recorded
        .iter()
        .all(|e| e.workspace_path == symlink_str && e.workspace_path != canonical_str));

    let fb = Mutex::new(Vec::<WorkspaceRemoteProgressEvent>::new());
    let fb_sink = |event| fb.lock().unwrap().push(event);
    service
        .push_with_progress(workspace_input(1, None), Some(&fb_sink))
        .expect("push fallback");
    let fb_events = fb.into_inner().unwrap();
    assert!(!fb_events.is_empty());
    assert!(fb_events.iter().all(|e| e.workspace_path == listed_path));

    let missing = fx._temp_dir.path().join("missing-repo");
    let err = service
        .push_with_progress(
            workspace_input(1, Some(missing.to_string_lossy().to_string())),
            None,
        )
        .expect_err("missing path must fail");
    assert_eq!(err.reason.as_deref(), Some("codeWorkspaceNotFound"));
}
