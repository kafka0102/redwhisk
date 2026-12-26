use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};

use super::PtyTitleWriter;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::agent_session_standalone_repository::{
    AgentSessionStandaloneRepository, StandaloneSessionInsert,
};
use crate::db::connection::{mark_data_dir_initialized, reset_pool_stats_for_dir, DatabaseConfig};
use crate::db::migrations::MigrationRunner;
use crate::types::agent_session::{SessionTitleSource, WorkspaceMode, WorktreeOwner};

fn seed_db(data_dir: &std::path::Path) -> (Connection, i64, i64, i64) {
    let db = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&db.connection)
        .expect("migrate");
    db.connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', '/tmp/redwhisk', 1, 1)",
            [],
        )
        .expect("project");
    db.connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode, enabled
             ) VALUES (
               10, 'Codex', 'codex', 'codex', 'project', 1, 'full-access', 1,
               '', '', 0, 'tui', 1
             )",
            [],
        )
        .expect("profile");
    db.connection
        .execute(
            "INSERT INTO issues (
               id, project_id, number, title, description, status, created_at, updated_at, del
             ) VALUES (50, 1, 1, 'Issue 1', '', 'running', 1, 1, 0)",
            [],
        )
        .expect("issue");

    let mut conn = db.connection;
    let tx = conn.transaction().expect("tx");
    let standalone_unlocked =
        AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
            &tx,
            StandaloneSessionInsert {
                project_id: 1,
                title: None,
                title_source: SessionTitleSource::Placeholder,
                agent_profile_id: 10,
                working_dir: "/tmp/redwhisk",
                command_snapshot: "codex",
                prompt_snapshot: "",
                workspace_mode: &WorkspaceMode::CurrentBranch,
                target_branch: Some("main"),
                workspace_branch: Some("main"),
                workspace_path: Some("/tmp/redwhisk"),
                origin_branch: Some("main"),
                worktree_owner: WorktreeOwner::External,
                worktree_root_path: None,
                worktree_setup_command: None,
                log_path: "/tmp/s1.log",
                display_mode: "tui",
                startup_model: None,
                startup_model_display_name: None,
                started_at: 100,
            },
        )
        .expect("unlocked");
    let standalone_locked = AgentSessionStandaloneRepository::insert_standalone_v2_in_transaction(
        &tx,
        StandaloneSessionInsert {
            project_id: 1,
            title: Some("Locked By User"),
            title_source: SessionTitleSource::User,
            agent_profile_id: 10,
            working_dir: "/tmp/redwhisk",
            command_snapshot: "codex",
            prompt_snapshot: "",
            workspace_mode: &WorkspaceMode::CurrentBranch,
            target_branch: Some("main"),
            workspace_branch: Some("main"),
            workspace_path: Some("/tmp/redwhisk"),
            origin_branch: Some("main"),
            worktree_owner: WorktreeOwner::External,
            worktree_root_path: None,
            worktree_setup_command: None,
            log_path: "/tmp/s2.log",
            display_mode: "tui",
            startup_model: None,
            startup_model_display_name: None,
            started_at: 101,
        },
    )
    .expect("locked");
    tx.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, issue_id, title, title_source, agent_profile_id,
           status, attention, working_dir, command_snapshot, prompt_snapshot,
           log_path, last_active_at, started_at, del
         ) VALUES (
           999, 1, 99, 50, 'Linked Issue Title', 'auto', 10,
           'running', 'none', '/tmp/redwhisk', 'codex', '', '/tmp/s3.log', 102, 102, 0
         )",
        params![],
    )
    .expect("linked issue session");
    tx.commit().expect("commit");
    mark_data_dir_initialized(data_dir);
    reset_pool_stats_for_dir(data_dir);
    (conn, standalone_unlocked.id, standalone_locked.id, 999)
}

fn wait_until<F: Fn() -> bool>(timeout: Duration, predicate: F) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if predicate() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    predicate()
}

#[test]
fn debounce_coalesces_titles_and_respects_user_lock_and_issue_guard() {
    let temp = tempfile::tempdir().expect("tempdir");
    let (conn, unlocked_id, locked_id, issue_session_id) = seed_db(temp.path());
    let emitted: Arc<Mutex<Vec<(i64, i64)>>> = Arc::new(Mutex::new(Vec::new()));
    let emitted_clone = Arc::clone(&emitted);

    let writer = PtyTitleWriter::with_debounce(
        temp.path().to_path_buf(),
        Duration::from_millis(80),
        move |project_id, session_id| {
            emitted_clone
                .lock()
                .expect("lock emitted")
                .push((project_id, session_id));
        },
    );

    writer.record_title(1, unlocked_id, "First draft".to_string());
    writer.record_title(1, unlocked_id, "⠋ Working...".to_string());
    writer.record_title(1, unlocked_id, "✳ Final clean title".to_string());
    writer.record_title(1, locked_id, "Overwrite attempt".to_string());
    writer.record_title(1, issue_session_id, "Issue overwrite attempt".to_string());

    assert!(
        wait_until(Duration::from_secs(2), || {
            emitted.lock().expect("lock emitted").len() == 1
        }),
        "expected single debounced emit for unlocked standalone session"
    );
    std::thread::sleep(Duration::from_millis(150));

    assert_eq!(
        *emitted.lock().expect("lock emitted"),
        vec![(1, unlocked_id)]
    );
    let session_repo = AgentSessionRepository::new(&conn);
    let standalone_repo = AgentSessionStandaloneRepository::new(&conn);
    assert_eq!(
        session_repo
            .find_by_id(unlocked_id)
            .unwrap()
            .unwrap()
            .title
            .as_deref(),
        Some("Final clean title")
    );
    assert_eq!(
        standalone_repo
            .title_source_for_session(unlocked_id)
            .unwrap()
            .as_deref(),
        Some("auto")
    );
    assert_eq!(
        session_repo
            .find_by_id(locked_id)
            .unwrap()
            .unwrap()
            .title
            .as_deref(),
        Some("Locked By User")
    );
    assert_eq!(
        session_repo
            .find_by_id(issue_session_id)
            .unwrap()
            .unwrap()
            .title
            .as_deref(),
        Some("Linked Issue Title")
    );
}

#[test]
fn ignores_non_positive_ids_and_blank_titles_without_opening_db() {
    let temp = tempfile::tempdir().expect("tempdir");
    let missing_db_dir = temp.path().join("no-db");
    let emitted = Arc::new(Mutex::new(Vec::<(i64, i64)>::new()));
    let emitted_clone = Arc::clone(&emitted);
    let writer = PtyTitleWriter::with_debounce(
        missing_db_dir.clone(),
        Duration::from_millis(20),
        move |p, s| {
            emitted_clone.lock().expect("lock").push((p, s));
        },
    );

    writer.record_title(0, 1, "Valid Title".to_string());
    writer.record_title(1, 0, "Valid Title".to_string());
    writer.record_title(1, -5, "Valid Title".to_string());
    writer.record_title(1, 1, "⠋ Working".to_string());
    std::thread::sleep(Duration::from_millis(80));

    assert_eq!(writer.db_open_count(), 0);
    assert!(!missing_db_dir.exists());
    assert!(emitted.lock().expect("lock").is_empty());
}

#[test]
fn reuses_single_db_connection_and_reopens_on_failure() {
    let temp = tempfile::tempdir().expect("tempdir");
    let (conn, unlocked_id, _, _) = seed_db(temp.path());
    let emitted = Arc::new(Mutex::new(Vec::<(i64, i64)>::new()));
    let emitted_clone = Arc::clone(&emitted);
    let writer = PtyTitleWriter::with_debounce(
        temp.path().to_path_buf(),
        Duration::from_millis(25),
        move |p, s| {
            emitted_clone.lock().expect("lock").push((p, s));
        },
    );

    writer.record_title(1, unlocked_id, "First Title".to_string());
    assert!(wait_until(Duration::from_secs(2), || {
        emitted.lock().expect("lock").len() == 1
    }));
    assert_eq!(writer.db_open_count(), 1);

    writer.record_title(1, unlocked_id, "Second Title".to_string());
    assert!(wait_until(Duration::from_secs(2), || {
        emitted.lock().expect("lock").len() == 2
    }));
    assert_eq!(
        writer.db_open_count(),
        1,
        "repeated title writes must reuse single SQLite connection"
    );

    writer.invalidate_db_connection_for_test();
    writer.record_title(1, unlocked_id, "Recovered Title".to_string());
    assert!(wait_until(Duration::from_secs(2), || {
        emitted.lock().expect("lock").len() == 3
    }));
    assert_eq!(writer.db_open_count(), 2);

    let repo = AgentSessionRepository::new(&conn);
    assert_eq!(
        repo.find_by_id(unlocked_id)
            .unwrap()
            .unwrap()
            .title
            .as_deref(),
        Some("Recovered Title")
    );
}

#[test]
fn finish_session_flushes_pending_before_debounce_clears_dedup_and_ignores_non_positive() {
    let temp = tempfile::tempdir().expect("tempdir");
    let (conn, unlocked_id, _, _) = seed_db(temp.path());
    let emitted = Arc::new(Mutex::new(Vec::<(i64, i64)>::new()));
    let emitted_clone = Arc::clone(&emitted);
    let writer = PtyTitleWriter::with_debounce(
        temp.path().to_path_buf(),
        Duration::from_millis(800),
        move |p, s| {
            emitted_clone.lock().expect("lock").push((p, s));
        },
    );

    writer.finish_session(-1);
    writer.finish_session(0);
    assert_eq!(writer.finish_dispatch_count(), 0);

    writer.record_title(1, unlocked_id, "Exit Urgent Title".to_string());
    let started = Instant::now();
    writer.finish_session(unlocked_id);
    assert!(
        started.elapsed() < Duration::from_millis(400),
        "finish_session must flush pending title before 800ms debounce expires"
    );
    assert_eq!(writer.finish_dispatch_count(), 1);
    assert_eq!(emitted.lock().expect("lock").len(), 1);

    let repo = AgentSessionRepository::new(&conn);
    assert_eq!(
        repo.find_by_id(unlocked_id)
            .unwrap()
            .unwrap()
            .title
            .as_deref(),
        Some("Exit Urgent Title")
    );

    // last_submitted 已被清空：同标题再次提交并通过 finish_session 刷出时应能重新写库并触发 on_updated
    writer.record_title(1, unlocked_id, "Exit Urgent Title".to_string());
    writer.finish_session(unlocked_id);
    assert_eq!(emitted.lock().expect("lock").len(), 2);

    // 若上一次刚正常防抖写库（未调用 finish_session），紧接同标题在未到期时被 finish_session 刷出不应重复触发 on_updated，
    // 但 finish_session 之后再提交同标题仍可重新写库。
    let short_emitted = Arc::new(Mutex::new(Vec::<(i64, i64)>::new()));
    let short_emitted_clone = Arc::clone(&short_emitted);
    let short_writer = PtyTitleWriter::with_debounce(
        temp.path().to_path_buf(),
        Duration::from_millis(25),
        move |p, s| {
            short_emitted_clone.lock().expect("lock").push((p, s));
        },
    );
    short_writer.record_title(1, unlocked_id, "Stable Title".to_string());
    assert!(wait_until(Duration::from_secs(2), || {
        short_emitted.lock().expect("lock").len() == 1
    }));
    short_writer.record_title(1, unlocked_id, "Stable Title".to_string());
    short_writer.finish_session(unlocked_id);
    assert_eq!(short_emitted.lock().expect("lock").len(), 1);

    short_writer.record_title(1, unlocked_id, "Stable Title".to_string());
    short_writer.finish_session(unlocked_id);
    assert_eq!(short_emitted.lock().expect("lock").len(), 2);
}

#[test]
fn clone_keeps_worker_alive_until_last_clone_drops_and_flushes_pending() {
    let temp = tempfile::tempdir().expect("tempdir");
    let (conn, unlocked_id, _, _) = seed_db(temp.path());
    let writer_1 = PtyTitleWriter::with_debounce(
        temp.path().to_path_buf(),
        Duration::from_millis(800),
        |_, _| {},
    );
    let writer_2 = writer_1.clone();
    let exited_flag = writer_2.worker_exited_flag();

    drop(writer_1);
    std::thread::sleep(Duration::from_millis(40));
    assert!(!exited_flag.load(Ordering::SeqCst));

    writer_2.record_title(1, unlocked_id, "Flushed On Final Drop".to_string());
    drop(writer_2);

    assert!(exited_flag.load(Ordering::SeqCst));
    let repo = AgentSessionRepository::new(&conn);
    assert_eq!(
        repo.find_by_id(unlocked_id)
            .unwrap()
            .unwrap()
            .title
            .as_deref(),
        Some("Flushed On Final Drop")
    );
}
