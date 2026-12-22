//! Antigravity TUI Issue 完成归档端到端集成测试（AC-08）。

use std::fs;
use std::path::Path;
use std::process::Command;

use rusqlite::{params, Connection};
use serde_json::json;
use tempfile::tempdir;

use super::service::IssueService;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::db::issue_repository::IssueRepository;
use crate::db::migrations::MigrationRunner;
use crate::db::project_repository::ProjectRepository;
use crate::features::agent_session::build_issue_archive_log_path;
use crate::types::issue_completion::{CompleteIssueFlowAction, CompleteIssueFlowInput};

const STARTED_MS: i64 = 1_776_420_000_000;

fn setup_antigravity_completion_db(
    data_dir: &Path,
    repo_dir: &Path,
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
               101, 'Antigravity', 'antigravity', 'agy', 'project', 1, 'full-auto', 1,
               '', '', 0, 'tui'
             )",
            [],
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
               'stopped', 'none', ?2, 'agy', '', 'tui',
               'current_branch', NULL, NULL, NULL,
               NULL, 'external', ?3,
               1, 2, ?4, 2, 0
             )",
            params![
                provider_session_id,
                repo_dir.to_string_lossy().to_string(),
                runtime_log_path.to_string_lossy().to_string(),
                STARTED_MS,
            ],
        )
        .expect("insert session");
    connection
}

fn create_git_repo(repo_dir: &Path) {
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

fn complete_input() -> CompleteIssueFlowInput {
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

fn write_transcript_full(home_dir: &Path, session_id: &str, lines: &[serde_json::Value]) {
    let path = home_dir
        .join(".gemini/antigravity-cli/brain")
        .join(session_id)
        .join(".system_generated/logs/transcript_full.jsonl");
    fs::create_dir_all(path.parent().expect("transcript parent")).expect("create transcript dir");
    let body = lines
        .iter()
        .map(|item| item.to_string())
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(path, format!("{body}\n")).expect("write transcript_full");
}

fn write_noisy_pty_runtime(path: &Path) {
    fs::write(
        path,
        "› PTY_NOISE_PROMPT\r\n• PTY_NOISE_TAIL\r\n? for shortcuts\r\n? for shortcutsaccept-edits\r\n",
    )
    .expect("write noisy runtime log");
}

fn query_session_log_and_latest(connection: &Connection) -> (String, Option<String>) {
    connection
        .query_row(
            "SELECT log_path, latest_output FROM agent_sessions WHERE id = 30",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("query session archive columns")
}

#[test]
fn complete_issue_flow_archives_antigravity_tui_from_transcript_not_pty() {
    let temp_dir = tempdir().expect("create temp dir");
    let home_dir = fs::canonicalize(temp_dir.path()).expect("canonical temp dir");
    let repo_dir = home_dir.join("repo");
    let data_dir = home_dir.join(".redwhisk");
    create_git_repo(&repo_dir);
    fs::create_dir_all(&data_dir).expect("create data dir");

    let runtime_log = data_dir.join("runtime.log");
    write_noisy_pty_runtime(&runtime_log);
    let provider_session_id = "ag-e2e-1111-2222-3333-444444444444";
    let connection = setup_antigravity_completion_db(
        &data_dir,
        &repo_dir,
        Some(provider_session_id),
        &runtime_log,
    );

    write_transcript_full(
        &home_dir,
        provider_session_id,
        &[
            json!({
                "type": "USER_INPUT",
                "source": "USER_EXPLICIT",
                "content": "<ADDITIONAL_METADATA>drop-meta</ADDITIONAL_METADATA>\n<USER_REQUEST>\nLine one\n\nLine two\n</USER_REQUEST>"
            }),
            json!({
                "type": "PLANNER_RESPONSE",
                "source": "MODEL",
                "thinking": "SECRET_THOUGHT",
                "content": "Editing files now",
                "tool_calls": [{"name": "edit_file"}]
            }),
            json!({
                "type": "TOOL_RESULT",
                "content": "SECRET_TOOL_OUTPUT"
            }),
            json!({
                "type": "PLANNER_RESPONSE",
                "source": "MODEL",
                "content": "Round one conclusion\n\nExtra details"
            }),
            json!({
                "type": "PLANNER_RESPONSE",
                "source": "MODEL",
                "content": "   "
            }),
            json!({
                "type": "USER_INPUT",
                "source": "USER_EXPLICIT",
                "content": "<USER_REQUEST>\nVerify tests\n</USER_REQUEST>"
            }),
            json!({
                "type": "PLANNER_RESPONSE",
                "source": "MODEL",
                "content": "<issue-comment>Regression tests added</issue-comment>"
            }),
        ],
    );

    let service = IssueService::new(
        IssueRepository::new(&connection),
        ProjectRepository::new(&connection),
    );
    let result = service
        .complete_issue_flow(
            complete_input(),
            &data_dir,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("complete antigravity issue");

    assert_eq!(result.action, CompleteIssueFlowAction::Completed);
    let expected_archive =
        build_issue_archive_log_path(&data_dir, 1, 4, 7).expect("expected archive path");
    let (archived_log_path, latest_output) = query_session_log_and_latest(&connection);
    assert_eq!(archived_log_path, expected_archive);
    assert_eq!(latest_output.as_deref(), Some("Regression tests added"));

    let content = fs::read_to_string(&archived_log_path).expect("read archive");
    assert_eq!(
        content,
        "› Line one\n›\n› Line two\n\nRound one conclusion\n\nExtra details\n\n› Verify tests\n\nRegression tests added\n"
    );
    for forbidden in [
        "? for shortcuts",
        "PTY_NOISE",
        "Editing files now",
        "SECRET_THOUGHT",
        "SECRET_TOOL_OUTPUT",
        "ADDITIONAL_METADATA",
        "<issue-comment>",
    ] {
        assert!(
            !content.contains(forbidden),
            "{forbidden} leaked: {content:?}"
        );
    }
}

#[test]
fn complete_issue_flow_resolves_missing_antigravity_provider_session_id_via_summaries_db() {
    let temp_dir = tempdir().expect("create temp dir");
    let home_dir = fs::canonicalize(temp_dir.path()).expect("canonical temp dir");
    let repo_dir = home_dir.join("repo");
    let data_dir = home_dir.join(".redwhisk");
    create_git_repo(&repo_dir);
    fs::create_dir_all(&data_dir).expect("create data dir");

    let runtime_log = data_dir.join("runtime.log");
    write_noisy_pty_runtime(&runtime_log);
    let connection = setup_antigravity_completion_db(&data_dir, &repo_dir, None, &runtime_log);

    let resolved_id = "ag-e2e-db-resolved";
    let stale_id = "ag-e2e-db-stale";
    let cli_root = home_dir.join(".gemini/antigravity-cli");
    fs::create_dir_all(&cli_root).expect("cli root");
    let summary_conn = Connection::open(cli_root.join("conversation_summaries.db")).expect("db");
    summary_conn
        .execute_batch(
            "CREATE TABLE conversation_summaries (
                conversation_id TEXT PRIMARY KEY,
                summary TEXT NOT NULL,
                workspace_uris TEXT NOT NULL,
                last_modified_time TEXT NOT NULL
            );",
        )
        .expect("create summaries table");
    let uris = serde_json::to_string(&[format!("file://{}", repo_dir.display())]).expect("uris");
    summary_conn
        .execute(
            "INSERT INTO conversation_summaries VALUES (?1, 'stale', ?2, '2026-04-17 09:50:00+00:00')",
            params![stale_id, uris],
        )
        .expect("insert stale");
    summary_conn
        .execute(
            "INSERT INTO conversation_summaries VALUES (?1, 'resolved', ?2, '2026-04-17 10:00:05+00:00')",
            params![resolved_id, uris],
        )
        .expect("insert resolved");

    write_transcript_full(
        &home_dir,
        stale_id,
        &[
            json!({"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>Stale session prompt</USER_REQUEST>"}),
            json!({"type":"PLANNER_RESPONSE","source":"MODEL","content":"Stale conclusion"}),
        ],
    );
    write_transcript_full(
        &home_dir,
        resolved_id,
        &[
            json!({"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>Resolved session prompt</USER_REQUEST>"}),
            json!({"type":"PLANNER_RESPONSE","source":"MODEL","content":"Resolved archive ok"}),
        ],
    );

    let service = IssueService::new(
        IssueRepository::new(&connection),
        ProjectRepository::new(&connection),
    );
    let result = service
        .complete_issue_flow(
            complete_input(),
            &data_dir,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("complete antigravity issue via summaries db");

    assert_eq!(result.action, CompleteIssueFlowAction::Completed);
    let (archived_log_path, latest_output) = query_session_log_and_latest(&connection);
    assert_eq!(latest_output.as_deref(), Some("Resolved archive ok"));
    let content = fs::read_to_string(&archived_log_path).expect("read archive");
    assert_eq!(
        content,
        "› Resolved session prompt\n\nResolved archive ok\n"
    );
    assert!(!content.contains("? for shortcuts"), "{content:?}");
    assert!(!content.contains("Stale conclusion"), "{content:?}");
}

#[test]
fn complete_issue_flow_does_not_rewrite_landed_antigravity_archive() {
    let temp_dir = tempdir().expect("create temp dir");
    let home_dir = fs::canonicalize(temp_dir.path()).expect("canonical temp dir");
    let repo_dir = home_dir.join("repo");
    let data_dir = home_dir.join(".redwhisk");
    create_git_repo(&repo_dir);
    fs::create_dir_all(&data_dir).expect("create data dir");

    let runtime_log = data_dir.join("runtime.log");
    write_noisy_pty_runtime(&runtime_log);
    let provider_session_id = "ag-e2e-landed-1";
    let connection = setup_antigravity_completion_db(
        &data_dir,
        &repo_dir,
        Some(provider_session_id),
        &runtime_log,
    );
    write_transcript_full(
        &home_dir,
        provider_session_id,
        &[
            json!({"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>Initial request</USER_REQUEST>"}),
            json!({"type":"PLANNER_RESPONSE","source":"MODEL","content":"Initial conclusion"}),
        ],
    );

    let service = IssueService::new(
        IssueRepository::new(&connection),
        ProjectRepository::new(&connection),
    );
    let first = service
        .complete_issue_flow(
            complete_input(),
            &data_dir,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("first complete");
    assert_eq!(first.action, CompleteIssueFlowAction::Completed);

    let (archive_path, first_latest) = query_session_log_and_latest(&connection);
    assert_eq!(first_latest.as_deref(), Some("Initial conclusion"));
    let original_archive = fs::read_to_string(&archive_path).expect("read original archive");
    assert_eq!(
        original_archive,
        "› Initial request\n\nInitial conclusion\n"
    );

    // 模拟已落盘归档的会话再次进入完成流程（例如重新审核后再次完成），源码更新不得覆盖旧归档。
    write_transcript_full(
        &home_dir,
        provider_session_id,
        &[
            json!({"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>Rewritten request</USER_REQUEST>"}),
            json!({"type":"PLANNER_RESPONSE","source":"MODEL","content":"Must not overwrite"}),
        ],
    );
    connection
        .execute("UPDATE issues SET status = 'review' WHERE id = 16", [])
        .expect("reopen issue to review");

    let second = service
        .complete_issue_flow(
            complete_input(),
            &data_dir,
            &PtySessionManager::new(),
            &AgentSessionRegistry::new(),
        )
        .expect("second complete");
    assert_eq!(second.action, CompleteIssueFlowAction::Completed);

    let (second_log_path, second_latest) = query_session_log_and_latest(&connection);
    assert_eq!(second_log_path, archive_path);
    assert_eq!(second_latest.as_deref(), Some("Initial conclusion"));
    let after_archive = fs::read_to_string(&archive_path).expect("read archive after rerun");
    assert_eq!(after_archive, original_archive);
}
