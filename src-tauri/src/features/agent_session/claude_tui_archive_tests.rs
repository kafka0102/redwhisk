use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;

use serde_json::json;

use super::build_issue_session_archive;
use crate::features::agent_session::TuiSessionLogSource;
use crate::types::agent_profile::AgentType;

const CLAUDE_SESSION_ID: &str = "39acacac-0cea-4c69-b279-febfc3e046ac";

fn claude_source<'a>(
    provider_session_id: Option<&'a str>,
    session_cwd: Option<&'a Path>,
    claude_projects_root: Option<&'a Path>,
) -> TuiSessionLogSource<'a> {
    TuiSessionLogSource::new(Some(&AgentType::Claude), provider_session_id, None)
        .with_claude_projects(session_cwd, claude_projects_root)
}

fn claude_project_dir_name(cwd: &Path) -> String {
    let mut encoded = String::from("-");
    for ch in cwd.to_string_lossy().chars() {
        if ch.is_ascii_alphanumeric() {
            encoded.push(ch);
        } else {
            encoded.push('-');
        }
    }
    encoded
}

fn write_claude_transcript_lines(root: &Path, cwd: &Path, lines: &[String]) {
    let path = root
        .join(claude_project_dir_name(cwd))
        .join(format!("{CLAUDE_SESSION_ID}.jsonl"));
    fs::create_dir_all(path.parent().expect("claude project dir")).expect("create claude dir");
    fs::write(&path, format!("{}\n", lines.join("\n"))).expect("write claude transcript");
}

fn claude_user(text: &str) -> String {
    json!({
        "type": "user",
        "sessionId": CLAUDE_SESSION_ID,
        "cwd": "/tmp/redwhisk",
        "isSidechain": false,
        "message": { "role": "user", "content": text },
    })
    .to_string()
}

fn claude_assistant(text: &str) -> String {
    json!({
        "type": "assistant",
        "sessionId": CLAUDE_SESSION_ID,
        "isSidechain": false,
        "message": {
            "role": "assistant",
            "content": [{ "type": "text", "text": text }],
        },
    })
    .to_string()
}

#[test]
fn claude_archive_skips_corrupted_json_lines_and_keeps_valid_turns() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let cwd = temp_dir.path().join("worktree");
    fs::create_dir_all(&cwd).expect("cwd");
    let projects = temp_dir.path().join("claude-projects");
    write_claude_transcript_lines(
        &projects,
        &cwd,
        &[
            "{broken-leading-json-line".to_string(),
            claude_user("First valid question"),
            "{\"type\":\"assistant\",\"message\":".to_string(),
            claude_assistant("First valid conclusion"),
            claude_user("Second valid question"),
            claude_assistant("Final valid answer"),
            "{\"truncated".to_string(),
        ],
    );

    let runtime_log_path = temp_dir.path().join("runtime.log");
    fs::write(&runtime_log_path, "PTY fallback line\r\nPTY conclusion\r\n").expect("write runtime");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        7,
        30,
        runtime_log_path.to_string_lossy().as_ref(),
        "tui",
        claude_source(
            Some(CLAUDE_SESSION_ID),
            Some(cwd.as_path()),
            Some(projects.as_path()),
        ),
    )
    .expect("build archive");

    let content = fs::read_to_string(&archive.archive_path).expect("read archive");
    assert!(content.contains("First valid question"), "{content:?}");
    assert!(content.contains("First valid conclusion"), "{content:?}");
    assert!(content.contains("Second valid question"), "{content:?}");
    assert!(content.contains("Final valid answer"), "{content:?}");
    assert!(!content.contains("PTY fallback line"), "{content:?}");
    assert_eq!(archive.latest_output.as_deref(), Some("Final valid answer"));
}

#[test]
fn claude_archive_falls_back_to_pty_when_no_valid_json_line_exists() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let cwd = temp_dir.path().join("worktree");
    fs::create_dir_all(&cwd).expect("cwd");
    let projects = temp_dir.path().join("claude-projects");
    write_claude_transcript_lines(
        &projects,
        &cwd,
        &[
            "{not-json".to_string(),
            "plain text line".to_string(),
            "{\"partial\":".to_string(),
        ],
    );

    let runtime_log_path = temp_dir.path().join("runtime.log");
    fs::write(&runtime_log_path, "$ echo ok\r\nFallback PTY output.\r\n").expect("write runtime");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        7,
        31,
        runtime_log_path.to_string_lossy().as_ref(),
        "tui",
        claude_source(
            Some(CLAUDE_SESSION_ID),
            Some(cwd.as_path()),
            Some(projects.as_path()),
        ),
    )
    .expect("build archive");

    let content = fs::read_to_string(&archive.archive_path).expect("read archive");
    assert!(content.contains("Fallback PTY output."), "{content:?}");
    assert_eq!(
        archive.latest_output.as_deref(),
        Some("Fallback PTY output.")
    );
}

#[test]
fn claude_archive_prefers_literal_cwd_dir_over_canonical_when_both_exist() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let real_cwd = temp_dir.path().join("real-worktree");
    fs::create_dir_all(&real_cwd).expect("create real cwd");
    let symlink_cwd = temp_dir.path().join("symlink-worktree");
    symlink(&real_cwd, &symlink_cwd).expect("create symlink cwd");
    let canonical_cwd = fs::canonicalize(&symlink_cwd).expect("canonicalize symlink");
    assert_ne!(
        canonical_cwd, symlink_cwd,
        "symlink path must differ from canonicalized path"
    );

    let projects = temp_dir.path().join("claude-projects");
    write_claude_transcript_lines(
        &projects,
        &symlink_cwd,
        &[
            claude_user("Literal question"),
            claude_assistant("Literal answer"),
        ],
    );
    write_claude_transcript_lines(
        &projects,
        &canonical_cwd,
        &[
            claude_user("Canonical question"),
            claude_assistant("Canonical answer"),
        ],
    );

    let runtime_log_path = temp_dir.path().join("runtime.log");
    fs::write(&runtime_log_path, "PTY fallback\r\n").expect("write runtime");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        7,
        32,
        runtime_log_path.to_string_lossy().as_ref(),
        "tui",
        claude_source(
            Some(CLAUDE_SESSION_ID),
            Some(symlink_cwd.as_path()),
            Some(projects.as_path()),
        ),
    )
    .expect("build archive");

    let content = fs::read_to_string(&archive.archive_path).expect("read archive");
    assert!(content.contains("Literal question"), "{content:?}");
    assert!(content.contains("Literal answer"), "{content:?}");
    assert!(!content.contains("Canonical question"), "{content:?}");
    assert!(!content.contains("Canonical answer"), "{content:?}");
    assert_eq!(archive.latest_output.as_deref(), Some("Literal answer"));
}

#[test]
fn claude_archive_falls_back_to_canonical_cwd_dir_when_literal_missing() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let real_cwd = temp_dir.path().join("real-worktree");
    fs::create_dir_all(&real_cwd).expect("create real cwd");
    let symlink_cwd = temp_dir.path().join("symlink-worktree");
    symlink(&real_cwd, &symlink_cwd).expect("create symlink cwd");
    let canonical_cwd = fs::canonicalize(&symlink_cwd).expect("canonicalize symlink");
    assert_ne!(
        canonical_cwd, symlink_cwd,
        "symlink path must differ from canonicalized path"
    );

    let projects = temp_dir.path().join("claude-projects");
    write_claude_transcript_lines(
        &projects,
        &canonical_cwd,
        &[
            claude_user("Canonical fallback question"),
            claude_assistant("Canonical fallback answer"),
        ],
    );

    let runtime_log_path = temp_dir.path().join("runtime.log");
    fs::write(&runtime_log_path, "PTY fallback content\r\n").expect("write runtime");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        7,
        33,
        runtime_log_path.to_string_lossy().as_ref(),
        "tui",
        claude_source(
            Some(CLAUDE_SESSION_ID),
            Some(symlink_cwd.as_path()),
            Some(projects.as_path()),
        ),
    )
    .expect("build archive");

    let content = fs::read_to_string(&archive.archive_path).expect("read archive");
    assert!(
        content.contains("Canonical fallback question"),
        "{content:?}"
    );
    assert!(content.contains("Canonical fallback answer"), "{content:?}");
    assert!(!content.contains("PTY fallback content"), "{content:?}");
    assert_eq!(
        archive.latest_output.as_deref(),
        Some("Canonical fallback answer")
    );
}

#[test]
fn claude_archive_falls_back_to_pty_when_valid_json_contains_no_turns() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let cwd = temp_dir.path().join("worktree");
    fs::create_dir_all(&cwd).expect("cwd");
    let projects = temp_dir.path().join("claude-projects");
    write_claude_transcript_lines(
        &projects,
        &cwd,
        &[json!({"type": "queue-operation", "content": "ignored"}).to_string()],
    );

    let runtime_log_path = temp_dir.path().join("runtime.log");
    fs::write(&runtime_log_path, "PTY fallback when empty turns.\r\n").expect("write runtime");

    let archive = build_issue_session_archive(
        temp_dir.path(),
        1,
        16,
        7,
        34,
        runtime_log_path.to_string_lossy().as_ref(),
        "tui",
        claude_source(
            Some(CLAUDE_SESSION_ID),
            Some(cwd.as_path()),
            Some(projects.as_path()),
        ),
    )
    .expect("build archive");

    let content = fs::read_to_string(&archive.archive_path).expect("read archive");
    assert!(
        content.contains("PTY fallback when empty turns."),
        "{content:?}"
    );
    assert_eq!(
        archive.latest_output.as_deref(),
        Some("PTY fallback when empty turns.")
    );
}
