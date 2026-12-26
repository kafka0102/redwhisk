use std::fs;

use rusqlite::{params, Connection};
use tempfile::tempdir;

use super::{append_tui_initial_attachments_to_prompt, prepare_tui_prompt_with_attachments};
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;
use crate::types::agent_session::{
    AgentAttachmentKind, SaveAgentAttachmentResult, StandaloneInitialAttachmentInput,
};

fn setup_db_with_session(session_id: i64) -> Connection {
    let conn = Connection::open_in_memory().expect("open db");
    MigrationRunner::default().run(&conn).expect("migrate");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'p1', '/tmp/repo', 0, 0)",
        [],
    )
    .expect("insert project");
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, agent_profile_id, status, attention,
           working_dir, command_snapshot, prompt_snapshot, log_path,
           last_active_at, started_at, del
         ) VALUES (
           ?1, 1, ?1, 100, 'running', 'none',
           '/tmp/repo', 'codex', 'initial', '/tmp/s.log',
           1000, 1000, 0
         )",
        params![session_id],
    )
    .expect("insert session");
    conn
}

#[test]
fn append_tui_initial_attachments_to_prompt_omits_leading_newline_when_prompt_blank() {
    let saved = vec![
        SaveAgentAttachmentResult {
            path: "/tmp/agent-attachments/1/a.png".to_string(),
            display_name: "a.png".to_string(),
            kind: AgentAttachmentKind::Image,
        },
        SaveAgentAttachmentResult {
            path: "/tmp/agent-attachments/1/b.pdf".to_string(),
            display_name: "b.pdf".to_string(),
            kind: AgentAttachmentKind::Pdf,
        },
    ];
    let expected = "[Attachment] a.png: /tmp/agent-attachments/1/a.png\n[Attachment] b.pdf: /tmp/agent-attachments/1/b.pdf";
    assert_eq!(
        append_tui_initial_attachments_to_prompt("", &saved),
        expected
    );
    assert_eq!(
        append_tui_initial_attachments_to_prompt("   \n\t ", &saved),
        expected
    );
    assert_eq!(
        append_tui_initial_attachments_to_prompt("Fix", &saved),
        format!("Fix\n{expected}")
    );
}

#[test]
fn prepare_tui_prompt_with_attachments_handles_none_and_blank_prompts() {
    let temp = tempdir().expect("tempdir");
    let data_dir = temp.path().join("data");
    let src = temp.path().join("shot.png");
    fs::write(&src, b"img-bytes").expect("write src");
    let attachments = vec![StandaloneInitialAttachmentInput {
        source_path: src.to_string_lossy().to_string(),
        display_name: "shot.png".to_string(),
    }];

    // None + empty attachments -> skipped, prompt_snapshot untouched
    let conn_empty = setup_db_with_session(30);
    let (prompt_none, drafts_none) =
        prepare_tui_prompt_with_attachments(&data_dir, &conn_empty, 30, None, Some(&[]))
            .expect("none with empty attachments");
    assert_eq!(prompt_none, None);
    assert!(drafts_none.is_empty());
    assert!(!data_dir.join("agent-attachments").join("30").exists());
    assert_eq!(
        AgentSessionRepository::new(&conn_empty)
            .find_by_id(30)
            .expect("query")
            .expect("row")
            .prompt_snapshot,
        "initial"
    );

    // None + non-empty attachments -> saves attachment, no leading newline, updates snapshot
    let conn_none = setup_db_with_session(31);
    let (prompt_att, drafts_att) =
        prepare_tui_prompt_with_attachments(&data_dir, &conn_none, 31, None, Some(&attachments))
            .expect("none with attachments");
    let expected_dest = data_dir
        .join("agent-attachments")
        .join("31")
        .join("shot.png");
    let expected_prompt = format!("[Attachment] shot.png: {}", expected_dest.to_string_lossy());
    assert_eq!(prompt_att.as_deref(), Some(expected_prompt.as_str()));
    assert_eq!(drafts_att, vec![src.clone()]);
    assert_eq!(fs::read(&expected_dest).expect("read saved"), b"img-bytes");
    assert_eq!(
        AgentSessionRepository::new(&conn_none)
            .find_by_id(31)
            .expect("query")
            .expect("row")
            .prompt_snapshot,
        expected_prompt
    );

    // Some("") + non-empty attachments -> no leading newline, updates snapshot
    let conn_blank = setup_db_with_session(32);
    let (prompt_blank, _) = prepare_tui_prompt_with_attachments(
        &data_dir,
        &conn_blank,
        32,
        Some("   "),
        Some(&attachments),
    )
    .expect("blank with attachments");
    let expected_blank_dest = data_dir
        .join("agent-attachments")
        .join("32")
        .join("shot.png");
    let expected_blank_prompt = format!(
        "[Attachment] shot.png: {}",
        expected_blank_dest.to_string_lossy()
    );
    assert_eq!(
        prompt_blank.as_deref(),
        Some(expected_blank_prompt.as_str())
    );
    assert_eq!(
        AgentSessionRepository::new(&conn_blank)
            .find_by_id(32)
            .expect("query")
            .expect("row")
            .prompt_snapshot,
        expected_blank_prompt
    );
}
