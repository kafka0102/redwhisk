use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::thread;

use rusqlite::{params, Connection};

use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_issue_source_multi_repository::{
    NewProjectIssueSource, ProjectIssueSourceMultiRepository,
};
use crate::features::issue::github_issue_mirror::{
    ready_github_project, sync_connected_issues_with_secrets, with_scripted_forge_output,
    ForgeIssueError,
};
use crate::features::issue::multica::sync::{
    sync_multica_source, sync_multica_timeline_by_issue_with_secrets,
};
use crate::features::issue::remote_timeline::load_issue_timeline;
use crate::features::issue::remote_timeline_sync::sync_remote_issue_timeline_with_secrets;
use crate::secret_store::{InMemorySecretStore, SecretStore};
use crate::types::issue_mirror::IssueSyncOutcome;
use crate::types::project_issue_source::{IssueProgressMode, IssueSyncScope};

pub(super) fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;").expect("fk");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn
}

pub(super) fn seed_project(conn: &Connection) -> i64 {
    conn.execute(
        "INSERT INTO projects (name, repo_path, issue_source_mode, created_at, last_opened_at)
         VALUES ('App', '/tmp/app', 'remote', 1, 1)",
        [],
    )
    .expect("project");
    conn.last_insert_rowid()
}

pub(super) fn seed_multica_source(
    conn: &Connection,
    project_id: i64,
    base_url: &str,
    secrets: &InMemorySecretStore,
    pat: Option<&str>,
) -> i64 {
    let repo = ProjectIssueSourceMultiRepository::new(conn);
    let inst = base_url
        .trim_start_matches("http://")
        .trim_start_matches("https://");
    let source_id = repo
        .create_source(&NewProjectIssueSource {
            project_id,
            tracker_kind: "multica",
            tracker_instance: inst,
            scope: "ws-1/proj-1",
            enabled: true,
            sync_scope: IssueSyncScope::Project,
            sync_filter_json: "{}",
            sync_interval_seconds: 90,
            create_default: false,
            writeback_close_on_complete: true,
            writeback_close_on_pr_merge: true,
            writeback_comment: true,
            default_progress_mode: IssueProgressMode::CardPlusMilestones,
            base_url,
            workspace_id: "ws-1",
            workspace_name: "Acme",
            remote_project_id: "proj-1",
            remote_project_name: "Core",
            credential_ref: "multica:source:1",
            auth_status: if pat.is_some() {
                "ready"
            } else {
                "unconfigured"
            },
            account_login: Some("alice"),
            now: 100,
        })
        .expect("create source");
    let cred_ref = format!("multica:source:{source_id}");
    conn.execute(
        "UPDATE project_issue_sources SET credential_ref = ?1 WHERE id = ?2",
        params![cred_ref, source_id],
    )
    .expect("cred ref");
    if let Some(tok) = pat {
        secrets.set_secret(&cred_ref, tok).expect("set pat");
    }
    source_id
}

pub(super) fn spawn_mock_server(
    responses: Vec<(u16, String)>,
) -> (String, thread::JoinHandle<Vec<(String, String)>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let handle = thread::spawn(move || {
        let mut reqs = Vec::new();
        for (status, body) in responses {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut buf = Vec::new();
            let mut tmp = [0u8; 4096];
            let mut expected: Option<usize> = None;
            while !expected.is_some_and(|total| buf.len() >= total) {
                let n = stream.read(&mut tmp).expect("read");
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
                if expected.is_none() {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        let hdr = String::from_utf8_lossy(&buf[..pos]);
                        let len = hdr
                            .lines()
                            .find_map(|l| {
                                let (k, v) = l.split_once(':')?;
                                k.eq_ignore_ascii_case("Content-Length")
                                    .then(|| v.trim().parse::<usize>().ok())
                                    .flatten()
                            })
                            .unwrap_or(0);
                        expected = Some(pos + 4 + len);
                    }
                }
            }
            let raw = String::from_utf8_lossy(&buf).into_owned();
            let (head, body_str) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
            let line = head.lines().next().unwrap_or("").to_string();
            reqs.push((line, body_str.to_string()));
            let reply = format!(
                "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(reply.as_bytes()).expect("write");
        }
        reqs
    });
    (format!("http://{addr}"), handle)
}

#[test]
fn multica_cursor_sync_writes_issues_links_skips_legacy_refs_and_filters_marker_comments() {
    let conn = setup_db();
    let project_id = seed_project(&conn);
    let secrets = InMemorySecretStore::new();
    let (base_url, handle) = spawn_mock_server(vec![
        (200, r#"{"items":[{"id":"uuid-12","identifier":"MUL-12","title":"Remote Multica","description":"Desc","status":"todo","updated_at":"2026-12-15T01:00:00Z"}],"next_cursor":"cur-2","has_next":true}"#.into()),
        (200, r#"{"items":[{"id":"cm-human","content":"Human reply","author":{"name":"bob"},"created_at":"2026-12-15T01:01:00Z","updated_at":"2026-12-15T01:01:00Z"},{"id":"cm-self","content":"> 🤖 **[RedWhisk 同步汇报]**\n<!-- redwhisk:progress run=1 v=1 -->\nself","author":{"name":"alice"},"created_at":"2026-12-15T01:02:00Z","updated_at":"2026-12-15T01:02:00Z"}],"has_next":false}"#.into()),
        (200, r#"{"items":[{"id":"uuid-only","title":"UUID Only","description":"No number","status":"done","updated_at":"2026-12-15T02:00:00Z"}],"next_cursor":"cur-3","has_next":false}"#.into()),
        (200, r#"{"items":[],"has_next":false}"#.into()),
    ]);
    let source_id = seed_multica_source(&conn, project_id, &base_url, &secrets, Some("mul_pat_1"));
    let stored = ProjectIssueSourceMultiRepository::new(&conn)
        .find_by_id(source_id)
        .expect("find")
        .expect("some");

    let outcome = sync_multica_source(&conn, &stored, &secrets, 5_000).expect("sync");
    assert_eq!(outcome.outcome, "synced");
    assert_eq!(outcome.imported_count, 2);
    assert_eq!(outcome.sync_cursor.as_deref(), Some("cur-3"));
    assert_eq!(outcome.last_synced_at, Some(5_000));

    let legacy_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM issue_external_refs", [], |r| r.get(0))
        .expect("count");
    assert_eq!(legacy_count, 0, "must not dual-write issue_external_refs");

    let link_12 = IssueLinkRepository::new(&conn)
        .find_by_external_id(
            project_id,
            "multica",
            &stored.record.tracker_instance,
            "uuid-12",
        )
        .expect("find")
        .expect("link 12");
    assert_eq!(link_12.external_key, "MUL-12");
    assert_eq!(link_12.external_number, Some(12));

    let link_uuid = IssueLinkRepository::new(&conn)
        .find_by_external_id(
            project_id,
            "multica",
            &stored.record.tracker_instance,
            "uuid-only",
        )
        .expect("find")
        .expect("link uuid");
    assert_eq!(link_uuid.external_key, "uuid-only");
    assert_eq!(link_uuid.external_number, None);

    let timeline = load_issue_timeline(&conn, link_12.issue_id).expect("timeline");
    assert!(timeline
        .entries
        .iter()
        .any(|e| e.comment_body.as_deref() == Some("Human reply")));
    assert!(!timeline.entries.iter().any(|e| e
        .comment_body
        .as_deref()
        .is_some_and(|b| b.contains("redwhisk:progress"))));
    let _ = handle.join();
}

#[test]
fn multica_sync_failure_records_error_without_polluting_existing_cursor() {
    let conn = setup_db();
    let project_id = seed_project(&conn);
    let secrets = InMemorySecretStore::new();
    let (base_url, handle) = spawn_mock_server(vec![(401, r#"{"error":"unauthorized"}"#.into())]);
    let source_id = seed_multica_source(&conn, project_id, &base_url, &secrets, Some("mul_bad"));
    conn.execute(
        "UPDATE project_issue_sources SET sync_cursor = 'cur-keep', last_synced_at = 1000 WHERE id = ?1",
        params![source_id],
    )
    .expect("seed cursor");

    let res = sync_connected_issues_with_secrets(
        &conn,
        project_id,
        PathBuf::from("/tmp"),
        9_000,
        &secrets,
    )
    .expect("sync returns outcome");
    assert_ne!(
        res.outcome,
        crate::types::issue_mirror::IssueSyncOutcome::Synced
    );

    let after = ProjectIssueSourceMultiRepository::new(&conn)
        .find_by_id(source_id)
        .expect("find")
        .expect("some");
    assert_eq!(after.record.sync_cursor.as_deref(), Some("cur-keep"));
    assert_eq!(after.record.last_synced_at, Some(1000));
    assert!(after.record.last_sync_error.is_some());
    assert_eq!(after.record.auth_status, "expired");
    let _ = handle.join();
}

#[test]
fn local_mode_project_with_enabled_multica_syncs_multica_and_without_multica_skips() {
    let conn = setup_db();
    conn.execute(
        "INSERT INTO projects (name, repo_path, issue_source_mode, created_at, last_opened_at)
         VALUES ('LocalApp', '/tmp/local', 'local', 1, 1)",
        [],
    )
    .expect("local project");
    let project_id = conn.last_insert_rowid();
    let secrets = InMemorySecretStore::new();

    let skipped = sync_connected_issues_with_secrets(
        &conn,
        project_id,
        PathBuf::from("/tmp/local"),
        1_000,
        &secrets,
    )
    .expect("skip without multica");
    assert_eq!(skipped.outcome, IssueSyncOutcome::Skipped);

    let (base_url, handle) = spawn_mock_server(vec![
        (200, r#"{"items":[{"id":"uuid-local-1","identifier":"MUL-1","title":"Local Multica","description":"Desc","status":"todo","updated_at":"2026-12-15T01:00:00Z"}],"has_next":false}"#.into()),
        (200, r#"{"items":[],"has_next":false}"#.into()),
    ]);
    let source_id = seed_multica_source(&conn, project_id, &base_url, &secrets, Some("mul_local"));
    let res = sync_connected_issues_with_secrets(
        &conn,
        project_id,
        PathBuf::from("/tmp/local"),
        2_000,
        &secrets,
    )
    .expect("local project with multica");
    assert_eq!(res.outcome, IssueSyncOutcome::Synced);
    let stored = ProjectIssueSourceMultiRepository::new(&conn)
        .find_by_id(source_id)
        .expect("find")
        .expect("source");
    assert_eq!(stored.record.last_synced_at, Some(2_000));
    let _ = handle.join();
}

#[test]
fn github_and_multica_coexistence_preserves_multica_sync_and_failures() {
    let harness = ready_github_project("all_open", None);
    let secrets = InMemorySecretStore::new();
    let (base_url, handle) = spawn_mock_server(vec![(401, r#"{"error":"expired"}"#.into())]);
    seed_multica_source(
        &harness.connection,
        harness.project_id,
        &base_url,
        &secrets,
        Some("mul_bad"),
    );

    let (expired, _) = with_scripted_forge_output(vec![Ok("[]".into())], || {
        sync_connected_issues_with_secrets(
            &harness.connection,
            harness.project_id,
            PathBuf::from("/tmp/app"),
            3_000,
            &secrets,
        )
        .expect("coexist expired")
    });
    assert_eq!(expired.outcome, IssueSyncOutcome::CredentialExpired);
    let _ = handle.join();

    let h2 = ready_github_project("label", None);
    let (base_url2, handle2) = spawn_mock_server(vec![
        (200, r#"{"items":[{"id":"uuid-co-1","identifier":"MUL-9","title":"Coexist Issue","description":"D","status":"todo","updated_at":"2026-12-15T01:00:00Z"}],"has_next":false}"#.into()),
        (200, r#"{"items":[],"has_next":false}"#.into()),
    ]);
    let src2 = seed_multica_source(
        &h2.connection,
        h2.project_id,
        &base_url2,
        &secrets,
        Some("mul_ok"),
    );
    let err = sync_connected_issues_with_secrets(
        &h2.connection,
        h2.project_id,
        PathBuf::from("/tmp/app"),
        4_000,
        &secrets,
    )
    .expect_err("missing label must still surface forge Err");
    assert_eq!(err.reason.as_deref(), Some("issueSyncLabelRequired"));
    let after = ProjectIssueSourceMultiRepository::new(&h2.connection)
        .find_by_id(src2)
        .expect("find")
        .expect("source");
    assert_eq!(after.record.last_synced_at, Some(4_000));
    let _ = handle2.join();
}

#[test]
fn sync_multica_timeline_by_issue_with_secrets_reads_secret_store_and_errors_without_pat() {
    let conn = setup_db();
    let project_id = seed_project(&conn);
    let secrets = InMemorySecretStore::new();
    let (base_url, handle) = spawn_mock_server(vec![(
        200,
        r#"{"items":[{"id":"cm-tl-1","content":"From SecretStore","author":{"name":"bob"},"created_at":"2026-12-15T05:00:00Z","updated_at":"2026-12-15T05:00:00Z"}],"has_next":false}"#.into(),
    )]);
    seed_multica_source(&conn, project_id, &base_url, &secrets, Some("mul_tl_pat"));
    conn.execute(
        "INSERT INTO issues (project_id, number, title, description, status, source, created_at, updated_at, status_changed_at, del)
         VALUES (?1, 1, 'TL', 'Body', 'backlog', 'remote', 1, 1, 1, 0)",
        params![project_id],
    )
    .expect("issue");
    let issue_id = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_key, external_url, role, created_at, updated_at)
         VALUES (?1, ?2, 'multica', ?3, 'ws-1/proj-1', 'uuid-tl', 'MUL-55', ?4, 'origin', 1, 1)",
        params![issue_id, project_id, base_url.trim_start_matches("http://"), format!("{base_url}/issues/uuid-tl")],
    )
    .expect("link");

    let empty = InMemorySecretStore::new();
    let err = sync_multica_timeline_by_issue_with_secrets(&conn, project_id, issue_id, &empty)
        .expect_err("missing pat must return Unauthenticated");
    assert_eq!(err, ForgeIssueError::Unauthenticated);
    let via_router_err = sync_remote_issue_timeline_with_secrets(
        &conn,
        project_id,
        issue_id,
        "multica",
        Path::new("/tmp"),
        0,
        &empty,
    )
    .expect_err("router missing pat must return Unauthenticated");
    assert_eq!(via_router_err, ForgeIssueError::Unauthenticated);

    let stats = sync_multica_timeline_by_issue_with_secrets(&conn, project_id, issue_id, &secrets)
        .expect("timeline sync with real secret store");
    assert_eq!(stats.comments_changed, 1);
    let tl = load_issue_timeline(&conn, issue_id).expect("timeline");
    assert!(tl
        .entries
        .iter()
        .any(|e| e.comment_body.as_deref() == Some("From SecretStore")));
    let _ = handle.join();
}
