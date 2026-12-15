use rusqlite::Connection;

use crate::db::migrations::MigrationRunner;

const MIGRATION_0079: &str = "0079_unified_issue_links_sources_and_outbox";

#[test]
fn migration_0079_backfills_links_sources_progress_mode_and_delivery_comments() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    MigrationRunner::runner_skipping(&[MIGRATION_0079])
        .run(&conn)
        .unwrap();

    conn.execute(
        "INSERT INTO projects (
            id, name, repo_path, created_at, last_opened_at,
            issue_source_mode, issue_sync_scope, issue_sync_label,
            issue_sync_enabled, issue_create_source
         ) VALUES
         (1, 'P1', '/tmp/p1', 100, 100, 'local', 'label', 'triage', 1, 'local'),
         (2, 'P2', '/tmp/p2', 100, 100, 'remote', 'assigned_to_me', NULL, 1, 'remote')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO project_forge_connections (
            project_id, provider, host_url, repo_path, auth_status, checked_at
         ) VALUES
         (1, 'github', 'https://github.com', 'acme/one', 'ready', 100),
         (2, 'gitlab', 'https://gitlab.example.com', 'team/two', 'ready', 100)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO issues (
            id, project_id, number, title, description, status, source,
            created_at, updated_at, del
         ) VALUES
         (10, 1, 1, 'GH', '', 'backlog', 'remote', 10, 10, 0),
         (20, 2, 1, 'GL', '', 'backlog', 'remote', 10, 10, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO issue_external_refs (
            issue_id, project_id, provider, host, repo, external_id, external_number,
            external_url, remote_state, remote_updated_at, synced_at, sync_status
         ) VALUES
         (10, 1, 'github', 'GitHub.com', 'acme/one', 'GH_128', 128,
          'https://github.com/acme/one/issues/128', 'open', 50, 60, 'synced'),
         (20, 2, 'gitlab', 'GitLab.example.com', 'team/two', 'GL_7', 7,
          'https://gitlab.example.com/team/two/-/issues/7', 'closed', 70, 80, 'error')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope)
         VALUES (1, 'Codex', 'codex', 'codex', 'global')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO agent_sessions (
            id, project_id, issue_id, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, log_path,
            last_active_at, started_at, number
         ) VALUES (55, 1, 10, 1, 'closed', 'none', '/tmp/p1', 'codex', '', '/tmp/55.log', 10, 10, 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO issue_comments (
            issue_id, body, linked_session_id, linked_turn_id, created_at
         ) VALUES
         (10, 'delivery summary', 55, 'turn-1', 1234),
         (10, 'user note', NULL, NULL, 1235)",
        [],
    )
    .unwrap();

    let status = MigrationRunner::default().run(&conn).unwrap();
    assert_eq!(status.applied_versions, vec![MIGRATION_0079.to_string()]);

    let gh: (String, String, String, String, String) = conn
        .query_row(
            "SELECT role, external_key, sync_status, tracker_instance, remote_lifecycle
             FROM issue_links WHERE issue_id = 10",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .unwrap();
    assert_eq!(
        gh,
        (
            "origin".into(),
            "GH #128".into(),
            "synced".into(),
            "github.com".into(),
            "unstarted".into(),
        )
    );

    let gl: (String, String, String, String) = conn
        .query_row(
            "SELECT external_key, sync_status, tracker_instance, remote_lifecycle
             FROM issue_links WHERE issue_id = 20",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(
        gl,
        (
            "GL #7".into(),
            "error".into(),
            "gitlab.example.com".into(),
            "closed".into(),
        )
    );

    let src1: (i64, String, i64) = conn
        .query_row(
            "SELECT enabled, sync_filter_json, create_default
             FROM project_issue_sources WHERE project_id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(src1.0, 0);
    assert!(src1.1.contains("triage"));
    assert_eq!(src1.2, 0);

    let src2: (i64, i64) = conn
        .query_row(
            "SELECT enabled, create_default
             FROM project_issue_sources WHERE project_id = 2",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(src2, (1, 1));

    let deliv: (String, i64) = conn
        .query_row(
            "SELECT kind, updated_at FROM issue_comments WHERE linked_session_id = 55",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(deliv, ("delivery".into(), 1234));

    let user: (String, i64) = conn
        .query_row(
            "SELECT kind, updated_at FROM issue_comments WHERE linked_session_id IS NULL",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(user, ("user".into(), 1235));
}
