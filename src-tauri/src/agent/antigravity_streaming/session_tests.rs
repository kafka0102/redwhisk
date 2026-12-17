//! Antigravity 结构化会话核心测试：canonical cwd 握手、多轮流式/工具/用量、并发拦截、未知反向请求与崩溃收尾。

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::session::AntigravitySessionHandle;
use super::session_test_support::{
    base_config, timeline_texts, turn_completed_count, wait_until, write_script,
};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, SessionTokenMerge, ToolCallDetail, ToolCallStatus,
};

const MULTI_TURN_ACP: &str = r#"#!/usr/bin/env bash
log="__LOG__"
printf 'ARGV:%s\n' "$*" >> "$log"
turn=0
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1,"agentCapabilities":{"promptCapabilities":{"image":true}}}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"ag-sess-1"}}\n' "$id"
      ;;
    session/prompt)
      turn=$((turn + 1))
      if [[ "$turn" -eq 1 ]]; then
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"usage_update","used":12000,"size":200000}}}'
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_thought_chunk","messageId":"th-1","content":{"type":"text","text":"think step"}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call","toolCallId":"call-1","title":"Run tests","kind":"execute","status":"in_progress","rawInput":{"command":"cargo test"}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"call-1","status":"completed","rawOutput":{"output":"ok","exitCode":0}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","messageId":"msg-1","content":{"type":"text","text":"Hello "}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","messageId":"msg-1","content":{"type":"text","text":"world"}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","id":99,"method":"vendor/unknown_hook","params":{"x":1}}'
        IFS= read -r hook_reply || exit 0
        printf 'HOOK_REPLY:%s\n' "$hook_reply" >> "$log"
        printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn","usage":{"inputTokens":26707,"outputTokens":112,"cachedReadTokens":22420,"cachedWriteTokens":0,"totalTokens":49239}}}\n' "$id"
      else
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","messageId":"msg-2","content":{"type":"text","text":"Second reply"}}}}'
        printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$id"
      fi
      ;;
  esac
done
"#;

#[test]
fn canonical_cwd_multi_turn_stream_tools_usage_and_unknown_reverse_request() {
    let temp = tempfile::tempdir().expect("temp");
    let real_dir = temp.path().join("real-workspace");
    fs::create_dir_all(&real_dir).expect("create real dir");
    let symlink_dir = temp.path().join("link-workspace");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&real_dir, &symlink_dir).expect("create symlink");
    let expected_cwd = fs::canonicalize(&real_dir)
        .expect("canonical")
        .to_string_lossy()
        .into_owned();

    let log_path = temp.path().join("multi.log");
    let binary = write_script(
        temp.path(),
        "fake-agy-multi.sh",
        &MULTI_TURN_ACP.replace("__LOG__", &log_path.to_string_lossy()),
    );
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, &symlink_dir, Arc::clone(&event_log)))
            .expect("start antigravity session");

    assert_eq!(handle.thread_id().as_deref(), Some("ag-sess-1"));

    handle.send_message("first prompt".into()).expect("turn 1");
    let events_t1 = wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 1
    });

    assert!(events_t1.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ThreadStarted { thread_id } if thread_id == "ag-sess-1"
    )));
    assert!(events_t1
        .iter()
        .any(|event| matches!(event, AgentStreamEvent::TurnStarted { .. })));
    assert_eq!(
        timeline_texts(&events_t1, "user"),
        vec!["first prompt".to_string()]
    );
    assert_eq!(
        timeline_texts(&events_t1, "reasoning"),
        vec!["think step".to_string()]
    );
    assert_eq!(
        timeline_texts(&events_t1, "assistant")
            .last()
            .map(String::as_str),
        Some("Hello world")
    );
    assert!(events_t1.iter().any(|event| matches!(
        event,
        AgentStreamEvent::Timeline {
            item: AgentTimelineItem::ToolCall {
                call_id,
                status: ToolCallStatus::Completed,
                detail: ToolCallDetail::Shell { command, .. },
                ..
            },
            ..
        } if call_id == "call-1" && command == "cargo test"
    )));
    assert!(events_t1.iter().any(|event| matches!(
        event,
        AgentStreamEvent::UsageUpdated { usage }
            if usage.context_window_used_tokens == Some(12_000)
                && usage.context_window_max_tokens == Some(200_000)
    )));
    let completed_usage = events_t1
        .iter()
        .find_map(|event| match event {
            AgentStreamEvent::TurnCompleted {
                usage: Some(usage),
                stop_reason: Some(reason),
                ..
            } if reason == "end_turn" => Some(usage.clone()),
            _ => None,
        })
        .expect("turn 1 usage");
    assert_eq!(completed_usage.session_token_input, Some(26_707));
    assert_eq!(completed_usage.session_token_output, Some(112));
    assert_eq!(completed_usage.session_token_cache, Some(22_420));
    assert_eq!(
        completed_usage.session_token_merge,
        SessionTokenMerge::TurnCommit
    );
    assert_eq!(completed_usage.context_window_used_tokens, Some(12_000));
    assert_eq!(completed_usage.context_window_max_tokens, Some(200_000));

    handle.send_message("second prompt".into()).expect("turn 2");
    let events_t2 = wait_until(Duration::from_secs(5), &event_log, |events| {
        turn_completed_count(events) >= 2
    });
    assert_eq!(
        timeline_texts(&events_t2, "assistant")
            .last()
            .map(String::as_str),
        Some("Second reply")
    );

    let traffic = fs::read_to_string(&log_path).expect("log");
    assert!(traffic.contains("ARGV:acp\n"), "traffic:\n{traffic}");
    assert!(
        traffic.contains(&format!("\"cwd\":\"{expected_cwd}\"")),
        "session/new must pass canonical cwd {expected_cwd}, actual:\n{traffic}"
    );
    let hook_reply = traffic
        .lines()
        .find(|line| line.starts_with("HOOK_REPLY:"))
        .expect("unknown reverse request must receive JSON-RPC error");
    assert!(hook_reply.contains("\"id\":99"), "{hook_reply}");
    assert!(hook_reply.contains("-32601"), "{hook_reply}");

    handle.shutdown();
}

const CRASH_ACP: &str = r#"#!/usr/bin/env bash
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"ag-crash-1"}}\n' "$id"
      ;;
    session/prompt)
      printf 'fatal panic on stderr\n' >&2
      exit 1
      ;;
  esac
done
"#;

#[test]
fn unexpected_child_exit_during_prompt_emits_turn_failed_with_stderr() {
    let temp = tempfile::tempdir().expect("temp");
    let binary = write_script(temp.path(), "fake-crash.sh", CRASH_ACP);
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    handle.send_message("trigger crash".into()).expect("send");
    let events = wait_until(Duration::from_secs(5), &event_log, |events| {
        events
            .iter()
            .any(|event| matches!(event, AgentStreamEvent::TurnFailed { .. }))
    });
    let failed_count = events
        .iter()
        .filter(|event| matches!(event, AgentStreamEvent::TurnFailed { .. }))
        .count();
    assert_eq!(failed_count, 1, "must emit exactly one TurnFailed");
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::TurnFailed { error, .. } if error.contains("fatal panic on stderr")
    )));
    handle.shutdown();
}

const HOLD_ACP: &str = r#"#!/usr/bin/env bash
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"ag-hold-1"}}\n' "$id"
      ;;
    session/prompt)
      sleep 30
      ;;
  esac
done
"#;

#[test]
fn second_prompt_is_rejected_while_first_turn_is_running() {
    let temp = tempfile::tempdir().expect("temp");
    let binary = write_script(temp.path(), "fake-hold.sh", HOLD_ACP);
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let handle =
        AntigravitySessionHandle::start(base_config(&binary, temp.path(), Arc::clone(&event_log)))
            .expect("start");

    handle.send_message("turn 1".into()).expect("first prompt");
    let error = handle.send_message("turn 2".into()).expect_err("busy");
    assert!(error.to_string().contains("already active"), "{error}");
    handle.shutdown();
}

#[test]
fn captures_available_commands_update_on_handle_and_broadcaster_cache() {
    use crate::agent::acp_commands::AgentSlashCommandCache;
    use crate::agent::session_handle::AgentSessionHandle;
    use crate::types::agent_profile::AgentType;
    use crate::types::agent_slash_command::AgentSlashCommandSource;

    const COMMANDS_ACP: &str = r#"#!/usr/bin/env bash
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ag-cmd-1","update":{"sessionUpdate":"available_commands_update","availableCommands":[{"name":"review","description":"Review diff"}]}}}\n'
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"ag-cmd-1"}}\n' "$id"
      ;;
  esac
done
"#;

    let temp = tempfile::tempdir().expect("temp");
    let binary = write_script(temp.path(), "fake-cmds.sh", COMMANDS_ACP);
    let event_log = Arc::new(Mutex::new(Vec::<AgentStreamEvent>::new()));
    let cfg = base_config(&binary, temp.path(), Arc::clone(&event_log));
    let project_id = cfg.project_id;
    let cache = AgentSlashCommandCache::new();
    let cache_ref = cache.clone();
    cfg.broadcaster
        .set_available_commands_handler(move |agent_type, project_id, commands| {
            cache_ref.update(agent_type, project_id, commands.to_vec());
        });

    let handle = AntigravitySessionHandle::start(cfg).expect("start");
    let trait_handle: &dyn AgentSessionHandle = &handle;
    let live = trait_handle.available_slash_commands();
    assert_eq!(live.len(), 1);
    assert_eq!(live[0].name, "review");
    assert_eq!(live[0].source, AgentSlashCommandSource::LiveSession);

    let cached = cache
        .get(AgentType::Antigravity, project_id)
        .expect("cached via broadcaster");
    assert_eq!(cached[0].name, "review");
    assert_eq!(cached[0].source, AgentSlashCommandSource::CachedSession);
    handle.shutdown();
}

#[test]
fn backfill_early_commands_preserves_live_update_and_backfills_when_absent() {
    use serde_json::json;
    use std::collections::HashMap;

    use super::catalog::AntigravityCatalog;
    use super::detached_continuation::DetachedContinuationState;
    use super::event_mapper::AntigravityStreamMapper;
    use super::session_control::backfill_early_commands;
    use super::session_runtime::{handle_notification, SessionState};
    use super::subagent_watcher::SubagentTracker;
    use super::transient_retry::TransientTurnState;
    use crate::agent::acp_commands::EarlyAcpCommandsCollector;

    let temp = tempfile::tempdir().expect("temp");
    let make_state = |session_id: &str| {
        let mut mapper = AntigravityStreamMapper::new();
        mapper.set_parent_session_id(session_id.to_string());
        Arc::new(Mutex::new(SessionState {
            session_id: Some(session_id.to_string()),
            current_mode_id: None,
            full_access_override: false,
            catalog: AntigravityCatalog::default(),
            mapper,
            transient: TransientTurnState::default(),
            detached: DetachedContinuationState::default(),
            pending_permissions: HashMap::new(),
            subagents: SubagentTracker::default(),
            watcher: None,
        }))
    };

    // 1. Live update arrived after permanent handler registration must not be overwritten by cmd-early.
    let collector_live = EarlyAcpCommandsCollector::new();
    collector_live.record_notification(
        "session/update",
        &json!({
            "sessionId": "ag-race-1",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [{ "name": "cmd-early" }]
            }
        }),
    );
    let state_live = make_state("ag-race-1");
    let cfg_live = base_config(temp.path(), temp.path(), Arc::new(Mutex::new(Vec::new())));
    handle_notification(
        &state_live,
        &cfg_live,
        "session/update",
        &json!({
            "sessionId": "ag-race-1",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [{ "name": "cmd-live" }]
            }
        }),
    );
    assert_eq!(
        backfill_early_commands(&collector_live, &state_live, "ag-race-1"),
        None
    );
    let cmds_live = state_live.lock().unwrap().mapper.available_slash_commands();
    assert_eq!(cmds_live.len(), 1);
    assert_eq!(cmds_live[0].name, "cmd-live");

    // 2. Explicit empty live update also blocks stale cmd-early backfill.
    let collector_cleared = EarlyAcpCommandsCollector::new();
    collector_cleared.record_notification(
        "session/update",
        &json!({
            "sessionId": "ag-race-2",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [{ "name": "cmd-early" }]
            }
        }),
    );
    let state_cleared = make_state("ag-race-2");
    handle_notification(
        &state_cleared,
        &cfg_live,
        "session/update",
        &json!({
            "sessionId": "ag-race-2",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": []
            }
        }),
    );
    assert_eq!(
        backfill_early_commands(&collector_cleared, &state_cleared, "ag-race-2"),
        None
    );
    assert!(state_cleared
        .lock()
        .unwrap()
        .mapper
        .available_slash_commands()
        .is_empty());

    // 3. When permanent handler received no commands update, cmd-early is backfilled.
    let collector_early = EarlyAcpCommandsCollector::new();
    collector_early.record_notification(
        "session/update",
        &json!({
            "sessionId": "ag-race-3",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [{ "name": "cmd-early" }]
            }
        }),
    );
    let state_early = make_state("ag-race-3");
    let event = backfill_early_commands(&collector_early, &state_early, "ag-race-3")
        .expect("backfill event when no live update arrived");
    assert!(matches!(
        event,
        AgentStreamEvent::AvailableCommandsUpdated { ref commands }
            if commands.len() == 1 && commands[0].name == "cmd-early"
    ));
    let cmds_early = state_early
        .lock()
        .unwrap()
        .mapper
        .available_slash_commands();
    assert_eq!(cmds_early.len(), 1);
    assert_eq!(cmds_early[0].name, "cmd-early");
}
