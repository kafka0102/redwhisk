//! Antigravity `request_permission` 前置尾帧刷出与 `detached_continuation` 边界隔离测试。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;

use super::catalog::AntigravityCatalog;
use super::detached_continuation::{
    observe_parent_notification_lifecycle, DetachedContinuationState,
};
use super::event_mapper::{AntigravityStreamMapper, METHOD_SESSION_UPDATE};
use super::session::AntigravitySessionHandle;
use super::session_runtime::SessionState;
use super::session_test_support::{
    assert_sink_envelopes_valid, base_config, install_sink_and_log, sink_assistant_items,
    write_script,
};
use super::subagent_watcher::{SubagentTracker, SubagentWatcher};
use super::transient_retry::{RetryCoordinator, TransientTurnState};
use super::transport::AntigravityStreamingTransport;
use crate::agent::acp_session_flush::AcpSessionEmitter;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session::AgentPermissionDecision;
use crate::types::agent_session_stream::AgentStreamEvent;

#[test]
fn fake_antigravity_request_permission_flushes_tail_before_card_and_resumes_turn() {
    const FAKE_AGY_PERM_PY: &str = r#"#!/usr/bin/env python3
import json, sys, threading, time
log_path = "__LOG__"
io_lock = threading.Lock()
def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()
pending_prompt_id = None
def handle_prompt(msg_id):
    global pending_prompt_id
    pending_prompt_id = msg_id
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-perm-th", "update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-p", "content": {"type": "text", "text": "perm-1"}}}})
    time.sleep(0.002)
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-perm-th", "update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-p", "content": {"type": "text", "text": "+perm-2"}}}})
    send({"jsonrpc": "2.0", "id": 41, "method": "session/request_permission", "params": {"sessionId": "ag-perm-th", "toolCall": {"toolCallId": "call-p", "title": "Read secret", "kind": "read", "status": "pending"}, "options": [{"optionId": "opt-allow-once", "name": "Allow once", "kind": "allow_once"}]}})
for raw in sys.stdin:
    raw = raw.strip()
    if not raw: continue
    msg = json.loads(raw)
    if "method" not in msg:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(raw + "\n")
        if pending_prompt_id is not None:
            send({"jsonrpc": "2.0", "id": pending_prompt_id, "result": {"stopReason": "end_turn"}})
            pending_prompt_id = None
        continue
    m, mid = msg.get("method"), msg.get("id")
    if m == "initialize":
        send({"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": 1}})
    elif m == "session/new":
        send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": "ag-perm-th"}})
    elif m == "session/prompt":
        threading.Thread(target=handle_prompt, args=(mid,), daemon=True).start()
"#;
    let temp = tempfile::tempdir().expect("temp");
    let wire_log = temp.path().join("agy-perm-wire.log");
    let disk_log = temp.path().join("agy-perm-broadcaster.jsonl");
    let binary = write_script(
        temp.path(),
        "fake-agy-perm-flush.py",
        &FAKE_AGY_PERM_PY.replace("__LOG__", &wire_log.to_string_lossy()),
    );
    let broadcaster = AgentEventBroadcaster::new();
    let sink = install_sink_and_log(&broadcaster, 94, &disk_log);
    let mut cfg = base_config(&binary, temp.path(), Arc::new(Mutex::new(Vec::new())));
    cfg.project_id = 2;
    cfg.session_id = 94;
    cfg.broadcaster = broadcaster;
    let handle = AntigravitySessionHandle::start(cfg).expect("start agy");
    handle.send_message("trigger perm".into()).expect("send");

    let deadline_perm = Instant::now() + Duration::from_secs(3);
    loop {
        let cur = sink.lock().expect("sink").clone();
        if let Some(idx) = cur
            .iter()
            .position(|env| matches!(env.event, AgentStreamEvent::PermissionRequested { .. }))
        {
            assert!(
                sink_assistant_items(&cur[..idx])
                    .iter()
                    .any(|t| t == "perm-1+perm-2"),
                "PermissionRequested 前必须先刷出 80ms 窗口内聚合尾帧: {cur:?}"
            );
            break;
        }
        assert!(
            Instant::now() < deadline_perm,
            "等待 PermissionRequested 超时: {cur:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }

    AgentSessionHandle::respond_permission(&handle, "41", AgentPermissionDecision::Accept)
        .expect("accept perm");
    let deadline_done = Instant::now() + Duration::from_secs(3);
    while !sink
        .lock()
        .expect("sink")
        .iter()
        .any(|env| matches!(env.event, AgentStreamEvent::TurnCompleted { .. }))
    {
        assert!(Instant::now() < deadline_done, "审批后未收到 TurnCompleted");
        std::thread::sleep(Duration::from_millis(10));
    }
    let _ = assert_sink_envelopes_valid(&sink.lock().expect("sink"), 94, 0);
    let reply_wire = std::fs::read_to_string(&wire_log).expect("read wire log");
    assert!(
        reply_wire.contains("opt-allow-once"),
        "审批响应应正常写回进程: {reply_wire}"
    );
    handle.shutdown();
}

#[test]
fn observe_parent_notification_activates_detached_from_running_tool_call_and_ignores_missing_update(
) {
    let temp = tempfile::tempdir().expect("temp");
    let script = write_script(temp.path(), "noop-agy.sh", "#!/usr/bin/env bash\nsleep 5\n");
    let transport =
        AntigravityStreamingTransport::spawn_with_env(script.to_str().unwrap(), &[], None, &[])
            .expect("spawn");
    let cfg = base_config(&script, temp.path(), Arc::new(Mutex::new(Vec::new())));
    let mut mapper = AntigravityStreamMapper::new();
    mapper.set_parent_session_id("parent-1".into());
    let _ = mapper.begin_turn("t-det-edge".into());
    let _ = mapper.on_prompt_result_for_gen_with_tree_usage_at(
        "t-det-edge",
        mapper.active_prompt_gen(),
        &json!({ "stopReason": "end_turn" }),
        None,
        Instant::now(),
    );
    let state = Arc::new(Mutex::new(SessionState {
        session_id: Some("parent-1".into()),
        current_mode_id: None,
        full_access_override: false,
        catalog: AntigravityCatalog::default(),
        mapper,
        transient: TransientTurnState::default(),
        detached: DetachedContinuationState::default(),
        pending_permissions: HashMap::new(),
        subagents: SubagentTracker::default(),
        watcher: None,
    }));
    let emitter = AcpSessionEmitter::new(
        Arc::clone(&state),
        cfg.broadcaster.clone(),
        cfg.project_id,
        cfg.session_id,
        Some(Arc::clone(&cfg.event_log)),
    );
    let watcher = SubagentWatcher::start(
        "parent-1".into(),
        transport.clone(),
        Arc::clone(&state),
        emitter.clone(),
        cfg,
        false,
    );
    let retry = RetryCoordinator::default();

    {
        let mut guard = state.lock().expect("lock");
        let missing_update = json!({ "sessionId": "parent-1" });
        observe_parent_notification_lifecycle(
            &mut guard,
            &watcher,
            &retry,
            false,
            METHOD_SESSION_UPDATE,
            &missing_update,
            &[],
        );
        assert!(
            !guard.detached.is_active(),
            "缺少 update 字段的通知不得误激活 detached"
        );

        let tool_params = json!({
            "sessionId": "parent-1",
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "tc-det-1",
                "title": "Read file",
                "kind": "read",
                "status": "in_progress"
            }
        });
        let events = guard
            .mapper
            .on_notification(METHOD_SESSION_UPDATE, &tool_params);
        observe_parent_notification_lifecycle(
            &mut guard,
            &watcher,
            &retry,
            false,
            METHOD_SESSION_UPDATE,
            &tool_params,
            &events,
        );
        assert!(
            guard.detached.is_active(),
            "非 CollabAgent 的运行中 tool_call 必须经左支 stream_events_indicate_parent_active_work 激活 detached"
        );
    }

    watcher.stop_and_join();
    emitter.stop_and_flush();
    transport.shutdown();
}
