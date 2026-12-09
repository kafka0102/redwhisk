//! `GrokSessionHandle` 集成测试：用假 `grok` 可执行文件扮演 ACP 服务端驱动。
//!
//! 不启真实 grok、不依赖网络与凭据。假服务端把收到的每一行 JSON-RPC 请求
//! 原样写入日志文件，便于断言 adapter 真实下发的握手 / prompt 参数。

use super::session_test_support::*;
use super::*;
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentTimelineItem, ToolCallDetail, ToolCallStatus,
};
use std::fs;

/// 回放真实 `grok 1.0.41` 工具报文样例的假 ACP 服务端
/// （取自 `docs/survey/grok-build-cli-probe-notes.md` §3.5）。
const FAKE_SERVER_TOOL_TEMPLATE: &str = r#"#!/usr/bin/env bash
log="__LOG__"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"grok-fake-1"}}\n' "$id"
      ;;
    session/prompt)
      printf '%s\n' '{"jsonrpc":"2.0","method":"_x.ai/queue/changed","params":{"entries":[],"runningPromptId":"grok-prompt-1"}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"grok-fake-1","update":{"sessionUpdate":"tool_call","toolCallId":"call-1","title":"read_file","rawInput":{"target_file":"/tmp/hello.txt"},"_meta":{"x.ai/tool":{"version":1,"name":"read_file","kind":"read","namespace":"grok_build","label":"Read","read_only":true}}},"_meta":{"promptId":"grok-prompt-1"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"_x.ai/session_notification","params":{"update":{"sessionUpdate":"tool_call_delta_chunk","tool_call_id":"call-1","tool_index":0,"name":"read_file","arguments_delta":""}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"call-1","kind":"read","title":"Read `/tmp/hello.txt`","locations":[{"path":"/tmp/hello.txt"}],"rawInput":{"variant":"ReadFile","target_file":"/tmp/hello.txt"}},"_meta":{"promptId":"grok-prompt-1"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"call-1","status":"completed","content":[{"type":"content","content":{"type":"text","text":"hello"}}],"rawOutput":{"type":"ReadFile","FileContent":{"absolute_path":"/private/tmp/hello.txt","raw_output":"hello","total_lines":1}}},"_meta":{"promptId":"grok-prompt-1"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call","toolCallId":"call-2","title":"acme_mcp__do_thing","rawInput":{"variant":"Custom","arg":1}},"_meta":{"promptId":"grok-prompt-1"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"call-2","status":"completed","rawOutput":{"type":"Custom","value":"done"}},"_meta":{"promptId":"grok-prompt-1"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"call-2","status":"completed","rawOutput":{"type":"Custom","value":"done"}},"_meta":{"promptId":"grok-prompt-1"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hello"}},"_meta":{"promptId":"grok-prompt-1"}}}'
      printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn","_meta":{"promptId":"grok-prompt-1"}}}\n' "$id"
      ;;
    *)
      printf '{"jsonrpc":"2.0","id":%s,"error":{"message":"unexpected method"}}\n' "$id"
      ;;
  esac
done
"#;

#[test]
fn starts_session_and_exposes_session_id_from_session_new() {
    let temp = tempfile::tempdir().expect("temp");
    let (binary, _log) = write_fake_grok(temp.path(), "start.log", false);

    let handle = GrokSessionHandle::start(grok_session_config(&binary, temp.path(), None))
        .expect("start grok session");

    assert_eq!(handle.thread_id().as_deref(), Some("grok-fake-1"));
    assert_eq!(handle.session_id().as_deref(), Some("grok-fake-1"));

    handle.shutdown();
}

#[test]
fn uses_session_load_for_resume_and_keeps_original_id() {
    let temp = tempfile::tempdir().expect("temp");
    let (binary, log) = write_fake_grok(temp.path(), "resume.log", false);

    let handle = GrokSessionHandle::start(grok_session_config(
        &binary,
        temp.path(),
        Some("grok-existing-session"),
    ))
    .expect("resume grok session");

    assert_eq!(handle.thread_id().as_deref(), Some("grok-existing-session"));
    let content = wait_for_log(&log, "\"method\":\"session/load\"");
    assert!(content.contains("grok-existing-session"));
    assert!(!content.contains("\"method\":\"session/new\""));

    handle.shutdown();
}

#[test]
fn resume_falls_back_to_new_session_when_load_fails() {
    let temp = tempfile::tempdir().expect("temp");
    let (binary, log) = write_fake_grok(temp.path(), "fallback.log", true);

    let handle = GrokSessionHandle::start(grok_session_config(
        &binary,
        temp.path(),
        Some("stale-session"),
    ))
    .expect("fallback to session/new");

    assert_eq!(handle.thread_id().as_deref(), Some("grok-fake-1"));
    let content = wait_for_log(&log, "\"method\":\"session/new\"");
    assert!(content.contains("\"method\":\"session/load\""));

    handle.shutdown();
}

#[test]
fn sends_prompt_with_user_text_and_model_argv() {
    let temp = tempfile::tempdir().expect("temp");
    let (binary, log) = write_fake_grok(temp.path(), "prompt.log", false);

    let handle = GrokSessionHandle::start(grok_session_config(&binary, temp.path(), None))
        .expect("start grok session");
    handle
        .send_message("hello from redwhisk".into(), Vec::new())
        .expect("send message");

    let content = wait_for_log(&log, "\"method\":\"session/prompt\"");
    assert!(content.contains("hello from redwhisk"));
    assert!(content.contains("\"sessionId\":\"grok-fake-1\""));

    handle.shutdown();
}

#[test]
fn canonicalizes_cwd_before_session_new() {
    let temp = tempfile::tempdir().expect("temp");
    let real = temp.path().join("real-project");
    fs::create_dir_all(&real).expect("real dir");
    let link = temp.path().join("linked-project");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&real, &link).expect("symlink");
    #[cfg(not(unix))]
    let link = real.clone();

    let (binary, log) = write_fake_grok(temp.path(), "cwd.log", false);
    let handle =
        GrokSessionHandle::start(grok_session_config(&binary, &link, None)).expect("start");

    let expected = fs::canonicalize(&real).expect("canonical");
    let content = wait_for_log(&log, "\"method\":\"session/new\"");
    assert!(
        content.contains(&format!("\"cwd\":\"{}\"", expected.to_string_lossy())),
        "session/new must carry canonical cwd, log:\n{content}"
    );

    handle.shutdown();
}

/// 进行中的 prompt 不返回，直到读到 `session/cancel`。用于证明取消能插进
/// 被 prompt 占住的 stdin，并且报文本身不带请求 id。
const FAKE_SERVER_CANCEL_TEMPLATE: &str = r#"#!/usr/bin/env bash
log="__LOG__"
while IFS= read -r line || [[ -n "$line" ]]; do
  [[ -z "$line" ]] && continue
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"grok-fake-1"}}\n' "$id"
      ;;
    session/prompt)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"working"}},"_meta":{"promptId":"grok-prompt-1"}}}'
      while IFS= read -r line || [[ -n "$line" ]]; do
        [[ -z "$line" ]] && continue
        printf '%s\n' "$line" >> "$log"
        if printf '%s' "$line" | grep -q '"method":"session/cancel"'; then
          break
        fi
      done
      printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"cancelled","_meta":{"promptId":"grok-prompt-1"}}}\n' "$id"
      ;;
    session/cancel)
      ;;
  esac
done
"#;

#[test]
fn cancel_running_turn_sends_notification_without_id() {
    let temp = tempfile::tempdir().expect("temp");
    let log = temp.path().join("cancel-running.log");
    let script_path = temp.path().join("fake-cancel-running.sh");
    write_script(
        &script_path,
        &FAKE_SERVER_CANCEL_TEMPLATE.replace("__LOG__", &log.to_string_lossy()),
    );
    let handle = GrokSessionHandle::start(grok_session_config(&script_path, temp.path(), None))
        .expect("start");
    handle
        .send_message("请停下来".into(), Vec::new())
        .expect("prompt starts");

    let content = wait_for_log(&log, "\"method\":\"session/prompt\"");
    assert!(content.contains("请停下来"));

    let as_trait: &dyn AgentSessionHandle = &handle;
    as_trait.cancel_turn().expect("cancel notifies ACP");

    let traffic = wait_for_log(&log, "\"method\":\"session/cancel\"");
    let cancel_line = traffic
        .lines()
        .find(|line| line.contains("\"method\":\"session/cancel\""))
        .unwrap_or("");
    assert!(
        !cancel_line.contains("\"id\""),
        "session/cancel 必须是无 id 的通知，实际：{cancel_line}"
    );
    assert!(
        cancel_line.contains("\"sessionId\":\"grok-fake-1\""),
        "取消通知必须带当前 sessionId，实际：{cancel_line}"
    );

    handle.shutdown();
}

#[test]
fn cancel_without_active_turn_is_not_a_silent_success() {
    let temp = tempfile::tempdir().expect("temp");
    let (binary, _log) = write_fake_grok(temp.path(), "cancel.log", false);
    let handle =
        GrokSessionHandle::start(grok_session_config(&binary, temp.path(), None)).expect("start");

    let as_trait: &dyn AgentSessionHandle = &handle;
    assert!(matches!(
        as_trait.cancel_turn(),
        Err(AgentSessionError::NoInterruptibleTurn)
    ));

    handle.shutdown();
}

#[test]
fn fake_server_drives_assistant_and_reasoning_stream_events() {
    let temp = tempfile::tempdir().expect("temp");
    let (binary, _log) = write_fake_grok(temp.path(), "stream.log", false);

    // 直接驱动 transport + mapper（与 session 内部装配一致），断言事件序列。
    let transport = spawn_initialized_fake_transport(&binary, temp.path());
    let session = transport
        .request(SESSION_NEW_METHOD, json!({"cwd": "/tmp", "mcpServers": []}))
        .expect("session/new");
    assert_eq!(session["sessionId"], "grok-fake-1");

    let collector = collect_events(&transport);

    transport
        .request(
            SESSION_PROMPT_METHOD,
            json!({"sessionId": "grok-fake-1", "prompt": [{"type": "text", "text": "hi"}]}),
        )
        .expect("session/prompt");

    let events = collector.events.lock().expect("events").clone();
    assert_eq!(
        summarize(&events),
        vec![
            "turn_started".to_string(),
            "reasoning".to_string(),
            "assistant_message".to_string(),
            "usage_updated".to_string(),
        ]
    );

    transport.shutdown();
}

#[test]
fn fake_server_replays_real_tool_call_lifecycle() {
    let temp = tempfile::tempdir().expect("temp");
    let log = temp.path().join("tool.log");
    let script_path = temp.path().join("fake-tool.sh");
    write_script(
        &script_path,
        &FAKE_SERVER_TOOL_TEMPLATE.replace("__LOG__", &log.to_string_lossy()),
    );

    let transport = spawn_fake_transport(&script_path, temp.path());
    let collector = collect_events(&transport);

    transport
        .request(
            SESSION_PROMPT_METHOD,
            json!({"sessionId": "grok-fake-1", "prompt": [{"type": "text", "text": "read hello.txt"}]}),
        )
        .expect("session/prompt");

    let events = collector.events.lock().expect("events").clone();
    // 完整生命周期：TurnStarted → Pending/进行中（同一卡片）→ 完成；随后未知工具
    // （含重复推送）复用同一卡片；最后助手消息。`tool_call_delta_chunk` 被忽略。
    assert_eq!(
        summarize(&events),
        vec![
            "turn_started".to_string(),
            "tool_running".to_string(),
            "tool_running".to_string(),
            "tool_completed".to_string(),
            "tool_running".to_string(),
            "tool_completed".to_string(),
            "tool_completed".to_string(),
            "assistant_message".to_string(),
        ]
    );

    let tool_calls: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::ToolCall {
                        call_id,
                        status,
                        detail,
                        ..
                    },
                ..
            } => Some((call_id.clone(), *status, detail.clone())),
            _ => None,
        })
        .collect();
    // 多次更新 / 重复推送都复用同一 call id（前端按 callId upsert，不新增卡片）。
    let read_calls: Vec<_> = tool_calls
        .iter()
        .filter(|(call_id, ..)| call_id == "call-1")
        .cloned()
        .collect();
    let unknown_calls: Vec<_> = tool_calls
        .iter()
        .filter(|(call_id, ..)| call_id == "call-2")
        .cloned()
        .collect();
    assert_eq!(read_calls.len(), 3, "{tool_calls:?}");
    assert_eq!(unknown_calls.len(), 3, "{tool_calls:?}");

    let (_, read_status, read_detail) = read_calls.last().expect("read tool").clone();
    assert_eq!(read_status, ToolCallStatus::Completed);
    match read_detail {
        ToolCallDetail::Read { path, content } => {
            assert_eq!(path, "/tmp/hello.txt");
            assert_eq!(content.as_deref(), Some("hello"));
        }
        other => panic!("unexpected detail {other:?}"),
    }

    // 未知工具（无 `_meta.x.ai/tool`）落 Unknown 兜底，保留原始输入 / 输出。
    let (_, unknown_status, unknown_detail) = unknown_calls.last().expect("unknown tool").clone();
    assert_eq!(unknown_status, ToolCallStatus::Completed);
    match unknown_detail {
        ToolCallDetail::Unknown {
            raw_input,
            raw_output,
        } => {
            assert!(raw_input
                .as_deref()
                .unwrap_or_default()
                .contains("\"arg\":1"));
            assert!(raw_output.as_deref().unwrap_or_default().contains("done"));
        }
        other => panic!("unexpected detail {other:?}"),
    }

    transport.shutdown();
}

#[test]
fn formats_unexpected_exit_error_with_stderr_tail() {
    assert_eq!(
        format_unexpected_exit_error("stdout EOF", "  "),
        "grok 进程退出：stdout EOF"
    );
    assert!(format_unexpected_exit_error("stdout EOF", "boom").contains("stderr:\nboom"));
}

#[test]
fn grok_handle_captures_early_commands_and_syncs_broadcaster_cache() {
    use crate::agent::acp_commands::AgentSlashCommandCache;
    use crate::types::agent_profile::AgentType;
    use crate::types::agent_slash_command::AgentSlashCommandSource;

    let temp = tempfile::tempdir().expect("temp");
    let (binary, _log) = write_fake_template(
        temp.path(),
        "grok-cmds.log",
        r#"#!/usr/bin/env bash
log="__LOG__"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$method" in
    initialize)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}\n' "$id"
      ;;
    session/new)
      printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"grok-c-1","update":{"sessionUpdate":"available_commands_update","availableCommands":[{"name":"mcp_search","description":"Search MCP","input":{"hint":"q"}}]}}}\n'
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"grok-c-1"}}\n' "$id"
      ;;
  esac
done
"#,
    );
    let cfg = grok_session_config(&binary, temp.path(), None);
    let cache = AgentSlashCommandCache::new();
    let cache_ref = cache.clone();
    cfg.broadcaster
        .set_available_commands_handler(move |agent_type, project_id, commands| {
            cache_ref.update(agent_type, project_id, commands.to_vec());
        });

    let handle = GrokSessionHandle::start(cfg).expect("start grok");
    let trait_handle: &dyn AgentSessionHandle = &handle;
    let live = trait_handle.available_slash_commands();
    assert_eq!(live.len(), 1);
    assert_eq!(live[0].name, "mcp_search");
    assert_eq!(live[0].input_hint.as_deref(), Some("q"));
    assert_eq!(live[0].source, AgentSlashCommandSource::LiveSession);

    let cached = cache
        .get(AgentType::Grok, handle.config.project_id)
        .expect("grok cache updated");
    assert_eq!(cached[0].name, "mcp_search");
    assert_eq!(cached[0].source, AgentSlashCommandSource::CachedSession);
    handle.shutdown();
}

#[test]
fn grok_backfill_early_commands_preserves_live_update_and_backfills_when_absent() {
    use super::super::models::backfill_early_commands;
    use crate::agent::acp_commands::EarlyAcpCommandsCollector;

    let temp = tempfile::tempdir().expect("temp");
    let cfg = grok_session_config(temp.path(), temp.path(), None);
    let run_case = |sid: &str, live: Option<&[&str]>| -> (Option<AgentStreamEvent>, Vec<String>) {
        let collector = EarlyAcpCommandsCollector::new();
        let make_payload = |names: &[&str]| {
            let items: Vec<Value> = names.iter().map(|n| json!({ "name": n })).collect();
            json!({
                "sessionId": sid,
                "update": { "sessionUpdate": "available_commands_update", "availableCommands": items }
            })
        };
        collector.record_notification("session/update", &make_payload(&["cmd-early"]));
        let state = Arc::new(Mutex::new(SessionState {
            session_id: Some(sid.to_string()),
            available_models: Vec::new(),
            mapper: GrokStreamMapper::new(),
        }));
        if let Some(names) = live {
            handle_notification(&state, &cfg, "session/update", &make_payload(names));
        }
        let event = backfill_early_commands(&collector, &state, sid);
        let stored = state
            .lock()
            .unwrap()
            .mapper
            .available_slash_commands()
            .into_iter()
            .map(|c| c.name)
            .collect();
        (event, stored)
    };

    assert_eq!(
        run_case("grok-r1", Some(&["cmd-live"])),
        (None, vec!["cmd-live".into()])
    );
    assert_eq!(run_case("grok-r2", Some(&[])), (None, Vec::new()));

    let (event, stored) = run_case("grok-r3", None);
    assert!(matches!(
        event,
        Some(AgentStreamEvent::AvailableCommandsUpdated { ref commands })
            if commands.len() == 1 && commands[0].name == "cmd-early"
    ));
    assert_eq!(stored, vec!["cmd-early".to_string()]);
}
