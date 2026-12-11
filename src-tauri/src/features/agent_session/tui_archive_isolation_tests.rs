use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use chrono::DateTime;
use rusqlite::{params, Connection};
use serde_json::json;
use tempfile::{tempdir, TempDir};

use super::antigravity_session_id_capture;
use super::grok_session_id_capture;
use super::grok_tui_archive::encode_grok_session_cwd;
use super::opencode_session_id_capture;
use super::tui_provider_session_capture::{
    prepare_tui_archive_source_with_backfill, resolve_backfill_store_target,
};
use super::tui_start_tests::{create_git_repo, open_db, seed_project_issue_profile};
use crate::agent::test_support::pty_test_lock;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::Database;
use crate::types::agent_profile::AgentType;

const STARTED_MS: i64 = 1_776_420_000_000;

struct EnvVarGuard {
    key: &'static str,
    prev: Option<OsString>,
}

impl EnvVarGuard {
    fn new(key: &'static str, value: Option<&Path>) -> Self {
        let prev = std::env::var_os(key);
        match value {
            Some(val) => std::env::set_var(key, val),
            None => std::env::remove_var(key),
        }
        Self { key, prev }
    }
}

impl Drop for EnvVarGuard {
    fn drop(&mut self) {
        match self.prev.take() {
            Some(prev) => std::env::set_var(self.key, prev),
            None => std::env::remove_var(self.key),
        }
    }
}

struct IsolationFixture {
    _temp: TempDir,
    fake_home: PathBuf,
    repo_dir: PathBuf,
    db: Database,
}

impl IsolationFixture {
    fn new() -> Self {
        let temp = tempdir().expect("temp dir");
        let root = fs::canonicalize(temp.path()).expect("canonical root");
        let fake_home = root.join("fake-home");
        let custom_data_dir = root.join("custom-data");
        let repo_dir = root.join("repo");
        fs::create_dir_all(&fake_home).expect("fake home");
        fs::create_dir_all(&custom_data_dir).expect("custom data dir");
        create_git_repo(&repo_dir);

        let db = open_db(&custom_data_dir);
        seed_project_issue_profile(&db.connection, &repo_dir.to_string_lossy(), "grok", "tui");

        write_grok_store(&fake_home.join(".grok/sessions"), &repo_dir, "host-grok-id");
        write_opencode_store(
            &fake_home.join(".local/share/opencode/opencode.db"),
            &repo_dir,
            "host-opencode-id",
        );
        write_antigravity_store(
            &fake_home.join(".gemini/antigravity-cli/conversation_summaries.db"),
            &repo_dir,
            "host-antigravity-id",
        );

        Self {
            _temp: temp,
            fake_home,
            repo_dir,
            db,
        }
    }

    fn seed_tui_session(&self, session_id: i64) {
        self.db
            .connection
            .execute(
                "INSERT INTO agent_sessions (
                   id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
                   status, attention, working_dir, command_snapshot, prompt_snapshot,
                   workspace_mode, worktree_owner, log_path, last_active_at, started_at, closed_at,
                   is_turn_running, display_mode, del
                 ) VALUES (
                   ?1, 1, ?1, NULL, 'Isolation test', 101, NULL,
                   'stopped', 'none', ?2, 'grok', '',
                   'current_branch', 'external', 'runtime.log', 100, ?3, 555,
                   0, 'tui', 0
                 )",
                params![
                    session_id,
                    self.repo_dir.to_string_lossy().as_ref(),
                    STARTED_MS
                ],
            )
            .expect("seed tui session");
    }

    fn verify_fake_home_stores_match(&self) {
        let cwd = self.repo_dir.to_string_lossy();
        let grok_root = self.fake_home.join(".grok/sessions");
        let oc_db = self.fake_home.join(".local/share/opencode/opencode.db");
        let ag_db = self
            .fake_home
            .join(".gemini/antigravity-cli/conversation_summaries.db");
        assert_eq!(
            grok_session_id_capture::resolve_once(&grok_root, &cwd, STARTED_MS).as_deref(),
            Some("host-grok-id")
        );
        assert_eq!(
            opencode_session_id_capture::resolve_once(&oc_db, &cwd, STARTED_MS).as_deref(),
            Some("host-opencode-id")
        );
        assert_eq!(
            antigravity_session_id_capture::resolve_once(&ag_db, &cwd, STARTED_MS).as_deref(),
            Some("host-antigravity-id")
        );
    }

    fn assert_isolated(&self, base_id: i64, user_home: Option<&Path>) {
        let repo = AgentSessionRepository::new(&self.db.connection);
        for (offset, agent_type) in [AgentType::Grok, AgentType::OpenCode, AgentType::Antigravity]
            .into_iter()
            .enumerate()
        {
            let session_id = base_id + offset as i64;
            self.seed_tui_session(session_id);
            let session = repo.find_by_id(session_id).expect("find").expect("exists");
            let source = prepare_tui_archive_source_with_backfill(
                &repo,
                &session,
                Some(agent_type.clone()),
                None,
                user_home,
                None,
            );
            let log_source = source.as_log_source();
            assert_eq!(log_source.provider_session_id, None, "{agent_type:?}");
            assert_eq!(log_source.grok_sessions_root, None, "{agent_type:?}");
            assert_eq!(log_source.opencode_db_path, None, "{agent_type:?}");
            assert_eq!(log_source.antigravity_cli_root, None, "{agent_type:?}");

            let persisted = repo.find_by_id(session_id).expect("find").expect("exists");
            assert_eq!(persisted.provider_session_id, None, "{agent_type:?}");
        }
    }
}

fn write_grok_store(sessions_root: &Path, cwd: &Path, session_id: &str) {
    let dir = sessions_root
        .join(encode_grok_session_cwd(&cwd.to_string_lossy()))
        .join(session_id);
    fs::create_dir_all(&dir).expect("create grok dir");
    let created_at = DateTime::from_timestamp_millis(STARTED_MS + 500)
        .expect("ts")
        .to_rfc3339();
    fs::write(
        dir.join("summary.json"),
        json!({ "info": { "id": session_id, "cwd": cwd.to_string_lossy().as_ref() }, "created_at": created_at }).to_string(),
    )
    .expect("write grok summary");
}

fn write_opencode_store(db_path: &Path, cwd: &Path, session_id: &str) {
    fs::create_dir_all(db_path.parent().expect("oc parent")).expect("create opencode dir");
    let conn = Connection::open(db_path).expect("open opencode db");
    conn.execute_batch("CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, time_created INTEGER);")
        .expect("create opencode table");
    conn.execute(
        "INSERT INTO session (id, parent_id, directory, time_created) VALUES (?1, NULL, ?2, ?3)",
        params![session_id, cwd.to_string_lossy().as_ref(), STARTED_MS + 500],
    )
    .expect("insert opencode session");
}

fn write_antigravity_store(db_path: &Path, cwd: &Path, session_id: &str) {
    fs::create_dir_all(db_path.parent().expect("ag parent")).expect("create ag dir");
    let conn = Connection::open(db_path).expect("open ag db");
    conn.execute_batch("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, summary TEXT NOT NULL, workspace_uris TEXT NOT NULL, last_modified_time TEXT NOT NULL);")
        .expect("create ag table");
    let uris = serde_json::to_string(&[format!("file://{}", cwd.display())]).expect("uris");
    let modified = DateTime::from_timestamp_millis(STARTED_MS + 500)
        .expect("ts")
        .to_rfc3339();
    conn.execute(
        "INSERT INTO conversation_summaries VALUES (?1, 'summary', ?2, ?3)",
        params![session_id, uris, modified],
    )
    .expect("insert ag summary");
}

#[test]
fn prepare_tui_archive_source_with_backfill_does_not_leak_host_home_when_user_home_is_none() {
    let _pty_guard = pty_test_lock();
    let fixture = IsolationFixture::new();
    let _home = EnvVarGuard::new("HOME", Some(&fixture.fake_home));
    let _xdg = EnvVarGuard::new("XDG_DATA_HOME", None);
    fixture.verify_fake_home_stores_match();
    fixture.assert_isolated(101, None);
}

#[test]
fn prepare_tui_archive_source_with_backfill_filters_empty_user_home_path() {
    let _pty_guard = pty_test_lock();
    assert_eq!(Path::new(".redwhisk").parent(), Some(Path::new("")));

    let fixture = IsolationFixture::new();
    let _home = EnvVarGuard::new("HOME", Some(&fixture.fake_home));
    let _xdg = EnvVarGuard::new(
        "XDG_DATA_HOME",
        Some(&fixture.fake_home.join(".local/share")),
    );
    fixture.verify_fake_home_stores_match();

    for agent_type in [AgentType::Grok, AgentType::OpenCode, AgentType::Antigravity] {
        assert!(
            resolve_backfill_store_target(Some(Path::new("")), &agent_type, "tui", None).is_none(),
            "empty user_home must not resolve store target for {agent_type:?}"
        );
    }
    fixture.assert_isolated(201, Some(Path::new("")));
}

#[test]
fn prepare_tui_archive_source_with_backfill_respects_grok_override_when_user_home_is_none() {
    let _pty_guard = pty_test_lock();
    let fixture = IsolationFixture::new();
    let _home = EnvVarGuard::new("HOME", Some(&fixture.fake_home));
    let _xdg = EnvVarGuard::new("XDG_DATA_HOME", None);

    let custom_root = fixture.fake_home.join("custom-grok-sessions");
    write_grok_store(&custom_root, &fixture.repo_dir, "override-grok-id");

    let repo = AgentSessionRepository::new(&fixture.db.connection);
    fixture.seed_tui_session(301);
    let session = repo.find_by_id(301).expect("find").expect("exists");
    let source = prepare_tui_archive_source_with_backfill(
        &repo,
        &session,
        Some(AgentType::Grok),
        None,
        None,
        Some(custom_root.clone()),
    );
    let log_source = source.as_log_source();
    assert_eq!(log_source.provider_session_id, Some("override-grok-id"));
    assert_eq!(log_source.grok_sessions_root, Some(custom_root.as_path()));

    let persisted = repo.find_by_id(301).expect("find").expect("exists");
    assert_eq!(
        persisted.provider_session_id.as_deref(),
        Some("override-grok-id")
    );
}
