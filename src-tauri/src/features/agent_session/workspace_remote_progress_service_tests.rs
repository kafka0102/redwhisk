use std::sync::Mutex;

use rusqlite::params;
use serde_json::json;

use super::workspace::SessionWorkspaceService;
use super::workspace_remote_progress_tests::{git_output, RemoteRepoFixture};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::git::remote::{PULL_ABORTED_DUE_TO_CONFLICT, PUSH_REQUIRES_MANUAL_SYNC};
use crate::types::errors::CommandErrorCode;
use crate::types::session_workspace::ProjectWorkspaceInput;
use crate::types::workspace_remote_progress::{
    WorkspaceRemoteOperation, WorkspaceRemoteProgressEvent, WorkspaceRemoteProgressPhase,
};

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

#[test]
fn pull_conflict_aborts_and_emits_conflict_reason() {
    use WorkspaceRemoteProgressPhase as Phase;

    let fx = RemoteRepoFixture::new();
    fx.commit_and_push_other("README.md", "remote-change\n", "remote change");
    fx.commit_local("README.md", "local-change\n", "local change");
    super::workspace_remote_progress_tests::git(&fx.local, &["config", "pull.rebase", "false"]);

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
