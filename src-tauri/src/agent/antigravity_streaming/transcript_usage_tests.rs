use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::Connection;
use serde_json::json;

use super::super::session::AntigravitySessionHandle;
use super::super::session_subagent_test_support::{
    has_roster_status, init_cli_db, upsert_child, write_flex_acp_wrapper,
};
use super::super::session_test_support::{base_config, turn_completed_count, wait_until};
use super::*;
use crate::agent::antigravity_streaming::usage::{
    usage_from_tree_snapshot, AntigravityUsageTracker,
};
use crate::agent::session_handle::AgentSessionHandle;
use crate::agent::session_token_usage::persist_session_token_usage_with;
use crate::agent::session_token_usage::SessionTokenAccumulator;
use crate::db::agent_session_repository::AgentSessionRepository;
use crate::db::migrations::MigrationRunner;
use crate::types::agent_session_stream::{
    AgentStreamEvent, SessionTokenMerge, SubagentRosterStatus,
};

fn disc(id: &str) -> DiscoveredSubagent {
    DiscoveredSubagent {
        conversation_id: id.to_string(),
        parent_conversation_id: "root".to_string(),
        depth: 1,
        title: None,
        agent_name: None,
        is_running: false,
        last_modified_time: String::new(),
    }
}

fn transcript_file(cli_dir: &Path, cid: &str, name: &str) -> PathBuf {
    let dir = cli_dir
        .join("brain")
        .join(cid)
        .join(".system_generated")
        .join("logs");
    fs::create_dir_all(&dir).expect("create logs dir");
    dir.join(name)
}

fn append_bytes(path: &Path, data: &[u8]) {
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .expect("open append");
    file.write_all(data).expect("write append");
}

fn setup_session_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open memory db");
    MigrationRunner::default().run(&conn).expect("migrations");
    conn.execute(
        "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
         VALUES (1, 'RedWhisk', '/tmp', 1, 1)",
        [],
    )
    .expect("project");
    conn.execute(
        "INSERT INTO agent_profiles (id, name, agent_type, command, scope, project_id, mode, dangerous, default_skill, prompt_template, del)
         VALUES (12, 'Antigravity', 'antigravity', 'agy', 'global', NULL, 'full-access', 1, '', '', 0)",
        [],
    )
    .expect("profile");
    conn.execute(
        "INSERT INTO agent_sessions (
           id, project_id, number, issue_id, title, agent_profile_id, status, attention,
           working_dir, command_snapshot, prompt_snapshot, workspace_mode,
           target_branch, workspace_branch, workspace_path,
           worktree_root_path, log_path, list_inserted_at, last_active_at, started_at,
           closed_at, del
         ) VALUES (
           529, 1, 529, NULL, NULL, 12, 'running', 'none',
           '/tmp', '', '', 'current_branch',
           NULL, NULL, '/tmp',
           NULL, '/tmp/529.jsonl', 1, 1, 1,
           NULL, 0
         )",
        [],
    )
    .expect("session");
    conn
}

#[test]
fn tail_reads_incrementally_handles_half_lines_truncation_fallback_and_unsafe_ids() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let cli_dir = tmp.path();

    for unsafe_id in ["", "   ", "../escape", "a/b", "a\\b", "bad\0id"] {
        assert!(!is_safe_conversation_id(unsafe_id));
        assert!(resolve_transcript_path(cli_dir, unsafe_id).is_none());
    }

    let mut tracker = AntigravityTreeUsageTracker::default();
    let p_root = transcript_file(cli_dir, "root-sess", "transcript.jsonl");
    append_bytes(
        &p_root,
        br#"{"type":"USER_INPUT","content":"hello"}
{"type":"GENERIC","text":"ignored"}
"#,
    );
    assert_eq!(tracker.poll_snapshot(cli_dir, "root-sess", &[]), None);

    append_bytes(
        &p_root,
        br#"{"type":"PLANNER_RESPONSE","input_tokens":1000,"output_tokens":200,"cache_read_tokens":5000,"cache_write_tokens":50}
not-valid-json
{"type":"CHECKPOINT","input_tokens":300,"output_tokens":40,"cache_read_tokens":1000}
{"type":"PLANNER_RESPONSE","input_tokens":77,"#,
    );
    assert_eq!(
        tracker.poll_snapshot(cli_dir, "root-sess", &[]),
        Some(SessionTokenUsage {
            input: 1350,
            output: 240,
            cache: 6000,
        })
    );

    append_bytes(
        &p_root,
        br#""output_tokens":10,"cache_read_tokens":200,"cache_creation_tokens":23}
"#,
    );
    assert_eq!(
        tracker.poll_snapshot(cli_dir, "root-sess", &[]),
        Some(SessionTokenUsage {
            input: 1450,
            output: 250,
            cache: 6200,
        })
    );

    // 文件截断重写后应从头幂等重建，不保留旧行残余。
    fs::write(
        &p_root,
        br#"{"type":"PLANNER_RESPONSE","input_tokens":90,"output_tokens":15,"cache_read_tokens":300}
"#,
    )
    .expect("rewrite truncated");
    assert_eq!(
        tracker.poll_snapshot(cli_dir, "root-sess", &[]),
        Some(SessionTokenUsage {
            input: 90,
            output: 15,
            cache: 300,
        })
    );

    // 缺失 transcript.jsonl 时回退 transcript_full.jsonl。
    let p_full = transcript_file(cli_dir, "full-only", "transcript_full.jsonl");
    fs::write(
        &p_full,
        br#"{"type":"PLANNER_RESPONSE","input_tokens":500,"output_tokens":80,"cache_read_tokens":1200}
"#,
    )
    .expect("write full fallback");
    let mut fallback_tracker = AntigravityTreeUsageTracker::default();
    assert_eq!(
        fallback_tracker.poll_snapshot(cli_dir, "full-only", &[]),
        Some(SessionTokenUsage {
            input: 500,
            output: 80,
            cache: 1200,
        })
    );
}

#[test]
fn tree_tracker_aggregates_root_children_and_grandchildren_without_regression() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let cli_dir = tmp.path();

    fs::write(
        transcript_file(cli_dir, "root", "transcript.jsonl"),
        br#"{"type":"PLANNER_RESPONSE","input_tokens":92526,"output_tokens":13900,"cache_read_tokens":431811}
"#,
    )
    .expect("root");
    fs::write(
        transcript_file(cli_dir, "child-1", "transcript.jsonl"),
        br#"{"type":"PLANNER_RESPONSE","input_tokens":404802,"output_tokens":30959,"cache_read_tokens":4186744}
"#,
    )
    .expect("child-1");
    fs::write(
        transcript_file(cli_dir, "child-2", "transcript.jsonl"),
        br#"{"type":"PLANNER_RESPONSE","input_tokens":245112,"output_tokens":31674,"cache_read_tokens":2560539}
"#,
    )
    .expect("child-2");
    fs::write(
        transcript_file(cli_dir, "grandchild-1", "transcript.jsonl"),
        br#"{"type":"PLANNER_RESPONSE","input_tokens":50000,"output_tokens":4000,"cache_read_tokens":500000}
"#,
    )
    .expect("grandchild-1");

    let mut tracker = AntigravityTreeUsageTracker::default();
    let descs = vec![disc("child-1"), disc("child-2"), disc("grandchild-1")];
    let expected = SessionTokenUsage {
        input: 92526 + 404802 + 245112 + 50000,
        output: 13900 + 30959 + 31674 + 4000,
        cache: 431811 + 4186744 + 2560539 + 500000,
    };

    assert_eq!(
        tracker.poll_if_changed(cli_dir, "root", &descs),
        Some(expected)
    );
    assert_eq!(tracker.poll_if_changed(cli_dir, "root", &descs), None);

    // 子孙从发现列表中消失时，已追踪节点仍保留，总量绝不回退。
    assert_eq!(tracker.poll_snapshot(cli_dir, "root", &[]), Some(expected));
}

#[test]
fn tree_snapshot_merges_with_accumulator_without_double_counting_and_preserves_window() {
    let conn = setup_session_db();
    let repo = AgentSessionRepository::new(&conn);
    let mut acc = SessionTokenAccumulator::default();
    let mut tracker = AntigravityUsageTracker::default();

    tracker.on_usage_update(&json!({
        "sessionUpdate": "usage_update",
        "used": 18000,
        "size": 1048576
    }));

    // 1. 运行中多次树快照 Overwrite 推进。
    for snap in [
        SessionTokenUsage {
            input: 1000,
            output: 200,
            cache: 5000,
        },
        SessionTokenUsage {
            input: 3500,
            output: 700,
            cache: 20000,
        },
    ] {
        let ev = AgentStreamEvent::UsageUpdated {
            usage: usage_from_tree_snapshot(snap),
        };
        assert!(persist_session_token_usage_with(&repo, 529, &ev, &mut acc).expect("persist"));
    }
    assert_eq!(
        repo.read_session_token_usage(529).expect("read"),
        Some((Some(3500), Some(700), Some(20000)))
    );

    // 2. Turn 结算：tree_snapshot 包含子智能体且大于单轮 ACP，走 Overwrite 不双算且保留窗口。
    let tree_after_sub = SessionTokenUsage {
        input: 92526 + 404802,
        output: 13900 + 30959,
        cache: 431811 + 4186744,
    };
    let completed_usage = tracker
        .on_prompt_result_with_tree_snapshot(
            &json!({
                "stopReason": "end_turn",
                "usage": {
                    "inputTokens": 92526,
                    "outputTokens": 13900,
                    "cachedReadTokens": 431811,
                    "cachedWriteTokens": 0,
                    "totalTokens": 538237
                }
            }),
            Some(tree_after_sub),
        )
        .expect("completed usage");
    assert_eq!(
        completed_usage.session_token_merge,
        SessionTokenMerge::Overwrite
    );
    assert_eq!(completed_usage.context_window_used_tokens, Some(18000));
    assert_eq!(completed_usage.context_window_max_tokens, Some(1048576));
    let tc_ev = AgentStreamEvent::TurnCompleted {
        turn_id: Some("t1".into()),
        usage: Some(completed_usage),
        stop_reason: Some("end_turn".into()),
        subtype: None,
    };
    assert!(persist_session_token_usage_with(&repo, 529, &tc_ev, &mut acc).expect("persist tc"));
    assert_eq!(
        repo.read_session_token_usage(529).expect("read"),
        Some((Some(497328), Some(44859), Some(4618555)))
    );

    // 3. 若首轮末步尚未刷盘（tree < acp），按分量 max 兜底不回退。
    let fallback_max = tracker
        .on_prompt_result_with_tree_snapshot(
            &json!({
                "stopReason": "end_turn",
                "usage": { "inputTokens": 500000, "outputTokens": 50000, "cachedReadTokens": 5000000 }
            }),
            Some(tree_after_sub),
        )
        .expect("fallback max");
    assert_eq!(fallback_max.session_token_input, Some(500000));
    assert_eq!(fallback_max.session_token_output, Some(50000));
    assert_eq!(fallback_max.session_token_cache, Some(5000000));

    // 4. 缺失本地 tree_snapshot 时退回 ACP TurnCommit，且 cachedReadTokens > inputTokens 不归零。
    let pure_acp = tracker
        .on_prompt_result_with_tree_snapshot(
            &json!({
                "stopReason": "end_turn",
                "usage": { "inputTokens": 8000, "outputTokens": 300, "cachedReadTokens": 90000 }
            }),
            None,
        )
        .expect("pure acp");
    assert_eq!(pure_acp.session_token_merge, SessionTokenMerge::TurnCommit);
    assert_eq!(pure_acp.session_token_input, Some(8000));
}

#[test]
fn handle_streams_live_tree_usage_handles_cancel_and_counts_resumed_history() {
    let dir = tempfile::tempdir().expect("tempdir");
    let log_path = dir.path().join("rpc.jsonl");
    let binary = write_flex_acp_wrapper(dir.path(), "fake-agy-tree.sh", &log_path, &[]);
    let (cli_dir, conn) = init_cli_db(dir.path());
    let events_1 = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, dir.path(), Arc::clone(&events_1)))
            .expect("start handle");

    // 先测：运行中产生主+子 transcript 用量，随后主动取消 Turn，已产生用量依然落到 UsageUpdated。
    fs::write(
        transcript_file(&cli_dir, "parent-sess-1", "transcript.jsonl"),
        br#"{"type":"PLANNER_RESPONSE","input_tokens":12000,"output_tokens":900,"cache_read_tokens":80000}
"#,
    )
    .expect("parent tr");
    upsert_child(
        &conn,
        "child-u-1",
        "parent-sess-1",
        Some("Worker"),
        None,
        "CASCADE_RUN_STATUS_RUNNING",
        1,
        0,
        "01",
    );
    fs::write(
        transcript_file(&cli_dir, "child-u-1", "transcript.jsonl"),
        br#"{"type":"PLANNER_RESPONSE","input_tokens":5000,"output_tokens":400,"cache_read_tokens":40000}
"#,
    )
    .expect("child tr");

    handle
        .send_message("wait_cancel".into())
        .expect("cancel turn");
    wait_until(Duration::from_secs(3), &events_1, |evts| {
        evts.iter().any(|e| {
            matches!(
                e,
                AgentStreamEvent::UsageUpdated { usage }
                    if usage.session_token_input == Some(17000)
                        && usage.session_token_output == Some(1300)
                        && usage.session_token_cache == Some(120000)
                        && usage.context_window_used_tokens.is_none()
                        && usage.context_window_max_tokens.is_none()
                        && usage.session_token_merge == SessionTokenMerge::Overwrite
            )
        })
    });
    handle.cancel_turn().expect("cancel");
    wait_until(Duration::from_secs(2), &events_1, |evts| {
        evts.iter()
            .any(|e| matches!(e, AgentStreamEvent::TurnCanceled { .. }))
    });
    handle.shutdown();

    // 再测：续接会话时，preexisting_idle 历史子智能体也会被纳入整棵会话树总量。
    upsert_child(
        &conn,
        "child-u-1",
        "parent-sess-1",
        Some("Worker"),
        None,
        "CASCADE_RUN_STATUS_IDLE",
        0,
        0,
        "02",
    );
    let events_2 = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let mut cfg2 = base_config(&binary, dir.path(), Arc::clone(&events_2));
    cfg2.resume_session_id = Some("parent-sess-1".into());
    let resumed = AntigravitySessionHandle::start(cfg2).expect("start resumed");
    resumed.send_message("run next".into()).expect("turn");
    let finished = wait_until(Duration::from_secs(3), &events_2, |evts| {
        turn_completed_count(evts) >= 1
    });
    let completed_usage = finished
        .iter()
        .find_map(|e| match e {
            AgentStreamEvent::TurnCompleted {
                usage: Some(usage), ..
            } => Some(usage),
            _ => None,
        })
        .expect("resumed completed usage");
    assert_eq!(completed_usage.session_token_input, Some(17000));
    assert_eq!(completed_usage.session_token_output, Some(1300));
    assert_eq!(completed_usage.session_token_cache, Some(120000));
    assert_eq!(
        completed_usage.session_token_merge,
        SessionTokenMerge::Overwrite
    );
    assert!(!has_roster_status(
        &finished,
        "child-u-1",
        SubagentRosterStatus::Running
    ));
    resumed.shutdown();
}
