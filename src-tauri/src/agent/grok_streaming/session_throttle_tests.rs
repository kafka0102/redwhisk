//! `GrokSessionHandle` 80ms 节流定时尾帧、`request_permission` 前置刷出与 `Broadcaster` 落盘端到端测试。

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::session_test_support::write_fake_template;
use super::*;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::provider_spawn::ProviderSpawnOverrides;
use crate::agent::session_handle::AgentSessionHandle;
use crate::features::agent_session::read_timeline_item_at_log_offset;
use crate::types::agent_session::AgentPermissionDecision;
use crate::types::agent_session_delta::{AgentTimelineDelta, AgentTimelineDeltaKind};
use crate::types::agent_session_stream::{
    AgentStreamEvent, AgentStreamEventEnvelope, AgentTimelineItem,
};

fn assistant_texts(envs: &[AgentStreamEventEnvelope]) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for env in envs {
        match &env.event {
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

fn install_sink_and_log(
    broadcaster: &AgentEventBroadcaster,
    session_id: i64,
    log_path: &Path,
) -> Arc<Mutex<Vec<AgentStreamEventEnvelope>>> {
    let sink = Arc::new(Mutex::new(Vec::new()));
    let sink_cb = Arc::clone(&sink);
    let _ = broadcaster
        .throttle_timer
        .test_sink
        .set(Arc::new(move |env| {
            sink_cb.lock().expect("sink").push(env);
        }));
    broadcaster.register_session(session_id);
    broadcaster
        .persistence
        .lock()
        .expect("persistence")
        .get_mut(&session_id)
        .expect("session registered")
        .log_path = Some(log_path.to_string_lossy().into_owned());
    sink
}

fn assert_envelopes_valid(envs: &[AgentStreamEventEnvelope], session_id: i64, min_seq: u64) -> u64 {
    assert!(!envs.is_empty(), "test_sink 不应为空");
    let expected_epoch = envs[0].epoch.clone();
    assert!(
        expected_epoch.starts_with("epoch-"),
        "epoch 应由 register_session 分配: {expected_epoch}"
    );
    let mut prev_seq = min_seq;
    for env in envs {
        assert_eq!(env.session_id, session_id);
        assert_eq!(env.epoch, expected_epoch);
        assert!(
            env.seq > prev_seq,
            "seq 必须严格递增: prev={prev_seq}, cur={}, event={:?}",
            env.seq,
            env.event
        );
        prev_seq = env.seq;
    }
    assert!(
        envs.iter().any(|env| env.log_offset.is_some()),
        "穿过 broadcaster 落盘后应有 Timeline 事件携带有效 log_offset: {envs:?}"
    );
    prev_seq
}

fn find_disk_line_offset_for_assistant(
    disk_path: &Path,
    target_text: &str,
) -> (u64, AgentStreamEventEnvelope) {
    let bytes = std::fs::read(disk_path).expect("read disk jsonl");
    let mut offset = 0u64;
    let mut matched = None;
    for raw_line in bytes.split_inclusive(|b| *b == b'\n') {
        let trimmed = String::from_utf8_lossy(raw_line).trim().to_string();
        if !trimmed.is_empty() {
            let env: AgentStreamEventEnvelope =
                serde_json::from_str(&trimmed).expect("deserialize jsonl envelope");
            if matches!(
                &env.event,
                AgentStreamEvent::Timeline {
                    item: AgentTimelineItem::AssistantMessage { text, .. },
                    ..
                } if text.as_ref() == target_text
            ) {
                matched = Some((offset, env));
            }
        }
        offset += raw_line.len() as u64;
    }
    matched.unwrap_or_else(|| {
        panic!(
            "磁盘 .jsonl 应包含聚合尾帧 {target_text:?}: {}",
            String::from_utf8_lossy(&bytes)
        )
    })
}

#[test]
fn fake_grok_session_flushes_tail_after_pause_and_before_permission_prompt() {
    const FAKE_GROK_THROTTLE_PY: &str = r#"#!/usr/bin/env python3
import json, sys, threading, time
log_path = "__LOG__"
io_lock = threading.Lock()
def send(obj):
    with io_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()
def handle_prompt(msg_id, text):
    if text == "stall_tail":
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "head-"}}, "_meta": {"promptId": "p-stall"}}})
        time.sleep(0.002)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "tail"}}, "_meta": {"promptId": "p-stall"}}})
        time.sleep(0.28)
        send({"jsonrpc": "2.0", "id": msg_id, "result": {"stopReason": "end_turn", "_meta": {"promptId": "p-stall"}}})
    elif text == "perm_flush":
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "perm-1"}}, "_meta": {"promptId": "p-perm"}}})
        time.sleep(0.002)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "+perm-2"}}, "_meta": {"promptId": "p-perm"}}})
        send({"jsonrpc": "2.0", "id": 0, "method": "session/request_permission", "params": {"sessionId": "grok-th-1", "toolCall": {"toolCallId": "call-p", "title": "Run check"}, "options": [{"optionId": "allow-once", "name": "Allow", "kind": "allow_once"}]}})
pending_prompt_id = None
for raw in sys.stdin:
    raw = raw.strip()
    if not raw: continue
    msg = json.loads(raw)
    if "method" not in msg:
        with open(log_path, "a", encoding="utf-8") as f: f.write(raw + "\n")
        if pending_prompt_id is not None:
            send({"jsonrpc": "2.0", "id": pending_prompt_id, "result": {"stopReason": "end_turn"}})
            pending_prompt_id = None
        continue
    m, mid, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if m == "initialize": send({"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": 1}})
    elif m == "session/new": send({"jsonrpc": "2.0", "id": mid, "result": {"sessionId": "grok-th-1"}})
    elif m == "session/prompt":
        t = ((params.get("prompt") or [{}])[0]).get("text", "")
        if t == "perm_flush":
            pending_prompt_id = mid
        threading.Thread(target=handle_prompt, args=(mid, t), daemon=True).start()
"#;
    let temp = tempfile::tempdir().expect("temp");
    let (binary, _log) = write_fake_template(temp.path(), "grok-th.log", FAKE_GROK_THROTTLE_PY);
    let disk_log_path = temp.path().join("grok-broadcaster.jsonl");
    let broadcaster = AgentEventBroadcaster::new();
    let sink = install_sink_and_log(&broadcaster, 91, &disk_log_path);
    let handle = GrokSessionHandle::start(GrokSessionConfig {
        project_id: 1,
        session_id: 91,
        binary: binary.to_string_lossy().into_owned(),
        cwd: temp.path().to_string_lossy().into_owned(),
        model: None,
        dangerous: false,
        mode_id: None,
        broadcaster,
        event_log: Arc::new(Mutex::new(Vec::new())),
        resume_session_id: None,
        spawn_overrides: ProviderSpawnOverrides::default(),
    })
    .expect("start grok");

    handle
        .send_message("stall_tail".into(), Vec::new())
        .expect("send");
    let deadline_head = Instant::now() + Duration::from_secs(3);
    while !assistant_texts(&sink.lock().expect("sink"))
        .iter()
        .any(|t| t == "head-")
    {
        assert!(Instant::now() < deadline_head, "首帧未到达 test_sink");
        std::thread::sleep(Duration::from_millis(5));
    }
    std::thread::sleep(Duration::from_millis(25));
    let during_window = sink.lock().expect("sink").clone();
    assert!(
        !assistant_texts(&during_window)
            .iter()
            .any(|t| t == "head-tail"),
        "80ms 窗口内不应提前向 test_sink 发射中间聚合帧: {during_window:?}"
    );

    let deadline_tail = Instant::now() + Duration::from_millis(220);
    loop {
        let cur = sink.lock().expect("sink").clone();
        if assistant_texts(&cur).iter().any(|t| t == "head-tail") {
            assert!(
                !cur.iter()
                    .any(|e| matches!(e.event, AgentStreamEvent::TurnCompleted { .. })),
                "定时器应在 prompt 结束前先行刷出尾帧: {cur:?}"
            );
            break;
        }
        assert!(
            Instant::now() < deadline_tail,
            "停顿 >120ms 后尾帧未到达 test_sink: {cur:?}"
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

    let first_turn_envs = sink.lock().expect("sink").clone();
    let seq_after_first = assert_envelopes_valid(&first_turn_envs, 91, 0);
    let tail_sink_env = first_turn_envs
        .iter()
        .find(|env| {
            matches!(
                &env.event,
                AgentStreamEvent::TimelineDelta(AgentTimelineDelta {
                    kind: AgentTimelineDeltaKind::AssistantMessage,
                    base_utf16_len: 5,
                    delta,
                    ..
                }) if delta == "tail"
            )
        })
        .expect("test_sink tail envelope");
    let (disk_offset, disk_env) = find_disk_line_offset_for_assistant(&disk_log_path, "head-tail");
    assert_eq!(disk_env.seq, tail_sink_env.seq);
    assert_eq!(disk_env.epoch, tail_sink_env.epoch);
    let disk_path_str = disk_log_path.to_string_lossy().into_owned();
    let read_back = read_timeline_item_at_log_offset(&disk_path_str, disk_offset)
        .expect("read_session_log_line_at");
    assert!(
        matches!(
            read_back,
            AgentTimelineItem::AssistantMessage { ref text, .. } if text.as_ref() == "head-tail"
        ),
        "按偏移从磁盘读回项应为完整聚合尾帧: {read_back:?}"
    );

    sink.lock().expect("sink").clear();
    handle
        .send_message("perm_flush".into(), Vec::new())
        .expect("send perm");
    let deadline_perm = Instant::now() + Duration::from_secs(3);
    loop {
        let cur = sink.lock().expect("sink").clone();
        if let Some(idx) = cur
            .iter()
            .position(|e| matches!(e.event, AgentStreamEvent::PermissionRequested { .. }))
        {
            assert!(
                assistant_texts(&cur[..idx])
                    .iter()
                    .any(|t| t == "perm-1+perm-2"),
                "PermissionRequested 前必须先穿过 broadcaster 刷出累积文本: {cur:?}"
            );
            break;
        }
        assert!(
            Instant::now() < deadline_perm,
            "等待 PermissionRequested 超时: {cur:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    AgentSessionHandle::respond_permission(&handle, "0", AgentPermissionDecision::Accept)
        .expect("accept perm");
    let deadline_perm_done = Instant::now() + Duration::from_secs(3);
    while !sink
        .lock()
        .expect("sink")
        .iter()
        .any(|e| matches!(e.event, AgentStreamEvent::TurnCompleted { .. }))
    {
        assert!(Instant::now() < deadline_perm_done);
        std::thread::sleep(Duration::from_millis(10));
    }
    let second_turn_envs = sink.lock().expect("sink").clone();
    let _ = assert_envelopes_valid(&second_turn_envs, 91, seq_after_first);
    handle.shutdown();

    let (perm_offset, _) = find_disk_line_offset_for_assistant(&disk_log_path, "perm-1+perm-2");
    let perm_read_back =
        read_timeline_item_at_log_offset(&disk_path_str, perm_offset).expect("read perm tail");
    assert!(
        matches!(
            perm_read_back,
            AgentTimelineItem::AssistantMessage { ref text, .. } if text.as_ref() == "perm-1+perm-2"
        ),
        "磁盘日志应完整保留 perm 尾帧: {perm_read_back:?}"
    );
}
