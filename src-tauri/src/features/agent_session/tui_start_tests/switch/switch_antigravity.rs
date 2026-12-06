//! Antigravity `json ↔ tui` 展示形式双向切换集成回归测试。

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};

use super::harness::*;
use crate::agent::provider_factory::DefaultAgentSessionProviderFactory;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::db::connection::Database;
use crate::features::agent_session::timeline::read_timeline_from_log_path;
use crate::types::agent_session::SwitchAgentSessionDisplayModeResult;
use crate::types::errors::CommandError;

const FAKE_AGY_DUAL: &str = r#"#!/usr/bin/env bash
log="__LOG__"
if [[ "$1" == "acp" ]]; then
  printf 'ACP_ARGV:%s\n' "$*" >> "$log"
  while IFS= read -r line; do
    printf '%s\n' "$line" >> "$log"
    id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
    method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
    case "$method" in
      initialize)
        printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
        ;;
      session/load)
        sid=$(printf '%s' "$line" | sed -n 's/.*"sessionId":"\([^"]*\)".*/\1/p')
        printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"%s"}}\n' "$id" "$sid"
        ;;
      session/new)
        printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"unexpected-new"}}\n' "$id"
        ;;
    esac
  done
  exit 0
fi
printf 'TUI_ARGV:%s\n' "$*" >> "$log"
sleep 30
"#;

#[test]
fn antigravity_switch_display_mode_round_trips_json_to_tui_and_back_to_json() {
    let temp_dir = tempdir().expect("temp");
    let home_dir = temp_dir.path().to_path_buf();
    let data_dir = home_dir.join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("data dir");
    let repo_dir = home_dir.join("repo");
    create_git_repo(&repo_dir);

    let log_path = home_dir.join("dual-agy.log");
    let script = home_dir.join("fake-agy-dual.sh");
    fs::write(
        &script,
        FAKE_AGY_DUAL.replace("__LOG__", &log_path.to_string_lossy()),
    )
    .expect("write dual script");
    #[cfg(unix)]
    {
        let mut perms = fs::metadata(&script).expect("meta").permissions();
        std::os::unix::fs::PermissionsExt::set_mode(&mut perms, 0o755);
        fs::set_permissions(&script, perms).expect("chmod");
    }

    let database = open_db(&data_dir);
    let provider_session_id = "ag-bidir-1111-2222-3333-444444444444";
    let command_snapshot = format!("{} acp", script.display());
    let session_id = seed_switch_session(
        &database.connection,
        &repo_dir.to_string_lossy(),
        &command_snapshot,
        Some(provider_session_id),
        "stopped",
        "running",
        "antigravity",
        "json",
        "json",
    );

    let agent = service(&database.connection);
    let (_pty_guard, pty) = test_pty();
    let registry = AgentSessionRegistry::new();
    let broadcaster = AgentEventBroadcaster::new();
    let factory = DefaultAgentSessionProviderFactory;

    // 1. json -> tui
    let to_tui = agent
        .switch_agent_session_display_mode(
            &data_dir,
            SwitchAgentSessionDisplayModeInput {
                project_id: 1,
                session_id,
            },
            &registry,
            &broadcaster,
            &pty,
            &factory,
            NativeSessionHomes {
                codex_home: None,
                user_home: Some(&home_dir),
            },
        )
        .expect("switch antigravity json -> tui");

    assert_eq!(to_tui.session_id, session_id);
    assert_eq!(to_tui.display_mode, "tui");
    assert_eq!(to_tui.provider_session_id, provider_session_id);
    assert!(pty.contains(session_id));

    let tui_argv = (0..40)
        .find_map(|_| {
            std::thread::sleep(std::time::Duration::from_millis(25));
            fs::read_to_string(&log_path).ok().and_then(|text| {
                text.lines()
                    .find(|line| line.starts_with("TUI_ARGV:"))
                    .map(str::to_string)
            })
        })
        .expect("tui argv recorded");
    assert!(
        tui_argv.contains(&format!("-r {provider_session_id}")),
        "{tui_argv}"
    );
    assert!(
        tui_argv.contains("--settings")
            && tui_argv.contains("trustedWorkspaces")
            && tui_argv.contains(&repo_dir.to_string_lossy().into_owned()),
        "tui switch must inject trustedWorkspaces settings: {tui_argv}"
    );
    assert!(!tui_argv.contains("acp"), "tui must strip acp: {tui_argv}");

    let after_tui = AgentSessionRepository::new(&database.connection)
        .find_by_id(session_id)
        .expect("find")
        .expect("session");
    assert_eq!(after_tui.display_mode, "tui");
    assert!(!after_tui.command_snapshot.contains("--settings"));
    assert_eq!(
        after_tui.provider_session_id.as_deref(),
        Some(provider_session_id)
    );
    assert_eq!(profile_display_mode(&database.connection), "json");

    // 2. tui -> json (real DefaultAgentSessionProviderFactory -> AntigravitySessionHandle)
    let to_json = agent
        .switch_agent_session_display_mode(
            &data_dir,
            SwitchAgentSessionDisplayModeInput {
                project_id: 1,
                session_id,
            },
            &registry,
            &broadcaster,
            &pty,
            &factory,
            NativeSessionHomes {
                codex_home: None,
                user_home: Some(&home_dir),
            },
        )
        .expect("switch antigravity tui -> json");

    assert_eq!(to_json.session_id, session_id);
    assert_eq!(to_json.display_mode, "json");
    assert_eq!(to_json.provider_session_id, provider_session_id);
    assert!(!pty.contains(session_id));

    let live_handle = registry
        .get(session_id)
        .expect("live antigravity structured handle registered");
    assert_eq!(
        live_handle.thread_id().as_deref(),
        Some(provider_session_id)
    );

    let after_json = AgentSessionRepository::new(&database.connection)
        .find_by_id(session_id)
        .expect("find")
        .expect("session");
    assert_eq!(after_json.display_mode, "json");
    assert_eq!(
        after_json.provider_session_id.as_deref(),
        Some(provider_session_id)
    );
    assert_eq!(after_json.status, AgentSessionStatus::Running);

    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(
        traffic.contains("ACP_ARGV:acp --dangerously-skip-permissions\n"),
        "{traffic}"
    );
    assert!(traffic.contains("\"method\":\"session/load\""), "{traffic}");
    assert!(
        traffic.contains(&format!("\"sessionId\":\"{provider_session_id}\"")),
        "{traffic}"
    );
    assert!(!traffic.contains("\"method\":\"session/new\""), "{traffic}");

    if let Some(handle) = registry.unregister(session_id) {
        handle.shutdown();
    }
}

#[test]
fn antigravity_switch_display_mode_backfills_transcript_turns() {
    let (_pty_guard, pty) = test_pty();
    let provider_session_id = "ag-backfill-1111-2222-3333-444444444444";
    let (_temp, home_dir, data_dir, _repo, db, sid) =
        setup_antigravity_tui_fixture(None, Some(provider_session_id));

    write_antigravity_transcript(
        &home_dir,
        provider_session_id,
        &[
            r#"{"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<user_information>os: mac</user_information>\n<USER_REQUEST>\nfix the login\n</USER_REQUEST>"}"#,
            r#"{"type":"PLANNER_RESPONSE","source":"MODEL","thinking":"SECRET_THOUGHT_1","content":"INTERMEDIATE_TOOL_TEXT","tool_calls":[{"id":"tc-1","name":"read_file"}]}"#,
            r#"{"type":"TOOL_RESULT","content":"SECRET_TOOL_RESULT"}"#,
            r#"{"type":"PLANNER_RESPONSE","source":"MODEL","thinking":"SECRET_THOUGHT_2","content":"INTERMEDIATE_BROADCAST","tool_calls":[]}"#,
            r#"{"type":"PLANNER_RESPONSE","source":"MODEL","thinking":"SECRET_THOUGHT_3","content":"login is fixed"}"#,
            r#"{"type":"PLANNER_RESPONSE","source":"MODEL","content":"   "}"#,
            r#"{"type":"ERROR_MESSAGE","content":"SECRET_ERROR"}"#,
            r#"{"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>\nadd regression test\n</USER_REQUEST>"}"#,
            r#"{"type":"PLANNER_RESPONSE","source":"MODEL","content":"regression test added"}"#,
        ],
    );

    let result = switch_antigravity_to_json(&db.connection, &data_dir, sid, &home_dir, &pty)
        .expect("switch antigravity tui -> json");
    assert_eq!(result.display_mode, "json");
    assert_eq!(result.provider_session_id, provider_session_id);

    let record = find_session(&db.connection, sid);
    let raw_jsonl = fs::read_to_string(&record.log_path).expect("read backfilled jsonl");
    assert!(raw_jsonl.contains("\"user_message\""), "{raw_jsonl}");
    assert!(raw_jsonl.contains("\"assistant_message\""), "{raw_jsonl}");
    for forbidden in [
        "SECRET_THOUGHT_1",
        "SECRET_THOUGHT_2",
        "SECRET_THOUGHT_3",
        "SECRET_TOOL_RESULT",
        "INTERMEDIATE_TOOL_TEXT",
        "INTERMEDIATE_BROADCAST",
        "SECRET_ERROR",
    ] {
        assert!(
            !raw_jsonl.contains(forbidden),
            "{forbidden} leaked: {raw_jsonl}"
        );
    }
    assert_eq!(
        timeline_texts(&record.log_path),
        vec![
            "fix the login".to_string(),
            "login is fixed".to_string(),
            "add regression test".to_string(),
            "regression test added".to_string(),
        ]
    );
}

#[test]
fn antigravity_switch_display_mode_backfills_when_provider_session_id_is_missing() {
    let (_pty_guard, pty) = test_pty();
    let (_temp, home_dir, data_dir, repo_dir, db, sid) = setup_antigravity_tui_fixture(None, None);
    let resolved_id = "ag-db-resolved-1111-2222-3333-444444444444";
    write_antigravity_summaries_db(
        &home_dir,
        &repo_dir,
        resolved_id,
        "2026-04-17 10:00:05+00:00",
    );
    write_antigravity_transcript(
        &home_dir,
        resolved_id,
        &[
            r#"{"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>\ninspect issue\n</USER_REQUEST>"}"#,
            r#"{"type":"PLANNER_RESPONSE","source":"MODEL","content":"issue inspected"}"#,
        ],
    );

    let result = switch_antigravity_to_json(&db.connection, &data_dir, sid, &home_dir, &pty)
        .expect("switch backfills antigravity id and transcript");
    assert_eq!(result.display_mode, "json");
    assert_eq!(result.provider_session_id, resolved_id);

    let record = find_session(&db.connection, sid);
    assert_eq!(record.provider_session_id.as_deref(), Some(resolved_id));
    assert_eq!(
        timeline_texts(&record.log_path),
        vec!["inspect issue".to_string(), "issue inspected".to_string()]
    );
}

#[test]
fn antigravity_switch_display_mode_forwards_captured_id_into_backfill() {
    let (_pty_guard, pty) = test_pty();
    let (temp, capture_home, data_dir, repo_dir, db, sid) =
        setup_antigravity_tui_fixture(Some("capture-home"), None);
    let transcript_home = temp.path().join("transcript-home");
    fs::create_dir_all(&transcript_home).expect("transcript home");

    let resolved_id = "ag-forward-id-1111-2222-3333-444444444444";
    write_antigravity_summaries_db(
        &capture_home,
        &repo_dir,
        resolved_id,
        "2026-04-17 10:00:05+00:00",
    );
    write_antigravity_transcript(
        &transcript_home,
        resolved_id,
        &[
            r#"{"type":"USER_INPUT","source":"USER_EXPLICIT","content":"<USER_REQUEST>\nforwarded prompt\n</USER_REQUEST>"}"#,
            r#"{"type":"PLANNER_RESPONSE","source":"MODEL","content":"forwarded reply"}"#,
        ],
    );

    let result = switch_antigravity_to_json(&db.connection, &data_dir, sid, &transcript_home, &pty)
        .expect("switch forwards captured provider_session_id");
    assert_eq!(result.provider_session_id, resolved_id);

    let record = find_session(&db.connection, sid);
    assert_eq!(
        timeline_texts(&record.log_path),
        vec![
            "forwarded prompt".to_string(),
            "forwarded reply".to_string()
        ]
    );
}

#[test]
fn antigravity_switch_display_mode_succeeds_with_empty_jsonl_when_transcript_missing() {
    let (_pty_guard, pty) = test_pty();
    let provider_session_id = "ag-missing-transcript-1111";
    let (_temp, home_dir, data_dir, _repo, db, sid) =
        setup_antigravity_tui_fixture(None, Some(provider_session_id));

    let result = switch_antigravity_to_json(&db.connection, &data_dir, sid, &home_dir, &pty)
        .expect("switch succeeds even without transcript");
    assert_eq!(result.display_mode, "json");
    assert_eq!(result.provider_session_id, provider_session_id);

    let record = find_session(&db.connection, sid);
    assert_eq!(record.display_mode, "json");
    assert_eq!(fs::read_to_string(&record.log_path).expect("jsonl"), "");
    assert!(read_timeline_from_log_path(&record.log_path)
        .expect("empty timeline")
        .items
        .is_empty());
}

fn setup_antigravity_tui_fixture(
    home_subdir: Option<&str>,
    provider_session_id: Option<&str>,
) -> (tempfile::TempDir, PathBuf, PathBuf, PathBuf, Database, i64) {
    let temp_dir = tempdir().expect("temp");
    let home_dir = match home_subdir {
        Some(sub) => temp_dir.path().join(sub),
        None => temp_dir.path().to_path_buf(),
    };
    let data_dir = home_dir.join(".redwhisk");
    fs::create_dir_all(&data_dir).expect("data dir");
    let repo_dir = temp_dir.path().join("repo");
    create_git_repo(&repo_dir);
    let script = temp_dir.path().join("fake-agy.sh");
    write_sleep_script(&script);
    let database = open_db(&data_dir);
    let session_id = seed_switch_session(
        &database.connection,
        &repo_dir.to_string_lossy(),
        &format!("{} acp", script.display()),
        provider_session_id,
        "stopped",
        "running",
        "antigravity",
        "tui",
        "tui",
    );
    database
        .connection
        .execute(
            "UPDATE agent_sessions SET started_at = ?1 WHERE id = ?2",
            params![1_776_420_000_000_i64, session_id],
        )
        .expect("set started_at");
    (temp_dir, home_dir, data_dir, repo_dir, database, session_id)
}

fn find_session(
    connection: &Connection,
    session_id: i64,
) -> crate::types::agent_session::AgentSessionRecord {
    AgentSessionRepository::new(connection)
        .find_by_id(session_id)
        .expect("find")
        .expect("session")
}

fn switch_antigravity_to_json(
    connection: &Connection,
    data_dir: &Path,
    session_id: i64,
    user_home: &Path,
    pty: &PtySessionManager,
) -> Result<SwitchAgentSessionDisplayModeResult, CommandError> {
    let agent = service(connection);
    let factory = RecordingFactory::default();
    agent.switch_agent_session_display_mode(
        data_dir,
        SwitchAgentSessionDisplayModeInput {
            project_id: 1,
            session_id,
        },
        &AgentSessionRegistry::new(),
        &AgentEventBroadcaster::new(),
        pty,
        &factory,
        NativeSessionHomes {
            codex_home: None,
            user_home: Some(user_home),
        },
    )
}

fn write_antigravity_transcript(home_dir: &Path, provider_session_id: &str, lines: &[&str]) {
    let logs_dir = home_dir
        .join(".gemini/antigravity-cli/brain")
        .join(provider_session_id)
        .join(".system_generated/logs");
    fs::create_dir_all(&logs_dir).expect("logs dir");
    fs::write(logs_dir.join("transcript_full.jsonl"), lines.join("\n")).expect("write transcript");
}

fn write_antigravity_summaries_db(
    home_dir: &Path,
    repo_dir: &Path,
    conversation_id: &str,
    modified_time: &str,
) {
    let cli_root = home_dir.join(".gemini/antigravity-cli");
    fs::create_dir_all(&cli_root).expect("cli root");
    let conn =
        Connection::open(cli_root.join("conversation_summaries.db")).expect("open summaries");
    conn.execute_batch(
        "CREATE TABLE conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            summary TEXT NOT NULL,
            workspace_uris TEXT NOT NULL,
            last_modified_time TEXT NOT NULL
        );",
    )
    .expect("create table");
    let uris = serde_json::to_string(&[format!("file://{}", repo_dir.display())]).expect("uris");
    conn.execute(
        "INSERT INTO conversation_summaries VALUES (?1, 'summary', ?2, ?3)",
        params![conversation_id, uris, modified_time],
    )
    .expect("insert summary");
}
