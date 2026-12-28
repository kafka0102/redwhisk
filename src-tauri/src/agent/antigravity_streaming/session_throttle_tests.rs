//! `AntigravitySessionHandle` 80ms 节流定时尾帧、`cancel`、`shutdown` 与 detached 心跳保活测试。

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;

use super::detached_continuation::observe_parent_notification_lifecycle;
use super::event_mapper::{AntigravityStreamMapper, METHOD_SESSION_UPDATE};
use super::session::{AntigravitySessionConfig, AntigravitySessionHandle};
use super::session_runtime::SessionState;
use super::session_test_support::{
    assert_sink_envelopes_valid, base_config, install_sink_and_log, sink_assistant_items,
    write_script,
};
use super::subagent_watcher::SubagentWatcher;
use super::transient_retry::RetryCoordinator;
use super::transport::AntigravityStreamingTransport;
use crate::agent::acp_session_flush::{AcpFlushState, AcpSessionEmitter};
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::AgentSessionHandle;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
};

fn assistant_items(events: &[AgentStreamEvent]) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for e in events {
        match e {
            AgentStreamEvent::Timeline {
                item: AgentTimelineItem::AssistantMessage { text, .. },
                ..
            } => {
                cur = text.to_string();
                out.push(cur.clone());
            }
            AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                kind: AgentTimelineDeltaKind::AssistantMessage,
                delta,
                ..
            }) => {
                cur.push_str(delta);
                out.push(cur.clone());
            }
            _ => {}
        }
    }
    out
}

fn sink_reasoning_items(envs: &[AgentStreamEventEnvelope]) -> Vec<(String, Option<u64>)> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for env in envs {
        match &env.event {
            AgentStreamEvent::Timeline {
                item:
                    AgentTimelineItem::Reasoning {
                        text, duration_ms, ..
                    },
                ..
            } => {
                cur = text.to_string();
                out.push((cur.clone(), *duration_ms));
            }
            AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                kind: AgentTimelineDeltaKind::Reasoning,
                delta,
                duration_ms,
                ..
            }) => {
                cur.push_str(delta);
                out.push((cur.clone(), *duration_ms));
            }
            _ => {}
        }
    }
    out
}

#[test]
fn detached_active_refreshes_last_activity_at_when_chunk_is_throttled() {
    let temp = tempfile::tempdir().expect("temp");
    let script = write_script(temp.path(), "noop-agy.sh", "#!/usr/bin/env bash\nsleep 5\n");
    let transport =
        AntigravityStreamingTransport::spawn_with_env(script.to_str().unwrap(), &[], None, &[])
            .expect("spawn");
    let cfg = base_config(&script, temp.path(), Arc::new(Mutex::new(Vec::new())));
    let mut mapper = AntigravityStreamMapper::new();
    mapper.set_parent_session_id("parent-1".into());
    let _ = mapper.begin_turn("t-det".into());
    let t0 = Instant::now();
    let msg = |text: &str| {
        json!({
            "sessionId": "parent-1",
            "update": { "sessionUpdate": "agent_message_chunk", "messageId": "m1", "content": { "type": "text", "text": text } }
        })
    };
    let _ = mapper.on_notification_at(METHOD_SESSION_UPDATE, &msg("head"), t0);
    let _ = mapper.on_prompt_result_for_gen_with_tree_usage_at(
        "t-det",
        mapper.active_prompt_gen(),
        &json!({ "stopReason": "end_turn" }),
        None,
        t0 + Duration::from_millis(2),
    );
    let state = Arc::new(Mutex::new(SessionState {
        session_id: Some("parent-1".into()),
        mapper,
        ..SessionState::default()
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
        transport.client(),
        Arc::clone(&state),
        emitter.clone(),
        cfg,
        false,
    );
    let retry = RetryCoordinator::default();

    {
        let mut guard = state.lock().expect("lock");
        let noise = json!({ "sessionId": "parent-1", "update": { "sessionUpdate": "usage_update", "used": 10, "size": 100 } });
        let noise_ev = guard.mapper.on_notification_at(
            METHOD_SESSION_UPDATE,
            &noise,
            t0 + Duration::from_millis(3),
        );
        observe_parent_notification_lifecycle(
            &mut guard,
            &watcher,
            &retry,
            false,
            METHOD_SESSION_UPDATE,
            &noise,
            &noise_ev,
        );
        assert!(!guard.detached.is_active(), "非产出通知不得误激活 detached");

        let (empty_due, _) = guard.flush_due_events(t0 + Duration::from_millis(84));
        assert!(empty_due.is_empty());
        assert!(
            !guard.detached.is_active(),
            "无待刷出事件时 flush_due_events 不得激活 detached"
        );

        let payload = msg("+buffered-tail");
        let events = guard.mapper.on_notification_at(
            METHOD_SESSION_UPDATE,
            &payload,
            t0 + Duration::from_millis(5),
        );
        assert!(
            events.is_empty(),
            "同窗口内 chunk 应被 80ms 节流暂存: {events:?}"
        );
        observe_parent_notification_lifecycle(
            &mut guard,
            &watcher,
            &retry,
            false,
            METHOD_SESSION_UPDATE,
            &payload,
            &events,
        );
        assert!(
            guard.detached.is_active(),
            "节流期间收到活跃 chunk 必须激活 detached"
        );
        let at_chunk = guard.detached.last_activity_at().expect("activity set");

        let (due_events, _) = guard.flush_due_events(t0 + Duration::from_millis(85));
        assert_eq!(assistant_items(&due_events), vec!["+buffered-tail"]);
        let at_flush = guard
            .detached
            .last_activity_at()
            .expect("activity refreshed");
        assert!(
            at_flush > at_chunk,
            "定时刷出尾帧时也应刷新 last_activity_at"
        );

        let _ = guard.detached.take_active();
        let _ = guard.mapper.begin_turn("t-active".into());
        let active_msg = msg("+while-active");
        let active_ev = guard.mapper.on_notification_at(
            METHOD_SESSION_UPDATE,
            &active_msg,
            t0 + Duration::from_millis(180),
        );
        observe_parent_notification_lifecycle(
            &mut guard,
            &watcher,
            &retry,
            false,
            METHOD_SESSION_UPDATE,
            &active_msg,
            &active_ev,
        );
        let _ = guard.mapper.on_notification_at(
            METHOD_SESSION_UPDATE,
            &msg("+more"),
            t0 + Duration::from_millis(185),
        );
        let (active_due, _) = guard.flush_due_events(t0 + Duration::from_millis(270));
        assert!(!active_due.is_empty());
        assert!(
            !guard.detached.is_active(),
            "活跃 turn 期间活跃通知与 flush_due_events 均不得误激活 detached"
        );
    }

    watcher.stop_and_join();
    emitter.stop_and_flush();
    transport.shutdown();
}

#[test]
fn fake_antigravity_session_flushes_tail_after_pause_on_cancel_and_on_shutdown() {
    const FAKE_AGY_THROTTLE_PY: &str = r#"#!/usr/bin/env python3
import json, sys, threading, time
io_lock = threading.Lock()
cancel_event = threading.Event()
def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()
def handle_prompt(msg_id, text):
    if text == "stall_tail":
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-th-1", "update": {"sessionUpdate": "agent_thought_chunk", "messageId": "r-1", "content": {"type": "text", "text": "r-1"}}}})
        time.sleep(0.002)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-th-1", "update": {"sessionUpdate": "agent_thought_chunk", "messageId": "r-1", "content": {"type": "text", "text": "+r-2"}}}})
        time.sleep(0.25)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-th-1", "update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-1", "content": {"type": "text", "text": "head-"}}}})
        time.sleep(0.002)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-th-1", "update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-1", "content": {"type": "text", "text": "tail"}}}})
        time.sleep(0.28)
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn"}})
    elif text == "cancel_tail":
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-th-1", "update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-c", "content": {"type": "text", "text": "c-1"}}}})
        time.sleep(0.002)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-th-1", "update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-c", "content": {"type": "text", "text": "+c-2"}}}})
        cancel_event.wait(timeout=5)
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "cancelled"}})
    elif text == "shutdown_tail":
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-th-1", "update": {"sessionUpdate": "agent_thought_chunk", "messageId": "sr-1", "content": {"type": "text", "text": "sr-1"}}}})
        time.sleep(0.002)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-th-1", "update": {"sessionUpdate": "agent_thought_chunk", "messageId": "sr-1", "content": {"type": "text", "text": "+sr-2"}}}})
        time.sleep(0.005)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-th-1", "update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-2", "content": {"type": "text", "text": "shut-1"}}}})
        time.sleep(0.002)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ag-th-1", "update": {"sessionUpdate": "agent_message_chunk", "messageId": "m-2", "content": {"type": "text", "text": "+shut-2"}}}})
for raw in sys.stdin:
    raw = raw.strip()
    if not raw: continue
    msg = json.loads(raw)
    m, mid, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if m == "initialize": send({"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": 1}})
    elif m == "session/new": send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": "ag-th-1"}})
    elif m == "session/cancel": cancel_event.set()
    elif m == "session/prompt":
        t = ((params.get("prompt") or [{}])[0]).get("text", "")
        threading.Thread(target=handle_prompt, args=(mid, t), daemon=True).start()
"#;
    let temp = tempfile::tempdir().expect("temp");
    let binary = write_script(temp.path(), "fake-agy-throttle.py", FAKE_AGY_THROTTLE_PY);
    let disk_log_path = temp.path().join("agy-broadcaster.jsonl");
    let broadcaster = AgentEventBroadcaster::new();
    let sink = install_sink_and_log(&broadcaster, 92, &disk_log_path);
    let cfg = AntigravitySessionConfig {
        project_id: 2,
        session_id: 92,
        binary: binary.to_string_lossy().into_owned(),
        cwd: temp.path().to_string_lossy().into_owned(),
        dangerous: false,
        mode_id: None,
        model: None,
        effort: None,
        resume_session_id: None,
        config_home: Some(temp.path().to_path_buf()),
        broadcaster,
        spawn_overrides: ProviderSpawnOverrides::default(),
        event_log: Arc::new(Mutex::new(Vec::new())),
        subagent_poll_interval_ms: Some(25),
        transient_retry_delays_ms: None,
        detached_quiet_window_ms: None,
        stalled_bg_idle_quiet_window_ms: None,
        startup_model_respawn_delays_ms: None,
        startup_model_fallback_delays_ms: None,
    };
    let handle = AntigravitySessionHandle::start(cfg).expect("start agy");
    handle.send_message("stall_tail".into()).expect("send");

    let deadline_r1 = Instant::now() + Duration::from_secs(3);
    while !sink_reasoning_items(&sink.lock().expect("sink"))
        .iter()
        .any(|(t, _)| t == "r-1")
    {
        assert!(Instant::now() < deadline_r1);
        std::thread::sleep(Duration::from_millis(5));
    }
    std::thread::sleep(Duration::from_millis(25));
    assert!(
        !sink_reasoning_items(&sink.lock().expect("sink"))
            .iter()
            .any(|(t, _)| t == "r-1+r-2"),
        "80ms 窗口内不应提前向 test_sink 发射中间推理帧"
    );
    let deadline_rt = Instant::now() + Duration::from_millis(220);
    loop {
        let cur = sink.lock().expect("sink").clone();
        if sink_reasoning_items(&cur)
            .iter()
            .any(|(t, _)| t == "r-1+r-2")
        {
            assert!(sink_assistant_items(&cur).is_empty());
            break;
        }
        assert!(
            Instant::now() < deadline_rt,
            "停顿 >120ms 推理尾帧未到达 test_sink: {cur:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }

    let deadline_head = Instant::now() + Duration::from_secs(3);
    while !sink_assistant_items(&sink.lock().expect("sink"))
        .iter()
        .any(|t| t == "head-")
    {
        assert!(Instant::now() < deadline_head);
        std::thread::sleep(Duration::from_millis(5));
    }
    std::thread::sleep(Duration::from_millis(25));
    assert!(
        !sink_assistant_items(&sink.lock().expect("sink"))
            .iter()
            .any(|t| t == "head-tail"),
        "80ms 窗口内不应提前向 test_sink 发射中间正文帧"
    );

    let deadline_tail = Instant::now() + Duration::from_millis(220);
    loop {
        let cur = sink.lock().expect("sink").clone();
        if sink_assistant_items(&cur).iter().any(|t| t == "head-tail") {
            assert!(!cur
                .iter()
                .any(|e| matches!(e.event, AgentStreamEvent::TurnCompleted { .. })));
            break;
        }
        assert!(
            Instant::now() < deadline_tail,
            "停顿 >120ms 正文尾帧未到达 test_sink: {cur:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    let deadline_done = Instant::now() + Duration::from_secs(3);
    while !sink
        .lock()
        .expect("sink")
        .iter()
        .any(|e| matches!(e.event, AgentStreamEvent::TurnCompleted { .. }))
    {
        assert!(Instant::now() < deadline_done);
        std::thread::sleep(Duration::from_millis(10));
    }
    let first_envs = sink.lock().expect("sink").clone();
    let seq_after_stall = assert_sink_envelopes_valid(&first_envs, 92, 0);
    assert!(
        sink_reasoning_items(&first_envs)
            .iter()
            .any(|(t, dur)| t == "r-1+r-2" && dur.is_some()),
        "Reasoning 尾帧应穿过 ReasoningDurationTracker 结算"
    );

    sink.lock().expect("sink").clear();
    handle
        .send_message("cancel_tail".into())
        .expect("send cancel_tail");
    let deadline_c1 = Instant::now() + Duration::from_secs(3);
    while !sink_assistant_items(&sink.lock().expect("sink"))
        .iter()
        .any(|t| t == "c-1")
    {
        assert!(Instant::now() < deadline_c1);
        std::thread::sleep(Duration::from_millis(5));
    }
    std::thread::sleep(Duration::from_millis(10));
    AgentSessionHandle::cancel_turn(&handle).expect("cancel");
    let deadline_canceled = Instant::now() + Duration::from_secs(3);
    let seq_after_cancel = loop {
        let cur = sink.lock().expect("sink").clone();
        if let Some(c_idx) = cur
            .iter()
            .position(|e| matches!(e.event, AgentStreamEvent::TurnCanceled { .. }))
        {
            assert!(
                sink_assistant_items(&cur[..c_idx])
                    .iter()
                    .any(|t| t == "c-1+c-2"),
                "TurnCanceled 前必须先穿过 broadcaster 刷出尾帧: {cur:?}"
            );
            break assert_sink_envelopes_valid(&cur, 92, seq_after_stall);
        }
        assert!(Instant::now() < deadline_canceled);
        std::thread::sleep(Duration::from_millis(10));
    };

    sink.lock().expect("sink").clear();
    handle
        .send_message("shutdown_tail".into())
        .expect("send shutdown_tail");
    let deadline_s1 = Instant::now() + Duration::from_secs(3);
    while !sink_assistant_items(&sink.lock().expect("sink"))
        .iter()
        .any(|t| t == "shut-1")
    {
        assert!(Instant::now() < deadline_s1);
        std::thread::sleep(Duration::from_millis(5));
    }
    std::thread::sleep(Duration::from_millis(10));
    handle.shutdown();
    let after_shutdown = sink.lock().expect("sink").clone();
    let _ = assert_sink_envelopes_valid(&after_shutdown, 92, seq_after_cancel);
    assert!(
        sink_reasoning_items(&after_shutdown)
            .iter()
            .any(|(t, _)| t == "sr-1+sr-2"),
        "shutdown 前必须刷出残留推理尾帧: {after_shutdown:?}"
    );
    assert!(
        sink_assistant_items(&after_shutdown)
            .iter()
            .any(|t| t == "shut-1+shut-2"),
        "shutdown 前必须刷出残留正文尾帧: {after_shutdown:?}"
    );
    let disk_content = std::fs::read_to_string(&disk_log_path).expect("read agy disk jsonl");
    assert!(disk_content.contains("head-tail"));
    assert!(disk_content.contains("c-1+c-2"));
    assert!(disk_content.contains("shut-1+shut-2"));
}
