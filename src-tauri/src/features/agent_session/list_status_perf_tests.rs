use std::fs;
use std::path::Path;
use std::sync::Arc;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::session_log_latest_output::{read_log_read_metrics, reset_log_read_metrics};
use super::storage_cleanup::invalidate_prune_throttle;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::test_support::RecordingStubHandle;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::{Database, DatabaseConfig};
use crate::db::migrations::MigrationRunner;
use crate::features::agent_session::service::{AgentSessionRuntimeListResult, AgentSessionService};
use crate::types::agent_session::{AgentSessionListItem, AgentSessionStatus};
use crate::types::agent_session_original::OriginalSessionUnavailableReason;

fn setup_db(data_dir: &Path, projects: &[(i64, Option<i64>)]) -> Database {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    for &(pid, removed_at) in projects {
        let repo = data_dir
            .join(format!("repo-{pid}"))
            .to_string_lossy()
            .to_string();
        database
            .connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at, removed_at)
                 VALUES (?1, ?2, ?3, 1, 1, ?4)",
                params![pid, format!("P{pid}"), repo, removed_at],
            )
            .expect("insert project");
        database
            .connection
            .execute(
                "INSERT INTO agent_profiles (
                   id, name, agent_type, command, scope, project_id, mode, dangerous,
                   default_skill, prompt_template, del, display_mode, enabled
                 ) VALUES (?1, 'Codex', 'codex', 'codex', 'project', ?2, 'full-access', 1, '', '', 0, 'json', 1)",
                params![100 + pid, pid],
            )
            .expect("insert profile");
    }
    database
}

fn insert_sessions(
    conn: &Connection,
    log_path: &Path,
    rows: &[(i64, i64, i64, Option<i64>, &str, i64, i64)],
) {
    for &(id, project_id, number, issue_id, status, ts, del) in rows {
        conn.execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, title_source, agent_profile_id,
               provider_session_id, status, attention, working_dir, command_snapshot,
               prompt_snapshot, log_path, display_mode, list_inserted_at, last_active_at, started_at, del
             ) VALUES (
               ?1, ?2, ?3, ?4, ?5, 'user', ?6, NULL, ?7, 'none', '/tmp/missing-wd', 'codex',
               '', ?8, 'json', ?9, ?9, ?9, ?10
             )",
            params![
                id,
                project_id,
                number,
                issue_id,
                format!("Session {id}"),
                100 + project_id,
                status,
                log_path.to_string_lossy().to_string(),
                ts,
                del,
            ],
        )
        .expect("insert session");
    }
}

fn seed_logged_session(
    conn: &Connection,
    dir: &Path,
    row: (i64, i64, i64, Option<i64>, &str, i64, i64),
    text: &str,
) {
    let path = dir.join(format!("session-{}.jsonl", row.0));
    let line = serde_json::json!({
        "projectId": 1, "sessionId": 1, "seq": 1, "epoch": "epoch-test",
        "event": {
            "type": "timeline", "seq": 1, "timestamp": 1, "turnId": "turn-1",
            "item": { "type": "assistant_message", "text": text, "messageId": "m1" }
        }
    })
    .to_string();
    fs::write(&path, format!("{line}\n")).expect("write jsonl");
    insert_sessions(conn, &path, &[row]);
}

fn register_stubs(registry: &AgentSessionRegistry, pairs: &[(i64, i64)]) {
    for &(pid, sid) in pairs {
        registry.register(pid, sid, Arc::new(RecordingStubHandle::new()));
    }
}

fn list_scope(
    dir: &Path,
    project_id: Option<i64>,
    status: Option<AgentSessionStatus>,
    pty: &PtySessionManager,
    registry: &AgentSessionRegistry,
) -> AgentSessionRuntimeListResult {
    AgentSessionService::list_agent_sessions_for_scope_in_data_dir_with_status(
        dir, project_id, status, pty, registry,
    )
    .expect("list scope")
}

fn session_ids(items: &[AgentSessionListItem]) -> Vec<i64> {
    items.iter().map(|s| s.session_id).collect()
}

fn session_status(conn: &Connection, id: i64) -> String {
    conn.query_row(
        "SELECT status FROM agent_sessions WHERE id = ?1",
        [id],
        |r| r.get(0),
    )
    .expect("query status")
}

fn count_rows(conn: &Connection, where_clause: &str) -> i64 {
    let sql = format!("SELECT COUNT(*) FROM agent_sessions WHERE {where_clause}");
    conn.query_row(&sql, [], |r| r.get(0)).expect("count rows")
}

#[test]
fn status_running_reconciles_but_skips_prune_and_fs_metadata_checks() {
    let dir = tempdir().expect("tempdir");
    let db = setup_db(dir.path(), &[(1, None)]);
    db.connection
        .execute(
            "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (900, 1, 1, 'Done Issue', '', 'completed', 1, 1, 0)",
            [],
        )
        .expect("insert completed issue");

    let logs_dir = dir.path().join("logs");
    fs::create_dir_all(&logs_dir).expect("create logs dir");
    for idx in 1..=52_i64 {
        let msg = format!("closed output {idx}");
        seed_logged_session(
            &db.connection,
            &logs_dir,
            (idx, 1, idx, None, "closed", 100 + idx, 0),
            &msg,
        );
    }
    seed_logged_session(
        &db.connection,
        &logs_dir,
        (53, 1, 53, None, "running", 200, 0),
        "unrec",
    );
    seed_logged_session(
        &db.connection,
        &logs_dir,
        (54, 1, 54, Some(900), "running", 201, 0),
        "active",
    );

    let (pty, registry) = (PtySessionManager::new(), AgentSessionRegistry::new());
    register_stubs(&registry, &[(1, 54)]);
    invalidate_prune_throttle(dir.path(), 1);
    reset_log_read_metrics();

    let running = list_scope(
        dir.path(),
        Some(1),
        Some(AgentSessionStatus::Running),
        &pty,
        &registry,
    );
    assert_eq!(session_ids(&running.response.sessions), vec![54, 53]);
    assert!(running
        .response
        .sessions
        .iter()
        .all(|s| s.original_session_unavailable_reason.is_none()));
    assert_eq!(read_log_read_metrics().file_opens, 0);
    assert_eq!(session_status(&db.connection, 53), "running");
    assert_eq!(
        count_rows(
            &db.connection,
            "project_id = 1 AND status = 'closed' AND del = 0"
        ),
        52
    );

    invalidate_prune_throttle(dir.path(), 1);
    let all = list_scope(dir.path(), Some(1), None, &pty, &registry);
    assert_eq!(count_rows(&db.connection, "project_id = 1 AND del = 0"), 54);
    let s54 = all
        .response
        .sessions
        .iter()
        .find(|s| s.session_id == 54)
        .expect("s54");
    assert_eq!(
        s54.original_session_unavailable_reason,
        Some(OriginalSessionUnavailableReason::MissingSessionId)
    );
    assert!(all
        .response
        .sessions
        .iter()
        .any(|s| s.session_id == 52 && s.latest_output.as_deref() == Some("closed output 52")));
}

#[test]
fn cross_project_scope_filters_running_and_batch_cleans_runtime_ids() {
    let dir = tempdir().expect("tempdir");
    let db = setup_db(
        dir.path(),
        &[(1, None), (2, None), (3, None), (4, Some(999))],
    );
    let log = dir.path().join("missing.jsonl");
    let rows = [
        (101, 1, 1, None, "running", 300, 0),
        (102, 1, 2, None, "closed", 290, 0),
        (103, 1, 3, None, "running", 280, 1),
        (201, 2, 1, None, "running", 320, 0),
        (202, 2, 2, None, "running", 310, 0),
        (301, 3, 1, None, "running", 330, 0),
        (302, 3, 2, None, "closed", 270, 0),
        (401, 4, 1, None, "running", 340, 0),
    ];
    insert_sessions(&db.connection, &log, &rows);

    let (pty, registry) = (PtySessionManager::new(), AgentSessionRegistry::new());
    register_stubs(
        &registry,
        &[
            (1, 101),
            (1, 102),
            (1, 103),
            (2, 202),
            (3, 301),
            (4, 401),
            (1, 9999),
        ],
    );

    let running = list_scope(
        dir.path(),
        None,
        Some(AgentSessionStatus::Running),
        &pty,
        &registry,
    );
    assert_eq!(
        session_ids(&running.response.sessions),
        vec![301, 201, 202, 101]
    );
    assert!(running.pruned_runtime_session_ids.is_empty());
    assert_eq!(session_status(&db.connection, 201), "running");

    let all = list_scope(dir.path(), None, None, &pty, &registry);
    assert_eq!(
        session_ids(&all.response.sessions),
        vec![301, 201, 202, 101, 102, 302]
    );
}

#[test]
fn repository_status_filter_and_batch_runtime_cleanup_cover_all_branches() {
    let dir = tempdir().expect("tempdir");
    let db = setup_db(dir.path(), &[(1, None), (2, None), (3, None)]);
    let log = dir.path().join("missing.jsonl");
    let rows = [
        (10, 1, 1, None, "running", 10, 0),
        (11, 1, 2, None, "closed", 11, 0),
        (12, 1, 3, None, "running", 12, 1),
        (20, 2, 1, None, "closed", 20, 0),
        (30, 3, 1, None, "closed", 30, 0),
        (1100, 1, 4, None, "stopped", 40, 0),
    ];
    insert_sessions(&db.connection, &log, &rows);

    let repo = AgentSessionRepository::new(&db.connection);
    let ids_by_status = |st| {
        repo.list_by_project_id_with_status(1, st)
            .expect("list")
            .into_iter()
            .map(|r| r.session_id)
            .collect::<Vec<_>>()
    };
    assert_eq!(ids_by_status(Some(&AgentSessionStatus::Running)), vec![10]);
    assert_eq!(ids_by_status(None).len(), 3);

    let cleanup = |pids: &[i64], sids: &[i64]| {
        let mut out = repo
            .list_runtime_cleanup_candidates_for_projects(pids, sids)
            .expect("cleanup");
        out.sort_unstable();
        out
    };
    assert!(cleanup(&[], &[10, 9999]).is_empty());
    assert!(cleanup(&[1, 2], &[]).is_empty());

    let probe_ids: Vec<i64> = (1000..2100).chain([10, 11, 12, 20, 30]).collect();
    let candidates = cleanup(&[1, 2], &probe_ids);
    assert!([11, 12, 20, 1100, 1000]
        .iter()
        .all(|id| candidates.contains(id)));
    assert!(!candidates.contains(&10) && !candidates.contains(&30));
}
