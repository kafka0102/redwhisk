use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use chrono::DateTime;
use rusqlite::{params, Connection};
use serde_json::json;
use tempfile::{tempdir, TempDir};

use super::standalone_complete_test_support::{default_complete_input, seed_standalone_session};
use super::tui_start_tests::{create_git_repo, open_db, seed_project_issue_profile, service};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::connection::Database;
use crate::types::agent_session::{WorkspaceMode, WorktreeOwner};
use crate::types::issue_completion::CompleteIssueFlowAction;

const STARTED_MS: i64 = 1_776_420_000_000;

struct XdgDataHomeGuard(Option<OsString>);

impl XdgDataHomeGuard {
    fn clear() -> Self {
        let prev = std::env::var_os("XDG_DATA_HOME");
        std::env::remove_var("XDG_DATA_HOME");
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

fn encode_grok_cwd(cwd: &Path) -> String {
    let mut encoded = String::new();
    for byte in cwd.to_string_lossy().as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(*byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn write_grok_session_store(
    sessions_root: &Path,
    cwd: &Path,
    session_id: &str,
    created_at_ms: i64,
    query: &str,
    answer: &str,
) {
    let dir = sessions_root.join(encode_grok_cwd(cwd)).join(session_id);
    fs::create_dir_all(&dir).expect("create grok session dir");
    let created_at = DateTime::from_timestamp_millis(created_at_ms)
        .expect("timestamp")
        .to_rfc3339();
    fs::write(
        dir.join("summary.json"),
        json!({
            "info": { "id": session_id, "cwd": cwd.to_string_lossy().as_ref() },
            "created_at": created_at,
        })
        .to_string(),
    )
    .expect("write summary");
    let user = json!({
        "type": "user",
        "prompt_index": 1,
        "content": format!("<user_query>\n{query}\n</user_query>"),
    });
    let assistant = json!({ "type": "assistant", "content": answer });
    fs::write(
        dir.join("chat_history.jsonl"),
        format!("{user}\n{assistant}\n"),
    )
    .expect("write chat history");
}

fn write_opencode_session_store(
    db_path: &Path,
    cwd: &Path,
    session_id: &str,
    time_created: i64,
    query: &str,
    answer: &str,
) {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent).expect("create opencode db parent");
    }
    let conn = Connection::open(db_path).expect("open opencode db");
    conn.execute_batch(
        "CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, time_created INTEGER);
         CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
         CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);",
    )
    .expect("create opencode schema");
    conn.execute(
        "INSERT INTO session (id, parent_id, directory, time_created) VALUES (?1, NULL, ?2, ?3)",
        params![session_id, cwd.to_string_lossy().as_ref(), time_created],
    )
    .expect("insert opencode session");
    conn.execute(
        "INSERT INTO message (id, session_id, time_created, data) VALUES ('msg_u1', ?1, 1, ?2)",
        params![session_id, json!({"role": "user"}).to_string()],
    )
    .expect("insert user msg");
    conn.execute(
        "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES ('prt_u1', 'msg_u1', ?1, 1, ?2)",
        params![session_id, json!({"type": "text", "text": query}).to_string()],
    )
    .expect("insert user part");
    conn.execute(
        "INSERT INTO message (id, session_id, time_created, data) VALUES ('msg_a1', ?1, 2, ?2)",
        params![session_id, json!({"role": "assistant"}).to_string()],
    )
    .expect("insert assistant msg");
    conn.execute(
        "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES ('prt_a1', 'msg_a1', ?1, 2, ?2)",
        params![session_id, json!({"type": "text", "text": answer}).to_string()],
    )
    .expect("insert assistant part");
}

struct StandaloneTestEnv {
    _temp: TempDir,
    home_dir: PathBuf,
    data_dir: PathBuf,
    repo_dir: PathBuf,
    db: Database,
}

fn setup_standalone_env(agent_type: &str, command: &str, display_mode: &str) -> StandaloneTestEnv {
    let temp = tempdir().expect("temp");
    let home_dir = fs::canonicalize(temp.path()).expect("canonical home");
    let data_dir = home_dir.join(".redwhisk");
    let repo_dir = home_dir.join("repo");
    fs::create_dir_all(&data_dir).expect("data dir");
    create_git_repo(&repo_dir);

    let db = open_db(&data_dir);
    seed_project_issue_profile(
        &db.connection,
        &repo_dir.to_string_lossy(),
        command,
        display_mode,
    );
    db.connection
        .execute(
            "UPDATE agent_profiles SET agent_type = ?1, name = ?1 WHERE id = 101",
            params![agent_type],
        )
        .expect("set profile agent_type");

    StandaloneTestEnv {
        _temp: temp,
        home_dir,
        data_dir,
        repo_dir,
        db,
    }
}

fn seed_session(
    env: &StandaloneTestEnv,
    session_id: i64,
    number: i64,
    display_mode: &str,
    provider_session_id: Option<&str>,
    runtime_log: &Path,
) {
    seed_standalone_session(
        &env.db.connection,
        session_id,
        number,
        None,
        "stopped",
        display_mode,
        WorkspaceMode::CurrentBranch,
        &env.repo_dir.to_string_lossy(),
        None,
        None,
        None,
        None,
        WorktreeOwner::External,
        &runtime_log.to_string_lossy(),
        Some(555),
        0,
    );
    env.db
        .connection
        .execute(
            "UPDATE agent_sessions SET provider_session_id = ?1, started_at = ?2 WHERE id = ?3",
            params![provider_session_id, STARTED_MS, session_id],
        )
        .expect("update session");
}

#[test]
fn complete_standalone_agent_session_backfills_missing_grok_provider_session_id_and_preserves_existing(
) {
    let _pty_guard = pty_test_lock();
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();

    for (case_idx, initial_id) in [(0_usize, None), (1, Some("   "))] {
        let env = setup_standalone_env("grok", "grok", "tui");
        let runtime_log = env.data_dir.join(format!("runtime-grok-{case_idx}.log"));
        fs::write(&runtime_log, "› PTY prompt\r\n• PTY grok noise\r\n").expect("runtime");
        seed_session(&env, 70, 7, "tui", initial_id, &runtime_log);

        let expected_id = format!("019d8b4d-0000-7000-8000-00000000000{case_idx}");
        write_grok_session_store(
            &env.home_dir.join(".grok/sessions"),
            &env.repo_dir,
            &expected_id,
            STARTED_MS + 500,
            "Standalone grok prompt",
            "Standalone grok native answer",
        );

        let res = service(&env.db.connection)
            .complete_standalone_agent_session(
                &env.data_dir,
                default_complete_input(70),
                &pty,
                &registry,
                None,
            )
            .expect("complete standalone grok");
        assert_eq!(res.action, CompleteIssueFlowAction::Completed);

        let updated = AgentSessionRepository::new(&env.db.connection)
            .find_by_id(70)
            .expect("query")
            .expect("exists");
        assert_eq!(
            updated.provider_session_id.as_deref(),
            Some(expected_id.as_str())
        );
        assert_eq!(
            updated.latest_output.as_deref(),
            Some("Standalone grok native answer")
        );
        let content = fs::read_to_string(&updated.log_path).expect("read archive");
        assert!(
            content.contains("› Standalone grok prompt\n\nStandalone grok native answer"),
            "{content:?}"
        );
        assert!(!content.contains("PTY grok noise"), "{content:?}");
    }

    // Existing non-empty provider_session_id must stay intact and not be overwritten by newer store entries.
    let env = setup_standalone_env("grok", "grok", "tui");
    let runtime_log = env.data_dir.join("runtime-grok-existing.log");
    fs::write(&runtime_log, "› PTY prompt\r\n• PTY grok noise\r\n").expect("runtime");
    let existing_id = "existing-standalone-grok-id";
    seed_session(&env, 72, 9, "tui", Some(existing_id), &runtime_log);

    let sessions_root = env.home_dir.join(".grok/sessions");
    write_grok_session_store(
        &sessions_root,
        &env.repo_dir,
        existing_id,
        STARTED_MS + 100,
        "Existing grok prompt",
        "Existing grok answer",
    );
    write_grok_session_store(
        &sessions_root,
        &env.repo_dir,
        "newer-standalone-grok-id",
        STARTED_MS + 2_000,
        "Newer grok prompt",
        "Newer grok answer",
    );

    service(&env.db.connection)
        .complete_standalone_agent_session(
            &env.data_dir,
            default_complete_input(72),
            &pty,
            &registry,
            None,
        )
        .expect("complete standalone existing grok");
    let updated = AgentSessionRepository::new(&env.db.connection)
        .find_by_id(72)
        .expect("query")
        .expect("exists");
    assert_eq!(updated.provider_session_id.as_deref(), Some(existing_id));
    assert_eq!(
        updated.latest_output.as_deref(),
        Some("Existing grok answer")
    );
    let content = fs::read_to_string(&updated.log_path).expect("read archive");
    assert!(content.contains("Existing grok answer"), "{content:?}");
    assert!(!content.contains("Newer grok answer"), "{content:?}");
}

#[test]
fn complete_standalone_agent_session_backfills_missing_opencode_provider_session_id_and_skips_json_mode(
) {
    let _pty_guard = pty_test_lock();
    let _xdg = XdgDataHomeGuard::clear();
    let pty = PtySessionManager::new();
    let registry = AgentSessionRegistry::new();

    let env = setup_standalone_env("opencode", "opencode", "tui");
    let runtime_log = env.data_dir.join("runtime-oc.log");
    fs::write(&runtime_log, "› PTY prompt\r\n• PTY opencode noise\r\n").expect("runtime");
    seed_session(&env, 73, 10, "tui", None, &runtime_log);

    write_opencode_session_store(
        &env.home_dir.join(".local/share/opencode/opencode.db"),
        &env.repo_dir,
        "ses_standalone_oc",
        STARTED_MS + 500,
        "Standalone opencode prompt",
        "Standalone opencode answer",
    );

    service(&env.db.connection)
        .complete_standalone_agent_session(
            &env.data_dir,
            default_complete_input(73),
            &pty,
            &registry,
            None,
        )
        .expect("complete standalone opencode");

    let updated = AgentSessionRepository::new(&env.db.connection)
        .find_by_id(73)
        .expect("query")
        .expect("exists");
    assert_eq!(
        updated.provider_session_id.as_deref(),
        Some("ses_standalone_oc")
    );
    assert_eq!(
        updated.latest_output.as_deref(),
        Some("Standalone opencode answer")
    );
    let content = fs::read_to_string(&updated.log_path).expect("read archive");
    assert!(
        content.contains("› Standalone opencode prompt\n\nStandalone opencode answer"),
        "{content:?}"
    );
    assert!(!content.contains("PTY opencode noise"), "{content:?}");

    // JSON mode OpenCode session with missing provider_session_id -> skips TUI backfill.
    let json_runtime = env.data_dir.join("runtime-oc-json.jsonl");
    let json_event = json!({
        "projectId": 1,
        "sessionId": 74,
        "seq": 1,
        "epoch": "epoch-test",
        "event": {
            "type": "timeline",
            "item": {
                "type": "assistant_message",
                "text": "JSON mode answer",
                "messageId": "a1",
                "subagentId": null,
            },
            "turnId": null,
            "seq": 1,
            "timestamp": 1,
        },
    })
    .to_string();
    fs::write(&json_runtime, format!("{json_event}\n")).expect("write json runtime");
    seed_session(&env, 74, 11, "json", None, &json_runtime);

    service(&env.db.connection)
        .complete_standalone_agent_session(
            &env.data_dir,
            default_complete_input(74),
            &pty,
            &registry,
            None,
        )
        .expect("complete standalone opencode json");
    let json_updated = AgentSessionRepository::new(&env.db.connection)
        .find_by_id(74)
        .expect("query")
        .expect("exists");
    assert_eq!(json_updated.provider_session_id, None);
    assert_eq!(
        json_updated.latest_output.as_deref(),
        Some("JSON mode answer")
    );
}

#[test]
fn prepare_tui_archive_source_with_backfill_normalizes_blank_and_preserves_without_agent_type() {
    let env = setup_standalone_env("grok", "grok", "tui");
    let runtime_log = env.data_dir.join("runtime-prep.log");
    fs::write(&runtime_log, "").expect("runtime");

    seed_session(&env, 75, 12, "tui", Some("kept-without-type"), &runtime_log);
    seed_session(&env, 76, 13, "tui", Some("   "), &runtime_log);

    let repo = AgentSessionRepository::new(&env.db.connection);
    let kept_session = repo.find_by_id(75).expect("find 75").expect("75");
    let blank_session = repo.find_by_id(76).expect("find 76").expect("76");

    let kept_source = super::prepare_tui_archive_source_with_backfill(
        &repo,
        &kept_session,
        None,
        None,
        Some(&env.home_dir),
        None,
    );
    assert_eq!(
        kept_source.as_log_source().provider_session_id,
        Some("kept-without-type")
    );

    let blank_without_type = super::prepare_tui_archive_source_with_backfill(
        &repo,
        &blank_session,
        None,
        None,
        Some(&env.home_dir),
        None,
    );
    assert_eq!(blank_without_type.as_log_source().provider_session_id, None);

    let blank_with_missing_store = super::prepare_tui_archive_source_with_backfill(
        &repo,
        &blank_session,
        Some(crate::types::agent_profile::AgentType::Grok),
        None,
        Some(&env.home_dir),
        Some(env.home_dir.join("missing-grok-root")),
    );
    assert_eq!(
        blank_with_missing_store.as_log_source().provider_session_id,
        None
    );
}
