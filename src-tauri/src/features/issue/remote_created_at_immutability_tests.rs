use rusqlite::{params, Connection};

use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_issue_source_multi_repository::{
    NewProjectIssueSource, ProjectIssueSourceMultiRepository,
};
use crate::db::project_label_repository::ProjectLabelRepository;
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::github_issue_mirror::{
    open_issue, ready_github_project, seed_remote_issue, sync_project_issues, FixedForge,
};
use crate::features::issue::multica::sync::sync_multica_source;
use crate::features::issue::service::IssueService;
use crate::features::issue::unavailable_recovery::{
    apply_issue_recovery_request, IssueRecoveryRequest,
};
use crate::secret_store::{InMemorySecretStore, SecretStore};
use crate::types::issue::{
    AddIssueCommentInput, AdvanceIssueStatusInput, IssueStatus, UpdateIssueInput,
};
use crate::types::project_issue_source::{IssueProgressMode, IssueSyncScope};
use crate::types::project_label::ProjectLabelScope;

fn read_timestamps(conn: &Connection, issue_id: i64) -> (i64, i64, i64) {
    conn.query_row(
        "SELECT created_at, updated_at, status_changed_at FROM issues WHERE id = ?1",
        params![issue_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .expect("read issue timestamps")
}

fn find_issue_id_by_number(conn: &Connection, project_id: i64, external_number: i64) -> i64 {
    conn.query_row(
        "SELECT issue_id FROM issue_external_refs WHERE project_id = ?1 AND external_number = ?2",
        params![project_id, external_number],
        |r| r.get(0),
    )
    .expect("find issue by external number")
}

fn service(conn: &Connection) -> IssueService<'_> {
    IssueService::new(IssueRepository::new(conn), ProjectRepository::new(conn))
}

fn spawn_multica_server(bodies: Vec<&'static str>) -> (String, std::thread::JoinHandle<()>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let handle = std::thread::spawn(move || {
        use std::io::{Read, Write};
        for body in bodies {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut buf = [0u8; 4096];
            let _ = stream.read(&mut buf);
            let reply = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(reply.as_bytes()).expect("write");
        }
    });
    (format!("http://{addr}"), handle)
}

fn seed_multica_project(
    conn: &Connection,
    base_url: &str,
    secrets: &InMemorySecretStore,
) -> (i64, i64, String) {
    conn.execute(
        "INSERT INTO projects (name, repo_path, issue_source_mode, created_at, last_opened_at)
         VALUES ('App', '/tmp/app', 'remote', 1, 1)",
        [],
    )
    .expect("project");
    let project_id = conn.last_insert_rowid();
    let inst = base_url.trim_start_matches("http://").to_ascii_lowercase();
    let source_id = ProjectIssueSourceMultiRepository::new(conn)
        .create_source(&NewProjectIssueSource {
            project_id,
            tracker_kind: "multica",
            tracker_instance: &inst,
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
            auth_status: "ready",
            account_login: Some("alice"),
            now: 100,
        })
        .expect("source");
    let cred_ref = format!("multica:source:{source_id}");
    conn.execute(
        "UPDATE project_issue_sources SET credential_ref = ?1 WHERE id = ?2",
        params![cred_ref, source_id],
    )
    .expect("cred");
    secrets.set_secret(&cred_ref, "pat-1").expect("pat");
    (project_id, source_id, inst)
}

#[test]
fn local_edits_status_changes_comments_resync_and_recovery_keep_remote_created_at_immutable() {
    let harness = ready_github_project("all", None);
    let t_create = 1_600_000_000_000_i64;
    let t_update = 1_650_000_000_000_i64;

    let mut initial = open_issue(55, "Initial remote title");
    initial.body = "Initial body".to_string();
    initial.created_at = t_create;
    initial.updated_at = t_update;
    sync_project_issues(
        &harness.connection,
        harness.project_id,
        &FixedForge::new(vec![initial]),
        1_700_000_000_000,
    )
    .expect("initial sync");
    let issue_id = find_issue_id_by_number(&harness.connection, harness.project_id, 55);
    assert_eq!(read_timestamps(&harness.connection, issue_id).0, t_create);

    let label_id = ProjectLabelRepository::new(&harness.connection)
        .save_label(
            None,
            "local-tag",
            &ProjectLabelScope::Global,
            None,
            "#2563EB",
            None,
        )
        .expect("label")
        .id;

    let edited = service(&harness.connection)
        .update_issue(UpdateIssueInput {
            project_id: harness.project_id,
            issue_id,
            title: "Edited locally".to_string(),
            description: "Edited body".to_string(),
            attachments: Vec::new(),
            label_ids: vec![label_id],
            skip_remote_sync: true,
        })
        .expect("update_issue");
    assert_eq!(edited.created_at, t_create);
    assert!(edited.updated_at > t_update);

    let blocked = service(&harness.connection)
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id: harness.project_id,
            issue_id,
            target_status: IssueStatus::Blocked,
            skip_remote_close: false,
        })
        .expect("block");
    assert_eq!(blocked.created_at, t_create);
    assert!(blocked.status_changed_at > t_update);

    let back_to_backlog = service(&harness.connection)
        .advance_issue_status(AdvanceIssueStatusInput {
            project_id: harness.project_id,
            issue_id,
            target_status: IssueStatus::Backlog,
            skip_remote_close: false,
        })
        .expect("backlog");
    assert_eq!(back_to_backlog.created_at, t_create);

    service(&harness.connection)
        .add_user_issue_comment(AddIssueCommentInput {
            project_id: harness.project_id,
            issue_id,
            body: "Local comment".to_string(),
        })
        .expect("comment");
    assert_eq!(read_timestamps(&harness.connection, issue_id).0, t_create);

    let mut resynced = open_issue(55, "Updated remote title");
    resynced.body = "Updated remote body".to_string();
    resynced.created_at = t_create;
    resynced.updated_at = 1_680_000_000_000;
    sync_project_issues(
        &harness.connection,
        harness.project_id,
        &FixedForge::new(vec![resynced]),
        1_710_000_000_000,
    )
    .expect("resync");
    assert_eq!(read_timestamps(&harness.connection, issue_id).0, t_create);

    apply_issue_recovery_request(
        &harness.connection,
        harness.project_id,
        issue_id,
        IssueRecoveryRequest::KeepLocal,
    )
    .expect("keep_local");
    let after_keep = service(&harness.connection)
        .update_issue(UpdateIssueInput {
            project_id: harness.project_id,
            issue_id,
            title: "Edited after keep_local".to_string(),
            description: "Local body".to_string(),
            attachments: Vec::new(),
            label_ids: vec![],
            skip_remote_sync: false,
        })
        .expect("edit after keep_local");
    assert_eq!(after_keep.created_at, t_create);

    apply_issue_recovery_request(
        &harness.connection,
        harness.project_id,
        issue_id,
        IssueRecoveryRequest::Unlink,
    )
    .expect("unlink");
    let after_unlink = service(&harness.connection)
        .update_issue(UpdateIssueInput {
            project_id: harness.project_id,
            issue_id,
            title: "Edited after unlink".to_string(),
            description: "Local body 2".to_string(),
            attachments: Vec::new(),
            label_ids: vec![],
            skip_remote_sync: false,
        })
        .expect("edit after unlink");
    assert_eq!(after_unlink.created_at, t_create);
}

#[test]
fn resync_backfills_wrong_remote_created_at_without_touching_local_or_deleted_or_non_origin() {
    let gh = ready_github_project("all", None);
    let remote_id = seed_remote_issue(
        &gh.connection,
        gh.project_id,
        "backlog",
        "issue-77",
        77,
        "open",
        false,
    );
    let (_, _, old_status_changed_at) = read_timestamps(&gh.connection, remote_id);
    let mut remote_fix = open_issue(77, "Backfill target");
    remote_fix.created_at = 1_610_000_000_000;
    remote_fix.updated_at = 1_660_000_000_000;

    let deleted_id = seed_remote_issue(
        &gh.connection,
        gh.project_id,
        "backlog",
        "issue-78",
        78,
        "open",
        true,
    );
    let mut deleted_remote = open_issue(78, "Deleted target");
    deleted_remote.created_at = 1_620_000_000_000;
    deleted_remote.updated_at = 1_670_000_000_000;

    let local_id = seed_remote_issue(
        &gh.connection,
        gh.project_id,
        "backlog",
        "issue-79",
        79,
        "open",
        false,
    );
    gh.connection
        .execute(
            "UPDATE issues SET source = 'local', created_at = 555 WHERE id = ?1",
            params![local_id],
        )
        .expect("mark local");
    let mut local_remote = open_issue(79, "Local linked");
    local_remote.created_at = 1_630_000_000_000;
    local_remote.updated_at = 1_680_000_000_000;

    let zero_id = seed_remote_issue(
        &gh.connection,
        gh.project_id,
        "backlog",
        "issue-80",
        80,
        "open",
        false,
    );
    gh.connection
        .execute(
            "UPDATE issues SET created_at = 777 WHERE id = ?1",
            params![zero_id],
        )
        .expect("seed 777");
    let mut zero_remote = open_issue(80, "Zero created_at");
    zero_remote.created_at = 0;
    zero_remote.updated_at = 1_690_000_000_000;

    let neg_id = seed_remote_issue(
        &gh.connection,
        gh.project_id,
        "backlog",
        "issue-81",
        81,
        "open",
        false,
    );
    gh.connection
        .execute(
            "UPDATE issues SET created_at = 888 WHERE id = ?1",
            params![neg_id],
        )
        .expect("seed 888");
    let mut neg_remote = open_issue(81, "Negative created_at");
    neg_remote.created_at = -1;
    neg_remote.updated_at = 1_695_000_000_000;

    sync_project_issues(
        &gh.connection,
        gh.project_id,
        &FixedForge::new(vec![
            remote_fix,
            deleted_remote,
            local_remote,
            zero_remote,
            neg_remote,
        ]),
        1_700_000_000_000,
    )
    .expect("resync backfill");

    let (fixed_created, _, fixed_status_changed) = read_timestamps(&gh.connection, remote_id);
    assert_eq!(fixed_created, 1_610_000_000_000);
    assert_eq!(fixed_status_changed, old_status_changed_at);
    assert_eq!(read_timestamps(&gh.connection, deleted_id).0, 10);
    assert_eq!(read_timestamps(&gh.connection, local_id).0, 555);
    assert_eq!(read_timestamps(&gh.connection, zero_id).0, 777);
    assert_eq!(read_timestamps(&gh.connection, neg_id).0, 888);

    // Multica: origin 回填，mirror / published 不回填
    let conn = Connection::open_in_memory().expect("db");
    conn.execute_batch("PRAGMA foreign_keys = ON;").expect("fk");
    MigrationRunner::default().run(&conn).expect("migrate");
    let secrets = InMemorySecretStore::new();
    let (base_url, handle) = spawn_multica_server(vec![
        r#"{"items":[{"id":"m-origin","identifier":"MUL-1","title":"Origin","status":"todo","created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-15T01:00:00Z"},{"id":"m-mirror","identifier":"MUL-2","title":"Mirror","status":"todo","created_at":"2026-12-02T00:00:00Z","updated_at":"2026-12-15T01:00:00Z"}],"has_next":false}"#,
        r#"{"items":[],"has_next":false}"#,
        r#"{"items":[],"has_next":false}"#,
    ]);
    let (project_id, source_id, inst) = seed_multica_project(&conn, &base_url, &secrets);
    let insert_mul = |num: i64, ext_id: &str, role: &str, created: i64| -> i64 {
        conn.execute(
            "INSERT INTO issues (project_id, number, title, description, status, source, created_at, updated_at, status_changed_at, del)
             VALUES (?1, ?2, 'old', 'body', 'backlog', 'remote', ?3, 999, 888, 0)",
            params![project_id, num, created],
        )
        .expect("issue");
        let iid = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO issue_links (issue_id, project_id, tracker_kind, tracker_instance, scope, external_id, external_number, external_key, external_url, role, remote_updated_at, synced_at, created_at, updated_at)
             VALUES (?1, ?2, 'multica', ?3, 'ws-1/proj-1', ?4, ?5, ?6, 'http://x', ?7, 1, 1, 1, 1)",
            params![iid, project_id, inst, ext_id, num, format!("MUL-{num}"), role],
        )
        .expect("link");
        iid
    };
    let origin_id = insert_mul(1, "m-origin", "origin", 111);
    let mirror_id = insert_mul(2, "m-mirror", "mirror", 222);

    let stored = ProjectIssueSourceMultiRepository::new(&conn)
        .find_by_id(source_id)
        .expect("find")
        .expect("some");
    sync_multica_source(&conn, &stored, &secrets, 1_798_000_000_000).expect("multica resync");
    let _ = handle.join();

    assert_eq!(read_timestamps(&conn, origin_id).0, 1_796_083_200_000);
    assert_eq!(read_timestamps(&conn, origin_id).2, 888);
    assert_eq!(read_timestamps(&conn, mirror_id).0, 222);
}
