use std::fs;
use std::path::Path;
use std::process::Command;

use chrono::DateTime;
use rusqlite::{params, Connection};
use serde_json::json;
use tempfile::tempdir;

use super::service::IssueService;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::types::issue_completion::{CompleteIssueFlowAction, CompleteIssueFlowInput};

pub(super) const STARTED_MS: i64 = 1_776_420_000_000;

pub(super) fn create_git_repo(repo_dir: &Path) {
    fs::create_dir_all(repo_dir).expect("create repo dir");
    git(repo_dir, &["init"]);
    git(repo_dir, &["config", "user.email", "redwhisk@example.test"]);
    git(repo_dir, &["config", "user.name", "RedWhisk Test"]);
    fs::write(repo_dir.join("base.txt"), "base\n").expect("write base file");
    git(repo_dir, &["add", "base.txt"]);
    git(repo_dir, &["commit", "-m", "initial"]);
}

fn git(repo_dir: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(args)
        .current_dir(repo_dir)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&output.stderr)
    );
}

pub(super) fn setup_issue_completion_db(
    data_dir: &Path,
    repo_dir: &Path,
    agent_type: &str,
    command: &str,
    display_mode: &str,
    provider_session_id: Option<&str>,
    runtime_log_path: &Path,
) -> Connection {
    let db_path = data_dir.join("redwhisk.db");
    let connection = Connection::open(db_path).expect("open on-disk database");
    MigrationRunner::default()
        .run(&connection)
        .expect("run migrations");
    connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (1, 'RedWhisk', ?1, 1, 1)",
            params![repo_dir.to_string_lossy().to_string()],
        )
        .expect("insert project");
    connection
        .execute(
            "INSERT INTO agent_profiles (
               id, name, agent_type, command, scope, project_id, mode, dangerous,
               default_skill, prompt_template, del, display_mode
             ) VALUES (
               101, ?1, ?2, ?3, 'project', 1, 'full-auto', 1,
               '', '', 0, ?4
             )",
            params![agent_type, agent_type, command, display_mode],
        )
        .expect("insert profile");
    connection
        .execute(
            "INSERT INTO issues (
               id, project_id, number, title, description, status, label_ids,
               created_at, updated_at, del
             ) VALUES (16, 1, 4, 'Issue 16', '', 'review', '[]', 1, 1, 0)",
            [],
        )
        .expect("insert issue");
    connection
        .execute(
            "INSERT INTO agent_sessions (
               id, project_id, number, issue_id, title, agent_profile_id, provider_session_id,
               status, attention, working_dir, command_snapshot, prompt_snapshot, display_mode,
               workspace_mode, target_branch, workspace_branch, workspace_path,
               origin_branch, worktree_owner, log_path,
               list_inserted_at, last_active_at, started_at, closed_at, del
             ) VALUES (
               30, 1, 7, 16, NULL, 101, ?1,
               'stopped', 'none', ?2, ?3, '', ?4,
               'current_branch', NULL, NULL, NULL,
               NULL, 'external', ?5,
               1, 2, ?6, 2, 0
             )",
            params![
                provider_session_id,
                repo_dir.to_string_lossy().to_string(),
                command,
                display_mode,
                runtime_log_path.to_string_lossy().to_string(),
                STARTED_MS,
            ],
        )
        .expect("insert session");
    connection
}

pub(super) fn complete_input() -> CompleteIssueFlowInput {
    CompleteIssueFlowInput {
        project_id: 1,
        issue_id: 16,
        ignore_dirty: None,
        dirty_decision: None,
        branch_name: None,
        actual_path: None,
        continue_after_commit: None,
        worktree_cleanup_decision: None,
        closeout_action: None,
        closeout_base: None,
        closeout_draft: None,
        remote_close_decision: None,
    }
}

pub(super) fn query_session_fields(
    connection: &Connection,
) -> (Option<String>, String, Option<String>) {
    connection
        .query_row(
            "SELECT provider_session_id, log_path, latest_output FROM agent_sessions WHERE id = 30",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .expect("query session fields")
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

#[test]
fn complete_issue_flow_backfills_missing_grok_provider_session_id_with_override_and_preserves_existing(
) {
    for (idx, initial_id) in [(0_usize, None), (1, Some("   "))] {
        let temp_dir = tempdir().expect("temp dir");
        let home_dir = fs::canonicalize(temp_dir.path()).expect("canonical home");
        let repo_dir = home_dir.join("repo");
        let data_dir = home_dir.join(".redwhisk");
        let custom_grok_root = home_dir.join("custom-grok-sessions");
        create_git_repo(&repo_dir);
        fs::create_dir_all(&data_dir).expect("data dir");

        let runtime_log = data_dir.join("runtime.log");
        fs::write(&runtime_log, "› PTY prompt\r\n• PTY grok noise\r\n").expect("runtime");
        let connection = setup_issue_completion_db(
            &data_dir,
            &repo_dir,
            "grok",
            "grok",
            "tui",
            initial_id,
            &runtime_log,
        );

        let expected_id = format!("019d8b4d-1000-7000-8000-00000000000{idx}");
        write_grok_session_store(
            &custom_grok_root,
            &repo_dir,
            &expected_id,
            STARTED_MS + 500,
            "Issue grok prompt",
            "Issue grok answer",
        );

        let service = IssueService::new(
            IssueRepository::new(&connection),
            ProjectRepository::new(&connection),
        )
        .with_grok_sessions_root(custom_grok_root);
        let result = service
            .complete_issue_flow(
                complete_input(),
                &data_dir,
                &PtySessionManager::new(),
                &AgentSessionRegistry::new(),
            )
            .expect("complete grok issue");
        assert_eq!(result.action, CompleteIssueFlowAction::Completed);

        let (persisted_id, archived_path, latest_output) = query_session_fields(&connection);
        assert_eq!(persisted_id.as_deref(), Some(expected_id.as_str()));
        assert_eq!(latest_output.as_deref(), Some("Issue grok answer"));
        let content = fs::read_to_string(&archived_path).expect("read archive");
        assert!(
            content.contains("› Issue grok prompt\n\nIssue grok answer"),
            "{content:?}"
        );
        assert!(!content.contains("PTY grok noise"), "{content:?}");
    }

    // Existing non-empty provider_session_id must be preserved and not overwritten.
    let temp_dir = tempdir().expect("temp dir");
    let home_dir = fs::canonicalize(temp_dir.path()).expect("canonical home");
    let repo_dir = home_dir.join("repo");
    let data_dir = home_dir.join(".redwhisk");
    let custom_grok_root = home_dir.join("custom-grok-sessions");
    create_git_repo(&repo_dir);
    fs::create_dir_all(&data_dir).expect("data dir");

    let runtime_log = data_dir.join("runtime.log");
    fs::write(&runtime_log, "› PTY prompt\r\n• PTY grok noise\r\n").expect("runtime");
    let existing_id = "existing-issue-grok-id";
    let connection = setup_issue_completion_db(
        &data_dir,
        &repo_dir,
        "grok",
        "grok",
        "tui",
        Some(existing_id),
        &runtime_log,
    );
    write_grok_session_store(
        &custom_grok_root,
        &repo_dir,
        existing_id,
        STARTED_MS + 100,
        "Existing issue prompt",
        "Existing issue answer",
    );
    write_grok_session_store(
        &custom_grok_root,
        &repo_dir,
        "newer-issue-grok-id",
        STARTED_MS + 2_000,
        "Newer issue prompt",
        "Newer issue answer",
    );

    let service = IssueService::new(
        IssueRepository::new(&connection),
        ProjectRepository::new(&connection),
    )
    .with_grok_sessions_root(custom_grok_root);
    service
        .complete_issue_flow(
            complete_input(),
            &data_dir,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("complete existing grok issue");
    let (persisted_id, archived_path, latest_output) = query_session_fields(&connection);
    assert_eq!(persisted_id.as_deref(), Some(existing_id));
    assert_eq!(latest_output.as_deref(), Some("Existing issue answer"));
    let content = fs::read_to_string(&archived_path).expect("read archive");
    assert!(content.contains("Existing issue answer"), "{content:?}");
    assert!(!content.contains("Newer issue answer"), "{content:?}");

    // Non-TUI ("json") session with missing provider_session_id skips TUI backfill.
    let json_temp = tempdir().expect("temp dir");
    let json_home = fs::canonicalize(json_temp.path()).expect("canonical home");
    let json_repo = json_home.join("repo");
    let json_data = json_home.join(".redwhisk");
    let json_grok_root = json_home.join("custom-grok-sessions");
    create_git_repo(&json_repo);
    fs::create_dir_all(&json_data).expect("data dir");
    write_grok_session_store(
        &json_grok_root,
        &json_repo,
        "grok-should-not-backfill-json",
        STARTED_MS + 500,
        "Should not backfill",
        "Should not backfill",
    );
    let json_runtime = json_data.join("runtime.jsonl");
    let json_line = json!({
        "projectId": 1,
        "sessionId": 30,
        "seq": 1,
        "epoch": "epoch-test",
        "event": {
            "type": "timeline",
            "item": {
                "type": "assistant_message",
                "text": "JSON issue answer",
                "messageId": "a1",
                "subagentId": null,
            },
            "turnId": null,
            "seq": 1,
            "timestamp": 1,
        },
    })
    .to_string();
    fs::write(&json_runtime, format!("{json_line}\n")).expect("write json runtime");
    let json_conn = setup_issue_completion_db(
        &json_data,
        &json_repo,
        "grok",
        "grok",
        "json",
        None,
        &json_runtime,
    );
    let json_service = IssueService::new(
        IssueRepository::new(&json_conn),
        ProjectRepository::new(&json_conn),
    )
    .with_grok_sessions_root(json_grok_root);
    json_service
        .complete_issue_flow(
            complete_input(),
            &json_data,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("complete json grok issue");
    let (json_persisted_id, _, json_latest) = query_session_fields(&json_conn);
    assert_eq!(json_persisted_id, None);
    assert_eq!(json_latest.as_deref(), Some("JSON issue answer"));
}
