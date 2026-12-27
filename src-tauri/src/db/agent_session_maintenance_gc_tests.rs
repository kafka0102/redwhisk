use rusqlite::Connection;

use super::super::{
    AgentSessionMaintenanceRepository, SOFT_DELETE_GC_BATCH_SIZE, SOFT_DELETE_GC_STARTUP_MAX_ROWS,
    SOFT_DELETE_GC_TTL_MS,
};
use super::{
    attach_worktree_lease, insert_issue, insert_project, insert_session, open_db, session_exists,
    BOUNDARY_MS, EXPIRED_MS, NOW_MS,
};
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::types::agent_session_multi::ManagedWorktreeStatus;

fn seed_expired(
    conn: &Connection,
    id: i64,
    project_id: i64,
    issue_id: Option<i64>,
    number: i64,
    mode: &str,
    deleted_at: Option<i64>,
    last_active_at: i64,
) {
    insert_session(
        conn,
        id,
        project_id,
        issue_id,
        number,
        "closed",
        mode,
        1,
        deleted_at,
        last_active_at,
        0,
    );
}

#[test]
fn purge_expired_soft_deleted_sessions_protects_sentinels_latest_issue_sessions_and_audit_refs() {
    let conn = open_db();
    insert_project(&conn, 1, None);
    insert_issue(&conn, 10, 1, 1, "backlog", 0);
    insert_issue(&conn, 20, 1, 2, "backlog", 1);

    // 1: eligible expired, 2: exact boundary (keep), 3: active del=0 (keep)
    seed_expired(
        &conn,
        1,
        1,
        None,
        1,
        "worktree",
        Some(EXPIRED_MS),
        EXPIRED_MS,
    );
    seed_expired(
        &conn,
        2,
        1,
        None,
        2,
        "current_branch",
        Some(BOUNDARY_MS),
        BOUNDARY_MS,
    );
    insert_session(
        &conn,
        3,
        1,
        None,
        3,
        "closed",
        "current_branch",
        0,
        None,
        EXPIRED_MS,
        0,
    );
    // 4..7: four audit tables (each must survive independently)
    for id in 4..=7 {
        seed_expired(
            &conn,
            id,
            1,
            None,
            id,
            "current_branch",
            Some(EXPIRED_MS),
            EXPIRED_MS,
        );
    }
    // Live issue 10: 8 older wt (purge), 9 latest wt (keep), 10 latest overall cb (keep)
    seed_expired(
        &conn,
        8,
        1,
        Some(10),
        8,
        "worktree",
        Some(EXPIRED_MS),
        EXPIRED_MS,
    );
    seed_expired(
        &conn,
        9,
        1,
        Some(10),
        9,
        "worktree",
        Some(EXPIRED_MS),
        EXPIRED_MS,
    );
    seed_expired(
        &conn,
        10,
        1,
        Some(10),
        10,
        "current_branch",
        Some(EXPIRED_MS),
        EXPIRED_MS,
    );
    // Deleted issue 20: 11 latest wt on deleted issue (purge)
    seed_expired(
        &conn,
        11,
        1,
        Some(20),
        11,
        "worktree",
        Some(EXPIRED_MS),
        EXPIRED_MS,
    );
    // 12: deleted_at IS NULL fallback to last_active_at (purge)
    seed_expired(&conn, 12, 1, None, 12, "current_branch", None, EXPIRED_MS);
    // 13: MAX(number) sentinel row (keep; use number=100 so 14/15 are non-sentinel)
    seed_expired(
        &conn,
        13,
        1,
        None,
        100,
        "current_branch",
        Some(EXPIRED_MS),
        EXPIRED_MS,
    );
    // 14: recently soft-deleted at boundary with expired last_active_at (keep)
    seed_expired(
        &conn,
        14,
        1,
        None,
        14,
        "current_branch",
        Some(BOUNDARY_MS),
        EXPIRED_MS,
    );
    // 15: deleted_at IS NULL falling back to exact boundary last_active_at (keep)
    seed_expired(&conn, 15, 1, None, 15, "current_branch", None, BOUNDARY_MS);

    attach_worktree_lease(&conn, 1, "/tmp/wt-shared", 1);
    attach_worktree_lease(&conn, 1, "/tmp/wt-shared", 3);
    conn.execute(
        "INSERT INTO completion_attempts (issue_id, session_id, option, head_before, head_after, result, created_at)
         VALUES (10, 4, 'complete_manual', 'aaa', 'bbb', 'completed', 1)",
        [],
    )
    .expect("completion_attempt");
    conn.execute(
        "INSERT INTO issue_comments (issue_id, body, linked_session_id, linked_turn_id, created_at)
         VALUES (10, 'hi', 5, 't1', 1)",
        [],
    )
    .expect("issue_comment");
    conn.execute(
        "INSERT INTO workflow_runs (id, project_id, issue_id, workflow_name_snapshot, team_name_snapshot, snapshot_json, status, revision, workspace_mode, started_at, updated_at)
         VALUES (1, 1, 10, 'wf', 'tm', '{}', 'completed', 1, 'current_branch', 1, 1)",
        [],
    )
    .expect("wf run");
    conn.execute(
        "INSERT INTO workflow_run_node_telemetry (run_id, node_id, attempt, session_id, outcome, started_at, finished_at)
         VALUES (1, 'n1', 1, 6, 'succeeded', 1, 2)",
        [],
    )
    .expect("telemetry");
    conn.execute(
        "INSERT INTO retro_reports (project_id, scope, dimensions_json, summary, deep_dive_session_id, created_at)
         VALUES (1, 'single_run', '[]', 's', 7, 1)",
        [],
    )
    .expect("retro");

    let purged = AgentSessionMaintenanceRepository::new(&conn)
        .purge_expired_soft_deleted_sessions_batch(
            NOW_MS,
            SOFT_DELETE_GC_TTL_MS,
            SOFT_DELETE_GC_BATCH_SIZE,
        )
        .expect("purge");
    let mut ids: Vec<i64> = purged.iter().map(|t| t.session_id).collect();
    ids.sort_unstable();
    assert_eq!(ids, vec![1, 8, 11, 12]);

    for kept in [2, 3, 4, 5, 6, 7, 9, 10, 13, 14, 15] {
        assert!(
            session_exists(&conn, kept),
            "expected session {kept} to be retained"
        );
    }
    let wt = WorktreeRefcountRepository::new(&conn)
        .find_by_workspace_path("/tmp/wt-shared")
        .expect("wt")
        .expect("some");
    assert_eq!(wt.ref_count, 1);
    assert_eq!(wt.status, ManagedWorktreeStatus::Active);
}

#[test]
fn purge_expired_soft_deleted_sessions_capped_respects_batch_and_startup_cap() {
    let conn = open_db();
    insert_project(&conn, 1, None);
    let total_expired = (SOFT_DELETE_GC_STARTUP_MAX_ROWS + 50) as i64;
    for i in 1..=total_expired {
        let ts = EXPIRED_MS - total_expired + i;
        seed_expired(&conn, i, 1, None, i, "current_branch", Some(ts), ts);
    }
    let sentinel_id = total_expired + 1;
    seed_expired(
        &conn,
        sentinel_id,
        1,
        None,
        sentinel_id,
        "current_branch",
        Some(EXPIRED_MS),
        EXPIRED_MS,
    );

    assert!(AgentSessionMaintenanceRepository::new(&conn)
        .purge_expired_soft_deleted_sessions_batch(NOW_MS, SOFT_DELETE_GC_TTL_MS, 0)
        .expect("zero batch")
        .is_empty());
    assert!(AgentSessionMaintenanceRepository::new(&conn)
        .purge_expired_soft_deleted_sessions_capped(
            NOW_MS,
            SOFT_DELETE_GC_TTL_MS,
            SOFT_DELETE_GC_BATCH_SIZE,
            0,
        )
        .expect("zero max_rows")
        .is_empty());

    let purged = AgentSessionMaintenanceRepository::new(&conn)
        .purge_expired_soft_deleted_sessions_capped(
            NOW_MS,
            SOFT_DELETE_GC_TTL_MS,
            SOFT_DELETE_GC_BATCH_SIZE,
            SOFT_DELETE_GC_STARTUP_MAX_ROWS,
        )
        .expect("purge capped");
    assert_eq!(purged.len(), SOFT_DELETE_GC_STARTUP_MAX_ROWS);

    let remaining: i64 = conn
        .query_row("SELECT COUNT(*) FROM agent_sessions", [], |r| r.get(0))
        .expect("remaining");
    assert_eq!(remaining, 51);
    assert!(session_exists(&conn, sentinel_id));
}

#[test]
fn purge_handles_sole_lease_cleaned_status_parent_child_and_project_scoped_sentinels() {
    let conn = open_db();
    insert_project(&conn, 1, None);
    insert_project(&conn, 2, None);
    seed_expired(
        &conn,
        1,
        1,
        None,
        1,
        "worktree",
        Some(EXPIRED_MS),
        EXPIRED_MS,
    );
    seed_expired(
        &conn,
        2,
        1,
        None,
        2,
        "worktree",
        Some(EXPIRED_MS),
        EXPIRED_MS,
    );
    conn.execute(
        "UPDATE agent_sessions SET parent_session_id = 1 WHERE id = 2",
        [],
    )
    .expect("set parent");
    seed_expired(
        &conn,
        3,
        1,
        None,
        3,
        "current_branch",
        Some(EXPIRED_MS),
        EXPIRED_MS,
    );
    seed_expired(
        &conn,
        4,
        2,
        None,
        1,
        "current_branch",
        Some(EXPIRED_MS),
        EXPIRED_MS,
    );
    attach_worktree_lease(&conn, 1, "/tmp/wt-sole", 1);
    attach_worktree_lease(&conn, 1, "/tmp/wt-cleaned", 2);
    conn.execute(
        "UPDATE managed_worktrees SET status = 'cleaned', cleaned_at = 123 WHERE workspace_path = '/tmp/wt-cleaned'",
        [],
    )
    .expect("mark cleaned");

    let purged = AgentSessionMaintenanceRepository::new(&conn)
        .purge_expired_soft_deleted_sessions_batch(NOW_MS, SOFT_DELETE_GC_TTL_MS, 100)
        .expect("purge");
    let mut ids: Vec<i64> = purged.iter().map(|t| t.session_id).collect();
    ids.sort_unstable();
    assert_eq!(ids, vec![1, 2]);
    assert!(session_exists(&conn, 3));
    assert!(session_exists(&conn, 4));

    let wt_repo = WorktreeRefcountRepository::new(&conn);
    let sole = wt_repo
        .find_by_workspace_path("/tmp/wt-sole")
        .expect("sole")
        .expect("some");
    assert_eq!(sole.ref_count, 0);
    assert_eq!(sole.status, ManagedWorktreeStatus::Released);
    let cleaned = wt_repo
        .find_by_workspace_path("/tmp/wt-cleaned")
        .expect("cleaned")
        .expect("some");
    assert_eq!(cleaned.ref_count, 0);
    assert_eq!(cleaned.status, ManagedWorktreeStatus::Cleaned);
}
