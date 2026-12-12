use rusqlite::{params, Connection};

use super::MULTI_SESSION_AND_WORKTREE_REFCOUNT_MIGRATION_VERSION;
use crate::db::migrations::MigrationRunner;
use crate::db::worktree_refcount_repository::WorktreeRefcountRepository;
use crate::types::agent_session_multi::ManagedWorktreeStatus;

fn open_db_with_all_migrations() -> Connection {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
}

fn seed_project_issue_and_profile(connection: &Connection, project_id: i64, issue_id: i64) {
    connection
        .execute(
            "INSERT OR IGNORE INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (?1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
            params![project_id],
        )
        .expect("insert project");
    connection
        .execute(
            "INSERT OR IGNORE INTO issues (id, project_id, number, title, description, status, created_at, updated_at, del)
             VALUES (?1, ?2, ?1, 'Issue', '', 'running', 1, 1, 0)",
            params![issue_id, project_id],
        )
        .expect("insert issue");
    connection
        .execute(
            "INSERT OR IGNORE INTO agent_profiles (id, name, agent_type, command, scope)
             VALUES (1, 'Codex', 'codex', 'codex', 'global')",
            [],
        )
        .expect("insert agent profile");
}

#[allow(clippy::too_many_arguments)]
fn insert_raw_session(
    connection: &Connection,
    id: i64,
    number: i64,
    project_id: i64,
    issue_id: Option<i64>,
    status: &str,
    workspace_mode: &str,
    workspace_path: Option<&str>,
    workspace_branch: Option<&str>,
    target_branch: Option<&str>,
    worktree_owner: &str,
    del: i64,
    started_at: i64,
) {
    connection
        .execute(
            "INSERT INTO agent_sessions (
                id, project_id, issue_id, agent_profile_id, status, attention,
                working_dir, command_snapshot, prompt_snapshot, workspace_mode,
                target_branch, workspace_branch, workspace_path, worktree_owner,
                log_path, last_active_at, started_at, number, del
             ) VALUES (
                ?1, ?2, ?3, 1, ?4, 'none',
                '/tmp/redwhisk', 'codex', '', ?5,
                ?6, ?7, ?8, ?9,
                '/tmp/s.log', ?10, ?10, ?11, ?12
             )",
            params![
                id,
                project_id,
                issue_id,
                status,
                workspace_mode,
                target_branch,
                workspace_branch,
                workspace_path,
                worktree_owner,
                started_at,
                number,
                del,
            ],
        )
        .expect("insert raw agent session");
}

#[test]
fn migration_0074_backfills_session_kinds_worktrees_and_enforces_checks() {
    let connection = Connection::open_in_memory().expect("open memory db");
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    MigrationRunner::runner_skipping(&[MULTI_SESSION_AND_WORKTREE_REFCOUNT_MIGRATION_VERSION])
        .run(&connection)
        .expect("run 0001..0073");

    seed_project_issue_and_profile(&connection, 1, 10);
    // standalone (issue_id IS NULL)
    insert_raw_session(
        &connection,
        101,
        1,
        1,
        None,
        "running",
        "current_branch",
        None,
        None,
        None,
        "external",
        0,
        100,
    );
    // issue worktree running + stopped + crashed (distinct issues before 0074 1:1 drop)
    seed_project_issue_and_profile(&connection, 1, 12);
    seed_project_issue_and_profile(&connection, 1, 13);
    insert_raw_session(
        &connection,
        102,
        2,
        1,
        Some(10),
        "running",
        "worktree",
        Some("/tmp/wt/issue-10"),
        Some("rw/issue-10"),
        Some("main"),
        "redwhisk",
        0,
        200,
    );
    insert_raw_session(
        &connection,
        105,
        5,
        1,
        Some(12),
        "stopped",
        "worktree",
        Some("/tmp/wt/issue-10"),
        Some("rw/issue-10"),
        Some("main"),
        "redwhisk",
        0,
        210,
    );
    insert_raw_session(
        &connection,
        106,
        6,
        1,
        Some(13),
        "crashed",
        "worktree",
        Some("/tmp/wt/issue-10"),
        Some("rw/issue-10"),
        Some("main"),
        "redwhisk",
        0,
        220,
    );
    // deleted issue worktree -> excluded from managed_worktrees
    insert_raw_session(
        &connection,
        103,
        3,
        1,
        Some(10),
        "closed",
        "worktree",
        Some("/tmp/wt/deleted"),
        Some("rw/deleted"),
        Some("main"),
        "redwhisk",
        1,
        300,
    );
    // closed (del=0) issue worktree -> managed_worktrees with ref_count = 0, status = 'released'
    seed_project_issue_and_profile(&connection, 1, 11);
    insert_raw_session(
        &connection,
        104,
        4,
        1,
        Some(11),
        "closed",
        "worktree",
        Some("/tmp/wt/issue-11"),
        Some("rw/issue-11"),
        Some("main"),
        "redwhisk",
        0,
        400,
    );

    let status = MigrationRunner::default()
        .run(&connection)
        .expect("apply 0074 migration");
    assert_eq!(
        status.applied_versions,
        vec![MULTI_SESSION_AND_WORKTREE_REFCOUNT_MIGRATION_VERSION.to_string()]
    );

    let standalone_kind: String = connection
        .query_row(
            "SELECT session_kind FROM agent_sessions WHERE id = 101",
            [],
            |r| r.get(0),
        )
        .expect("query standalone session_kind");
    assert_eq!(standalone_kind, "standalone");

    let issue_kind: String = connection
        .query_row(
            "SELECT session_kind FROM agent_sessions WHERE id = 102",
            [],
            |r| r.get(0),
        )
        .expect("query issue session_kind");
    assert_eq!(issue_kind, "single_execution");

    let repo = WorktreeRefcountRepository::new(&connection);
    let active_wt = repo
        .find_by_workspace_path("/tmp/wt/issue-10")
        .expect("query active wt")
        .expect("active wt exists");
    assert_eq!(active_wt.ref_count, 3);
    assert_eq!(active_wt.status, ManagedWorktreeStatus::Active);
    assert_eq!(
        repo.list_active_session_ids(active_wt.id).unwrap(),
        vec![102, 105, 106]
    );

    let released_wt = repo
        .find_by_workspace_path("/tmp/wt/issue-11")
        .expect("query released wt")
        .expect("released wt exists");
    assert_eq!(released_wt.ref_count, 0);
    assert_eq!(released_wt.status, ManagedWorktreeStatus::Released);
    assert!(repo
        .list_active_session_ids(released_wt.id)
        .unwrap()
        .is_empty());

    assert!(
        repo.find_by_workspace_path("/tmp/wt/deleted")
            .expect("query deleted wt")
            .is_none(),
        "del=1 session must not backfill managed_worktrees"
    );

    // CHECK: invalid session_kind must fail
    let bad_kind = connection.execute(
        "INSERT INTO agent_sessions (
            id, project_id, issue_id, agent_profile_id, status, attention,
            working_dir, command_snapshot, prompt_snapshot, workspace_mode,
            worktree_owner, log_path, last_active_at, started_at, number, del, session_kind
         ) VALUES (
            200, 1, 10, 1, 'running', 'none', '/tmp/redwhisk', 'codex', '', 'current_branch',
            'external', '/tmp/200.log', 1, 1, 200, 0, 'invalid_kind'
         )",
        [],
    );
    assert!(bad_kind.is_err(), "invalid session_kind must fail CHECK");

    // CHECK: negative ref_count must fail
    let bad_refcount = connection.execute(
        "UPDATE managed_worktrees SET ref_count = -1 WHERE id = ?1",
        params![active_wt.id],
    );
    assert!(bad_refcount.is_err(), "negative ref_count must fail CHECK");
}

#[test]
fn migration_0074_allows_multiple_non_deleted_sessions_per_issue() {
    let connection = open_db_with_all_migrations();
    seed_project_issue_and_profile(&connection, 1, 10);
    insert_raw_session(
        &connection,
        101,
        1,
        1,
        Some(10),
        "running",
        "current_branch",
        None,
        None,
        None,
        "external",
        0,
        100,
    );
    insert_raw_session(
        &connection,
        102,
        2,
        1,
        Some(10),
        "running",
        "current_branch",
        None,
        None,
        None,
        "external",
        0,
        200,
    );

    let count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM agent_sessions WHERE issue_id = 10 AND del = 0",
            [],
            |r| r.get(0),
        )
        .expect("count non-deleted sessions");
    assert_eq!(count, 2);
}
