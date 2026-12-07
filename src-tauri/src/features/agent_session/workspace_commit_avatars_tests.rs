use std::collections::HashMap;
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use rusqlite::params;

use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::commit_author_avatar::{
    CommitAuthorAvatarQuery, ResolveWorkspaceCommitAuthorAvatarsInput,
    ResolveWorkspaceCommitAuthorAvatarsResponse,
};

use super::workspace::SessionWorkspaceService;
use super::workspace_commit_avatars::{
    normalize_commit_author_key, resolve_avatar_url,
    resolve_commit_author_avatars_with_runner_and_cache,
    resolve_commit_author_avatars_with_runner_and_cache_at, CommitAvatarCache,
};

pub(super) fn init_repo_with_remote(remote_url: Option<&str>) -> tempfile::TempDir {
    let temp = tempfile::tempdir().expect("tempdir");
    assert!(Command::new("git")
        .arg("init")
        .current_dir(temp.path())
        .status()
        .expect("git init")
        .success());
    if let Some(url) = remote_url {
        assert!(Command::new("git")
            .args(["remote", "add", "origin", url])
            .current_dir(temp.path())
            .status()
            .expect("git remote add")
            .success());
    }
    temp
}

pub(super) fn author(
    name: &str,
    email: Option<&str>,
    sha: Option<&str>,
) -> CommitAuthorAvatarQuery {
    CommitAuthorAvatarQuery {
        author_name: name.to_string(),
        author_email: email.map(str::to_string),
        commit_hash: sha.map(str::to_string),
    }
}

pub(super) fn to_map(resp: ResolveWorkspaceCommitAuthorAvatarsResponse) -> HashMap<String, String> {
    resp.avatars
        .into_iter()
        .map(|e| (e.author_key, e.avatar_url))
        .collect()
}

pub(super) fn assert_hit(map: &HashMap<String, String>, key: &str, expected: &str) {
    assert_eq!(
        map.get(key).map(String::as_str),
        Some(expected),
        "key={key}"
    );
}

#[test]
fn workspace_commit_avatar_author_key_prefers_email_then_name() {
    assert_eq!(
        normalize_commit_author_key("Alice", Some(" Alice@Example.com ")).as_deref(),
        Some("email:alice@example.com")
    );
    assert_eq!(
        normalize_commit_author_key("  \u{5F20}\u{4E09} ", Some("   ")).as_deref(),
        Some("name:\u{5F20}\u{4E09}")
    );
    assert_eq!(
        normalize_commit_author_key("  \u{00C9}lodie ", None).as_deref(),
        Some("name:\u{00E9}lodie")
    );
    assert_eq!(normalize_commit_author_key("  ", None), None);
    assert_eq!(normalize_commit_author_key("  ", Some("   ")), None);
}

#[test]
fn workspace_commit_avatar_resolve_url_normalizes_and_rejects_unsafe() {
    assert_eq!(
        resolve_avatar_url("https://cdn.example/a.png", "http", "gitlab.internal").as_deref(),
        Some("https://cdn.example/a.png")
    );
    assert_eq!(
        resolve_avatar_url("http://cdn.example/a.png", "https", "gitlab.internal").as_deref(),
        Some("http://cdn.example/a.png")
    );
    assert_eq!(
        resolve_avatar_url("//cdn.example/a.png", "http", "gitlab.internal").as_deref(),
        Some("http://cdn.example/a.png")
    );
    assert_eq!(
        resolve_avatar_url(
            "/uploads/-/system/user/avatar/1/a.png",
            "https",
            "gitlab.internal"
        )
        .as_deref(),
        Some("https://gitlab.internal/uploads/-/system/user/avatar/1/a.png")
    );
    assert_eq!(
        resolve_avatar_url("javascript:alert(1)", "https", "github.com"),
        None
    );
    assert_eq!(
        resolve_avatar_url("data:image/png;base64,AAA", "https", "github.com"),
        None
    );
    assert_eq!(
        resolve_avatar_url("uploads/avatar.png", "https", "github.com"),
        None
    );
    assert_eq!(resolve_avatar_url("   ", "https", "github.com"), None);
}

#[test]
fn workspace_commit_avatar_cache_ttl_and_non_forge_zero_cli() {
    let no_remote = init_repo_with_remote(None);
    let bitbucket = init_repo_with_remote(Some("https://bitbucket.org/acme/redwhisk.git"));
    let github = init_repo_with_remote(Some("https://github.com/acme/redwhisk.git"));
    let cache = Mutex::new(CommitAvatarCache::new());
    let mut calls = 0usize;
    let authors = [author("Alice", Some("alice@example.com"), Some("sha1"))];

    for dir in [no_remote.path(), bitbucket.path()] {
        assert!(resolve_commit_author_avatars_with_runner_and_cache(
            dir,
            &authors,
            |_| true,
            |_, _, _| {
                calls += 1;
                Ok("[]".into())
            },
            &cache
        )
        .avatars
        .is_empty());
    }
    assert!(resolve_commit_author_avatars_with_runner_and_cache(
        github.path(),
        &authors,
        |_| false,
        |_, _, _| {
            calls += 1;
            Ok("[]".into())
        },
        &cache
    )
    .avatars
    .is_empty());
    assert_eq!(calls, 0);

    let t0 = Instant::now();
    let r1 = resolve_commit_author_avatars_with_runner_and_cache_at(
        github.path(),
        &authors,
        |c| c == "gh",
        |_, _, _| {
            calls += 1;
            Ok(r#"[{"sha":"sha1","commit":{"author":{"name":"Alice","email":"alice@example.com"}},"author":{"login":"alice","avatar_url":"https://avatars.githubusercontent.com/u/9"}}]"#.into())
        },
        &cache,
        t0,
    );
    assert_eq!(r1.avatars.len(), 1);
    assert_eq!(calls, 1);

    let r2 = resolve_commit_author_avatars_with_runner_and_cache_at(
        github.path(),
        &authors,
        |c| c == "gh",
        |_, _, _| {
            calls += 1;
            Ok("[]".into())
        },
        &cache,
        t0 + Duration::from_secs(300),
    );
    assert_eq!(r2.avatars.len(), 1);
    assert_eq!(calls, 1);

    let r3 = resolve_commit_author_avatars_with_runner_and_cache_at(
        github.path(),
        &authors,
        |c| c == "gh",
        |_, _, _| {
            calls += 1;
            Ok(r#"[{"sha":"sha1","commit":{"author":{"name":"Alice","email":"alice@example.com"}},"author":{"login":"alice","avatar_url":"https://avatars.githubusercontent.com/u/10"}}]"#.into())
        },
        &cache,
        t0 + Duration::from_secs(601),
    );
    assert_eq!(calls, 2);
    assert_eq!(
        r3.avatars[0].avatar_url,
        "https://avatars.githubusercontent.com/u/10"
    );
}

#[test]
fn resolve_workspace_commit_author_avatars_succeeds_and_rejects_invalid_project_or_path() {
    let temp = init_repo_with_remote(Some("git@github.com:acme/redwhisk.git"));
    let connection = rusqlite::Connection::open_in_memory().expect("open in-memory db");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
        .execute("INSERT INTO projects (id, name, repo_path, created_at, last_opened_at) VALUES (1, 'p1', ?1, 0, 0)", params![temp.path().to_string_lossy()])
        .expect("insert project");
    let service = SessionWorkspaceService::new(
        ProjectRepository::new(&connection),
        AgentSessionRepository::new(&connection),
    );

    let ok_resp = service
        .resolve_commit_author_avatars(ResolveWorkspaceCommitAuthorAvatarsInput {
            project_id: 1,
            session_id: None,
            workspace_path: None,
            authors: vec![author(
                "Alice",
                Some("42+alice@users.noreply.github.com"),
                None,
            )],
        })
        .expect("noreply should resolve without network or cli");
    assert_eq!(ok_resp.avatars.len(), 1);
    assert_eq!(
        ok_resp.avatars[0].avatar_url,
        "https://avatars.githubusercontent.com/u/42?v=4&s=32"
    );

    let missing_err = service
        .resolve_commit_author_avatars(ResolveWorkspaceCommitAuthorAvatarsInput {
            project_id: 999,
            session_id: None,
            workspace_path: None,
            authors: Vec::new(),
        })
        .expect_err("resolve_workspace_commit_author_avatars missing project must fail");
    assert!(!missing_err.message.is_empty());

    let path_err = service
        .resolve_commit_author_avatars(ResolveWorkspaceCommitAuthorAvatarsInput {
            project_id: 1,
            session_id: None,
            workspace_path: Some(
                Path::new("/nonexistent/workspace/path")
                    .display()
                    .to_string(),
            ),
            authors: Vec::new(),
        })
        .expect_err("resolve_workspace_commit_author_avatars invalid workspace path must fail");
    assert!(!path_err.message.is_empty());
}
