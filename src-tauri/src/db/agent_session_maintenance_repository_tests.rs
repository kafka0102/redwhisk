use std::collections::HashSet;

use rusqlite::{params, Connection};

use super::{AgentSessionMaintenanceRepository, SOFT_DELETE_GC_TTL_MS};
use crate::db::migrations::MigrationRunner;
use crate::db::worktree_refcount_repository::{
    RegisterWorktreeLeaseInput, WorktreeRefcountRepository,
};
use crate::types::agent_session::WorktreeOwner;
use crate::types::agent_session_multi::ManagedWorktreeStatus;

const NOW_MS: i64 = 100 * 24 * 60 * 60 * 1000;
const EXPIRED_MS: i64 = NOW_MS - SOFT_DELETE_GC_TTL_MS - 1;
const BOUNDARY_MS: i64 = NOW_MS - SOFT_DELETE_GC_TTL_MS;

fn open_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable fk");
    MigrationRunner::default()
        .run(&conn)
        .expect("run migrations");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, mode, dangerous, default_skill, prompt_template, del, display_mode, enabled)
         VALUES (100, 'Codex', 'codex', 'codex', 'global', 'full-access', 1, '', '', 0, 'json', 1)",
        [],
    )
    .expect("profile");
    conn
}

fn insert_project(conn: &Connection, id: i64, removed_at: Option<i64>) {
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at, removed_at)
         VALUES (?1, ?2, ?3, 1, 1, ?4)",
        params![id, format!("P{id}"), format!("/tmp/p{id}"), removed_at],
    )
    .expect("project");
}

fn insert_issue(conn: &Connection, id: i64, project_id: i64, number: i64, status: &str, del: i64) {
    conn.execute(
        "INSERT INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
         VALUES (?1, ?2, ?3, ?4, '', ?5, 1, 1, ?6)",
        params![id, project_id, number, format!("I{id}"), status, del],
    )
    .expect("issue");
}

#[allow(clippy::too_many_arguments)]
fn insert_session(
    conn: &Connection,
    id: i64,
    project_id: i64,
    issue_id: Option<i64>,
    number: i64,
    status: &str,
    workspace_mode: &str,
    del: i64,
    deleted_at: Option<i64>,
    last_active_at: i64,
    is_turn_running: i64,
) {
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, issue_id, number, agent_profile_id, provider_session_id, status,
           attention, is_turn_running, turn_started_at, turn_ended_at, working_dir,
           command_snapshot, prompt_snapshot, workspace_mode, log_path, runtime_log_path,
           list_inserted_at, last_active_at, started_at, closed_at, del, deleted_at
         ) VALUES (
           ?1, ?2, ?3, ?4, 100, ?5, ?6,
           'none', ?7, ?8, ?9, '/tmp/wd',
           'codex', '', ?10, ?11, ?12,
           ?13, ?13, ?13, NULL, ?14, ?15
         )",
        params![
            id,
            project_id,
            issue_id,
            number,
            format!("prov-{id}"),
            status,
            is_turn_running,
            is_turn_running.ne(&0).then_some(last_active_at),
            is_turn_running.ne(&0).then_some(last_active_at + 1),
            workspace_mode,
            format!("/tmp/log-{id}.jsonl"),
            format!("/tmp/rt-{id}.jsonl"),
            last_active_at,
            del,
            deleted_at,
        ],
    )
    .expect("session");
}

fn attach_worktree_lease(conn: &Connection, project_id: i64, path: &str, session_id: i64) {
    let tx = conn.unchecked_transaction().expect("begin tx");
    WorktreeRefcountRepository::register_and_acquire_in_transaction(
        &tx,
        RegisterWorktreeLeaseInput {
            project_id,
            issue_id: None,
            workspace_path: path,
            workspace_branch: Some("wt-branch"),
            target_branch: Some("main"),
            worktree_owner: WorktreeOwner::Redwhisk,
            session_id,
            now_ms: EXPIRED_MS,
        },
    )
    .expect("register lease");
    tx.commit().expect("commit lease");
}

fn session_exists(conn: &Connection, id: i64) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM agent_sessions WHERE id = ?1",
        params![id],
        |r| r.get::<_, i64>(0),
    )
    .expect("exists")
        > 0
}

fn query_session_lifecycle(
    conn: &Connection,
    id: i64,
) -> (
    i64,
    String,
    i64,
    Option<i64>,
    Option<i64>,
    Option<i64>,
    Option<i64>,
) {
    conn.query_row(
        "SELECT del, status, is_turn_running, turn_started_at, turn_ended_at, closed_at, deleted_at
         FROM agent_sessions WHERE id = ?1",
        params![id],
        |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
            ))
        },
    )
    .expect("session lifecycle")
}

#[test]
fn soft_delete_and_prune_write_deleted_at_converge_running_and_release_worktree_leases() {
    let conn = open_db();
    insert_project(&conn, 1, None);
    insert_issue(&conn, 10, 1, 1, "completed", 0);
    insert_session(&conn, 1, 1, None, 1, "running", "worktree", 0, None, 10, 1);
    insert_session(&conn, 2, 1, None, 2, "closed", "worktree", 0, None, 20, 1);
    insert_session(&conn, 3, 1, None, 3, "closed", "worktree", 0, None, 30, 1);
    insert_session(
        &conn,
        4,
        1,
        Some(10),
        4,
        "running",
        "worktree",
        0,
        None,
        40,
        1,
    );
    conn.execute(
        "UPDATE agent_sessions
         SET log_path = '/tmp/structured-project-1-broken.jsonl',
             provider_session_id = '',
             closed_at = 30
         WHERE id = 3",
        [],
    )
    .expect("mark broken");
    attach_worktree_lease(&conn, 1, "/tmp/wt-1", 1);
    attach_worktree_lease(&conn, 1, "/tmp/wt-2", 2);
    attach_worktree_lease(&conn, 1, "/tmp/wt-3", 3);
    attach_worktree_lease(&conn, 1, "/tmp/wt-4", 4);

    {
        let tx = conn.unchecked_transaction().expect("begin tx");
        assert!(
            AgentSessionMaintenanceRepository::soft_delete_in_transaction(&tx, 1, NOW_MS)
                .expect("soft delete")
        );
        assert!(
            !AgentSessionMaintenanceRepository::soft_delete_in_transaction(&tx, 1, NOW_MS)
                .expect("repeat soft delete")
        );
        tx.commit().expect("commit");
    }

    assert_eq!(
        query_session_lifecycle(&conn, 1),
        (
            1,
            "closed".to_string(),
            0,
            None,
            None,
            Some(NOW_MS),
            Some(NOW_MS)
        )
    );

    let repo = AgentSessionMaintenanceRepository::new(&conn);
    let broken = repo
        .prune_broken_structured_standalone_sessions(1, NOW_MS)
        .expect("prune broken");
    assert_eq!(broken.len(), 1);
    assert_eq!(broken[0].session_id, 3);
    assert_eq!(
        query_session_lifecycle(&conn, 3),
        (
            1,
            "closed".to_string(),
            0,
            None,
            None,
            Some(30),
            Some(NOW_MS)
        )
    );

    let pruned = repo
        .prune_completed_over_limit(1, 0, NOW_MS)
        .expect("prune completed");
    let mut pruned_ids: Vec<i64> = pruned.iter().map(|target| target.session_id).collect();
    pruned_ids.sort_unstable();
    assert_eq!(pruned_ids, vec![2, 4]);
    assert_eq!(
        query_session_lifecycle(&conn, 2),
        (1, "closed".to_string(), 0, None, None, None, Some(NOW_MS))
    );
    assert_eq!(
        query_session_lifecycle(&conn, 4),
        (
            1,
            "closed".to_string(),
            0,
            None,
            None,
            Some(NOW_MS),
            Some(NOW_MS)
        )
    );

    let wt_repo = WorktreeRefcountRepository::new(&conn);
    for path in ["/tmp/wt-1", "/tmp/wt-2", "/tmp/wt-3", "/tmp/wt-4"] {
        let wt = wt_repo
            .find_by_workspace_path(path)
            .expect("wt")
            .expect("some");
        assert_eq!(wt.ref_count, 0, "{path} lease should be released");
        assert_eq!(wt.status, ManagedWorktreeStatus::Released);
    }
}

#[test]
fn stop_running_sessions_for_project_and_global_reconcile_handle_removed_projects_and_exclusions() {
    let conn = open_db();
    insert_project(&conn, 1, None);
    insert_project(&conn, 2, Some(50));
    insert_session(
        &conn,
        10,
        1,
        None,
        1,
        "running",
        "current_branch",
        0,
        None,
        10,
        1,
    );
    insert_session(
        &conn,
        11,
        1,
        None,
        2,
        "closed",
        "current_branch",
        0,
        None,
        10,
        0,
    );
    insert_session(
        &conn,
        12,
        1,
        None,
        3,
        "running",
        "current_branch",
        1,
        Some(10),
        10,
        0,
    );
    insert_session(
        &conn,
        20,
        2,
        None,
        1,
        "running",
        "current_branch",
        0,
        None,
        10,
        1,
    );
    insert_session(
        &conn,
        21,
        2,
        None,
        2,
        "running",
        "current_branch",
        0,
        None,
        10,
        1,
    );
    insert_session(
        &conn,
        22,
        2,
        None,
        3,
        "running",
        "current_branch",
        1,
        Some(10),
        10,
        0,
    );

    {
        let tx = conn.unchecked_transaction().expect("begin tx");
        let stopped =
            AgentSessionMaintenanceRepository::stop_running_sessions_for_project_in_transaction(
                &tx, 1, NOW_MS,
            )
            .expect("stop p1");
        assert_eq!(stopped, 1);
        tx.commit().expect("commit");
    }

    let p1_row: (String, i64, Option<i64>, Option<i64>, Option<i64>) = conn
        .query_row(
            "SELECT status, is_turn_running, turn_started_at, turn_ended_at, closed_at FROM agent_sessions WHERE id = 10",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .expect("p1 row");
    assert_eq!(p1_row, ("stopped".to_string(), 0, None, None, Some(NOW_MS)));
    let p1_closed_status: String = conn
        .query_row("SELECT status FROM agent_sessions WHERE id = 11", [], |r| {
            r.get(0)
        })
        .expect("p1 closed");
    assert_eq!(p1_closed_status, "closed");
    let p1_deleted_running_status: String = conn
        .query_row("SELECT status FROM agent_sessions WHERE id = 12", [], |r| {
            r.get(0)
        })
        .expect("p1 deleted running untouched");
    assert_eq!(p1_deleted_running_status, "running");
    let p2_still_running: String = conn
        .query_row("SELECT status FROM agent_sessions WHERE id = 20", [], |r| {
            r.get(0)
        })
        .expect("p2 untouched");
    assert_eq!(p2_still_running, "running");

    let mut active = HashSet::new();
    active.insert(21);
    let reconciled = AgentSessionMaintenanceRepository::new(&conn)
        .reconcile_orphan_running_sessions_globally(&active, NOW_MS)
        .expect("reconcile globally");
    assert_eq!(reconciled.len(), 1);
    assert_eq!(reconciled[0].session_id, 20);
    assert_eq!(reconciled[0].project_id, 2);
    assert_eq!(reconciled[0].log_path, "/tmp/log-20.jsonl");

    let active_status: String = conn
        .query_row("SELECT status FROM agent_sessions WHERE id = 21", [], |r| {
            r.get(0)
        })
        .expect("active status");
    assert_eq!(active_status, "running");

    let event: (String, String) = conn
        .query_row(
            "SELECT event_type, payload_json FROM session_events WHERE session_id = 20",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .expect("session exited event");
    assert_eq!(event.0, "session_exited");
    assert!(event
        .1
        .contains("\"reason\":\"app_restarted_no_active_pty\""));
    let deleted_row_status: String = conn
        .query_row("SELECT status FROM agent_sessions WHERE id = 22", [], |r| {
            r.get(0)
        })
        .expect("deleted row untouched");
    assert_eq!(deleted_row_status, "running");
}

#[path = "agent_session_maintenance_gc_tests.rs"]
mod gc_tests;

#[test]
fn list_by_project_id_with_status_none_orders_by_list_inserted_at_desc_then_id_desc() {
    let conn = open_db();
    insert_project(&conn, 1, None);
    insert_session(
        &conn,
        10,
        1,
        None,
        1,
        "closed",
        "current_branch",
        0,
        None,
        100,
        0,
    );
    insert_session(
        &conn,
        20,
        1,
        None,
        2,
        "closed",
        "current_branch",
        0,
        None,
        200,
        0,
    );
    insert_session(
        &conn,
        30,
        1,
        None,
        3,
        "closed",
        "current_branch",
        0,
        None,
        200,
        0,
    );

    let rows = crate::db::agent_session_repository::AgentSessionRepository::new(&conn)
        .list_by_project_id_with_status(1, None)
        .expect("list");
    let ids: Vec<i64> = rows.iter().map(|r| r.session_id).collect();
    assert_eq!(ids, vec![30, 20, 10]);
}
