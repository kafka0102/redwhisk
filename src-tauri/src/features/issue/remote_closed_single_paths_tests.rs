use rusqlite::{params, Connection};

use crate::db::issue_external_ref_repository::IssueExternalRefRepository;
use crate::db::migrations::MigrationRunner;
use crate::types::issue_detail::{
    ApplyIssueRecoveryInput, GetIssueDetailInput, LinkExistingRemoteIssueInput, RecoveryAction,
};

use super::archive::open_issue_database;
use super::github_issue_mirror::{with_scripted_forge_output, ForgeIssueError};
use super::link_existing_service::link_existing_remote_issue_with_status_on_with_secrets;
use super::unavailable_recovery::{
    apply_issue_recovery_in_data_dir_with_status,
    refresh_issue_remote_availability_in_data_dir_with_outcomes_and_secrets,
    refresh_issue_remote_availability_in_data_dir_with_status,
};
use crate::secret_store::InMemorySecretStore;

fn seed_file_issue_with_status(
    repo_path: &std::path::Path,
    provider: &str,
    local_status: &str,
    sync_status: &str,
) -> (tempfile::TempDir, i64, i64) {
    let temp = tempfile::tempdir().expect("temp dir");
    let db = open_issue_database(temp.path()).expect("db");
    db.connection
        .execute(
            "INSERT INTO projects (name, repo_path, created_at, last_opened_at)
             VALUES ('App', ?1, 1, 1)",
            params![repo_path.to_string_lossy()],
        )
        .expect("project");
    let project_id = db.connection.last_insert_rowid();
    db.connection
        .execute(
            "INSERT INTO issues (
                project_id, number, title, description, status, source, created_at, updated_at,
                status_changed_at, del
             ) VALUES (?1, 128, 'flow', 'body', ?2, 'remote', 10, 20, 20, 0)",
            params![project_id, local_status],
        )
        .expect("issue");
    let issue_id = db.connection.last_insert_rowid();
    let (host, url) = if provider == "gitlab" {
        (
            "gitlab.internal",
            "https://gitlab.internal/acme/redwhisk/-/issues/128",
        )
    } else {
        ("github.com", "https://github.com/acme/redwhisk/issues/128")
    };
    db.connection
        .execute(
            "INSERT INTO issue_external_refs (
                issue_id, project_id, provider, host, repo, external_id, external_number,
                external_url, remote_state, remote_updated_at, synced_at, sync_status
             ) VALUES (?1, ?2, ?3, ?4, 'acme/redwhisk', 'ISSUE_128', 128, ?5, 'open', 10, 10, ?6)",
            params![issue_id, project_id, provider, host, url, sync_status],
        )
        .expect("ref");
    (temp, project_id, issue_id)
}

fn setup_memory_github_project() -> (Connection, i64, i64) {
    let conn = Connection::open_in_memory().expect("db");
    conn.execute_batch("PRAGMA foreign_keys = ON;").expect("fk");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn.execute(
        "INSERT INTO projects (name, repo_path, issue_source_mode, created_at, last_opened_at)
         VALUES ('App', '/tmp/app', 'remote', 1, 1)",
        [],
    )
    .expect("project");
    let project_id = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO project_forge_connections (
            project_id, provider, host_url, repo_path, login, cli_installed, cli_authenticated, auth_status, checked_at
         ) VALUES (?1, 'github', 'github.com', 'acme/redwhisk', 'octocat', 1, 1, 'ready', 1)",
        params![project_id],
    )
    .expect("conn");
    conn.execute(
        "INSERT INTO project_issue_sources (
            project_id, tracker_kind, tracker_instance, scope, enabled,
            writeback_close_on_complete, writeback_close_on_pr_merge, writeback_comment, created_at, updated_at
         ) VALUES (?1, 'github', 'github.com', 'acme/redwhisk', 1, 1, 1, 1, 1, 1)",
        params![project_id],
    )
    .expect("source");
    let source_id = conn.last_insert_rowid();
    (conn, project_id, source_id)
}

fn insert_local_issue(conn: &Connection, project_id: i64, number: i64, status: &str) -> i64 {
    conn.execute(
        "INSERT INTO issues (
            project_id, number, title, description, status, source, created_at, updated_at,
            status_changed_at, del
         ) VALUES (?1, ?2, 'Local Title', 'Local Body', ?3, 'local', 10, 20, 20, 0)",
        params![project_id, number, status],
    )
    .expect("issue");
    conn.last_insert_rowid()
}

fn issue_status(conn: &Connection, issue_id: i64) -> String {
    conn.query_row(
        "SELECT status FROM issues WHERE id = ?1",
        params![issue_id],
        |r| r.get(0),
    )
    .expect("status")
}

fn remote_actions(conn: &Connection, issue_id: i64) -> i64 {
    IssueExternalRefRepository::new(conn)
        .remote_status_action_count(issue_id)
        .expect("actions")
}

fn gh_view_json(number: i64, state: &str) -> String {
    serde_json::json!({
        "id": format!("ID_{number}"),
        "number": number,
        "title": format!("Remote {number}"),
        "body": "Remote body",
        "state": state,
        "url": format!("https://github.com/acme/redwhisk/issues/{number}"),
        "author": {"login": "lin"},
        "assignees": [],
        "labels": [],
        "updatedAt": "2026-11-05T12:00:00Z"
    })
    .to_string()
}

#[test]
fn refresh_availability_applies_closed_github_and_gitlab_json_and_keeps_non_json_compat() {
    let repo = tempfile::tempdir().expect("repo");
    let (temp, project_id, issue_id) =
        seed_file_issue_with_status(repo.path(), "github", "backlog", "synced");
    let secrets = InMemorySecretStore::new();
    let ((detail, outcome), _) = with_scripted_forge_output(
        vec![
            Ok(gh_view_json(128, "CLOSED")),
            Ok("[]".into()),
            Ok("[]".into()),
        ],
        || {
            refresh_issue_remote_availability_in_data_dir_with_outcomes_and_secrets(
                temp.path(),
                &secrets,
                GetIssueDetailInput {
                    project_id,
                    issue_id,
                },
            )
            .expect("refresh gh closed")
        },
    );
    assert!(outcome.status_changed);
    assert_eq!(detail.projection.expect("proj").remote_state, "closed");
    let db = open_issue_database(temp.path()).expect("db");
    assert_eq!(issue_status(&db.connection, issue_id), "completed");
    assert_eq!(remote_actions(&db.connection, issue_id), 1);

    let (gl_temp, gl_project, gl_issue) =
        seed_file_issue_with_status(repo.path(), "gitlab", "backlog", "synced");
    let gl_json = r#"{"id":128,"iid":128,"title":"GL","description":"body","state":"closed","web_url":"https://gitlab.internal/acme/redwhisk/-/issues/128","author":{"username":"lin"},"assignees":[],"labels":[],"updated_at":"2026-11-05T12:00:00Z"}"#;
    let ((gl_detail, _), _) =
        with_scripted_forge_output(vec![Ok(gl_json.into()), Ok("[]".into())], || {
            refresh_issue_remote_availability_in_data_dir_with_status(
                gl_temp.path(),
                GetIssueDetailInput {
                    project_id: gl_project,
                    issue_id: gl_issue,
                },
            )
            .expect("refresh gl closed")
        });
    assert_eq!(gl_detail.projection.expect("proj").remote_state, "closed");
    let gl_db = open_issue_database(gl_temp.path()).expect("db");
    assert_eq!(issue_status(&gl_db.connection, gl_issue), "completed");
    assert_eq!(remote_actions(&gl_db.connection, gl_issue), 1);

    let (run_temp, run_project, run_issue) =
        seed_file_issue_with_status(repo.path(), "github", "running", "synced");
    let ((_, run_outcome), _) = with_scripted_forge_output(
        vec![
            Ok(gh_view_json(128, "CLOSED")),
            Ok("[]".into()),
            Ok("[]".into()),
        ],
        || {
            refresh_issue_remote_availability_in_data_dir_with_outcomes_and_secrets(
                run_temp.path(),
                &secrets,
                GetIssueDetailInput {
                    project_id: run_project,
                    issue_id: run_issue,
                },
            )
            .expect("refresh running")
        },
    );
    assert!(!run_outcome.status_changed);
    let run_db = open_issue_database(run_temp.path()).expect("db");
    assert_eq!(issue_status(&run_db.connection, run_issue), "running");
    let closed_flag: i64 = run_db
        .connection
        .query_row(
            "SELECT remote_closed_while_running FROM issue_external_refs WHERE issue_id = ?1",
            params![run_issue],
            |r| r.get(0),
        )
        .expect("flag");
    assert_eq!(closed_flag, 1);

    for raced_status in ["kept_local", "unlinked"] {
        let (raced_temp, raced_project, raced_issue) =
            seed_file_issue_with_status(repo.path(), "github", "backlog", raced_status);
        let raced_db = open_issue_database(raced_temp.path()).expect("db");
        let outcome = super::unavailable_recovery::apply_probe_remote_issue_if_active(
            &raced_db.connection,
            raced_project,
            raced_issue,
            "github",
            &gh_view_json(128, "CLOSED"),
        )
        .expect("race guard");
        assert!(!outcome.status_changed && !outcome.created_at_changed);
        assert_eq!(issue_status(&raced_db.connection, raced_issue), "backlog");
    }

    let (raw_temp, raw_project, raw_issue) =
        seed_file_issue_with_status(repo.path(), "github", "backlog", "synced");
    let ((raw_detail, _), _) = with_scripted_forge_output(
        vec![Ok("ok-not-json".into()), Ok("[]".into()), Ok("[]".into())],
        || {
            refresh_issue_remote_availability_in_data_dir_with_status(
                raw_temp.path(),
                GetIssueDetailInput {
                    project_id: raw_project,
                    issue_id: raw_issue,
                },
            )
            .expect("refresh non json")
        },
    );
    assert!(raw_detail.unavailable_banner.is_none());
    let raw_db = open_issue_database(raw_temp.path()).expect("db");
    assert_eq!(issue_status(&raw_db.connection, raw_issue), "backlog");
    assert_eq!(remote_actions(&raw_db.connection, raw_issue), 0);
}

#[test]
fn apply_issue_recovery_retry_applies_closed_remote_issue() {
    let repo = tempfile::tempdir().expect("repo");
    let (temp, project_id, issue_id) =
        seed_file_issue_with_status(repo.path(), "github", "backlog", "unavailable");
    let ((detail, status_changed), _) =
        with_scripted_forge_output(vec![Ok(gh_view_json(128, "CLOSED"))], || {
            apply_issue_recovery_in_data_dir_with_status(
                temp.path(),
                ApplyIssueRecoveryInput {
                    project_id,
                    issue_id,
                    action: RecoveryAction::Retry,
                },
            )
            .expect("retry")
        });
    assert!(status_changed);
    assert!(detail.unavailable_banner.is_none());
    assert_eq!(detail.projection.expect("proj").remote_state, "closed");
    let db = open_issue_database(temp.path()).expect("db");
    assert_eq!(issue_status(&db.connection, issue_id), "completed");
    assert_eq!(remote_actions(&db.connection, issue_id), 1);

    let (open_temp, open_project, open_issue) =
        seed_file_issue_with_status(repo.path(), "github", "backlog", "unavailable");
    let ((open_detail, open_changed), _) =
        with_scripted_forge_output(vec![Ok(gh_view_json(128, "OPEN"))], || {
            apply_issue_recovery_in_data_dir_with_status(
                open_temp.path(),
                ApplyIssueRecoveryInput {
                    project_id: open_project,
                    issue_id: open_issue,
                    action: RecoveryAction::Retry,
                },
            )
            .expect("retry open")
        });
    assert!(!open_changed);
    assert!(open_detail.unavailable_banner.is_none());
    let open_db = open_issue_database(open_temp.path()).expect("db");
    assert_eq!(issue_status(&open_db.connection, open_issue), "backlog");
    assert_eq!(remote_actions(&open_db.connection, open_issue), 0);
}

#[test]
fn refresh_availability_keeps_status_change_when_timeline_sync_errors() {
    let repo = tempfile::tempdir().expect("repo");
    let (temp, project_id, issue_id) =
        seed_file_issue_with_status(repo.path(), "github", "backlog", "synced");
    let secrets = InMemorySecretStore::new();
    let ((detail, outcome), _) = with_scripted_forge_output(
        vec![
            Ok(gh_view_json(128, "CLOSED")),
            Err(ForgeIssueError::CommandFailed),
            Err(ForgeIssueError::CommandFailed),
        ],
        || {
            refresh_issue_remote_availability_in_data_dir_with_outcomes_and_secrets(
                temp.path(),
                &secrets,
                GetIssueDetailInput {
                    project_id,
                    issue_id,
                },
            )
            .expect("refresh closed with timeline failure")
        },
    );
    assert!(outcome.status_changed);
    assert!(!outcome.timeline_updated);
    assert_eq!(detail.projection.expect("proj").remote_state, "closed");
    let db = open_issue_database(temp.path()).expect("db");
    assert_eq!(issue_status(&db.connection, issue_id), "completed");
    assert_eq!(remote_actions(&db.connection, issue_id), 1);
}

#[test]
fn link_existing_remote_issue_applies_closed_decision_for_pull_and_manual_push() {
    let (conn, project_id, source_id) = setup_memory_github_project();
    let caps = r#"{"permissions":{"push":true,"triage":true}}"#;
    let secrets = InMemorySecretStore::new();
    let cases = [
        (1, "backlog", "pull", 101, "completed", 1, false, true),
        (
            2,
            "backlog",
            "manual_push",
            102,
            "completed",
            1,
            false,
            true,
        ),
        (3, "running", "manual_push", 103, "running", 0, true, false),
        (4, "cancelled", "pull", 104, "cancelled", 0, false, false),
    ];
    for (
        local_num,
        local_status,
        strategy,
        remote_num,
        expect_status,
        expect_actions,
        expect_flag,
        expect_changed,
    ) in cases
    {
        let issue_id = insert_local_issue(&conn, project_id, local_num, local_status);
        let (res, _) = with_scripted_forge_output(
            vec![
                Ok(gh_view_json(remote_num, "CLOSED")),
                Ok(caps.into()),
                Ok("[]".into()),
                Ok("[]".into()),
            ],
            || {
                link_existing_remote_issue_with_status_on_with_secrets(
                    &conn,
                    LinkExistingRemoteIssueInput {
                        project_id,
                        issue_id,
                        source_id,
                        remote_ref_or_url: format!("#{remote_num}"),
                        conflict_strategy: strategy.into(),
                    },
                    &secrets,
                )
            },
        );
        let (_link, status_changed) = res.expect("link closed");
        assert_eq!(
            status_changed, expect_changed,
            "strategy={strategy} local={local_status}"
        );
        assert_eq!(
            issue_status(&conn, issue_id),
            expect_status,
            "strategy={strategy} local={local_status}"
        );
        assert_eq!(remote_actions(&conn, issue_id), expect_actions);
        let closed_flag: i64 = conn
            .query_row(
                "SELECT remote_closed_while_running FROM issue_links WHERE issue_id = ?1",
                params![issue_id],
                |r| r.get(0),
            )
            .expect("flag");
        assert_eq!(closed_flag != 0, expect_flag);
    }

    let completed_id = insert_local_issue(&conn, project_id, 5, "completed");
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
        params![project_id, completed_id],
    )
    .expect("session");
    let (reopen_res, _) = with_scripted_forge_output(
        vec![
            Ok(gh_view_json(105, "OPEN")),
            Ok(caps.into()),
            Ok("[]".into()),
            Ok("[]".into()),
        ],
        || {
            link_existing_remote_issue_with_status_on_with_secrets(
                &conn,
                LinkExistingRemoteIssueInput {
                    project_id,
                    issue_id: completed_id,
                    source_id,
                    remote_ref_or_url: "#105".into(),
                    conflict_strategy: "pull".into(),
                },
                &secrets,
            )
        },
    );
    let (_link, reopened_changed) = reopen_res.expect("link reopened");
    assert!(!reopened_changed);
    assert_eq!(issue_status(&conn, completed_id), "completed");
    let reopened: i64 = conn
        .query_row(
            "SELECT remote_reopened FROM issue_links WHERE issue_id = ?1",
            params![completed_id],
            |r| r.get(0),
        )
        .expect("reopened");
    assert_eq!(reopened, 1);
}
