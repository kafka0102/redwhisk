use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::Command;
use std::sync::{Arc, RwLock};
use std::thread;

use rusqlite::params;
use tempfile::TempDir;

use super::issue_source_multi_commands::{
    clear_multica_pat_in_data_dir, create_multica_issue_source_in_data_dir,
    create_multica_issue_source_with_emit, delete_project_issue_source_in_data_dir,
    list_project_issue_sources_in_data_dir, run_issue_source_blocking_in_data_dir,
    update_multica_issue_source_in_data_dir,
};
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::features::project::ProjectService;
use crate::local_data_service::LocalDataService;
use crate::secret_store::{InMemorySecretStore, SecretStore};
use crate::types::errors::CommandErrorCode;
use crate::types::project::{
    CreateProjectInput, CreateProjectIssueSourceInput, ProjectWorktreeLocation,
};
use crate::types::project_issue_source::{
    CreateMulticaIssueSourceInput, IssueProgressMode, IssueSyncScope, UpdateMulticaIssueSourceInput,
};

pub(super) fn create_project(data_dir: &std::path::Path, repos: &TempDir, name: &str) -> i64 {
    let repo_path = repos.path().join(name);
    fs::create_dir_all(&repo_path).expect("repo dir");
    assert!(Command::new("git")
        .arg("init")
        .arg(&repo_path)
        .status()
        .expect("git init")
        .success());
    ProjectService::create_project_in_data_dir(
        data_dir,
        CreateProjectInput {
            name: name.to_string(),
            repo_path: repo_path.to_string_lossy().to_string(),
            worktree_location: ProjectWorktreeLocation::RepoSibling,
            worktree_setup_command: String::new(),
            completion_action: None,
            pr_target: None,
            pr_draft: None,
            confirm_completion_action: None,
            issue_source: CreateProjectIssueSourceInput::default(),
        },
    )
    .expect("create project")
    .id
}

pub(super) fn spawn_mock_server(responses: Vec<(u16, String)>) -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let handle = thread::spawn(move || {
        for (status, body) in responses {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut tmp = [0u8; 2048];
            let _ = stream.read(&mut tmp);
            let reply = format!(
                "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(reply.as_bytes()).expect("write");
        }
    });
    (format!("http://{addr}"), handle)
}

#[test]
fn multica_multi_source_crud_clears_secrets_and_isolates_projects() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let project_a = create_project(data_dir.path(), &repos, "app-a");
    let project_b = create_project(data_dir.path(), &repos, "app-b");
    let secrets = InMemorySecretStore::new();

    {
        let db = DatabaseConfig::new(data_dir.path()).open().expect("open");
        MigrationRunner::default().run(&db.connection).expect("mig");
        db.connection
            .execute(
                "INSERT INTO project_issue_sources (project_id, tracker_kind, tracker_instance, scope, created_at, updated_at)
                 VALUES (?1, 'github', 'github.com', 'acme/app', 1, 1)",
                params![project_a],
            )
            .expect("github source");
    }

    let created_1 = create_multica_issue_source_in_data_dir(
        data_dir.path(),
        &secrets,
        CreateMulticaIssueSourceInput {
            project_id: project_a,
            base_url: "https://multica.example.com".into(),
            pat: Some("mul_secret_token_alpha".into()),
            workspace_id: "ws-1".into(),
            workspace_name: Some("Acme".into()),
            remote_project_id: "proj-1".into(),
            remote_project_name: Some("Core".into()),
            enabled: Some(true),
            sync_scope: Some(IssueSyncScope::Project),
            sync_filter_json: None,
            sync_interval_seconds: Some(90),
            create_default: Some(false),
            writeback_close_on_complete: Some(true),
            writeback_close_on_pr_merge: Some(true),
            writeback_comment: Some(true),
            default_progress_mode: Some(IssueProgressMode::Card),
            account_login: Some("alice".into()),
        },
    )
    .expect("create 1");
    assert!(created_1.has_pat);
    assert_eq!(created_1.auth_status, "ready");
    assert!(!serde_json::to_string(&created_1)
        .unwrap()
        .contains("mul_secret_token_alpha"));

    let created_2 = create_multica_issue_source_in_data_dir(
        data_dir.path(),
        &secrets,
        CreateMulticaIssueSourceInput {
            project_id: project_a,
            base_url: "https://multica.example.com".into(),
            pat: Some("mul_secret_token_beta".into()),
            workspace_id: "ws-1".into(),
            workspace_name: Some("Acme".into()),
            remote_project_id: "proj-2".into(),
            remote_project_name: Some("Infra".into()),
            enabled: Some(true),
            sync_scope: Some(IssueSyncScope::Status),
            sync_filter_json: Some(r#"{"status":"in_progress"}"#.into()),
            sync_interval_seconds: Some(120),
            create_default: Some(false),
            writeback_close_on_complete: Some(true),
            writeback_close_on_pr_merge: Some(true),
            writeback_comment: Some(true),
            default_progress_mode: Some(IssueProgressMode::Append),
            account_login: Some("alice".into()),
        },
    )
    .expect("create 2");

    let listed =
        list_project_issue_sources_in_data_dir(data_dir.path(), &secrets, project_a).expect("list");
    assert_eq!(listed.len(), 3);

    let updated = update_multica_issue_source_in_data_dir(
        data_dir.path(),
        &secrets,
        UpdateMulticaIssueSourceInput {
            project_id: project_a,
            source_id: created_1.id,
            base_url: None,
            pat: None,
            workspace_id: None,
            workspace_name: None,
            remote_project_id: None,
            remote_project_name: Some("Core V2".into()),
            enabled: Some(false),
            sync_scope: None,
            sync_filter_json: None,
            sync_interval_seconds: None,
            create_default: None,
            writeback_close_on_complete: None,
            writeback_close_on_pr_merge: None,
            writeback_comment: None,
            default_progress_mode: None,
            account_login: None,
        },
    )
    .expect("update");
    assert!(updated.has_pat);
    assert!(!updated.enabled);
    assert_eq!(updated.remote_project_name, "Core V2");

    let cleared = clear_multica_pat_in_data_dir(data_dir.path(), &secrets, project_a, created_1.id)
        .expect("clear pat");
    assert!(!cleared.has_pat);
    assert_eq!(cleared.auth_status, "unconfigured");

    let cross_err =
        delete_project_issue_source_in_data_dir(data_dir.path(), &secrets, project_b, created_2.id)
            .expect_err("cross project delete must fail");
    assert_eq!(cross_err.reason.as_deref(), Some("issueSourceNotFound"));

    delete_project_issue_source_in_data_dir(data_dir.path(), &secrets, project_a, created_2.id)
        .expect("delete");
    let cred_2 = format!("multica:source:{}", created_2.id);
    assert_eq!(secrets.get_secret(&cred_2).expect("secret"), None);
}

fn poisoned_local_data() -> Arc<RwLock<LocalDataService>> {
    let shared = Arc::new(RwLock::new(LocalDataService::new()));
    let cloned = Arc::clone(&shared);
    let _ = std::thread::spawn(move || {
        let _guard = cloned.write().expect("lock to poison");
        panic!("intentional poison");
    })
    .join();
    shared
}

#[test]
fn run_issue_source_blocking_initializes_local_data_and_runs_read_write() {
    let data_dir = TempDir::new().expect("data dir");
    let repos = TempDir::new().expect("repos");
    let local_data = Arc::new(RwLock::new(LocalDataService::new()));
    let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::new());

    let missing_err = tauri::async_runtime::block_on(run_issue_source_blocking_in_data_dir(
        Arc::clone(&local_data),
        data_dir.path().to_path_buf(),
        "loadFailed",
        "Failed to handle project issue source.",
        {
            let secrets = Arc::clone(&secrets);
            move |dir| list_project_issue_sources_in_data_dir(&dir, &*secrets, 999_999)
        },
    ))
    .expect_err("missing project must fail after initializing local data");
    assert_eq!(missing_err.code, CommandErrorCode::ProjectNotFound);
    assert!(local_data
        .read()
        .expect("lock")
        .is_initialized(data_dir.path()));

    let project_id = create_project(data_dir.path(), &repos, "async-app");
    let mut emitted = Vec::new();
    let created = tauri::async_runtime::block_on(run_issue_source_blocking_in_data_dir(
        Arc::clone(&local_data),
        data_dir.path().to_path_buf(),
        "saveFailed",
        "Failed to handle project issue source.",
        {
            let secrets = Arc::clone(&secrets);
            move |dir| {
                create_multica_issue_source_with_emit(
                    &dir,
                    &*secrets,
                    CreateMulticaIssueSourceInput {
                        project_id,
                        base_url: "https://multica.example.com".into(),
                        pat: Some("mul_secret_token_async".into()),
                        workspace_id: "ws-async".into(),
                        workspace_name: Some("Acme".into()),
                        remote_project_id: "proj-async".into(),
                        remote_project_name: Some("Core".into()),
                        enabled: Some(true),
                        sync_scope: Some(IssueSyncScope::Project),
                        sync_filter_json: None,
                        sync_interval_seconds: Some(90),
                        create_default: Some(false),
                        writeback_close_on_complete: Some(true),
                        writeback_close_on_pr_merge: Some(true),
                        writeback_comment: Some(true),
                        default_progress_mode: Some(IssueProgressMode::Card),
                        account_login: Some("alice".into()),
                    },
                    |pid, reason| emitted.push((pid, reason.to_string())),
                )
            }
        },
    ))
    .expect("create multica source should succeed");
    assert_eq!(created.project_id, project_id);

    let listed = tauri::async_runtime::block_on(run_issue_source_blocking_in_data_dir(
        local_data,
        data_dir.path().to_path_buf(),
        "loadFailed",
        "Failed to handle project issue source.",
        move |dir| list_project_issue_sources_in_data_dir(&dir, &*secrets, project_id),
    ))
    .expect("list should succeed");
    assert_eq!(listed.len(), 1);
}

#[test]
fn run_issue_source_blocking_maps_poisoned_lock_and_join_panic() {
    let data_dir = TempDir::new().expect("data dir");
    let poisoned = poisoned_local_data();

    let lock_err = tauri::async_runtime::block_on(run_issue_source_blocking_in_data_dir(
        poisoned,
        data_dir.path().to_path_buf(),
        "loadFailed",
        "Failed to handle project issue source.",
        |_| Ok(()),
    ))
    .expect_err("poisoned lock should fail");
    assert_eq!(lock_err.code, CommandErrorCode::ProjectPersistenceFailed);
    assert_eq!(lock_err.reason.as_deref(), Some("loadFailed"));
    assert_eq!(lock_err.message, "Failed to handle project issue source.");

    let local_data = Arc::new(RwLock::new(LocalDataService::new()));
    let join_err = tauri::async_runtime::block_on(run_issue_source_blocking_in_data_dir(
        local_data,
        data_dir.path().to_path_buf(),
        "saveFailed",
        "Failed to handle project issue source.",
        |_| -> Result<(), _> { panic!("boom inside issue source blocking") },
    ))
    .expect_err("blocking panic should map to JoinError");
    assert_eq!(join_err.code, CommandErrorCode::ProjectPersistenceFailed);
    assert_eq!(join_err.reason.as_deref(), Some("saveFailed"));
    assert_eq!(join_err.message, "Failed to handle project issue source.");
}
