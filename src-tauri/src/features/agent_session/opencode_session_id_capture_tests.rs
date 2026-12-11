use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::opencode_session_id_capture::{
    detect, resolve, resolve_db_path, resolve_once, session_directories_match, should_attempt,
};
use crate::agent::test_support::pty_test_lock;
use crate::types::agent_profile::AgentType;

const STARTED_MS: i64 = 1_776_420_000_000;

struct XdgDataHomeGuard(Option<OsString>);

impl XdgDataHomeGuard {
    fn set(value: Option<&Path>) -> Self {
        let prev = std::env::var_os("XDG_DATA_HOME");
        match value {
            Some(path) => std::env::set_var("XDG_DATA_HOME", path),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
        Self(prev)
    }

    fn set_str(value: &str) -> Self {
        let prev = std::env::var_os("XDG_DATA_HOME");
        std::env::set_var("XDG_DATA_HOME", value);
        Self(prev)
    }
}

impl Drop for XdgDataHomeGuard {
    fn drop(&mut self) {
        match self.0.take() {
            Some(prev) => std::env::set_var("XDG_DATA_HOME", prev),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
    }
}

fn create_opencode_db(db_path: &Path) -> Connection {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent).expect("create db dir");
    }
    let conn = Connection::open(db_path).expect("open opencode db");
    conn.execute_batch(
        "CREATE TABLE session (
            id TEXT PRIMARY KEY,
            parent_id TEXT,
            directory TEXT,
            time_created INTEGER
        );",
    )
    .expect("create session table");
    conn
}

fn insert_session(
    conn: &Connection,
    id: &str,
    parent_id: Option<&str>,
    directory: &str,
    time_created: i64,
) {
    conn.execute(
        "INSERT INTO session (id, parent_id, directory, time_created)
         VALUES (?1, ?2, ?3, ?4)",
        params![id, parent_id, directory, time_created],
    )
    .expect("insert session");
}

#[test]
fn should_attempt_accepts_only_opencode_tui() {
    assert!(should_attempt(&AgentType::OpenCode, "tui"));
    assert!(!should_attempt(&AgentType::OpenCode, "json"));
    assert!(!should_attempt(&AgentType::Claude, "tui"));
    assert!(!should_attempt(&AgentType::Codex, "tui"));
    assert!(!should_attempt(&AgentType::Grok, "tui"));
    assert!(!should_attempt(&AgentType::Antigravity, "tui"));
}

#[test]
fn resolve_db_path_respects_xdg_data_home_and_redwhisk_home_boundary() {
    let _pty_guard = pty_test_lock();
    let dir = tempdir().expect("tempdir");
    let data_dir = dir.path().join(".redwhisk");
    let non_redwhisk_data_dir = dir.path().join("custom-data");

    {
        let _xdg = XdgDataHomeGuard::set(None);
        assert_eq!(
            resolve_db_path(&data_dir),
            Some(dir.path().join(".local/share/opencode/opencode.db"))
        );
        let expected_fallback = std::env::var_os("HOME")
            .map(|home| PathBuf::from(home).join(".local/share/opencode/opencode.db"));
        assert_eq!(resolve_db_path(&non_redwhisk_data_dir), expected_fallback);
        assert_ne!(
            resolve_db_path(&non_redwhisk_data_dir),
            Some(dir.path().join(".local/share/opencode/opencode.db"))
        );
    }

    {
        let _xdg = XdgDataHomeGuard::set_str("");
        assert_eq!(
            resolve_db_path(&data_dir),
            Some(dir.path().join(".local/share/opencode/opencode.db"))
        );
    }

    {
        let xdg_root = dir.path().join("xdg-data");
        let _xdg = XdgDataHomeGuard::set(Some(&xdg_root));
        assert_eq!(
            resolve_db_path(&data_dir),
            Some(xdg_root.join("opencode/opencode.db"))
        );
    }
}

#[test]
fn resolve_once_handles_missing_corrupt_and_empty_db() {
    let dir = tempdir().expect("tempdir");
    let repo = dir.path().join("repo");
    fs::create_dir_all(&repo).expect("create repo");
    let cwd = repo.to_string_lossy().to_string();

    let missing = dir.path().join("missing/opencode.db");
    assert_eq!(resolve_once(&missing, &cwd, STARTED_MS), None);
    assert!(!missing.exists());

    let db_dir = dir.path().join("dir-not-file");
    fs::create_dir_all(&db_dir).expect("create dir");
    assert_eq!(resolve_once(&db_dir, &cwd, STARTED_MS), None);

    let corrupt = dir.path().join("corrupt.db");
    fs::write(&corrupt, "not a sqlite file").expect("write corrupt");
    assert_eq!(resolve_once(&corrupt, &cwd, STARTED_MS), None);

    let missing_table = dir.path().join("other-table.db");
    let other_conn = Connection::open(&missing_table).expect("open other db");
    other_conn
        .execute_batch("CREATE TABLE unrelated (id TEXT PRIMARY KEY);")
        .expect("create unrelated table");
    assert_eq!(resolve_once(&missing_table, &cwd, STARTED_MS), None);

    let empty = dir.path().join("empty.db");
    let _conn = create_opencode_db(&empty);
    assert_eq!(resolve_once(&empty, &cwd, STARTED_MS), None);
}

#[test]
fn resolve_once_filters_child_blank_stale_and_wrong_directory_sessions() {
    let dir = tempdir().expect("tempdir");
    let target = dir.path().join("repo-a");
    let other = dir.path().join("repo-b");
    fs::create_dir_all(&target).expect("target");
    fs::create_dir_all(&other).expect("other");
    let target_str = target.to_string_lossy().to_string();
    let other_str = other.to_string_lossy().to_string();

    let db = dir.path().join("opencode.db");
    let conn = create_opencode_db(&db);

    insert_session(
        &conn,
        "ses_child",
        Some("ses_parent"),
        &target_str,
        STARTED_MS + 5_000,
    );
    insert_session(&conn, "   ", None, &target_str, STARTED_MS + 5_000);
    insert_session(&conn, "ses_blank_dir", None, "   ", STARTED_MS + 5_000);
    insert_session(&conn, "ses_other_dir", None, &other_str, STARTED_MS + 5_000);
    insert_session(&conn, "ses_too_old", None, &target_str, STARTED_MS - 1_001);
    assert_eq!(resolve_once(&db, &target_str, STARTED_MS), None);

    insert_session(
        &conn,
        "ses_slack_exact",
        None,
        &target_str,
        STARTED_MS - 1_000,
    );
    conn.execute(
        "INSERT INTO session (id, parent_id, directory, time_created)
         VALUES (?1, NULL, NULL, ?2), (?3, NULL, ?4, NULL)",
        params![
            "ses_null_dir",
            STARTED_MS + 10_000,
            "ses_null_time",
            &target_str
        ],
    )
    .expect("insert null column rows");
    assert_eq!(
        resolve_once(&db, &target_str, STARTED_MS).as_deref(),
        Some("ses_slack_exact")
    );
    assert_eq!(resolve_once(&db, "   ", STARTED_MS), None);
}

#[test]
fn resolve_once_orders_by_time_created_desc_then_id_desc() {
    let dir = tempdir().expect("tempdir");
    let target = dir.path().join("repo");
    fs::create_dir_all(&target).expect("target");
    let target_str = target.to_string_lossy().to_string();

    let db = dir.path().join("opencode.db");
    let conn = create_opencode_db(&db);
    insert_session(&conn, "ses_z_older", None, &target_str, STARTED_MS + 100);
    insert_session(&conn, "ses_a_newer", None, &target_str, STARTED_MS + 200);
    assert_eq!(
        resolve_once(&db, &target_str, STARTED_MS).as_deref(),
        Some("ses_a_newer")
    );

    insert_session(&conn, "ses_z_tie", None, &target_str, STARTED_MS + 200);
    assert_eq!(
        resolve_once(&db, &target_str, STARTED_MS).as_deref(),
        Some("ses_z_tie")
    );
}

#[test]
fn resolve_once_and_directory_match_support_symlinks_trailing_slashes_and_nonexistent_literal() {
    let dir = tempdir().expect("tempdir");
    let real = dir.path().join("real-repo");
    let link = dir.path().join("link-repo");
    let other = dir.path().join("other-repo");
    fs::create_dir_all(&real).expect("real");
    fs::create_dir_all(&other).expect("other");
    symlink(&real, &link).expect("symlink");
    let canonical = fs::canonicalize(&real).expect("canonicalize");

    let db_canon = dir.path().join("canon.db");
    let conn_canon = create_opencode_db(&db_canon);
    insert_session(
        &conn_canon,
        "ses_canon_db",
        None,
        &format!("{}/", canonical.display()),
        STARTED_MS + 50,
    );
    assert_eq!(
        resolve_once(&db_canon, &link.to_string_lossy(), STARTED_MS).as_deref(),
        Some("ses_canon_db")
    );

    let db_link = dir.path().join("link.db");
    let conn_link = create_opencode_db(&db_link);
    insert_session(
        &conn_link,
        "ses_link_db",
        None,
        &link.to_string_lossy(),
        STARTED_MS + 60,
    );
    assert_eq!(
        resolve_once(&db_link, &format!("{}/", canonical.display()), STARTED_MS).as_deref(),
        Some("ses_link_db")
    );

    assert!(session_directories_match(
        "/nonexistent/worktree/repo/",
        "/nonexistent/worktree/repo"
    ));
    assert!(session_directories_match("/", "/"));
    assert!(!session_directories_match("/", "/tmp"));
    assert!(!session_directories_match("", "/nonexistent/worktree/repo"));
    assert!(!session_directories_match("/nonexistent/worktree/repo", ""));
    assert!(!session_directories_match("   ", "   "));
    assert!(!session_directories_match(
        &real.to_string_lossy(),
        &other.to_string_lossy()
    ));
    assert!(!session_directories_match(
        &real.to_string_lossy(),
        "/nonexistent/worktree/other"
    ));
    assert!(!session_directories_match(
        "/nonexistent/worktree/other",
        &real.to_string_lossy()
    ));
}

#[test]
fn detect_polls_delayed_insert_and_times_out_when_absent() {
    let dir = tempdir().expect("tempdir");
    let repo = dir.path().join("repo");
    fs::create_dir_all(&repo).expect("repo");
    let repo_str = repo.to_string_lossy().to_string();
    let db = dir.path().join("opencode.db");

    assert_eq!(detect(&db, &repo_str, STARTED_MS, 20, 10), None);
    assert_eq!(detect(&db, &repo_str, STARTED_MS, 0, 0), None);

    let db_writer = db.clone();
    let dir_writer = repo_str.clone();
    let handle = thread::spawn(move || {
        thread::sleep(Duration::from_millis(30));
        let conn = create_opencode_db(&db_writer);
        insert_session(&conn, "ses_delayed", None, &dir_writer, STARTED_MS + 10);
    });
    let found = detect(&db, &repo_str, STARTED_MS, 500, 15);
    handle.join().expect("join writer");
    assert_eq!(found.as_deref(), Some("ses_delayed"));

    assert_eq!(
        resolve(&db, &repo_str, STARTED_MS).as_deref(),
        Some("ses_delayed")
    );
}
