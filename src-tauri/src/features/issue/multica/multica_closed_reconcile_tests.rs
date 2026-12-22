use rusqlite::{params, Connection};

use crate::db::issue_external_ref_repository::IssueExternalRefRepository;
use crate::db::project_issue_source_multi_repository::ProjectIssueSourceMultiRepository;
use crate::features::issue::multica::sync::sync_multica_source;
use crate::secret_store::InMemorySecretStore;

use super::multica_sync_tests::{seed_multica_source, seed_project, setup_db, spawn_mock_server};

fn seed_linked_multica_issue(
    conn: &Connection,
    project_id: i64,
    instance: &str,
    external_id: &str,
    number: i64,
    status: &str,
    deleted: bool,
    lifecycle: &str,
    status_raw: &str,
    sync_status: &str,
) -> i64 {
    conn.execute(
        "INSERT INTO issues (
            project_id, number, title, description, status, source, created_at, updated_at,
            status_changed_at, del
         ) VALUES (?1, ?2, 'old-title', 'old-body', ?3, 'remote', 10, 20, 20, ?4)",
        params![project_id, number, status, i64::from(deleted)],
    )
    .expect("issue");
    let issue_id = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO issue_links (
            issue_id, project_id, tracker_kind, tracker_instance, scope,
            external_id, external_number, external_key, external_url, role,
            remote_lifecycle, remote_status_raw, sync_status, remote_updated_at,
            synced_at, created_at, updated_at
         ) VALUES (
            ?1, ?2, 'multica', ?3, 'ws-1/proj-1',
            ?4, ?5, ?6, ?7, 'origin',
            ?8, ?9, ?10, 10, 10, 10, 10
         )",
        params![
            issue_id,
            project_id,
            instance,
            external_id,
            number,
            format!("MUL-{number}"),
            format!("http://{instance}/issues/{external_id}"),
            lifecycle,
            status_raw,
            sync_status,
        ],
    )
    .expect("link");
    issue_id
}

fn issue_status(conn: &Connection, issue_id: i64) -> String {
    conn.query_row(
        "SELECT status FROM issues WHERE id = ?1",
        params![issue_id],
        |r| r.get(0),
    )
    .expect("status")
}

fn remote_action_count(conn: &Connection, issue_id: i64) -> i64 {
    IssueExternalRefRepository::new(conn)
        .remote_status_action_count(issue_id)
        .expect("actions")
}

fn link_flags(conn: &Connection, issue_id: i64) -> (bool, bool) {
    conn.query_row(
        "SELECT remote_closed_while_running, remote_reopened
         FROM issue_links WHERE issue_id = ?1",
        params![issue_id],
        |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, i64>(1)? != 0)),
    )
    .expect("flags")
}

#[test]
fn all_open_scope_reconciles_existing_closed_issue_and_skips_new_and_excluded() {
    let conn = setup_db();
    let project_id = seed_project(&conn);
    let secrets = InMemorySecretStore::new();
    let empty_comments = (200, r#"{"items":[],"has_next":false}"#.into());
    let (base_url, handle) = spawn_mock_server(vec![
        (
            200,
            serde_json::json!({
                "items": [
                    {"id":"uuid-open-closed","identifier":"MUL-1","title":"Closed 1","description":"d","status":"done","updated_at":"2026-12-15T01:00:00Z"},
                    {"id":"uuid-running","identifier":"MUL-2","title":"Running 2","description":"d","status":"done","updated_at":"2026-12-15T01:00:00Z"},
                    {"id":"uuid-cancelled","identifier":"MUL-3","title":"Cancelled 3","description":"d","status":"done","updated_at":"2026-12-15T01:00:00Z"},
                    {"id":"uuid-kept","identifier":"MUL-4","title":"Kept 4","description":"d","status":"done","updated_at":"2026-12-15T01:00:00Z"},
                    {"id":"uuid-unlinked","identifier":"MUL-5","title":"Unlinked 5","description":"d","status":"done","updated_at":"2026-12-15T01:00:00Z"},
                    {"id":"uuid-deleted","identifier":"MUL-6","title":"Deleted 6","description":"d","status":"done","updated_at":"2026-12-15T01:00:00Z"},
                    {"id":"uuid-new-closed","identifier":"MUL-99","title":"New closed","description":"d","status":"done","updated_at":"2026-12-15T01:00:00Z"}
                ],
                "has_next": false
            })
            .to_string(),
        ),
        empty_comments.clone(),
        empty_comments.clone(),
        empty_comments,
    ]);
    let source_id = seed_multica_source(&conn, project_id, &base_url, &secrets, Some("mul_pat"));
    conn.execute(
        "UPDATE project_issue_sources SET sync_scope = 'all_open' WHERE id = ?1",
        params![source_id],
    )
    .expect("all_open");
    let instance = base_url.trim_start_matches("http://");

    let backlog = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-open-closed",
        1,
        "backlog",
        false,
        "unstarted",
        "open",
        "synced",
    );
    let running = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-running",
        2,
        "running",
        false,
        "unstarted",
        "open",
        "synced",
    );
    let cancelled = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-cancelled",
        3,
        "cancelled",
        false,
        "unstarted",
        "open",
        "synced",
    );
    let kept = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-kept",
        4,
        "backlog",
        false,
        "unstarted",
        "open",
        "kept_local",
    );
    let unlinked = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-unlinked",
        5,
        "backlog",
        false,
        "unstarted",
        "open",
        "unlinked",
    );
    let deleted = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-deleted",
        6,
        "backlog",
        true,
        "unstarted",
        "open",
        "synced",
    );

    let source = ProjectIssueSourceMultiRepository::new(&conn)
        .find_by_id(source_id)
        .expect("find")
        .expect("source");
    let outcome = sync_multica_source(&conn, &source, &secrets, 5_000).expect("sync");
    assert_eq!(outcome.outcome, "synced");
    assert_eq!(outcome.imported_count, 0);
    assert_eq!(outcome.updated_count, 3);
    assert_eq!(issue_status(&conn, backlog), "completed");
    assert_eq!(remote_action_count(&conn, backlog), 1);
    assert_eq!(issue_status(&conn, running), "running");
    assert_eq!(link_flags(&conn, running), (true, false));
    assert_eq!(issue_status(&conn, cancelled), "cancelled");
    assert_eq!(remote_action_count(&conn, cancelled), 0);
    for id in [kept, unlinked, deleted] {
        assert_eq!(issue_status(&conn, id), "backlog");
        assert_eq!(remote_action_count(&conn, id), 0);
    }
    let total: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM issues WHERE project_id = ?1",
            params![project_id],
            |r| r.get(0),
        )
        .expect("count");
    assert_eq!(total, 6);
    let _ = handle.join();
}

#[test]
fn reopening_issue_previously_closed_as_done_or_closed_returns_to_backlog() {
    let conn = setup_db();
    let project_id = seed_project(&conn);
    let secrets = InMemorySecretStore::new();
    let empty_comments = (200, r#"{"items":[],"has_next":false}"#.into());
    let (base_url, handle) = spawn_mock_server(vec![
        (
            200,
            serde_json::json!({
                "items": [
                    {"id":"uuid-done-both","identifier":"MUL-1","title":"Done both","description":"d","status":"todo","updated_at":"2026-12-15T02:00:00Z"},
                    {"id":"uuid-closed-lc","identifier":"MUL-2","title":"Closed lc","description":"d","status":"todo","updated_at":"2026-12-15T02:00:00Z"},
                    {"id":"uuid-done-raw","identifier":"MUL-3","title":"Done raw","description":"d","status":"todo","updated_at":"2026-12-15T02:00:00Z"},
                    {"id":"uuid-never-closed","identifier":"MUL-4","title":"Never closed","description":"d","status":"todo","updated_at":"2026-12-15T02:00:00Z"},
                    {"id":"uuid-with-session","identifier":"MUL-5","title":"With session","description":"d","status":"todo","updated_at":"2026-12-15T02:00:00Z"}
                ],
                "has_next": false
            })
            .to_string(),
        ),
        empty_comments.clone(),
        empty_comments.clone(),
        empty_comments.clone(),
        empty_comments.clone(),
        empty_comments,
    ]);
    let source_id = seed_multica_source(&conn, project_id, &base_url, &secrets, Some("mul_pat"));
    let instance = base_url.trim_start_matches("http://");

    let done_both = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-done-both",
        1,
        "completed",
        false,
        "done",
        "done",
        "synced",
    );
    let closed_lc = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-closed-lc",
        2,
        "completed",
        false,
        "closed",
        "open",
        "synced",
    );
    let done_raw = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-done-raw",
        3,
        "completed",
        false,
        "unstarted",
        "done",
        "synced",
    );
    let never_closed = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-never-closed",
        4,
        "completed",
        false,
        "unstarted",
        "open",
        "synced",
    );
    let with_session = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-with-session",
        5,
        "completed",
        false,
        "done",
        "done",
        "synced",
    );

    conn.execute(
        "INSERT INTO agent_profiles (
            id, name, agent_type, command, scope, project_id, mode, dangerous,
            default_skill, prompt_template, del
         ) VALUES (100, 'Codex', 'codex', 'codex', 'project', ?1, 'full-auto', 1, '', '', 0)",
        params![project_id],
    )
    .expect("profile");
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, issue_id, number, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, log_path,
            last_active_at, started_at, del
         ) VALUES (50, ?1, ?2, 1, 100, 'closed', 'none', '/tmp', 'codex', '', '/tmp/s.log', 1, 1, 0)",
        params![project_id, with_session],
    )
    .expect("session");

    let source = ProjectIssueSourceMultiRepository::new(&conn)
        .find_by_id(source_id)
        .expect("find")
        .expect("source");
    let outcome = sync_multica_source(&conn, &source, &secrets, 6_000).expect("sync");
    assert_eq!(outcome.outcome, "synced");

    for id in [done_both, closed_lc, done_raw] {
        assert_eq!(issue_status(&conn, id), "backlog");
        assert_eq!(remote_action_count(&conn, id), 1);
    }
    assert_eq!(issue_status(&conn, never_closed), "completed");
    assert_eq!(remote_action_count(&conn, never_closed), 0);
    assert_eq!(issue_status(&conn, with_session), "completed");
    assert_eq!(remote_action_count(&conn, with_session), 0);
    assert_eq!(link_flags(&conn, with_session), (false, true));
    let _ = handle.join();
}

#[test]
fn label_scope_still_filters_existing_linked_issue_without_matching_label() {
    let conn = setup_db();
    let project_id = seed_project(&conn);
    let secrets = InMemorySecretStore::new();
    let (base_url, handle) = spawn_mock_server(vec![(
        200,
        serde_json::json!({
            "items": [
                {"id":"uuid-label-dropped","identifier":"MUL-1","title":"Dropped","description":"d","status":"done","labels":["chore"],"updated_at":"2026-12-15T03:00:00Z"}
            ],
            "has_next": false
        })
        .to_string(),
    )]);
    let source_id = seed_multica_source(&conn, project_id, &base_url, &secrets, Some("mul_pat"));
    conn.execute(
        "UPDATE project_issue_sources SET sync_scope = 'label', sync_filter_json = '{\"label\":\"bug\"}' WHERE id = ?1",
        params![source_id],
    )
    .expect("label scope");
    let instance = base_url.trim_start_matches("http://");
    let dropped = seed_linked_multica_issue(
        &conn,
        project_id,
        instance,
        "uuid-label-dropped",
        1,
        "backlog",
        false,
        "unstarted",
        "open",
        "synced",
    );

    let source = ProjectIssueSourceMultiRepository::new(&conn)
        .find_by_id(source_id)
        .expect("find")
        .expect("source");
    let outcome = sync_multica_source(&conn, &source, &secrets, 7_000).expect("sync");
    assert_eq!(outcome.outcome, "synced");
    assert_eq!(outcome.imported_count, 0);
    assert_eq!(outcome.updated_count, 0);
    assert_eq!(issue_status(&conn, dropped), "backlog");
    assert_eq!(remote_action_count(&conn, dropped), 0);
    let _ = handle.join();
}
