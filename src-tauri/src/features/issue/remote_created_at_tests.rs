use rusqlite::{params, Connection};

use crate::db::issue_link_repository::IssueLinkRepository;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_issue_source_multi_repository::{
    NewProjectIssueSource, ProjectIssueSourceMultiRepository,
};
use crate::db::project_repository::ProjectRepository;
use crate::features::issue::archive::open_issue_database;
use crate::features::issue::github_issue_mirror::{
    open_issue, ready_github_project, sync_project_issues, with_scripted_forge_output, FixedForge,
    RemoteIssueState,
};
use crate::features::issue::multica::sync::sync_multica_source;
use crate::features::issue::remote_create::create_issue_with_forge;
use crate::features::issue::service::IssueService;
use crate::features::issue::unavailable_recovery::{
    apply_issue_recovery_in_data_dir_with_outcome,
    refresh_issue_remote_availability_in_data_dir_with_outcomes_and_secrets,
};
use crate::secret_store::{InMemorySecretStore, SecretStore};
use crate::types::issue::CreateIssueInput;
use crate::types::issue_detail::{ApplyIssueRecoveryInput, GetIssueDetailInput, RecoveryAction};
use crate::types::project_issue_source::{IssueProgressMode, IssueSyncScope};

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

#[test]
fn github_and_gitlab_initial_sync_separates_created_at_from_updated_at() {
    let now_ms = 9_000_000;
    let gh = ready_github_project("all", None);

    let mut normal = open_issue(10, "Created before updated");
    normal.created_at = 1_000_000;
    normal.updated_at = 2_000_000;

    let mut created_only = open_issue(11, "Only created_at");
    created_only.created_at = 1_100_000;
    created_only.updated_at = 0;

    let mut clock_skew = open_issue(12, "Created after updated");
    clock_skew.created_at = 3_000_000;
    clock_skew.updated_at = 2_500_000;

    let mut updated_only = open_issue(13, "Only updated_at");
    updated_only.created_at = 0;
    updated_only.updated_at = 1_800_000;

    let mut both_missing = open_issue(14, "No timestamps");
    both_missing.created_at = -1;
    both_missing.updated_at = 0;

    let forge = FixedForge::new(vec![
        normal,
        created_only,
        clock_skew,
        updated_only,
        both_missing,
    ]);
    sync_project_issues(&gh.connection, gh.project_id, &forge, now_ms).expect("gh sync");

    let t10 = read_timestamps(
        &gh.connection,
        find_issue_id_by_number(&gh.connection, gh.project_id, 10),
    );
    assert_eq!(t10, (1_000_000, 2_000_000, 2_000_000));

    let t11 = read_timestamps(
        &gh.connection,
        find_issue_id_by_number(&gh.connection, gh.project_id, 11),
    );
    assert_eq!(t11, (1_100_000, 1_100_000, 1_100_000));

    let t12 = read_timestamps(
        &gh.connection,
        find_issue_id_by_number(&gh.connection, gh.project_id, 12),
    );
    assert_eq!(t12, (3_000_000, 3_000_000, 3_000_000));

    let t13 = read_timestamps(
        &gh.connection,
        find_issue_id_by_number(&gh.connection, gh.project_id, 13),
    );
    assert_eq!(t13, (1_800_000, 1_800_000, 1_800_000));

    let t14 = read_timestamps(
        &gh.connection,
        find_issue_id_by_number(&gh.connection, gh.project_id, 14),
    );
    assert_eq!(t14, (now_ms, now_ms, now_ms));

    let gl = ready_github_project("all", None);
    gl.connection
        .execute(
            "UPDATE project_forge_connections
             SET provider = 'gitlab', host_url = 'https://gitlab.example.com/'
             WHERE project_id = ?1",
            params![gl.project_id],
        )
        .expect("switch to gitlab");
    let mut gl_issue = open_issue(20, "GitLab created vs updated");
    gl_issue.state = RemoteIssueState::Closed;
    gl_issue.created_at = 1_200_000;
    gl_issue.updated_at = 4_500_000;
    sync_project_issues(
        &gl.connection,
        gl.project_id,
        &FixedForge::new(vec![gl_issue]),
        now_ms,
    )
    .expect("gl sync");
    let t20 = read_timestamps(
        &gl.connection,
        find_issue_id_by_number(&gl.connection, gl.project_id, 20),
    );
    assert_eq!(t20, (1_200_000, 4_500_000, 4_500_000));
}

#[test]
fn multica_initial_sync_persists_remote_created_at_separately() {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;").expect("fk");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn.execute(
        "INSERT INTO projects (name, repo_path, issue_source_mode, created_at, last_opened_at)
         VALUES ('App', '/tmp/app', 'remote', 1, 1)",
        [],
    )
    .expect("project");
    let project_id = conn.last_insert_rowid();

    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let handle = std::thread::spawn(move || {
        use std::io::{Read, Write};
        for body in [
            r#"{"items":[{"id":"uuid-m1","identifier":"MUL-1","title":"Multica TS","description":"Desc","status":"todo","created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-15T01:00:00Z"}],"has_next":false}"#,
            r#"{"items":[],"has_next":false}"#,
        ] {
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

    let base_url = format!("http://{addr}");
    let inst = addr.to_string();
    let secrets = InMemorySecretStore::new();
    let source_id = ProjectIssueSourceMultiRepository::new(&conn)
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
            base_url: &base_url,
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

    let stored = ProjectIssueSourceMultiRepository::new(&conn)
        .find_by_id(source_id)
        .expect("find")
        .expect("some");
    sync_multica_source(&conn, &stored, &secrets, 9_999_999).expect("sync multica");
    let _ = handle.join();

    let link = IssueLinkRepository::new(&conn)
        .find_by_external_id(
            project_id,
            "multica",
            &stored.record.tracker_instance,
            "uuid-m1",
        )
        .expect("find link")
        .expect("link");
    let (created_at, updated_at, status_changed_at) = read_timestamps(&conn, link.issue_id);
    assert_eq!(created_at, 1_796_083_200_000);
    assert_eq!(updated_at, 1_797_296_400_000);
    assert_eq!(status_changed_at, 1_797_296_400_000);
}

#[test]
fn remote_create_persists_remote_created_at_when_positive_and_keeps_local_when_zero() {
    let harness = ready_github_project("all_open", None);
    harness
        .connection
        .execute(
            "UPDATE projects SET issue_create_source = 'remote' WHERE id = ?1",
            params![harness.project_id],
        )
        .expect("choose remote");

    let mut with_created = open_issue(101, "Remote with created_at");
    with_created.created_at = 1_650_000_000_000;
    with_created.updated_at = 1_700_000_000_000;
    let created = create_issue_with_forge(
        &service(&harness.connection),
        CreateIssueInput {
            project_id: harness.project_id,
            title: "Remote with created_at".to_string(),
            description: "body".to_string(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: None,
        },
        &FixedForge::new(Vec::new()).with_created(with_created),
        |_| Ok(()),
    )
    .expect("create with created_at");
    assert_eq!(created.created_at, 1_650_000_000_000);
    assert!(
        created.status_changed_at > 1_650_000_000_000,
        "status_changed_at stays local current time so newly created issue stays at top"
    );
    let action_created_at: i64 = harness
        .connection
        .query_row(
            "SELECT created_at FROM issue_actions WHERE issue_id = ?1 AND action_type = 'issue_created'",
            params![created.id],
            |r| r.get(0),
        )
        .expect("issue_created action");
    assert_eq!(action_created_at, 1_650_000_000_000);

    let mut without_created = open_issue(102, "Remote without created_at");
    without_created.created_at = 0;
    without_created.updated_at = 1_700_000_000_000;
    let fallback = create_issue_with_forge(
        &service(&harness.connection),
        CreateIssueInput {
            project_id: harness.project_id,
            title: "Remote without created_at".to_string(),
            description: "body".to_string(),
            attachments: Vec::new(),
            label_ids: Vec::new(),
            status: None,
        },
        &FixedForge::new(Vec::new()).with_created(without_created),
        |_| Ok(()),
    )
    .expect("create without created_at");
    assert!(fallback.created_at > 1_700_000_000_000);
    assert_eq!(fallback.created_at, fallback.status_changed_at);
}

#[test]
fn probe_refresh_and_retry_report_created_at_changed_only_when_backfilled() {
    let repo = tempfile::tempdir().expect("repo");
    let temp = tempfile::tempdir().expect("data");
    let db = open_issue_database(temp.path()).expect("db");
    db.connection
        .execute(
            "INSERT INTO projects (name, repo_path, created_at, last_opened_at)
             VALUES ('App', ?1, 1, 1)",
            params![repo.path().to_string_lossy()],
        )
        .expect("project");
    let project_id = db.connection.last_insert_rowid();
    let seed = |num: i64, sync_status: &str| -> i64 {
        db.connection
            .execute(
                "INSERT INTO issues (project_id, number, title, description, status, source, created_at, updated_at, status_changed_at, del)
                 VALUES (?1, ?2, 'old', 'body', 'backlog', 'remote', 999999, 999999, 999999, 0)",
                params![project_id, num],
            )
            .expect("issue");
        let iid = db.connection.last_insert_rowid();
        db.connection
            .execute(
                "INSERT INTO issue_external_refs (issue_id, project_id, provider, host, repo, external_id, external_number, external_url, remote_state, remote_updated_at, synced_at, sync_status)
                 VALUES (?1, ?2, 'github', 'github.com', 'acme/redwhisk', ?3, ?4, ?5, 'open', 10, 10, ?6)",
                params![iid, project_id, format!("ID_{num}"), num, format!("https://github.com/acme/redwhisk/issues/{num}"), sync_status],
            )
            .expect("ref");
        iid
    };
    let refresh_issue_id = seed(128, "synced");
    let retry_issue_id = seed(129, "unavailable");
    let make_json = |num: i64| {
        serde_json::json!({
            "id": format!("ID_{num}"),
            "number": num,
            "title": format!("Remote {num}"),
            "body": "Remote body",
            "state": "OPEN",
            "url": format!("https://github.com/acme/redwhisk/issues/{num}"),
            "author": {"login": "lin"},
            "assignees": [],
            "labels": [],
            "createdAt": "2026-01-01T00:00:00Z",
            "updatedAt": "2026-11-05T12:00:00Z"
        })
        .to_string()
    };
    let secrets = InMemorySecretStore::new();
    let ((_, first), _) = with_scripted_forge_output(
        vec![Ok(make_json(128)), Ok("[]".into()), Ok("[]".into())],
        || {
            refresh_issue_remote_availability_in_data_dir_with_outcomes_and_secrets(
                temp.path(),
                &secrets,
                GetIssueDetailInput {
                    project_id,
                    issue_id: refresh_issue_id,
                },
            )
            .expect("first refresh")
        },
    );
    assert!(!first.status_changed);
    assert!(first.created_at_changed);
    assert_eq!(
        read_timestamps(&db.connection, refresh_issue_id).0,
        1_767_225_600_000
    );

    let ((_, second), _) = with_scripted_forge_output(
        vec![Ok(make_json(128)), Ok("[]".into()), Ok("[]".into())],
        || {
            refresh_issue_remote_availability_in_data_dir_with_outcomes_and_secrets(
                temp.path(),
                &secrets,
                GetIssueDetailInput {
                    project_id,
                    issue_id: refresh_issue_id,
                },
            )
            .expect("second refresh")
        },
    );
    assert!(!second.status_changed);
    assert!(!second.created_at_changed);

    let ((_, retry_outcome), _) = with_scripted_forge_output(vec![Ok(make_json(129))], || {
        apply_issue_recovery_in_data_dir_with_outcome(
            temp.path(),
            ApplyIssueRecoveryInput {
                project_id,
                issue_id: retry_issue_id,
                action: RecoveryAction::Retry,
            },
        )
        .expect("retry recovery")
    });
    assert!(!retry_outcome.status_changed);
    assert!(retry_outcome.created_at_changed);
    assert_eq!(
        read_timestamps(&db.connection, retry_issue_id).0,
        1_767_225_600_000
    );
}
