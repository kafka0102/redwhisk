use rusqlite::{params, Connection};

use super::{RegisterWorktreeLeaseInput, WorktreeRefcountRepository};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_session::WorktreeOwner;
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

fn insert_worktree_session(
    connection: &Connection,
    id: i64,
    number: i64,
    issue_id: i64,
    workspace_path: &str,
    workspace_branch: &str,
    worktree_owner: &str,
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
                ?1, 1, ?2, 1, 'running', 'none',
                '/tmp/redwhisk', 'codex', '', 'worktree',
                'main', ?3, ?4, ?5,
                '/tmp/s.log', ?6, ?6, ?7, 0
             )",
            params![
                id,
                issue_id,
                workspace_branch,
                workspace_path,
                worktree_owner,
                started_at,
                number,
            ],
        )
        .expect("insert worktree session");
}

#[test]
fn register_acquire_release_and_mark_cleaned_enforce_idempotency_and_refcount_gate() {
    let mut connection = open_db_with_all_migrations();
    seed_project_issue_and_profile(&connection, 1, 10);
    let wt_path = "/tmp/wt/shared-10";
    insert_worktree_session(
        &connection,
        101,
        1,
        10,
        wt_path,
        "rw/issue-10",
        "redwhisk",
        100,
    );
    insert_worktree_session(
        &connection,
        102,
        2,
        10,
        wt_path,
        "rw/issue-10",
        "redwhisk",
        200,
    );

    let tx = connection.transaction().expect("begin tx");
    let wt1 = WorktreeRefcountRepository::register_and_acquire_in_transaction(
        &tx,
        RegisterWorktreeLeaseInput {
            project_id: 1,
            issue_id: Some(10),
            workspace_path: wt_path,
            workspace_branch: Some("rw/issue-10"),
            target_branch: Some("main"),
            worktree_owner: WorktreeOwner::Redwhisk,
            session_id: 101,
            now_ms: 1_000,
        },
    )
    .expect("register s101");
    assert_eq!(wt1.ref_count, 1);
    assert_eq!(wt1.status, ManagedWorktreeStatus::Active);

    // Idempotent acquire for same (worktree_id, session_id)
    let wt1_dup = WorktreeRefcountRepository::register_and_acquire_in_transaction(
        &tx,
        RegisterWorktreeLeaseInput {
            project_id: 1,
            issue_id: Some(10),
            workspace_path: wt_path,
            workspace_branch: Some("rw/issue-10"),
            target_branch: Some("main"),
            worktree_owner: WorktreeOwner::Redwhisk,
            session_id: 101,
            now_ms: 1_100,
        },
    )
    .expect("idempotent re-acquire s101");
    assert_eq!(wt1_dup.ref_count, 1);

    // Acquire second session by path
    let wt2 =
        WorktreeRefcountRepository::acquire_lease_by_path_in_transaction(&tx, wt_path, 102, 1_200)
            .expect("acquire s102")
            .expect("worktree exists");
    assert_eq!(wt2.ref_count, 2);
    assert_eq!(wt2.status, ManagedWorktreeStatus::Active);

    // mark_cleaned must refuse while ref_count > 0
    let cleaned_while_active =
        WorktreeRefcountRepository::mark_cleaned_by_workspace_path_in_transaction(
            &tx, wt_path, 1_300,
        )
        .expect("mark_cleaned check");
    assert!(
        !cleaned_while_active,
        "ref_count > 0 must block mark_cleaned"
    );

    // Release s101 -> ref_count == 1, status == Active
    let released_s1 =
        WorktreeRefcountRepository::release_lease_for_session_in_transaction(&tx, 101, 1_400)
            .expect("release s101");
    assert_eq!(released_s1.len(), 1);
    assert_eq!(released_s1[0].ref_count, 1);
    assert_eq!(released_s1[0].status, ManagedWorktreeStatus::Active);

    // Duplicate release s101 -> idempotent, ref_count stays 1
    let released_s1_dup =
        WorktreeRefcountRepository::release_lease_for_session_in_transaction(&tx, 101, 1_450)
            .expect("dup release s101");
    assert!(released_s1_dup.is_empty());

    tx.commit().expect("commit");

    let repo = WorktreeRefcountRepository::new(&connection);
    assert_eq!(
        repo.count_active_refs_by_workspace_path(wt_path).unwrap(),
        1
    );
    assert_eq!(
        repo.count_other_active_refs_by_workspace_path(wt_path, &[102])
            .unwrap(),
        0
    );
    assert_eq!(
        repo.count_other_active_refs_by_workspace_path(wt_path, &[101])
            .unwrap(),
        1
    );
    assert_eq!(repo.list_active_session_ids(wt2.id).unwrap(), vec![102]);

    // Release s102 -> ref_count == 0, status == Released
    let tx2 = connection.transaction().expect("begin tx2");
    let released_s2 =
        WorktreeRefcountRepository::release_leases_for_sessions_in_transaction(&tx2, &[102], 1_500)
            .expect("release s102");
    assert_eq!(released_s2.len(), 1);
    assert_eq!(released_s2[0].ref_count, 0);
    assert_eq!(released_s2[0].status, ManagedWorktreeStatus::Released);

    // Now mark_cleaned succeeds
    let cleaned_after_release =
        WorktreeRefcountRepository::mark_cleaned_by_workspace_path_in_transaction(
            &tx2, wt_path, 1_600,
        )
        .expect("mark_cleaned after release");
    assert!(cleaned_after_release);
    tx2.commit().expect("commit tx2");

    let repo = WorktreeRefcountRepository::new(&connection);
    let final_wt = repo
        .find_by_workspace_path(wt_path)
        .unwrap()
        .expect("wt still recorded");
    assert_eq!(final_wt.status, ManagedWorktreeStatus::Cleaned);
    assert_eq!(final_wt.cleaned_at, Some(1_600));
    assert!(
        repo.find_latest_reusable_by_issue_id(1, 10)
            .unwrap()
            .is_none(),
        "cleaned worktree must not be reusable"
    );
    assert_eq!(
        repo.find_latest_by_issue_id(1, 10)
            .unwrap()
            .expect("latest by issue")
            .workspace_path,
        wt_path
    );
}

#[test]
fn find_latest_reusable_excludes_external_and_acquire_missing_path_returns_none() {
    let mut connection = open_db_with_all_migrations();
    seed_project_issue_and_profile(&connection, 1, 10);
    let ext_path = "/tmp/wt/external-10";
    insert_worktree_session(
        &connection,
        101,
        1,
        10,
        ext_path,
        "ext/issue-10",
        "external",
        100,
    );

    let tx = connection.transaction().expect("begin tx");
    assert!(
        WorktreeRefcountRepository::acquire_lease_by_path_in_transaction(
            &tx,
            "/tmp/wt/missing",
            101,
            1_000,
        )
        .unwrap()
        .is_none()
    );
    WorktreeRefcountRepository::register_and_acquire_in_transaction(
        &tx,
        RegisterWorktreeLeaseInput {
            project_id: 1,
            issue_id: Some(10),
            workspace_path: ext_path,
            workspace_branch: Some("ext/issue-10"),
            target_branch: Some("main"),
            worktree_owner: WorktreeOwner::External,
            session_id: 101,
            now_ms: 1_000,
        },
    )
    .expect("register external wt");
    tx.commit().expect("commit");

    let repo = WorktreeRefcountRepository::new(&connection);
    assert!(repo
        .find_latest_reusable_by_issue_id(1, 10)
        .unwrap()
        .is_none());
    assert_eq!(
        repo.find_latest_by_issue_id(1, 10)
            .unwrap()
            .expect("latest by issue")
            .worktree_owner,
        WorktreeOwner::External
    );
}

fn seed_and_register(
    conn: &mut Connection,
    session_id: i64,
    number: i64,
    path: &str,
    owner: WorktreeOwner,
    now_ms: i64,
) {
    insert_worktree_session(
        conn,
        session_id,
        number,
        10,
        path,
        "rw/10",
        owner.as_str(),
        now_ms,
    );
    let tx = conn.transaction().expect("begin tx");
    WorktreeRefcountRepository::register_and_acquire_in_transaction(
        &tx,
        RegisterWorktreeLeaseInput {
            project_id: 1,
            issue_id: Some(10),
            workspace_path: path,
            workspace_branch: Some("rw/10"),
            target_branch: Some("main"),
            worktree_owner: owner,
            session_id,
            now_ms,
        },
    )
    .expect("register worktree lease");
    tx.commit().expect("commit tx");
}

#[test]
fn find_latest_reusable_returns_active_and_released_redwhisk_over_newer_external_and_cleaned() {
    let mut conn = open_db_with_all_migrations();
    seed_project_issue_and_profile(&conn, 1, 10);
    let reusable = "/tmp/wt/reusable-10";
    let cleaned = "/tmp/wt/cleaned-10";
    let external = "/tmp/wt/external-10";

    // 1. Active Redwhisk worktree -> returns Some(reusable)
    seed_and_register(&mut conn, 201, 1, reusable, WorktreeOwner::Redwhisk, 1_000);
    let active = WorktreeRefcountRepository::new(&conn)
        .find_latest_reusable_by_issue_id(1, 10)
        .unwrap()
        .expect("active redwhisk worktree must be reusable");
    assert_eq!(active.workspace_path, reusable);
    assert_eq!(active.worktree_owner, WorktreeOwner::Redwhisk);
    assert_eq!(active.status, ManagedWorktreeStatus::Active);
    assert_eq!(active.ref_count, 1);

    // 2. Released Redwhisk worktree (ref_count == 0) -> returns Some(reusable)
    let tx_rel = conn.transaction().expect("begin tx_rel");
    let released =
        WorktreeRefcountRepository::release_lease_for_session_in_transaction(&tx_rel, 201, 1_500)
            .expect("release s201");
    assert_eq!(released[0].ref_count, 0);
    assert_eq!(released[0].status, ManagedWorktreeStatus::Released);
    tx_rel.commit().expect("commit tx_rel");

    let released_wt = WorktreeRefcountRepository::new(&conn)
        .find_latest_reusable_by_issue_id(1, 10)
        .unwrap()
        .expect("released redwhisk worktree must be reusable");
    assert_eq!(released_wt.workspace_path, reusable);
    assert_eq!(released_wt.status, ManagedWorktreeStatus::Released);
    assert_eq!(released_wt.ref_count, 0);

    // 3. Newer Cleaned Redwhisk + newer Active External must not shadow older reusable Redwhisk
    seed_and_register(&mut conn, 202, 2, cleaned, WorktreeOwner::Redwhisk, 2_000);
    let tx_clean = conn.transaction().expect("begin tx_clean");
    WorktreeRefcountRepository::release_lease_for_session_in_transaction(&tx_clean, 202, 2_100)
        .expect("release s202");
    assert!(
        WorktreeRefcountRepository::mark_cleaned_by_workspace_path_in_transaction(
            &tx_clean, cleaned, 2_200,
        )
        .expect("mark cleaned")
    );
    tx_clean.commit().expect("commit tx_clean");
    seed_and_register(&mut conn, 203, 3, external, WorktreeOwner::External, 3_000);

    let repo = WorktreeRefcountRepository::new(&conn);
    assert_eq!(
        repo.find_latest_by_issue_id(1, 10)
            .unwrap()
            .unwrap()
            .workspace_path,
        external
    );
    let selected = repo
        .find_latest_reusable_by_issue_id(1, 10)
        .unwrap()
        .expect("older reusable redwhisk worktree must still be selected");
    assert_eq!(selected.workspace_path, reusable);
    assert_eq!(selected.worktree_owner, WorktreeOwner::Redwhisk);
    assert_eq!(selected.status, ManagedWorktreeStatus::Released);
}

#[test]
fn empty_slice_guards_and_blocked_mark_cleaned_preserve_active_state() {
    let mut conn = open_db_with_all_migrations();
    seed_project_issue_and_profile(&conn, 1, 10);
    let wt_path = "/tmp/wt/boundary-10";
    seed_and_register(&mut conn, 301, 1, wt_path, WorktreeOwner::Redwhisk, 1_000);
    insert_worktree_session(&conn, 302, 2, 10, wt_path, "rw/10", "redwhisk", 200);
    let tx_acq = conn.transaction().expect("begin tx_acq");
    WorktreeRefcountRepository::acquire_lease_by_path_in_transaction(&tx_acq, wt_path, 302, 1_100)
        .expect("acquire s302")
        .expect("wt exists");
    tx_acq.commit().expect("commit tx_acq");

    // Empty excluded_session_ids equals total active leases without SQL error
    let repo = WorktreeRefcountRepository::new(&conn);
    assert_eq!(
        repo.count_other_active_refs_by_workspace_path(wt_path, &[])
            .unwrap(),
        2
    );

    // Empty session_ids release returns empty Vec without modifying ref_count
    let tx_empty = conn.transaction().expect("begin tx_empty");
    let released_empty = WorktreeRefcountRepository::release_leases_for_sessions_in_transaction(
        &tx_empty,
        &[],
        1_200,
    )
    .expect("empty release must succeed");
    assert!(released_empty.is_empty());
    tx_empty.commit().expect("commit tx_empty");
    let after_empty = WorktreeRefcountRepository::new(&conn)
        .find_by_workspace_path(wt_path)
        .unwrap()
        .expect("wt exists");
    assert_eq!(after_empty.ref_count, 2);
    assert_eq!(after_empty.status, ManagedWorktreeStatus::Active);

    // Blocked mark_cleaned (ref_count > 0) returns false and leaves status Active
    let tx_clean = conn.transaction().expect("begin tx_clean");
    let cleaned = WorktreeRefcountRepository::mark_cleaned_by_workspace_path_in_transaction(
        &tx_clean, wt_path, 1_300,
    )
    .expect("mark_cleaned check");
    assert!(!cleaned);
    tx_clean.commit().expect("commit tx_clean");
    let after_clean = WorktreeRefcountRepository::new(&conn)
        .find_by_workspace_path(wt_path)
        .unwrap()
        .expect("wt exists");
    assert_eq!(after_clean.status, ManagedWorktreeStatus::Active);
    assert_ne!(after_clean.status, ManagedWorktreeStatus::Cleaned);
    assert_eq!(after_clean.cleaned_at, None);
    assert_eq!(after_clean.ref_count, 2);
}
