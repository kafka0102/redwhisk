use super::build_issue_session_archive;
use crate::features::agent_session::{TuiArchiveSource, TuiSessionLogSource};
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::{
    AgentSessionAttention, AgentSessionRecord, AgentSessionStatus, WorkspaceMode, WorktreeOwner,
};
use rusqlite::Connection;
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};

const SID: &str = "11111111-2222-4333-8444-555555555555";
const STARTED_MS: i64 = 1_776_420_000_000;

fn agy<'a>(id: Option<&'a str>, cwd: &'a Path, cli: &'a Path) -> TuiSessionLogSource<'a> {
    TuiSessionLogSource::new(Some(&AgentType::Antigravity), id, None).with_antigravity_cli(
        Some(cwd),
        Some(STARTED_MS),
        Some(cli),
    )
}

fn write_log(cli: &Path, id: &str, full: bool, lines: &[String]) {
    let file = if full {
        "transcript_full.jsonl"
    } else {
        "transcript.jsonl"
    };
    let p = cli
        .join("brain")
        .join(id)
        .join(".system_generated/logs")
        .join(file);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(&p, format!("{}\n", lines.join("\n"))).unwrap();
}

fn write_pair(cli: &Path, id: &str, full: bool, prompt: &str, reply: &str) {
    write_log(cli, id, full, &[explicit_user(prompt), model_reply(reply)]);
}

fn typed_row(kind: &str, content: &str) -> String {
    json!({ "type": kind, "content": content }).to_string()
}

fn user_input(source: &str, content: &str) -> String {
    json!({ "type": "USER_INPUT", "source": source, "content": content }).to_string()
}

fn explicit_user(body: &str) -> String {
    user_input(
        "USER_EXPLICIT",
        &format!(
            "<ADDITIONAL_METADATA>drop-meta</ADDITIONAL_METADATA>\n\
             <USER_SETTINGS_CHANGE>drop-setting</USER_SETTINGS_CHANGE>\n\
             <USER_REQUEST>\n{body}\n</USER_REQUEST>\n\
             <SYSTEM_MESSAGE>drop-tail-note</SYSTEM_MESSAGE>"
        ),
    )
}

fn model_reply(content: &str) -> String {
    planner(Some("MODEL"), content, None, None)
}

fn planner(
    src: Option<&str>,
    content: &str,
    thinking: Option<&str>,
    tools: Option<serde_json::Value>,
) -> String {
    let mut v = json!({ "type": "PLANNER_RESPONSE", "content": content });
    if let Some(s) = src {
        v["source"] = json!(s);
    }
    if let Some(t) = thinking {
        v["thinking"] = json!(t);
    }
    if let Some(c) = tools {
        v["tool_calls"] = c;
    }
    v.to_string()
}

fn create_summaries_db(cli: &Path, rows: &[(&str, &Path, &str)]) {
    fs::create_dir_all(cli).unwrap();
    let conn = Connection::open(cli.join("conversation_summaries.db")).unwrap();
    conn.execute_batch("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, summary TEXT NOT NULL, workspace_uris TEXT NOT NULL, last_modified_time TEXT NOT NULL);").unwrap();
    for (id, cwd, modified) in rows {
        let uris = serde_json::to_string(&[format!("file://{}", cwd.display())]).unwrap();
        conn.execute(
            "INSERT INTO conversation_summaries VALUES (?1, 'summary', ?2, ?3)",
            rusqlite::params![id, uris, modified],
        )
        .unwrap();
    }
}

fn run_mode(
    tmp: &Path,
    mode: &str,
    rt: &Path,
    src: TuiSessionLogSource<'_>,
) -> (String, Option<String>) {
    let arch =
        build_issue_session_archive(tmp, 1, 1, 7, 30, rt.to_string_lossy().as_ref(), mode, src)
            .unwrap();
    let raw =
        super::super::session_log_gzip::read_session_log_to_bytes(Path::new(&arch.archive_path))
            .unwrap();
    (String::from_utf8(raw).unwrap(), arch.latest_output)
}

fn setup_ws(tmp: &Path) -> (PathBuf, PathBuf, PathBuf) {
    let cwd = tmp.join("work");
    fs::create_dir_all(&cwd).unwrap();
    (
        cwd,
        tmp.join(".gemini/antigravity-cli"),
        tmp.join("runtime.log"),
    )
}

#[test]
fn build_tui_archive_prefers_antigravity_transcript_full_multi_turn() {
    let tmp = tempfile::tempdir().unwrap();
    let (cwd, cli, runtime) = setup_ws(tmp.path());
    write_log(
        &cli,
        SID,
        true,
        &[
            typed_row("GENERIC", "drop-generic"),
            typed_row("SYSTEM_MESSAGE", "drop-system-msg"),
            typed_row("CHECKPOINT", "drop-checkpoint"),
            user_input("SYSTEM", "<USER_REQUEST>drop-non-explicit</USER_REQUEST>"),
            user_input("USER_EXPLICIT", "drop-unwrapped-user-input"),
            user_input("USER_EXPLICIT", "<USER_REQUEST>   </USER_REQUEST>"),
            explicit_user("Line one\n\nLine two"),
            planner(
                Some("MODEL"),
                "drop-tool-call-text",
                Some("drop-thought-1"),
                Some(json!([{"name": "run_command"}])),
            ),
            planner(
                Some("MODEL"),
                "drop-interim-progress",
                Some("drop-thought-2"),
                Some(json!([])),
            ),
            planner(
                Some("MODEL"),
                "<issue-comment># Conclusion\n\nBody</issue-comment>",
                Some("drop-thought-3"),
                Some(json!([])),
            ),
            planner(Some("OTHER"), "drop-non-model-source", None, None),
            typed_row("ERROR_MESSAGE", "drop-error-msg"),
            explicit_user("Contains </USER_REQUEST> inner tag"),
            planner(None, "   ", Some("drop-thought-4"), None),
            planner(
                None,
                "Second turn final conclusion",
                None,
                Some(json!(null)),
            ),
        ],
    );
    fs::write(
        &runtime,
        "› Old PTY prompt\r\n• Old PTY conclusion\r\n? for shortcuts\r\n",
    )
    .unwrap();

    let (content, latest) = run_mode(tmp.path(), "tui", &runtime, agy(Some(SID), &cwd, &cli));
    assert_eq!(content, "› Line one\n›\n› Line two\n\n# Conclusion\n\nBody\n\n› Contains </USER_REQUEST> inner tag\n\nSecond turn final conclusion\n");
    assert_eq!(latest.as_deref(), Some("Second turn final conclusion"));
    for s in [
        "ADDITIONAL_METADATA",
        "USER_SETTINGS_CHANGE",
        "drop-",
        "<issue-comment>",
        "Old PTY",
    ] {
        assert!(!content.contains(s), "unexpected {s}: {content:?}");
    }
}

#[test]
fn build_tui_archive_prefers_full_transcript_and_falls_back_to_compact() {
    let tmp = tempfile::tempdir().unwrap();
    let (cwd, cli, runtime) = setup_ws(tmp.path());
    let (full_id, compact_id) = ("aaaaaaaa-1", "aaaaaaaa-2");

    write_pair(&cli, full_id, true, "Full prompt", "Full conclusion");
    write_pair(
        &cli,
        full_id,
        false,
        "Truncated prompt",
        "Truncated conclusion",
    );
    write_pair(
        &cli,
        compact_id,
        false,
        "Compact prompt",
        "Compact conclusion",
    );
    fs::write(&runtime, "PTY fallback\r\n").unwrap();

    let (full_text, _) = run_mode(tmp.path(), "tui", &runtime, agy(Some(full_id), &cwd, &cli));
    assert_eq!(full_text, "› Full prompt\n\nFull conclusion\n");
    assert!(!full_text.contains("Truncated conclusion"));

    let (compact_text, _) = run_mode(
        tmp.path(),
        "tui",
        &runtime,
        agy(Some(compact_id), &cwd, &cli),
    );
    assert_eq!(compact_text, "› Compact prompt\n\nCompact conclusion\n");
}

#[test]
fn build_tui_archive_handles_unconcluded_turn_and_no_valid_user_turns() {
    let tmp = tempfile::tempdir().unwrap();
    let (cwd, cli, runtime) = setup_ws(tmp.path());
    let (unconcluded_id, empty_id) = ("bbbbbbbb-1", "bbbbbbbb-2");

    write_log(
        &cli,
        unconcluded_id,
        true,
        &[
            explicit_user("Turn one prompt"),
            model_reply("Previous turn conclusion"),
            explicit_user("Unconcluded prompt"),
            planner(
                Some("MODEL"),
                "Tool call in progress",
                None,
                Some(json!([{"name": "read_file"}])),
            ),
            typed_row("ERROR_MESSAGE", "Model call error body"),
        ],
    );
    write_log(
        &cli,
        empty_id,
        true,
        &[
            typed_row("GENERIC", "no-user-turn"),
            user_input("SYSTEM", "<USER_REQUEST>system-inject</USER_REQUEST>"),
            user_input("USER_EXPLICIT", "missing-tags"),
            model_reply("Orphan assistant output"),
        ],
    );
    fs::write(
        &runtime,
        "› Terminal question\r\n• PTY fallback conclusion\r\n",
    )
    .unwrap();

    let (u_text, u_latest) = run_mode(
        tmp.path(),
        "tui",
        &runtime,
        agy(Some(unconcluded_id), &cwd, &cli),
    );
    assert_eq!(
        u_text,
        "› Turn one prompt\n\nPrevious turn conclusion\n\n› Unconcluded prompt\n"
    );
    assert!(!u_text.contains("Tool call in progress") && !u_text.contains("Model call error body"));
    assert_eq!(u_latest.as_deref(), Some("› Unconcluded prompt"));

    let (e_text, _) = run_mode(tmp.path(), "tui", &runtime, agy(Some(empty_id), &cwd, &cli));
    assert!(
        e_text.contains("PTY fallback conclusion") && !e_text.contains("Orphan assistant output"),
        "{e_text:?}"
    );
}

#[test]
fn build_tui_archive_resolves_missing_provider_session_id_via_summaries_db() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    let (cwd, cli, runtime) = setup_ws(home);
    let other_cwd = home.join("other");
    fs::create_dir_all(&other_cwd).unwrap();
    let (resolved_id, stale_id) = ("cccccccc-1", "cccccccc-2");

    write_pair(
        &cli,
        resolved_id,
        true,
        "DB resolved prompt",
        "DB resolved conclusion",
    );
    write_pair(&cli, stale_id, true, "Stale prompt", "Stale conclusion");
    fs::write(&runtime, "› Terminal question\r\n• PTY silent fallback\r\n").unwrap();

    let (no_db_text, _) = run_mode(home, "tui", &runtime, agy(None, &cwd, &cli));
    assert!(no_db_text.contains("PTY silent fallback"));

    create_summaries_db(
        &cli,
        &[
            (stale_id, &cwd, "2026-04-17 09:50:00+00:00"),
            (resolved_id, &cwd, "2026-04-17 10:00:05+00:00"),
        ],
    );
    for missing_id in [None, Some("   ")] {
        let (text, _) = run_mode(home, "tui", &runtime, agy(missing_id, &cwd, &cli));
        assert_eq!(text, "› DB resolved prompt\n\nDB resolved conclusion\n");
    }

    let (unmatched, _) = run_mode(home, "tui", &runtime, agy(None, &other_cwd, &cli));
    assert!(unmatched.contains("PTY silent fallback"));

    let record = AgentSessionRecord {
        id: 1,
        number: 1,
        project_id: 1,
        issue_id: Some(108),
        title: None,
        agent_profile_id: 1,
        workflow_skill_name: None,
        provider_session_id: None,
        status: AgentSessionStatus::Running,
        attention: AgentSessionAttention::None,
        working_dir: cwd.to_string_lossy().to_string(),
        command_snapshot: String::new(),
        prompt_snapshot: String::new(),
        display_mode: "tui".to_string(),
        workspace_mode: WorkspaceMode::CurrentBranch,
        target_branch: None,
        workspace_branch: None,
        workspace_path: None,
        origin_branch: None,
        worktree_owner: WorktreeOwner::Redwhisk,
        worktree_root_path: None,
        worktree_setup_command: None,
        log_path: String::new(),
        runtime_log_path: None,
        latest_output: None,
        last_active_at: STARTED_MS,
        started_at: STARTED_MS,
        closed_at: None,
        session_kind: crate::types::agent_session::AgentSessionKind::SingleExecution,
        parent_session_id: None,
        workflow_run_node_id: None,
    };
    let archive_src = TuiArchiveSource::new(
        Some(AgentType::Antigravity),
        &record,
        None,
        Some(home),
        None,
    )
    .with_provider_session_id(Some(resolved_id.to_string()));
    let (via_home, _) = run_mode(home, "tui", &runtime, archive_src.as_log_source());
    assert_eq!(via_home, "› DB resolved prompt\n\nDB resolved conclusion\n");
}

#[test]
fn build_tui_archive_rejects_unsafe_antigravity_provider_session_ids_without_db_lookup() {
    let tmp = tempfile::tempdir().unwrap();
    let (cwd, cli, runtime) = setup_ws(tmp.path());

    let decoy = cli.join("escape/.system_generated/logs/transcript_full.jsonl");
    fs::create_dir_all(decoy.parent().unwrap()).unwrap();
    fs::write(
        &decoy,
        format!(
            "{}\n{}\n",
            explicit_user("Escaped decoy prompt"),
            model_reply("Escaped decoy conclusion")
        ),
    )
    .unwrap();

    let db_valid_id = "dddddddd-1";
    write_pair(
        &cli,
        db_valid_id,
        true,
        "Unauthorized DB prompt",
        "Unauthorized DB conclusion",
    );
    create_summaries_db(&cli, &[(db_valid_id, &cwd, "2026-04-17 10:00:05+00:00")]);
    fs::write(&runtime, "› Terminal question\r\n• Safe PTY fallback\r\n").unwrap();

    for unsafe_id in [
        "../escape",
        "a/b",
        "a\\b",
        "..",
        ".",
        "foo\0bar",
        "non-existent-id",
    ] {
        let (text, _) = run_mode(
            tmp.path(),
            "tui",
            &runtime,
            agy(Some(unsafe_id), &cwd, &cli),
        );
        assert!(
            text.contains("Safe PTY fallback"),
            "unsafe_id={unsafe_id:?}: {text:?}"
        );
        assert!(
            !text.contains("Escaped decoy") && !text.contains("Unauthorized DB"),
            "unsafe_id={unsafe_id:?}"
        );
    }

    let blank_src = TuiSessionLogSource::new(Some(&AgentType::Antigravity), Some("   "), None)
        .with_antigravity_cli(Some(&cwd), None, Some(&cli));
    let (blank, _) = run_mode(tmp.path(), "tui", &runtime, blank_src);
    assert!(blank.contains("Safe PTY fallback"));
}

#[test]
fn build_tui_archive_antigravity_fallback_and_strips_shortcuts_footer() {
    let tmp = tempfile::tempdir().unwrap();
    let (cwd, cli, _) = setup_ws(tmp.path());
    let (broken_id, empty_id, valid_id) = ("eeeeeeee-1", "eeeeeeee-2", "eeeeeeee-3");

    write_log(
        &cli,
        broken_id,
        true,
        &["{not-json".into(), "still-broken".into()],
    );
    let empty_path = cli
        .join("brain")
        .join(empty_id)
        .join(".system_generated/logs/transcript_full.jsonl");
    fs::create_dir_all(empty_path.parent().unwrap()).unwrap();
    fs::write(&empty_path, "   \n\n").unwrap();
    write_pair(
        &cli,
        valid_id,
        true,
        "Antigravity only prompt",
        "Antigravity only conclusion",
    );

    let full_rt = tmp.path().join("runtime_full.log");
    fs::write(&full_rt, "› Real terminal question\r\n\r\n• Real terminal line one\r\nReal terminal final line\r\n? for shortcuts\r\n? for shortcutsaccept-edits\r\n").unwrap();
    let tail_rt = tmp.path().join("runtime_tail.log");
    fs::write(&tail_rt, "Real terminal line one\r\nReal terminal final line\r\n? for shortcuts\r\n? for shortcutsaccept-edits\r\n").unwrap();

    for (rt, expect_prompt) in [(&full_rt, true), (&tail_rt, false)] {
        for src in [
            agy(Some("missing-id"), &cwd, &cli),
            agy(Some(broken_id), &cwd, &cli),
            agy(Some(empty_id), &cwd, &cli),
            TuiSessionLogSource::new(Some(&AgentType::Codex), Some(valid_id), None)
                .with_antigravity_cli(Some(&cwd), Some(STARTED_MS), Some(&cli)),
        ] {
            let (text, latest) = run_mode(tmp.path(), "tui", rt, src);
            if expect_prompt {
                assert!(text.contains("Real terminal question"), "{text:?}");
            }
            assert!(text.contains("Real terminal final line"), "{text:?}");
            assert!(
                !text.contains("? for shortcuts")
                    && !text.contains("accept-edits")
                    && !text.contains("Antigravity only"),
                "{text:?}"
            );
            assert_eq!(latest.as_deref(), Some("Real terminal final line"));
        }
    }

    let json_rt = tmp.path().join("runtime.jsonl");
    let line = json!({
        "projectId": 1, "sessionId": 30, "seq": 1, "epoch": "epoch-test",
        "event": { "type": "timeline", "item": {"type": "user_message", "text": "JSON structured msg", "messageId": "u1"}, "turnId": null, "seq": 1, "timestamp": 1 },
    }).to_string();
    fs::write(&json_rt, format!("{line}\n")).unwrap();
    let (json_text, _) = run_mode(
        tmp.path(),
        "json",
        &json_rt,
        agy(Some(valid_id), &cwd, &cli),
    );
    assert!(
        json_text.contains("JSON structured msg") && !json_text.contains("Antigravity only"),
        "{json_text:?}"
    );
}
