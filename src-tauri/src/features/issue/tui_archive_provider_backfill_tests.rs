use std::ffi::OsString;
use std::fs;

use rusqlite::{params, Connection};
use serde_json::json;
use tempfile::tempdir;

use super::service::IssueService;
use super::tui_archive_backfill_tests::{
    complete_input, create_git_repo, query_session_fields, setup_issue_completion_db, STARTED_MS,
};
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent::test_support::pty_test_lock;
use crate::db::issue_repository::IssueRepository;
use crate::db::project_repository::ProjectRepository;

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

#[test]
fn complete_issue_flow_backfills_missing_opencode_and_antigravity_provider_session_id() {
    let _pty_guard = pty_test_lock();
    let _xdg = XdgDataHomeGuard::clear();

    // OpenCode backfill in IssueService transaction.
    let oc_temp = tempdir().expect("temp dir");
    let oc_home = fs::canonicalize(oc_temp.path()).expect("canonical home");
    let oc_repo = oc_home.join("repo");
    let oc_data = oc_home.join(".redwhisk");
    create_git_repo(&oc_repo);
    fs::create_dir_all(&oc_data).expect("data dir");

    let oc_runtime = oc_data.join("runtime.log");
    fs::write(&oc_runtime, "› PTY prompt\r\n• PTY opencode noise\r\n").expect("runtime");
    let oc_conn = setup_issue_completion_db(
        &oc_data,
        &oc_repo,
        "opencode",
        "opencode",
        "tui",
        None,
        &oc_runtime,
    );
    let oc_db_path = oc_home.join(".local/share/opencode/opencode.db");
    fs::create_dir_all(oc_db_path.parent().expect("oc db dir")).expect("mkdir");
    let oc_db = Connection::open(&oc_db_path).expect("open oc db");
    oc_db
        .execute_batch(
            "CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, time_created INTEGER);
             CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
             CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);",
        )
        .expect("schema");
    oc_db
        .execute(
            "INSERT INTO session (id, parent_id, directory, time_created) VALUES (?1, NULL, ?2, ?3)",
            params!["ses_issue_oc", oc_repo.to_string_lossy().as_ref(), STARTED_MS + 500],
        )
        .expect("insert oc session");
    oc_db
        .execute(
            "INSERT INTO message (id, session_id, time_created, data) VALUES ('m1', 'ses_issue_oc', 1, ?1)",
            params![json!({"role": "user"}).to_string()],
        )
        .expect("msg u");
    oc_db
        .execute(
            "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES ('p1', 'm1', 'ses_issue_oc', 1, ?1)",
            params![json!({"type": "text", "text": "Issue opencode prompt"}).to_string()],
        )
        .expect("part u");
    oc_db
        .execute(
            "INSERT INTO message (id, session_id, time_created, data) VALUES ('m2', 'ses_issue_oc', 2, ?1)",
            params![json!({"role": "assistant"}).to_string()],
        )
        .expect("msg a");
    oc_db
        .execute(
            "INSERT INTO part (id, message_id, session_id, time_created, data) VALUES ('p2', 'm2', 'ses_issue_oc', 2, ?1)",
            params![json!({"type": "text", "text": "Issue opencode answer"}).to_string()],
        )
        .expect("part a");

    let oc_service = IssueService::new(
        IssueRepository::new(&oc_conn),
        ProjectRepository::new(&oc_conn),
    );
    oc_service
        .complete_issue_flow(
            complete_input(),
            &oc_data,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("complete opencode issue");
    let (oc_persisted_id, oc_archive_path, oc_latest) = query_session_fields(&oc_conn);
    assert_eq!(oc_persisted_id.as_deref(), Some("ses_issue_oc"));
    assert_eq!(oc_latest.as_deref(), Some("Issue opencode answer"));
    let oc_content = fs::read_to_string(&oc_archive_path).expect("read oc archive");
    assert!(
        oc_content.contains("› Issue opencode prompt\n\nIssue opencode answer"),
        "{oc_content:?}"
    );
    assert!(!oc_content.contains("PTY opencode noise"), "{oc_content:?}");

    // Antigravity backfill persists provider_session_id into agent_sessions inside transaction.
    let ag_temp = tempdir().expect("temp dir");
    let ag_home = fs::canonicalize(ag_temp.path()).expect("canonical home");
    let ag_repo = ag_home.join("repo");
    let ag_data = ag_home.join(".redwhisk");
    create_git_repo(&ag_repo);
    fs::create_dir_all(&ag_data).expect("data dir");

    let ag_runtime = ag_data.join("runtime.log");
    fs::write(&ag_runtime, "› PTY prompt\r\n• PTY agy noise\r\n").expect("runtime");
    let ag_conn = setup_issue_completion_db(
        &ag_data,
        &ag_repo,
        "antigravity",
        "agy",
        "tui",
        None,
        &ag_runtime,
    );
    let ag_cli = ag_home.join(".gemini/antigravity-cli");
    fs::create_dir_all(&ag_cli).expect("ag cli dir");
    let summary_db =
        Connection::open(ag_cli.join("conversation_summaries.db")).expect("summary db");
    summary_db
        .execute_batch(
            "CREATE TABLE conversation_summaries (
                conversation_id TEXT PRIMARY KEY,
                summary TEXT NOT NULL,
                workspace_uris TEXT NOT NULL,
                last_modified_time TEXT NOT NULL
            );",
        )
        .expect("create summaries");
    let uris = serde_json::to_string(&[format!("file://{}", ag_repo.display())]).expect("uris");
    summary_db
        .execute(
            "INSERT INTO conversation_summaries VALUES ('ag-issue-backfilled', 'summary', ?1, '2026-04-17 10:00:05+00:00')",
            params![uris],
        )
        .expect("insert summary");
    let transcript = ag_cli
        .join("brain")
        .join("ag-issue-backfilled")
        .join(".system_generated/logs/transcript_full.jsonl");
    fs::create_dir_all(transcript.parent().expect("transcript parent")).expect("mkdir");
    fs::write(
        &transcript,
        format!(
            "{}\n{}\n",
            json!({
                "type": "USER_INPUT",
                "source": "USER_EXPLICIT",
                "content": "<USER_REQUEST>\nIssue agy prompt\n</USER_REQUEST>",
            }),
            json!({
                "type": "PLANNER_RESPONSE",
                "source": "MODEL",
                "content": "Issue agy answer",
            })
        ),
    )
    .expect("write ag transcript");

    let ag_service = IssueService::new(
        IssueRepository::new(&ag_conn),
        ProjectRepository::new(&ag_conn),
    );
    ag_service
        .complete_issue_flow(
            complete_input(),
            &ag_data,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("complete agy issue");
    let (ag_persisted_id, ag_archive_path, ag_latest) = query_session_fields(&ag_conn);
    assert_eq!(ag_persisted_id.as_deref(), Some("ag-issue-backfilled"));
    assert_eq!(ag_latest.as_deref(), Some("Issue agy answer"));
    let ag_content = fs::read_to_string(&ag_archive_path).expect("read ag archive");
    assert!(
        ag_content.contains("› Issue agy prompt\n\nIssue agy answer"),
        "{ag_content:?}"
    );
}
